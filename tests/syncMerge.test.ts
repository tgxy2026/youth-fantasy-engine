// ============ 三路合并规则契约闸（3.6.0 · 零覆盖长期债）============
//
// syncMerge.ts 是同步链路里唯一的纯逻辑（不碰传输 / 加密 / 调度），此前**零测试覆盖**，
// 而它承担四条「删了会复活」的防护 —— 任何一条被改坏，表现都是"删掉的东西自己回来"，
// 且只在本机与云端时间窗对不齐时复现，人工验收极难触发。这里逐条钉住：
//   ① 空本地 + 云端有 ⇒ 采用云端（localHasContent 闸，防新设备首同步整片丢数据）
//   ② 本地有内容 + 本地删过（墓碑）+ 云端未改 ⇒ 不复活
//   ③ 本地删过但云端改过 ⇒ 不复活，但记冲突（作者还能从冲突面板捞回来）
//   ④ 云端删过、本地文件陈旧留着旧记录 ⇒ 不复活（云模式冻结快照那条路径）
//   ⑤ 两端逐字一致但墓碑在 ⇒ 尊重删除（最容易被当成"不需要判"的一支）
//   ⑥ 只有云端改 / 只有本地改 ⇒ 各自采用，不产生冲突
//   ⑦ 两端都改 ⇒ 本地优先 + 云端那版交冲突回调
//   ⑧ 本地专属 store ⇒ 一律以本机为准
//   ⑨ sameStores 必须走主键表（formData 主键是 tabId，手写 id ?? key 会恒判不一致）
//   ⑩ 冲突回调抛错不得影响合并
import type { SyncRow, SyncStores } from '../src/lib/sync/syncCore'

// 最小 localStorage 桩：墓碑落在这里，必须在调用前装好
const store = new Map<string, string>()
;(globalThis as unknown as { localStorage: unknown }).localStorage = {
  getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
  setItem: (k: string, v: string) => { store.set(k, v) },
  removeItem: (k: string) => { store.delete(k) },
  clear: () => store.clear(),
  key: () => null,
  length: 0,
}

const { mergeCaches, mergeLiveAndDiskLocal, sameStores, snapshotOf, eqRecord } = await import('../src/lib/sync/syncMerge')
const { markDeleted, resetTombs } = await import('../src/lib/sync/syncTombstone')

