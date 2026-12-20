/**
 * CAS 内容寻址仓闸（3.8.0 · Phase S3）
 *
 * 验收口径是「20 份百万字备份的磁盘占用增幅比 S2 下降 ≥65%」，所以这里的核心断言是
 * **真实磁盘字节数**，不是调用次数。另外三条红线各有用例：
 *   ① 原样还原（嵌套 / 中文 / emoji / 超长 base64 串都逐字节回来）；
 *   ② 块不可变 + 复用（同名块只落盘一次）；
 *   ③ GC 两阶段：只删「未引用且过宽限期」的块，且清扫前会重新标记。
 */
import { createRequire } from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const require = createRequire(import.meta.url)
const { createCasStore } = require('../shared/casStore.cjs') as {
  createCasStore: (o: { root: string }) => CasStore
}
interface CasStore {
  write(store: string, id: string, text: string): Promise<{ ok: boolean; error?: string; sha256?: string; size?: number; chunks?: number; stored?: number; reused?: number }>
  read(store: string, id: string): { ok: boolean; text?: string; missing?: boolean; error?: string; legacy?: boolean; missingChunk?: boolean; corruptManifest?: boolean }
  remove(store: string, id: string): Promise<{ ok: boolean }>
  listIds(store: string): { ok: boolean; ids: string[] }
  verify(store: string, id: string): { ok: boolean; chunks?: number; missing?: number | boolean; error?: string; legacy?: boolean; missingAny?: boolean; corruptManifest?: boolean }
  migrateLegacy(store: string, id: string): Promise<{ ok: boolean; migrated?: boolean }>
  gcPlan(o?: { graceMs?: number; now?: number }): {
    ok: boolean; safe?: boolean; chunks: number; referenced: number; totalBytes: number; orphanBytes: number
    corruptManifests?: { store: string; id: string; error: string }[]
    orphans: { hash: string; size: number; ageMs: number }[]; releasable: string[]
  }
  gcRun(hashes: string[], o?: { graceMs?: number; now?: number }): Promise<{ ok: boolean; deleted: number; freed: number; blocked: number; skipped: number; error?: string; corruptManifests?: unknown[] }>
  stats(): { chunks: number; bytes: number; manifests: number }
}

let pass = 0, fail = 0
function ok(name: string, cond: boolean, extra = '') {
  if (cond) { pass++; console.log(`PASS ${name}${extra ? ' — ' + extra : ''}`) }
  else { fail++; console.log(`FAIL ${name}${extra ? ' — ' + extra : ''}`) }
}

const tmpRoot = () => fs.mkdtempSync(path.join(os.tmpdir(), 'yfe-cas-'))

// ---------- ① 原样还原 ----------
{
  const root = tmpRoot()
  const cas = createCasStore({ root })
  const payload = {
    id: 'b1',
    projectId: 'p1',
    kind: 'text',
    bundle: {
      project: { id: 'p1', name: '长夜', tags: ['玄幻', '群像'], nested: { a: [1, 2, { b: null }] } },
      chapters: Array.from({ length: 40 }, (_, i) => ({
        id: `c${i}`, title: `第${i + 1}章`, text: `正文${i}——含中文标点「」，emoji 😀🎐，制表符\t换行\n`.repeat(20),
      })),
    },
    media: { blobs: { img1: 'data:image/png;base64,' + 'A'.repeat(200_000) } },
    mediaLinks: [{ target: '角色A', ref: 'img1' }],
  }
  const text = JSON.stringify(payload)
  const w = await cas.write('backupPayloads', 'b1', text)
  ok('① 写入成功', w.ok === true, String(w.error))
  ok('① 拆成了多个块', (w.chunks ?? 0) > 1, String(w.chunks))
  const r1 = await cas.read('backupPayloads', 'b1')
  ok('① 读回成功', r1.ok === true, String(r1.error))
  ok('① 语义逐字段一致', JSON.stringify(JSON.parse(String(r1.text))) === JSON.stringify(payload))
  ok('① 指纹由内容决定（同内容再写一次指纹不变）',
    (await cas.write('backupPayloads', 'b1copy', text)).sha256 === w.sha256,
    `${w.sha256?.slice(0, 8)}`)
  fs.rmSync(root, { recursive: true, force: true })
}

