/**
 * M1｜系列宇宙共享库（Series Codex · 4.1.4 纯逻辑层）
 *
 * 职责：
 *   · 7 类设定（世界设定 / 力量体系 / 国家势力 / 地理风物 / 种族生物 / 物品资源 / 名词术语）只读挂载与回退；
 *   · Copy-on-Write 写时复制覆写（绝不反向污染母库）；
 *   · 断链策略规划（快照化保留 vs 仅断链保留已覆写）；
 *   · `yfe-series-pack` 导出打包与白名单校验解析。
 */
import type { TableRow } from '@/lib/types'

export const SERIES_CODEX_FORM_TABS = ['worldbase', 'power'] as const
export const SERIES_CODEX_TABLE_TABS = ['nations', 'geography', 'races', 'items', 'terms'] as const
export const SERIES_CODEX_TABS = [
  ...SERIES_CODEX_FORM_TABS,
  ...SERIES_CODEX_TABLE_TABS,
] as const

export type SeriesCodexFormTab = (typeof SERIES_CODEX_FORM_TABS)[number]
export type SeriesCodexTableTab = (typeof SERIES_CODEX_TABLE_TABS)[number]
export type SeriesCodexTab = (typeof SERIES_CODEX_TABS)[number]

export const SERIES_CODEX_TAB_LABELS: Record<SeriesCodexTab, string> = {
  worldbase: '世界设定',
  power: '力量体系',
  nations: '国家势力',
  geography: '地理风物',
  races: '种族生物',
  items: '物品资源',
  terms: '名词术语',
}

const SERIES_PACK_FORMAT = 'yfe-series-pack'
const SERIES_PACK_SCHEMA = 1
/** 存在子书覆写行 data 内的来源行 ID（`__` 前缀自动被 AI 上下文内部键过滤） */
export const SERIES_ORIGIN_KEY = '__seriesOriginId'
const SERIES_INHERITED_ID_PREFIX = 'series-inherit::'

export type SeriesEntryOrigin = 'local' | 'inherited' | 'overridden'

export interface SeriesCodexTableEntry {
  id: string
  data: Record<string, string>
}

export interface SeriesCodexSnapshot {
  forms: Record<string, Record<string, string>>
  tables: Record<string, SeriesCodexTableEntry[]>
}

export interface SeriesCodexPack {
  format: typeof SERIES_PACK_FORMAT
  schema: typeof SERIES_PACK_SCHEMA
  seriesId: string
  seriesName: string
  exportedAt: number
  count: number
  forms: Record<string, Record<string, string>>
  tables: Record<string, SeriesCodexTableEntry[]>
}

export type MergedSeriesTableRow = TableRow & {
  seriesOrigin: SeriesEntryOrigin
  seriesMasterRowId?: string
}

export function isSeriesFormTab(tabId: string): tabId is SeriesCodexFormTab {
  return (SERIES_CODEX_FORM_TABS as readonly string[]).includes(tabId)
}

export function isSeriesTableTab(tabId: string): tabId is SeriesCodexTableTab {
  return (SERIES_CODEX_TABLE_TABS as readonly string[]).includes(tabId)
}

export function isInheritedSeriesRowId(rowId: string): boolean {
  return rowId.startsWith(SERIES_INHERITED_ID_PREFIX)
}

