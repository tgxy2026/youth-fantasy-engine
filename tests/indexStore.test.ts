/**
 * 可重建本地索引层（index.sqlite）专项验收与自愈门禁（3.8.0 · Phase S4-1）
 *
 * 覆盖：
 *   ① 基准验证：node:sqlite + WAL + FTS5 trigram（500 章 / 10,000 条 aiRuns 分页 ≤ 20ms）
 *   ② 删库自愈：删掉 index.sqlite / -wal / -shm 后重启，从 shards + WAL 自动无损重建
 *   ③ 损坏自愈：损坏 index.sqlite 文件头后自动重建；schemaDigest / sourceKey 切换自动重建
 *   ④ 增量同步：applyOps（put / del）准确同步记录与 FTS5；中文 1–2 字与 ≥3 字均能命中
 *   ⑤ 派生隔离：索引写异常只置 stale，绝不向 v3 源库写回或阻断主写路径
 *   ⑥ 接线红线：索引固定落在 userData/cache 或临时目录，不进数据目录/同步目录、不随 setDataPath 搬迁
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const STORE_SCHEMA = require('../shared/storeSchema.json')
const { createV3Store } = require('../shared/v3Store.cjs')
const { createIndexStore } = require('../shared/indexStore.cjs')
const { createDesktopIndexManager } = require('../electron/indexIpc.cjs')

let pass = 0, fail = 0
function ok(name: string, cond: boolean, extra = '') {
  if (cond) { pass++; console.log(`PASS ${name}`) }
  else { fail++; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'yfe-s4-index-'))
try {
  // ---------- ① 造 500 章 + 10,000 条 aiRuns 压测库 ----------
  const dataDir = path.join(tmpRoot, 'data-a')
  const v3Dir = path.join(dataDir, 'data-v3')
  const cacheDir = path.join(tmpRoot, 'cache')
  const dbFile = path.join(cacheDir, 'index.sqlite')

  const chapters = Array.from({ length: 500 }, (_, i) => ({
    id: `ch_${i}`,
    projectId: i < 400 ? 'proj_main' : 'proj_side',
    volumeId: `vol_${Math.floor(i / 50)}`,
    title: `第 ${i + 1} 章 ${i === 123 ? '灵气复苏的开端' : '玄幻日常'}`,
    summary: i === 250 ? '伏笔：剑心觉醒于南荒秘境' : `第 ${i + 1} 章摘要`,
    content: i === 123
      ? '主角在清晨感受到天地灵气正在复苏，古老石碑微微震动。'
      : `第 ${i + 1} 章正文，讲述修行与旅途故事。${'修行之路漫长而精彩，'.repeat(80)}`,
    order: i,
    wordCount: 800,
    updatedAt: 1700000000000 + i * 1000,
  }))
  const aiRuns = Array.from({ length: 10000 }, (_, i) => ({
    id: `run_${String(i).padStart(5, '0')}`,
    projectId: i % 2 === 0 ? 'proj_main' : 'proj_side',
    kind: 'continue',
    title: `任务 ${i}`,
    status: i % 10 === 0 ? 'failed' : 'done',
    startedAt: 1700000000000 + i * 1000,
    finishedAt: 1700000001500 + i * 1000,
    error: '',
    calls: [],
    candidates: [],
  }))

  const v3 = createV3Store({ dir: v3Dir, schema: STORE_SCHEMA })
  const mig = await v3.migrateFromV2(JSON.stringify({
    app: 'youth-fantasy-engine',
    kind: 'portable-data',
    fileVersion: 2,
    savedAt: Date.now(),
    stores: {
      projects: [{ id: 'proj_main', name: '主线作品' }, { id: 'proj_side', name: '番外' }],
      chapters,
      aiRuns,
      tableRows: [{ id: 'row_1', projectId: 'proj_main', tabId: 'terms', data: { 名称: '灵石', 说明: '高纯度灵气结晶' } }],
    },
  }))
  ok('① v3 测试库初始化成功', mig.ok === true)

  const index = createIndexStore({ dbFile, schema: STORE_SCHEMA })
  ok('① node:sqlite 运行环境可用', index.available() === true)

  const t0 = performance.now()
  const r1 = index.ensureReady({
    sourceKey: path.join(dataDir, 'youth-fantasy-engine-data.json'),
    revision: v3.currentRevision() || '',
    loadStores: () => v3.assemble()?.data?.stores ?? null,
  })
  const buildMs = performance.now() - t0
  ok('① 初次全量重建成功', r1.ok === true && r1.rebuilt === true)
  console.log(`  · 500 章 + 10,000 aiRuns 建库耗时: ${buildMs.toFixed(2)}ms`)

  // 再次 ensureReady 应命中缓存不重建
  const r2 = index.ensureReady({
    sourceKey: path.join(dataDir, 'youth-fantasy-engine-data.json'),
    revision: v3.currentRevision() || '',
    loadStores: () => { throw new Error('命中缓存时不该重读分片') },
  })
  ok('① 修订版一致时直接命中缓存（不重读分片）', r2.ok === true && r2.rebuilt === false)

  // ---------- 10,000 条 aiRuns 分页实测 ≤ 20ms ----------
  const p0 = performance.now()
  const page1 = index.queryPage('aiRuns', { index: 'projectId', value: 'proj_main', orderBy: 'startedAt', order: 'desc', limit: 50 })
  const page1Ms = performance.now() - p0
  const page2 = index.queryPage('aiRuns', { index: 'projectId', value: 'proj_main', orderBy: 'startedAt', order: 'desc', after: page1.nextCursor!, limit: 50 })
  ok(`① 10,000 条 aiRuns 第 1 页分页耗时 ${page1Ms.toFixed(2)}ms ≤ 20ms`, page1Ms <= 20 && page1.total === 5000 && page1.items.length === 50 && page1.hasMore)
  ok('① aiRuns 降序 + 键集游标翻页连续不重不漏',
    Number((page1.items[0] as { startedAt: number }).startedAt) > Number((page1.items[49] as { startedAt: number }).startedAt)
    && Number((page1.items[49] as { startedAt: number }).startedAt) > Number((page2.items[0] as { startedAt: number }).startedAt)
    && page2.items.length === 50)
  ok('① countByIndex 准确计数', index.countByIndex('aiRuns', 'projectId', 'proj_main') === 5000 && index.countByIndex('chapters', 'projectId', 'proj_main') === 400)

  // ---------- FTS5 trigram + 中文双字回退 ----------
  type FtsHit = { pk: string }
  const f0 = performance.now()
  const ftsLong: FtsHit[] = index.searchFts({ projectId: 'proj_main', query: '灵气复苏', stores: ['chapters'] })
  const ftsMs = performance.now() - f0
  const ftsShort: FtsHit[] = index.searchFts({ projectId: 'proj_main', query: '灵气', stores: ['chapters', 'tableRows'] })
  const ftsSummary: FtsHit[] = index.searchFts({ projectId: 'proj_main', query: '剑心觉醒', stores: ['chapters'] })
  ok(`① 500 章 FTS5 trigram 检索耗时 ${ftsMs.toFixed(2)}ms ≤ 20ms`, ftsMs <= 20 && ftsLong.some((h) => h.pk === 'ch_123'))
  ok('① 中文双字检索自动回退 instr 且同时命中章节与设定表', ftsShort.some((h) => h.pk === 'ch_123') && ftsShort.some((h) => h.pk === 'row_1'))
  ok('① 摘要命中也能定位章节', ftsSummary.some((h) => h.pk === 'ch_250'))

  // ---------- ② 删掉 index.sqlite 后自愈重建 ----------
  index.close()
  for (const s of ['', '-wal', '-shm']) {
    try { fs.unlinkSync(dbFile + s) } catch { /* ignore */ }
  }
  ok('② index.sqlite 已被物理删除', !fs.existsSync(dbFile))
  const healed = index.ensureReady({
    sourceKey: path.join(dataDir, 'youth-fantasy-engine-data.json'),
    revision: v3.currentRevision() || '',
    loadStores: () => v3.assemble()?.data?.stores ?? null,
  })
  ok('② 删库后重启自动无损重建', healed.ok === true && healed.rebuilt === true && fs.existsSync(dbFile))
  ok('② 重建后分页与检索结果 100% 一致',
    index.countByIndex('aiRuns', 'projectId', 'proj_main') === 5000
    && (index.searchFts({ projectId: 'proj_main', query: '灵气复苏' }) as FtsHit[]).some((h) => h.pk === 'ch_123'))

  // ---------- ③ 损坏与路径切换自愈 ----------
  index.close()
  fs.writeFileSync(dbFile, 'CORRUPTED_BYTES_0000', 'utf8')
  const fromCorrupt = index.ensureReady({
    sourceKey: path.join(dataDir, 'youth-fantasy-engine-data.json'),
    revision: v3.currentRevision() || '',
    loadStores: () => v3.assemble()?.data?.stores ?? null,
  })
  ok('③ 索引文件损坏后自动清除并重建', fromCorrupt.ok === true && fromCorrupt.rebuilt === true)

  const switched = index.ensureReady({
    sourceKey: path.join(tmpRoot, 'data-b', 'youth-fantasy-engine-data.json'),
    revision: 'rev-b',
    loadStores: () => ({
      chapters: [{ id: 'b1', projectId: 'pb', volumeId: 'vb', title: '新目录第一章', summary: '', content: '全新数据目录正文内容', order: 0 }],
      aiRuns: [],
    }),
  })
  ok('③ setDataPath 切换目录后自动按新源重建（索引不搬、内容切换）',
    switched.ok === true && switched.rebuilt === true
    && index.countByIndex('chapters', 'projectId', 'proj_main') === 0
    && index.countByIndex('chapters', 'projectId', 'pb') === 1)

  // ---------- ④ 增量 applyOps（put / del） ----------
  const newRun = { id: 'run_live', projectId: 'pb', kind: 'creative', title: '实时测试', status: 'done', startedAt: 1800000000000, finishedAt: 1800000001000, error: '', calls: [], candidates: [] }
  const newCh = { id: 'b2', projectId: 'pb', volumeId: 'vb', title: '新增第二章', summary: '', content: '星辰大海的征途从此开始', order: 1 }
  const opRes = index.applyOps(
    [
      { t: 'put', s: 'aiRuns', k: 'run_live', v: newRun },
      { t: 'put', s: 'chapters', k: 'b2', v: newCh },
      { t: 'del', s: 'chapters', k: 'b1' },
    ],
    { sourceKey: path.join(tmpRoot, 'data-b', 'youth-fantasy-engine-data.json'), revision: 'rev-b-2' },
  )
  ok('④ applyOps 增量同步生效', opRes.ok === true
    && index.countByIndex('aiRuns', 'projectId', 'pb') === 1
    && index.countByIndex('chapters', 'projectId', 'pb') === 1
    && (index.searchFts({ projectId: 'pb', query: '星辰大海' }) as FtsHit[]).some((h) => h.pk === 'b2')
    && index.searchFts({ projectId: 'pb', query: '全新数据目录' }).length === 0)

  // ---------- ⑤ 派生隔离 + 不进数据目录 ----------
  ok('⑤ 索引目录独立于数据目录（data-a 下不存在 index.sqlite）',
    !fs.existsSync(path.join(dataDir, 'index.sqlite')) && !fs.existsSync(path.join(v3Dir, 'index.sqlite')))
  const mgr = createDesktopIndexManager({
    cacheDir,
    schema: STORE_SCHEMA,
    getSource: () => ({ dataFilePath: path.join(dataDir, 'youth-fantasy-engine-data.json'), v3Store: v3 }),
  })
  // Checkpoint 轮转版本后，noteRevision 应刷新 _meta.sourceRevision，避免下次启动误触发全量重建
  index.ensureReady({
    sourceKey: path.join(dataDir, 'youth-fantasy-engine-data.json'),
    revision: 'rev-pre-ckpt',
    loadStores: () => v3.assemble()?.data?.stores ?? null,
  })
  const noteRes = index.noteRevision({
    sourceKey: path.join(dataDir, 'youth-fantasy-engine-data.json'),
    revision: 'rev-post-ckpt',
  })
  const afterCkpt = index.ensureReady({
    sourceKey: path.join(dataDir, 'youth-fantasy-engine-data.json'),
    revision: 'rev-post-ckpt',
    loadStores: () => { throw new Error('不应再次触发全量重建') },
  })
  ok('⑤ Checkpoint 轮转 revision 后 noteRevision 免除下次启动无意义重建',
    noteRes.ok === true && afterCkpt.ok === true && afterCkpt.rebuilt === false)
  const badRebuild = mgr.rebuildAfterReplace({ dataFilePath: path.join(dataDir, 'youth-fantasy-engine-data.json'), revision: 'x', text: 'NOT_JSON' })
  ok('⑤ 异常数据重建失败只返回错误并标 stale，不抛异常、不改 v3', badRebuild.ok === false && v3.exists())
  mgr.close()
  index.close()
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true })
}

  // ---------- ⑥ 冷重建非阻塞治理（3.8.4 · 第 16 批） ----------
  {
    const asyncDb = path.join(tmpRoot, 'cache', 'index-async.sqlite')
    const idx = createIndexStore({ dbFile: asyncDb, schema: STORE_SCHEMA })
    const many = Array.from({ length: 900 }, (_, i) => ({
      id: `ac_${i}`, projectId: 'pa', volumeId: 'va', title: `异步章 ${i}`, summary: '', content: `正文 ${i}`, order: i,
    }))
    const yielded = { value: false }
    const marker = new Promise<void>(resolve => setImmediate(() => { yielded.value = true; resolve() }))
    const p1 = idx.rebuildBatched({ sourceKey: path.join(tmpRoot, 'async-data.json'), revision: 'r1', stores: { chapters: many } })
    ok('⑥ 重建一开始即标记 rebuilding（后续请求据此回退，不抢写）', idx.status().rebuilding === true)
    const p2 = idx.rebuildBatched({ sourceKey: path.join(tmpRoot, 'async-data.json'), revision: 'r1', stores: { chapters: many } })
    ok('🔴 并发重建防重入：两次调用共享同一个 Promise', p1 === p2)
    await marker
    ok('🔴 分批重建中途让出事件循环（大批量不再独占主线程）', yielded.value === true)
    const done = await p1
    ok('⑥ 分批重建最终成功且行数完整', done.ok === true && idx.countByIndex('chapters', 'projectId', 'pa') === 900)
    ok('⑥ 成功后状态复位（rebuilding=false / failureCount=0 / 无退避）',
      idx.status().rebuilding === false && idx.status().failureCount === 0 && idx.status().retryAfterMs === 0)

    // 失败退避：用自引用记录让 JSON.stringify 抛错，模拟坏数据而非磁盘故障
    const badDb = path.join(tmpRoot, 'cache', 'index-bad.sqlite')
    const bad = createIndexStore({ dbFile: badDb, schema: STORE_SCHEMA })
    const cyclic: Record<string, unknown> = { id: 'bad', projectId: 'px', title: '坏', summary: '', content: '' }
    cyclic.self = cyclic
    const first = await bad.ensureReadyAsync({
      sourceKey: path.join(tmpRoot, 'bad-data.json'), revision: 'bad',
      loadStores: () => ({ chapters: [cyclic] }),
    })
    ok('🔴 重建失败只记录状态，不抛给调用方', first.ok === false && bad.status().failureCount >= 1)
    ok('🔴 失败后进入退避窗口（status 可查询 retryAfterMs）', bad.status().retryAfterMs > 0)
    let retriedLoader = 0
    const second = await bad.ensureReadyAsync({
      sourceKey: path.join(tmpRoot, 'bad-data.json'), revision: 'bad',
      loadStores: () => { retriedLoader++; return { chapters: [cyclic] } },
    })
    ok('🔴 退避期内不再重复触发全量重建',
      second.ok === false && (second as { backoff?: boolean }).backoff === true && retriedLoader === 0,
      JSON.stringify({ second, retriedLoader, status: bad.status() }))
    bad.close(); idx.close()
  }

console.log(`\n———— indexStore：${pass} 通过 / ${fail} 失败 ————`)
if (fail > 0) process.exit(1)