let pass = 0, fail = 0
function ok(name: string, cond: boolean, extra = '') {
  if (cond) { pass++; console.log(`PASS ${name}`) }
  else { fail++; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}

type Conflict = { store: string; key: unknown; local: unknown; server: unknown }
const mkCtx = (over: Partial<{ keyField: Record<string, string>; isLocalOnly: (s: string) => boolean; onConflict: (c: Conflict) => void }> = {}) => {
  const conflicts: Conflict[] = []
  const ctx = {
    keyField: over.keyField ?? {},
    isLocalOnly: over.isLocalOnly ?? (() => false),
    onConflict: over.onConflict ?? ((c: Conflict) => { conflicts.push(c) }),
  }
  return { ctx, conflicts }
}
const row = (id: string, v = 1): SyncRow => ({ id, v })
const projects = (...rows: SyncRow[]): SyncStores => ({ projects: rows })

function fresh() { resetTombs(); store.clear() }

// ---------- ① 空本地 + 云端有 ----------
{
  fresh()
  markDeleted('projects', ['p1'])
  const { ctx } = mkCtx()
  const out = mergeCaches({}, projects(row('p1')), {}, ctx)
  ok('🔴 ① 本地空库（新设备/刚启动）即使有墓碑也采用云端 —— 否则整片丢数据',
    out.projects?.length === 1 && out.projects[0].id === 'p1', JSON.stringify(out))
}

// ---------- ② 本地有内容 + 删过 + 云端未改 ----------
{
  fresh()
  markDeleted('projects', ['p1'])
  const { ctx } = mkCtx()
  const base = projects(row('p1'), row('p2'))
  const server = projects(row('p1'), row('p2'))
  const local = projects(row('p2'))
  const out = mergeCaches(base, server, local, ctx)
  ok('🔴 ② 本机删过、云端未改 ⇒ 尊重删除（幽灵项目那条路径）',
    !out.projects?.some(r => r.id === 'p1'), JSON.stringify(out))
}

// ---------- ③ 删过但云端改过 ----------
{
  fresh()
  markDeleted('projects', ['p1'])
  const { ctx, conflicts } = mkCtx()
  const base = projects(row('p1', 1), row('p2'))
  const server = projects(row('p1', 2), row('p2'))
  const local = projects(row('p2'))
  const out = mergeCaches(base, server, local, ctx)
  ok('🔴 ③ 本机删过但云端改过 ⇒ 仍不采用云端', !out.projects?.some(r => r.id === 'p1'))
  ok('③ 但把云端那版记进冲突（作者能从冲突面板捞回来）',
    conflicts.length === 1 && conflicts[0].store === 'projects' && (conflicts[0].local === null || conflicts[0].local === undefined),
    JSON.stringify(conflicts))
}

// ---------- ④ 云端删过、本地陈旧文件还留着 ----------
{
  fresh()
  markDeleted('projects', ['p1'])
  const { ctx } = mkCtx()
  const local = projects(row('p1'))       // 冻结快照里还有它
  const out = mergeCaches({}, {}, local, ctx)
  ok('🔴 ④ 云端已删、本地文件陈旧 + 墓碑 ⇒ 不复活（删除不被撤销回推）',
    !out.projects?.some(r => r.id === 'p1'), JSON.stringify(out))
}

// ---------- ⑤ 两端一致 + 墓碑 ----------
{
  fresh()
  markDeleted('projects', ['p1'])
  const { ctx } = mkCtx()
  const same = projects(row('p1'))
  const out = mergeCaches(same, same, same, ctx)
  ok('🔴 ⑤ 两端逐字一致但墓碑在 ⇒ 尊重删除（第四条复活路径）',
    !out.projects?.some(r => r.id === 'p1'), JSON.stringify(out))
}

// ---------- ⑥ 单边改动 ----------
{
  fresh()
  const { ctx, conflicts } = mkCtx()
  const base = projects(row('p1', 1), row('p2', 1))
  const server = projects(row('p1', 2), row('p2', 1))   // 云端改了 p1
  const local = projects(row('p1', 1), row('p2', 9))    // 本地改了 p2
  const out = mergeCaches(base, server, local, ctx)
  const byId = new Map(out.projects?.map(r => [r.id, r.v]))
  ok('⑥ 只有云端改 ⇒ 采用云端', byId.get('p1') === 2)
  ok('⑥ 只有本地改 ⇒ 保留本地', byId.get('p2') === 9)
  ok('⑥ 单边改动不产生冲突', conflicts.length === 0, JSON.stringify(conflicts))
}

// ---------- ⑦ 两端都改 ----------
{
  fresh()
  const { ctx, conflicts } = mkCtx()
  const base = projects(row('p1', 1))
  const server = projects(row('p1', 2))
  const local = projects(row('p1', 3))
  const out = mergeCaches(base, server, local, ctx)
  ok('⑦ 两端都改 ⇒ 本地优先', out.projects?.[0]?.v === 3)
  ok('⑦ 云端那版进冲突回调（供另存副本）',
    conflicts.length === 1
    && (conflicts[0].local as SyncRow)?.v === 3 && (conflicts[0].server as SyncRow)?.v === 2,
    JSON.stringify(conflicts))
}

// ---------- ⑧ 本地专属 store ----------
{
  fresh()
  const { ctx } = mkCtx({ isLocalOnly: s => s === 'backups' })
  const base = { backups: [{ id: 'b1' }] }
  const server = { backups: [{ id: 'b1' }, { id: 'b2' }] }
  const local = { backups: [{ id: 'b1' }] }
  const out = mergeCaches(base, server, local, ctx)
  ok('⑧ 本地专属 store（备份）一律以本机为准，不采用云端新增',
    out.backups?.length === 1 && out.backups[0].id === 'b1', JSON.stringify(out))
}

// ---------- ⑨ sameStores 必须走主键表 ----------
{
  // formData 的主键是 tabId：既没有 id 也没有 key。手写 id ?? key 时两条都会变成 undefined，
  // Map 里互相覆盖 ⇒ 恒判「不一致」⇒ 同步乒乓。这条断言防的就是那个 P1 回归。
  const a = { formData: [{ tabId: 't1', x: 1 }, { tabId: 't2', x: 2 }] }
  const b = { formData: [{ tabId: 't1', x: 1 }, { tabId: 't2', x: 2 }] }
  ok('🔴 ⑨ formData 走 tabId 主键 ⇒ 内容相同判一致（旧写法恒 false 会导致同步乒乓）',
    sameStores(a, b, { formData: 'tabId' }) === true)
  const c = { formData: [{ tabId: 't1', x: 1 }, { tabId: 't2', x: 3 }] }
  ok('⑨ 内容真不同才判不一致', sameStores(a, c, { formData: 'tabId' }) === false)
  ok('🔴 ⑨ 键序不同但内容相同 ⇒ 判相等（原先 JSON.stringify 会判"变了"，导致假冲突与反复推送）',
    sameStores({ s: [{ id: 'a', x: 1, y: 2 }, { id: 'b' }] }, { s: [{ id: 'b' }, { id: 'a', y: 2, x: 1 }] }, { s: 'id' }) === true)
}

// ---------- ⑩ 冲突回调抛错不影响合并 ----------
{
  fresh()
  const { ctx } = mkCtx({ onConflict: () => { throw new Error('面板炸了') } })
  const base = projects(row('p1', 1))
  const out = mergeCaches(base, projects(row('p1', 2)), projects(row('p1', 3)), ctx)
  ok('⑩ 冲突回调抛错时合并照常完成（本地优先）', out.projects?.[0]?.v === 3)
}

// ---------- ⑪ 快照与相等判定 ----------
{
  const src = { s: [{ id: 'a' }] }
  const snap = snapshotOf(src)
  snap.s.push({ id: 'b' })
  ok('⑪ snapshotOf 是数组浅拷贝：改快照不污染原快照', src.s.length === 1)
  ok('⑪ eqRecord：同值 / 异值 / null', eqRecord({ a: 1 }, { a: 1 }) && !eqRecord({ a: 1 }, { a: 2 }) && !eqRecord(null, { a: 1 }))
}

// ---------- ⑫ mergeLiveAndDiskLocal（瞬断恢复合成 · 4.0.3）----------
{
  fresh()
  markDeleted('chapters', ['del1'])
  const base: SyncStores = {
    chapters: [{ id: 'c1', content: '基线' }, { id: 'c2', content: '基线2' }],
  }
  const disk: SyncStores = {
    chapters: [
      { id: 'c1', content: '基线' },           // 磁盘冻结，未包含缓存更新
      { id: 'c2', content: '离线磁盘新改' },   // 离线期间改在磁盘
      { id: 'c3', content: '离线新增' },       // 离线期间新增在磁盘
      { id: 'del1', content: '已删残影' },     // 墓碑拦截
    ],
    backups: [{ id: 'b-disk' }],
  }
  const liveCache: SyncStores = {
    chapters: [
      { id: 'c1', content: '推前缓存新改' },   // 推失败前改在内存缓存
      { id: 'c2', content: '基线2' },
      { id: 'c4', content: '推前缓存新增' },
    ],
    backups: [{ id: 'b-cache' }],
  }
  const out = mergeLiveAndDiskLocal(base, disk, liveCache, {
    keyField: { chapters: 'id', backups: 'id' },
    isLocalOnly: s => s === 'backups',
  })
  const byId = new Map(out.chapters.map(r => [r.id, r.content]))
  ok('⑫ 瞬断恢复保留推失败前内存缓存更新', byId.get('c1') === '推前缓存新改', JSON.stringify(out.chapters))
  ok('⑫ 瞬断恢复保留离线期间磁盘更新与新增', byId.get('c2') === '离线磁盘新改' && byId.get('c3') === '离线新增', JSON.stringify(out.chapters))
  ok('⑫ 瞬断恢复保留推失败前内存新增', byId.get('c4') === '推前缓存新增', JSON.stringify(out.chapters))
  ok('⑫ 瞬断恢复尊重墓碑删除', !byId.has('del1'), JSON.stringify(out.chapters))
  ok('⑫ 瞬断恢复本地专属 store 取磁盘', out.backups?.[0]?.id === 'b-disk', JSON.stringify(out.backups))
}

// ---------- ⑬ 字段级三路合并 & 语义无冲突规则（4.0.3）----------
{
  fresh()
  const { ctx, conflicts } = mkCtx({ keyField: { chapters: 'id', cardRecords: 'id', dailyStats: 'key', aiRuns: 'id' } })
  const base: SyncStores = {
    chapters: [{ id: 'ch1', title: '原标题', content: '原正文', updatedAt: 10 }],
    cardRecords: [{ id: 'c1', name: '主角', data: { 境界: '练气', 外貌: '黑发' }, updatedAt: 10 }],
    dailyStats: [{ key: 'p::d1', words: 1000 }],
    aiRuns: [{ id: 'r1', status: 'running', updatedAt: 10 }],
  }
  const server: SyncStores = {
    chapters: [{ id: 'ch1', title: '云端新标题', content: '原正文', updatedAt: 20 }],
    cardRecords: [{ id: 'c1', name: '主角', data: { 境界: '筑基', 外貌: '黑发' }, updatedAt: 20 }],
    dailyStats: [{ key: 'p::d1', words: 1300 }],
    aiRuns: [{ id: 'r1', status: 'done', updatedAt: 25 }],
  }
  const local: SyncStores = {
    chapters: [{ id: 'ch1', title: '原标题', content: '本地新正文', updatedAt: 21 }],
    cardRecords: [{ id: 'c1', name: '主角', data: { 境界: '练气', 外貌: '白发' }, updatedAt: 21 }],
    dailyStats: [{ key: 'p::d1', words: 1500 }],
    aiRuns: [{ id: 'r1', status: 'running', updatedAt: 21 }],
  }
  const out = mergeCaches(base, server, local, ctx)
  ok('⑬ chapters 不同字段（标题 vs 正文）自动合并零冲突',
    out.chapters?.[0]?.title === '云端新标题' && out.chapters?.[0]?.content === '本地新正文',
    JSON.stringify(out.chapters))
  const cData = (out.cardRecords?.[0]?.data || {}) as Record<string, string>
  ok('⑬ cardRecords.data 键级合并保留双方不同字段',
    cData['境界'] === '筑基' && cData['外貌'] === '白发', JSON.stringify(cData))
  ok('⑬ dailyStats 按增量相加（1000+300+500=1800）零冲突',
    out.dailyStats?.[0]?.words === 1800, JSON.stringify(out.dailyStats))
  ok('⑬ aiRuns 优先完成态零冲突', out.aiRuns?.[0]?.status === 'done', JSON.stringify(out.aiRuns))
  ok('⑬ 上述无重叠字段改动均不产生假冲突', conflicts.length === 0, JSON.stringify(conflicts))

  // 仅 updatedAt 不同 ⇒ 静默取较新时间戳，零假冲突
  const tConflicts: Conflict[] = []
  const tOut = mergeCaches(
    {},
    { chapters: [{ id: 'ch2', content: '一样', updatedAt: 500 }] },
    { chapters: [{ id: 'ch2', content: '一样', updatedAt: 100 }] },
    { keyField: { chapters: 'id' }, isLocalOnly: () => false, onConflict: c => tConflicts.push(c) },
  )
  ok('⑬ 仅 updatedAt 不同静默取较新时间戳且零冲突',
    tOut.chapters?.[0]?.updatedAt === 500 && tConflicts.length === 0)
}

console.log(`\n———— syncMerge：${pass} 通过 / ${fail} 失败 ————`)
if (fail) process.exit(1)
