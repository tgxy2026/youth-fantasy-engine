/**
 * 本章段落批注与伏笔锚点管理面板（3.9.2 · Phase B4）。
 * 含三态读失败写锁、过滤、定位原文、重锚定以及一键转入伏笔表/优化工单。
 */
import { useMemo, useState } from 'react'
import { Check, GitBranch, ListTodo, LocateFixed, RefreshCw, Trash2 } from 'lucide-react'
import * as db from '@/lib/db'
import { uid } from '@/lib/app/id'
import { nextAutoCode } from '@/lib/ai/autoCode'
import { persistCheckResult } from '@/lib/revision/checkPersistence'
import { Button } from '@/components/common/Button'
import { showToast } from '@/components/dialogs/dialogs'
import {
  locateChapterNote,
  type ChapterNote,
  type ChapterNoteCategory,
} from '@/lib/editor/chapterNotes'

interface Props {
  projectId: string
  chapterId: string
  chapterNo: number
  chapterTitle: string
  bodyText: string
  status: 'loading' | 'ready' | 'failed'
  error: string
  notes: ChapterNote[]
  onRetry: () => void
  onAddNote: (category: ChapterNoteCategory, body: string, range: { start: number; end: number }) => Promise<boolean>
  onToggleResolved: (id: string) => Promise<void>
  onReanchor: (id: string, start: number, end: number) => Promise<void>
  onDelete: (id: string) => Promise<void>
  onLocateOffset: (offset: number, length: number) => void
  getSelectionRange: () => { start: number; end: number } | null
}

const CAT_LABEL: Record<ChapterNoteCategory, string> = {
  foreshadow: '伏笔',
  revise: '修订',
  memo: '备忘',
}

