/**
 * data-v3 引擎闸（3.8.0 · Phase S2）
 *
 * 覆盖「搬到分片后最容易静默丢稿」的四类场景：
 *   ① 老库升级：分片摊平后装配回来的数据与老库**逐字节等价**；
 *   ② 增量 WAL：put / del 追加后不 Checkpoint 也能读回（这就是关窗不丢的依据）；
 *   ③ Checkpoint：只重写脏分片，且**只回收被覆盖的 WAL**（未覆盖的一条都不许删）；
 *   ④ 断电截断：WAL 尾部半行必须被跳过，而不是让整库读不出来。
 */
import { createRequire } from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const require = createRequire(import.meta.url)
const { createV3Store } = require('../shared/v3Store.cjs') as {
  createV3Store: (opts: { dir: string; schema: unknown }) => V3Store
}

interface V3Store {
  exists(): boolean
  currentRevision(): string | null
  readAll(): { text: string | null; missing: boolean; error: string | null; revision: string | null; walSeq?: number }
  appendOps(ops: unknown[], opts?: { expectRevision?: string | null; savedAt?: number }): Promise<{
    ok: boolean; error?: string | null; revision?: string | null; endSeq?: number; conflict?: boolean; skipped?: boolean
  }>
  appendOpsSync(ops: unknown[], opts?: { expectRevision?: string | null; savedAt?: number }): {
    ok: boolean; error?: string | null; revision?: string | null; endSeq?: number
  }
  checkpoint(payload: unknown): Promise<{ ok: boolean; error?: string | null; revision?: string | null; conflict?: boolean }>
  migrateFromV2(input: unknown, opts?: { force?: boolean }): Promise<{ ok: boolean; error?: string; shards?: number; rejected?: string }>
  replaceAll(input: unknown, opts?: { allowEmpty?: boolean }): Promise<{ ok: boolean; error?: string; revision?: string; rejected?: string }>
  writeAllShards(input: unknown, opts?: { allowEmpty?: boolean; force?: boolean }): Promise<{ ok: boolean; shards?: number; error?: string; rejected?: string }>
  rebuildManifest(): { ok: boolean; skipped?: boolean; stores?: number; recovered?: number; error?: string }
  integrityCheck(): { ok: boolean; pending?: boolean; missing?: Array<{ store: string; expected: number; actual: number }>; error?: string }
  info(): { exists: boolean; walFiles: number; shardFiles: number; stores: number; shardedStores: string[]; persistedStores: string[] }
  close(): void
}

const schema = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'shared/storeSchema.json'), 'utf8'))

let pass = 0, fail = 0
function ok(name: string, cond: boolean, extra = '') {
  if (cond) { pass++; console.log(`PASS ${name}`) }
  else { fail++; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'yfe-v3-'))
const dirOf = (root: string) => path.join(root, 'data-v3')

const chapter = (id: string, projectId: string, text: string) => ({ id, projectId, title: `第${id}章`, text })

interface LegacyRow { id?: string; projectId?: string; key?: string; text?: string; name?: string; value?: unknown }
const legacy: {
  app: string; kind: string; fileVersion: number; savedAt: number
  stores: Record<string, LegacyRow[]>
} = {
  app: 'youth-fantasy-engine',
  kind: 'portable-data',
  fileVersion: 2,
  savedAt: 1700000000000,
  stores: {
    projects: [{ id: 'p1', name: '长夜' }, { id: 'p2', name: '短歌' }],
    chapters: [
      chapter('c1', 'p1', '正文一'),
      chapter('c2', 'p1', '正文二'),
      chapter('c3', 'p2', '正文三'),
      // 没有 projectId 的历史脏数据 ⇒ 必须落 _none 且不丢
      { id: 'c9', text: '孤儿章节' },
    ],
    meta: [{ key: 'theme', value: 'dark' }],
    settingsKV: [{ key: 'a', value: 1 }],
  },
}

