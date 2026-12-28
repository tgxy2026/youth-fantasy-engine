// ============ 存储层 · 章（含时光机快照与回收站）============
// 2026-09-19 结构优化 D2：自 db.ts 拆出。
import type { Volume, Chapter, TableRow, Project } from '@/lib/types'
import { uid } from '@/lib/app/id'
import { countWords } from '@/lib/editor/textStats'
import { ops, currentProjectId, touchProject } from '@/lib/db/core'
import { addDailyWords } from '@/lib/db/meta'
import { netDeltaOfTexts, recordChapterDeleted, recordRankDelta } from '@/lib/community/rankLedger'
import { countWordsWithPunct } from '@/lib/community/limits'
import type { OwnedOperation } from '@/lib/storage/ownedOperation'
import { emitDbChange } from '@/lib/db/changeBus'
import { searchStoreFts } from '@/lib/storage/indexFallback'
import type { FtsSearchHit } from '@/lib/storage/storeOps'
import { readEnumPref } from '@/lib/settings/uiPrefs'

// ============ 章 ============
export async function getAllChapters(owner?: OwnedOperation): Promise<Chapter[]> {
  const pid = owner?.projectId ?? currentProjectId
  const all = await (owner?.store ?? ops).getAll<Chapter>('chapters')
  return all
    .filter(c => c.projectId === pid)
    .sort((a, b) => {
      const av = a.volumeId ?? ''
      const bv = b.volumeId ?? ''
      if (av !== bv) return av.localeCompare(bv)
      return a.order - b.order
    })
}
/**
 * 按**指定项目 id** 读章（3.7.5 · Q-03 阅读模式）：首页打开阅读器时"当前项目"为空，
 * `getAllChapters()` 会按空 pid 过滤 ⇒ 一本都读不出来。
 */
export async function getChaptersFor(projectId: string): Promise<Chapter[]> {
  if (!projectId) return []
  const all = await ops.getAll<Chapter>('chapters')
  return all
    .filter(c => c.projectId === projectId)
    .sort((a, b) => (a.volumeId ?? '').localeCompare(b.volumeId ?? '') || a.order - b.order)
}

/**
 * 轻量章节摘要（工作台 / 规划板等只看元数据的场景）。
 *
 * 🔴 返回对象的 `content` 恒为空串，真实正文有无通过 `hasContent` 交代 —— 渲染层因此
 *    不会常驻全书百万字正文。需要正文（含标点字数统计、打开章节）时走
 *    `getChaptersFor` / `getChapter` 按需读取。
 * 🔴 读取原记录时正文只在本次调用内存在，不随返回值泄漏到 React state。
 */
export async function getChapterSummariesFor(projectId: string): Promise<Chapter[]> {
  if (!projectId) return []
  const all = await ops.getAll<Chapter>('chapters')
  return all
    .filter(c => c.projectId === projectId)
    .sort((a, b) => (a.volumeId ?? '').localeCompare(b.volumeId ?? '') || a.order - b.order)
    .map(c => ({ ...c, content: '', hasContent: (c.content ?? '').trim().length > 0 }))
}

/** Explicit-owner lookup for navigation. Capture the project before the asynchronous read. */
export async function chapterExistsFor(projectId: string, chapterId: string): Promise<boolean> {
  if (!projectId || !chapterId) return false
  const chapter = await ops.get<Chapter>('chapters', chapterId)
  return chapter?.projectId === projectId
}

/** 按 id 读单章（MCP 审计回滚等按 id 精确取用；调用方自校验 projectId）。 */
export async function getChapter(id: string): Promise<Chapter | undefined> {
  return ops.get<Chapter>('chapters', id)
}
export async function saveChapter(c: Chapter, owner?: OwnedOperation) {
  const store = owner?.store ?? ops, pid = c.projectId || currentProjectId
  owner?.assertCurrent()
  if (owner && pid !== owner.projectId) throw new Error('章节不属于当前操作项目。')
  const old = await store.get<Chapter>('chapters', c.id)
  if (owner && (!old || old.projectId !== pid)) throw new Error('原章节已不存在或不属于当前项目。')
  await store.put('chapters', { ...c, projectId: pid })
  // 3.7.0 · W1：正文变化事实（写库成功即发；通知是旁路，绝不回抛）
  emitChapterChange(pid, c.id, old, { ...c, projectId: pid })
  await afterChapterWrite(old, { ...c, projectId: pid }, owner, store)
}

