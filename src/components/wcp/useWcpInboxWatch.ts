import { useEffect, useState } from 'react'
import * as db from '@/lib/db'
import { showToast } from '@/components/dialogs/dialogs'
import { WCP_WORKSPACE_CONFIG_EVENT } from '@/components/wcp/useWcpWorkspaceSync'

/** 打开的回流弹窗监听这个事件刷新收件箱；没有监听者时只提示。 */
export const WCP_INBOX_EVENT = 'yfe-wcp-inbox'

/** 请求打开「WCP 回流」弹窗：先广播给已挂载的弹窗，未挂载时由下一页挂载后补发。 */
export const WCP_OPEN_INBOX_EVENT = 'yfe-wcp-open-inbox'
let pendingOpenRequest = false

/**
 * 请求打开「WCP 回流」弹窗：
 * 若当前已挂载的页签接住了事件，立即清空挂起标记并返回 true（调用方无需切页）；
 * 否则保留挂起标记并返回 false，由调用方切到带回流入口的页签后自动补开。
 */
export function requestOpenWcpInbox(): boolean {
  pendingOpenRequest = true
  const ev = new CustomEvent(WCP_OPEN_INBOX_EVENT, { cancelable: true })
  window.dispatchEvent(ev)
  const handled = ev.defaultPrevented
  if (handled) pendingOpenRequest = false
  return handled
}

/**
 * 在挂载着 WcpImportModal 的页面里接住「打开回流」请求。
 * `setOpen` 必须是稳定的 state setter（React 保证），挂载时补领一次未消费的请求。
 */
export function useWcpInboxOpenRequest(setOpen: (open: boolean) => void): void {
  useEffect(() => {
    const open = (e: Event) => {
      e.preventDefault()
      pendingOpenRequest = false
      setOpen(true)
    }
    window.addEventListener(WCP_OPEN_INBOX_EVENT, open)
    if (pendingOpenRequest) {
      pendingOpenRequest = false
      setOpen(true)
    }
    return () => window.removeEventListener(WCP_OPEN_INBOX_EVENT, open)
  }, [setOpen])
}

/**
 * 3.7.4 / 3.8.0 · M4：`inbox/` 变化 → 非阻塞提醒。
 *
 * 🔴 只提醒，不自动入库：文件内容仍要作者在「WCP 回流」里按既有契约核对。
 * 监听失败（旧安装包没有 watchInbox）静默降级 —— 收件箱手动扫描照旧可用。
 */
export function useWcpInboxWatch(projectId: string | null, onOpenInbox?: () => void): void {
  const [configSeq, setConfigSeq] = useState(0)

  useEffect(() => {
    const onConfig = () => setConfigSeq(v => v + 1)
    window.addEventListener(WCP_WORKSPACE_CONFIG_EVENT, onConfig)
    return () => window.removeEventListener(WCP_WORKSPACE_CONFIG_EVENT, onConfig)
  }, [])

  useEffect(() => {
    if (!projectId) return
    let active = true
    let stop: (() => void) | null = null
    let toastAt = 0
    void (async () => {
      const { hasWcpWorkspaceBridge, workspaceDefaultRoot, workspaceWatchInbox } = await import('@/lib/wcp/wcpWorkspaceClient')
      if (!active || !hasWcpWorkspaceBridge()) return
      const { loadWcpGlobalConfig, loadWcpProjectState } = await import('@/lib/wcp/wcpSettings')
      const ps = await loadWcpProjectState(projectId).catch(() => null)
      if (!active || !ps?.workspaceEnabled) return
      const cfg = await loadWcpGlobalConfig().catch(() => null)
      const project = await db.getProject(projectId).catch(() => undefined)
      const root = cfg?.workspaceRoot || await workspaceDefaultRoot()
      if (!active || !root) return
      const { wcpWorkspaceFolderName } = await import('@/lib/wcp/wcpWorkspaceBuilder')
      const folder = wcpWorkspaceFolderName(project?.name || '未命名作品', projectId)
      stop = workspaceWatchInbox(root, folder, file => {
        if (!active) return
        window.dispatchEvent(new CustomEvent(WCP_INBOX_EVENT, { detail: { file } }))
        const now = Date.now()
        if (now - toastAt < 2000) return
        toastAt = now
        showToast('收到外部 Agent 的新产物，请到「WCP 回流」核对入库', 'info', 8000, {
          label: '打开 WCP 回流',
          onClick: onOpenInbox ?? requestOpenWcpInbox,
        })
      })
    })()
    return () => { active = false; stop?.() }
  }, [projectId, configSeq, onOpenInbox])
}