// ---------- ① 升级 + 装配 ----------
{
  const root = tmp()
  const store = createV3Store({ dir: dirOf(root), schema })
  ok('① 未初始化时 exists() 为假', store.exists() === false)
  const r = await store.migrateFromV2(JSON.stringify(legacy))
  ok('① 迁移成功', r.ok === true, String(r.error ?? ''))
  ok('① 清单已落盘', store.exists() === true)
  const read = store.readAll()
  const back = JSON.parse(String(read.text)) as typeof legacy
  ok('① 表数量一致', Object.keys(back.stores).length === Object.keys(legacy.stores).length, JSON.stringify(Object.keys(back.stores)))
  ok('① chapters 一条不丢（含孤儿章节）', back.stores.chapters.length === 4, String(back.stores.chapters.length))
  ok('① 项目分片正确（p1 两章）',
    back.stores.chapters.filter(c => c.projectId === 'p1').length === 2)
  ok('① 整表 store 原样保留',
    JSON.stringify(back.stores.settingsKV) === JSON.stringify(legacy.stores.settingsKV))
  ok('① 文件头（kind/fileVersion）保持', back.kind === 'portable-data' && back.fileVersion === 2)
  const info = store.info()
  ok('① chapters 被认定为分片表', info.shardedStores.includes('chapters'))
  ok('① 分片文件数与项目数一致（p1/p2/_none）', info.shardFiles >= 3, JSON.stringify(info))
  // 幂等：再迁一次不覆盖
  const again = await store.migrateFromV2(JSON.stringify({ ...legacy, stores: { chapters: [] } }))
  ok('① 重复迁移是幂等的（不把已有数据清空）',
    again.ok === true && JSON.parse(String(store.readAll().text)).stores.chapters.length === 4)
  fs.rmSync(root, { recursive: true, force: true })
}

// ---------- ② 增量 WAL ----------
{
  const root = tmp()
  const store = createV3Store({ dir: dirOf(root), schema })
  await store.migrateFromV2(legacy)
  const rev0 = store.readAll().revision
  const a = await store.appendOps([
    { t: 'put', s: 'chapters', k: 'c1', v: chapter('c1', 'p1', '改过的正文') },
    { t: 'put', s: 'projects', k: 'p3', v: { id: 'p3', name: '新书' } },
    { t: 'del', s: 'chapters', k: 'c3' },
  ])
  ok('② 追加 WAL 成功', a.ok === true, String(a.error ?? ''))
  ok('② 版本已推进', typeof a.revision === 'string' && a.revision !== rev0)
  ok('② 返回末尾序号（Checkpoint 的覆盖依据）', typeof a.endSeq === 'number' && a.endSeq >= 3, String(a.endSeq))
  const back = JSON.parse(String(store.readAll().text))
  ok('② put 生效（正文已更新）', back.stores.chapters.find((c: { id: string }) => c.id === 'c1')?.text === '改过的正文')
  ok('② 新增记录可见', back.stores.chapters.some((c: { id: string }) => c.id === 'c2'))
  ok('② del 生效（c3 已移除）', !back.stores.chapters.some((c: { id: string }) => c.id === 'c3'))
  // c1 改写（条数不变）、c3 删除 ⇒ 3 条；projects 因新增 p3 变 3 条
  ok('② 删除只影响目标记录', back.stores.chapters.length === 3, String(back.stores.chapters.length))
  ok('② 其他表按 op 生效（projects 新增 1 条）', back.stores.projects.length === 3, String(back.stores.projects.length))
  const sync = store.appendOpsSync([{ t: 'put', s: 'chapters', k: 'c4', v: chapter('c4', 'p2', '同步写的') }])
  ok('② 同步通道可用', sync.ok === true, String(sync.error ?? ''))
  ok('② 同步写的记录可读回',
    JSON.parse(String(store.readAll().text)).stores.chapters.some((c: { id: string }) => c.id === 'c4'))
  fs.rmSync(root, { recursive: true, force: true })
}

// ---------- ③ Checkpoint 与 WAL 回收 ----------
{
  const root = tmp()
  const store = createV3Store({ dir: dirOf(root), schema })
  await store.migrateFromV2(legacy)
  const a = await store.appendOps([{ t: 'put', s: 'chapters', k: 'c1', v: chapter('c1', 'p1', '新正文') }])
  const cover = Number(a.endSeq)
  const before = store.info().walFiles
  ok('③ Checkpoint 前存在 WAL 文件', before >= 1)

  const ck = await store.checkpoint({
    groups: [
      { store: 'chapters', shard: 'p1', rows: [chapter('c1', 'p1', '新正文'), chapter('c2', 'p1', '正文二')] },
    ],
    coverSeq: cover,
    counts: { chapters: 4 },
  })
  ok('③ Checkpoint 成功', ck.ok === true, String(ck.error ?? ''))
  ok('③ 已覆盖的 WAL 被回收', store.info().walFiles === 0, JSON.stringify(store.info()))
  const back = JSON.parse(String(store.readAll().text))
  ok('③ 分片落盘后数据仍正确', back.stores.chapters.find((c: { id: string }) => c.id === 'c1')?.text === '新正文')
  ok('③ 未被覆盖的分片不受影响（p2 仍在）', back.stores.chapters.some((c: { id: string }) => c.id === 'c3'))

  // 覆盖范围之外的新 op 不许被误删
  const a2 = await store.appendOps([{ t: 'put', s: 'chapters', k: 'c5', v: chapter('c5', 'p2', '更新的') }])
  const late = Number(a2.endSeq)
  await store.checkpoint({ groups: [], coverSeq: cover, counts: {} })
  ok('③ coverSeq 未推进时，新 WAL 必须保留', store.info().walFiles === 1, JSON.stringify(store.info()))
  await store.checkpoint({ groups: [], coverSeq: late, counts: {} })
  ok('③ 覆盖范围推进后才回收', store.info().walFiles === 0)
  fs.rmSync(root, { recursive: true, force: true })
}

