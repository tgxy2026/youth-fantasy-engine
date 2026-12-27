/**
 * 正文编辑器顶部主标题行、最近章节快切、分屏开关与无章节空态（3.9.2 · S0-1）。
 */
import { ArrowLeft, ArrowRight, BookOpen, Clock, Columns2, FilePlus2, FolderPlus, PenLine, Save } from 'lucide-react'
import type { Chapter, ChapterStatus, Volume } from '@/lib/types'
import { Button } from '@/components/common/Button'
import HelpPopover from '@/components/common/HelpPopover'
import { nextVolumeTitle } from '@/lib/outline/freeVolume'
import type { RecentChapterEntry } from '@/lib/editor/recentChapters'

const STATUS_META: Record<ChapterStatus, { label: string; cls: string }> = {
  '构思': { label: '构思', cls: 'badge-gray' },
  '细纲': { label: '细纲', cls: 'badge-blue' },
  '草稿': { label: '草稿', cls: 'badge-amber' },
  '修改': { label: '修改', cls: 'badge-amber' },
  '完稿': { label: '完稿', cls: 'badge-green' },
  '已发布': { label: '已发布', cls: 'badge-green' },
}
const STATUS_LIST = Object.keys(STATUS_META) as ChapterStatus[]

interface PrimaryBarProps {
  chapterCompact: boolean
  onOpenChapterDrawer: () => void
  flat: Chapter[]
  activeIdx: number
  active: Chapter
  draftDirty: boolean
  saving: boolean
  diskError: string
  diskPending: boolean
  openChapter: (id: string) => void
  updateMeta: (patch: Partial<Chapter>) => void
  commitContent: () => void
  recentChapters: RecentChapterEntry[]
  chapters: Chapter[]
  chapterSeqs: Map<string, number>
  splitOpen: boolean
  onToggleSplit: () => void
}