// ---------- ② 去重收益（S3 验收口径）----------
{
  const root = tmpRoot()
  const cas = createCasStore({ root })
  const CHAPTERS = 500
  const PER = 2000
  // 伪随机但确定的正文：既不是重复串（gzip 拿不到 100 倍），又每次生成完全一致
  // 🔴 必须用 Math.imul：直接乘会让中间值超过 2^53 丢失精度，序列退化成短周期，
  //    那样 gzip 能把整本书压到几十 KB，指标看起来漂亮但完全不可信（本轮踩过）
  let seed = 20261129
  const rnd = () => {
    seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff
    return seed / 0x7fffffff
  }
  const POOL = '天地玄黄宇宙洪荒日月盈昃辰宿列张寒来暑往秋收冬藏闰余成岁律吕调阳云腾致雨露结为霜金生丽水玉出昆冈剑号巨阙珠称夜光果珍李柰菜重芥姜'
  const makeText = (n: number) => {
    let out = ''
    while (out.length < n) out += POOL[Math.floor(rnd() * POOL.length)]
    return out.slice(0, n)
  }
  const baseTexts = Array.from({ length: CHAPTERS }, () => makeText(PER))
  const makeBook = (rev: number) => ({
    id: 'b', projectId: 'p1', kind: 'text',
    bundle: {
      project: { id: 'p1', name: '百万字' },
      chapters: baseTexts.map((t, i) => ({
        id: `c${i}`,
        projectId: 'p1',
        title: `第${i + 1}章`,
        // 每份备份只改第 1 章的开头，其余章逐字节相同
        text: i === 0 ? `改动${rev}-` + t.slice(8) : t,
      })),
    },
  })
  const one = JSON.stringify(makeBook(1))
  const baseline = Buffer.byteLength(one, 'utf8')
  // S2 基线：20 份整包各存一份（不压缩，作为对照的最保守值）
  const s2Total = baseline * 20
  for (let i = 1; i <= 20; i++) {
    const r = await cas.write('backupPayloads', `b${i}`, JSON.stringify(makeBook(i)))
    if (!r.ok) { fail++; console.log('FAIL ② 第 ' + i + ' 份写入失败：' + r.error); break }
  }
  const st = cas.stats()
  const drop = 1 - st.bytes / s2Total
  // 对照二：只压缩不去重（每份独立 gzip）——把「gzip 的功劳」和「去重的功劳」分开看
  const zlib = await import('node:zlib')
  const gzipOnly = Array.from({ length: 20 }, (_, i) => zlib.gzipSync(Buffer.from(JSON.stringify(makeBook(i + 1)), 'utf8'), { level: 6 }).length)
    .reduce((a, b) => a + b, 0)
  const dedupGain = 1 - st.bytes / gzipOnly
  console.log(`   单份 ${(baseline / 1024).toFixed(1)} KiB × 20 = ${(s2Total / 1024 / 1024).toFixed(2)} MiB（S2 原始 JSON）`)
  console.log(`   只压缩不去重 ${(gzipOnly / 1024 / 1024).toFixed(2)} MiB`)
  console.log(`   CAS 实际占用 ${(st.bytes / 1024 / 1024).toFixed(2)} MiB（${st.chunks} 块 / ${st.manifests} 清单，去重再省 ${(dedupGain * 100).toFixed(1)}%）`)
  ok('② 磁盘占用较 S2 下降 ≥ 65%', drop >= 0.65, `下降 ${(drop * 100).toFixed(1)}%`)
  ok('② 去重本身（不含压缩）也带来实质收益', dedupGain >= 0.5, `再降 ${(dedupGain * 100).toFixed(1)}%`)
  ok('② 20 份都登记了清单', st.manifests === 20, String(st.manifests))
  // 抽查最后一份读回正确（只改了第 1 章）
  const last = JSON.parse(String((await cas.read('backupPayloads', 'b20')).text))
  ok('② 最新一份内容正确',
    last.bundle.chapters[0].text.startsWith('改动20-')
    && last.bundle.chapters[100].text === baseTexts[100])
  fs.rmSync(root, { recursive: true, force: true })
}