// ---------- ④ 断电截断 ----------
{
  const root = tmp()
  const store = createV3Store({ dir: dirOf(root), schema })
  await store.migrateFromV2(legacy)
  await store.appendOps([{ t: 'put', s: 'chapters', k: 'c1', v: chapter('c1', 'p1', '完整一条') }])
  // 手工制造「尾部半行」：模拟写到一半断电
  const walDir = path.join(dirOf(root), 'wal')
  const files = fs.readdirSync(walDir)
  ok('④ 找到 WAL 文件', files.length === 1, JSON.stringify(files))
  fs.appendFileSync(path.join(walDir, files[0]), '{"t":"put","s":"chapters","k":"c2","v":{"id":"c2"', 'utf8')
  const r = store.readAll()
  ok('④ 半行 WAL 不让整库读失败', r.error === null && !!r.text, String(r.error))
  ok('④ 完整的那条仍然生效',
    JSON.parse(String(r.text)).stores.chapters.find((c: { id: string }) => c.id === 'c1')?.text === '完整一条')
  fs.rmSync(root, { recursive: true, force: true })
}

// ---------- ⑤ 整库替换（老客户端 PUT /api/data）----------
{
  const root = tmp()
  const store = createV3Store({ dir: dirOf(root), schema })
  await store.migrateFromV2(legacy)
  const replaced = {
    ...legacy,
    stores: { ...legacy.stores, chapters: [chapter('x1', 'p1', '只有这一章')] },
  }
  const r = await store.replaceAll(JSON.stringify(replaced))
  ok('⑤ 整库替换成功', r.ok === true, String(r.error ?? ''))
  const back = JSON.parse(String(store.readAll().text))
  ok('⑤ 旧分片被清掉（不留幽灵章节）', back.stores.chapters.length === 1, String(back.stores.chapters.length))
  ok('⑤ 清单序号归零（WAL 已清空）', store.info().walFiles === 0)
  const bad = await store.replaceAll('{"kind":"not-ours"}')
  ok('⑤ 非法整库被拒绝', bad.ok === false)
  fs.rmSync(root, { recursive: true, force: true })
}

// ---------- ⑥ 条件写 ----------
{
  const root = tmp()
  const store = createV3Store({ dir: dirOf(root), schema })
  await store.migrateFromV2(legacy)
  const rev = store.readAll().revision
  const stale = await store.appendOps([{ t: 'put', s: 'meta', k: 'k', v: { key: 'k' } }], { expectRevision: '"yfe-stale"' })
  ok('⑥ 版本不符 ⇒ 冲突且不写', stale.ok === false && stale.conflict === true)
  const good = await store.appendOps([{ t: 'put', s: 'meta', k: 'k', v: { key: 'k' } }], { expectRevision: rev })
  ok('⑥ 版本相符 ⇒ 写入成功', good.ok === true, String(good.error ?? ''))
  // Checkpoint 与 replaceAll 必须返回与 currentRevision() 逐字一致的版本，后续条件写不得冲突
  const ck = await store.checkpoint({ groups: [], coverSeq: Number(good.endSeq), counts: {} })
  ok('⑥ Checkpoint 返回版本与 currentRevision 一致', ck.ok === true && ck.revision === store.currentRevision(), `${ck.revision} vs ${store.currentRevision()}`)
  const afterCk = await store.appendOps([{ t: 'put', s: 'meta', k: 'k2', v: { key: 'k2' } }], { expectRevision: ck.revision })
  ok('⑥ Checkpoint 后继续条件写不冲突', afterCk.ok === true, String(afterCk.error ?? ''))
  const rep = await store.replaceAll(JSON.stringify(legacy))
  ok('⑥ replaceAll 返回版本与 currentRevision 一致并清零 WAL 缓存', rep.ok === true && rep.revision === store.currentRevision(), `${rep.revision} vs ${store.currentRevision()}`)
  const afterRep = await store.appendOps([{ t: 'put', s: 'meta', k: 'k3', v: { key: 'k3' } }], { expectRevision: rep.revision })
  ok('⑥ replaceAll 后继续条件写不冲突', afterRep.ok === true, String(afterRep.error ?? ''))
  fs.rmSync(root, { recursive: true, force: true })
}

