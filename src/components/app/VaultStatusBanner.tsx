/**
 * 凭证仓状态横幅（3.8.0 · S1-2）
 *
 * 只在两种情况下出现：① 凭证仓锁定/不可用；② 启动迁移有失败项。
 * 🔴 锁定期间**不许写密钥**（主进程已强制执行），横幅要说清"为什么"和"接下来怎么办"，
 *    不能让作者以为只是界面抽风。
 */
import { useEffect, useState } from 'react'
import { KeyRound, RotateCcw } from 'lucide-react'
import { Z } from '@/lib/app/zLayer'
import { startVisibleInterval } from '@/lib/app/visibleInterval'
import { Button } from '@/components/common/Button'
import { vault } from '@/lib/vault'
import { ensureVaultMigrated, vaultMigrationSnapshot } from '@/lib/vault/boot'
import type { VaultStatus } from '@/lib/vault/types'

export function VaultStatusBanner() {
  const [status, setStatus] = useState<VaultStatus | null>(null)
  const [migration, setMigration] = useState(vaultMigrationSnapshot())
  const [busy, setBusy] = useState(false)

  const refresh = () => {
    void vault.status().then(setStatus).catch(() => setStatus(null))
    setMigration(vaultMigrationSnapshot())
  }
  useEffect(() => {
    return startVisibleInterval(refresh, 15000)
  }, [])

  const failed = migration.report?.failed?.length ?? 0
  const locked = !!status && (status.locked || !status.available)
  if (!locked && failed === 0) return null

  const retry = async () => {
    setBusy(true)
    try {
      await window.electronVault?.retry?.()
      if (failed > 0) await ensureVaultMigrated()
      refresh()
    } finally {
      setBusy(false)
    }
  }

  return (
    <div
      role="alert"
      style={{ zIndex: Z.banner }}
      className="fixed top-3 left-1/2 -translate-x-1/2 max-w-[92%] rounded-xl border border-danger/40 bg-ink-900/95 px-4 py-2.5 shadow-xl backdrop-blur"
    >
      <div className="flex items-start gap-2.5">
        <KeyRound size={14} className="mt-0.5 shrink-0 text-danger" />
        <div className="min-w-0 text-12 leading-relaxed text-ink-200">
          <div className="font-medium text-danger">
            {locked ? '凭证仓已锁定，密钥相关功能暂停保存' : `有 ${failed} 项密钥未能迁入凭证仓`}
          </div>
          <div className="text-11 text-ink-400">
            {locked
              ? (status?.reason || '读取或解密失败。为避免覆盖原有加密文件，已停止写入。')
              : (migration.report?.failed?.[0]?.reason || '原配置仍然可用；下次启动会再次尝试迁移。')}
          </div>
        </div>
        <Button size="xs" variant="secondary" disabled={busy} onClick={() => void retry()} className="shrink-0">
          <RotateCcw size={11} /> 重试
        </Button>
      </div>
    </div>
  )
}
