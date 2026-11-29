/**
 * 结构化存储 · 表定义注册表（3.8.0 · Phase S1-1，2026-11-29）
 *
 * 【解决什么】表清单与主键定义原先手工对齐在 6 处：`storeOps.PORTABLE_KEY_FIELDS`、
 *   `desktop.KEY_PATHS`、`syncCore.SYNC_STORES/KEY_FIELD/LOCAL_ONLY_STORES`、
 *   `electron/main.cjs BLOB_STORES`、`scripts/portable-server.mjs BLOB_STORES`、
 *   `tests/mock-memory.ts`。任何一处漏登记都会造成跨端静默分叉。
 *
 * 【真源】`shared/storeSchema.json`（纯数据；桌面主进程与便携服务也直接读它，
 *   故不放在 src/ 里，避免 Renderer 与 Node 两端各维护一份）。
 *   本文件只做**类型化与派生**，不承载业务逻辑。
 *
 * 🔴 新增 store：只改 JSON，然后跑 `tests/storageSchemaRegistry.test.ts`。
 *    不要在任何调用点再写一份字面量清单。
 */
import raw from '../../../shared/storeSchema.json'

export type StoreTier = 'hot' | 'warm' | 'cold-cas' | 'ledger' | 'derived'
export type SyncPolicy = 'sync' | 'local-only'
export type ExportPolicy = 'inline' | 'cas' | 'strip'
export type StorePlatform = 'both' | 'desktop' | 'portable'

export interface StoreDef {
  name: string
  keyPath: string
  tier: StoreTier
  syncPolicy: SyncPolicy
  exportPolicy: ExportPolicy
  /** 该 store 在哪些端存在（vecRows / kbDocs / kbBodies 只属于便携端） */
  platforms: StorePlatform
  /** 预留的加速索引字段（S4 的 SQLite 索引层消费；当前只做声明与校验） */
  indexes: readonly string[]
  /** 是否外置为独立文件（desktop = Electron blobs；portable = 便携 data/blobs） */
  external: { desktop: boolean; portable: boolean; portableMode?: 'per-id' | 'whole' }
}

const STORES: readonly StoreDef[] = (raw as { stores: StoreDef[] }).stores

/** store 名 → 定义（冻结，避免调用方就地改写） */
export const STORE_DEFS: Readonly<Record<string, StoreDef>> = Object.freeze(
  Object.fromEntries(STORES.map(d => [d.name, Object.freeze({ ...d, indexes: Object.freeze([...d.indexes]) })])),
)

/** 全量 store 名（含便携专属） */
export const STORE_NAMES: readonly string[] = Object.freeze(STORES.map(d => d.name))

/** 全量主键映射（便携版 / 桌面版共用；桌面端另有 DESKTOP_KEY_PATHS 视图） */
export const PORTABLE_KEY_FIELDS: Readonly<Record<string, string>> = Object.freeze(
  Object.fromEntries(STORES.map(d => [d.name, d.keyPath])),
)

/** 桌面端参与整库 JSON 的 store：排除仅便携端存在的派生库 */
export const DESKTOP_KEY_PATHS: Readonly<Record<string, string>> = Object.freeze(
  Object.fromEntries(STORES.filter(d => d.platforms !== 'portable').map(d => [d.name, d.keyPath])),
)

/** 云同步参与对账的 store（本地专属仍登记，见 syncCore 的历史注释） */
// 🔴 含本地专属 store：这份清单是「对象库对账依据」，漏登记会让 seed/对账与库里的表数对不上
//    （cloudStoreWrapper 的守恒断言）。是否参与同步由 syncPolicy / LOCAL_ONLY_STORES 判定。
export const SYNC_STORES: readonly string[] = Object.freeze(
  STORES.filter(d => d.platforms !== 'portable').map(d => d.name),
)

/** 本地专属 store（云端永不参与其增删） */
export const LOCAL_ONLY_STORES: readonly string[] = Object.freeze(
  STORES.filter(d => d.syncPolicy === 'local-only' && d.platforms !== 'portable').map(d => d.name),
)

/** 主键字段别名（syncCore 的历史导出名）—— 与桌面视图一致，不含便携专属三表 */
export const KEY_FIELD: Readonly<Record<string, string>> = DESKTOP_KEY_PATHS

/**
 * 分片字段（3.8.0 · Phase S2）
 *
 * 🔴 与 `electron/v3Store.cjs` 的 `SHARD_FIELD` 必须逐字一致：渲染层按它切分片、主进程按它
 *   写文件，两边口径不同会得到「Checkpoint 写了一个没人读的分片」这种最难查的错。
 */
export const SHARD_FIELD = 'projectId'
/** 没有项目归属的记录（全局表 / 历史脏数据）落这个分片 */
export const SHARD_NONE_VALUE = '_none'

/** 按项目分片的表（`indexes` 声明了 projectId） */
export const SHARDED_STORES: readonly string[] = Object.freeze(
  STORES.filter(d => (d.indexes as readonly string[]).includes(SHARD_FIELD)).map(d => d.name),
)

export function isShardedStore(name: string): boolean {
  return (SHARDED_STORES as readonly string[]).includes(name)
}

/** 某端需要外置到独立文件的 store */
export function sidecarStores(platform: 'desktop' | 'portable'): readonly string[] {
  return Object.freeze(STORES.filter(d => d.external[platform]).map(d => d.name))
}

export const DESKTOP_SIDECAR_STORES: readonly string[] = sidecarStores('desktop')
export const PORTABLE_SIDECAR_STORES: readonly string[] = sidecarStores('portable')

export function isKnownStore(name: string): boolean {
  return Object.prototype.hasOwnProperty.call(STORE_DEFS, name)
}

/** 未知 store 按 `id` 兜底（与原 `?? 'id'` 行为逐字一致） */
export function keyPathOf(name: string): string {
  return STORE_DEFS[name]?.keyPath ?? 'id'
}

export function isLocalOnlyStore(name: string): boolean {
  return (LOCAL_ONLY_STORES as readonly string[]).includes(name)
}

export function storesByTier(tier: StoreTier): readonly string[] {
  return Object.freeze(STORES.filter(d => d.tier === tier).map(d => d.name))
}