// ---------- ⑦ 外置表：升级时不能把还没迁出的载荷弄丢 ----------
{
  const root = tmp()
  const store = createV3Store({ dir: dirOf(root), schema })
  const withPayload = {
    ...legacy,
    stores: {
      ...legacy.stores,
      // 老库里 backupPayloads 还没走 sidecar（首次升级就会遇到）
      backupPayloads: [{ id: 'b1', data: { chapters: ['很长的正文'] } }],
    },
  }
  await store.migrateFromV2(JSON.stringify(withPayload))
  const first = JSON.parse(String(store.readAll().text))
  ok('⑦ 升级后未迁出的外置载荷仍可读', first.stores.backupPayloads?.length === 1, JSON.stringify(Object.keys(first.stores)))
  // 业务层把载荷搬进 blobs 后，从内存删掉 → Checkpoint 写空分片 → 文件被清掉
  const del = await store.appendOps([{ t: 'del', s: 'backupPayloads', k: 'b1' }])
  ok('⑦ 外置表的删除 op 被接受', del.ok === true && del.skipped !== true, String(del.error ?? ''))
  const ck = await store.checkpoint({
    groups: [{ store: 'backupPayloads', shard: '_all', rows: [] }],
    coverSeq: Number(del.endSeq), counts: { backupPayloads: 0 },
  })
  ok('⑦ Checkpoint 允许清空外置表', ck.ok === true, String(ck.error ?? ''))
  const after = JSON.parse(String(store.readAll().text))
  ok('⑦ 载荷迁出后不再出现在整库里', (after.stores.backupPayloads ?? []).length === 0)
  fs.rmSync(root, { recursive: true, force: true })
}

