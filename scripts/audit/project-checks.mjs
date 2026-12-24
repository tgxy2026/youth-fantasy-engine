// 4.0.3 专项硬线检查（第六轮 · 云同步安全不变量 + 层级编号统一）。
//
// 把 4.0.3 修复过的几类「平时不报错、一旦回退就静默丢数据 / 撞号 / 爆流量」的契约
// 沉淀成确定性硬线：
//   1. `sync.cold-cas-local-only`  —— shared/storeSchema.json 中所有外置 cold-cas 表必须为 local-only
//   2. `sync.remote-no-cache`      —— electron/remoteSync.cjs 必须显式禁用 HTTP 缓存（cache: 'no-store'）
//   3. `sync.bak-outside-dir`      —— electron/syncIpc.cjs 必须支持将 .bak 移出网盘同步目录（backupDir）
//   4. `sync.subfile-traversal`    —— electron/syncIpc.cjs 子目录读写必须校验 ALLOWED_SUBDIRS 且拦穿越字符
//   5. `sync.base-hash-empty-guard`—— src/lib/sync/syncMerge.ts 的 bHash 删除分支必须带 !localHasContent 守卫
//   6. `autocode.shared-helper`    —— 所有 UI / AI / 导入 / MCP 建行入口禁止裸调 nextAutoCode(，须统一走 nextAutoCodeForTab(
import fs from 'node:fs'
import path from 'node:path'
import { stripComments } from './source-text.mjs'

/** 必须走 nextAutoCodeForTab() 的表格建行入口（防层级编号 父级编号-NNN 漂移） */
export const AUTOCODE_UNIFIED_FILES = [
  'src/components/sheets/useTableTree.ts',
  'src/components/sheets/useTableAiWriteback.ts',
  'src/components/sheets/useTableSheetModel.ts',
  'src/lib/storage/tableIO.ts',
  'src/lib/agentHost/batchTableOps.ts',
  'src/lib/agentHost/executorWriteOps.ts',
  'src/lib/agentHost/mapExtraOps.ts',
  'src/lib/agentHost/mapOps.ts',
]

function readText(root, rel) {
  const abs = path.join(root, rel)
  if (!fs.existsSync(abs)) return null
  return fs.readFileSync(abs, 'utf8')
}

/**
 * 扫描 4.0.3 云同步安全与层级编号统一硬线（纯文件检查，支持注入 read）。
 * @param {string} root
 * @param {{ read?: (rel: string) => string | null }} [opts]
 */