export function ChapterNotesPane({
  projectId, chapterId, chapterNo, chapterTitle, bodyText, status, error, notes,
  onRetry, onAddNote, onToggleResolved, onReanchor, onDelete, onLocateOffset, getSelectionRange,
}: Props) {
  const [filter, setFilter] = useState<'all' | 'open' | ChapterNoteCategory>('open')
  const [draftCategory, setDraftCategory] = useState<ChapterNoteCategory>('memo')
  const [draftBody, setDraftBody] = useState('')
  const [busy, setBusy] = useState(false)

  const locatedList = useMemo(
    () => notes.map(note => locateChapterNote(note, bodyText)),
    [notes, bodyText],
  )

  const filtered = useMemo(() => locatedList.filter(({ note }) => {
    if (filter === 'open') return !note.resolved
    if (filter === 'all') return true
    return note.category === filter
  }), [locatedList, filter])

  const selRange = getSelectionRange()
  const selQuote = selRange && selRange.end > selRange.start
    ? bodyText.slice(selRange.start, selRange.end).trim().replace(/\s+/g, ' ')
    : ''
  const selPreview = selQuote.length > 60 ? `${selQuote.slice(0, 60)}…` : selQuote

  const submit = async () => {
    const text = draftBody.trim()
    if (!text || status !== 'ready' || busy) return
    const sel = getSelectionRange() ?? { start: 0, end: 0 }
    setBusy(true)
    try {
      const ok = await onAddNote(draftCategory, text, sel)
      if (ok) setDraftBody('')
    } finally {
      setBusy(false)
    }
  }

  const sendToForeshadow = async (note: ChapterNote) => {
    try {
      const rows = await db.getTableRowsFor(projectId, 'foreshadow')
      const code = nextAutoCode('foreshadow', rows)
      const loc = chapterNo > 0 ? `第${chapterNo}章 ${chapterTitle}` : chapterTitle
      await db.saveTableRow({
        id: uid(),
        projectId,
        tabId: 'foreshadow',
        order: rows.length,
        data: {
          '编号': code,
          '伏笔内容': note.body,
          '重要度': '小伏笔',
          '埋设位置': loc,
          '状态': '未回收',
          '备注': note.quote ? `原文：${note.quote}` : '',
        },
      })
      showToast(`已转入《伏笔追踪》（${code}）`, 'success')
    } catch {
      showToast('写入伏笔追踪表失败，请稍后重试', 'error')
    }
  }

  const sendToTicket = async (note: ChapterNote) => {
    const res = await persistCheckResult(
      'editor-notes',
      projectId,
      'ai-review',
      '正文批注',
      [{
        level: '中等',
        title: note.body.slice(0, 40),
        detail: note.body,
        where: note.quote,
      }],
      undefined,
      note.body.slice(0, 60),
      { chapterId, chapterNo, chapterTitle },
    )
    if (res.ok) showToast('已生成优化工单来源报告（可在「检查工具 → 全书优化工单」加载）', 'success')
    else showToast(res.error || '加入工单失败', 'error')
  }

  return (
    <div className="flex-1 min-h-0 flex flex-col">
      {status === 'failed' && (
        <div role="status" className="px-3 py-2 text-11 text-danger border-b border-ink-700/60 flex items-center gap-2">
          <span className="flex-1 min-w-0">{error || '读取批注失败，已停用编辑防止覆盖。'}</span>
          <Button variant="secondary" size="xs" onClick={onRetry}><RefreshCw size={11} className="mr-0.5" />重试</Button>
        </div>
      )}

      <div className="p-2.5 border-b border-ink-700/70 space-y-2 shrink-0">
        <div className="flex items-center gap-1">
          {(['foreshadow', 'revise', 'memo'] as const).map(cat => (
            <button
              key={cat}
              type="button"
              onClick={() => setDraftCategory(cat)}
              className={`px-2 py-0.5 rounded text-11 border transition-colors ${
                draftCategory === cat
                  ? 'border-amber/50 bg-amber/15 text-amber'
                  : 'border-ink-700 text-ink-400 hover:text-ink-200'
              }`}
            >
              {CAT_LABEL[cat]}
            </button>
          ))}
          <span className="ml-auto text-11 text-ink-500">锚定当前选区/光标</span>
        </div>
        {selPreview && (
          <div className="rounded border border-ink-700/70 bg-ink-950/60 px-2 py-1 text-11 text-ink-400 truncate" title={selQuote}>
            将锚定选区：「{selPreview}」
          </div>
        )}
        <div className="flex gap-1.5">
          <input
            value={draftBody}
            onChange={e => setDraftBody(e.target.value)}
            onKeyDown={e => {
              if (e.nativeEvent.isComposing) return
              if (e.key === 'Enter') { e.preventDefault(); void submit() }
            }}
            disabled={status !== 'ready'}
            placeholder="记一句伏笔说明或修改备忘…"
            className="min-w-0 flex-1 rounded border border-ink-700 bg-ink-900 px-2 py-1 text-11 text-ink-100 outline-none focus:border-amber/50 disabled:opacity-50"
          />
          <Button variant="primary" size="xs" disabled={status !== 'ready' || !draftBody.trim() || busy} onClick={() => void submit()}>
            记录
          </Button>
        </div>
        <div className="flex flex-wrap gap-1 pt-0.5">
          {([
            ['open', '未解决'],
            ['foreshadow', '伏笔'],
            ['revise', '修订'],
            ['all', '全部'],
          ] as const).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setFilter(key)}
              className={`px-1.5 py-0.5 rounded text-11 ${
                filter === key ? 'bg-ink-700 text-amber' : 'text-ink-500 hover:text-ink-200'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto p-2.5 space-y-2">
        {status === 'loading' ? (
          <p className="text-11 text-ink-500 px-1">正在读取批注…</p>
        ) : filtered.length === 0 ? (
          <p className="text-11 text-ink-500 px-1">当前筛选下暂无批注。选中正文后点悬浮条「批注」可快速记录。</p>
        ) : filtered.map(({ note, status: locStatus, offset, length }) => (
          <div key={note.id} className={`rounded-lg border p-2 space-y-1.5 text-11 ${
            note.resolved ? 'border-ink-700/50 bg-ink-900/40 opacity-65' : 'border-ink-700 yfe-surface-3'
          }`}>
            <div className="flex items-center gap-1.5">
              <span className="rounded bg-ink-800 px-1.5 py-0.5 text-11 text-amber shrink-0">
                {CAT_LABEL[note.category]}
              </span>
              {locStatus === 'orphaned' ? (
                <span className="text-11 text-danger">原句已改（位置待确认）</span>
              ) : locStatus === 'reanchored' ? (
                <span className="text-11 text-amber">已按上下文重锚定</span>
              ) : null}
              <div className="ml-auto flex items-center gap-1">
                <button type="button" onClick={() => void onToggleResolved(note.id)} disabled={status !== 'ready'}
                  className="p-0.5 text-ink-400 hover:text-success disabled:opacity-40" title={note.resolved ? '标为未解决' : '标为已处理'}>
                  <Check size={12} />
                </button>
                <button type="button" onClick={() => void onDelete(note.id)} disabled={status !== 'ready'}
                  className="p-0.5 text-ink-400 hover:text-danger disabled:opacity-40" title="删除批注">
                  <Trash2 size={12} />
                </button>
              </div>
            </div>
            <div className="text-ink-100 leading-relaxed break-words">{note.body}</div>
            {note.quote && (
              <div className="rounded bg-ink-950/60 px-2 py-1 text-11 text-ink-400 line-clamp-2">
                “{note.quote}”
              </div>
            )}
            <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
              {locStatus !== 'orphaned' ? (
                <Button variant="secondary" size="xs" onClick={() => onLocateOffset(offset, length)}>
                  <LocateFixed size={10} className="mr-0.5" /> 定位
                </Button>
              ) : (
                <Button variant="secondary" size="xs" disabled={status !== 'ready'}
                  title="将此批注重新锚定到当前正文选区/光标处"
                  onClick={() => {
                    const sel = getSelectionRange() ?? { start: 0, end: 0 }
                    void onReanchor(note.id, sel.start, sel.end)
                  }}>
                  重锚定
                </Button>
              )}
              {note.category === 'foreshadow' && (
                <Button variant="secondary" size="xs" onClick={() => void sendToForeshadow(note)}>
                  <GitBranch size={10} className="mr-0.5" /> 转伏笔表
                </Button>
              )}
              {note.category === 'revise' && (
                <Button variant="secondary" size="xs" onClick={() => void sendToTicket(note)}>
                  <ListTodo size={10} className="mr-0.5" /> 送工单
                </Button>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}
