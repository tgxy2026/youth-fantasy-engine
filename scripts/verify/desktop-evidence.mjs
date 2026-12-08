import fs from 'node:fs/promises'
import path from 'node:path'
import { createHash } from 'node:crypto'

export const DESKTOP_CASE_IDS = [
  'initial-flags', 'isolated-paths', 'fixture-readback', 'failure-visible', 'failure-preserves-draft',
  'accepted-vs-persisted', 'dirty-retry', 'failure-export', 'export-preserves-failure', 'retry-readback',
  'recovery-barrier', 'recovery-visible', 'backend-selection', 'restart-readback',
  // 端到端往返：真实导出 → 改库落盘 → 真实导入 → 重启回读
  'roundtrip-export', 'roundtrip-changed', 'roundtrip-import-readback', 'roundtrip-restart-readback',
  // roundtrip 四子场景（3.2.6）：外置载荷 / 密钥剥离 / 格式版本闸 / 损坏文件
  'sidecars.seeded', 'sidecars.inlined-on-export', 'sidecars.restored-after-import',
  'secret-stripping.secret-present-before', 'secret-stripping.absent-after-export',
  'schema-version.reject-newer', 'schema-version.data-unchanged',
  'restore-failure.corrupt-rejected', 'restore-failure.data-unchanged',
  'no-pageerror', 'unchanged-inputs',
]
export const DESKTOP_ARTIFACTS = ['write-failure.png', 'failure-export.png', 'restart-readback.png',
  'roundtrip-import.png', 'rejected-imports.png', 'failure-export.json', 'roundtrip-export.json', 'chapter-readback.json',
  'ipc-before-restart.json', 'filesystem-before-restart.json', 'save-barriers.json', 'electron.log']
const within = (root, file) => { const relative = path.relative(root, file); return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative) }

export async function validateDesktopEvidence(root, file, { expectedBuildHash, expectedSourceFingerprint }) {
  // Windows CI 的 os.tmpdir() 可能是 8.3 短路径；产物 path 相对短根，realpath 后是长根。
  const realRoot = await fs.realpath(root)
  const result = JSON.parse(await fs.readFile(file, 'utf8'))
  if (result.profile !== 'desktop' || result.failed !== 0 || result.error !== null || !Array.isArray(result.pageErrors) || result.pageErrors.length) throw new Error('Desktop runtime did not pass')
  if (result.sourceFingerprint !== expectedSourceFingerprint || result.buildManifest?.sha256 !== expectedBuildHash) throw new Error('Desktop source or build evidence is stale')
  if (!Array.isArray(result.checks) || result.passed !== result.checks.length || new Set(result.checks.map(item => item.id)).size !== result.checks.length || result.checks.some(item => item.passed !== true) || DESKTOP_CASE_IDS.some(id => !result.checks.some(item => item.id === id))) throw new Error('Desktop cases missing, duplicated, or failed')
  const temporaryRoot = await fs.realpath(path.join(realRoot, '.workbuddy/tmp'))
  const runRoot = await fs.realpath(result.runRoot)
  if (!within(temporaryRoot, runRoot) || !path.basename(runRoot).startsWith('desktop-save-')) throw new Error('Desktop data is not isolated')
  if (!Array.isArray(result.artifacts)) throw new Error('Desktop artifacts missing')
  for (const name of DESKTOP_ARTIFACTS) {
    if (result.artifacts.filter(item => path.resolve(realRoot, item.path) === path.join(runRoot, name)).length !== 1) throw new Error('Desktop artifact missing or duplicated: ' + name)
  }
  for (const artifact of result.artifacts) {
    const actual = await fs.realpath(path.resolve(realRoot, artifact.path))
    if (!within(runRoot, actual)) throw new Error('Desktop artifact escapes run directory')
    if (createHash('sha256').update(await fs.readFile(actual)).digest('hex') !== artifact.sha256) throw new Error('Desktop artifact hash mismatch')
  }
  const barriers = JSON.parse(await fs.readFile(path.join(runRoot, 'save-barriers.json'), 'utf8'))
  if (!Array.isArray(barriers) || barriers.length !== 2 || barriers[0].phase !== 'install-blocker' || barriers[1].phase !== 'remove-blocker' || barriers.some(item => item.paused !== true || item.active !== 0 || !Number.isFinite(item.at) || !Number.isFinite(item.mutatedAt) || item.mutatedAt < item.at)) throw new Error('Desktop blocker changed while save was active')
  const chapter = JSON.parse(await fs.readFile(path.join(runRoot, 'chapter-readback.json'), 'utf8'))
  const calls = JSON.parse(await fs.readFile(path.join(runRoot, 'ipc-before-restart.json'), 'utf8'))
  const successfulSaves = Array.isArray(calls)
    ? calls.filter(item => (item.channel === 'store:save' || (item.channel === 'store:v3-ops' && typeof item.body === 'string')) && item.result?.ok === true)
    : []
  if (typeof chapter.content !== 'string' || !successfulSaves.some(item => item.body === chapter.content) || successfulSaves.some(item => typeof item.body !== 'string' || item.diskAtReturn?.body !== item.body)) throw new Error('Desktop successful IPC lacks matching disk readback')
  const filesystem = JSON.parse(await fs.readFile(path.join(runRoot, 'filesystem-before-restart.json'), 'utf8'))
  const isStorageWrite = item => ['rename', 'write', 'open'].includes(item?.name)
  if (!Array.isArray(filesystem) || !filesystem.some(item => isStorageWrite(item) && item.ok === true) || !filesystem.some(item => isStorageWrite(item) && typeof item.error === 'string')) throw new Error('Desktop real write failure/recovery trace missing')
  return { assertions: result.checks.length, result }
}