/** 清理不该进共享母库的内部临时键（以 `__` 开头），返回干净的字符串字典 */
function sanitizeFields(raw: Record<string, unknown> | undefined | null): Record<string, string> {
  const out: Record<string, string> = {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out
  for (const [k, v] of Object.entries(raw)) {
    if (!k || k.startsWith('__')) continue
    if (typeof v !== 'string') continue
    if (v.trim()) out[k] = v
  }
  return out
}

export function countSeriesSnapshotItems(snapshot: SeriesCodexSnapshot): number {
  let total = 0
  for (const tabId of SERIES_CODEX_FORM_TABS) {
    total += Object.keys(sanitizeFields(snapshot.forms[tabId])).length
  }
  for (const tabId of SERIES_CODEX_TABLE_TABS) {
    total += (snapshot.tables[tabId] ?? []).filter(r => Object.keys(sanitizeFields(r.data)).length > 0).length
  }
  return total
}

/** 导出 `yfe-series-pack` JSON 包（严格白名单只收 7 类设定） */
export function buildSeriesPack(
  seriesId: string,
  seriesName: string,
  snapshot: SeriesCodexSnapshot,
  now = Date.now(),
): SeriesCodexPack {
  const forms: Record<string, Record<string, string>> = {}
  for (const tabId of SERIES_CODEX_FORM_TABS) {
    const clean = sanitizeFields(snapshot.forms[tabId])
    if (Object.keys(clean).length > 0) forms[tabId] = clean
  }
  const tables: Record<string, SeriesCodexTableEntry[]> = {}
  for (const tabId of SERIES_CODEX_TABLE_TABS) {
    const list = (snapshot.tables[tabId] ?? [])
      .map(item => ({ id: String(item.id || '').trim(), data: sanitizeFields(item.data) }))
      .filter(item => item.id && Object.keys(item.data).length > 0)
    if (list.length > 0) tables[tabId] = list
  }
  const count = countSeriesSnapshotItems({ forms, tables })
  return {
    format: SERIES_PACK_FORMAT,
    schema: SERIES_PACK_SCHEMA,
    seriesId: seriesId.trim() || `series-${now}`,
    seriesName: seriesName.trim() || '未命名系列母库',
    exportedAt: now,
    count,
    forms,
    tables,
  }
}

/** 解析并校验 `yfe-series-pack`（字符串或对象） */
export function parseSeriesPack(
  input: unknown,
): { ok: true; pack: SeriesCodexPack } | { ok: false; error: string } {
  let obj: unknown = input
  if (typeof input === 'string') {
    try { obj = JSON.parse(input) } catch { return { ok: false, error: '文件不是合法 JSON' } }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    return { ok: false, error: '系列母库包格式无效' }
  }
  const rec = obj as Record<string, unknown>
  if (rec.format !== SERIES_PACK_FORMAT) {
    return { ok: false, error: `不是系列母库包（期望 format="${SERIES_PACK_FORMAT}"）` }
  }
  if (rec.schema !== SERIES_PACK_SCHEMA) {
    return { ok: false, error: `不支持的系列母库版本（schema=${String(rec.schema)}）` }
  }
  const seriesName = typeof rec.seriesName === 'string' && rec.seriesName.trim() ? rec.seriesName.trim() : '导入系列母库'
  const seriesId = typeof rec.seriesId === 'string' && rec.seriesId.trim() ? rec.seriesId.trim() : `series-${Date.now()}`
  const rawForms = (rec.forms && typeof rec.forms === 'object' && !Array.isArray(rec.forms))
    ? (rec.forms as Record<string, Record<string, unknown>>)
    : {}
  const rawTables = (rec.tables && typeof rec.tables === 'object' && !Array.isArray(rec.tables))
    ? (rec.tables as Record<string, unknown[]>)
    : {}

  const forms: Record<string, Record<string, string>> = {}
  for (const tabId of SERIES_CODEX_FORM_TABS) {
    const clean = sanitizeFields(rawForms[tabId])
    if (Object.keys(clean).length > 0) forms[tabId] = clean
  }
  const tables: Record<string, SeriesCodexTableEntry[]> = {}
  for (const tabId of SERIES_CODEX_TABLE_TABS) {
    const arr = Array.isArray(rawTables[tabId]) ? rawTables[tabId] : []
    const cleaned: SeriesCodexTableEntry[] = []
    for (let i = 0; i < arr.length; i++) {
      const item = arr[i]
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue
      const row = item as Record<string, unknown>
      const data = sanitizeFields(row.data as Record<string, unknown>)
      if (Object.keys(data).length === 0) continue
      const id = typeof row.id === 'string' && row.id.trim() ? row.id.trim() : `${tabId}-${i + 1}`
      cleaned.push({ id, data })
    }
    if (cleaned.length > 0) tables[tabId] = cleaned
  }
  const exportedAt = typeof rec.exportedAt === 'number' && Number.isFinite(rec.exportedAt) ? rec.exportedAt : Date.now()
  const pack = buildSeriesPack(seriesId, seriesName, { forms, tables }, exportedAt)
  return { ok: true, pack }
}

/** 表单层继承合并：子书字段为空则回退母库；子书非空且母库非空标为 overridden */
export function mergeSeriesFormData(
  localData: Record<string, string> | null | undefined,
  masterData: Record<string, string> | null | undefined,
): { merged: Record<string, string>; origins: Record<string, SeriesEntryOrigin> } {
  const local = localData ?? {}
  const master = masterData ?? {}
  const merged: Record<string, string> = { ...local }
  const origins: Record<string, SeriesEntryOrigin> = {}

  for (const [k, v] of Object.entries(local)) {
    if (k.startsWith('__')) continue
    if (String(v ?? '').trim()) {
      const masterVal = String(master[k] ?? '').trim()
      origins[k] = masterVal ? 'overridden' : 'local'
    }
  }
  for (const [k, v] of Object.entries(master)) {
    if (k.startsWith('__')) continue
    if (!String(v ?? '').trim()) continue
    if (!String(local[k] ?? '').trim()) {
      merged[k] = v
      origins[k] = 'inherited'
    }
  }
  return { merged, origins }
}

/** 取表格行的自然识别键（用于同名条目匹配，避免重复出现） */
function rowNaturalKey(data: Record<string, string>): string {
  const candidates = ['名称', '势力名', '地名', '种族名', '物品名', '术语', '词条', '标题', '编号']
  for (const k of candidates) {
    const v = String(data[k] ?? '').trim()
    if (v) return `${k}:${v}`
  }
  return ''
}

/**
 * 表格层继承合并：
 * · 子书行若带 `__seriesOriginId` 或与母库行同名，则标为 `overridden` 并屏蔽对应母库只读行；
 * · 未被覆写的母库行以只读虚拟行附加在末尾，标为 `inherited`；
 * · 其余子书行标为 `local`。
 */
export function mergeSeriesTableRows(
  localRows: TableRow[],
  masterRows: SeriesCodexTableEntry[],
  projectId: string,
  tabId: string,
): MergedSeriesTableRow[] {
  const masterIdSet = new Set(masterRows.map(m => m.id))
  const masterByKey = new Map<string, string>()
  for (const m of masterRows) {
    const nk = rowNaturalKey(m.data)
    if (nk && !masterByKey.has(nk)) masterByKey.set(nk, m.id)
  }

  const overriddenMasterIds = new Set<string>()
  const out: MergedSeriesTableRow[] = localRows.map(row => {
    const explicitOrigin = String(row.data?.[SERIES_ORIGIN_KEY] ?? '').trim()
    if (explicitOrigin && masterIdSet.has(explicitOrigin)) {
      overriddenMasterIds.add(explicitOrigin)
      return { ...row, seriesOrigin: 'overridden', seriesMasterRowId: explicitOrigin }
    }
    const nk = rowNaturalKey(row.data ?? {})
    const matchedMasterId = nk ? masterByKey.get(nk) : undefined
    if (matchedMasterId) {
      overriddenMasterIds.add(matchedMasterId)
      return { ...row, seriesOrigin: 'overridden', seriesMasterRowId: matchedMasterId }
    }
    return { ...row, seriesOrigin: 'local' }
  })

  let order = localRows.reduce((max, r) => Math.max(max, r.order ?? 0), -1) + 1
  for (const m of masterRows) {
    if (overriddenMasterIds.has(m.id)) continue
    out.push({
      id: `${SERIES_INHERITED_ID_PREFIX}${m.id}`,
      projectId,
      tabId,
      data: { ...m.data },
      order: order++,
      seriesOrigin: 'inherited',
      seriesMasterRowId: m.id,
    })
  }
  return out
}

/**
 * 写时复制（Copy-on-Write）：基于母库行生成子书本地覆写行，**绝不修改入参 masterRow**。
 */
export function createCopyOnWriteRow(
  masterRow: SeriesCodexTableEntry,
  projectId: string,
  tabId: string,
  newRowId: string,
  patch: Record<string, string>,
  order: number,
): TableRow {
  return {
    id: newRowId,
    projectId,
    tabId,
    order,
    data: {
      ...masterRow.data,
      ...patch,
      [SERIES_ORIGIN_KEY]: masterRow.id,
    },
  }
}

export interface SeriesUnlinkPlan {
  formsToSave: Array<{ tabId: SeriesCodexFormTab; data: Record<string, string> }>
  rowsToAdd: TableRow[]
  materializedCount: number
}

/**
 * 断链规划：
 * · `snapshot`（默认安全推荐）：把所有未覆写的母库表单字段与未覆写的母库表格行物化为子书普通设定；
 * · `unlink-only`：仅断链，保留子书已覆写与独有条目，不写入未覆写的母库条目。
 */
export function planSeriesUnlink(
  mode: 'snapshot' | 'unlink-only',
  localForms: Record<string, Record<string, string>>,
  localTables: Record<string, TableRow[]>,
  masterSnapshot: SeriesCodexSnapshot,
  projectId: string,
  makeId: () => string,
): SeriesUnlinkPlan {
  if (mode === 'unlink-only') {
    return { formsToSave: [], rowsToAdd: [], materializedCount: 0 }
  }
  const formsToSave: SeriesUnlinkPlan['formsToSave'] = []
  const rowsToAdd: TableRow[] = []
  let materializedCount = 0

  for (const tabId of SERIES_CODEX_FORM_TABS) {
    const local = localForms[tabId] ?? {}
    const master = masterSnapshot.forms[tabId] ?? {}
    const { merged, origins } = mergeSeriesFormData(local, master)
    const inheritedKeys = Object.entries(origins).filter(([, o]) => o === 'inherited')
    if (inheritedKeys.length > 0) {
      formsToSave.push({ tabId, data: merged })
      materializedCount += inheritedKeys.length
    }
  }

  for (const tabId of SERIES_CODEX_TABLE_TABS) {
    const localRows = localTables[tabId] ?? []
    const masterRows = masterSnapshot.tables[tabId] ?? []
    const merged = mergeSeriesTableRows(localRows, masterRows, projectId, tabId)
    for (const row of merged) {
      if (row.seriesOrigin !== 'inherited') continue
      const cleanData: Record<string, string> = {}
      for (const [k, v] of Object.entries(row.data)) {
        if (!k.startsWith('__')) cleanData[k] = v
      }
      rowsToAdd.push({
        id: makeId(),
        projectId,
        tabId,
        data: cleanData,
        order: row.order,
      })
      materializedCount++
    }
  }

  return { formsToSave, rowsToAdd, materializedCount }
}