/** 创建章时也必须使用捕获的存储归属，不能覆盖已存在的 ID。 */
export async function createChapterForOwner(c: Chapter, owner: OwnedOperation) {
  owner.assertCurrent()
  if (!c.id || c.projectId !== owner.projectId) throw new Error('章节 ID 或项目归属不合法。')
  if (await owner.store.get<Chapter>('chapters', c.id)) throw new Error('章节 ID 已存在。')
  await owner.store.put('chapters', c)
  emitChapterChange(owner.projectId, c.id, undefined, c)
  await afterChapterWrite(undefined, c, owner, owner.store)
}

/**
 * 字段级修补一章：**只覆盖 `patch` 里出现的字段**（读-改-写在同一函数内完成）。
 *
 * 🔴 为什么必须有它（2026-10-17 全量审计 P1）：
 *   `saveChapter` 是**整对象 put**，而调用方手里那一章常常是**渲染闭包里的旧快照** ——
 *   正文自动保存（2s 防抖）与标题/摘要落库（600ms 防抖）交错时，各自拿旧快照组装整章
 *   ⇒ 后写者把前者刚改的字段**写回旧值**（实测路径：改标题后 2s 内自动保存 ⇒ 标题跳回旧值；
 *   反向则正文倒回旧稿，且界面仍显示新稿 ⇒ 库与界面分叉，重启即丢）。
 *   凡「只改一部分字段」的保存一律走本函数：正文路径只带 content/wordCount，
 *   元信息路径只带 patch 里的键，物理上不可能互相覆盖。
 *
 * 返回合并后的整章（供 `syncChapterMaster` 等派生写入使用）；章不存在返回 undefined。
 */
export async function patchChapter(
  id: string,
  patch: Partial<Omit<Chapter, 'id' | 'projectId'>>,
  owner?: OwnedOperation,
): Promise<Chapter | undefined> {
  const store = owner?.store ?? ops
  const old = await store.get<Chapter>('chapters', id)
  if (!old) return undefined
  if (owner && old.projectId !== owner.projectId) throw new Error('章节不属于当前操作项目。')
  const next: Chapter = { ...old, ...patch, updatedAt: patch.updatedAt ?? Date.now() }
  await store.put('chapters', { ...next, projectId: old.projectId || currentProjectId })
  // 3.7.0 · W1：正文自动保存实际走这里（patchChapter 只带 content/wordCount），
  // 所以正文变更事实必须在此也发一份 —— 只挂 saveChapter 会漏掉编辑器里的真实写作。
  emitChapterChange(old.projectId || currentProjectId, id, old, next)
  await afterChapterWrite(old, next, owner, store)
  return next
}

/** 3.7.0 · W1：章变更事实（正文是否真的变了由这里判定；标题/摘要改动不误触发正文分析） */
function emitChapterChange(pid: string, recordId: string, old: Chapter | undefined, next: Chapter) {
  const contentChanged = old ? old.content !== next.content : (next.content ?? '').length > 0
  emitDbChange({ pid, kind: 'chapter', tabId: '', recordId, contentChanged })
}

