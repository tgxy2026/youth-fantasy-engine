/**
 * 桌面端 StoreOps v2 可选索引通道（3.8.0 · Phase S4-2）
 *
 * 单独抽模块原因：`src/lib/app/desktop.ts` 已近 700 行，保持主体精简。
 * 查询前若 v3 内存尚有未刷 WAL 的新 op，先做一次毫秒级 flush，保证「写完立刻查得到」。
 */
import type { FtsSearchHit, FtsSearchQuery, StorePageQuery, StorePageResult } from '@/lib/storage/storeOps'
import { desktopIpcApi } from '@/lib/app/desktopIpc'

export function createDesktopIndexOps(deps: { isV3Active: () => boolean; flushPending: () => Promise<void> }) {
  return {
    async queryPage<T>(store: string, query: StorePageQuery): Promise<StorePageResult<T>> {
      if (!deps.isV3Active()) throw new Error('v3 未启用，回落内存扫描')
      await deps.flushPending()
      const fn = desktopIpcApi().indexQueryPage
      if (typeof fn !== 'function') throw new Error('旧版主进程不支持索引分页')
      const r = await fn(store, query)
      if (!r?.ok || !r.result) throw new Error(r?.error || '索引分页不可用')
      return r.result as StorePageResult<T>
    },
    async countByIndex(store: string, indexName: string, value: unknown): Promise<number> {
      if (!deps.isV3Active()) throw new Error('v3 未启用，回落内存计数')
      await deps.flushPending()
      const fn = desktopIpcApi().indexCount
      if (typeof fn !== 'function') throw new Error('旧版主进程不支持索引计数')
      const r = await fn(store, indexName, value)
      if (!r?.ok || typeof r.count !== 'number') throw new Error(r?.error || '索引计数不可用')
      return r.count
    },
    async searchFts(query: FtsSearchQuery): Promise<FtsSearchHit[]> {
      if (!deps.isV3Active()) throw new Error('v3 未启用，回落内存检索')
      await deps.flushPending()
      const fn = desktopIpcApi().indexFts
      if (typeof fn !== 'function') throw new Error('旧版主进程不支持 FTS5 检索')
      const r = await fn(query)
      if (!r?.ok || !Array.isArray(r.hits)) throw new Error(r?.error || 'FTS5 检索不可用')
      return r.hits
    },
  }
}
