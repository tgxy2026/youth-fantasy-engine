// ============ 云同步 · 本地数据播种 ============
//
// 3.8.4 · 第 14 批 F2/F5：自 `sync/syncCore.ts` 的工厂内部抽出。
// 🔴 逐 store 读失败**绝不能静默当空**继续播种：残缺载荷一旦推上去就成了新基线。
import { SYNC_STORES, isLocalOnlyStore } from '@/lib/storage/schemaRegistry'
import { isExcludedMetaKey, type SyncRow, type SyncStores, type SyncStatus } from '@/lib/sync/syncPayload'

interface SyncSeedArgs {
  /** 从云端 store 名批量读取本地记录（成功返回数组，失败必须抛） */
  getAll: (store: string) => Promise<unknown[]>
  setCache: (cache: SyncStores) => void
  pushNow: (baseRev: number) => Promise<{ conflict?: boolean }>
  setStatus: (status: SyncStatus) => void
}

export async function seedSyncFromLocal({ getAll, setCache, pushNow, setStatus }: SyncSeedArgs): Promise<void> {
  // 🔴 审计 2026-09-18（P2-3）：逐 store 读失败**绝不能静默当空**继续播种。
  //    残缺载荷一旦推上去就成了新基线，另一台设备 mergeCaches 时按「云端没有该记录、
  //    本地也没改过」丢弃那些记录 —— 真实数据在**两端一起消失**。
  //    所以先读到临时对象、全部成功才提交；有任何失败就中止（界面报错，下次再播）。
  const next: SyncStores = {}
  const failed: string[] = []
  for (const s of SYNC_STORES) {
    // 本地专属 store（backups / backupPayloads，判据见 LOCAL_ONLY_STORES）：
    // 上传侧 liveStores 会剔除它们，读取侧 db/core.ts 的包装层也把读写短路到本地 store
    // ——读进 cache 没有任何下游消费者，纯属无用功。
    // 而备份体量不小（每份是一整份项目副本，最多 30 份滚动），播种时白读一次的代价真实可感。
    if (isLocalOnlyStore(s)) continue
    try {
      // StoreOps.getAll 的签名是 Promise<unknown[]>（各业务域的记录类型），
      // 落进同步通用 cache 前断言成 SyncRow[] —— 形状由写入方（put/bulkPut）保证
      next[s] = ((await getAll(s)) || []) as SyncRow[]
    } catch {
      failed.push(s)
    }
  }
  if (failed.length) {
    throw new Error(`播种失败：读取本地数据出错（${failed.join('、')}），已中止以免把残缺数据推上云端`)
  }
  if (next['meta']) {
    next['meta'] = next['meta'].filter((r) => !isExcludedMetaKey(r.key))
  }
  setCache(next)
  const r = await pushNow(0)
  // 🔴 同上：播种推送没成功就必须抛，否则调用方以为「已用本地数据播种」，
  //    而云端仍是空的 / 旧的 —— 下次另一台设备同步会把这份"播种"当成不存在。
  if (r?.conflict) {
    setStatus('error')
    throw new Error('播种未能推送到云端（并发更新重试已用尽），请稍后重试')
  }
}