// ---------- ③ GC 两阶段 ----------
{
  const root = tmpRoot()
  const cas = createCasStore({ root })
  // 每章 ~48KB：单块上限 96KB ⇒ 一份载荷被切成多块，且前两章在两份里完全相同
  const big = (ch: string) => ch.repeat(120_000)
  const a = { id: 'a', bundle: { chapters: [{ id: 'x', text: big('A') }, { id: 'y', text: big('B') }] } }
  const b = { id: 'b', bundle: { chapters: [{ id: 'x', text: big('A') }, { id: 'z', text: big('C') }] } }
  await cas.write('backupPayloads', 'a', JSON.stringify(a))
  await cas.write('backupPayloads', 'b', JSON.stringify(b))

  const plan0 = cas.gcPlan({ graceMs: 0 })
  ok('③ 有共享块时孤儿为 0', plan0.orphans.length === 0, JSON.stringify(plan0.orphans.length))
  // 🔴 注意：cas 目录里的文件本来就按内容去重，`referenced === chunks` 是正常状态。
  //    「确实共享了」要看**逻辑块数**（各清单 chunks 之和）> **物理文件数**。
  const rawChunkSum = ['a', 'b'].reduce((n, id) => {
    const m = JSON.parse(fs.readFileSync(path.join(root, 'manifests', 'backupPayloads', `${id}.json`), 'utf-8'))
    return n + m.chunks.length
  }, 0)
  ok('③ 两份载荷共享了物理块', rawChunkSum > plan0.chunks, `逻辑 ${rawChunkSum} 块 / 物理 ${plan0.chunks} 块`)

  await cas.remove('backupPayloads', 'a')
  const plan1 = cas.gcPlan({ graceMs: 0 })
  ok('③ 删清单后出现孤儿块', plan1.orphans.length > 0, String(plan1.orphans.length))
  const run1 = await cas.gcRun(plan1.releasable, { graceMs: 0 })
  ok('③ 清扫删掉了孤儿块', run1.deleted > 0, JSON.stringify(run1))
  ok('③ 共享块没被误删（b 仍可读）', (await cas.read('backupPayloads', 'b')).ok === true)
  ok('③ a 已不可读（清单没了）', (await cas.read('backupPayloads', 'a')).missing === true)

  // 宽限期：刚写的块即使未被引用也不许删
  const fresh = { id: 'c', bundle: { chapters: [{ id: 'w', text: 'W'.repeat(1000) }] } }
  await cas.write('backupPayloads', 'c', JSON.stringify(fresh))
  await cas.remove('backupPayloads', 'c')
  const plan2 = cas.gcPlan({ graceMs: 60_000 })
  ok('③ 宽限期内的孤儿不计入可回收', plan2.releasable.length === 0, JSON.stringify(plan2.releasable.length))
  const run2 = await cas.gcRun([...plan2.orphans.map(o => o.hash)], { graceMs: 60_000 })
  ok('③ 强制按旧名单清扫也会被宽限期挡住', run2.blocked > 0 && run2.deleted === 0, JSON.stringify(run2))
  const run3 = await cas.gcRun([...plan2.orphans.map(o => o.hash)], { graceMs: 0 })
  ok('③ 宽限期过后可回收', run3.deleted > 0, JSON.stringify(run3))
  fs.rmSync(root, { recursive: true, force: true })
}

// ---------- ④ 并发交错：写块未落清单时 GC 不得删 ----------
{
  const root = tmpRoot()
  const cas = createCasStore({ root })
  await cas.write('backupPayloads', 'old', JSON.stringify({ id: 'old', bundle: { chapters: [{ id: 'k', text: 'K'.repeat(2000) }] } }))
  const plan = cas.gcPlan({ graceMs: 0 })
  // 模拟「新备份正在写入」：块已落盘、清单还没写
  const inflight = JSON.stringify({ id: 'new', bundle: { chapters: [{ id: 'n', text: 'N'.repeat(2000) }] } })
  const parts = (cas as unknown as { splitIntoChunks?: unknown }).splitIntoChunks
  void parts
  // 直接借用 write 但立刻删掉清单，等价于「清单未落盘」的中间态
  await cas.write('backupPayloads', 'inflight', inflight)
  fs.rmSync(path.join(root, 'manifests', 'backupPayloads', 'inflight.json'), { force: true })
  const runOld = await cas.gcRun(plan.releasable, { graceMs: 0 })
  ok('④ 旧名单清扫不影响别人', runOld.deleted >= 0, JSON.stringify(runOld))
  const stillThere = cas.gcPlan({ graceMs: 60_000 })
  ok('④ 中间态块在宽限期内不会被删',
    stillThere.orphans.length > 0 && stillThere.releasable.length === 0,
    JSON.stringify({ orphans: stillThere.orphans.length, releasable: stillThere.releasable.length }))
  // 清单补上之后，这些块重新被引用
  await cas.write('backupPayloads', 'inflight', inflight)
  const after = cas.gcPlan({ graceMs: 0 })
  ok('④ 清单补上后不再算孤儿', after.orphans.length === 0, JSON.stringify(after.orphans.length))
  fs.rmSync(root, { recursive: true, force: true })
}

