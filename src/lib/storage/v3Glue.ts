/**
 * data-v3 · 引擎胶水（Phase S2）
 *
 * 【为什么单独一层】桌面 `app/desktop.ts`（620 行）与便携 `storage/fileBackend.ts`（908 行）
 *   都已经贴着 `structureGates` 的体量线。分域写盘要接进两边的 StoreOps 与关窗路径，
 *   但如果把「创建运行时 + 分片口径 + 错误转译」写进这两个文件，各会再涨 40 行且重复一遍。
 *   这里把它们收成一个小对象：调用点只留 `notePut / flush / flushSync` 三句。
 *
 * 🔴 分片口径只有一处：`isShardedStore`（源自 `shared/storeSchema.json`），
 *    与 `shared/v3Store.cjs` 的 `indexedByProject` 判定同源。
 */
import type { V3WriteResult, V3Endpoint } from '@/lib/storage/v3Runtime'
import { createV3Runtime, type V3Runtime } from '@/lib/storage/v3Runtime'
import { createV3Tracker } from '@/lib/storage/v3Dirty'
import { isShardedStore } from '@/lib/storage/schemaRegistry'

export interface V3GlueDeps {
  endpoint: V3Endpoint
  /** 取某表当前全部行（Checkpoint 时按分片切片） */
  rowsOf: (store: string) => Record<string, unknown>[]
  /** 写成功后把新 revision 同步给上层（便携端要维护 cloudRevision 做条件写） */
  onRevision?: (rev: string) => void
  onError: (msg: string) => void
}

export interface V3Glue {
  /** 启用分域写盘；`revision` 来自装载时的清单 */
  start(revision: string | null): void
  /** 是否已启用（false ⇒ 继续走整库 JSON 老路径） */
  active(): boolean
  notePut(store: string, key: string, value: unknown): void
  noteDel(store: string, key: string, prev?: unknown): void
  flush(): Promise<V3WriteResult>
  flushSync(): V3WriteResult
  scheduleCheckpoint(): void
  checkpointNow(): Promise<V3WriteResult>
  reset(): void
  dispose(): void
}

export function createV3Glue(deps: V3GlueDeps): V3Glue {
  let runtime: V3Runtime | null = null

  return {
    start(revision) {
      runtime?.dispose()
      runtime = createV3Runtime({
        endpoint: deps.endpoint,
        tracker: createV3Tracker({ isSharded: isShardedStore, rowsOf: deps.rowsOf }),
        revision,
        onRevision: (rev) => { if (rev) deps.onRevision?.(rev) },
        onError: deps.onError,
      })
    },
    active: () => runtime !== null,
    notePut(store, key, value) { runtime?.notePut(store, key, value) },
    noteDel(store, key, prev) { runtime?.noteDel(store, key, prev) },
    flush() { return runtime ? runtime.flush() : Promise.resolve({ ok: true, skipped: true }) },
    flushSync() { return runtime ? runtime.flushSync() : { ok: true, skipped: true } },
    scheduleCheckpoint() { runtime?.scheduleCheckpoint() },
    checkpointNow() { return runtime ? runtime.checkpointNow() : Promise.resolve({ ok: true, skipped: true }) },
    reset() { runtime?.reset() },
    dispose() { runtime?.dispose(); runtime = null },
  }
}
