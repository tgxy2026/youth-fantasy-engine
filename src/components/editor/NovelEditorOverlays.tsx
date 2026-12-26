import type { RefObject } from 'react'
import type { Chapter, Volume , AiModeTag } from '@/lib/types'
import type { IndentUnit } from '@/lib/editor/indent'
import type { ProofLocateTarget } from '@/components/editor/proofLocateChannel'
import type { WcpSceneId } from '@/lib/wcp/wcpTypes'
import type { STYLE_DIM_IDS } from '@/lib/tavern/companionStyle'
import type { usePageGuide } from '@/components/help/usePageGuide'
type StyleDimId = (typeof STYLE_DIM_IDS)[number]
import { SensitiveCheck, VersionHistory, TrashBin, FocusLock, ProofreadCheck } from '@/components/editor/EditorModals'
import { ForeshadowBoard, ContinuityCheck, StyleAudit } from '@/components/audit/AuditModals'
import FormatModal from '@/components/dialogs/FormatModal'
import WcpExportModal from '@/components/wcp/WcpExportModal'
import WcpImportModal from '@/components/wcp/WcpImportModal'
import { useWcpInboxOpenRequest } from '@/components/wcp/useWcpInboxWatch'
import JieWenJi from '@/components/jiewenji/JieWenJi'
import type { JieWenJiActionRequest } from '@/components/jiewenji/jieWenJiParts'
import GuideOverlay from '@/components/help/GuideOverlay'
import PromptModal from '@/components/dialogs/PromptModal'
import { CompanionStyleDialog } from '@/components/tavern/CompanionStyleDialog'
import ExportFormatDialog from '@/components/dialogs/ExportFormatDialog'
import ChapterImportDialog from '@/components/editor/ChapterImportDialog'
import { showToast } from '@/components/dialogs/dialogs'
import * as db from '@/lib/db'
import { resyncChapterMasterNumbers } from '@/components/editor/novelEditorHelpers'

export type EditorModalKind =
  | null | 'sensitive' | 'history' | 'trash' | 'search' | 'lock'
  | 'foreshadow' | 'continuity' | 'typo' | 'style' | 'format'

interface Props {
  modal: EditorModalKind
  setModal: (m: EditorModalKind) => void
  active: Chapter | null
  draftContent: string
  updateContent: (c: string, aiInsert?: { start: number; end: number; mode: AiModeTag }) => void
  restoreSnapshot: (chId: string, snapId: string, content: string) => Promise<{ ok: boolean; message: string }>
  load: () => Promise<void>
  onStatsChange?: () => void
  isLite: boolean
  onNavigate?: (id: string) => void
  openChapter: (id: string) => Promise<boolean>
  locateToEditor: (t: ProofLocateTarget) => void
  locateReturn: { issueKey: number; nonce: number } | null
  indentUnit: IndentUnit
  setIndentUnit: (u: IndentUnit) => void
  pasteNormalize: boolean
  setPasteNormalize: (v: boolean) => void
  indentGuides: boolean
  setIndentGuides: (v: boolean) => void
  replaceAllText: (next: string) => void
  wcpExportOpen: boolean
  setWcpExportOpen: (v: boolean) => void
  wcpImportOpen: boolean
  setWcpImportOpen: (v: boolean) => void
  wcpScene: WcpSceneId
  wcpSelected: string
  chapterSeqs: Map<string, number>
  selRef: RefObject<{ start: number; end: number } | null>
  jieWenJiOpen: boolean
  /** 4.1.1：底部伴写操作条可见 → 颉文姬面板底部让出操作条高度 */
  hasGhostBar?: boolean
  setJieWenJiOpen: (v: boolean) => void
  jieWenJiAction?: JieWenJiActionRequest | null
  openingText: string
  getSelText: () => string | null
  insertAdvice: (rewritten: string, sel: { start: number; end: number } | null, mode?: AiModeTag) => void
  clearAdvice: () => void
  pageGuide: ReturnType<typeof usePageGuide>
  namePrompt: { kind: string; title: string; def: string } | null
  setNamePrompt: (v: null) => void
  submitNamePrompt: (v: string) => Promise<void>
  styleNotePrompt: boolean
  setStyleNotePrompt: (v: boolean) => void
  companionStyleDims: StyleDimId[]
  setCompanionStyleDims: (v: StyleDimId[]) => void
  companionStyleNote: string
  setCompanionStyleNote: (v: string) => void
  exportFormatTab: 'platform' | 'markdown' | 'docx' | 'pdf' | null
  setExportFormatTab: (v: 'platform' | 'markdown' | 'docx' | 'pdf' | null) => void
  projectName: string
  volumes: Volume[]
  chapters: Chapter[]
  importOpen: boolean
  setImportOpen: (v: boolean) => void
}