/** 落库后的派生动作：当日码字增量 + 时光机快照 + 项目时间戳（saveChapter / patchChapter 共用） */
async function afterChapterWrite(old: Chapter | undefined, next: Chapter, owner?: OwnedOperation, store = ops) {
  // 记录当日码字增量（正负都记，累加）；addDailyWords 内部已全局串行，跨章并发不会互相覆盖
  if (old && old.wordCount !== next.wordCount) {
    await addDailyWords(next.wordCount - old.wordCount, next.projectId || currentProjectId, store)
  }
  /**
   * 3.5.0 · 码字排行榜账本（**独立于上面的看板统计**）。
   *
   * 🔴 口径不同，不能合并：`dailyStats` 用不含标点的 `wordCount` 差量、且累计截到 0；
   *    排行要求「含标点净增量」并保留负数，以便在当天抵扣。
   * 🔴 只在**正文真的变了**时记账：标题/摘要改动不该产生字数变化。
   * 🔴 记账失败不影响保存（`catch` 吞掉）：稿子落盘是第一优先级；
   *    代价是那一天可能少记几字，服务端有 seq 可对账，不会虚增。
   */
  if (old && old.content !== next.content) {
    const delta = netDeltaOfTexts(old.content, next.content)
    if (delta) void recordRankDelta(next.projectId || currentProjectId, delta).catch(() => undefined)
  } else if (!old && next.content) {
    /**
     * 新建章节时直接带正文（手动新建、AI 生成、Agent 写入都走这里）：
     * 旧实现只在 `old` 存在时记账 ⇒ **新建即写入的正文永远不计入排行**。
     * 按「从无到有」记正增量，与导入区分：导入/恢复走直接写表，不经过本函数。
     */
    const words = countWordsWithPunct(next.content)
    if (words) void recordRankDelta(next.projectId || currentProjectId, words).catch(() => undefined)
  }
  // 时光机：内容有变化时按策略快照（距上次快照 >5 分钟，或达到字数增量阈值且距上次 >=60s）
  if (old && old.content !== next.content) {
    const snaps = await store.getAllByIndex<Snapshot>('snapshots', 'chapterId', next.id)
    const last = snaps.sort((a, b) => b.createdAt - a.createdAt)[0]
    const diff = Math.abs(countWords(next.content) - countWords(old.content))
    const deltaThreshold = getSnapshotAutoCharDelta()
    const elapsed = last ? Date.now() - last.createdAt : Infinity
    const hitTime = elapsed > 5 * 60 * 1000
    const hitDelta = deltaThreshold > 0 && diff >= deltaThreshold && elapsed >= 60 * 1000
    if (!last || hitTime || hitDelta) {
      await createSnapshot(next, 'auto', owner)
    }
  }
  void touchProject(next.projectId || currentProjectId, store)
}

/** 按 pruneSnapshots 优先级挑选要保留的快照（非自动来源优先，上限 MAX_SNAPSHOTS_PER_CHAPTER） */
function safeCreatedAt(s: Snapshot): number {
  return Number.isFinite(s.createdAt) ? s.createdAt : 0
}

export function selectKeptSnapshots(all: Snapshot[], maxKeep = getSnapshotMaxPerChapter()): Snapshot[] {
  const limit = Math.max(1, maxKeep)
  if (all.length <= limit) return all
  const byOldest = [...all].sort((a, b) => safeCreatedAt(a) - safeCreatedAt(b))
  const excess = all.length - limit
  const dropped = new Set(byOldest.filter(s => snapshotSourceOf(s) === 'auto').slice(0, excess).map(s => s.id))
  if (dropped.size < excess) {
    for (const s of byOldest) {
      if (dropped.size >= excess) break
      dropped.add(s.id)
    }
  }
  return all.filter(s => !dropped.has(s.id))
}

/** 构造章节移入回收站的完整快照对象（deleteChapter / deleteVolume 共用，4.0.6 专项审计收口） */
export async function buildTrashItemForChapter(
  ch: Chapter,
  deletedAt: number,
  volumeTitle?: string,
): Promise<{ item: TrashItem; snapIds: string[] }> {
  const pid = ch.projectId || currentProjectId
  const chRow = await ops.get<TableRow>('tableRows', `ch-${ch.id}`)
  const rawSnaps = await ops.getAllByIndex<Snapshot>('snapshots', 'chapterId', ch.id)
  const chSnaps = rawSnaps.filter(s => !s.projectId || s.projectId === pid)
  const keptSnaps = selectKeptSnapshots(chSnaps)
  const item: TrashItem = {
    ...ch,
    projectId: pid,
    deletedAt,
    kind: 'chapter',
    ...(volumeTitle ? { volumeTitle } : {}),
    ...(chRow && (!chRow.projectId || chRow.projectId === pid) && chRow.data ? { masterRowData: { ...chRow.data } } : {}),
    originalOrder: ch.order,
    ...(keptSnaps.length ? { snapshots: keptSnaps } : {}),
  }
  return { item, snapIds: chSnaps.map(s => s.id) }
}

