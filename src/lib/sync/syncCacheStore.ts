// ============ 云同步 · 内存 cache 的 StoreOps 适配 ============
//
// 3.8.4 · 第 14 批 F2/F5：自 `sync/syncCore.ts` 的工厂内部抽出。
// 🔴 闭包状态（ensureInit / cache / schedulePush）由调用方注入，行为逐字保留：
//    写入先进内存 cache、清/记墓碑，再触发防抖推送。
import type { StoreOps } from '@/lib/storage/storeOps'
import { KEY_FIELD } from '@/lib/storage/schemaRegistry'
import { clearDeleted, markDeleted } from '@/lib/sync/syncTombstone'
import type { SyncRow, SyncStores } from '@/lib/sync/syncPayload'

interface SyncCacheStoreArgs {
  ensureInit: () => Promise<void>
  getCache: () => SyncStores
  schedulePush: () => void
}

function keyOf(store: string, value: unknown): unknown {
  return (value as SyncRow | undefined)?.[KEY_FIELD[store] ?? 'id']
}

export function createSyncCacheStore({ ensureInit, getCache, schedulePush }: SyncCacheStoreArgs): StoreOps {
  return {
    getAll: async <T,>(store: string): Promise<T[]> => {
      await ensureInit()
      // cast 是「边界断言」：cache 里存的是各业务域的具体记录（Project/Chapter/…），
      // 与 StoreOps 的泛型签名对齐只能靠它 —— 形状由写入方（put/bulkPut）保证。
      return (getCache()[store] || []).map((x) => ({ ...x })) as unknown as T[]
    },
    get: async <T,>(store: string, key: string): Promise<T | undefined> => {
      await ensureInit()
      const kf = KEY_FIELD[store] ?? 'id'
      return (getCache()[store] || []).find((x) => x[kf] === key) as unknown as T | undefined
    },
    put: async (store: string, value: unknown) => {
      await ensureInit()
      const cache = getCache()
      const arr = cache[store] || (cache[store] = [])
      // StoreOps 的入参在类型上是 unknown（各业务域传进来的是自己的记录类型），
      // 同步层只按主键搬运、不做形状校验 —— 这里断言成 SyncRow 存进通用 cache
      const rec = value as SyncRow
      const k = keyOf(store, rec)
      const i = arr.findIndex((x) => x[KEY_FIELD[store] ?? 'id'] === k)
      if (i >= 0) arr[i] = rec
      else arr.push(rec)
      // 🔴 写回同 key 的记录 → 清掉它的墓碑，允许「删掉之后又重建」（从项目备份导入等）
      clearDeleted(store, [String(k)])
      schedulePush()
    },
    del: async (store: string, key: string) => {
      await ensureInit()
      const cache = getCache()
      const kf = KEY_FIELD[store] ?? 'id'
      cache[store] = (cache[store] || []).filter((x) => x[kf] !== key)
      // 🔴 记墓碑：这是「本机明确删过它」的唯一凭据。没有它，云端那份旧记录会在下次启动
      //    合并时被判成「另一端新增」而搬回来（幽灵项目，2026-09-19 实测）。
      //    meta 不记 —— 那是配置/开关，删了就是删了，不需要跨启动的删除记忆。
      if (store !== 'meta') markDeleted(store, [key])
      schedulePush()
    },
    getAllByIndex: async <T,>(store: string, indexName: string, value: unknown): Promise<T[]> => {
      await ensureInit()
      return (getCache()[store] || [])
        .filter((x) => x[indexName] === value)
        .map((x) => ({ ...x })) as unknown as T[]
    },
    bulkPut: async (store: string, values: SyncRow[]) => {
      await ensureInit()
      const cache = getCache()
      const arr = cache[store] || (cache[store] = [])
      const kf = KEY_FIELD[store] ?? 'id'
      for (const v of values) {
        const k = v?.[kf]
        const i = arr.findIndex((x) => x[kf] === k)
        if (i >= 0) arr[i] = v
        else arr.push(v)
      }
      clearDeleted(store, values.map(v => v?.[kf]))
      schedulePush()
    },
    bulkDel: async (store: string, keys: string[]) => {
      await ensureInit()
      const cache = getCache()
      const kf = KEY_FIELD[store] ?? 'id'
      // Set 的元素类型用 unknown：x[kf] 是 unknown，若 Set<string> 则 has() 不接受
      const set = new Set<unknown>(keys)
      cache[store] = (cache[store] || []).filter((x) => !set.has(x[kf]))
      if (store !== 'meta') markDeleted(store, keys)
      schedulePush()
    },
  }
}
