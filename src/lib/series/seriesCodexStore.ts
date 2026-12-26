/**
 * M1｜系列宇宙共享库存储适配（对接 db + settingsKV）
 *
 * 🔴 隔离红线：
 *   · 母库只读，子书的编辑/断链/快照绝不写回母库项目；
 *   · 未绑定 series 的项目零额外读库开销。
 */
import * as db from '@/lib/db'
import { uid } from '@/lib/app/id'
import type { Project, SeriesCodexLink, TableRow } from '@/lib/types'
import {
  SERIES_CODEX_FORM_TABS,
  SERIES_CODEX_TABLE_TABS,
  buildSeriesPack,
  createCopyOnWriteRow,
  isSeriesFormTab,
  isSeriesTableTab,
  mergeSeriesFormData,
  mergeSeriesTableRows,
  planSeriesUnlink,
  type MergedSeriesTableRow,
  type SeriesCodexPack,
  type SeriesCodexSnapshot,
  type SeriesCodexTableEntry,
} from '@/lib/series/seriesCodex'

const PACK_KV_PREFIX = 'series-codex-pack:'

function packKvKey(projectId: string): string {
  return `${PACK_KV_PREFIX}${projectId}`
}

/** 从指定项目只读采集 7 类设定快照 */
export async function collectProjectCodexSnapshot(projectId: string): Promise<SeriesCodexSnapshot> {
  const forms: Record<string, Record<string, string>> = {}
  const tables: Record<string, SeriesCodexTableEntry[]> = {}

  await Promise.all([
    ...SERIES_CODEX_FORM_TABS.map(async tabId => {
      const data = await db.getFormDataFor(projectId, tabId)
      if (data && Object.keys(data).length > 0) forms[tabId] = { ...data }
    }),
    ...SERIES_CODEX_TABLE_TABS.map(async tabId => {
      const rows = await db.getTableRowsFor(projectId, tabId)
      if (rows.length > 0) tables[tabId] = rows.map(r => ({ id: r.id, data: { ...r.data } }))
    }),
  ])

  return { forms, tables }
}

/** 读取指定项目的系列母库只读快照（未绑定或母库不可达时返回 null） */
export async function loadSeriesMasterSnapshot(
  projectId: string,
): Promise<{ link: SeriesCodexLink; snapshot: SeriesCodexSnapshot } | null> {
  if (!projectId) return null
  const projects = await db.getAllProjects()
  const proj = projects.find(p => p.id === projectId)
  const link = proj?.series
  if (!link || link.role !== 'member') return null

  if (link.sourceKind === 'project' && link.masterProjectId) {
    if (link.masterProjectId === projectId) return null
    const masterExists = projects.some(p => p.id === link.masterProjectId)
    if (!masterExists) return null
    const snapshot = await collectProjectCodexSnapshot(link.masterProjectId)
    return { link, snapshot }
  }

  if (link.sourceKind === 'pack') {
    const saved = await db.getSetting<SeriesCodexPack | null>(packKvKey(projectId), null)
    if (!saved || !saved.forms || !saved.tables) return null
    return { link, snapshot: { forms: saved.forms, tables: saved.tables } }
  }
  return null
}

/** 导出指定项目的 7 类设定为 `yfe-series-pack` */
export async function exportProjectAsSeriesPack(projectId: string, seriesName?: string): Promise<SeriesCodexPack> {
  const projects = await db.getAllProjects()
  const proj = projects.find(p => p.id === projectId)
  const snapshot = await collectProjectCodexSnapshot(projectId)
  const name = seriesName?.trim() || proj?.name || '系列母库'
  const seriesId = proj?.series?.seriesId || `series-${projectId.slice(0, 8)}`
  return buildSeriesPack(seriesId, name, snapshot)
}

/** 将子书绑定到本机另一个项目作为系列母库（只读挂载） */
export async function bindProjectToMasterProject(childProjectId: string, masterProject: Project): Promise<SeriesCodexLink> {
  if (childProjectId === masterProject.id) throw new Error('不能把项目自身设为系列母库')
  const projects = await db.getAllProjects()
  const child = projects.find(p => p.id === childProjectId)
  if (!child) throw new Error('找不到当前项目')
  const link: SeriesCodexLink = {
    version: 1,
    seriesId: masterProject.series?.seriesId || `series-${masterProject.id.slice(0, 8)}`,
    seriesName: masterProject.name,
    role: 'member',
    sourceKind: 'project',
    masterProjectId: masterProject.id,
    linkedAt: Date.now(),
  }
  await db.updateProject({ id: child.id, series: link })
  return link
}