// ---------- ⑤ 缺块与校验 ----------
{
  const root = tmpRoot()
  const cas = createCasStore({ root })
  const big = { id: 'v', bundle: { chapters: Array.from({ length: 30 }, (_, i) => ({ id: `c${i}`, text: 'X'.repeat(4000) })) } }
  const w = await cas.write('backupPayloads', 'v', JSON.stringify(big))
  ok('⑤ 写入成功', w.ok === true)
  const v1 = cas.verify('backupPayloads', 'v')
  ok('⑤ 完整时校验通过', v1.ok === true && v1.missing === 0, JSON.stringify(v1))
  // 删掉一个块
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifests', 'backupPayloads', 'v.json'), 'utf-8'))
  const victim = manifest.chunks[1]
  fs.rmSync(path.join(root, 'cas', String(victim).slice(0, 2), `${victim}.gz`), { force: true })
  const v2 = cas.verify('backupPayloads', 'v')
  ok('⑤ 缺块时校验失败并报数量', v2.ok === false && v2.missing === 1, JSON.stringify(v2))
  const r = await cas.read('backupPayloads', 'v')
  ok('⑤ 读缺块载荷必须失败（绝不返回半份）', r.ok === false && r.missingChunk === true)
  fs.rmSync(root, { recursive: true, force: true })
}

// ---------- ⑥ 老位置渐进迁移 ----------
{
  const root = tmpRoot()
  const cas = createCasStore({ root })
  const legacyDir = path.join(root, 'backupPayloads')
  fs.mkdirSync(legacyDir, { recursive: true })
  const legacyText = JSON.stringify({ id: 'L1', bundle: { chapters: [{ id: 'c', text: '老位置' }] } })
  fs.writeFileSync(path.join(legacyDir, 'L1.json'), legacyText, 'utf-8')

  const r0 = await cas.read('backupPayloads', 'L1')
  ok('⑥ 迁移前可直接读老文件', r0.ok === true && r0.legacy === true, JSON.stringify({ ok: r0.ok, legacy: r0.legacy }))
  const ids0 = cas.listIds('backupPayloads').ids
  ok('⑥ 列 id 同时包含老位置与清单', ids0.includes('L1'), JSON.stringify(ids0))

  const m = await cas.migrateLegacy('backupPayloads', 'L1')
  ok('⑥ 迁移成功', m.ok === true && m.migrated === true)
  ok('⑥ 迁移后老文件已清理', !fs.existsSync(path.join(legacyDir, 'L1.json')))
  const r1 = await cas.read('backupPayloads', 'L1')
  ok('⑥ 迁移后仍可读且内容一致', r1.ok === true && JSON.parse(String(r1.text)).id === 'L1')
  const m2 = await cas.migrateLegacy('backupPayloads', 'L1')
  ok('⑥ 重复迁移幂等', m2.ok === true && m2.migrated === false)

  // 🔴 关键竞态：老文件还在 + 已有更新的写入 ⇒ 迁移绝不能把新内容盖回老内容
  const L2 = path.join(legacyDir, 'L2.json')
  fs.writeFileSync(L2, JSON.stringify({ id: 'L2', bundle: { chapters: [{ id: 'c', text: '旧内容' }] } }), 'utf-8')
  await cas.write('backupPayloads', 'L2', JSON.stringify({ id: 'L2', bundle: { chapters: [{ id: 'c', text: '新内容' }] } }))
  const m3 = await cas.migrateLegacy('backupPayloads', 'L2')
  ok('⑥ 有更新写入时迁移不执行', m3.ok === true && m3.migrated === false)
  ok('⑥ 迁移没有回滚新内容',
    String((await cas.read('backupPayloads', 'L2')).text).includes('新内容'),
    String((await cas.read('backupPayloads', 'L2')).text))
  fs.rmSync(root, { recursive: true, force: true })
}

