/**
 * 本章废稿暂存匣面板（3.9.2 · Phase B4）。
 * 用于临时收容删改留存片段，随时一键插回光标处或复制；不进字数与导出。
 */
import { useState } from 'react'
import { CornerDownLeft, Copy, RefreshCw, Trash2 } from 'lucide-react'
import { Button } from '@/components/common/Button'
import { copyText } from '@/components/dialogs/dialogs'
import type { ScratchpadClip } from '@/lib/editor/chapterScratchpad'

interface Props {
  status: 'loading' | 'ready' | 'failed'
  error: string
  clips: ScratchpadClip[]
  onRetry: () => void
  onAddClip: (text: string) => Promise<boolean>
  onInsertAtCaret: (text: string) => void
  onDeleteClip: (id: string) => Promise<void>
}

export function ChapterScratchpadPane({
  status, error, clips, onRetry, onAddClip, onInsertAtCaret, onDeleteClip,
}: Props) {
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)

  const addManual = async () => {
    const trimmed = draft.trim()
    if (!trimmed || status !== 'ready' || busy) return
    setBusy(true)
    try {
      const ok = await onAddClip(trimmed)
      if (ok) setDraft('')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex-1 min-h-0 flex flex-col">
      {status === 'failed' && (
        <div role="status" className="px-3 py-2 text-10 text-danger border-b border-ink-700/60 flex items-center gap-2">
          <span className="flex-1 min-w-0">{error || '读取废稿箱失败，已停用修改防止覆盖。'}</span>
          <Button variant="secondary" size="xs" onClick={onRetry}><RefreshCw size={11} className="mr-0.5" />重试</Button>
        </div>
      )}

      <div className="p-2.5 border-b border-ink-700/70 space-y-1.5 shrink-0">
        <textarea
          value={draft}
          onChange={e => setDraft(e.target.value)}
          disabled={status !== 'ready'}
          rows={2}
          placeholder="随手暂存一段舍不得删的描写（不进字数统计与导出）…"
          className="w-full rounded border border-ink-700 bg-ink-900 px-2 py-1.5 text-11 text-ink-100 outline-none focus:border-amber/50 resize-none disabled:opacity-50"
        />
        <div className="flex justify-end">
          <Button variant="primary" size="xs" disabled={status !== 'ready' || !draft.trim() || busy} onClick={() => void addManual()}>
            存入废稿箱
          </Button>
        </div>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto p-2.5 space-y-2">
        {status === 'loading' ? (
          <p className="text-11 text-ink-500 px-1">正在读取废稿箱…</p>
        ) : clips.length === 0 ? (
          <p className="text-11 text-ink-500 px-1">本章暂无废稿片段。选中正文后点击悬浮条「废稿」可直接移入此处。</p>
        ) : clips.map(clip => (
          <div key={clip.id} className="rounded-lg border border-ink-700 yfe-surface-3 p-2 space-y-1.5 text-11">
            <div className="text-ink-200 whitespace-pre-wrap break-words leading-relaxed max-h-36 overflow-y-auto">
              {clip.text}
            </div>
            <div className="flex items-center gap-1.5 pt-1 border-t border-ink-700/50">
              <Button variant="secondary" size="xs" onClick={() => onInsertAtCaret(clip.text)} title="插入到当前正文光标处（保留撤销）">
                <CornerDownLeft size={10} className="mr-0.5" /> 插回光标
              </Button>
              <Button variant="secondary" size="xs" onClick={() => void copyText(clip.text, '已复制片段')}>
                <Copy size={10} className="mr-0.5" /> 复制
              </Button>
              <button
                type="button"
                disabled={status !== 'ready'}
                onClick={() => void onDeleteClip(clip.id)}
                className="ml-auto p-1 text-ink-500 hover:text-danger disabled:opacity-40"
                title="移除这条废稿"
              >
                <Trash2 size={12} />
              </button>
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}