/** 编辑器页内弹窗、抽屉与引导浮层集合 */
export function NovelEditorOverlays(p: Props) {
  const {
    modal, setModal, active, draftContent, updateContent, restoreSnapshot, load, onStatsChange,
    isLite, onNavigate, openChapter, locateToEditor, locateReturn,
    indentUnit, setIndentUnit, pasteNormalize, setPasteNormalize, indentGuides, setIndentGuides, replaceAllText,
    wcpExportOpen, setWcpExportOpen, wcpImportOpen, setWcpImportOpen, wcpScene, wcpSelected, chapterSeqs, selRef,
    jieWenJiOpen, setJieWenJiOpen, hasGhostBar = false, jieWenJiAction, openingText, getSelText, insertAdvice, clearAdvice,
    pageGuide, namePrompt, setNamePrompt, submitNamePrompt,
    styleNotePrompt, setStyleNotePrompt, companionStyleDims, setCompanionStyleDims, companionStyleNote, setCompanionStyleNote,
    exportFormatTab, setExportFormatTab, projectName, volumes, chapters, importOpen, setImportOpen,
  } = p
  useWcpInboxOpenRequest(setWcpImportOpen)

  return (
    <>
      {modal === 'sensitive' && active && (
        <SensitiveCheck content={draftContent} onApply={updateContent} onClose={() => setModal(null)} />
      )}
      {modal === 'history' && active && (
        <VersionHistory projectId={active.projectId} chapterId={active.id} current={draftContent} onRestore={(snapshotId, content) => restoreSnapshot(active.id, snapshotId, content)} onClose={() => setModal(null)} />
      )}
      {modal === 'trash' && (
        <TrashBin
          onChanged={() => {
            void (async () => {
              try {
                const [v, c] = await Promise.all([db.getAllVolumes(), db.getAllChapters()])
                await resyncChapterMasterNumbers(v, c)
              } catch { /* 重排失败不阻断刷新 */ }
              await load()
              onStatsChange?.()
            })()
          }}
          onClose={() => setModal(null)}
        />
      )}
      {modal === 'lock' && active && (
        <FocusLock
          chapter={active}
          initialContent={draftContent}
          onSave={content => updateContent(content)}
          onExit={() => setModal(null)}
        />
      )}
      {modal === 'foreshadow' && !isLite && (
        <ForeshadowBoard onNavigateTab={id => onNavigate?.(id)} onClose={() => setModal(null)} />
      )}
      {modal === 'continuity' && !isLite && (
        <ContinuityCheck
          onNavigateTab={id => onNavigate?.(id)}
          onOpenChapter={id => openChapter(id)}
          onClose={() => setModal(null)}
        />
      )}
      {modal === 'typo' && active && (
        <ProofreadCheck content={draftContent} chapterId={active.id} onApply={updateContent} onClose={() => setModal(null)}
          onLocate={locateToEditor} locateReturn={locateReturn} />
      )}
      {modal === 'style' && active && !isLite && (
        <StyleAudit content={draftContent} chapterId={active.id} onClose={() => setModal(null)} />
      )}
      {modal === 'format' && active && (
        <FormatModal
          content={draftContent}
          unit={indentUnit}
          onUnitChange={setIndentUnit}
          pasteNormalize={pasteNormalize}
          onPasteNormalizeChange={setPasteNormalize}
          indentGuides={indentGuides}
          onIndentGuidesChange={setIndentGuides}
          onApply={replaceAllText}
          onClose={() => setModal(null)}
        />
      )}
      {active && (
        <>
          <WcpExportModal
            open={wcpExportOpen}
            onClose={() => setWcpExportOpen(false)}
            scene={wcpScene}
            chapterId={active.id}
            chapterTitle={active.title}
            chapterNo={chapterSeqs.get(active.id) ?? 0}
            draft={draftContent}
            selectedText={wcpSelected}
            onOpenImport={() => setWcpImportOpen(true)}
          />
          <WcpImportModal
            open={wcpImportOpen}
            onClose={() => setWcpImportOpen(false)}
            scene={wcpScene}
            chapterId={active.id}
            chapterTitle={active.title}
            chapterNo={chapterSeqs.get(active.id) ?? 0}
            content={draftContent}
            onAppendBody={text => {
              const head = draftContent.trimEnd()
              const next = head ? `${head}\n\n${text}` : text
              // WCP 续写回流：标成 WCP 来源的 AI 片段（手动改到即自动去掉）
              updateContent(next, { start: next.length - text.length, end: next.length, mode: 'wcp' })
            }}
            onReplaceBody={text => updateContent(text, { start: 0, end: text.length, mode: 'wcp' })}
            onReplaceSelection={text => {
              const sel = selRef.current
              if (!sel || sel.end <= sel.start) {
                showToast('没有选中片段，无法替换。', 'error')
                return false
              }
              const next = draftContent.slice(0, sel.start) + text + draftContent.slice(sel.end)
              updateContent(next, { start: sel.start, end: sel.start + text.length, mode: 'wcp' })
              return true
            }}
          />
        </>
      )}
      {jieWenJiOpen && active && (
        <JieWenJi
          content={draftContent}
          openingText={openingText}
          focusChapterId={active.id}
          summary={active?.summary ?? ''}
          chapterTitle={active?.title ?? ''}
          actionRequest={jieWenJiAction}
          onClose={() => setJieWenJiOpen(false)}
          getSelectionText={getSelText}
          getSelectionRange={() => selRef.current}
          onApplyAdvice={insertAdvice}
          onClearAdvice={clearAdvice}
          onApplyContent={updateContent}
          hasGhostBar={hasGhostBar}
        />
      )}
      {pageGuide.running && pageGuide.guide && (
        <GuideOverlay
          guide={pageGuide.guide}
          startStep={pageGuide.startStep}
          onClose={pageGuide.close}
          onDisableAuto={pageGuide.disableAuto}
        />
      )}
      <PromptModal
        open={!!namePrompt}
        title={namePrompt?.title ?? ''}
        label={namePrompt ? `请输入${namePrompt.title.replace(/^新建|^修改|^重命名/, '').trim() || '名称'}` : undefined}
        defaultValue={namePrompt?.def ?? ''}
        onSubmit={submitNamePrompt}
        onCancel={() => setNamePrompt(null)}
      />
      <CompanionStyleDialog
        open={styleNotePrompt}
        value={{ dims: companionStyleDims, note: companionStyleNote }}
        onSave={v => {
          const note = v.note.trim()
          setCompanionStyleDims(v.dims)
          setCompanionStyleNote(note)
          try {
            if (note) localStorage.setItem('novel-companion-style', note)
            else localStorage.removeItem('novel-companion-style')
          } catch { /* ignore */ }
          setStyleNotePrompt(false)
          showToast(v.dims.length || note ? '已保存伴写文风补充' : '已清空伴写文风补充', 'success')
        }}
        onClose={() => setStyleNotePrompt(false)}
      />
      <ExportFormatDialog
        open={exportFormatTab !== null}
        onClose={() => setExportFormatTab(null)}
        projectName={projectName}
        volumes={volumes}
        chapters={chapters}
        initialTab={exportFormatTab ?? 'platform'}
      />
      {importOpen && (
        <ChapterImportDialog
          projectName={projectName}
          onDone={() => { void load(); onStatsChange?.() }}
          onClose={() => setImportOpen(false)}
          onNavigate={onNavigate}
        />
      )}
    </>
  )
}
