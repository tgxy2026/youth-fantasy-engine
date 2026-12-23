// ============ 云同步 · 载荷类型 / 状态 / 归一化辅助 ============
//
// 3.8.4 · 第 14 批 F2/F5：自 `sync/syncCore.ts` 抽出，只放类型与不碰闭包状态的纯工具。
// 🔴 `syncCore.ts` 仍 re-export 这些名字，既有 `@/lib/sync/syncCore` 导入路径不变。
import type { StoreOps } from '@/lib/storage/storeOps'
import type { SyncTransport } from '@/lib/sync/syncTransport'
import { SENSITIVE_META_KEYS, isSensitiveMetaKey } from '@/lib/storage/sensitiveMeta'
import { isLocalOnlyStore } from '@/lib/storage/schemaRegistry'

/**
 * 一条已落库记录。同步层**不关心**具体形状 —— 它只按主键（`id` / `key`）比对、搬运、判重。
 * 故用索引签名而非 `any`：读字段得 `unknown`，迫使调用点说清「我凭什么认为它是这个形状」。
 */
export type SyncRow = Record<string, unknown>
/** store 名 → 该 store 的记录数组。同步载荷（快照 / 缓存 / 备份 / 每日备份）统一是它。 */
export type SyncStores = Record<string, SyncRow[]>

export type SyncStatus =
  | 'idle'
  | 'syncing'
  | 'ok'
  | 'error'
  | 'auth-failed'
  | 'rate-limited'
  | 'too-large'
  | 'offline'

export type SyncConflictInfo = {
  store: string
  key: unknown
  local: unknown
  server: unknown
  at: number
}

// #026/A+：云端每日滚动备份（最新一份，按自然日滚动）。
export type CloudBackup = { day: string; ts: number; data: SyncStores }
export type CloudBackupMeta = { day: string; ts: number }

/** 加密载荷解密后的形状：就是 store 快照本身，另挂一个可选的每日备份（#026）。 */
export type SyncPayload = SyncStores & { __cloudBackup?: CloudBackup }

// 不同步的敏感 meta（含密钥；UI 已承诺「仅本地保存，不上传」）
//
// 🔴 2026-09-22 六维审计 P1：加入 `app.search`。
//    检索设置里有搜索服务的 apiKey，而 UI 明确写着「存在本机数据文件里，**不会上传到任何服务器**」
//    （SearchSettingsPanel 密钥栏 hint）。但同步是**整条 key-value** 写出，没法只排除某个字段，
//    原来的排除表只挡了 AI 那三个键 ⇒ 开启云盘同步后检索密钥会随 `.yfe` 文件落到网盘。
//    与 `aiProviders` 完全同构：整条本地专属，换设备需要重填一次（安全上这是正确取舍）。
//
// 🔴 2026-10-13：清单**真源已下沉**到叶子模块 `lib/storage/sensitiveMeta.ts`。
//    原因：除云同步外，「导出数据文件」与「导出项目包」也要用同一份判据，而它们分属
//    storage / app / db 三层 —— 从 syncCore 导出会让那几处反向依赖 sync 层，凑成 import 环
//    （tests/importCycles 会报红）。此处保留 re-export 只为不打断既有引用点。
export const EXCLUDED_META_KEYS = new Set<string>(SENSITIVE_META_KEYS)

export const CONFLICT_KEY_PREFIX = 'syncConflict:'

/** 敏感/本地专属 meta：AI 配置不上云；冲突副本只落本地、不上传 */
export function isExcludedMetaKey(key: unknown): boolean {
  if (typeof key !== 'string') return false
  // 🔴 走叶子模块的判据而不是直接查 `EXCLUDED_META_KEYS`：前者还管**前缀族**
  //    （3.2.0 的 `templateMigration32:` 迁移日志/备份是按项目+页签动态命名的，清单查不到）。
  //    两边判据一旦分叉，就会出现"导出时剥掉了、同步时没剥"的半吊子状态。
  return isSensitiveMetaKey(key) || key.startsWith(CONFLICT_KEY_PREFIX)
}

/**
 * 一份载荷里的**记录总数**（把所有 store 的行数加起来）。
 *
 * 🔴 判断「是不是空载荷」必须用它，不能用 `Object.keys(...).length`：
 *    `liveStores` 会把每个 store 都放成键（哪怕是空数组），12 个空数组照样能骗过键数判断
 *    —— 一份「看起来有 12 个 store」的空快照就这么被推上云端，覆盖掉真实数据。
 */
