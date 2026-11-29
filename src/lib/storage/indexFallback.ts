/**
 * StoreOps v2 可选查询与 FTS5 统一调用入口 + 内存回落（3.8.0 · Phase S4-2）
 *
 * 【为什么要有回落层】
 *   IDB（纯浏览器 dev / 云端同步内存 cache）与测试桩 `mock-memory` 没有 SQLite，
 *   StoreOps 保持向后兼容（`queryPage / countByIndex / searchFts` 均可选）。
 *   上层（如 `aiRuns` 台账分页、章节 FTS5 快速检索）只调本模块提供的统一函数：
 *     · 底层支持且就绪 ⇒ 走 O(log N) / FTS5；
 *     · 未实现或索引暂未就绪 ⇒ 透明回落到既有 `getAllByIndex` / `getAll`，绝不抛错瘫痪。
 */
import type {
  FtsSearchHit, FtsSearchQuery, StoreOps, StorePageQuery, StorePageResult,
} from '@/lib/storage/storeOps'
import { keyOfRecord } from '@/lib/storage/storeOps'

function cmpValues(a: unknown, b: unknown): number {
  if (typeof a === 'number' && typeof b === 'number') return a - b
  return String(a ?? '').localeCompare(String(b ?? ''))
}

function ftsSnippet(text: string, needle: string, radius = 28): string {
  if (!text) return ''
  const idx = needle ? text.indexOf(needle) : -1
  if (idx < 0) return text.slice(0, radius * 2).replace(/\s+/g, ' ')
  const start = Math.max(0, idx - radius)
  const end = Math.min(text.length, idx + needle.length + radius)
  return (start > 0 ? '…' : '') + text.slice(start, end).replace(/\s+/g, ' ') + (end < text.length ? '…' : '')
}

function ftsExtract(store: string, rec: Record<string, unknown>): { projectId: string; tabId: string; title: string; body: string } {
  if (store === 'chapters') {
    const title = String(rec.title ?? '')
    return {
      projectId: String(rec.projectId ?? ''),
      tabId: '',
      title,
      body: `${title}\n${String(rec.summary ?? '')}\n${String(rec.content ?? '')}`,
    }
  }
  const data = rec.data && typeof rec.data === 'object' ? (rec.data as Record<string, unknown>) : {}
  const vals = Object.values(data).filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
  if (store === 'cardRecords') {
    return { projectId: String(rec.projectId ?? ''), tabId: String(rec.tabId ?? ''), title: String(rec.name ?? ''), body: vals.join('\n') }
  }
  const pair = data['人物A'] || data['人物B'] ? `${String(data['人物A'] ?? '')} → ${String(data['人物B'] ?? '')}` : ''
  const title = String(data['名称'] ?? data['标题'] ?? data['章节标题'] ?? data['术语'] ?? (pair || vals[0] || ''))
  return { projectId: String(rec.projectId ?? ''), tabId: String(rec.tabId ?? ''), title, body: vals.join('\n') }
}

/** 纯内存分页回落（与 SQLite `indexStore.queryPage` 同序：orderBy + pk） */
export function queryPageFallback<T>(store: string, rows: unknown[], query: StorePageQuery): StorePageResult<T> {
  const limit = Math.max(1, Math.min(500, Math.floor(Number(query.limit) || 50)))
  const dir = query.order === 'asc' ? 1 : -1
  const filters: Array<[string, unknown]> = []
  if (query.index !== undefined && query.value !== undefined) filters.push([query.index, query.value])
  if (query.where) {
    for (const [k, v] of Object.entries(query.where)) filters.push([k, v])
  }

  const matched = rows.filter((row): row is Record<string, unknown> => {
    if (!row || typeof row !== 'object') return false
    const rec = row as Record<string, unknown>
    for (const [k, v] of filters) {
      const actual = k === 'pk' ? keyOfRecord(store, rec) : rec[k]
      if (actual !== v) return false
    }
    return true
  })

  const orderBy = query.orderBy || 'pk'
  const sorted = matched.slice().sort((a, b) => {
    const ka = keyOfRecord(store, a)
    const kb = keyOfRecord(store, b)
    if (orderBy !== 'pk') {
      const d = cmpValues(a[orderBy], b[orderBy])
      if (d !== 0) return d * dir
    }
    return cmpValues(ka, kb) * dir
  })

  let offset = 0
  if (typeof query.after === 'number' && Number.isInteger(query.after) && query.after > 0) {
    offset = query.after
  } else if (typeof query.after === 'string' && query.after.startsWith('m1:')) {
    const parsed = Number(query.after.slice(3))
    if (Number.isInteger(parsed) && parsed > 0) offset = parsed
  }

  const slice = sorted.slice(offset, offset + limit)
  const hasMore = offset + slice.length < sorted.length
  return {
    items: slice as T[],
    total: sorted.length,
    nextCursor: hasMore ? `m1:${offset + slice.length}` : null,
    hasMore,
  }
}

/** 统一分页查询：优先走原生 SQLite 索引，未实现或暂未就绪时无缝回落 */
export async function queryStorePage<T>(storeOps: StoreOps, store: string, query: StorePageQuery): Promise<StorePageResult<T>> {
  if (typeof storeOps.queryPage === 'function') {
    try {
      return await storeOps.queryPage<T>(store, query)
    } catch { /* 索引不可用或尚未就绪时静默回落既有路径 */ }
  }
  const singleOnly = query.index && query.value !== undefined && !query.where
  const rows = singleOnly
    ? await storeOps.getAllByIndex<unknown>(store, query.index!, query.value)
    : await storeOps.getAll<unknown>(store)
  return queryPageFallback<T>(store, rows, query)
}

/** 统一索引计数：优先走索引，未实现时回落全量过滤长度 */
export async function countStoreByIndex(storeOps: StoreOps, store: string, indexName: string, value: unknown): Promise<number> {
  if (typeof storeOps.countByIndex === 'function') {
    try {
      return await storeOps.countByIndex(store, indexName, value)
    } catch { /* 回落 */ }
  }
  const rows = await storeOps.getAllByIndex<unknown>(store, indexName, value)
  return rows.length
}

/** 统一 FTS5 检索：优先走 SQLite FTS5，未实现时按子串扫描回落 */
export async function searchStoreFts(storeOps: StoreOps, query: FtsSearchQuery): Promise<FtsSearchHit[]> {
  const needle = String(query.query || '').trim()
  if (!needle) return []
  if (typeof storeOps.searchFts === 'function') {
    try {
      return await storeOps.searchFts(query)
    } catch { /* 回落 */ }
  }
  const wantStores = query.stores?.length ? query.stores : (['chapters', 'tableRows', 'cardRecords'] as const)
  const limit = Math.max(1, Math.min(200, Math.floor(Number(query.limit) || 60)))
  const hits: FtsSearchHit[] = []
  for (const store of wantStores) {
    const rows = query.projectId
      ? await storeOps.getAllByIndex<Record<string, unknown>>(store, 'projectId', query.projectId)
      : await storeOps.getAll<Record<string, unknown>>(store)
    for (const rec of rows) {
      if (!rec || typeof rec !== 'object') continue
      const pk = keyOfRecord(store, rec)
      if (!pk) continue
      const f = ftsExtract(store, rec)
      if (!f.title.includes(needle) && !f.body.includes(needle)) continue
      hits.push({ store, pk, projectId: f.projectId, tabId: f.tabId, title: f.title, snippet: ftsSnippet(f.body || f.title, needle) })
      if (hits.length >= limit) return hits
    }
  }
  return hits
}
