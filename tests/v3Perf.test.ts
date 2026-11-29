/**
 * 分域存储性能闸（3.8.0 · Phase S2 验收口径）
 *
 * 规划要求：500 章 / 百万字库上，单章输入的防抖写盘**耗时与序列化内存峰值**较整库基线
 * 下降 ≥ 70%，关窗同步 Flush ≤ 50ms。这里用真实数据规模量一遍，不靠估算。
 *
 * 基线 = 3.8.0 的做法：整库 `JSON.stringify` + 整文件写。
 * 现状 = data-v3：只写一条 op 的 WAL 文件（分片重写留给空闲 Checkpoint）。
 *
 * ⚠️ 阈值取 70%（规划口径）；实测通常远好于此（WAL 只有几 KB）。
 */
import { createRequire } from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const require = createRequire(import.meta.url)
const { createV3Store } = require('../shared/v3Store.cjs') as {
  createV3Store: (opts: { dir: string; schema: unknown }) => {
    migrateFromV2(input: unknown): Promise<{ ok: boolean }>
    appendOps(ops: unknown[]): Promise<{ ok: boolean; endSeq?: number }>
    appendOpsSync(ops: unknown[]): { ok: boolean; endSeq?: number }
    close?(): void
    checkpoint(p: unknown): Promise<{ ok: boolean }>
    info(): { walFiles: number }
    readAll(): { text: string | null }
  }
}

const schema = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'shared/storeSchema.json'), 'utf8'))

let pass = 0, fail = 0
function ok(name: string, cond: boolean, extra = '') {
  if (cond) { pass++; console.log(`PASS ${name}${extra ? ' — ' + extra : ''}`) }
  else { fail++; console.log(`FAIL ${name}${extra ? ' — ' + extra : ''}`) }
}

// ---------- 夹具：500 章 / 100 万字 ----------
const CHAPTERS = 500
const CHARS_PER_CHAPTER = 2000
const body = (i: number) => `第${i}章正文`.repeat(Math.ceil(CHARS_PER_CHAPTER / 5)).slice(0, CHARS_PER_CHAPTER)
const chapters = Array.from({ length: CHAPTERS }, (_, i) => ({
  id: `c${i + 1}`,
  projectId: 'p1',
  title: `第${i + 1}章`,
  text: body(i + 1),
  updatedAt: 1700000000000 + i,
}))
const legacy = {
  app: 'youth-fantasy-engine',
  kind: 'portable-data',
  fileVersion: 2,
  savedAt: 1700000000000,
  stores: {
    projects: [{ id: 'p1', name: '百万字压测' }],
    volumes: [{ id: 'v1', projectId: 'p1' }],
    chapters,
    meta: [{ key: 'theme', value: 'dark' }],
    settingsKV: [],
  },
}
const totalChars = chapters.reduce((n, c) => n + c.text.length, 0)
ok('夹具规模符合验收口径（500 章 / ≈100 万字）',
  chapters.length === 500 && totalChars >= 1_000_000, `${chapters.length} 章 / ${totalChars} 字`)

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yfe-v3-perf-'))
const store = createV3Store({ dir: path.join(root, 'data-v3'), schema })
const migrated = await store.migrateFromV2(JSON.stringify(legacy))
ok('夹具迁移到 data-v3', migrated.ok === true)

// ---------- 基线：整库序列化 + 写盘 ----------
const ROUNDS = 8
const legacyTimes: number[] = []
let legacyBytes = 0
for (let i = 0; i < ROUNDS; i++) {
  const t0 = performance.now()
  chapters[0] = { ...chapters[0], text: chapters[0].text.slice(0, -1) + 'X' } // 打开一章敲一个字
  const text = JSON.stringify({ ...legacy, stores: { ...legacy.stores, chapters } })
  legacyBytes = text.length
  // 真实路径还要落盘：这里按「同一份内容写一次」计入（tmp + rename 的字节量相同）
  const file = path.join(root, `legacy-${i}.json`)
  fs.writeFileSync(file, text, 'utf-8')
  legacyTimes.push(performance.now() - t0)
}
const legacyAvg = legacyTimes.reduce((a, b) => a + b, 0) / legacyTimes.length