// ---------- ⑦ 与回收交错后的字节级一致性（S3 验收：100% 一致）----------
{
  const root = tmpRoot()
  const cas = createCasStore({ root })
  const mk = (i: number) => ({
    id: `p${i}`, projectId: 'p1', kind: 'text',
    bundle: { chapters: [{ id: 'c0', text: `第${i}版-` + 'X'.repeat(300_000) }, { id: 'c1', text: 'Y'.repeat(300_000) }] },
  })
  const expected = new Map<string, string>()
  for (let i = 1; i <= 6; i++) {
    const text = JSON.stringify(mk(i))
    expected.set(`p${i}`, text)
    await cas.write('backupPayloads', `p${i}`, text)
  }
  // 删掉中间两份（模拟"作者清了几份旧备份"），再跑两阶段回收
  await cas.remove('backupPayloads', 'p2')
  await cas.remove('backupPayloads', 'p5')
  for (let round = 0; round < 3; round++) {
    const plan = cas.gcPlan({ graceMs: 0 })
    await cas.gcRun(plan.releasable, { graceMs: 0 })
  }
  // 幸存者必须**字节级**一致（不是"能解析"就算）
  let same = 0
  for (const id of ['p1', 'p3', 'p4', 'p6']) {
    const r = await cas.read('backupPayloads', id)
    if (r.ok && String(r.text) === expected.get(id)) same++
  }
  ok('⑦ 回收后幸存载荷字节级一致（4/4）', same === 4, `${same}/4`)
  ok('⑦ 已删载荷确实读不到', (await cas.read('backupPayloads', 'p2')).missing === true
    && (await cas.read('backupPayloads', 'p5')).missing === true)
  ok('⑦ 共享块仍只有一份（物理块数 < 逻辑块数）',
    cas.stats().chunks < 4 * 4, JSON.stringify(cas.stats()))
  fs.rmSync(root, { recursive: true, force: true })
}

