import type { CardRecord, Chapter, Project, TableRow, Volume } from '@/lib/types'
import { CONFLICT_KEY_PREFIX } from '@/lib/sync/desktopCloudSync'
import { currentProjectId, ops, persistAfterRestore } from '@/lib/db/core'
import { createAutoBackup } from '@/lib/db/backups'
import { createSnapshot } from '@/lib/db/chapters'
import { addDailyWords } from '@/lib/db/meta'
import { getDesktopCloudStatus, isDesktopCloudUnavailable } from '@/lib/sync/desktopCloudSync'
import {
  describeRestorableProblem, sameConflictRecord,
  type RestorableConflictStore,
} from '@/lib/sync/conflictRecords'
import { conflictStoreLabel } from '@/lib/sync/conflictView'

export interface StoredSyncConflict {
  metaKey: string
  store: string
  key: unknown
  at: number
  local: unknown
  server: unknown
  resolvedAt?: number
}

type MetaRow = { key: string; value: Partial<StoredSyncConflict> }

/** 冲突副本属于本机 meta，不参与云同步；老记录没有处理状态时视为未处理。 */
export async function listSyncConflicts(): Promise<StoredSyncConflict[]> {
  const rows = await ops.getAll<MetaRow>('meta')
  return rows.filter(r => typeof r.key === 'string' && r.key.startsWith(CONFLICT_KEY_PREFIX))
    .map(r => ({
      metaKey: r.key,
      store: String(r.value?.store ?? ''), key: r.value?.key,
      at: Number(r.value?.at ?? 0), local: r.value?.local, server: r.value?.server,
      resolvedAt: typeof r.value?.resolvedAt === 'number' ? r.value.resolvedAt : undefined,
    }))
    .sort((a, b) => b.at - a.at)
}

async function getConflict(metaKey: string): Promise<StoredSyncConflict> {
  if (!metaKey.startsWith(CONFLICT_KEY_PREFIX)) throw new Error('无效的冲突记录')
  const row = await ops.get<MetaRow>('meta', metaKey)
  if (!row?.value) throw new Error('冲突副本已不存在，请刷新列表')
  return { metaKey, store: String(row.value.store ?? ''), key: row.value.key,
    at: Number(row.value.at ?? 0), local: row.value.local, server: row.value.server,
    resolvedAt: row.value.resolvedAt }
}

export async function markSyncConflictResolved(metaKey: string): Promise<void> {
  const c = await getConflict(metaKey)
  await ops.put('meta', { key: metaKey, value: { store: c.store, key: c.key, at: c.at,
    local: c.local, server: c.server, resolvedAt: Date.now() } })
}

export async function deleteSyncConflict(metaKey: string): Promise<void> {
  await getConflict(metaKey)
  await ops.del('meta', metaKey)
}

export interface ConflictRestoreResult {
  warnings: string[]
  /** 仅确认本机持久化，不代表远端已同步。未确认时界面禁止刷新。 */
  persisted: boolean
}

/** 备份标签里要能认出是哪一条：章节用标题，卡片用名字，表格行用名称 / 标题栏 */
function recordTitle(store: RestorableConflictStore, rec: Record<string, unknown>): string {
  if (store === 'chapters') return String(rec.title ?? '')
  if (store === 'cardRecords') return String(rec.name ?? '')
  const data = (rec.data && typeof rec.data === 'object' ? rec.data : {}) as Record<string, unknown>
  return String(data['名称'] ?? data['标题'] ?? data['术语'] ?? rec.id ?? '')
}

/**
 * 恢复云端那一版（章节 / 角色卡 / 表格设定共用一条链路）。
 *
 * 🔴 安全规则**逐条不放宽**（与 3.1 起一致）：
 *   同步进行中、store 不支持、云端副本缺失 / 主键对不上 / 不属当前项目 / 必需字段不全、
 *   本机那条已不存在、冲突后本机又改过、恢复前备份没建成、备份期间记录又变了 —— 一律拒绝，
 *   并且**绝不写任何数据**。
 *
 * 3.8.4 起按冲突记录自己的 store 判定（原先只有 `restoreServerChapterFromConflict` 一条章节专用入口，
 * 判定逻辑完全相同，只是把「是不是章节」从入口挪进了 `describeRestorableProblem`）。
 */
