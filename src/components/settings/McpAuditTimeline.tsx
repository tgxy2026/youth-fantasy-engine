import { useRef, useState } from 'react'
import { Button } from '@/components/common/Button'
import { confirmDialog, showToast } from '@/components/dialogs/dialogs'
import * as db from '@/lib/db'
import type { AgentHostStatus } from '@/lib/agentHost/host'
import type { McpAuditEntry } from '@/lib/agentHost/mcpClient'
import {
  getAgentUndo, planChapterRestore, planSettingCardRollback, planTableRowRollback,
} from '@/lib/agentHost/agentUndo'

const CHAPTER_SNAPSHOT_TOOLS = new Set(['yfe_append_chapter', 'yfe_replace_chapter'])
const FIELD_UNDO_TOOLS = new Set(['yfe_update_setting_card', 'yfe_update_table_row'])
const UNDOABLE = new Set([...CHAPTER_SNAPSHOT_TOOLS, ...FIELD_UNDO_TOOLS, 'yfe_delete_chapter'])

function timeOf(at: number): string {
  return new Date(at).toLocaleTimeString('zh-CN', { hour12: false })
}

/** 这条记录当前是否有可用的回滚来源（章节快照 / 轻量旧值凭证 / 回收站）。 */
function hasUndoSource(entry: McpAuditEntry): boolean {
  if (!entry.ok) return false
  if (CHAPTER_SNAPSHOT_TOOLS.has(entry.tool)) return !!entry.chapterId && !!entry.snapshotId
  if (!entry.undoKey) return false
  const undo = getAgentUndo(entry.undoKey)
  if (entry.tool === 'yfe_update_setting_card') return undo?.kind === 'setting-card'
  if (entry.tool === 'yfe_update_table_row') return undo?.kind === 'table-row'
  if (entry.tool === 'yfe_delete_chapter') return undo?.kind === 'chapter-delete'
  return false
}