/** 删除章节 → 移入回收站（可恢复，留存台账关联字段、原顺序与快照），并级联删除总表联动行 */
export async function deleteChapter(id: string) {
  const ch = await ops.get<Chapter>('chapters', id)
  if (ch && ch.projectId !== currentProjectId) {
    throw new Error('章节不属于当前项目，已拒绝删除。')
  }
  let snapIds: string[] = []
  if (ch) {
    const vol = await ops.get<Volume>('volumes', ch.volumeId)
    const volTitle = vol && vol.projectId === currentProjectId ? vol.title : undefined
    const built = await buildTrashItemForChapter(ch, Date.now(), volTitle)
    snapIds = built.snapIds
    await ops.put('trash', built.item)
  }
  await ops.del('chapters', id)
  /**
   * 3.5.0 · 删除章节要在排行账本里记「负的正文净增量」。
   * 🔴 这条路径**不经过** `afterChapterWrite`（删表不是保存），所以必须单独记，
   *    否则「删掉一章」在排行里永远看不到减少，周月会被虚增。
   * 🔴 只记正文（含标点），与保存路径同口径；失败不阻断删除。
   */
  if (ch) {
    void recordChapterDeleted(currentProjectId, ch.content).catch(() => undefined)
    emitDbChange({ pid: currentProjectId, kind: 'chapter', tabId: '', recordId: id, contentChanged: true })
    void touchProject(currentProjectId)
  }
  await ops.del('tableRows', `ch-${id}`)
  // 级联清理该章的「时光机」快照
  if (snapIds.length) await ops.bulkDel('snapshots', snapIds)
}

// ============ 时光机：章节版本快照 ============

/**
 * 快照来源（2.4.0 · A3）。
 *
 * 为什么要区分：**AI 动笔前留的旧稿**与**写作过程中的定时留档**，价值完全不同 ——
 * 前者是"这一章我是怎么写出来的"的证据（作者事后最想找回来的往往是它），
 * 后者只是过程中的常规留档。两者抢同一个名额时，必须先牺牲后者（见 pruneSnapshots）。
 */
export type SnapshotSource = 'auto' | 'ai-rewrite' | 'ai-continue' | 'ai-generate' | 'manual-restore' | 'manual-named'

export interface Snapshot {
  id: string
  projectId: string
  chapterId: string
  chapterTitle: string
  content: string
  wordCount: number
  createdAt: number
  /**
   * 来源。⚠️ **可选**：老库里的快照没有这个字段 —— 一律按 `'auto'` 处理，
   * 读取侧统一走 `snapshotSourceOf()`，别直接读 `s.source`（会拿到 undefined）。
   */
  source?: SnapshotSource
  label?: string
  note?: string
}

/** 读快照来源：老数据缺字段时按「自动」处理 */
export function snapshotSourceOf(s: Snapshot): SnapshotSource {
  return s.source ?? 'auto'
}

/** AI 来源的快照（进备份的那一类） */
export function isAISnapshot(s: Snapshot): boolean {
  return snapshotSourceOf(s).startsWith('ai-')
}

/** 显式命名的版本和 AI 版本随手动项目包携带；自动备份仍不包含快照。 */
export function isExportableSnapshot(s: Snapshot): boolean {
  return isAISnapshot(s) || snapshotSourceOf(s) === 'manual-named'
}

/** 每章快照上限基线常量（未配置或无 localStorage 时回退值） */
export const MAX_SNAPSHOTS_PER_CHAPTER = 12
export const SNAPSHOT_MAX_OPTIONS = ['12', '30', '60', '100'] as const
export const SNAPSHOT_DELTA_OPTIONS = ['0', '200', '500', '1000'] as const

/** 读取本机配置的每章快照上限（无浏览器环境/localStorage 时安全回退基线常量 12） */
export function getSnapshotMaxPerChapter(): number {
  if (typeof window === 'undefined' || typeof localStorage === 'undefined') return MAX_SNAPSHOTS_PER_CHAPTER
  const raw = readEnumPref('snapshot-max-per-chapter', SNAPSHOT_MAX_OPTIONS, '30')
  const n = Number(raw)
  return Number.isFinite(n) && n >= 12 ? n : MAX_SNAPSHOTS_PER_CHAPTER
}

