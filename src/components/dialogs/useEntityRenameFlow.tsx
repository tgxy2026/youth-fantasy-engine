/**
 * 统一「实体改名 → 影响面预览 → 确认级联替换」流程 hook（4.0.2）。
 *
 * 各页面只需：
 *   const renameFlow = useEntityRenameFlow()
 *   await renameFlow.start({ entityKind, oldName, newName, sourceId, sourceTabId, onCommitName, onAfterSync })
 *   ... 渲染 {renameFlow.modal}
 */
import { useCallback, useRef, useState } from 'react'
import { getCurrentProjectId } from '@/lib/db'
import { planEntityRename, type EntityKind, type EntityRenamePlan, type RenameHit } from '@/lib/world/entityRename'
import { applyEntityRenameHits, loadProjectRenameSnapshot } from '@/lib/world/entityRenameApply'
import { showToast } from '@/components/dialogs/dialogs'
import { EntityRenameModal } from '@/components/dialogs/EntityRenameModal'

export interface RenameFlowRequest {
  entityKind: EntityKind
  oldName: string
  newName: string
  sourceId?: string
  sourceTabId?: string
  /** 若调用方已知某些存在未保存草稿的 targetId */
  dirtyTargetIds?: ReadonlySet<string>
  /** 执行「仅改当前名」或「确认同步」时真正提交源实体自身改名 */
  onCommitName: () => Promise<void> | void
  /** 同步替换成功后的刷新回调 */
  onAfterSync?: (touchedTabIds: string[]) => Promise<void> | void
}

export function useEntityRenameFlow() {
  const [plan, setPlan] = useState<EntityRenamePlan | null>(null)
  const [busy, setBusy] = useState(false)
  const reqRef = useRef<RenameFlowRequest | null>(null)
  const queueRef = useRef<RenameFlowRequest[]>([])

  const openSingle = useCallback(async (req: RenameFlowRequest): Promise<boolean> => {
    const oldName = req.oldName.trim()
    const newName = req.newName.trim()
    if (!oldName || !newName || oldName === newName) {
      await req.onCommitName()
      return false
    }
    const projectId = getCurrentProjectId()
    if (!projectId) {
      await req.onCommitName()
      return false
    }
    try {
      const snapshot = await loadProjectRenameSnapshot(projectId, undefined, req.dirtyTargetIds)
      const nextPlan = planEntityRename(snapshot, {
        entityKind: req.entityKind,
        oldName,
        newName,
        sourceId: req.sourceId,
        sourceTabId: req.sourceTabId,
      })
      if (nextPlan.totalHits === 0 && nextPlan.skipped.length === 0) {
        await req.onCommitName()
        return false
      }
      reqRef.current = req
      setPlan(nextPlan)
      return true
    } catch {
      // 扫描失败不阻断源实体改名，但要出声提醒用户手动核对
      await req.onCommitName()
      showToast('已修改名称，但引用影响面扫描失败，请手动检查相关引用列', 'error')
      return false
    }
  }, [])

  const advanceQueue = useCallback(async () => {
    while (queueRef.current.length > 0) {
      const next = queueRef.current.shift()!
      const opened = await openSingle(next)
      if (opened) return
    }
  }, [openSingle])

  const start = useCallback(async (req: RenameFlowRequest) => {
    if (reqRef.current) {
      queueRef.current.push(req)
      return
    }
    await openSingle(req)
  }, [openSingle])

  /** 批量排队处理多个改名请求（前一个预览完成/取消后自动弹出下一个） */
  const startMany = useCallback(async (reqs: RenameFlowRequest[]) => {
    if (reqs.length === 0) return
    if (reqRef.current) {
      queueRef.current.push(...reqs)
      return
    }
    queueRef.current.push(...reqs)
    await advanceQueue()
  }, [advanceQueue])

  const close = useCallback(() => {
    reqRef.current = null
    setPlan(null)
    if (queueRef.current.length > 0) {
      void advanceQueue()
    }
  }, [advanceQueue])

  const handleRenameOnly = useCallback(async () => {
    const req = reqRef.current
    if (!req) return
    await req.onCommitName()
    showToast(`已将「${req.oldName}」改为「${req.newName}」（未同步下游引用）`, 'info')
    close()
  }, [close])

  const handleConfirmSync = useCallback(async (selectedHits: RenameHit[], writeChangelog: boolean) => {
    const req = reqRef.current
    const activePlan = plan
    if (!req || !activePlan || busy) return
    setBusy(true)
    try {
      await req.onCommitName()
      const projectId = getCurrentProjectId()
      const res = await applyEntityRenameHits({
        projectId,
        entityKind: activePlan.entityKind,
        oldName: activePlan.oldName,
        newName: activePlan.newName,
        hits: selectedHits,
        writeChangelog,
      })
      if (res.error) {
        showToast(
          res.rolledBack
            ? `级联替换失败，已尝试回滚：${res.error}`
            : `级联替换异常：${res.error}`,
          'error',
        )
        return
      }
      const skipNote = activePlan.skipped.length > 0 ? `，跳过 ${activePlan.skipped.length} 项（草稿保护）` : ''
      const logNote = res.changelogCode ? `，已记入设定变更 ${res.changelogCode}` : ''
      showToast(`已同步替换 ${res.appliedHits} 处（${res.appliedRecords} 条记录${skipNote}${logNote}）`, 'success', 5500)
      if (req.onAfterSync) await req.onAfterSync(res.touchedTabIds)
      close()
    } finally {
      setBusy(false)
    }
  }, [plan, busy, close])

  const modal = (
    <EntityRenameModal
      open={!!plan}
      plan={plan}
      busy={busy}
      onConfirmSync={(hits, log) => void handleConfirmSync(hits, log)}
      onRenameOnly={() => void handleRenameOnly()}
      onCancel={close}
    />
  )

  return { start, startMany, modal, isOpen: !!plan }
}
