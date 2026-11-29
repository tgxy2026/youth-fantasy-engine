import { useEffect, useState } from 'react'
import * as db from '@/lib/db'
import { showToast } from '@/components/dialogs/dialogs'
import { loadWcpGlobalConfig } from '@/lib/wcp/wcpSettings'
import { wcpWorkspaceFolderName } from '@/lib/wcp/wcpWorkspaceBuilder'
import {
  hasWcpWorkspaceBridge, workspaceDefaultRoot, workspaceWatchInbox,
} from '@/lib/wcp/wcpWorkspaceClient'
import { WCP_WORKSPACE_CONFIG_EVENT } from '@/components/wcp/useWcpWorkspaceSync'

/** 打开的回流弹窗监听这个事件刷新收件箱；没有监听者时只提示。 */
export const WCP_INBOX_EVENT = 'yfe-wcp-inbox'

/**
 * 3.7.4 / 3.8.0 · M4：`inbox/` 变化 → 非阻塞提醒。
 *
 * 🔴 只提醒，不自动入库：文件内容仍要作者在「WCP 回流」里按既有契约核对。
 * 监听失败（旧安装包没有 watchInbox）静默降级 —— 收件箱手动扫描照旧可用。
 */
export function useWcpInboxWatch(projectId: string | null): void {
  const [configSeq, setConfigSeq] = useState(0)

  useEffect(() => {
    const onConfig = () => setConfigSeq(v => v + 1)
    window.addEventListener(WCP_WORKSPACE_CONFIG_EVENT, onConfig)
    return () => window.removeEventListener(WCP_WORKSPACE_CONFIG_EVENT, onConfig)
  }, [])

  useEffect(() => {
    if (!projectId || !hasWcpWorkspaceBridge()) return
    let active = true
    let stop: (() => void) | null = null
    let toastAt = 0
    void (async () => {
      const cfg = await loadWcpGlobalConfig().catch(() => null)
      const project = await db.getProject(projectId).catch(() => undefined)
      const root = cfg?.workspaceRoot || await workspaceDefaultRoot()
      if (!active || !root) return
      const folder = wcpWorkspaceFolderName(project?.name || '未命名作品', projectId)
      stop = workspaceWatchInbox(root, folder, file => {
        if (!active) return
        window.dispatchEvent(new CustomEvent(WCP_INBOX_EVENT, { detail: { file } }))
        const now = Date.now()
        if (now - toastAt < 2000) return
        toastAt = now
        showToast('收到外部 Agent 的新产物，请到「WCP 回流」核对入库', 'info')
      })
    })()
    return () => { active = false; stop?.() }
  }, [projectId, configSeq])
}