/** 读取本机配置的「字数变化触发自动快照」阈值（0 = 关闭字数触发，仅按 5 分钟触发） */
export function getSnapshotAutoCharDelta(): number {
  if (typeof localStorage === 'undefined') return 200
  const raw = readEnumPref('snapshot-auto-char-delta', SNAPSHOT_DELTA_OPTIONS, '200')
  const n = Number(raw)
  return Number.isFinite(n) && n >= 0 ? n : 200
}

/**
 * 裁到每章上限。
 *
 * 🔴 策略（2026-09-21）：**优先丢最旧的「自动」快照**。
 *    AI 快照攒不满名额时才轮到它们，且仍从最旧的开始丢 ——
 *    既守住"总数不超过 12 份"的体积账，又尽量保住作者最可能需要的那些版本。
 */
async function pruneSnapshots(chapterId: string, owner?: OwnedOperation): Promise<number> {
  const store = owner?.store ?? ops
  const all = await store.getAllByIndex<Snapshot>('snapshots', 'chapterId', chapterId)
  const excess = all.length - getSnapshotMaxPerChapter()
  if (excess <= 0) return 0
  const byOldest = [...all].sort((a, b) => safeCreatedAt(a) - safeCreatedAt(b))
  const drop = byOldest.filter(s => snapshotSourceOf(s) === 'auto').slice(0, excess)
  if (drop.length < excess) {
    const dropped = new Set(drop.map(d => d.id))
    for (const s of byOldest) {
      if (drop.length >= excess) break
      if (!dropped.has(s.id)) { drop.push(s); dropped.add(s.id) }
    }
  }
  await store.bulkDel('snapshots', drop.map(d => d.id))
  return drop.length
}

/**
 * 存一版快照。
 * @param source 来源，默认 `'auto'`（写作过程中的定时留档）；
 *               AI 动笔前请显式传 `'ai-rewrite'` / `'ai-continue'` / `'ai-generate'`。
 */
export async function createSnapshot(ch: Chapter, source: SnapshotSource = 'auto', owner?: OwnedOperation, metadata?: { label: string; note: string }): Promise<Snapshot> {
  owner?.assertCurrent()
  if (owner && ch.projectId !== owner.projectId) throw new Error('章节快照不属于当前操作项目。')
  if (source === 'manual-named' && (!metadata || !metadata.label.trim() || metadata.label.trim().length > 40 || metadata.note.trim().length > 200)) throw new Error('请填写 1 至 40 字的名称，备注最多 200 字。')
  const snap: Snapshot = {
    id: uid(), projectId: ch.projectId || currentProjectId, chapterId: ch.id,
    chapterTitle: ch.title, content: ch.content, wordCount: ch.wordCount, createdAt: Date.now(),
    source,
    ...(source === 'manual-named' && metadata ? { label: metadata.label.trim(), note: metadata.note.trim() } : {}),
  }
  await (owner?.store ?? ops).put('snapshots', snap)
  await pruneSnapshots(ch.id, owner)
  return snap
}
export async function getSnapshots(chapterId: string): Promise<Snapshot[]> {
  return (await ops.getAllByIndex<Snapshot>('snapshots', 'chapterId', chapterId))
    .sort((a, b) => b.createdAt - a.createdAt)
}

/**
 * 取当前项目的**全部**快照（一次全表读）。
 *
 * 用途：整书证据包要按章统计「保留了几版」—— 逐章调 {@link getSnapshots} 会打 N 次库
 * （300 章 = 300 次），一次全表读再分组要快得多。
 */
export async function getAllSnapshots(): Promise<Snapshot[]> {
  const all = await ops.getAll<Snapshot>('snapshots')
  return all.filter(s => s.projectId === currentProjectId)
}

