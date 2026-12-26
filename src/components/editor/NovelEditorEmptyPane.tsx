import type { Chapter, Volume } from '@/lib/types'
import { Button } from '@/components/common/Button'
import { NovelEditorEmptyState } from '@/components/editor/NovelEditorToolbar'
import { ChapterFinishModal } from '@/components/editor/ChapterFinishModal'
import { readChapterFinishMarks } from '@/lib/editor/chapterFinishCheck'
import { countWords } from '@/lib/editor/textStats'
import { wordCountModeOf } from '@/lib/editor/wordCountMode'
import { showToast } from '@/components/dialogs/dialogs'
import * as db from '@/lib/db'

interface EmptyPaneProps {
  orphanCount: number
  orphanDismissed: boolean
  orphanSummary: {
    looksLikeDemo: boolean
    total: number
    emptyPidCount: number
    danglingPidCount: number
    sampleTitles: string[]
  }
  onPurgeOrphans: () => void
  onReattachOrphans: () => void
  onDismissOrphans: () => void
  isEssay: boolean
  isStoryCollection: boolean
  volumes: Volume[]
  nextChapterNo: number
  onAddVolume: (def: string) => void
  onAddFreeChapter: (def: string) => void
}

/** 编辑器未选中章节时的空态区（含残留孤儿章清理提示条） */
export function NovelEditorEmptyPane({
  orphanCount,
  orphanDismissed,
  orphanSummary,
  onPurgeOrphans,
  onReattachOrphans,
  onDismissOrphans,
  isEssay,
  isStoryCollection,
  volumes,
  nextChapterNo,
  onAddVolume,
  onAddFreeChapter,
}: EmptyPaneProps) {
  return (
    <div className="flex-1 min-h-0 flex flex-col">
      {orphanCount > 0 && !orphanDismissed && (
        <div role="status" className="mx-6 mt-4 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber/35 bg-amber/10 px-3 py-2 text-12 text-amber">
          <div className="min-w-0 flex-1 space-y-0.5">
            <p>
              {orphanSummary.looksLikeDemo
                ? `检测到 ${orphanSummary.total} 条疑似内置示范项目《吞天神脉（示范）》的残留章节（可能因先前删除/重建示范项目中断所致），并非本项目正文。`
                : `检测到 ${orphanSummary.total} 条未归属任何现存项目的章节记录（空归属 ${orphanSummary.emptyPidCount} / 已删项目残留 ${orphanSummary.danglingPidCount}）。`}
            </p>
            <p className="text-11 text-amber/80 truncate">
              示例：{orphanSummary.sampleTitles.join('、')}{orphanSummary.total > 5 ? '…' : ''}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5 shrink-0">
            <Button variant="secondary" size="xs" onClick={onPurgeOrphans}>清理残留</Button>
            <Button variant="secondary" size="xs" onClick={onReattachOrphans}>一键补挂到本项目</Button>
            <Button variant="bare" size="xs" onClick={onDismissOrphans} className="px-1.5 text-amber/75 hover:text-amber">忽略</Button>
          </div>
        </div>
      )}
      {isEssay ? (
        <div className="flex-1 flex flex-col items-center justify-center gap-2 px-6 text-center" data-guide="essay-empty">
          <p className="text-13 text-ink-300">在左侧选择一篇篇目开始写，或点右上角「新建篇目」。</p>
          <p className="text-11 text-ink-500">每篇是一篇独立的散文 / 诗歌；写好后点左侧「阅读」预览，或点「导出」按整本 / 所选篇目成集。</p>
        </div>
      ) : (
        <NovelEditorEmptyState
          volumes={volumes}
          nextChapterNo={nextChapterNo}
          pieceMode={isStoryCollection}
          onAddVolume={onAddVolume}
          onAddFreeChapter={onAddFreeChapter}
        />
      )}
    </div>
  )
}

interface FinishHostProps {
  active: Chapter
  draftContent: string
  withPunct: boolean
  saving: boolean
  diskError: string
  diskPending: boolean
  hasPendingMeta: () => boolean
  chapterGoal: number
  openNotesCount: number
  commitContent: (content?: string) => Promise<{ ok: boolean }>
  flushMetaNow: () => Promise<{ ok: boolean }>
  updateMeta: (patch: Partial<Chapter>) => void
  onClose: () => void
  onOpenNotes: () => void
  onOpenProof: () => void
  onOpenPostProcess: () => void
}

/** 完稿检查清单弹窗包装 */
export function NovelEditorFinishModalHost({
  active,
  draftContent,
  withPunct,
  saving,
  diskError,
  diskPending,
  hasPendingMeta,
  chapterGoal,
  openNotesCount,
  commitContent,
  flushMetaNow,
  updateMeta,
  onClose,
  onOpenNotes,
  onOpenProof,
  onOpenPostProcess,
}: FinishHostProps) {
  const marks = readChapterFinishMarks(db.getCurrentProjectId(), active.id)
  return (
    <ChapterFinishModal
      open
      onClose={onClose}
      chapterTitle={active.title}
      chapterStatus={active.status}
      isSaved={draftContent === active.content && !diskPending && !hasPendingMeta()}
      saving={saving}
      diskError={diskError}
      wordCount={countWords(draftContent, wordCountModeOf(withPunct))}
      chapterGoal={chapterGoal}
      openNotesCount={openNotesCount}
      proofChecked={Boolean(marks.proofAt)}
      postProcessDone={Boolean(marks.postAt)}
      onSaveNow={() => { void commitContent(draftContent); void flushMetaNow() }}
      onOpenNotes={onOpenNotes}
      onOpenProof={onOpenProof}
      onOpenPostProcess={onOpenPostProcess}
      onMarkDone={() => {
        if (active.status === '完稿' || active.status === '已发布') return
        void (async () => {
          const saved = draftContent !== active.content ? await commitContent(draftContent) : { ok: true }
          if (!saved.ok) { showToast('请先解决正文保存失败后再标为完稿', 'error'); return }
          updateMeta({ status: '完稿' })
          void flushMetaNow()
        })()
      }}
    />
  )
}
