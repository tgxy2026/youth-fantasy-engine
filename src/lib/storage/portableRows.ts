// ============ 便携版 · 底层行操作 ============
//
// 3.8.4 · 第 15 批 F1/F5：自 `storage/fileBackend.ts` 抽出（纯行数组变换，不碰网络）。
import { keyOfRecord, upsertByKey } from '@/lib/storage/storeOps'

/**
 * 把一批记录 upsert 进某 store 的行数组（**不改入参**，返回新数组）。
 * 与 `desktopStore` 的 put/bulkPut 语义一致：同主键则替换、否则追加。
 * 🔴 主键缺失（keyOfRecord === ''）的记录**一律跳过**：无法定位主键的记录写进去只会污染数据
 *    （桌面版的 bulkPut 也隐含依赖主键存在，但那边是 store 级 put 不查；便携版显式挡掉更好）。
 */
export function upsertRows(store: string, rows: unknown[], incoming: unknown[]): unknown[] {
  return upsertByKey(rows, incoming, rec => keyOfRecord(store, rec))
}

/** 从某 store 的行数组里删掉一批主键（不改入参，返回新数组）—— 按 store 的主键字段过滤 */
export function deleteRowsOf(store: string, rows: unknown[], keys: (string | number)[]): unknown[] {
  const set = new Set(keys.map(String))
  return rows.filter(r => !set.has(keyOfRecord(store, r)))
}

/** 按索引过滤（文件型后端退化为全量过滤，与 `StoreOps.getAllByIndex` 契约一致） */
export function filterByIndex<T>(rows: T[], indexName: string, value: unknown): T[] {
  return rows.filter(r => (r as Record<string, unknown>)?.[indexName] === value)
}
