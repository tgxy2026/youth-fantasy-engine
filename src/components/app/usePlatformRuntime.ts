import { useEffect, useRef, useState } from 'react'
import { showToast } from '@/components/dialogs/dialogs'
import { createStorageFailureNotice } from '@/lib/app/storageFailureNotice'
import { storageWriteContext } from '@/lib/storage/writeOwner'
import { DESKTOP, initDesktopStore, flushDesktopSync, getDesktopState, subscribeDesktop, installFullscreenShortcuts } from '@/lib/app/desktop'
import { ensureVaultMigrated } from '@/lib/vault/boot'
import { desktopAuthStatus } from '@/lib/cloud/desktopLogin'
import { startAutoSync, getSyncAccountId } from '@/lib/app/syncBoot'
import { WEB, WEB_GUEST } from '@/lib/app/platform'
import { accountKeyOf } from '@/lib/community/draft'
import { uploadRank } from '@/lib/community/rankUpload'
import { flushEditorDraftNow } from '@/lib/editor/draftFlush'
import { PORTABLE, initPortableStore, flushPortableBeacon, flushPortableOnLeave, getPortableState, subscribePortable } from '@/lib/storage/fileBackend'
import { installPortableVecKb } from '@/lib/storage/portableVecKb'
import { checkQuotaNotice } from '@/lib/app/quotaNotice'
import { takeBackupFailure } from '@/lib/sync/backup'
import { applyStoredNetProxy } from '@/lib/settings/netPrefs'

/**
 * 桌面 / 便携 / 网页平台的存储装载、关窗冲刷、自动同步、配额与存储故障告警订阅。
 */
export function usePlatformRuntime(): boolean {
  const [fileReady, setFileReady] = useState(!DESKTOP && !PORTABLE)
  const autoSyncStarted = useRef(false)

  useEffect(() => {
    if (!fileReady || (!DESKTOP && (!WEB || WEB_GUEST))) return
    const tick = () => {
      if (document.hidden) return
      const id = DESKTOP ? getSyncAccountId() : (window as unknown as { __YFE_USER__?: { id?: string } }).__YFE_USER__?.id
      if (id) void uploadRank({ accountKey: accountKeyOf(id) }).catch(() => undefined)
    }
    tick()
    let dirtyTimer: number | null = null
    const onRankDirty = () => {
      if (dirtyTimer !== null) window.clearTimeout(dirtyTimer)
      dirtyTimer = window.setTimeout(() => { dirtyTimer = null; tick() }, 5_000)
    }
    const timer = window.setInterval(tick, 60_000)
    window.addEventListener('online', tick)
    window.addEventListener('yfe:rank-dirty', onRankDirty)
    document.addEventListener('visibilitychange', tick)
    return () => {
      if (dirtyTimer !== null) window.clearTimeout(dirtyTimer)
      window.clearInterval(timer)
      window.removeEventListener('online', tick)
      window.removeEventListener('yfe:rank-dirty', onRankDirty)
      document.removeEventListener('visibilitychange', tick)
    }
  }, [fileReady])

  useEffect(() => {
    if (DESKTOP) {
      let alive = true
      void initDesktopStore().then(async () => {
        // 3.8.0 · S1-2：数据文件就绪后再迁移凭证（S1-3 前为空操作）
        await ensureVaultMigrated()
        if (alive) { void import('@/lib/agentHost/host').then(m => m.installAgentHostBridge()).catch(() => {}); setFileReady(true) }
      })
      return () => { alive = false }
    }
    if (PORTABLE) {
      let alive = true
      void initPortableStore().then(async () => {
        installPortableVecKb()
        await ensureVaultMigrated()
        if (alive) { void import('@/lib/agentHost/host').then(m => m.installAgentHostBridge()).catch(() => {}); setFileReady(true) }
      })
      return () => { alive = false }
    }
  }, [])

  useEffect(() => {
    if (!DESKTOP || autoSyncStarted.current) return
    autoSyncStarted.current = true
    void (async () => {
      try {
        const st = await desktopAuthStatus()
        if (!st.signedIn) return
        await startAutoSync()
      } catch {
        // 通道没装好就等用户手动同步：不同步不影响本地写作
      }
    })()
  }, [])

  useEffect(() => {
    if (DESKTOP) {
      const onLeave = (e: BeforeUnloadEvent) => {
        // 🔴 3.8.2 深查：同步写盘失败（磁盘满 / 只读 / 被占用）不能放窗口关掉 ——
        //    以前只是 emit 一条红条，窗口照样关，最后一批 op 随进程一起消失。
        const ok = flushDesktopSync()
        void flushEditorDraftNow().finally(() => flushDesktopSync())
        if (!ok) {
          e.preventDefault()
          e.returnValue = ''
        }
      }
      window.addEventListener('beforeunload', onLeave)
      return () => { window.removeEventListener('beforeunload', onLeave) }
    }
    if (PORTABLE) {
      const onHide = () => {
        void flushEditorDraftNow().finally(() => flushPortableBeacon())
      }
      const onUnload = (e: BeforeUnloadEvent) => {
        if (!flushPortableOnLeave()) {
          e.preventDefault()
          e.returnValue = ''
        }
      }
      window.addEventListener('pagehide', onHide)
      window.addEventListener('beforeunload', onUnload)
      return () => {
        window.removeEventListener('pagehide', onHide)
        window.removeEventListener('beforeunload', onUnload)
      }
    }
  }, [])

  useEffect(() => installFullscreenShortcuts(), [])

  useEffect(() => {
    if (!DESKTOP && !PORTABLE) return
    const failureNotice = createStorageFailureNotice()
    const onStore = () => {
      const state = DESKTOP ? getDesktopState() : getPortableState()
      const message = failureNotice(state, storageWriteContext())
      if (message) showToast(message, 'error', 4500)
    }
    onStore()
    return DESKTOP ? subscribeDesktop(onStore) : subscribePortable(onStore)
  }, [])

  useEffect(() => {
    if (!fileReady) return
    void (async () => {
      try {
        await new Promise(r => setTimeout(r, 6000))
        const notice = await checkQuotaNotice()
        if (notice) showToast(notice.text, notice.level === 'critical' ? 'error' : 'info', 8000)
      } catch { /* 拿不到配额就不提，属正常（隐私模式 / WebView） */ }
    })()
  }, [fileReady])

  useEffect(() => {
    void applyStoredNetProxy()
  }, [])

  useEffect(() => {
    const timer = setInterval(() => {
      const f = takeBackupFailure()
      if (!f) return
      const label = f.kind === 'daily' ? '每日备份' : '自动备份'
      showToast(
        `${label}失败：${f.message}。请尽快用「导出备份」另存到外部文件，避免数据丢失`,
        'error',
        8000,
      )
    }, 30_000)
    return () => clearInterval(timer)
  }, [])

  return fileReady
}