/**
 * **已安装产物**（Setup 装出来的 exe + app.asar）的桌面证据校验。
 *
 * 与上面的 `validateDesktopEvidence` 是**两条载体**，不是替代：
 *   · dist 载体（开发壳 electron + `build/`）能注入主进程钩子 ⇒ 覆盖写失败、导出导入往返；
 *   · packaged 载体（`resources/app.asar`）不能注入 ⇒ 只覆盖 boot-store 三件事：
 *     initial-flags / backend-selection / restart-readback。
 * 因此这里只要求它真能证明的那几项，并且把**载体自身哈希**（exe + asar）钉进校验：
 * 安装目录被换包、半路覆盖，证据直接作废。
 */
export const INSTALLED_DESKTOP_CASE_IDS = ['initial-flags', 'backend-selection', 'restart-readback', 'no-pageerror', 'unchanged-inputs']

export async function validateInstalledDesktopEvidence(root, file, { expectedExeSha256, expectedAsarSha256, expectedSourceFingerprint }) {
  const result = JSON.parse(await fs.readFile(file, 'utf8'))
  if (result.profile !== 'desktop' || result.carrier !== 'packaged') throw new Error('Installed desktop evidence has wrong carrier')
  if (result.failed !== 0 || result.error !== null || !Array.isArray(result.pageErrors) || result.pageErrors.length) throw new Error('Installed desktop runtime did not pass')
  if (result.sourceFingerprint !== expectedSourceFingerprint) throw new Error('Installed desktop evidence is stale (source changed)')
  const build = result.packagedBuild ?? {}
  if (!expectedExeSha256 || build.exeSha256 !== expectedExeSha256) throw new Error('Installed exe is not the one that was verified')
  if (!expectedAsarSha256 || build.asarSha256 !== expectedAsarSha256) throw new Error('Installed app.asar is not the one that was verified')
  const ids = (result.checks ?? []).map(item => item.id)
  if (new Set(ids).size !== ids.length || result.checks.some(item => item.passed !== true)) throw new Error('Installed desktop cases missing, duplicated, or failed')
  if (INSTALLED_DESKTOP_CASE_IDS.some(id => !ids.includes(id))) throw new Error('Installed desktop required cases missing')
  const temporaryRoot = await fs.realpath(path.join(await fs.realpath(root), '.workbuddy/tmp'))
  const runRoot = await fs.realpath(result.runRoot)
  if (!within(temporaryRoot, runRoot) || !path.basename(runRoot).startsWith('installed-desktop-')) throw new Error('Installed desktop data is not isolated')
  return { assertions: result.checks.length, exeSha256: build.exeSha256, asarSha256: build.asarSha256 }
}