// ============ 回收站 ============
export interface TrashItem extends Chapter {
  kind: 'chapter'
  deletedAt: number
  volumeTitle?: string // 删除时记录所属卷名（恢复时提示用）
  /** 删除前「章节台账」ch-<id> 行的完整 data，恢复时无损还原（4.0.6 · T0.1） */
  masterRowData?: Record<string, string>
  /** 删除前在卷内的顺序位置，原卷仍在时优先插回原位（4.0.6 · T0.1） */
  originalOrder?: number
  /** 删除前该章的快照集合（上限 MAX_SNAPSHOTS_PER_CHAPTER，4.0.6 · T0.1） */
  snapshots?: Snapshot[]
}
export async function listTrash(): Promise<TrashItem[]> {
  const all = await ops.getAll<TrashItem>('trash')
  return all.filter(t => t.projectId === currentProjectId).sort((a, b) => b.deletedAt - a.deletedAt)
}
/** 恢复章节：原卷还在且记录了原位置则插回原位并重排，否则放回末尾/「已恢复章节」卷；同步还原台账字段与快照 */
export async function restoreFromTrash(id: string): Promise<Chapter | null> {
  const pid = currentProjectId
  const item = await ops.get<TrashItem>('trash', id)
  if (!item || item.projectId !== pid) return null
  const {
    kind: _k, deletedAt: _d, volumeTitle: _vt,
    masterRowData, originalOrder, snapshots: savedSnapshots,
    ...ch
  } = item
  let volumeId = ch.volumeId
  const rawVol = await ops.get<Volume>('volumes', volumeId)
  const volExists = rawVol && rawVol.projectId === pid ? rawVol : undefined
  if (!volExists) {
    const vols = (await ops.getAll<Volume>('volumes')).filter(v => v.projectId === pid)
    let vol = vols.find(v => v.isFree !== true && v.title === '已恢复章节')
    if (!vol) {
      // 🔴 只数真卷：自由卷 order 是哨兵值（恒排最前，见 lib/freeVolume.ts），
      //    拿 vols.length 当基准会让这个兜底卷的序号偏大一位
      const realMax = vols.filter(v => v.isFree !== true).reduce((m, v) => Math.max(m, v.order ?? 0), -1)
      vol = { id: uid(), projectId: pid, order: realMax + 1, title: '已恢复章节', description: '回收站恢复的章节默认放这里', createdAt: Date.now() }
      await ops.put('volumes', vol)
    }
    volumeId = vol.id
  }
  const sib = (await ops.getAll<Chapter>('chapters'))
    .filter(c => c.projectId === pid && c.volumeId === volumeId && c.id !== ch.id)
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
  const hasOriginalOrder = Boolean(volExists && typeof originalOrder === 'number' && Number.isFinite(originalOrder))
  let restored: Chapter
  if (hasOriginalOrder) {
    const targetOrder = originalOrder as number
    const before = sib.filter(c => (c.order ?? 0) < targetOrder)
    const after = sib.filter(c => (c.order ?? 0) >= targetOrder)
    const ordered: Chapter[] = []
    restored = { ...ch, projectId: pid, volumeId, order: before.length, updatedAt: Date.now() }
    for (const c of before) ordered.push(c)
    ordered.push(restored)
    for (const c of after) ordered.push(c)
    for (let i = 0; i < ordered.length; i++) {
      const c = ordered[i]
      if (c.id === restored.id) {
        restored = { ...restored, order: i }
      } else if (c.order !== i) {
        await ops.put('chapters', { ...c, order: i })
      }
    }
  } else {
    const nextOrder = sib.reduce((m, c) => Math.max(m, c.order ?? 0), -1) + 1
    restored = { ...ch, projectId: pid, volumeId, order: nextOrder, updatedAt: Date.now() }
  }
  await ops.put('chapters', restored)
  /**
   * 3.5.0 · 恢复与删除**对冲**：删除时记了负增量，恢复必须记回正增量，
   * 否则「删了又恢复」会在排行里净减一次（周月被低估）。
   * 🔴 这条路径与导入不同：恢复的是**用户自己刚删的正文**，属于当日真实写作的往返。
   */
  const restoredWords = countWordsWithPunct(restored.content || '')
  if (restoredWords) void recordRankDelta(pid, restoredWords).catch(() => undefined)
  // 删除章节时会一并删除「章节台账」中的 ch-<id> 联动行；恢复时重建并还原全部历史台账字段，
  // 仅覆盖动态同步列（标题 / 一句话事件 / 字数），兼容无 masterRowData 的旧回收站记录。
  const masterRows = (await ops.getAll<TableRow>('tableRows')).filter(
    r => r.tabId === `chapter-vol-${volumeId}` && r.projectId === pid,
  )
  const maxOrder = masterRows.reduce((mx, r) => Math.max(mx, r.order ?? 0), 0)
  const restoredData: Record<string, string> = masterRowData
    ? { ...masterRowData }
    : {
        '章节号': '', '章节标题': restored.title,
        '一句话事件': restored.summary, '出场人物': '', '埋设伏笔编号': '',
        '回收伏笔编号': '', '细纲状态': '无', '字数': String(restored.wordCount),
        '发布日期': '', '备注': '',
      }
  restoredData['章节标题'] = restored.title
  restoredData['一句话事件'] = restored.summary
  restoredData['字数'] = String(restored.wordCount)
  // 原卷已删或标记不计入序号时清空旧「章节号」，避免恢复后重号（随后由 resyncChapterMasterNumbers 重排）
  if (!volExists || restored.excludeFromNumbering) {
    restoredData['章节号'] = ''
  }
  await ops.put('tableRows', {
    id: `ch-${restored.id}`,
    projectId: pid,
    tabId: `chapter-vol-${volumeId}`,
    data: restoredData,
    order: hasOriginalOrder ? restored.order + 1 : maxOrder + 1,
  })
  // 还原被级联清理的「时光机」快照（跳过已存在的 id 及归属不符的快照）
  if (savedSnapshots?.length) {
    const existingSnaps = await ops.getAllByIndex<Snapshot>('snapshots', 'chapterId', restored.id)
    const existingIds = new Set(existingSnaps.map(s => s.id))
    for (const s of savedSnapshots) {
      if (!s?.id || existingIds.has(s.id)) continue
      if (s.chapterId && s.chapterId !== restored.id) continue
      if (s.projectId && s.projectId !== pid) continue
      await ops.put('snapshots', { ...s, projectId: pid, chapterId: restored.id })
      existingIds.add(s.id)
    }
    await pruneSnapshots(restored.id)
  }
  await ops.del('trash', id)
  emitDbChange({ pid, kind: 'chapter', tabId: '', recordId: restored.id, contentChanged: true })
  void touchProject(pid)
  return restored
}
export async function purgeTrashItem(id: string) {
  const item = await ops.get<TrashItem>('trash', id)
  if (!item || item.projectId !== currentProjectId) return
  await ops.del('trash', id)
}
export async function emptyTrash() {
  const all = await ops.getAll<TrashItem>('trash')
  for (const t of all) {
    if (t.projectId === currentProjectId) await ops.del('trash', t.id)
  }
}

