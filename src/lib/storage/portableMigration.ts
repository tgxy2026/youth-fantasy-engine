// ============ 便携版 · 老库外置数据迁移 ============
//
// 3.8.4 · 第 15 批 F1/F5：自 `storage/fileBackend.ts` 抽出。
// 🔴 依赖注入（内存数据 / 锁状态 / 写盘）避免反向 import 成环；语义逐字保留。
import type { PortableData } from '@/lib/storage/storeOps'
import type { SidecarSpec, SidecarStoreOps } from '@/lib/storage/sidecar'
import { migrateSidecar } from '@/lib/storage/sidecar'

interface PortableMigrationDeps {
  isWriteLocked(): boolean
  getData(): PortableData
  store: SidecarStoreOps
  spec: SidecarSpec
  /** 迁出成功后把主数据文件版本升到当前格式 */
  setFileVersion(): void
  flush(): Promise<boolean>
  onStoreMigrated?: (store: string, rows: unknown[]) => void
  checkpointAfterMigrate?: () => Promise<void>
  setLastError(msg: string): void
}

/**
 * 把主 JSON 里残留的外置数据迁到独立文件（老库升级，**幂等**）。
 *
 * 🔴 锁写盘期间**绝不迁**：那时内存里是空库/残缺数据，迁出去的是空壳，
 *    而老的主 JSON 随后会被覆盖 —— 那就是真丢稿，比不迁移糟得多。
 */
export async function migratePortableSidecarWith(deps: PortableMigrationDeps): Promise<void> {
  if (deps.isWriteLocked()) return
  try {
    const r = await migrateSidecar(
      deps.getData(),
      deps.store,
      deps.spec,
      async () => {
        deps.setFileVersion()
        return deps.flush()
      },
      deps.onStoreMigrated,
    )
    const total = Object.values(r.moved).reduce((a, b) => a + b, 0)
    if (total > 0) {
      if (r.ok) await deps.checkpointAfterMigrate?.()
      console.log(`[portable] 已把 ${total} 条大块数据迁出为独立文件：`, r.moved)
    }
    if (r.failed.length) deps.setLastError(`部分大块数据迁移失败（下次启动会重试）：${r.failed.join('；')}`)
    /**
     * 🔴 3.2.3 · R2 §6.3：`moved > 0` 但 `ok === false` ⇒ 外置写成功了，**主数据文件却没写下去**。
     *    此时内存里已删掉这些 store，而磁盘上的老主 JSON 还留着它们：下次启动会再迁一遍（幂等，不会丢），
     *    但这一轮必须如实说出来 —— 原先只写一条 console.log，作者看不到任何异常。
     */
    else if (total > 0 && !r.ok) deps.setLastError('大块数据已迁出，但主数据文件未写成功（下次启动会自动重试，期间请勿关闭页面）')
  } catch (e) {
    deps.setLastError('大块数据迁移失败：' + (e instanceof Error ? e.message : String(e)))
  }
}
