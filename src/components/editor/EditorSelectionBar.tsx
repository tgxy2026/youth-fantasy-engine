/**
 * 正文选区悬浮快捷条（3.9.2 · Phase A4）。
 *
 * `onMouseDown` 阻止默认聚焦转移，保证点击按钮时 `<textarea>` 选区不被清掉。
 */
import { useState } from 'react'
import { Archive, BookmarkPlus, Headphones, MessageSquarePlus, Sparkles, Wand2 } from 'lucide-react'
import { Button } from '@/components/common/Button'
import { AI_ASSIST_ONLY_HINT, useAiModePolicy } from '@/lib/ai/aiModePolicy'
import { Z } from '@/lib/app/zLayer'
import type { SelectionBarState } from '@/components/editor/useEditorSelectionBar'
import SelectionCaptureMenu from '@/components/editor/SelectionCaptureMenu'

export type SelectionRewriteAction = '润色' | '扩写' | '精简' | '去AI味'

interface Props {
  bar: SelectionBarState
  writingReady: boolean
  onRewrite: (action: SelectionRewriteAction, range: { start: number; end: number }) => void
  onWcpPolish: (range: { start: number; end: number }) => void
  onReadSelection: (range: { start: number; end: number }) => void
  onAddNote: (range: { start: number; end: number }) => void
  onMoveToScratchpad: (range: { start: number; end: number }) => void
  /** 当前章 id（供「存为灵感素材 / 参考资料」拼来源） */
  chapterId?: string | null
  onClose: () => void
}

export function EditorSelectionBar({
  bar, writingReady, onRewrite, onWcpPolish, onReadSelection, onAddNote, onMoveToScratchpad, chapterId, onClose,
}: Props) {
  const range = { start: bar.start, end: bar.end }
  const assistOnly = useAiModePolicy() === 'assist-only'
  const rewriteAllowed = writingReady && !assistOnly
  const [captureOpen, setCaptureOpen] = useState(false)
  return (
    <div
      role="toolbar"
      aria-label="选区快捷操作"
      onMouseDown={e => e.preventDefault()}
      className="absolute flex flex-col items-start gap-1"
      style={{ left: bar.left, top: bar.top, zIndex: Z.pagePanel, maxWidth: 'calc(100% - 16px)' }}
    >
      <div className="flex flex-wrap items-center gap-0.5 px-1.5 py-1 rounded-lg border border-ink-600/90 bg-ink-900/95 backdrop-blur-sm shadow-xl text-11">
      <span className="px-1.5 text-11 text-amber font-medium tabular-nums select-none">
        {bar.words} 字
      </span>
      <span className="w-px h-3.5 bg-ink-700 mx-0.5" />
      {(['润色', '扩写', '精简', '去AI味'] as const).map(act => (
        <Button
          key={act}
          variant="bare"
          size="xs"
          disabled={!rewriteAllowed}
          onClick={() => { onRewrite(act, range); onClose() }}
          className="px-1.5 py-0.5 rounded text-ink-200 hover:bg-ink-800 hover:text-amber disabled:opacity-40"
          title={assistOnly ? AI_ASSIST_ONLY_HINT : (writingReady ? `用颉文姬对选中片段做「${act}」` : '请先在「模型设置」配置模型或连接 ACP Agent')}
        >
          {act === '润色' && <Wand2 size={10} className="mr-0.5" />}
          {act === '去AI味' && <Sparkles size={10} className="mr-0.5" />}
          {act}
        </Button>
      ))}
      <span className="w-px h-3.5 bg-ink-700 mx-0.5" />
      <Button
        variant="bare"
        size="xs"
        onClick={() => { onWcpPolish(range); onClose() }}
        className="px-1.5 py-0.5 rounded text-ink-300 hover:bg-ink-800 hover:text-amber"
        title="导出本段 WCP 润色资料包"
      >
        WCP
      </Button>
      <Button
        variant="bare"
        size="xs"
        onClick={() => { onReadSelection(range); onClose() }}
        className="px-1.5 py-0.5 rounded text-ink-300 hover:bg-ink-800 hover:text-amber"
        title="听书朗读选中段落"
      >
        <Headphones size={10} className="mr-0.5" /> 朗读
      </Button>
      <Button
        variant="bare"
        size="xs"
        onClick={() => { onAddNote(range); onClose() }}
        className="px-1.5 py-0.5 rounded text-ink-300 hover:bg-ink-800 hover:text-amber"
        title="为这段正文添加批注或伏笔标记"
      >
        <MessageSquarePlus size={10} className="mr-0.5" /> 批注
      </Button>
      <Button
        variant="bare"
        size="xs"
        onClick={() => { onMoveToScratchpad(range); onClose() }}
        className="px-1.5 py-0.5 rounded text-ink-300 hover:bg-ink-800 hover:text-danger"
        title="剪切选中内容并存入本章废稿暂存匣（支持 Ctrl+Z 撤销）"
      >
        <Archive size={10} className="mr-0.5" /> 废稿
      </Button>
      <span className="w-px h-3.5 bg-ink-700 mx-0.5" />
      <Button
        variant="bare"
        size="xs"
        onClick={() => setCaptureOpen(v => !v)}
        aria-expanded={captureOpen}
        className="px-1.5 py-0.5 rounded text-ink-300 hover:bg-ink-800 hover:text-amber"
        title="把选中片段存为灵感素材或参考资料（不改正文）"
      >
        <BookmarkPlus size={10} className="mr-0.5" /> 存为
      </Button>
      </div>
      {captureOpen && (
        <SelectionCaptureMenu
          text={bar.text}
          chapterId={chapterId}
          onClose={() => setCaptureOpen(false)}
          onDone={() => { setCaptureOpen(false); onClose() }}
        />
      )}
    </div>
  )
}
