/**
 * 散文·诗歌合集的左侧「篇目」栏（4.1.0 · Phase 1）。
 *
 * 复用编辑器外壳与阅读/导出能力，只把原「章节树」换成一收一放的篇目列表：
 *   · 一篇 = 一个真卷（Volume）+ 同名正文小节（Chapter），正文即文章；
 *   · 新建 / 改名 / 排序 / 删除篇目；不出现卷、章分层与设定类入口；
 *   · 顶部保留「新建篇目 / 阅读 / 导出」三件事。
 * 🔴 复用：不改正文编辑与保存链路；篇目操作走 `useChapterCrud` 的 doAddPiece / doRenamePiece
 *    / doRenameVolume / removeVolume，排序只改该卷 order 后重载。
 */
import { useState } from 'react'
import ResizeHandle, { type ResizablePane } from '@/components/common/ResizeHandle'
import PieceProfileDialog from '@/components/collection/PieceProfileDialog'
import { Z } from '@/lib/app/zLayer'
import { Button } from '@/components/common/Button'
import ReaderLaunchButton from '@/components/reader/ReaderLaunchButton'
import type { Chapter, Volume } from '@/lib/types'
import { BookMarked, ChevronDown, ChevronUp, FilePlus2, FileText, Pencil, Trash2, Upload } from 'lucide-react'
import { realVolumes } from '@/lib/outline/freeVolume'

interface Props {
  pane: ResizablePane
  projectId: string
  projectName: string
  volumes: Volume[]
  chapters: Chapter[]
  activeChapterId: string | null
  onOpenChapter: (id: string) => void
  onNewPiece: () => void
  onRenamePiece: (vol: Volume) => void
  onDeletePiece: (vol: Volume) => void
  onMovePiece: (vol: Volume, dir: -1 | 1) => void
  onExport: () => void
  /** 篇目档案保存后的刷新（父组件 reload 卷章） */
  onProfileSaved?: () => Promise<void> | void
}

function wordCountOf(chapters: Chapter[], volumeId: string): number {
  let n = 0
  for (const c of chapters) if (c.volumeId === volumeId) n += c.wordCount || 0
  return n
}

function singleChapterOf(chapters: Chapter[], volumeId: string): Chapter | undefined {
  return chapters.filter(c => c.volumeId === volumeId).sort((a, b) => a.order - b.order)[0]
}

export default function EssayPieceList({
  pane, projectId, projectName, volumes, chapters, activeChapterId,
  onOpenChapter, onNewPiece, onRenamePiece, onDeletePiece, onMovePiece, onExport, onProfileSaved,
}: Props) {
  const [profileVol, setProfileVol] = useState<Volume | null>(null)
  const pieces = realVolumes(volumes).sort((a, b) => a.order - b.order)
  return (
    <div
      data-guide="essay-piece-list"
      className="relative shrink-0 border-r border-ink-700/70 bg-ink-900/95 flex flex-col"
      style={{ width: pane.size, minWidth: pane.size }}
    >
      <ResizeHandle pane={pane} label="篇目栏宽度" layer={Z.pageHandle} />
      <div className="flex items-center justify-between gap-1 px-2.5 h-12 border-b border-ink-700/70 shrink-0" data-essay-toolbar>
        <span className="shrink-0 whitespace-nowrap text-12 font-semibold text-ink-200 flex items-center gap-1">
          <BookMarked size={13} className="text-amber" /> 篇目
        </span>
        <div className="flex items-center gap-0.5 shrink-0">
          <Button variant="icon-amber" size="xs" onClick={onNewPiece} title="新建篇目" aria-label="新建篇目">
            <FilePlus2 size={13} />
          </Button>
          <ReaderLaunchButton
            projectId={projectId}
            projectName={projectName}
            initialChapterId={activeChapterId}
            collectionKind="essay"
            mode="icon"
            variant="icon-amber"
            size="xs"
            label="阅读"
          />
          <Button variant="icon-amber" size="xs" onClick={onExport} title="导出文集或选定篇目" aria-label="导出">
            <Upload size={13} />
          </Button>
        </div>
      </div>
      <div className="flex-1 min-h-0 overflow-y-auto py-1.5">
        {pieces.length === 0 && (
          <div className="px-3 py-4 text-11 text-ink-400 leading-relaxed">
            还没有篇目。点右上角「新建篇目」写第一篇文章 —— 每篇是一篇独立散文或诗歌，左边会列出所有篇目。
          </div>
        )}
        {pieces.map((vol, index) => {
          const ch = singleChapterOf(chapters, vol.id)
          const active = !!ch && ch.id === activeChapterId
          const wc = wordCountOf(chapters, vol.id)
          return (
            <div
              key={vol.id}
              className={`group px-2 py-1.5 mx-1 rounded-lg transition-colors ${active ? 'bg-amber/12 border border-amber/25' : 'border border-transparent hover:bg-ink-800/60'}`}
            >
              <div className="flex items-center gap-1 min-w-0">
                <button
                  type="button"
                  onClick={() => ch && onOpenChapter(ch.id)}
                  className={`min-w-0 flex-1 text-left text-12 truncate ${active ? 'text-amber font-medium' : 'text-ink-200 hover:text-ink-50'}`}
                  title={vol.title}
                >
                  {vol.title || '未命名篇目'}
                </button>
              </div>
              <div className="flex items-center gap-1 mt-0.5">
                {vol.pieceStatus && <span className="shrink-0 rounded px-1 text-9 text-amber bg-amber/10">{vol.pieceStatus}</span>}
                <span className="text-10 text-ink-500 ws-num">{wc.toLocaleString()} 字</span>
                <span className="ml-auto flex items-center gap-0.5 opacity-70 group-hover:opacity-100">
                  <Button variant="bare" size="xs" className="!h-5 !px-1" disabled={index === 0}
                    onClick={() => onMovePiece(vol, -1)} title="上移篇目" aria-label="上移篇目">
                    <ChevronUp size={11} />
                  </Button>
                  <Button variant="bare" size="xs" className="!h-5 !px-1" disabled={index === pieces.length - 1}
                    onClick={() => onMovePiece(vol, 1)} title="下移篇目" aria-label="下移篇目">
                    <ChevronDown size={11} />
                  </Button>
                  <Button variant="bare" size="xs" className="!h-5 !px-1" onClick={() => setProfileVol(vol)} title="篇目档案（状态 / 目标字数 / 标签 / 备注）" aria-label="篇目档案">
                    <FileText size={11} />
                  </Button>
                  <Button variant="bare" size="xs" className="!h-5 !px-1" onClick={() => onRenamePiece(vol)} title="重命名篇目" aria-label="重命名篇目">
                    <Pencil size={11} />
                  </Button>
                  <Button variant="bare" size="xs" className="!h-5 !px-1" onClick={() => onDeletePiece(vol)} title="删除篇目" aria-label="删除篇目">
                    <Trash2 size={11} />
                  </Button>
                </span>
              </div>
            </div>
          )
        })}
      </div>
      <div className="shrink-0 border-t border-ink-700/60 px-2.5 py-2 text-10 text-ink-500 leading-relaxed">
        共 {pieces.length} 篇 · {chapters.reduce((n, c) => n + (c.wordCount || 0), 0).toLocaleString()} 字
      </div>
      <PieceProfileDialog
        open={!!profileVol}
        vol={profileVol}
        onClose={() => setProfileVol(null)}
        onSaved={async () => { await onProfileSaved?.() }}
      />
    </div>
  )
}
