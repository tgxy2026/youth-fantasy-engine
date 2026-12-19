/**
 * 正文编辑区内部浮层合集插槽（3.9.2 · 保持 NovelEditor.tsx 轻量）。
 * 统一挂载：选区悬浮快捷条、行内实体速览卡、`/` 斜杠命令面板、离线随手取名浮卡。
 */
import type { RecordRef } from '@/lib/revision/revisionTypes'
import { EditorSelectionBar, type SelectionRewriteAction } from '@/components/editor/EditorSelectionBar'
import type { SelectionBarState } from '@/components/editor/useEditorSelectionBar'
import { EntityPeekPopover, type EntityPeekState } from '@/components/editor/EntityPeekPopover'
import { EditorSlashMenu, OfflineNameGenPopover } from '@/components/editor/EditorSlashMenu'
import type { SlashCommandItem, SlashPopupState } from '@/components/editor/useEditorSlashMenu'

interface Props {
  writingReady: boolean
  chapterNo: number
  chapterId?: string | null
  selBar: SelectionBarState | null
  onCloseSelBar: () => void
  onSelectionRewrite: (action: SelectionRewriteAction, range: { start: number; end: number }) => void
  onWcpPolish: (range: { start: number; end: number }) => void
  onReadSelection: (range: { start: number; end: number }) => void
  onAddNoteFromSel: (range: { start: number; end: number }) => void
  onMoveToScratchpad: (range: { start: number; end: number }) => void
  entityPeek: EntityPeekState | null
  onOpenRecord: (ref: RecordRef) => void
  onPinRef: (ref: RecordRef) => void
  onCloseEntityPeek: () => void
  slashPopup: SlashPopupState | null
  onPickSlash: (item: SlashCommandItem) => void
  onHoverSlash: (idx: number) => void
  nameGenOpen: boolean
  existingEntityNames: ReadonlySet<string>
  onInsertName: (name: string) => void
  onCloseNameGen: () => void
}

export function NovelEditorEnhancementSlot(p: Props) {
  return (
    <>
      {p.selBar && (
        <EditorSelectionBar
          bar={p.selBar}
          writingReady={p.writingReady}
          onRewrite={p.onSelectionRewrite}
          onWcpPolish={p.onWcpPolish}
          onReadSelection={p.onReadSelection}
          onAddNote={p.onAddNoteFromSel}
          onMoveToScratchpad={p.onMoveToScratchpad}
          chapterId={p.chapterId}
          onClose={p.onCloseSelBar}
        />
      )}
      {p.entityPeek && (
        <EntityPeekPopover
          peek={p.entityPeek}
          chapterNo={p.chapterNo}
          onOpenRecord={p.onOpenRecord}
          onPinRef={p.onPinRef}
          onClose={p.onCloseEntityPeek}
        />
      )}
      {p.slashPopup && (
        <EditorSlashMenu
          view={p.slashPopup}
          onPick={p.onPickSlash}
          onHover={p.onHoverSlash}
        />
      )}
      <OfflineNameGenPopover
        open={p.nameGenOpen}
        existingNames={p.existingEntityNames}
        onInsert={p.onInsertName}
        onClose={p.onCloseNameGen}
      />
    </>
  )
}