/**
 * 章节正文/摘要/标题 FTS5 快速检索（3.8.0 · Phase S4-2）。
 * 优先走本地 SQLite FTS5，按命中 id 精准取章节对象；未建索引环境透明回落。
 */
export async function searchChaptersByFts(
  projectId: string,
  query: string,
  limit = 60,
): Promise<{ chapter: Chapter; snippet: string }[]> {
  const pid = projectId || currentProjectId
  const hits = await searchStoreFts(ops, { projectId: pid, query, stores: ['chapters'], limit })
  const out: { chapter: Chapter; snippet: string }[] = []
  for (const hit of hits) {
    const ch = await ops.get<Chapter>('chapters', hit.pk)
    if (ch) out.push({ chapter: ch, snippet: hit.snippet })
  }
  return out
}

/** 当前后端是否真的提供 FTS5（桌面/便携的 SQLite 索引；Web 的 IDB 没有）。 */
export function hasNativeFtsSearch(): boolean {
  return typeof ops.searchFts === 'function'
}

/**
 * 直连原生 FTS5 全表检索（桌面/便携）。返回 null = 本后端没有该能力或索引暂不可用，
 * 调用方据此回落到共享 Worker 倒排索引 —— 不在这里假装「搜过了、没结果」。
 */
export async function searchAllByNativeFts(
  projectId: string,
  query: string,
  limit = 60,
): Promise<FtsSearchHit[] | null> {
  const fn = ops.searchFts
  if (typeof fn !== 'function') return null
  try {
    return await fn.call(ops, { projectId, query, stores: ['chapters', 'cardRecords', 'tableRows'], limit })
  } catch {
    return null
  }
}

