import { useState } from 'react'
import { Button } from '@/components/common/Button'
import { confirmDialog, showToast } from '@/components/dialogs/dialogs'
import * as db from '@/lib/db'
import type { AgentHostStatus } from '@/lib/agentHost/host'
import type { McpAuditEntry } from '@/lib/agentHost/mcpClient'

const UNDOABLE = new Set(['yfe_append_chapter', 'yfe_replace_chapter'])

function timeOf(at: number): string {
  return new Date(at).toLocaleTimeString('zh-CN', { hour12: false })
}

/** 最近 MCP 工具调用时间线（宿主内存环形，刷新即重置；只含元数据，不含正文）。 */
export default function McpAuditTimeline({ status }: { status: AgentHostStatus | null }) {
  const entries = status?.mcp?.recent ?? []
  const [busy, setBusy] = useState('')

  async function undo(entry: McpAuditEntry) {
    if (!entry.chapterId || !entry.snapshotId) return
    if (db.getCurrentProjectId() !== entry.projectId) {
      showToast('请先切回该章节所属项目，再执行回滚', 'error')
      return
    }
    const confirmed = await confirmDialog({
      title: '回滚这次 Agent 写入？',
      message: '将用该次写入前保存的快照覆盖章节当前正文。\n当前正文会先另存为一版「手动恢复」快照，之后仍可在时光机里找回。',      confirmText: '回滚',
      danger: true,
    })
    if (!confirmed) return
    setBusy(entry.id)
    try {
      const snapshots = await db.getSnapshots(entry.chapterId)
      const snapshot = snapshots.find(item => item.id === entry.snapshotId)
      if (!snapshot || snapshot.projectId !== entry.projectId) { showToast('快照已不存在（可能已被上限裁剪）', 'error'); return }
      const current = await db.getChapter(entry.chapterId)
      if (!current || current.projectId !== entry.projectId) { showToast('章节已不存在或不属于该项目', 'error'); return }
      await db.createSnapshot(current, 'manual-restore')
      const restored = await db.patchChapter(entry.chapterId, {
        content: snapshot.content,
        wordCount: snapshot.wordCount,
        updatedAt: Math.max(Date.now(), (current.updatedAt || 0) + 1),
      })
      if (!restored) showToast('回滚失败：章节已不存在', 'error')
      else showToast('已回滚到这次写入前的版本', 'success')
    } catch (error) {
      showToast(error instanceof Error ? error.message : '回滚失败', 'error')
    } finally {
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
        const undoable = entry.ok && UNDOABLE.has(entry.tool) && !!entry.snapshotId && !!entry.chapterId
        return <div key={entry.id} className="flex items-center gap-2 rounded border border-ink-700/70 yfe-surface-3 px-2.5 py-1.5 text-11">
          <span className="shrink-0 font-mono text-ink-500">{timeOf(entry.at)}</span>
          <span className={`shrink-0 ${entry.ok ? 'text-emerald-400' : 'text-red-400'}`}>{entry.ok ? '成功' : (entry.code || '失败')}</span>
          <span className="min-w-0 flex-1 truncate font-mono text-ink-200">{entry.tool}{entry.target ? ` · ${entry.target}` : ''}</span>
          {entry.ok && UNDOABLE.has(entry.tool) && entry.wordCount > 0 && <span className="shrink-0 text-ink-400">{entry.previousWordCount > 0 ? `${entry.previousWordCount.toLocaleString()} → ` : ''}{entry.wordCount.toLocaleString()} 字</span>}
          <span className="shrink-0 text-ink-500">{entry.durationMs} ms</span>
          {undoable && <Button size="sm" variant="secondary" onClick={() => void undo(entry)} disabled={busy === entry.id}>
            {busy === entry.id ? '回滚中…' : '回滚'}
          </Button>}
        </div>
      })}
    </div>}
    {entries.some(entry => entry.ok && UNDOABLE.has(entry.tool)) && <p className="text-11 text-ink-500">回滚按「写入前自动快照」恢复正文；只对章节追加 / 覆盖生效。</p>}
  </div>
}