/** 最近 MCP 工具调用时间线（宿主内存环形，刷新即重置；只含元数据，不含正文）。 */
export default function McpAuditTimeline({ status }: { status: AgentHostStatus | null }) {
  const entries = status?.mcp?.recent ?? []
  const [busy, setBusy] = useState('')
  const [undoneIds, setUndoneIds] = useState<Set<string>>(() => new Set())
  // 同步闸：状态更新在两次快速点击之间可能还没生效，单靠 disabled 挡不住连点。
  const busyRef = useRef(false)

  async function undoChapterSnapshot(entry: McpAuditEntry): Promise<boolean> {
    if (!entry.chapterId || !entry.snapshotId) return false
    const confirmed = await confirmDialog({
      title: '回滚这次 Agent 写入？',
      message: '将用该次写入前保存的快照覆盖章节当前正文。\n当前正文会先另存为一版「手动恢复」快照，之后仍可在时光机里找回。',
      confirmText: '回滚',
      danger: true,
    })
    if (!confirmed) return false
    const snapshots = await db.getSnapshots(entry.chapterId)
    const snapshot = snapshots.find(item => item.id === entry.snapshotId)
    if (!snapshot || snapshot.projectId !== entry.projectId) { showToast('快照已不存在（可能已被上限裁剪）', 'error'); return false }
    const current = await db.getChapter(entry.chapterId)
    if (!current || current.projectId !== entry.projectId) { showToast('章节已不存在或不属于该项目', 'error'); return false }
    await db.createSnapshot(current, 'manual-restore')
    const restored = await db.patchChapter(entry.chapterId, {
      content: snapshot.content,
      wordCount: snapshot.wordCount,
      updatedAt: Math.max(Date.now(), (current.updatedAt || 0) + 1),
    })
    if (!restored) { showToast('回滚失败：章节已不存在', 'error'); return false }
    return true
  }

  async function undoFieldWrite(entry: McpAuditEntry): Promise<boolean> {
    const undo = getAgentUndo(entry.undoKey ?? '')
    if (!undo || (undo.kind !== 'setting-card' && undo.kind !== 'table-row')) {
      showToast('回滚凭证已在本次会话中失效，请到对应页面手动核对', 'error')
      return false
    }
    const kindLabel = undo.kind === 'setting-card' ? '设定卡字段' : '表格条目字段'
    const confirmed = await confirmDialog({
      title: `回滚这次${kindLabel}修改？`,
      message: '只把这次写入涉及的字段恢复为写入前旧值。\n若这些字段之后又被修改过，将拒绝回滚，避免覆盖后来的改动。',
      confirmText: '回滚',
      danger: true,
    })
    if (!confirmed) return false
    if (undo.kind === 'setting-card') {
      const records = await db.getCardRecordsFor(entry.projectId, undo.tabId)
      const plan = planSettingCardRollback(undo, entry.projectId, db.getCurrentProjectId(), records.find(record => record.id === undo.cardId))
      if (!plan.ok) { showToast(plan.error, 'error'); return false }
      await db.saveCardRecord(plan.value)
    } else {
      const rows = await db.getTableRowsFor(entry.projectId, undo.tabId)
      const plan = planTableRowRollback(undo, entry.projectId, db.getCurrentProjectId(), rows.find(row => row.id === undo.rowId))
      if (!plan.ok) { showToast(plan.error, 'error'); return false }
      await db.saveTableRow(plan.value)
    }
    return true
  }

  async function undoChapterDelete(entry: McpAuditEntry): Promise<boolean> {
    const undo = getAgentUndo(entry.undoKey ?? '')
    if (!undo || undo.kind !== 'chapter-delete') {
      showToast('回滚凭证已在本次会话中失效，请到回收站手动恢复', 'error')
      return false
    }
    const confirmed = await confirmDialog({
      title: '把这次删除的章节恢复回来？',
      message: '将从回收站恢复该章节（原卷仍在则放回原卷末尾，否则放入「已恢复章节」）。\n恢复后章节会重新出现在章节列表。',
      confirmText: '恢复章节',
      danger: true,
    })
    if (!confirmed) return false
    const trash = (await db.listTrash()).find(item => item.id === undo.chapterId)
    const existing = await db.getChapter(undo.chapterId)
    const plan = planChapterRestore(undo, entry.projectId, db.getCurrentProjectId(), trash, existing)
    if (!plan.ok) { showToast(plan.error, 'error'); return false }
    const restored = await db.restoreFromTrash(undo.chapterId)
    if (!restored) { showToast('恢复失败：回收站条目已不存在', 'error'); return false }
    return true
  }

  async function undo(entry: McpAuditEntry) {
    if (busyRef.current) return
    if (db.getCurrentProjectId() !== entry.projectId) {
      showToast('请先切回该内容所属项目，再执行回滚', 'error')
      return
    }
    busyRef.current = true
    setBusy(entry.id)
    try {
      let done = false
      if (entry.tool === 'yfe_delete_chapter') done = await undoChapterDelete(entry)
      else if (FIELD_UNDO_TOOLS.has(entry.tool)) done = await undoFieldWrite(entry)
      else if (CHAPTER_SNAPSHOT_TOOLS.has(entry.tool)) done = await undoChapterSnapshot(entry)
      if (done) {
        setUndoneIds(prev => new Set(prev).add(entry.id))
        showToast('已回滚到这次写入前的版本', 'success')
      }
    } catch (error) {
      showToast(error instanceof Error ? error.message : '回滚失败', 'error')
    } finally {
      busyRef.current = false
      setBusy('')
    }
  }

  return <div className="space-y-2 border-t border-ink-700 pt-3">
    <div className="flex items-baseline justify-between gap-2">
      <p className="text-12 text-ink-100">最近 MCP 调用</p>
      <span className="text-11 text-ink-500">仅宿主内存记录，重启清空</span>
    </div>
    {entries.length === 0 && <p className="rounded-lg border border-dashed border-ink-700 px-3 py-3 text-11 text-ink-500">还没有 MCP 工具调用记录。</p>}
    {entries.length > 0 && <div className="max-h-64 space-y-1 overflow-y-auto pr-1">
      {entries.map(entry => {
        const undone = undoneIds.has(entry.id)
        const undoable = !undone && hasUndoSource(entry)
        return <div key={entry.id} className="flex items-center gap-2 rounded border border-ink-700/70 yfe-surface-3 px-2.5 py-1.5 text-11">
          <span className="shrink-0 font-mono text-ink-500">{timeOf(entry.at)}</span>
          <span className={`shrink-0 ${entry.ok ? 'text-emerald-400' : 'text-red-400'}`}>{entry.ok ? '成功' : (entry.code || '失败')}</span>
          <span className="min-w-0 flex-1 truncate font-mono text-ink-200">{entry.tool}{entry.target ? ` · ${entry.target}` : ''}</span>
          {entry.ok && CHAPTER_SNAPSHOT_TOOLS.has(entry.tool) && entry.wordCount > 0 && <span className="shrink-0 text-ink-400">{entry.previousWordCount > 0 ? `${entry.previousWordCount.toLocaleString()} → ` : ''}{entry.wordCount.toLocaleString()} 字</span>}
          <span className="shrink-0 text-ink-500">{entry.durationMs} ms</span>
          {undone && <span className="shrink-0 text-10 text-ink-500">已回滚</span>}
          {undoable && <Button size="sm" variant="secondary" onClick={() => void undo(entry)} disabled={busy === entry.id}>
            {busy === entry.id ? '回滚中…' : '回滚'}
          </Button>}
        </div>
      })}
    </div>}
    {entries.some(entry => entry.ok && UNDOABLE.has(entry.tool)) && <p className="text-11 text-ink-500">章节追加 / 覆盖按写入前快照恢复；设定卡 / 表格行按轻量旧值凭证恢复，删章从回收站恢复。目标在写入后又被修改时会拒绝覆盖。</p>}
  </div>
}