export function totalRecords(m: SyncStores): number {
  return Object.values(m || {}).reduce((n, rows) => n + (Array.isArray(rows) ? rows.length : 0), 0)
}

/** 仅含活数据（排除本地专属 store 与敏感 meta） */
export function liveStores(src: SyncStores): SyncStores {
  const out: SyncStores = {}
  for (const s of Object.keys(src || {})) {
    if (isLocalOnlyStore(s)) continue
    out[s] = (src[s] || []).slice()
  }
  if (out.meta) out.meta = out.meta.filter((r) => !isExcludedMetaKey(r.key))
  return out
}

/**
 * 从解密载荷里取走每日备份标记（就地删除 `__cloudBackup`）。
 * 没有标记时返回 null，调用方保留原有的 cloudBackup。
 */
export function takeCloudBackup(obj: unknown): CloudBackup | null {
  const o = obj as SyncPayload | null
  if (!o?.__cloudBackup) return null
  const backup = o.__cloudBackup
  delete o.__cloudBackup
  return backup
}

/** 被服务端限流（429）——与网络异常区分 */
export class RateLimitError extends Error {
  constructor(public retryAfter = 600) {
    super(`尝试过于频繁，请 ${Math.ceil(retryAfter / 60)} 分钟后再试`)
    this.name = 'RateLimitError'
  }
}

/** 同步凭据无效/已失效（服务端 401；服务器模式已下线，此分支为遗留路径）——与网络异常明确区分 */
export class CloudAuthError extends Error {
  constructor(msg = '同步凭据无效或已失效') {
    super(msg)
    this.name = 'CloudAuthError'
  }
}

/** 云端 StoreOps 实例的对外形状（工厂返回值） */
export interface CloudStoreInstance {
  store: StoreOps
  configure(code: string): void
  setTransport(t: SyncTransport): void
  pullSnapshot(): Promise<{ rev: number; stores: SyncStores }>
  seedFromLocal(getAll: (store: string) => Promise<unknown[]>): Promise<void>
  getStatus(): SyncStatus
  isCloudUnavailable(): boolean
  isCloudAuthFailed(): boolean
  getCloudBackupMeta(): CloudBackupMeta | null
  restoreFromCloudBackup(): Promise<boolean>
  /** 返回 false = 本次变更没处理成功，调用方可据此决定是否重试（轮询侧据此不推进 latch） */
  backgroundPull(): Promise<boolean>
  onSyncConflict(h: (info: SyncConflictInfo) => void): void
  /** 注册「推不出去时的本地兜底」：回调收到当前内存 cache（store 名 → 行数组）。
   *  云模式下写入先进内存、再推同步目录；推送被挡时若不兜底，关窗即丢。 */
  onFallback(h: (cache: SyncStores) => void): void
  /**
   * 注册「读本地库快照」的回调。`ensureInit` 启动合并时把它当三路合并的 `local` 路 ——
   * 用来区分「本机删掉了某记录」与「本机还没见过它（新设备 / 首次同步）」。
   * 不注册时退回只用内存 cache（保守：不会误删云端数据，但也治不了幽灵项目）。
   */
  onLocalSnapshot(h: () => Promise<SyncStores>): void
  armUnloadFlush(): void
  /** 立即把内存里未推送的改动推出去（不等防抖计时器）。关同步 / 关窗前调用。 */
  flushNow(): Promise<void>
  /** 当前内存 cache 的快照（store 名 → 行数组）。用于「关闭同步前把云端数据镜像进本地」。 */
  getCacheSnapshot(): SyncStores
  /** 4.0.3：最近一次成功同步的时间戳（未同步过为 0）。 */
  getLastSyncedAt(): number
  /** 4.0.3：注册「成功同步后节流镜像回本机数据文件」回调（防重启后本机冻结快照引发假冲突）。 */
  onSyncedMirror(h: (cache: SyncStores, opts?: { immediate?: boolean }) => void): void
  /** 4.0.3：立即执行一次「拉取合并 → 若有改动再推送」同步（供 UI「立即同步」按钮使用）。 */
  syncNow(): Promise<boolean>
  /** 4.0.3：把网盘生成的外部冲突副本解密并与当前 cache 安全合并（不覆盖本机改动，冲突进入冲突中心）。 */
  mergeExternalEnc(enc: string): Promise<{ ok: boolean; merged: boolean; reason?: string }>
}
