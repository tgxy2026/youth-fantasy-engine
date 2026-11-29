/**
 * 凭证迁移的启动入口（Phase S1-2 接线；S1-3 起默认启用）
 *
 * 单独一层的原因：迁移要等本地数据文件就绪后再跑（`initDesktopStore` / `initPortableStore`），
 * 且必须单飞（两个 effect 或 StrictMode 双调用不能并发写同一份配置）。
 *
 * 🔴 中间态保护：S1-2 只交付凭证仓基础设施，若此时就把明文搬进 vault，桌面端尚未接通
 *    流式代理（S1-3），AI 调用会拿不到密钥。故 `VAULT_MIGRATION_ACTIVE` 在 S1-3 才置 true；
 *    之前 `ensureVaultMigrated()` 是空操作，不会动作者数据。
 */
import { migrateSecretsToVault, type VaultMigrationReport } from './migrate'

/** S1-3 完成后置 true（同一提交内改这里） */
export const VAULT_MIGRATION_ACTIVE = true

let inflight: Promise<VaultMigrationReport | null> | null = null
let lastReport: VaultMigrationReport | null = null
let lastAt = 0

export function ensureVaultMigrated(): Promise<VaultMigrationReport | null> {
  if (!VAULT_MIGRATION_ACTIVE) return Promise.resolve(null)
  if (inflight) return inflight
  inflight = migrateSecretsToVault()
    .then(r => { lastReport = r; lastAt = Date.now(); return r })
    .catch(e => {
      lastReport = { ok: false, locked: false, migrated: [], skipped: [], failed: [{ source: 'vault', reason: e instanceof Error ? e.message : String(e) }] }
      lastAt = Date.now()
      return lastReport
    })
    .finally(() => { inflight = null })
  return inflight
}

export function vaultMigrationSnapshot(): { report: VaultMigrationReport | null; at: number } {
  return { report: lastReport, at: lastAt }
}
