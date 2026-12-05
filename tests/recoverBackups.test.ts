// CAS 备份恢复工具（3.8.2）：只读扫描 + 导出可导入项目包
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { scanBackups } from '../scripts/repair/recoverBackupsCore.mjs'

const nodeRequire = createRequire(import.meta.url)
const casPath = path.join(process.cwd(), 'shared', 'casStore.cjs')
const { createCasStore } = nodeRequire(casPath) as {
  createCasStore: (o: { root: string }) => {
    write: (store: string, id: string, text: string) => Promise<{ ok: boolean; error?: string }>
  }
}

let pass = 0, fail = 0
function ok(name: string, cond: boolean, extra = '') {
  if (cond) { pass++; console.log(`PASS ${name}`) }
  else { fail++; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'yfe-recover-'))
const dataDir = path.join(tmp, 'data')
const blobRoot = path.join(dataDir, 'blobs')
const outDir = path.join(tmp, 'out')
const outAll = path.join(tmp, 'out-all')
fs.mkdirSync(blobRoot, { recursive: true })

const bundle = (name: string, exportedAt: number, chapters: string[]) => ({
  app: 'youth-fantasy-engine',
  version: 2,
  exportedAt,
  project: { id: `p-${name}`, name },
  volumes: [],
  chapters: chapters.map((content, i) => ({ id: `${name}-c${i}`, content })),
  formData: [], tableRows: [], cardRecords: [],
})
const payload = (id: string, name: string, exportedAt: number, chapters: string[], kind = 'text') => ({
  id, projectId: `p-${name}`, kind, bundle: bundle(name, exportedAt, chapters),
})

const idOf = (s: string) => s.padEnd(24, '0').slice(0, 24)

async function main() {
  const cas = createCasStore({ root: blobRoot })
  const writes = [
    ['a-old', payload('a-old', '长夜', 1000, ['旧一'])],
    ['a-new', payload('a-new', '长夜', 2000, ['新一', '新二'])],
    ['b-one', payload('b-one', '短歌', 1500, ['短歌一'])],
    ['m-one', { id: 'm-one', projectId: 'p-长夜', kind: 'media', media: { blobs: [], links: [] } }],
  ] as const
  for (const [key, body] of writes) {
    const id = idOf(key)
    const r = await cas.write('backupPayloads', id, JSON.stringify({ ...body, id }))
    ok(`准备载荷 ${key}`, r.ok === true, String(r.error ?? ''))
  }

  const scan = await scanBackups({ dataDir })
  ok('只读扫描可用', scan.ok === true && scan.total === 4, JSON.stringify({ ok: scan.ok, total: scan.total, err: scan.error }))
  ok('媒体片被标记跳过', scan.items.some(i => i.skipped && String(i.skipped).includes('媒体')))
  ok('默认每个项目取最新一份（2 个项目）', scan.selected === 2, String(scan.selected))
  ok('扫描不写文件', !fs.existsSync(outDir))

  const before = fs.readdirSync(blobRoot).sort().join('|')
  const r1 = await scanBackups({ dataDir, outDir })
  ok('导出成功', r1.ok === true && r1.exported.length === 2, JSON.stringify(r1.exported.map(x => x.file)))
  const files = fs.readdirSync(outDir).filter(f => f.endsWith('.json') && f !== 'recover-report.json')
  ok('每个项目一个可导入文件 + 报告', files.length === 2 && fs.existsSync(path.join(outDir, 'recover-report.json')))
  const longNight = r1.exported.find(x => x.projectName === '长夜')
  const parsed = longNight ? JSON.parse(fs.readFileSync(longNight.file, 'utf8')) : null
  ok('导出的是完整项目包（最新版 2 章）',
    !!parsed && parsed.app === 'youth-fantasy-engine' && parsed.chapters.length === 2)
  const after = fs.readdirSync(blobRoot).sort().join('|')
  ok('源数据目录未被改动（文件名集合一致）', before === after)

  const r2 = await scanBackups({ dataDir, outDir: outAll, all: true })
  ok('--all 导出全部可用备份（3 份）', r2.ok === true && r2.exported.length === 3, String(r2.exported.length))

  const bad = await scanBackups({ dataDir, outDir: path.join(dataDir, 'out') })
  ok('拒绝把导出目录放进数据目录内', bad.ok === false && /数据目录内/.test(String(bad.error)))
}

main().then(() => {
  try { fs.rmSync(tmp, { recursive: true, force: true }) } catch { /* 忽略 */ }
  console.log(`\nrecoverBackups: ${pass} passed, ${fail} failed`)
  if (fail) process.exitCode = 1
}).catch((e) => {
  console.error('❌', e)
  process.exitCode = 1
})
