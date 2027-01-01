/**
 * 章节内「场景节拍（Scene Beats）」轻量清单栏（3.9.2 · Phase C1）。
 * 默认折叠为单行计数条，位于摘要栏下方；支持从细纲拆入、勾选与交由 AI/WCP 展开。
 */
import { useState } from 'react'
import { ArrowDown, ArrowUp, Check, ChevronDown, ChevronRight, Download, ListChecks, Plus, RefreshCw, Sparkles, Trash2 } from 'lucide-react'
import { Button } from '@/components/common/Button'
import { AI_ASSIST_ONLY_HINT, useAiModePolicy } from '@/lib/ai/aiModePolicy'
import type { SceneBeat } from '@/lib/editor/chapterBeats'

export interface BeatsController {
  status: 'loading' | 'ready' | 'failed'
  error: string
  beats: SceneBeat[]
  retry: () => void
  addBeat: (text: string) => Promise<boolean>
  toggleBeat: (id: string) => Promise<void>
  moveBeat: (id: string, dir: -1 | 1) => Promise<void>
  removeBeat: (id: string) => Promise<void>
  importFromOutline: () => Promise<number>
}

interface Props {
  open: boolean
  setOpen: (v: boolean) => void
  ctrl: BeatsController
  writingReady: boolean
  onExpandWithAi: (beatText: string) => void
  onExpandWithWcp: (beatText: string) => void
}

export function ChapterBeatsBar({ open, setOpen, ctrl, writingReady, onExpandWithAi, onExpandWithWcp }: Props) {
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const assistOnly = useAiModePolicy() === 'assist-only'

  const doneCount = ctrl.beats.filter(b => b.done).length
  const add = async () => {
    const t = draft.trim()
    if (!t || ctrl.status !== 'ready' || busy) return
    setBusy(true)
    try {
      const ok = await ctrl.addBeat(t)
      if (ok) setDraft('')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="shrink-0 border-b border-ink-700/80 bg-ink-900/45 px-4 py-1 text-11">
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => setOpen(!open)}
          aria-expanded={open}
          className="flex items-center gap-1.5 text-ink-400 hover:text-ink-100 transition-colors"
        >
          {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
          <ListChecks size={12} className="text-amber/80" />
          <span>场景节拍</span>
          <span className="text-11 text-ink-500 tabular-nums">
            {ctrl.beats.length > 0 ? `${doneCount}/${ctrl.beats.length} 已完成` : '未添加'}
          </span>
        </button>
        {open && (
          <div className="ml-auto flex items-center gap-1.5">
            <Button
              variant="secondary"
              size="xs"
              disabled={ctrl.status !== 'ready' || busy}
              onClick={async () => {
                setBusy(true)
                try { await ctrl.importFromOutline() } finally { setBusy(false) }
              }}
              title="从本章绑定的细纲按行拆入节拍"
            >
              <Download size={10} className="mr-1" /> 从细纲拆入
            </Button>
          </div>
        )}
      </div>

      {open && (
        <div className="mt-2 pb-1 space-y-2">
          {ctrl.status === 'failed' && (
            <div role="status" className="flex items-center gap-2 text-11 text-danger">
              <span>{ctrl.error || '读取场景节拍失败，已停用修改防止覆盖。'}</span>
              <Button variant="secondary" size="xs" onClick={ctrl.retry}><RefreshCw size={10} className="mr-0.5" />重试</Button>
            </div>
          )}

          {ctrl.beats.length > 0 && (
            <ul className="space-y-1 max-h-40 overflow-y-auto pr-1">
              {ctrl.beats.map((b, idx) => (
                <li key={b.id} className="flex items-center gap-1.5 rounded border border-ink-700/70 bg-ink-950/60 px-2 py-1">
                  <button
                    type="button"
                    disabled={ctrl.status !== 'ready'}
                    onClick={() => void ctrl.toggleBeat(b.id)}
                    aria-pressed={b.done}
                    className={`w-4 h-4 rounded border flex items-center justify-center shrink-0 transition-colors ${
                      b.done ? 'border-success bg-success/20 text-success' : 'border-ink-600 text-transparent hover:border-amber'
                    }`}
                    title={b.done ? '标为未写' : '标为已写完'}
                  >
                    <Check size={10} />
                  </button>
                  <span className={`min-w-0 flex-1 truncate ${b.done ? 'line-through text-ink-500' : 'text-ink-200'}`} title={b.text}>
                    {idx + 1}. {b.text}
                  </span>
                  <div className="flex items-center gap-0.5 shrink-0">
                    <Button
                      variant="bare"
                      size="xs"
                      disabled={assistOnly || !writingReady}
                      onClick={() => onExpandWithAi(b.text)}
                      className="px-1.5 py-0.5 rounded text-11 text-ink-300 hover:bg-ink-800 hover:text-amber disabled:opacity-40"
                      title={assistOnly ? AI_ASSIST_ONLY_HINT : (writingReady ? '带入颉文姬续写面板展开成建议段' : '请先配置模型或连接 ACP')}
                    >
                      <Sparkles size={10} className="mr-0.5" /> 展开
                    </Button>
                    <Button
                      variant="bare"
                      size="xs"
                      onClick={() => onExpandWithWcp(b.text)}
                      className="px-1 py-0.5 rounded text-11 text-ink-400 hover:bg-ink-800 hover:text-amber"
                      title="复制本节拍并打开 WCP 续写导出"
                    >
                      WCP
                    </Button>
                    <button type="button" disabled={idx === 0 || ctrl.status !== 'ready'} onClick={() => void ctrl.moveBeat(b.id, -1)}
                      className="p-0.5 text-ink-500 hover:text-ink-200 disabled:opacity-30" title="上移">
                      <ArrowUp size={11} />
                    </button>
                    <button type="button" disabled={idx === ctrl.beats.length - 1 || ctrl.status !== 'ready'} onClick={() => void ctrl.moveBeat(b.id, 1)}
                      className="p-0.5 text-ink-500 hover:text-ink-200 disabled:opacity-30" title="下移">
                      <ArrowDown size={11} />
                    </button>
                    <button type="button" disabled={ctrl.status !== 'ready'} onClick={() => void ctrl.removeBeat(b.id)}
                      className="p-0.5 text-ink-500 hover:text-danger disabled:opacity-30" title="删除节拍">
                      <Trash2 size={11} />
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}

          <div className="flex items-center gap-1.5">
            <input
              value={draft}
              onChange={e => setDraft(e.target.value)}
              onKeyDown={e => {
                if (e.nativeEvent.isComposing) return
                if (e.key === 'Enter') { e.preventDefault(); void add() }
              }}
              disabled={ctrl.status !== 'ready'}
              placeholder="新增一条场景节拍（例：主角推门发现密信，暗卫突袭）…"
              className="min-w-0 flex-1 rounded border border-ink-700 bg-ink-900 px-2 py-1 text-11 text-ink-100 outline-none focus:border-amber/50 disabled:opacity-50"
            />
            <Button variant="secondary" size="xs" disabled={ctrl.status !== 'ready' || !draft.trim() || busy} onClick={() => void add()}>
              <Plus size={11} className="mr-0.5" /> 添加
            </Button>
          </div>
        </div>
      )}
    </div>
  )
}