/**
 * #2 只读孤儿章自检：仅找出 projectId 为空或不属于任何现存项目的章节记录，绝不触碰其他正常项目。
 */
export async function findOrphanChapters(): Promise<Chapter[]> {
  const [allChapters, allProjects] = await Promise.all([
    ops.getAll<Chapter>('chapters'),
    ops.getAll<Project>('projects'),
  ])
  const validPids = new Set(allProjects.map(p => p.id).filter(Boolean))
  return allChapters
    .filter(c => !c.projectId || !validPids.has(c.projectId))
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
}

export interface OrphanChapterSummary {
  total: number
  nonEmptyCount: number
  emptyPidCount: number
  danglingPidCount: number
  sampleTitles: string[]
  looksLikeDemo: boolean
}

const DEMO_TITLE_MARKS = new Set([
  '第1章 废脉', '第2章 塔灵', '第3章 劈柴也是修行', '第4章 雨夜截杀', '第5章 外门大比',
  '第28章 剑破三台', '第29章 残魂镇门', '第30章 剑锁中州',
])

/** 只读汇总孤儿章节来源特征（空归属 vs 已删项目残留、是否为示范项目《吞天神脉》正文）。 */
export function summarizeOrphanChapters(orphans: readonly Chapter[]): OrphanChapterSummary {
  let nonEmptyCount = 0
  let emptyPidCount = 0
  let danglingPidCount = 0
  let demoHits = 0
  for (const ch of orphans) {
    if ((ch.content ?? '').trim().length > 0) nonEmptyCount++
    if (!ch.projectId) emptyPidCount++
    else danglingPidCount++
    if (DEMO_TITLE_MARKS.has((ch.title ?? '').trim())) demoHits++
  }
  return {
    total: orphans.length,
    nonEmptyCount,
    emptyPidCount,
    danglingPidCount,
    sampleTitles: orphans.slice(0, 5).map(c => (c.title || '未命名章节').trim()),
    looksLikeDemo: demoHits >= 3,
  }
}

/**
 * 用户显式确认后的孤儿章彻底清理：二次校验仍为孤儿后才删除，绝不触碰任何现存正常项目的章节。
 */
export async function purgeOrphanChapters(chapterIds: readonly string[]): Promise<number> {
  if (chapterIds.length === 0) return 0
  const [allProjects, allChapters] = await Promise.all([
    ops.getAll<Project>('projects'),
    ops.getAll<Chapter>('chapters'),
  ])
  const validPids = new Set(allProjects.map(p => p.id).filter(Boolean))
  const idSet = new Set(chapterIds)
  const victimIds: string[] = []
  for (const ch of allChapters) {
    if (!idSet.has(ch.id)) continue
    if (ch.projectId && validPids.has(ch.projectId)) continue
    victimIds.push(ch.id)
  }
  if (victimIds.length) await ops.bulkDel('chapters', victimIds)
  return victimIds.length
}

/**
 * #2 用户显式确认后的孤儿章补挂：二次校验仍为孤儿后再将 projectId 补挂到目标项目，不改正文/标题/字数。
 */
export async function reattachOrphanChapters(targetProjectId: string, chapterIds: readonly string[]): Promise<number> {
  if (!targetProjectId || chapterIds.length === 0) return 0
  const allProjects = await ops.getAll<Project>('projects')
  const validPids = new Set(allProjects.map(p => p.id).filter(Boolean))
  if (!validPids.has(targetProjectId)) return 0
  const idSet = new Set(chapterIds)
  const allChapters = await ops.getAll<Chapter>('chapters')
  let count = 0
  for (const ch of allChapters) {
    if (!idSet.has(ch.id)) continue
    if (ch.projectId && validPids.has(ch.projectId)) continue
    await ops.put('chapters', { ...ch, projectId: targetProjectId })
    count++
  }
  if (count > 0) await touchProject(targetProjectId)
  return count
}