export async function restoreServerRecordFromConflict(metaKey: string): Promise<ConflictRestoreResult> {
  const projectId = currentProjectId
  const store = ops
  const assertContext = () => {
    if (currentProjectId !== projectId || ops !== store) throw new Error('项目或存储已切换，本次没有覆盖记录，请回到原项目后重试')
  }
  if (getDesktopCloudStatus() === 'syncing') throw new Error('同步仍在进行，请等待同步结束后再恢复')
  const c = await getConflict(metaKey)
  assertContext()
  const problem = describeRestorableProblem(c.store, c.key, c.server, projectId)
  if (problem) throw new Error(problem)
  const storeName = c.store as RestorableConflictStore
  const label = conflictStoreLabel(storeName)
  const server = c.server as Record<string, unknown>
  const recordId = String(server.id)
  if (storeName === 'chapters') {
    const volume = await store.get<Volume>('volumes', String(server.volumeId))
    assertContext()
    if (!volume || volume.projectId !== projectId) throw new Error('冲突章节所属分卷不存在，请先导出双方数据手工核对')
  }
  const current = await store.get<Record<string, unknown>>(storeName, recordId)
  assertContext()
  if (!current || current.projectId !== projectId) throw new Error(`当前${label}已不存在，请先导出双方数据手工核对`)
  if (!sameConflictRecord(storeName, current, c.local)) {
    throw new Error(`冲突发生后本机${label}已有新改动，请先导出双方数据，避免覆盖后续写作`)
  }
  const backup = await createAutoBackup(projectId, 'manual', `恢复同步冲突前 · ${recordTitle(storeName, current)}`)
  assertContext()
  if (!backup) throw new Error('未能创建恢复前备份，本次没有改动任何数据')
  // 🔴 只有章节有「本机快照」这条退路；卡片 / 表格行恢复前靠上面那份整项目备份兜底。
  const snapshot = storeName === 'chapters' ? await createSnapshot(current as unknown as Chapter, 'manual-restore') : null
  assertContext()
  if (getDesktopCloudStatus() === 'syncing') throw new Error('备份期间开始了新一轮同步，本次没有改动数据，请稍后重试')
  const latest = await store.get<Record<string, unknown>>(storeName, recordId)
  assertContext()
  if (!latest || !sameConflictRecord(storeName, latest, current)) {
    throw new Error(`备份期间${label}发生了变化，本次没有覆盖，请核对最新内容`)
  }
  const restored = storeName === 'cardRecords'
    // 卡片没有 updatedAt 字段：凭空加一个会被写进数据文件并参与同步比对
    ? { ...server, projectId } as unknown as CardRecord
    : { ...server, projectId, updatedAt: Date.now() } as unknown as Chapter | TableRow
  await store.put(storeName, restored)
  const records: { store: string; value: unknown }[] = [{ store: storeName, value: restored }]
  if (snapshot) records.push({ store: 'snapshots', value: snapshot })
  // 🔴 侧信道失败不再只 console.warn：主操作（记录已恢复）成功、下游动作没跟上时，
  //    必须如实回给界面 —— 否则作者看到「已恢复」，却发现字数统计没变、冲突还标着「待处理」。
  const warnings: string[] = []
  if (storeName === 'chapters') {
    try {
      const stat = await addDailyWords(Number(server.wordCount) - Number(current.wordCount), projectId, store)
      if (stat) records.push({ store: 'dailyStats', value: stat })
    }
    catch (e) { console.warn('[sync] 恢复章节成功，但每日字数统计更新失败：', e); warnings.push('每日字数统计未更新') }
  }
  try {
    const project = await store.get<Project>('projects', projectId)
    if (project) {
      const updated = { ...project, updatedAt: Date.now() }
      await store.put('projects', updated)
      records.push({ store: 'projects', value: updated })
    }
  } catch (e) { console.warn('[sync] 恢复成功，但项目更新时间更新失败：', e); warnings.push('项目更新时间未更新') }
  const persisted = await persistAfterRestore(records)
  if (!persisted) warnings.push('恢复结果尚未确认写入磁盘，请勿刷新或关闭应用，请先导出数据或重试保存')
  // 先确认记录保存，再把冲突标为已处理；保存失败时保留待处理入口。
  if (persisted) {
    try {
      const resolved = { key: metaKey, value: { store: c.store, key: c.key, at: c.at,
        local: c.local, server: c.server, resolvedAt: Date.now() } }
      await store.put('meta', resolved)
      if (!(await persistAfterRestore([{ store: 'meta', value: resolved }]))) warnings.push('冲突处理状态尚未确认写入磁盘')
    } catch (e) { console.warn('[sync] 恢复成功，但冲突处理状态更新失败：', e); warnings.push('冲突记录未标记为已处理') }
  }
  if (isDesktopCloudUnavailable() || getDesktopCloudStatus() === 'error') warnings.push('云端同步尚未完成，请在连接恢复后检查同步状态')
  return { warnings, persisted }
}
