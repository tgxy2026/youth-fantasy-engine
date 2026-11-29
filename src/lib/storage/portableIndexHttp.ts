/**
 * 便携端 StoreOps v2 可选索引通道（HTTP `/api/index/*`；3.8.0 · Phase S4-2）
 *
 * 单独抽模块原因：`fileBackend.ts`（819 行）已入软上限区间，禁止继续增长。
 */
import type { FtsSearchHit, FtsSearchQuery, StorePageQuery, StorePageResult } from '@/lib/storage/storeOps'

function apiBase(): string {
  const m = typeof window !== 'undefined' ? window.__YFE_PORTABLE__ : null
  if (m && typeof m === 'object' && typeof m.apiBase === 'string' && m.apiBase) return m.apiBase
  return ''
}

export function createPortableIndexOps(deps: { isV3Active: () => boolean; flushPending: () => Promise<void> }) {
  async function postJson<T>(route: string, body: unknown): Promise<T> {
    const res = await fetch(`${apiBase()}${route}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    return (await res.json()) as T
  }

  return {
    async queryPage<T>(store: string, query: StorePageQuery): Promise<StorePageResult<T>> {
      if (!deps.isV3Active()) throw new Error('v3 未启用')
      await deps.flushPending()
      const r = await postJson<{ ok: boolean; result?: StorePageResult<T>; error?: string }>('/api/index/query', { store, query })
      if (!r.ok || !r.result) throw new Error(r.error || '索引分页不可用')
      return r.result
    },
    async countByIndex(store: string, indexName: string, value: unknown): Promise<number> {
      if (!deps.isV3Active()) throw new Error('v3 未启用')
      await deps.flushPending()
      const r = await postJson<{ ok: boolean; count?: number; error?: string }>('/api/index/count', { store, index: indexName, value })
      if (!r.ok || typeof r.count !== 'number') throw new Error(r.error || '索引计数不可用')
      return r.count
    },
    async searchFts(query: FtsSearchQuery): Promise<FtsSearchHit[]> {
      if (!deps.isV3Active()) throw new Error('v3 未启用')
      await deps.flushPending()
      const r = await postJson<{ ok: boolean; hits?: FtsSearchHit[]; error?: string }>('/api/index/fts', query)
      if (!r.ok || !Array.isArray(r.hits)) throw new Error(r.error || 'FTS5 检索不可用')
      return r.hits
    },
  }
}