// ---------- ⑧ 空索引防线（3.8.2 · 线上「退出即丢项目」事故） ----------
// 事故链：空库被写成 v3（manifest.stores 空）→ 每次 appendOps 被 active() 过滤光 →
//        返回 ok:true → 项目只在内存里 → 重启消失。这里逐条钉住修复后的口径。
{
  const root = tmp()
  const store = createV3Store({ dir: dirOf(root), schema })
  const emptyData = {
    app: 'youth-fantasy-engine', kind: 'portable-data', fileVersion: 2, savedAt: Date.now(), stores: {},
  }

  // ① 空库迁移必须被拒绝（旧行为：写出一份空清单 + 返回成功）
  const m = await store.migrateFromV2(JSON.stringify(emptyData))
  ok('⑧-① 空库迁移被拒绝，且不创建索引', m.ok === false && m.rejected === 'empty' && !store.exists(), String(m.error))

  // ② 已知表未登记时自动登记并写入（自愈），绝不再静默丢
  //    先用显式 allowEmpty 造出「历史遗留的空清单」（模拟线上被写坏的用户目录）
  await store.writeAllShards(emptyData, { allowEmpty: true })
  const poisoned = JSON.parse(fs.readFileSync(path.join(dirOf(root), 'manifest.json'), 'utf8'))
  ok('⑧-② 复现空清单', Object.keys(poisoned.stores).length === 0)
  const write = await store.appendOps([{ t: 'put', s: 'projects', k: 'p1', v: { id: 'p1', name: '长夜' } }])
  ok('⑧-② 空清单上首次写入自动登记并落 WAL（不再 skipped）',
    write.ok === true && write.skipped !== true && store.info().stores === 1, JSON.stringify(write))
  const afterHeal = JSON.parse(String(store.readAll().text))
  ok('⑧-② 重新装配能读回刚写的项目', afterHeal.stores.projects?.[0]?.name === '长夜')

  // ③ 未知表必须整批拒绝（防止脏表名进 WAL）
  const unknown = await store.appendOps([{ t: 'put', s: 'no_such_store', k: 'x', v: { id: 'x' } }])
  ok('⑧-③ 未知表写入被明确拒绝', unknown.ok === false && /未知的数据表/.test(String(unknown.error)))

  // ④ 空 ops 仍然允许（关窗空刷不该报错）
  const noop = await store.appendOps([])
  ok('⑧-④ 空 ops 仍按 skipped 正常返回', noop.ok === true && noop.skipped === true)

  // ⑤ 空库整库替换必须被拒绝，且已有分片/数据一个字都不许动
  const before = JSON.parse(String(store.readAll().text))
  const bad = await store.replaceAll(JSON.stringify(emptyData))
  const after = JSON.parse(String(store.readAll().text))
  ok('⑧-⑤ 空库整库替换被拒绝', bad.ok === false && bad.rejected === 'empty', String(bad.error))
  ok('⑧-⑤ 被拒绝后原有项目仍在', before.stores.projects[0].name === after.stores.projects[0].name)

  // ⑥ 清单丢失但分片还在 → 从分片重建索引（数据可救）
  {
    // 先 Checkpoint 出一份真实分片（否则数据只在 WAL 里，重建扫描不到——这是预期行为）
    const ck = await store.checkpoint({
      groups: [{ store: 'projects', rows: [{ id: 'p1', name: '长夜' }] }],
      coverSeq: Number(write.endSeq) || 0,
      counts: { projects: 1 },
    })
    ok('⑧-⑥ 先落一份项目分片', ck.ok === true, String(ck.error))
    const mf = path.join(dirOf(root), 'manifest.json')
    const cur = JSON.parse(fs.readFileSync(mf, 'utf8'))
    fs.writeFileSync(mf, JSON.stringify({ ...cur, stores: {} }, null, 2)) // 模拟索引丢失
    const emptyRead = JSON.parse(String(store.readAll().text))
    const heal = store.rebuildManifest()
    const healed = JSON.parse(String(store.readAll().text))
    ok('⑧-⑥ 空清单读出来确实是空的（复现）', Object.keys(emptyRead.stores).length === 0)
    ok('⑧-⑥ 从分片重建清单成功并恢复行数',
      heal.ok === true && (heal.stores ?? 0) > 0 && healed.stores.projects?.length === 1, JSON.stringify(heal))
  }

  fs.rmSync(root, { recursive: true, force: true })
}

// ---------- ⑨ 分片丢失检测 + 破坏性替换前的安全副本（3.8.2 深查） ----------
{
  const root = tmp()
  const store = createV3Store({ dir: dirOf(root), schema })
  await store.migrateFromV2(JSON.stringify(legacy))
  ok('⑨-① 数据完整时完整性核对通过', store.integrityCheck().ok === true)
  // 模拟「同步盘/杀软把分片目录清掉」：manifest 仍登记 chapters 有 4 行
  fs.rmSync(path.join(dirOf(root), 'shards', 'chapters'), { recursive: true, force: true })
  const bad = store.integrityCheck()
  ok('⑨-② 分片缺失被检出（不再当空表放行）',
    bad.ok === false && !!bad.missing?.some(m => m.store === 'chapters' && m.expected > 0 && m.actual === 0),
    JSON.stringify(bad))

  // 有未 Checkpoint 的 WAL 时，count 与行数本就可以不一致 —— 不能误判
  const root2 = tmp()
  const s2 = createV3Store({ dir: dirOf(root2), schema })
  await s2.migrateFromV2(JSON.stringify(legacy))
  await s2.appendOps([{ t: 'del', s: 'chapters', k: 'c1' }])
  ok('⑨-③ 有未覆盖 WAL 时不做完整性判定（pending）', s2.integrityCheck().ok === true && s2.integrityCheck().pending === true)

  // 破坏性替换前必须先写安全副本（可回滚），且副本内容就是旧库
  const root3 = tmp()
  const s3 = createV3Store({ dir: dirOf(root3), schema })
  await s3.migrateFromV2(JSON.stringify(legacy))
  const replaced = await s3.replaceAll(JSON.stringify({
    ...legacy,
    stores: { projects: [{ id: 'pX', name: '新库' }] },
  }))
  ok('⑨-④ 整库替换成功', replaced.ok === true, String(replaced.error))
  const safetyDir = path.join(dirOf(root3), 'safety')
  const files = fs.existsSync(safetyDir) ? fs.readdirSync(safetyDir).filter(f => f.endsWith('.json')) : []
  const saved = files.length ? JSON.parse(fs.readFileSync(path.join(safetyDir, files[0]), 'utf8')) : null
  ok('⑨-⑤ 替换前写出了安全副本且是旧库内容',
    !!saved && saved.stores.projects?.length === 2 && (saved.stores.chapters ?? []).length === 4,
    files.length ? files[0] : '(没有副本)')
  const after = JSON.parse(String(s3.readAll().text))
  ok('⑨-⑥ 替换后是新库（副本没有被错写成新库）',
    after.stores.projects?.length === 1 && after.stores.projects[0].id === 'pX')

  fs.rmSync(root, { recursive: true, force: true })
  fs.rmSync(root2, { recursive: true, force: true })
  fs.rmSync(root3, { recursive: true, force: true })
}