// ---------- ⑧ snapshots / revisionPayloads：三类 cold-cas 同仓隔离 + 坏清单安全模式 ----------
{
  const root = tmpRoot()
  const cas = createCasStore({ root })
  const big = (tag: string) => `${tag}-` + 'Z'.repeat(150_000)
  const snap = JSON.stringify({ id: 's1', projectId: 'p1', chapterId: 'c1', content: big('快照') })
  const rev = JSON.stringify({ id: 'r1', projectId: 'p1', kind: 'checkpoint', payload: big('检查点') })
  ok('⑧ 快照写入成功', (await cas.write('snapshots', 's1', snap)).ok === true)
  ok('⑧ 版本载荷写入成功', (await cas.write('revisionPayloads', 'r1', rev)).ok === true)

  ok('⑧ 三类 store 的 id 清单互不串台',
    cas.listIds('snapshots').ids.join() === 's1'
    && cas.listIds('revisionPayloads').ids.join() === 'r1'
    && cas.listIds('backupPayloads').ids.length === 0,
    JSON.stringify({ snap: cas.listIds('snapshots').ids, rev: cas.listIds('revisionPayloads').ids }))

  const vs = cas.verify('snapshots', 's1'), vr = cas.verify('revisionPayloads', 'r1')
  ok('⑧ 快照与版本载荷分别校验通过', vs.ok === true && vr.ok === true && (vs.chunks ?? 0) > 1, JSON.stringify({ vs, vr }))
  ok('⑧ 单条缺失按“不存在”返回（不误报损坏）',
    cas.verify('snapshots', 'ghost').missing === true
    && (await cas.read('revisionPayloads', 'ghost')).missing === true)

  // 坏清单：读/校验必须报“清单损坏”，绝不能当成缺失（否则调用方会覆盖）
  const snapManifest = path.join(root, 'manifests', 'snapshots', 's1.json')
  const goodSnapManifest = fs.readFileSync(snapManifest, 'utf-8')
  fs.writeFileSync(snapManifest, '{ broken json', 'utf-8')
  const badRead = await cas.read('snapshots', 's1')
  const badVerify = cas.verify('snapshots', 's1')
  ok('🔴 ⑧ 坏清单读取报损坏而非缺失',
    badRead.ok === false && badRead.corruptManifest === true && badRead.missing !== true, JSON.stringify(badRead))
  ok('🔴 ⑧ 坏清单校验明确 corruptManifest',
    badVerify.ok === false && badVerify.corruptManifest === true, JSON.stringify(badVerify))

  const planBad = cas.gcPlan({ graceMs: 0 })
  ok('🔴 ⑧ 坏清单时 GC 进入安全模式（不给可回收清单）',
    planBad.safe === false && planBad.releasable.length === 0
    && (planBad.corruptManifests ?? []).some(x => x.store === 'snapshots' && x.id === 's1'),
    JSON.stringify({ plan: planBad }))
  const blockBefore = JSON.stringify(cas.verify('revisionPayloads', 'r1'))
  const runBad = await cas.gcRun(planBad.orphans.map(o => o.hash), { graceMs: 0 })
  ok('🔴 ⑧ 坏清单时清扫被整体拒绝，一份块都不删',
    runBad.ok === false && runBad.deleted === 0
    && JSON.stringify(cas.verify('revisionPayloads', 'r1')) === blockBefore,
    JSON.stringify(runBad))

  // 恢复清单后回归正常：删快照清单 → GC 只回收快照独有块，版本载荷仍可读
  fs.writeFileSync(snapManifest, goodSnapManifest, 'utf-8')
  const planGood = cas.gcPlan({ graceMs: 0 })
  ok('⑧ 清单恢复后 GC 回到安全模式为真', planGood.safe === true && planGood.releasable.length === 0, JSON.stringify(planGood))
  await cas.remove('snapshots', 's1')
  const planOrphan = cas.gcPlan({ graceMs: 0 })
  ok('⑧ 删除快照后出现孤儿块', planOrphan.safe === true && planOrphan.orphans.length > 0, String(planOrphan.orphans.length))
  const runGood = await cas.gcRun(planOrphan.releasable, { graceMs: 0 })
  ok('⑧ 孤儿块被回收且版本载荷字节级不变',
    runGood.ok === true && runGood.deleted > 0
    && String((await cas.read('revisionPayloads', 'r1')).text) === rev,
    JSON.stringify(runGood))
  fs.rmSync(root, { recursive: true, force: true })
}

// ---------- ⑨ 媒体分片 ID（含安全单点与 36 位 UUID）与路径穿越防线 ----------
{
  const root = tmpRoot()
  const cas = createCasStore({ root })
  const mediaId = 'media-12345678-1234-4234-8234-1234567890ab-m1a2b3c4d5e6.1k'
  const payload = JSON.stringify({ id: mediaId, kind: 'media', media: { blobs: [], links: [] } })

  const w = await cas.write('backupPayloads', mediaId, payload)
  ok('⑨ 含单点且超 64 位的媒体分片 ID 写入成功', w.ok === true, String(w.error))
  const r = await cas.read('backupPayloads', mediaId)
  ok('⑨ 媒体分片 ID 读回一致', r.ok === true && r.text === payload, String(r.error))
  const v = cas.verify('backupPayloads', mediaId)
  ok('⑨ 媒体分片 ID 校验通过', v.ok === true, JSON.stringify(v))
  ok('⑨ listIds 包含该媒体分片 ID', cas.listIds('backupPayloads').ids.includes(mediaId))
  const rm = await cas.remove('backupPayloads', mediaId)
  ok('⑨ 媒体分片 ID 删除成功且不再列出', rm.ok === true && !cas.listIds('backupPayloads').ids.includes(mediaId))

  const badIds = ['.', '..', '.lead', 'trail.', 'mid..dot', '../escape', 'a/b', 'a\\b', '', 'a'.repeat(97)]
  const leaked: string[] = []
  for (const bad of badIds) {
    const rw = await cas.write('backupPayloads', bad, '{}')
    const rr = await cas.read('backupPayloads', bad)
    if (rw.ok || rr.ok) leaked.push(bad || '(empty)')
  }
  ok('⑨ 非法/穿越/超长 ID 仍被严格拒绝', leaked.length === 0, leaked.join(', '))
  fs.rmSync(root, { recursive: true, force: true })
}

console.log(`\n———— casStore：${pass} 通过 / ${fail} 失败 ————`)
if (fail > 0) process.exit(1)
