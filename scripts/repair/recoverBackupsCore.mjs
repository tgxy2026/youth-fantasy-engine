/**
 * CAS 备份恢复内核（3.8.2 收尾，只读扫描 + 导出）。
 *
 * 【解决什么】线上曾出现「空索引吞写入」事故：分片与 backups 索引一起丢了，
 *   `blobs/backupPayloads/` 里的备份载荷其实还在，但软件内没有任何列表能列出它们。
 *   这个工具直接读 CAS 载荷，把仍完整的备份导出成**可被「导入数据文件 / 导入迁移包」
 *   直接吃下的项目包**（ProjectBundle），先救人，再谈修复索引。
 *
 * 【红线】
 *   · 对数据目录**只读**：不写、不删、不改名；
 *   · 输出目录不得在数据目录内（防止覆盖源数据）；
 *   · 单份载荷缺块/校验失败只跳过并记入报告，绝不拼半份。
 */
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const require = createRequire(import.meta.url)
const casCandidates = [
  path.join(process.cwd(), 'shared', 'casStore.cjs'),
  path.join(here, '..', '..', 'shared', 'casStore.cjs'),
]
const casPath = casCandidates.find(p => fs.existsSync(p)) ?? casCandidates[0]
const { createCasStore } = require(casPath)

const safeName = (s) => String(s || '未命名').replace(/[\\/:*?"<>|]/g, '_').replace(/\s+/g, ' ').trim().slice(0, 60) || '未命名'
const stampOf = (ms) => new Date(Number(ms) || Date.now()).toISOString().slice(0, 19).replace(/[:T]/g, '-')

/**
 * @param {object} opts
 * @param {string} opts.dataDir 数据文件所在目录（其下有 blobs/）
 * @param {string|null} [opts.outDir] 导出目录；不传 = 只扫描不落盘
 * @param {boolean} [opts.all] true=每份备份都导出；false（默认）=每个项目只导出最新一份
 */
export async function scanBackups({ dataDir, outDir = null, all = false } = {}) {
  if (!dataDir) throw new Error('缺少数据目录')
  const root = path.resolve(String(dataDir))
  const blobRoot = path.join(root, 'blobs')
  if (!fs.existsSync(blobRoot)) {
    return { ok: false, error: `没有找到 ${blobRoot}（请指向数据文件所在目录）`, items: [], exported: [] }
  }
  if (outDir) {
    const out = path.resolve(String(outDir))
    if (out === root || out.startsWith(root + path.sep) || out === blobRoot || out.startsWith(blobRoot + path.sep)) {
      return { ok: false, error: '导出目录不能放在数据目录内（避免覆盖源数据），请换一个目录', items: [], exported: [] }
    }
  }

  const cas = createCasStore({ root: blobRoot })
  const listed = cas.listIds('backupPayloads')
  if (!listed.ok) return { ok: false, error: listed.error ?? '无法列出备份载荷', items: [], exported: [] }

  const items = []
  const errors = []
  for (const id of [...listed.ids].sort()) {
    const r = await cas.read('backupPayloads', id)
    if (!r.ok) {
      errors.push({ id, reason: r.error ?? (r.missing ? '载荷缺失' : '读取失败') })
      continue
    }
    let payload
    try { payload = JSON.parse(r.text) } catch {
      errors.push({ id, reason: '载荷不是有效 JSON' })
      continue
    }
    const kind = payload?.kind ?? 'full'
    if (kind === 'media') {
      items.push({ id, kind, skipped: '媒体片（图片），文字恢复不需要单独导出' })
      continue
    }
    const bundle = payload?.bundle
    if (!bundle || bundle.app !== 'youth-fantasy-engine' || !bundle.project?.id) {
      errors.push({ id, reason: '载荷里没有可导入的项目包（缺 bundle.project）' })
      continue
    }
    if (!Array.isArray(bundle.volumes) || !Array.isArray(bundle.chapters)) {
      errors.push({ id, reason: '项目包结构不完整（缺 volumes/chapters）' })
      continue
    }
    items.push({
      id,
      kind,
      projectId: String(payload.projectId || bundle.project.id),
      projectName: String(bundle.project.name ?? '未命名'),
      exportedAt: Number(bundle.exportedAt) || 0,
      chapters: bundle.chapters.length,
      words: bundle.chapters.reduce((n, c) => n + String(c?.content ?? '').length, 0),
      bundle,
    })
  }

  // 每个项目默认只导出最新一份：39 份滚动备份里大量是同一本书的旧版本，全导出既慢又占盘
  const usable = items.filter(i => !i.skipped)
  const latest = new Map()
  for (const it of usable) {
    const prev = latest.get(it.projectId)
    if (!prev || (it.exportedAt || 0) > (prev.exportedAt || 0)) latest.set(it.projectId, it)
  }
  const selected = all ? usable : [...latest.values()]

  const exported = []
  if (outDir) {
    const out = path.resolve(String(outDir))
    await fsp.mkdir(out, { recursive: true })
    for (const it of selected) {
      const file = path.join(out, `${safeName(it.projectName)}-${stampOf(it.exportedAt)}-${it.id.slice(0, 6)}.json`)
      await fsp.writeFile(file, JSON.stringify(it.bundle, null, 2), 'utf8')
      exported.push({ id: it.id, projectName: it.projectName, file, chapters: it.chapters, words: it.words })
    }
    const report = {
      generatedAt: new Date().toISOString(),
      dataDir: root,
      totalPayloads: listed.ids.length,
      usable: usable.length,
      exported: exported.length,
      mode: all ? 'all' : 'latest-per-project',
      skipped: items.filter(i => i.skipped),
      errors,
      files: exported,
    }
    await fsp.writeFile(path.join(out, 'recover-report.json'), JSON.stringify(report, null, 2), 'utf8')
    return { ok: true, items, exported, errors, reportPath: path.join(out, 'recover-report.json') }
  }

  return { ok: true, items, exported: [], errors, total: listed.ids.length, selected: selected.length }
}