export function scanProjectChecks(root, opts = {}) {
  const read = opts.read ?? (rel => readText(root, rel))
  const findings = []
  let checked = 0

  // 1. cold-cas 外置表必须 local-only（避免冷载荷塞回 .yfe 翻倍炸 64MB 上限）
  const schemaRaw = read('shared/storeSchema.json')
  checked++
  if (!schemaRaw) {
    findings.push({ rule: 'sync.cold-cas-local-only', file: 'shared/storeSchema.json', line: 1, message: '缺失存储 schema 真源 shared/storeSchema.json' })
  } else {
    try {
      const schema = JSON.parse(schemaRaw)
      for (const s of schema.stores ?? []) {
        if (s?.tier === 'cold-cas' && s?.external?.desktop && s.syncPolicy !== 'local-only') {
          findings.push({
            rule: 'sync.cold-cas-local-only',
            file: 'shared/storeSchema.json',
            line: 1,
            message: `冷存储外置表 ${s.name} 的 syncPolicy 必须为 local-only（当前为 ${s.syncPolicy}），否则会随 .yfe 双倍同步`,
          })
        }
      }
    } catch {
      findings.push({ rule: 'sync.cold-cas-local-only', file: 'shared/storeSchema.json', line: 1, message: 'shared/storeSchema.json 无法解析为 JSON' })
    }
  }

  // 2. remoteSync.cjs 必须禁用 HTTP 缓存
  const remoteSrc = read('electron/remoteSync.cjs')
  checked++
  if (!remoteSrc || !/cache:\s*'no-store'/.test(stripComments(remoteSrc))) {
    findings.push({
      rule: 'sync.remote-no-cache',
      file: 'electron/remoteSync.cjs',
      line: 1,
      message: "electron/remoteSync.cjs 必须设置 cache: 'no-store'（防止代理/CDN 缓存制造假 409）",
    })
  }

  // 3. syncIpc.cjs 必须支持 backupDir 外迁与子目录防穿越守卫
  const ipcSrc = read('electron/syncIpc.cjs')
  checked++
  if (!ipcSrc) {
    findings.push({ rule: 'sync.bak-outside-dir', file: 'electron/syncIpc.cjs', line: 1, message: '缺失 electron/syncIpc.cjs' })
  } else {
    const clean = stripComments(ipcSrc)
    if (!/\bbackupDir\b/.test(clean) || !/copyFile\(/.test(clean)) {
      findings.push({
        rule: 'sync.bak-outside-dir',
        file: 'electron/syncIpc.cjs',
        line: 1,
        message: 'electron/syncIpc.cjs 必须支持 backupDir 外迁 .yfe.bak（用 copyFile 兼容跨盘符）',
      })
    }
    if (!/ALLOWED_SUBDIRS\.has\(/.test(clean) || !/includes\('\.\.'\)/.test(clean)) {
      findings.push({
        rule: 'sync.subfile-traversal',
        file: 'electron/syncIpc.cjs',
        line: 1,
        message: 'electron/syncIpc.cjs 的子目录读写必须校验 ALLOWED_SUBDIRS 并拦截 .. 路径穿越',
      })
    }
  }

  // 4. syncMerge.ts 的 bHash 删除分支必须守住 !localHasContent
  const mergeSrc = read('src/lib/sync/syncMerge.ts')
  checked++
  if (!mergeSrc || !/bHash === undefined \|\| !localHasContent/.test(stripComments(mergeSrc))) {
    findings.push({
      rule: 'sync.base-hash-empty-guard',
      file: 'src/lib/sync/syncMerge.ts',
      line: 1,
      message: 'src/lib/sync/syncMerge.ts 的 bHash 删除判断必须包含 !localHasContent 守卫，防空库误删云端整库',
    })
  }

  // 5. 层级编号统一：所有建行入口禁止裸调 nextAutoCode(
  for (const rel of AUTOCODE_UNIFIED_FILES) {
    checked++
    const src = read(rel)
    if (!src) {
      findings.push({ rule: 'autocode.shared-helper', file: rel, line: 1, message: `登记的自动编号入口文件不存在：${rel}` })
      continue
    }
    const lines = stripComments(src).split(/\r?\n/)
    lines.forEach((l, idx) => {
      if (/\bnextAutoCode\s*\(/.test(l)) {
        findings.push({
          rule: 'autocode.shared-helper',
          file: rel,
          line: idx + 1,
          message: `禁止直接调用裸 nextAutoCode()，请统一改用 nextAutoCodeForTab() 以兼容父级-NNN 子编号：${l.trim().slice(0, 80)}`,
        })
      }
    })
  }

  // ============ 4.0.5 第七轮：CM6 优先级 / IME / 浮层 / Electron 宿主 / 同源导入 ============
  const cm6Src = read('src/components/editor/CodeMirrorProseEditor.tsx')
  checked++
  if (!cm6Src || !/Prec\.highest\(EditorView\.domEventHandlers\(\{\s*keydown\(/.test(stripComments(cm6Src))) {
    findings.push({
      rule: 'cm6.keydown-prec-highest',
      file: 'src/components/editor/CodeMirrorProseEditor.tsx',
      line: 1,
      message: 'CodeMirrorProseEditor 必须以 Prec.highest 包裹业务 keydown，防 defaultKeymap 吞掉 Ctrl+Enter / → / Enter',
    })
  }
  checked++
  if (!cm6Src || !/Transaction\.addToHistory\.of\(false\)/.test(stripComments(cm6Src))) {
    findings.push({
      rule: 'cm6.sync-no-history',
      file: 'src/components/editor/CodeMirrorProseEditor.tsx',
      line: 1,
      message: 'CodeMirrorProseEditor 外部同步事务须带 Transaction.addToHistory.of(false)，防切章后 Ctrl+Z 退回上一章',
    })
  }

  const ghostSrc = read('src/components/editor/useNovelEditorGhost.ts')
  checked++
  if (ghostSrc) {
    const clean = stripComments(ghostSrc)
    const idxIme = clean.indexOf('if (isComposing) return')
    const idxEsc = clean.indexOf("if (e.key === 'Escape' && ghost)")
    if (idxIme < 0 || idxEsc < 0 || idxIme > idxEsc) {
      findings.push({
        rule: 'editor.ghost-ime-first',
        file: 'src/components/editor/useNovelEditorGhost.ts',
        line: 1,
        message: 'onEditorKeyDown 必须在处理 Escape / Ctrl+Enter 之前先执行 if (isComposing) return',
      })
    }
  } else {
    findings.push({ rule: 'editor.ghost-ime-first', file: 'src/components/editor/useNovelEditorGhost.ts', line: 1, message: '缺失 useNovelEditorGhost.ts' })
  }

  const overlaySrc = read('src/lib/app/overlayScope.ts')
  checked++
  if (!overlaySrc || !/hasAttribute\(['"]data-toast['"]\)/.test(stripComments(overlaySrc))) {
    findings.push({
      rule: 'overlay.toast-not-inert',
      file: 'src/lib/app/overlayScope.ts',
      line: 1,
      message: 'overlayScope.syncBackground 必须跳过 data-toast 根节点，防止弹窗下方的 Toast 操作按钮被 inert 禁用',
    })
  }

  const agentIpcSrc = read('electron/agentIpc.cjs')
  const mainSrc = read('electron/main.cjs')
  checked++
  if (!agentIpcSrc || !mainSrc
    || !/return\s*\{[^}]*\bstartModeService\b[^}]*\}/.test(stripComments(agentIpcSrc))
    || !/\bagentIpc\.startModeService\s*\(/.test(stripComments(mainSrc))) {
    findings.push({
      rule: 'electron.agent-mode-exported',
      file: 'electron/main.cjs',
      line: 1,
      message: 'electron/agentIpc.cjs 必须导出 startModeService 且 main.cjs 须经 agentIpc.startModeService() 调用',
    })
  }

  const dataPathSrc = read('electron/dataPathIpc.cjs')
  checked++
  if (!dataPathSrc || (stripComments(dataPathSrc).match(/if\s*\(\s*targetExists\s*\)/g) ?? []).length < 2) {
    findings.push({
      rule: 'electron.datapath-access-isolated',
      file: 'electron/dataPathIpc.cjs',
      line: 1,
      message: 'setDataPath 与 resetDataPath 须先独立判定 targetExists 再分支，防止接管失败误落入覆盖分支',
    })
  }

  const storeIpcSrc = read('electron/storeIpc.cjs')
  checked++
  if (!storeIpcSrc || /integrityCheck\([^)]*JSON\.parse\(/.test(stripComments(storeIpcSrc))) {
    findings.push({
      rule: 'electron.store-load-json-guarded',
      file: 'electron/storeIpc.cjs',
      line: 1,
      message: 'store:load 禁止直接把裸 JSON.parse(r.text) 传入 integrityCheck，须先 try/catch 返回写锁错误',
    })
  }

  checked++
  if (remoteSrc) {
    const clean = stripComments(remoteSrc)
    const bodyIdx = clean.indexOf('reader.read()')
    const clearIdx = clean.indexOf('clearTimeout(timer)')
    if (bodyIdx >= 0 && clearIdx >= 0 && clearIdx < bodyIdx) {
      findings.push({
        rule: 'electron.remote-sync-timeout-covers-body',
        file: 'electron/remoteSync.cjs',
        line: 1,
        message: 'remoteSync.cjs 的 clearTimeout(timer) 不得早于响应体读取（reader.read / arrayBuffer）',
      })
    }
    const wdStart = clean.indexOf('async function webdavRequest(')
    const s3Start = clean.indexOf('async function s3Request(')
    const wdBody = wdStart >= 0 && s3Start > wdStart ? clean.slice(wdStart, s3Start) : ''
    const s3Body = s3Start >= 0 ? clean.slice(s3Start) : ''
    if (/setTrustSelfSigned\s*\(/.test(wdBody) || /setTrustSelfSigned\s*\(/.test(s3Body)) {
      findings.push({
        rule: 'electron.remote-sync-timeout-covers-body',
        file: 'electron/remoteSync.cjs',
        line: 1,
        message: 'webdavRequest / s3Request 禁止再改写全局 setTrustSelfSigned，须逐请求显式传 trustSelfSigned',
      })
    }
  }

  const vaultSrc = read('electron/secretVault.cjs')
  checked++
  if (!vaultSrc || !ipcSrc
    || /`\$\{file\}\.tmp`|\bfile\s*\+\s*['"]\.tmp['"]|\bsafe\s*\+\s*['"]\.tmp['"]/.test(stripComments(vaultSrc) + '\n' + stripComments(ipcSrc))) {
    findings.push({
      rule: 'electron.unique-tmp-files',
      file: 'electron/syncIpc.cjs',
      line: 1,
      message: 'secretVault.cjs / syncIpc.cjs 须使用带 pid + 序号的唯一临时文件名，防止并发写入撞名',
    })
  }

  const hubSrc = read('src/components/app/ProjectHub.tsx')
  const bmSrc = read('src/components/app/BackupManager.tsx')
  const copySrc = read('src/lib/sync/projectAsCopy.ts')
  checked++
  if (!hubSrc || !bmSrc || !copySrc
    || !/importProjectBundleWithMatch\s*\(/.test(stripComments(hubSrc))
    || !/importProjectBundleWithMatch\s*\(/.test(stripComments(bmSrc))
    || !/lineageId/.test(stripComments(copySrc))) {
    findings.push({
      rule: 'lineage.import-wiring',
      file: 'src/components/app/ProjectHub.tsx',
      line: 1,
      message: 'ProjectHub 与 BackupManager 须统一接入 importProjectBundleWithMatch，且 projectAsCopy.ts 须剥离 lineageId',
    })
  }

  // ── 第八轮（4.0.6）：回收站无损恢复 / IME 自动保存守卫 / 清单验签硬拒绝 / HTML 转 MD 无执行脚本 ──
  const chSrc = read('src/lib/db/chapters.ts')
  checked++
  if (!chSrc || !/masterRowData\?:/.test(chSrc) || !/originalOrder\?:/.test(chSrc) || !/snapshots\?:/.test(chSrc)
    || !/selectKeptSnapshots\s*\(/.test(chSrc)) {
    findings.push({
      rule: 'trash.restore-integrity',
      file: 'src/lib/db/chapters.ts',
      line: 1,
      message: 'deleteChapter / TrashItem 须留存 masterRowData、originalOrder 与 snapshots，防止删除中间章后丢失台账与快照',
    })
  }

  const editorModelSrc = read('src/components/editor/useNovelEditorModel.ts')
  checked++
  if (!editorModelSrc || !/isComposing\?\.\(\)/.test(stripComments(editorModelSrc))) {
    findings.push({
      rule: 'editor.ime-autosave-guard',
      file: 'src/components/editor/useNovelEditorModel.ts',
      line: 1,
      message: 'useNovelEditorModel 自动保存须守卫 taRef.current?.isComposing?.()，防止输入法长时间选词误存拼音',
    })
  }

  const updSrc = read('electron/updateDownload.cjs')
  checked++
  if (!updSrc || !/verifyManifestSignature/.test(stripComments(updSrc))
    || !/manifest-signature-invalid/.test(stripComments(updSrc))
    || /BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY/.test(updSrc)) {
    findings.push({
      rule: 'update.manifest-signature-guard',
      file: 'electron/updateDownload.cjs',
      line: 1,
      message: 'updateDownload.cjs 须校验更新清单 Ed25519 签名并在失败时硬拒绝，且严禁硬编码私钥',
    })
  }

  const h2mSrc = read('src/lib/storage/htmlToMarkdown.ts')
  checked++
  if (!h2mSrc || /dangerouslySetInnerHTML|\.innerHTML\s*=/.test(stripComments(h2mSrc))) {
    findings.push({
      rule: 'kb.html-to-md-safe',
      file: 'src/lib/storage/htmlToMarkdown.ts',
      line: 1,
      message: 'htmlToMarkdown.ts 须使用离线 DOMParser 且严禁 dangerouslySetInnerHTML 或 innerHTML 赋值',
    })
  }

  return { checks: checked, findings }
}