/** 将子书绑定到导入的 `yfe-series-pack` 母库包 */
export async function bindProjectToSeriesPack(childProjectId: string, pack: SeriesCodexPack): Promise<SeriesCodexLink> {
  const projects = await db.getAllProjects()
  const child = projects.find(p => p.id === childProjectId)
  if (!child) throw new Error('找不到当前项目')
  const link: SeriesCodexLink = {
    version: 1,
    seriesId: pack.seriesId,
    seriesName: pack.seriesName,
    role: 'member',
    sourceKind: 'pack',
    linkedAt: Date.now(),
  }
  await db.setSetting(packKvKey(childProjectId), pack)
  await db.updateProject({ id: child.id, series: link })
  return link
}

/** 解除子书的系列母库绑定（支持「快照化保留」与「仅断链」） */
export async function unlinkProjectSeries(
  childProjectId: string,
  mode: 'snapshot' | 'unlink-only',
): Promise<{ materializedCount: number }> {
  const projects = await db.getAllProjects()
  const child = projects.find(p => p.id === childProjectId)
  if (!child || !child.series) return { materializedCount: 0 }

  let materializedCount = 0
  if (mode === 'snapshot') {
    const loaded = await loadSeriesMasterSnapshot(childProjectId)
    if (loaded) {
      const localForms: Record<string, Record<string, string>> = {}
      const localTables: Record<string, TableRow[]> = {}
      for (const tabId of SERIES_CODEX_FORM_TABS) {
        localForms[tabId] = await db.getFormDataFor(childProjectId, tabId)
      }
      for (const tabId of SERIES_CODEX_TABLE_TABS) {
        localTables[tabId] = await db.getTableRowsFor(childProjectId, tabId)
      }
      const plan = planSeriesUnlink('snapshot', localForms, localTables, loaded.snapshot, childProjectId, uid)
      for (const f of plan.formsToSave) {
        await db.saveFormDataFor(childProjectId, f.tabId, f.data)
      }
      for (const row of plan.rowsToAdd) {
        await db.saveTableRow(row)
      }
      materializedCount = plan.materializedCount
    }
  }

  await db.updateProject({ id: child.id, series: undefined })
  await db.setSetting(packKvKey(childProjectId), null)
  return { materializedCount }
}

/** AI 上下文读取表单时自动合并系列母库回退（仅 2 类表单且已绑定时生效） */
export async function getMergedFormDataWithSeries(
  projectId: string,
  tabId: string,
  localData: Record<string, string>,
): Promise<Record<string, string>> {
  if (!projectId || !isSeriesFormTab(tabId)) return localData
  const master = await loadSeriesMasterSnapshot(projectId)
  if (!master) return localData
  return mergeSeriesFormData(localData, master.snapshot.forms[tabId]).merged
}

/** AI 上下文读取表格时自动合并系列母库回退（仅 5 类表格且已绑定时生效） */
export async function getMergedTableRowsWithSeries(
  projectId: string,
  tabId: string,
  localRows: TableRow[],
): Promise<MergedSeriesTableRow[]> {
  if (!projectId || !isSeriesTableTab(tabId)) {
    return localRows.map(r => ({ ...r, seriesOrigin: 'local' as const }))
  }
  const master = await loadSeriesMasterSnapshot(projectId)
  if (!master) return localRows.map(r => ({ ...r, seriesOrigin: 'local' as const }))
  return mergeSeriesTableRows(localRows, master.snapshot.tables[tabId] ?? [], projectId, tabId)
}

/** 对表格页签中的继承行执行 Copy-on-Write，落库为子书本地覆写行（绝不改母库） */
export async function overrideInheritedTableRow(
  childProjectId: string,
  tabId: string,
  masterRow: SeriesCodexTableEntry,
  patch: Record<string, string>,
): Promise<TableRow> {
  const existing = await db.getTableRowsFor(childProjectId, tabId)
  const nextOrder = existing.reduce((m, r) => Math.max(m, r.order ?? 0), -1) + 1
  const created = createCopyOnWriteRow(masterRow, childProjectId, tabId, uid(), patch, nextOrder)
  await db.saveTableRow(created)
  return created
}