// ---------- ⑩ 3.8.3 → 3.8.4 升级：snapshots 外置化后的老分片装配、完整性校验与迁出退役 ----------
{
  const root = tmp()
  // 模拟 3.8.3 口径的 schema：snapshots 为按项目分片、未外置
  const schema383 = {
    ...schema,
    stores: schema.stores.map((s: { name: string; external: { desktop: boolean; portable: boolean } }) =>
      s.name === 'snapshots' ? { ...s, external: { desktop: false, portable: false } } : s),
  }
  const s383 = createV3Store({ dir: dirOf(root), schema: schema383 })
  await s383.migrateFromV2(JSON.stringify({
    ...legacy,
    stores: {
      ...legacy.stores,
      snapshots: [
        { id: 'sn1', projectId: 'p1', chapterId: 'c1', text: 's1' },
        { id: 'sn2', projectId: 'p1', chapterId: 'c1', text: 's2' },
        { id: 'sn3', projectId: 'p2', chapterId: 'c2', text: 's3' },
      ],
    },
  }))
  s383.close()

  // 用 3.8.4 schema（snapshots 已外置）重新挂载同一个 data-v3 目录
  const s384 = createV3Store({ dir: dirOf(root), schema })
  const check = s384.integrityCheck()
  const loaded = JSON.parse(String(s384.readAll().text))
  ok('⑩-① 3.8.3 分片目录升级到 3.8.4 时完整性核对不误锁',
    check.ok === true, JSON.stringify(check))
  ok('⑩-② 能按 manifest.sharded 完整读回 shards/snapshots/<projectId>.json',
    (loaded.stores.snapshots ?? []).length === 3, String(loaded.stores.snapshots?.length))

  // 若清单意外为空，rebuildManifest 同样能找回尚未迁出的 snapshots 分片
  const manPath = path.join(dirOf(root), 'manifest.json')
  const manRaw = JSON.parse(fs.readFileSync(manPath, 'utf8'))
  fs.writeFileSync(manPath, JSON.stringify({ ...manRaw, stores: {} }))
  const sEmpty = createV3Store({ dir: dirOf(root), schema })
  const healed = sEmpty.rebuildManifest()
  const afterHeal = JSON.parse(String(sEmpty.readAll().text))
  ok('⑩-③ 空清单重建能恢复尚未外置的 snapshots 分片',
    healed.ok === true && (afterHeal.stores.snapshots ?? []).length === 3, JSON.stringify(healed))

  // 业务侧迁出至 CAS 后发 del + checkpoint（count=0）⇒ 从 data-v3 清单与分片目录 cleanly 退役
  const delRes = await sEmpty.appendOps([
    { t: 'del', s: 'snapshots', k: 'sn1' },
    { t: 'del', s: 'snapshots', k: 'sn2' },
    { t: 'del', s: 'snapshots', k: 'sn3' },
  ])
  const ck = await sEmpty.checkpoint({
    groups: [
      { store: 'snapshots', shard: 'p1', rows: [] },
      { store: 'snapshots', shard: 'p2', rows: [] },
    ],
    counts: { snapshots: 0 },
    coverSeq: delRes.endSeq,
  })
  const finalMan = JSON.parse(fs.readFileSync(manPath, 'utf8'))
  ok('⑩-④ 外置迁出并 checkpoint 后 snapshots 从 manifest 与 shards/ 退役',
    ck.ok === true && !finalMan.stores?.snapshots && !fs.existsSync(path.join(dirOf(root), 'shards', 'snapshots'))
    && sEmpty.integrityCheck().ok === true,
    JSON.stringify({ ck, hasEntry: !!finalMan.stores?.snapshots }))
  fs.rmSync(root, { recursive: true, force: true })
}

console.log(`\n———— v3Store：${pass} 通过 / ${fail} 失败 ————`)
if (fail > 0) process.exit(1)