export function NovelEditorPrimaryBar({
  chapterCompact, onOpenChapterDrawer, flat, activeIdx, active, draftDirty,
  saving, diskError, diskPending, openChapter, updateMeta, commitContent,
  recentChapters, chapters, chapterSeqs, splitOpen, onToggleSplit,
}: PrimaryBarProps) {
  return (
    <div className="flex flex-wrap items-center gap-2 px-4 min-h-12 py-1" data-editor-primary>
      {chapterCompact && (
        <Button variant="secondary" size="sm" className="shrink-0" title="打开章节目录" onClick={onOpenChapterDrawer}>
          <BookOpen size={14} />章节
        </Button>
      )}
      <div className="flex items-center gap-1">
        <Button variant="ghost" disabled={activeIdx <= 0} onClick={() => openChapter(flat[activeIdx - 1].id)}
          iconOnly size="sm" className="p-1 disabled:opacity-30 transition-colors shrink-0" title="上一章">
          <ArrowLeft size={14} />
        </Button>
        <Button variant="ghost" disabled={activeIdx >= flat.length - 1} onClick={() => openChapter(flat[activeIdx + 1].id)}
          iconOnly size="sm" className="p-1 text-ink-400 hover:text-ink-100 disabled:opacity-30 transition-colors shrink-0" title="下一章">
          <ArrowRight size={14} />
        </Button>
      </div>

      {recentChapters.length > 1 && (
        <HelpPopover
          title="最近章节（Alt+[ / Alt+] 快速往返）"
          width="18rem"
          triggerVariant="bare"
          triggerClassName="h-7 px-1.5 rounded text-11 text-ink-400 hover:text-amber hover:bg-ink-800/70 shrink-0"
          trigger={<span className="flex items-center gap-1"><Clock size={12} />最近</span>}
        >
          {close => (
            <div className="space-y-1 max-h-60 overflow-y-auto">
              {recentChapters.map(entry => {
                const ch = chapters.find(c => c.id === entry.chapterId)
                if (!ch) return null
                const no = chapterSeqs.get(ch.id) ?? 0
                const isCurrent = ch.id === active.id
                return (
                  <button
                    key={ch.id}
                    type="button"
                    disabled={isCurrent}
                    onClick={() => { close(); openChapter(ch.id) }}
                    className={`w-full text-left px-2 py-1.5 rounded text-11 flex items-center gap-1.5 ${
                      isCurrent ? 'bg-amber/15 text-amber cursor-default' : 'text-ink-200 hover:bg-ink-800'
                    }`}
                  >
                    <span className="truncate flex-1">{no > 0 ? `第${no}章 · ` : ''}{ch.title}</span>
                    <span className="text-11 text-ink-500 shrink-0">{ch.wordCount ?? 0}字</span>
                  </button>
                )
              })}
            </div>
          )}
        </HelpPopover>
      )}

      <input
        value={active.title}
        onChange={e => updateMeta({ title: e.target.value })}
        aria-label="章节标题"
        className="!bg-transparent !border-transparent !px-1.5 text-15 font-semibold tracking-tight text-ink-50 flex-1 basis-40 min-w-32 hover:!border-ink-700 focus:!border-amber/50 font-serif"
      />
      <select
        value={active.status}
        onChange={e => updateMeta({ status: e.target.value as ChapterStatus })}
        className="!h-8 min-h-[var(--ui-control-sm,2rem)] !py-0.5 !px-1.5 text-11 shrink-0"
        aria-label="章节状态" title={`章节状态：${active.status}`}
      >
        {STATUS_LIST.map(s => <option key={s} value={s}>{s}</option>)}
      </select>
      <Button variant="bare" aria-pressed={splitOpen} onClick={onToggleSplit}
        className={`h-8 px-2.5 text-11 border shrink-0 rounded-lg ${
          splitOpen ? 'bg-amber/12 text-amber border-amber/30' : 'border-ink-700/70 text-ink-300 hover:text-amber hover:bg-ink-800/70'
        }`}
        title="双栏分屏对照（并排查看上一章、指定章、本章细纲或角色小传）"
      >
        <Columns2 size={13} /> 分屏
      </Button>
      <Button variant="primary" solid={draftDirty} size="sm" aria-label="保存正文"
        onClick={() => commitContent()}
        disabled={saving || !draftDirty}
        className={`relative rounded-lg transition-[background-color,border-color,color] duration-150 shrink-0 ${
          draftDirty ? '' : '!bg-ink-800/50 !border-ink-700/60 !text-ink-500 cursor-not-allowed'
        }`}
        title={diskError ? `尚未写入磁盘：${diskError}` : saving ? '保存中…' : diskPending ? '正在写入…' : draftDirty ? '保存（Ctrl+S）' : '当前正文无待保存改动'}
      >
        <Save size={14} /> {saving ? '保存中…' : '保存'}
        {draftDirty && !saving && (
          <span className="absolute -top-0.5 -right-0.5 w-1.5 h-1.5 rounded-full bg-amber animate-pulse" />
        )}
      </Button>
    </div>
  )
}

export function NovelEditorEmptyState({
  volumes, nextChapterNo, onAddVolume, onAddFreeChapter, pieceMode = false,
}: {
  volumes: Volume[]
  nextChapterNo: number
  onAddVolume: (def: string) => void
  onAddFreeChapter: (def: string) => void
  /** 4.1.0 短篇小说合集：按「篇目 / 小节」口径展示空态 */
  pieceMode?: boolean
}) {
  return (
    <div className="flex-1 flex flex-col items-center justify-center gap-4 text-ink-500">
      <PenLine size={32} className="text-ink-700" />
      <div className="text-sm">{pieceMode ? '选择左侧篇目，或新建篇目开始创作' : '选择左侧章节，或新建一卷开始创作'}</div>
      {volumes.length === 0 && (
        <div className="flex items-center gap-2">
          <Button variant="primary" onClick={() => onAddVolume(nextVolumeTitle(volumes, pieceMode))} className="transition-colors">
            <FolderPlus size={14} className="inline mr-1.5" />{pieceMode ? '新建第一篇目' : '新建第一卷'}
          </Button>
          <Button variant="secondary" onClick={() => onAddFreeChapter(`第${nextChapterNo}章`)} className="transition-colors">
            <FilePlus2 size={14} className="inline mr-1.5" />新建自由章节
          </Button>
        </div>
      )}
    </div>
  )
}
