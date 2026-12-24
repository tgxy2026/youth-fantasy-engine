// ============ 存储层 · 卷 / 卷台账 ============
// 2026-09-19 结构优化 D2：自 db.ts 拆出。
// ⚠️ `VOL_LEDGER_PREFIX`（卷台账表的 tabId 前缀）定义在本文件，projects / migrations / backups 都从这里取。
import type { Volume, Chapter, TableRow } from '@/lib/types'
import { ops, currentProjectId, touchProject } from '@/lib/db/core'
import { countWordsWithPunct } from '@/lib/community/limits'
import { recordRankDelta } from '@/lib/community/rankLedger'
import { buildTrashItemForChapter } from '@/lib/db/chapters'
import type { OwnedOperation } from '@/lib/storage/ownedOperation'

// ============ 卷 ============
export async function getAllVolumes(owner?: OwnedOperation): Promise<Volume[]> {
  const pid = owner?.projectId ?? currentProjectId
  const all = await (owner?.store ?? ops).getAll<Volume>('volumes')
  return all.filter(v => v.projectId === pid).sort((a, b) => a.order - b.order)
}
/**
 * 按**指定项目 id** 读卷（3.7.5 · Q-03 阅读模式）。
 * 🔴 首页「阅读模式」打开时并没有"当前打开的项目"，`getAllVolumes()` 会按空 pid 过滤 ⇒ 读不到任何卷。
 */
export async function getVolumesFor(projectId: string): Promise<Volume[]> {
  if (!projectId) return []
  const all = await ops.getAll<Volume>('volumes')
  return all.filter(v => v.projectId === projectId).sort((a, b) => a.order - b.order)
}

export async function saveVolume(v: Volume, owner?: OwnedOperation) {
  const store = owner?.store ?? ops, pid = v.projectId || currentProjectId
  owner?.assertCurrent()
  if (owner && pid !== owner.projectId) throw new Error('卷不属于当前操作项目。')
  await store.put('volumes', { ...v, projectId: pid })
  void touchProject(owner ? pid : currentProjectId, store)
}
export async function deleteVolume(id: string) {
  const pid = currentProjectId
  const vol = await ops.get<Volume>('volumes', id)
  if (vol && vol.projectId !== pid) {
    throw new Error('卷不属于当前项目，已拒绝删除。')
  }
  const allCh = await ops.getAll<Chapter>('chapters')
  const now = Date.now()
  await ops.del('volumes', id)
  let removedWords = 0
  for (const c of allCh) {
    if (c.projectId === pid && c.volumeId === id) {
      removedWords += countWordsWithPunct(c.content || '')
      const built = await buildTrashItemForChapter(c, now, vol?.title)
      await ops.put('trash', built.item)
      await ops.del('chapters', c.id)
      await ops.del('tableRows', `ch-${c.id}`)
      if (built.snapIds.length) await ops.bulkDel('snapshots', built.snapIds)
    }
  }
  /**
   * 3.5.0 · 删卷连带删章：排行榜账本要记负的正文净增量。
   * 🔴 这里是**批量删除的第二个入口**（另一个是 `deleteChapter`），漏一处就会让
   *    「删整卷」在排行里完全看不见减少。
   * 🔴 合并成一次写入：一次删几百章不该产生几百次读改写。
   */
  if (removedWords) void recordRankDelta(pid, -removedWords).catch(() => undefined)
}

// ============ 卷台账（按卷建表） ============
/** 卷台账表的 tabId 前缀（与 schema.getVolumeLedgerTabId 保持一致，避免循环依赖此处直接拼） */
export const VOL_LEDGER_PREFIX = 'chapter-vol-'

/**
 * 聚合所有卷的章节台账行（按卷建表后，章节台账分散在 chapter-vol-<volumeId> 各表中）。
 * 返回打平的 TableRow[]，供伏笔引擎 / 一致性核查 / 全文检索 / 情节推演等需要"全卷视角"的地方使用。
 */
export async function getAllChapterLedgerRows(): Promise<TableRow[]> {
  // 🔴 2026-09-22 六维审计 P2：原来是「逐卷调 `getTableRows`」。
  //    `getTableRows` 走的是 `getAllByIndex('tableRows','tabId',…)` —— **只有 idb 端是真索引**，
  //    portable / desktop / cloud 三端都是「读全表再按字段过滤」（见 `tabs.ts` 那句注释），
  //    所以逐卷调用在文件型后端上 = **N 卷 N 次全表读**。
  //    改为**一次全表读 + 内存按前缀过滤**，过滤/排序语义与 `getTableRows` 保持一致
  //    （当前项目限定 + order 排序）—— 伏笔引擎 / 一致性核查 / 全文检索都吃这条路径。
  const all = await ops.getAll<TableRow>('tableRows')
  return all
    .filter(r => String(r.tabId).startsWith(VOL_LEDGER_PREFIX) && r.projectId === currentProjectId)
    .sort((a, b) => a.order - b.order)
}

/**
 * 按**指定项目 id** 聚合卷台账（3.2.0 Q2 召回权限复核）。
 * 理由同 `getCardRecordsFor`：异步任务可能已经切书，不能用"当前项目"代替。
 */
export async function getAllChapterLedgerRowsFor(pid: string): Promise<TableRow[]> {
  if (!pid) return []
  const all = await ops.getAll<TableRow>('tableRows')
  return all
    .filter(r => String(r.tabId).startsWith(VOL_LEDGER_PREFIX) && r.projectId === pid)
    .sort((a, b) => a.order - b.order)
}

/** 章节移动卷后，清理其在"其它卷台账表"里的孤儿行（行 id 形如 ch-<chapterId>，跨表唯一） */
export async function purgeLedgerRowEverywhere(chId: string, exceptVolumeId: string, owner?: OwnedOperation) {
  const rid = `ch-${chId}`
  const store = owner?.store ?? ops, pid = owner?.projectId ?? currentProjectId
  const all = await store.getAll<TableRow>('tableRows')
  const targets = all.filter(
    r => r.projectId === pid && r.id === rid && r.tabId !== `${VOL_LEDGER_PREFIX}${exceptVolumeId}`,
  )
  if (targets.length) await store.bulkDel('tableRows', targets.map(t => t.id))
}
