import type { ReactNode } from 'react'
import ResizeHandle from '@/components/common/ResizeHandle'
import { Modal } from '@/components/dialogs/Modal'
import SettingSearch from '@/components/settings/SettingSearch'
import { Z } from '@/lib/app/zLayer'
import type { useResizable } from '@/lib/app/useResizable'

import type { VisCtx } from '@/lib/schema'

interface Props {
  chapterCompact: boolean
  chapterDrawer: boolean
  setChapterDrawer: (v: boolean) => void
  chapterTree: ReactNode
  searchFits: boolean
  searchDrawer: boolean
  dirtySearch: null | 'inline' | 'drawer'
  afterSearchSubmit: (action: () => void) => void
  setSearchDrawer: (v: boolean) => void
  onNavigate?: (id: string, chapterId?: string, rowId?: string, position?: { offset: number; matchLength?: number; revision?: string }) => void
  ctx: VisCtx
  searchDraftPending: (origin: 'inline' | 'drawer', pending: boolean) => void
  searchVisible: boolean
  searchPaneW: number
  searchPane: ReturnType<typeof useResizable>
  /** 4.1.0 散文·诗歌合集：不显示设定检索栏 / 抽屉 */
  disableSearch?: boolean
}

/** 编辑器左侧抽屉（章节目录 / 设定检索）与内联设定检索栏 */
export function NovelEditorSidePanes({
  chapterCompact, chapterDrawer, setChapterDrawer, chapterTree,
  searchFits, searchDrawer, dirtySearch, afterSearchSubmit, setSearchDrawer,
  onNavigate, ctx, searchDraftPending, searchVisible, searchPaneW, searchPane, disableSearch = false,
}: Props) {
  if (disableSearch) {
    return (
      <Modal open={chapterCompact && chapterDrawer} onClose={() => setChapterDrawer(false)}
        title="篇目" align="left" width={280} maxHeight="100vh"
        className="!rounded-none" bodyClassName="!p-0 min-h-0 !overflow-hidden flex [&>div]:flex-1">
        {chapterTree}
      </Modal>
    )
  }
  return (
    <>
      <Modal open={chapterCompact && chapterDrawer} onClose={() => setChapterDrawer(false)}
        title="章节目录" align="left" width={280} maxHeight="100vh"
        className="!rounded-none" bodyClassName="!p-0 min-h-0 !overflow-hidden flex [&>div]:flex-1">
        {chapterTree}
      </Modal>
      <Modal open={(!searchFits && searchDrawer) || dirtySearch === 'drawer'} onClose={() => afterSearchSubmit(() => setSearchDrawer(false))}
        title="设定检索" align="left" width={360} maxHeight="100vh"
        className="!rounded-none" bodyClassName="!p-0 min-h-0 !overflow-hidden flex flex-col">
        <SettingSearch
          onNavigate={onNavigate ? (tabId, rowId) => onNavigate(tabId, undefined, rowId) : undefined}
          ctx={ctx}
          onDraftPendingChange={pending => searchDraftPending('drawer', pending)}
        />
      </Modal>
      {searchVisible && (
        <div
          className="relative shrink-0 flex flex-col"
          style={dirtySearch === 'inline' && !searchFits
            ? { width: searchPaneW, minWidth: 0, maxWidth: '100%' }
            : { width: searchPaneW, minWidth: searchPaneW }}
        >
          {searchFits && <ResizeHandle pane={searchPane} label="检索栏宽度" layer={Z.pageHandle} />}
          {!searchFits && <div role="status" className="px-3 py-2 text-11 text-amber">设定尚未提交，暂时保留编辑面板；保存或取消后恢复布局。</div>}
          <SettingSearch
            onNavigate={onNavigate ? (tabId, rowId) => onNavigate(tabId, undefined, rowId) : undefined}
            ctx={ctx}
            onDraftPendingChange={pending => searchDraftPending('inline', pending)}
          />
        </div>
      )}
    </>
  )
}