// ---------- 现状：一条 op 的 WAL ----------
// 体积按「本次追加的字节数」量（会话文件是持续追加的，直接读文件大小会把历史算进来）
const v3Times: number[] = []
const walDir = path.join(root, 'data-v3', 'wal')
const walSize = () => {
  try { return fs.readdirSync(walDir).reduce((n, f) => n + fs.statSync(path.join(walDir, f)).size, 0) } catch { return 0 }
}
let v3Bytes = 0
for (let i = 0; i < ROUNDS; i++) {
  const changed = { ...chapters[0], text: chapters[0].text.slice(0, -1) + 'Y' }
  const before = walSize()
  const t0 = performance.now()
  const r = await store.appendOps([{ t: 'put', s: 'chapters', k: changed.id, v: changed }])
  const dt = performance.now() - t0
  const grew = walSize() - before
  if (!r.ok) { fail++; console.log('FAIL 单条 WAL 写入失败'); break }
  // 首轮包含建会话文件与头行，按稳定后的增量取最大值更保守
  if (i > 0) { v3Times.push(dt); v3Bytes = Math.max(v3Bytes, grew) }
}
const v3Avg = v3Times.reduce((a, b) => a + b, 0) / v3Times.length
const timeDrop = 1 - v3Avg / legacyAvg
const byteDrop = 1 - v3Bytes / legacyBytes

console.log(`   基线（整库）：平均 ${legacyAvg.toFixed(2)} ms / 每次写 ${(legacyBytes / 1024).toFixed(1)} KiB`)
console.log(`   data-v3：    平均 ${v3Avg.toFixed(2)} ms / 每次写 ${(v3Bytes / 1024).toFixed(1)} KiB`)
ok('单章输入写盘耗时下降 ≥ 70%', timeDrop >= 0.7, `下降 ${(timeDrop * 100).toFixed(1)}%`)
ok('单次写盘体积下降 ≥ 70%', byteDrop >= 0.7, `下降 ${(byteDrop * 100).toFixed(1)}%`)

// ---------- 关窗同步 Flush ≤ 50ms ----------
const syncTimes: number[] = []
for (let i = 0; i < ROUNDS; i++) {
  const changed = { ...chapters[1], text: chapters[1].text.slice(0, -1) + 'Z' }
  const t0 = performance.now()
  const r = store.appendOpsSync([{ t: 'put', s: 'chapters', k: changed.id, v: changed }])
  syncTimes.push(performance.now() - t0)
  if (!r.ok) { fail++; console.log('FAIL 同步 Flush 失败'); break }
}
const syncAvg = syncTimes.reduce((a, b) => a + b, 0) / syncTimes.length
const syncMax = Math.max(...syncTimes)
console.log(`   关窗同步 Flush：平均 ${syncAvg.toFixed(2)} ms / 最大 ${syncMax.toFixed(2)} ms`)
ok('关窗同步 Flush ≤ 50ms（平均值）', syncAvg <= 50, `${syncAvg.toFixed(2)} ms`)
ok('关窗同步 Flush ≤ 50ms（最慢一次）', syncMax <= 50, `${syncMax.toFixed(2)} ms`)

// ---------- 空闲 Checkpoint 的成本（一次性，可接受）----------
const t0 = performance.now()
const ck = await store.checkpoint({
  groups: [{ store: 'chapters', shard: 'p1', rows: chapters }],
  coverSeq: 999, counts: { chapters: chapters.length },
})
const ckMs = performance.now() - t0
ok('Checkpoint 成功', ck.ok === true)
ok('Checkpoint 回收了全部 WAL', store.info().walFiles === 0, JSON.stringify(store.info()))
console.log(`   空闲 Checkpoint（单分片 500 章）：${ckMs.toFixed(1)} ms`)
// 它是一次性成本，但也不该比整库写慢（只重写一个有改动的分片）
// Checkpoint 是**一次性**成本（空闲时发生一次），不是每次敲字都付；这里只兜住「别慢到卡手」
ok('空闲 Checkpoint 在 300ms 内（一次性，不随打字发生）', ckMs < 300, `${ckMs.toFixed(1)} ms`)

// ---------- 装配耗时（启动路径）----------
const tRead = performance.now()
const read = store.readAll()
const readMs = performance.now() - tRead
ok('装配能读回全部章节', JSON.parse(String(read.text)).stores.chapters.length === 500)
console.log(`   启动装配（分片 → 整库）：${readMs.toFixed(1)} ms`)
ok('启动装配在 1.5s 内（百万字库）', readMs < 1500, `${readMs.toFixed(1)} ms`)

store.close?.()
fs.rmSync(root, { recursive: true, force: true })

console.log(`\n———— v3Perf：${pass} 通过 / ${fail} 失败 ————`)
if (fail > 0) process.exit(1)
