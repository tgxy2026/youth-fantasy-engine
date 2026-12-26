import '@/components/editor/editorMobile.css'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { foldVh, foldZoomLength } from '@/lib/settings/theme'

import type { Chapter, Volume } from '@/lib/types'
import { useWordCountWithPunct } from '@/lib/editor/wordCountMode'
import { auxiliaryLeaveGuardDirty, runAuxiliaryLeaveGuards } from '@/lib/editor/leaveBarrier'
import { GlobalSearch } from '@/components/editor/EditorModals'
// 3.3.1 · P7：校对结果的「定位原文」—— 请求通道 + 正文消费 + 返回入口
import { ProofLocateReturnBar } from '@/components/editor/ProofLocateReturnBar'
import { useProofLocateJump } from '@/components/editor/useProofLocateJump'
import { requestProofLocate, type ProofLocateTarget } from '@/components/editor/proofLocateChannel'
// 3.3.1 · P2：首次进入正文页的分步引导
import { usePageGuide } from '@/components/help/usePageGuide'
import { registerSelfGuide } from '@/lib/help/selfGuideRegistry'
import { INDENT_UNITS } from '@/lib/editor/indent'
import { useEditorTextFormat } from '@/components/editor/useEditorTextFormat'
import { useEditorMention } from '@/components/editor/useEditorMention'
import { EditorMentionPopup } from '@/components/editor/EditorMentionPopup'
import { CodeMirrorProseEditor } from '@/components/editor/CodeMirrorProseEditor'
import {
  Trash2, Maximize2, Minimize2, PanelRightClose, PanelRightOpen,
  ShieldAlert, History, Search, Lock, AlignLeft,
  GitBranch, Link2, SpellCheck, Feather,
  Command, Highlighter, BookOpen, Users, Wand2,
  Undo2, Redo2, ChevronDown
} from 'lucide-react'
import HelpPopover from '@/components/common/HelpPopover'
import { confirmDialog, showToast } from '@/components/dialogs/dialogs'
import { type VisCtx, EDITOR_ID } from '@/lib/schema'
import { Button } from '@/components/common/Button'
import { LoadingState } from '@/components/common/LoadingState'
import NovelEditorChapterTree from '@/components/editor/NovelEditorChapterTree'
import EssayPieceList from '@/components/editor/EssayPieceList'
import { writeActivePieceId } from '@/lib/collection/activePiece'
import { realVolumes } from '@/lib/outline/freeVolume'
import type { WcpSceneId } from '@/lib/wcp/wcpTypes'
import { GhostActionBar, NovelEditorCompanionMenu } from '@/components/editor/NovelEditorCompanionMenu'
import { NovelEditorStatusBar } from '@/components/editor/NovelEditorStatusBar'
import { NovelEditorOverlays } from '@/components/editor/NovelEditorOverlays'
import { NovelEditorSummaryBar } from '@/components/editor/NovelEditorSummaryBar'
import { NovelEditorSidePanes } from '@/components/editor/NovelEditorSidePanes'
import { NovelEditorWcpMenu } from '@/components/editor/NovelEditorWcpMenu'
import { NovelEditorPrimaryBar, NovelEditorEmptyState } from '@/components/editor/NovelEditorToolbar'
import { NovelEditorEnhancementSlot } from '@/components/editor/NovelEditorEnhancementSlot'
import { useEditorEnhancements } from '@/components/editor/useEditorEnhancements'
import { AiOriginSummaryPill } from '@/components/common/AiOriginBadge'
import { totalAiSpanChars } from '@/lib/ai/aiOrigin'
import { ChapterBeatsBar } from '@/components/editor/ChapterBeatsBar'
import { EditorSplitReferencePane } from '@/components/editor/EditorSplitReferencePane'
import { ChapterFinishModal } from '@/components/editor/ChapterFinishModal'
import { readChapterFinishMarks } from '@/lib/editor/chapterFinishCheck'
import { countWords } from '@/lib/editor/textStats'
import { wordCountModeOf } from '@/lib/editor/wordCountMode'

interface Props {
  onStatsChange?: () => void
  onNavigate?: (id: string, chapterId?: string, rowId?: string, position?: { offset: number; matchLength?: number; revision?: string }) => void
  /** v1.3：唤起全文检索命令面板 */
  onOpenSearch?: () => void
  projectName?: string
  /** 可见性上下文：自定义项目（未启用相应功能时）隐藏伏笔闭环 / 连续性校验入口，按启用功能集过滤 */
  ctx: VisCtx
  /** 从其他页签（如章节总表）跳转进来时，要直接打开的章节 id */
  openChapterId?: string | null
  openRequestId?: number
  /**
   * 段落级定位（UX05）：跳进来时要落到的正文内字符偏移。
   * 🔴 只对 `openChapterId` 指定的那一章有效；偏移由检索侧按「正文内」算好，不是整章拼接串的偏移。
   */
  openOffset?: { offset: number; matchLength?: number; revision?: string } | null
}

// 状态常量已收口至 NovelEditorToolbar.tsx

import { useNovelEditorModel } from '@/components/editor/useNovelEditorModel'
import { useEditorWorkspaceView } from '@/components/editor/useEditorWorkspaceView'
import { useEditorOpenOffset } from '@/components/editor/useEditorOpenOffset'
import { useMonoTheme } from '@/lib/settings/useMonoTheme'
import ChapterContextPanel from '@/components/editor/ChapterContextPanel'
import * as db from '@/lib/db'

export default function NovelEditor({ onStatsChange, onNavigate, onOpenSearch, projectName = '我的小说', openChapterId, openRequestId, openOffset, ctx = { type: 'full', features: [] } }: Props) {
  // 状态与生命周期全在 model 里；下面同名解构是刻意的 —— JSX 保持原样、零改动。
  const model = useNovelEditorModel({ projectName, ctx, openChapterId, openRequestId, onStatsChange })
  /** 纯黑白主题：正文缩进导向线要去掉 alpha（半透明黑=灰，违背严格二值） */
  const mono = useMonoTheme()
  const [finishOpen, setFinishOpen] = useState(false)

  const {
    // 结构数据（卷 / 章 / 当前章 / 序号）
    isLite, loaded, volumes, chapters, activeId, active, flat, activeIdx, nextChapterNo, chapterSeqs, latestTarget,
    // 章节树交互（改名 / 增删 / 拖拽重排）
    expanded, setExpanded, dragKind, setDragKind, setDragId, overKey, setOverKey, openChapter, submitNamePrompt, removeVolume, removeChapter, restoreSnapshot, applyChapterContent, resetDrag, handleDrop, toggleExcludeNumbering, moveByKeyboard,
    // 正文与保存（diskError/diskPending = 真实落盘状态）
    draftContent, aiSpans: draftAiSpans, clearAiSpans, commitContent, onContentChange, onComposeStateChange, updateContent, updateMeta, hasPendingMeta, flushMetaNow, saving, savedFlash, diskError, diskPending, todayWords, load, storageOwner,
    // 引用名高亮区间（Worker 扫描后直传 CM6）
    refRanges, referenced, refNames,
    // 编辑区 refs 与光标同步
    scrollRef, taRef, selRef, syncSel, getSelText, syncTypewriter,
    // AI 伴写（ghost 叠层 / 钢笔设置 / 采纳）
    companion, setCompanion, companionLen, setCompanionLen, companionDeAi, setCompanionDeAi, companionStyleNote, setCompanionStyleNote, companionStyleDims, setCompanionStyleDims, companionStyleSpec, setCompanionStyleSpec, ghost, ghostBusy, acceptGhost, dismissGhost, refreshGhost, onEditorKeyDown, insertAdvice, clearAdvice, openingText,
    // 摘要（本章摘要 / 批量重算）
    summarizing, genSummary, stopSummary, regenAllSummaries, regenAll, stopRegenAll, regenFailures, summaryRef,
    // 面板与尺寸（专注 / 检索栏 / 字号 / 页宽 / 打字机）
    focusMode, setFocusMode, showSearch, setShowSearch, fontSize, changeFontSize, typewriter, setTypewriter, pageWide, setPageWide, chapterPane, searchPane,
    wrapRef, wrapW, searchPaneW, showPageWide, chapterCompact, searchFits, shortBody, BODY_MIN_H,
    // 本章引用侧栏
    showRefs, setShowRefs, highlightOn, setHighlightOn,
    // 弹窗与抽屉
    modal, setModal, exportOpen, setExportOpen, styleNotePrompt, setStyleNotePrompt, namePrompt, setNamePrompt, jieWenJiOpen, setJieWenJiOpen,
    // C6 导出格式弹窗
    exportFormatTab, setExportFormatTab,
    // 3.0.1 正文批量导入弹窗
    importOpen, setImportOpen,
    // 编辑器缩进（2.4.0 · A5）：缩进单位偏好；缩进动作见下方 onIndentKeyDown / applyIndent
    indentUnit, setIndentUnit, pasteNormalize, setPasteNormalize, indentGuides, setIndentGuides,
    // AI 就绪与导出
    writingReady, acpWriting, runExport,
  } = model

  // UX06 · 正文工作现场：离页/切章时同步捕获，进章后按「内容摘要是否一致」决定要不要恢复光标与位置
  const ownsPosition = useEditorOpenOffset({ enabled: loaded, activeId, openChapterId: openChapterId ?? null,
    offset: openOffset?.offset ?? null, matchLength: openOffset?.matchLength ?? null, taRef, requestId: openRequestId,
    expectedRevision: openOffset?.revision, content: active?.content ?? null })
  useEditorWorkspaceView({ enabled: loaded, activeId, taRef, scrollRef, content: active?.content ?? null, skipRestore: ownsPosition })

  /**
   * 3.7.3 · WCP 就近入口。
   *
   * 🔴 选中片段在**打开弹窗的那一刻**快照：弹窗一开，textarea 失焦，
   *    `getSelText()` 之后可能取不到原文 —— 届时润色包就会静默变成「整章」。
   * 🔴 两个场景共用同一套弹窗；回流弹窗的正文动作按页面能力传入。
   */
  const openWcpExport = (scene: WcpSceneId) => {
    if (scene === 'chapter-polish' && !getSelText()) {
      showToast('没有选中文字：润色包会把整章正文作为待润色文本。', 'info')
    }
    setWcpScene(scene)
    setWcpSelected(getSelText() ?? '')
    setWcpExportOpen(true)
  }
  const openWcpImport = (scene: WcpSceneId) => {
    setWcpScene(scene)
    setWcpImportOpen(true)
  }

  /**
   * 3.3.1 · P7：校对结果的「定位原文」。
   *
   * 🔴 为什么弹窗必须先收起：`setSelectionRange` 与 `scrollTop` 作用在正文 textarea 上，
   *    弹窗盖着它时作者看不见、也拿不到焦点；`useEditorOpenOffset` 里对 `[role="dialog"]`
   *    的守卫就是同一个道理。收起后由 `ProofLocateReturnBar` 提供返回入口，结果仍在任务里。
   */
  const [locateReturn, setLocateReturn] = useState<{ issueKey: number; nonce: number } | null>(null)
  const locateNonce = useRef(0)
  const { prompt: locatePrompt, dismiss: dismissLocatePrompt } = useProofLocateJump({
    chapterId: active?.id ?? null, taRef, onLocated: () => syncSel(),
  })
  const locateToEditor = (target: ProofLocateTarget) => {
    setModal(null)
    // 没有任何正文视图接手时（理论上不会发生：按钮就在编辑器里）如实说明，不假装成功
    if (!requestProofLocate(target)) showToast('当前不在正文页，无法定位原文', 'info')
  }

  /** 3.3.1 · P2：正文页分步引导。本章真的加载出来才算就绪；保存中不自动弹，免得打断落盘判断 */
  const pageGuide = usePageGuide({ tabId: EDITOR_ID, ready: loaded && !!active, busy: saving })
  /**
   * 🔴 2026-11-15：把引导启动函数登记给侧栏「本页指引」。
   *   正文编辑属「页面自托管」页签（要等章节数据就绪），以前只有页头一个按钮，
   *   而左下角同一入口只会写「此页无」—— 两个入口自相矛盾。现在统一走左下角：
   *   页头按钮撤掉，这里只负责把 start 暴露出去。
   *   用 ref 转发，避免 pageGuide.start 每次渲染换引用导致反复注册。
   */
  const guideStartRef = useRef(pageGuide.start)
  guideStartRef.current = pageGuide.start
  useEffect(() => {
    if (!pageGuide.guide) return
    return registerSelfGuide(EDITOR_ID, () => guideStartRef.current())
  }, [pageGuide.guide])

  // 本章资料抽屉打开时暂时收起设定检索列，避免正文和资料区挤成多列；关闭后恢复作者原有检索偏好。
  const [chapterDrawer, setChapterDrawer] = useState(false)
  const [searchDrawer, setSearchDrawer] = useState(false)
  const [dirtySearch, setDirtySearch] = useState<'inline' | 'drawer' | null>(null)
  /** 3.7.3 · WCP 就近接力：导出 / 回流弹窗与「打开时那一刻」的选中片段 */
  const [wcpScene, setWcpScene] = useState<WcpSceneId>('chapter-continue')
  const [wcpExportOpen, setWcpExportOpen] = useState(false)
  const [wcpImportOpen, setWcpImportOpen] = useState(false)
  const [wcpSelected, setWcpSelected] = useState('')
  /**
   * 3.4.0 · B：宽窗「停靠」/ 窄窗「浮层」。
   * 抽屉本身是 fixed 的 24rem；正文列按限宽居中，1440 视口下两者会叠出近百像素。
   * 宽窗时给正文壳让出右侧 26rem（抽屉 24rem + 右侧 0.75rem + 间隙），正文与资料同时可读；
   * 窄窗仍走浮层（正文让出 26rem 就没得写了），但可 Esc / × 收起，工具栏不被遮。
   */
  const refsDocked = wrapW >= 1120
  const searchDraftPending = (origin: 'inline' | 'drawer', pending: boolean) => {
    setDirtySearch(previous => pending ? origin : previous === origin ? null : previous)
  }
  const searchVisible = !focusMode && showSearch && !showRefs && dirtySearch !== 'drawer' && (searchFits || dirtySearch === 'inline')
  const searchAction = useRef(0)
  const afterSearchSubmit = (action: () => void) => {
    const request = ++searchAction.current
    if (!auxiliaryLeaveGuardDirty()) { action(); return }
    void runAuxiliaryLeaveGuards().then(result => {
      if (result.ok && request === searchAction.current) action()
    })
  }

  // 字数口径（#004）：面板与编辑器**共用同一份偏好**（`lib/wordCountMode` 是单一来源）——
  // 在写作面板切了口径，这里立刻跟着变。只影响显示，落库 `wordCount` 不受影响。
  const [withPunct, setWithPunct] = useWordCountWithPunct()
  const [orphanChapters, setOrphanChapters] = useState<Chapter[]>([])
  const [orphanDismissed, setOrphanDismissed] = useState(false)
  useEffect(() => {
    if (!loaded || chapters.length > 0) { setOrphanChapters([]); return }
    let alive = true
    void db.findOrphanChapters().then(list => {
      if (alive) setOrphanChapters(list)
    }).catch(() => { if (alive) setOrphanChapters([]) })
    return () => { alive = false }
  }, [loaded, chapters.length])
  const orphanSummary = useMemo(() => db.summarizeOrphanChapters(orphanChapters), [orphanChapters])

  const handleReattachOrphans = async () => {
    const pid = db.getCurrentProjectId()
    if (!pid || orphanChapters.length === 0) return
    const sample = orphanSummary.sampleTitles.join('、')
    const demoWarn = orphanSummary.looksLikeDemo
      ? '\n\n⚠️ 提醒：这些章节标题匹配内置示范项目《吞天神脉（示范）》，可能是先前删除/重建示范项目后的残留，建议点「清理残留」而非补挂到你的作品中！'
      : ''
    const ok = await confirmDialog({
      title: '补挂未归属的旧章节记录',
      message: `检测到 ${orphanSummary.total} 条未归属现存项目的章节记录（含 ${orphanSummary.nonEmptyCount} 章非空正文；示例：${sample}${orphanSummary.total > 5 ? '…' : ''}）。${demoWarn}\n\n确认将其归属到当前项目「${projectName}」吗？操作仅补写项目归属，不改动正文内容。`,
      confirmText: '确认补挂',
    })
    if (!ok) return
    try {
      const n = await db.reattachOrphanChapters(pid, orphanChapters.map(c => c.id))
      setOrphanChapters([])
      await load()
      showToast(n > 0 ? `已恢复并补挂 ${n} 章到当前项目` : '未发现可补挂的孤儿章节', n > 0 ? 'success' : 'info')
    } catch {
      showToast('补挂失败，原记录未受影响', 'error')
    }
  }

  const handlePurgeOrphans = async () => {
    if (orphanChapters.length === 0) return
    const sample = orphanSummary.sampleTitles.join('、')
    const ok = await confirmDialog({
      title: '清理未归属的残留章节',
      message: `确定永久删除这 ${orphanSummary.total} 条未归属任何现存项目的残留章节？（示例：${sample}${orphanSummary.total > 5 ? '…' : ''}）\n\n仅清理归属失效的孤儿记录，不会影响当前项目或任何现存作品。`,
      confirmText: `清理 ${orphanSummary.total} 条`,
      danger: true,
    })
    if (!ok) return
    try {
      const n = await db.purgeOrphanChapters(orphanChapters.map(c => c.id))
      setOrphanChapters([])
      showToast(n > 0 ? `已清理 ${n} 条残留孤儿章节` : '没有可清理的孤儿章节', 'success')
    } catch {
      showToast('清理失败，原记录未受影响', 'error')
    }
  }
  // 段首缩进参考线的间距：按当前单位换算（全角 ≈ 1em / 半角 ≈ 0.5em / Tab ≈ 2em）
  const indentUnitEm = INDENT_UNITS.find(u => u.id === indentUnit)?.emWidth ?? 2

  /**
   * 章节树是长书里最贵的一棵子树（800 行）：原先它跟着正文 state（每次击键）一起重渲染，
   * 实测一次切章 6 次、敲 10 个字 24 次（dev 含 StrictMode 双调）。
   * 这里把**动作**经 ref 转发成引用稳定的函数，视图本身再用 memo 按数据浅比较 ——
   * 动作调用时永远走最新实现，不会留下旧闭包。
   * ⚠️ 必须放在 `if (!loaded) return` 之前：条件返回后不能再调 hook。
   */
  const treeActionRef = useRef({ openChapter, resetDrag, handleDrop, moveByKeyboard, removeVolume, removeChapter, toggleExcludeNumbering })
  treeActionRef.current = { openChapter, resetDrag, handleDrop, moveByKeyboard, removeVolume, removeChapter, toggleExcludeNumbering }
  const treeOpenChapter = useCallback((id: string) => { treeActionRef.current.openChapter(id); setChapterDrawer(false) }, [])
  const treeResetDrag = useCallback(() => treeActionRef.current.resetDrag(), [])
  const treeHandleDrop = useCallback(() => treeActionRef.current.handleDrop(), [])
  const treeMoveByKeyboard = useCallback(
    (kind: 'vol' | 'ch', id: string, dir: -1 | 1) => treeActionRef.current.moveByKeyboard(kind, id, dir),
    [],
  )
  const treeRemoveVolume = useCallback((v: Volume) => treeActionRef.current.removeVolume(v), [])
  const treeRemoveChapter = useCallback((c: Chapter) => treeActionRef.current.removeChapter(c), [])
  const treeToggleExcludeNumbering = useCallback((c: Chapter) => treeActionRef.current.toggleExcludeNumbering(c), [])
  /** 紧凑模式宽度固定 280；对象引用必须稳定，否则章节树的 memo 每次都失效 */
  const treePane = useMemo(
    () => (chapterCompact ? { ...chapterPane, size: 280 } : chapterPane),
    [chapterCompact, chapterPane],
  )

  const { replaceAllText, applyIndent, insertNewlineWithIndent, handlePaste } = useEditorTextFormat({
    taRef, selRef, indentUnit, pasteNormalize, updateContent,
  })
  const mention = useEditorMention({ enabled: loaded, refNames, taRef, selRef, onContentChange, chapterId: active?.id ?? null })
  const enhancements = useEditorEnhancements({
    loaded, projectId: db.getCurrentProjectId(), activeId, chapters, draftContent, aiSpans: draftAiSpans, withPunct,
    refNames, refRanges, highlightOn, taRef, selRef, onContentChange,
    openChapter: treeOpenChapter, setShowRefs, setShowSearch, setJieWenJiOpen,
    setModal: m => setModal(m), typewriter, setTypewriter, openWcpExport, wrapW, showRefs,
  })

  // 4.1.0 短篇小说合集：打开某章即把「当前篇目」同步到该章所在卷（设定页 / 检索据此过滤）
  const isStoryCollection = ctx.collection === 'short-story'
  const activeVolumeId = active?.volumeId ?? ''
  useEffect(() => {
    if (!isStoryCollection || !activeVolumeId) return
    const pid = db.getCurrentProjectId()
    if (pid) writeActivePieceId(pid, activeVolumeId)
  }, [isStoryCollection, activeVolumeId])

  if (!loaded) return <LoadingState />

  /**
   * 编辑器按键总入口：**伴写先挑**（采纳 / 丢弃 / 手动触发，它处理时会 preventDefault），
   * 没被接手的键才轮到 `@` 补全 / `/` 斜杠命令，然后是快捷键与缩进。
   */
  const handleEditorKeyDown = (e: KeyboardEvent) => {
    onEditorKeyDown(e)
    if (e.defaultPrevented) return
    mention.onKeyDown(e)
    if (e.defaultPrevented) return
    enhancements.slash.onKeyDown(e)
    if (e.defaultPrevented) return
    // 输入法选字期间不抢键（中文写作的常态，抢了会打断候选词上屏）
    if (e.isComposing) return
    if (e.key === 'Escape') {
      if (enhancements.entityPeek) { e.preventDefault(); enhancements.closeEntityPeek(); return }
      if (enhancements.selBar.bar) { e.preventDefault(); enhancements.selBar.close(); return }
      if (enhancements.slash.nameGenOpen) { e.preventDefault(); enhancements.slash.setNameGenOpen(false); return }
    }
    if (e.altKey && !e.ctrlKey && !e.metaKey && e.key.toLowerCase() === 'i') {
      e.preventDefault()
      if (!enhancements.openEntityPeekAt(taRef.current?.selectionStart ?? 0)) {
        showToast('当前光标处未命中已登记的角色或设定词条', 'info')
      }
      return
    }
    if (e.altKey && !e.ctrlKey && !e.metaKey && (e.key === '[' || e.key === ']')) {
      e.preventDefault()
      enhancements.jumpRecent(e.key === '[' ? 1 : -1)
      return
    }
    if (e.key === 'Tab' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault()
      applyIndent(e.shiftKey ? 'out' : 'in')
      return
    }
    if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault()
      insertNewlineWithIndent()
    }
  }

  const bodyPadBottom = chapterCompact ? '2rem' : foldVh('40vh')

  const chapterTree = (
    <NovelEditorChapterTree
      pane={treePane} projectName={projectName} volumes={volumes} chapters={chapters}
      expanded={expanded} setExpanded={setExpanded} overKey={overKey} setOverKey={setOverKey}
      dragKind={dragKind} setDragKind={setDragKind} setDragId={setDragId}
      resetDrag={treeResetDrag} handleDrop={treeHandleDrop} moveByKeyboard={treeMoveByKeyboard}
      setNamePrompt={setNamePrompt} nextChapterNo={nextChapterNo} latestTarget={latestTarget}
      activeId={activeId} openChapter={treeOpenChapter} chapterSeqs={chapterSeqs}
      removeVolume={treeRemoveVolume} removeChapter={treeRemoveChapter}
      toggleExcludeNumbering={treeToggleExcludeNumbering} runExport={runExport}
      exportOpen={exportOpen} setExportOpen={setExportOpen}
      setExportFormatTab={setExportFormatTab} setImportOpen={setImportOpen}
      hideNumbers={isStoryCollection}
      pieceMode={isStoryCollection}
      onProfileSaved={load}
      onBatchMutated={async () => { await load(); onStatsChange?.() }}
    />
  )
  const isEssay = ctx.collection === 'essay'
  const movePiece = async (vol: Volume, dir: -1 | 1) => {
    const list = realVolumes(volumes).slice().sort((a, b) => a.order - b.order)
    const i = list.findIndex(v => v.id === vol.id)
    const j = i + dir
    if (i < 0 || j < 0 || j >= list.length) return
    const next = [...list]
    ;[next[i], next[j]] = [next[j], next[i]]
    try {
      // 只重排 realVolumes（自由卷保持哨兵值不动）
      for (let k = 0; k < next.length; k++) {
        if (next[k].order !== k) await db.saveVolume({ ...next[k], order: k })
      }
      await load()
      window.dispatchEvent(new Event('yfe:volumes-changed'))
    } catch {
      showToast('调整篇目顺序失败，请重试', 'error')
    }
  }
  const essayTree = isEssay ? (
    <EssayPieceList
      pane={treePane}
      projectId={db.getCurrentProjectId()}
      projectName={projectName}
      volumes={volumes}
      chapters={chapters}
      activeChapterId={activeId}
      onOpenChapter={treeOpenChapter}
      onNewPiece={() => setNamePrompt({ kind: 'addPiece', title: '新建篇目', def: '' })}
      onRenamePiece={vol => setNamePrompt({ kind: 'renPiece', title: '重命名篇目', def: vol.title, payload: vol })}
      onDeletePiece={vol => treeRemoveVolume(vol)}
      onMovePiece={(vol, dir) => { void movePiece(vol, dir) }}
      onProfileSaved={load}
      onExport={() => setExportFormatTab('platform')}
    />
  ) : chapterTree
  const companionTools = (
    <NovelEditorCompanionMenu
      writingReady={writingReady} acpWriting={acpWriting} ghostBusy={ghostBusy}
      hasGhost={!!ghost} onAcceptGhost={() => { acceptGhost() }} onRefreshGhost={refreshGhost}
      companion={companion} setCompanion={setCompanion} dismissGhost={dismissGhost}
      companionLen={companionLen} setCompanionLen={setCompanionLen}
      companionDeAi={companionDeAi} setCompanionDeAi={setCompanionDeAi}
      companionStyleSpec={companionStyleSpec} setCompanionStyleSpec={setCompanionStyleSpec}
      companionStyleNote={companionStyleNote} companionStyleDims={companionStyleDims}
      setStyleNotePrompt={setStyleNotePrompt}
    />
  )
  const secondaryTools = (
    <HelpPopover title="编辑工具" triggerTitle="编辑工具" triggerVariant="secondary" triggerClassName="shrink-0 !bg-transparent !border-transparent hover:!bg-ink-800/70 aria-expanded:!bg-ink-800/80 aria-expanded:!border-ink-700 !shadow-none"
      trigger={<>工具 <ChevronDown size={12} /></>} pin focusOnOpen width="22rem">
      {(close: () => void) => <div role="group" aria-label="编辑工具选项" className="space-y-3">
        <div className="space-y-1">
          <h3 className="text-12 font-semibold text-ink-100">整理与检查</h3>
          <Button variant="secondary" size="sm" className="w-full !justify-start" onClick={() => { close(); setModal('format') }}><AlignLeft size={14} /> 排版与缩进</Button>
          <Button variant="secondary" size="sm" className="w-full !justify-start" onClick={() => { close(); setModal('sensitive') }}><ShieldAlert size={14} /> 敏感词检测（本章）</Button>
          <Button variant="secondary" size="sm" className="w-full !justify-start" onClick={() => { close(); setModal('typo') }}><SpellCheck size={14} /> 校对（本章）</Button>
          {!isLite && <>
            <Button variant="secondary" size="sm" className="w-full !justify-start" onClick={() => { close(); setModal('foreshadow') }}><GitBranch size={14} /> 伏笔闭环看板</Button>
            <Button variant="secondary" size="sm" className="w-full !justify-start" onClick={() => { close(); setModal('continuity') }}><Link2 size={14} /> 连续性校验</Button>
            <Button variant="secondary" size="sm" className="w-full !justify-start" onClick={() => { close(); setModal('style') }}><Feather size={14} /> 文风体检（本章）</Button>
          </>}
        </div>
        <div className="space-y-1 border-t border-ink-700 pt-2">
          <h3 className="text-12 font-semibold text-ink-100">版本与检索</h3>
          <Button variant="secondary" size="sm" className="w-full !justify-start" onClick={() => { close(); setModal('history') }}><History size={14} /> 时光机 · 版本历史</Button>
          <Button variant="secondary" size="sm" className="w-full !justify-start" onClick={() => { close(); setModal('trash') }}><Trash2 size={14} /> 回收站</Button>
          <Button variant="secondary" size="sm" className="w-full !justify-start" onClick={() => { close(); onOpenSearch?.() }}><Command size={14} /> 全文检索</Button>
          <Button variant="secondary" size="sm" className="w-full !justify-start" onClick={() => { close(); setModal('search') }}><Search size={14} /> 搜索替换</Button>
        </div>
        <div className="space-y-1 border-t border-ink-700 pt-2">
          <h3 className="text-12 font-semibold text-ink-100">写作视图</h3>
          <Button variant="secondary" size="sm" className="w-full !justify-start" onClick={() => { close(); onNavigate?.('chapter-outline') }}><BookOpen size={14} /> 前往本章细纲</Button>
          <Button variant="secondary" size="sm" aria-pressed={highlightOn} className="w-full !justify-start" onClick={() => { close(); setHighlightOn(value => !value) }}><Highlighter size={14} /> 引用名内联高亮：{highlightOn ? '已开启' : '已关闭'}</Button>
          <Button variant="secondary" size="sm" className="w-full !justify-start" onClick={() => { close(); setModal('lock') }}><Lock size={14} /> 小黑屋 · 强制码字</Button>
        </div>
      </div>}
    </HelpPopover>
  )

  return (
    // 🔴 ref 供「正文列保底」测量容器宽度（检索栏压多少、铺满开关显示与否都按它算）
    <div ref={wrapRef} className="flex h-full page-enter overflow-hidden">
      {!focusMode && !chapterCompact && essayTree}
      <NovelEditorSidePanes
        chapterCompact={chapterCompact}
        chapterDrawer={chapterDrawer}
        setChapterDrawer={setChapterDrawer}
        chapterTree={essayTree}
        searchFits={searchFits}
        searchDrawer={searchDrawer}
        dirtySearch={dirtySearch}
        afterSearchSubmit={afterSearchSubmit}
        setSearchDrawer={setSearchDrawer}
        onNavigate={onNavigate}
        ctx={ctx}
        searchDraftPending={searchDraftPending}
        searchVisible={searchVisible}
        searchPaneW={searchPaneW}
        searchPane={searchPane}
        disableSearch={ctx.collection === 'essay'}
      />

      {/* 右侧 2/3：编辑区 */}
      <div className="flex-1 flex flex-col min-w-0 bg-ink-950/96 relative">
        {chapterCompact && !active && <div className="shrink-0 border-b border-ink-700 p-2">
          <Button variant="secondary" size="sm" onClick={() => setChapterDrawer(true)} title="打开章节目录"><BookOpen size={14} />章节目录</Button>
        </div>}
        {active ? (
          <>
            {/* 标题/状态/保存常驻；次工具按用途收纳，行高随实际内容分配。 */}
            <div className="shrink-0 border-b border-ink-700/70 bg-ink-900/75 backdrop-blur-sm" data-editor-toolbar data-guide="editor-toolbar">
            <NovelEditorPrimaryBar
              chapterCompact={chapterCompact} onOpenChapterDrawer={() => setChapterDrawer(true)}
              flat={flat} activeIdx={activeIdx} active={active}
              draftDirty={draftContent !== active.content} saving={saving}
              diskError={diskError} diskPending={diskPending}
              openChapter={openChapter} updateMeta={updateMeta} commitContent={() => commitContent()}
              recentChapters={enhancements.recentChapters} chapters={chapters} chapterSeqs={chapterSeqs}
              splitOpen={enhancements.splitOpen} onToggleSplit={enhancements.toggleSplit}
            />
            <div className="flex flex-wrap items-center gap-1 border-t border-ink-700/70 px-4 py-1" data-editor-utilities>
              {/* E1（2.6.2）撤销 / 恢复：直接驱动 CM6 原生撤销栈，与 Ctrl+Z / Ctrl+Y 同栈 */}
              <Button variant="bare" iconOnly size="sm"
                onClick={() => { taRef.current?.focus(); taRef.current?.undo() }}
                className="text-ink-400 hover:text-ink-100 transition-colors shrink-0"
                title="撤销（与 Ctrl+Z 同一撤销栈）"
              >
                <Undo2 size={14} />
              </Button>
              <Button variant="bare" iconOnly size="sm"
                onClick={() => { taRef.current?.focus(); taRef.current?.redo() }}
                className="text-ink-400 hover:text-ink-100 transition-colors shrink-0"
                title="恢复（与 Ctrl+Y 同一撤销栈）"
              >
                <Redo2 size={14} />
              </Button>
              <Button variant="bare" aria-pressed={jieWenJiOpen}
                data-guide="jiewenji-entry"
                onClick={() => setJieWenJiOpen(o => !o)}
                className={`h-8 px-3 text-12 border shrink-0 ${jieWenJiOpen ? 'bg-amber/12 text-amber border-amber/30' : 'border-transparent text-ink-300 hover:text-amber hover:bg-ink-800/70'}`}
                title="颉文姬 · AI 编辑：校对 / 综合诊断 / 选区改稿 / 审读 / 写作简报 / 本章设定补登（需配置模型或连接 ACP）"
              >
                <Wand2 size={14} /> 颉文姬
              </Button>
              {companionTools}
              <div className="w-px h-4 bg-ink-700/60 mx-0.5" />
              {/* 3.7.3 · WCP：正文续写 / 片段润色两个就近入口 + 回流。
                  用带文字的 secondary 按钮（不使用幽灵样式），与工具栏其余入口同高。 */}
              <NovelEditorWcpMenu openWcpExport={openWcpExport} openWcpImport={openWcpImport} />
              {ctx.collection !== 'essay' && (
              <Button variant="bare" aria-pressed={showRefs} data-refs-trigger onClick={() => afterSearchSubmit(() => setShowRefs(o => !o))} className={`h-8 px-3 text-12 border shrink-0 ${showRefs ? 'bg-amber/12 text-amber border-amber/30' : 'border-transparent text-ink-300 hover:text-amber hover:bg-ink-800/70'}`} title="本章资料：查看细纲、固定资料与正文引用">
                <Users size={14} /> 本章资料
              </Button>
              )}
              {secondaryTools}
              {ctx.collection !== 'essay' && (
              <Button variant="bare" aria-pressed={searchVisible || searchDrawer}
                onClick={() => afterSearchSubmit(() => {
                  if (showRefs) setShowRefs(false)
                  else if (!searchFits) setSearchDrawer(true)
                  else setShowSearch(!showSearch)
                })}
                className={`h-8 px-3 text-12 border shrink-0 ${searchVisible || searchDrawer ? 'text-ink-100 bg-ink-800/60 border-transparent' : 'border-transparent text-ink-300 hover:text-ink-100 hover:bg-ink-800/70'}`}
                title={showRefs ? '收起本章资料并恢复设定检索栏' : !searchFits ? '打开设定检索' : showSearch ? '隐藏设定检索栏' : '显示设定检索栏'}>
                {/* 🔴 2026-11-15：lucide 的命名与箭头方向相反 —— PanelRightClose 实际画的是「→」，
                    PanelRightOpen 画的是「←」。按作者口径：展开时给「←」（点它收起），隐藏时给「→」（点它展开）。 */}
                {searchVisible ? <PanelRightOpen size={14} /> : <PanelRightClose size={14} />} 设定检索
              </Button>
              )}
              <Button variant="bare" aria-pressed={focusMode}
                onClick={() => afterSearchSubmit(() => setFocusMode(!focusMode))}
                className={`h-8 px-3 text-12 border shrink-0 ${focusMode ? 'bg-amber/12 text-amber border-amber/30' : 'border-transparent text-ink-300 hover:text-ink-100 hover:bg-ink-800/70'}`}
                title={focusMode ? '退出专注布局' : '专注布局：隐藏目录与检索栏，扩大正文区'}>
                {focusMode ? <Minimize2 size={14} /> : <Maximize2 size={14} />} {focusMode ? '退出专注布局' : '专注布局'}
              </Button>
              {/* 工具栏总说明：逐个按钮讲清用途 */}
              <HelpPopover title="工具栏按钮速查" width="27rem" size={14} className="shrink-0">
                {'标题行保留章节导航、标题、状态与保存。\n工具行保留撤销/恢复、颉文姬、AI 伴写、本章资料、设定检索与专注以及 WCP 接力（「本页指引」在左下角侧栏）。其余操作在「工具」中按整理与检查、版本与检索、写作视图分组；都可点击或用键盘进入。\n\n【导航】← →：上一章 / 下一章（切章会先自动保存当前草稿）。\n【标题】中间输入框：改本章标题；右侧下拉：章节状态（构思/细纲/草稿/修改/完稿/已发布），会同步到章节总表与写作面板统计。\n\n【整理与检查】（「工具」菜单第一组）\n· ↶ / ↷：撤销 / 恢复 —— 与 Ctrl+Z / Ctrl+Y 同一个原生撤销栈（AI 插入、一键排版、缩进都可撤销）；点击会把焦点交回正文；\n· 敏感词检测（本章），命中可直接替换；\n· 排版与缩进：可设缩进单位，一键排版默认「保留你已有的缩进」、只清理多余空行与行尾空白（另有「统一为段首缩进」用于整章版面严格对齐）；\n· 校对（本章）：本地错别字直接查；AI 校对分「查错别字与语病」与「查逻辑与设定矛盾」两块，需配置模型或连接 ACP。\n· 伏笔闭环看板 / 连续性校验 / 文风体检（未启用相关功能模块时不显示）：查全书伏笔闭环、时间线与设定冲突、本章坏习惯词与省略号。\n\n【AI 与接力】\n· 颉文姬：AI 编辑（校对·文字层/校对·逻辑层/综合诊断/选区改稿/审读/简报/设定补登/章后整理，需配置模型或连接 ACP）；\n· AI 伴写（颉文姬右侧，默认关闭）：停笔会在光标处透出一句浅灰续写建议（Ctrl+Enter 采纳、继续打字 / Esc / 移动光标即忽略、Alt+/ 换一句、Alt+\\ 手动触发，需配置模型或连接 ACP）；\n· WCP 接力：不用 API Key，导出本章续写 / 润色资料包给网页模型或本地 Agent，或粘贴回复 / 扫描本地接力目录回流正文与候选。\n\n【导出】\n· 全书导出的唯一入口是左侧「章节」栏右上角的「导出」图标：本章 / 全本 TXT / Markdown / EPUB / DOCX / 平台粘贴版 / 按卷 / 按章节逐一导出；其中 DOCX 在弹窗里可选排版预设（字号 / 对齐 / 首行缩进 / 行距 / 字体，或「跟随默认」保持原样），也能一键导出投稿稿件（书名大号居中 + 简介 + 选定章节，简介默认取〈作品信息〉的「正式简介」）。\n\n【资料、版本与检索】\n· 保存：手动保存（Ctrl+S），有未保存的改动时高亮并带呼吸圆点；\n· 本章资料：展开右侧面板查看本章细纲、固定资料与正文引用（可就地跳转）；\n· 时光机 / 回收站（在「工具」菜单）：按时间点回滚或存命名快照 / 恢复误删的卷章；\n· 全文检索（Ctrl/Cmd+K 或「工具」菜单）：搜章节正文 / 角色 / 设定；\n· 搜索替换（在「工具」菜单）：先选模式 —— 「仅搜索」查本章或全书（正文与章名），点结果跳转，不改动任何正文；批量改写再切到「搜索并替换」；\n· 引用名内联高亮 / 前往本章细纲 / 小黑屋强制码字（在「工具」菜单写作视图组）。\n\n【视图】\n· 设定检索：显示 / 隐藏左侧设定检索栏（窄屏下以左侧抽屉打开）；\n· 专注布局：隐藏目录与检索栏只留正文。'}
              </HelpPopover>
              {/* AI 片段汇总胶囊：统一固定在工具栏最右侧 */}
              {draftAiSpans.length > 0 && (
                <AiOriginSummaryPill
                  size="sm"
                  count={draftAiSpans.length}
                  label={`AI 片段 ${totalAiSpanChars(draftAiSpans).toLocaleString()} 字`}
                  title="浅蓝底 + 虚线的正文片段由 AI 生成且尚未手动修改；直接改到那一段，标识会自动移除（不需确认）"
                  onClearAll={() => {
                    void confirmDialog({
                      title: '清除本章全部 AI 片段标识',
                      message: `确定清除本章 ${draftAiSpans.length} 处（共 ${totalAiSpanChars(draftAiSpans).toLocaleString()} 字）的 AI 来源高亮？（正文内容不会改变）`,
                      confirmText: '清除标识',
                    }).then(ok => {
                      if (!ok) return
                      void clearAiSpans()
                      showToast('已清除本章 AI 片段标识', 'success')
                    })
                  }}
                  className="shrink-0 ml-auto"
                />
              )}
            </div>
            </div>

            <NovelEditorSummaryBar
              summaryRef={summaryRef}
              active={active}
              updateMeta={updateMeta}
              summarizing={summarizing}
              stopSummary={stopSummary}
              genSummary={genSummary}
              writingReady={writingReady}
              acpWriting={acpWriting}
              regenAll={regenAll}
              stopRegenAll={stopRegenAll}
              regenAllSummaries={regenAllSummaries}
              regenFailures={regenFailures}
            />

            <ChapterBeatsBar
              open={enhancements.beatsOpen}
              setOpen={enhancements.setBeatsOpen}
              ctrl={enhancements.beatsCtrl}
              writingReady={writingReady}
              onExpandWithAi={enhancements.expandBeatWithAi}
              onExpandWithWcp={enhancements.expandBeatWithWcp}
            />

            {/* 3.3.1 · P7：刚把正文定位到某条校对结果时留下的返回入口（弹窗已为定位收起） */}
            {locatePrompt && (
              <ProofLocateReturnBar
                index={locatePrompt.index}
                total={locatePrompt.total}
                quote={locatePrompt.quote}
                onReturn={() => {
                  const issueKey = locatePrompt.issueKey
                  dismissLocatePrompt()
                  // nonce 让「同一条再次返回」也能重新滚到列表里那一条（依赖不重复就不触发）
                  setLocateReturn({ issueKey, nonce: ++locateNonce.current })
                  setModal('typo')
                }}
                onDismiss={dismissLocatePrompt}
              />
            )}

            {/* 正文：码字区始终填满工具栏与状态栏之间的全部空间，宽高都随窗口自适应。
                🔴 窗口「又窄又矮」（如 1000×640 + 160% 缩放）时工具栏会换行成三排，正文区会被压到
                几十像素且外面 overflow-hidden ⇒ 作者连滚都滚不到。此时改成正文壳可纵向滚动 + 正文保底。 */}
            <div className={`flex-1 min-h-0 flex flex-col ${shortBody ? 'overflow-y-auto' : 'overflow-hidden'}`} ref={scrollRef} data-guide="body-editor"
              style={(showRefs && refsDocked) || (enhancements.splitOpen && enhancements.splitDocked) ? { paddingRight: foldZoomLength('26rem') } : undefined}>
              {/* 页宽：默认铺满窗口；关闭"铺满"时回到舒适阅读宽度（隐藏检索栏/专注模式下更宽） */}
              <div
                className={`${pageWide ? 'w-full' : focusMode || !showSearch || showRefs ? 'max-w-5xl' : 'max-w-3xl'} w-full mx-auto px-6 md:px-8 pt-6 pb-3 relative ${shortBody ? 'shrink-0' : 'flex-1 min-h-0'} flex flex-col overflow-hidden transition-[max-width] duration-300`}
                style={shortBody ? { minHeight: BODY_MIN_H } : undefined}
              >
                {/* 段首缩进参考线（2.4.0 · A5 遗留补全）：极淡竖线标出每级缩进的位置，方便对齐多级缩进。
                    纯视觉辅助 —— pointer-events:none + aria-hidden，不参与任何交互与朗读。
                    垫在最底层（z-0）：正文 textarea 背景透明，线能透出来又不会压住文字。
                    间距按当前缩进单位的视觉宽度换算（INDENT_UNITS.emWidth），与「缩进单位」设置联动。 */}
                {/* 「无缩进」的 emWidth 为 0：0em 的重复渐变是非法值，直接不画参考线 */}
                {indentGuides && active && indentUnitEm > 0 && (
                  <div aria-hidden className="absolute inset-0 z-0 pointer-events-none overflow-hidden px-6 md:px-8 pt-6">
                    <div
                      className="h-full"
                      style={{
                        backgroundImage: mono
                          ? `repeating-linear-gradient(to right, rgb(var(--ink-100)) 0 1px, transparent 1px ${indentUnitEm}em)`
                          : `repeating-linear-gradient(to right, rgb(var(--ink-500) / 0.18) 0 1px, transparent 1px ${indentUnitEm}em)`,
                      }}
                    />
                  </div>
                )}
                <CodeMirrorProseEditor
                  surfaceRef={taRef}
                  chapterKey={active.id}
                  value={draftContent}
                  fontSize={fontSize}
                  paddingBottom={bodyPadBottom}
                  placeholder="开始写作…（自动保存 · Ctrl+S 立即保存 · 输入 / 唤起快捷命令）"
                  ranges={enhancements.decorationRanges}
                  focusDim={enhancements.focusDim}
                  ghost={companion && ghost ? ghost : null}
                  onChange={onContentChange}
                  onKeyDown={handleEditorKeyDown}
                  onPaste={handlePaste}
                  onSelectionChange={() => { syncSel(); enhancements.syncSelSpan() }}
                  onCaretActivity={() => syncTypewriter(draftContent)}
                  onCtrlClickCaret={offset => { enhancements.openEntityPeekAt(offset) }}
                  onPlainClick={() => { if (enhancements.entityPeek) enhancements.closeEntityPeek() }}
                  onAfterInputOrCompose={composing => {
                    onComposeStateChange(composing)
                    mention.onInput(composing)
                    enhancements.slash.onInput(composing)
                    if (enhancements.entityPeek) enhancements.closeEntityPeek()
                  }}
                />
                {mention.popup && <EditorMentionPopup view={mention.popup} onPick={mention.pick} onHover={mention.hover} />}
                <NovelEditorEnhancementSlot
                  writingReady={writingReady}
                  chapterNo={chapterSeqs.get(active.id) ?? 0}
                  chapterId={active.id}
                  selBar={enhancements.selBar.bar}
                  onCloseSelBar={enhancements.selBar.close}
                  onSelectionRewrite={enhancements.triggerSelectionRewrite}
                  onWcpPolish={range => { selRef.current = range; openWcpExport('chapter-polish') }}
                  onReadSelection={enhancements.triggerReadSelection}
                  onAddNoteFromSel={range => { selRef.current = range; enhancements.openContextTab('notes') }}
                  onMoveToScratchpad={enhancements.triggerMoveToScratchpad}
                  entityPeek={enhancements.entityPeek}
                  onOpenRecord={ref => window.dispatchEvent(new CustomEvent('yfe:navigate', { detail: { tabId: ref.tabId, rowId: ref.id } }))}
                  onPinRef={enhancements.pinRefToChapter}
                  onCloseEntityPeek={enhancements.closeEntityPeek}
                  slashPopup={enhancements.slash.popup}
                  onPickSlash={enhancements.slash.pick}
                  onHoverSlash={enhancements.slash.hover}
                  nameGenOpen={enhancements.slash.nameGenOpen}
                  existingEntityNames={enhancements.existingEntityNames}
                  onInsertName={enhancements.slash.insertTextAtCaret}
                  onCloseNameGen={() => enhancements.slash.setNameGenOpen(false)}
                />
              </div>
            </div>

            {companion && ghost && (
              <GhostActionBar busy={ghostBusy} onAccept={() => { acceptGhost() }} onRefresh={refreshGhost} onDismiss={() => dismissGhost()} />
            )}

            <NovelEditorStatusBar
              draftContent={draftContent} withPunct={withPunct} onToggleWithPunct={() => setWithPunct(!withPunct)} todayWords={todayWords}
              diskError={diskError} saving={saving} diskPending={diskPending} savedFlash={savedFlash}
              showPageWide={showPageWide} pageWide={pageWide} setPageWide={setPageWide}
              typewriter={typewriter} setTypewriter={setTypewriter} fontSize={fontSize}
              changeFontSize={changeFontSize} chapterId={active.id} taRef={taRef}
              ttsOpen={enhancements.ttsOpen} setTtsOpen={enhancements.setTtsOpen}
              ttsPlayRequest={enhancements.ttsPlayRequest} manualScrollPaused={enhancements.manualScrollPaused}
              onActiveSegmentChange={enhancements.setTtsActiveSeg} selectedWords={enhancements.selectedWords}
              chapterGoal={enhancements.chapterGoal} onSetChapterGoal={enhancements.setChapterGoalValue}
              wordsPerHour={enhancements.wordsPerHour} sessionNetWords={enhancements.sessionNetWords}
              focusDim={enhancements.focusDim} setFocusDim={enhancements.setFocusDim}
              telemetry={enhancements.telemetry} styleWarnOn={enhancements.styleWarnOn}
              setStyleWarnOn={enhancements.setStyleWarnOn} onLocateRange={enhancements.locateRange}
              onOpenFinishCheck={() => setFinishOpen(true)}
            />

            {finishOpen && (() => {
              const marks = readChapterFinishMarks(db.getCurrentProjectId(), active.id)
              return (
              <ChapterFinishModal
                open={finishOpen}
                onClose={() => setFinishOpen(false)}
                chapterTitle={active.title}
                chapterStatus={active.status}
                isSaved={draftContent === active.content && !diskPending && !hasPendingMeta()}
                saving={saving}
                diskError={diskError}
                wordCount={countWords(draftContent, wordCountModeOf(withPunct))}
                chapterGoal={enhancements.chapterGoal}
                openNotesCount={enhancements.notesCtrl.notes.filter(n => !n.resolved).length}
                proofChecked={Boolean(marks.proofAt)}
                postProcessDone={Boolean(marks.postAt)}
                onSaveNow={() => { void commitContent(draftContent); void flushMetaNow() }}
                onOpenNotes={() => { enhancements.openContextTab('notes') }}
                onOpenProof={() => setModal('typo')}
                onOpenPostProcess={() => enhancements.openJieWenJiPost()}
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
            })()}

            {enhancements.splitOpen && active && (
              <EditorSplitReferencePane
                open={enhancements.splitOpen}
                docked={enhancements.splitDocked}
                projectId={db.getCurrentProjectId()}
                activeId={active.id}
                volumes={volumes}
                chapters={chapters}
                chapterSeqs={chapterSeqs}
                onOpenChapter={treeOpenChapter}
                onClose={() => enhancements.setSplitOpen(false)}
              />
            )}

            {/* A1 本章资料抽屉复用原右侧栏位置；层号走 zLayer，不遮挡弹窗层。 */}
            {showRefs && active && (
              <ChapterContextPanel
                key={`${db.getCurrentProjectId()}:${active.id}`}
                projectId={db.getCurrentProjectId()}
                chapterId={active.id}
                chapterTitle={active.title}
                chapterNo={chapterSeqs.get(active.id) ?? 0}
                bodyText={draftContent}
                referenced={referenced}
                ctx={ctx}
                docked={refsDocked}
                tabRequest={enhancements.contextTabRequest}
                notesCtrl={enhancements.notesCtrl}
                scratchpadCtrl={enhancements.scratchpadCtrl}
                getSelectionRange={() => selRef.current}
                onLocateOffset={(offset, length) => enhancements.locateRange(offset, offset + length)}
                onInsertAtCaret={enhancements.slash.insertTextAtCaret}
                onClose={() => {
                  setShowRefs(false)
                  // 键盘用户收起后焦点回到「本章资料」入口，不被丢到页面顶部
                  requestAnimationFrame(() => document.querySelector<HTMLElement>('[data-refs-trigger]')?.focus())
                }}
                onNavigate={id => onNavigate?.(id)}
                onOpenRecord={ref => window.dispatchEvent(new CustomEvent('yfe:navigate', {
                  detail: { tabId: ref.tabId, rowId: ref.id },
                }))}
              />
            )}
          </>
        ) : (
          <div className="flex-1 min-h-0 flex flex-col">
            {orphanChapters.length > 0 && !orphanDismissed && (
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
                  <Button variant="secondary" size="xs" onClick={() => void handlePurgeOrphans()}>清理残留</Button>
                  <Button variant="secondary" size="xs" onClick={() => void handleReattachOrphans()}>一键补挂到本项目</Button>
                  <Button variant="bare" size="xs" onClick={() => setOrphanDismissed(true)} className="px-1.5 text-amber/75 hover:text-amber">忽略</Button>
                </div>
              </div>
            )}
            {ctx.collection === 'essay' ? (
              <div className="flex-1 flex flex-col items-center justify-center gap-2 px-6 text-center" data-guide="essay-empty">
                <p className="text-13 text-ink-300">在左侧选择一篇篇目开始写，或点右上角「新建篇目」。</p>
                <p className="text-11 text-ink-500">每篇是一篇独立的散文 / 诗歌；写好后点左侧「阅读」预览，或点「导出」按整本 / 所选篇目成集。</p>
              </div>
            ) : (
              <NovelEditorEmptyState
                volumes={volumes}
                nextChapterNo={nextChapterNo}
                pieceMode={isStoryCollection}
                onAddVolume={def => isStoryCollection
                  ? setNamePrompt({ kind: 'addPiece', title: '新建篇目', def })
                  : setNamePrompt({ kind: 'addVol', title: '新建卷', def })}
                onAddFreeChapter={def => setNamePrompt({ kind: 'addFreeCh', title: '新建自由章节', def })}
              />
            )}
          </div>
        )}
      </div>

      {/* ============ 功能弹窗 ============ */}
      {modal === 'search' && (
        <GlobalSearch
          chapters={chapters}
          activeChapter={active}
          onOpenChapter={(id, position) => {
            if (position && onNavigate) onNavigate('editor', id, undefined, position)
            else void openChapter(id)
          }}
          onReplaced={applyChapterContent}
          onClose={() => setModal(null)}
          owner={storageOwner}
        />
      )}
      <NovelEditorOverlays
        modal={modal} setModal={setModal} active={active} draftContent={draftContent}
        updateContent={updateContent} restoreSnapshot={restoreSnapshot} load={load}
        onStatsChange={onStatsChange} isLite={isLite} onNavigate={onNavigate}
        openChapter={openChapter} locateToEditor={locateToEditor} locateReturn={locateReturn}
        indentUnit={indentUnit} setIndentUnit={setIndentUnit} pasteNormalize={pasteNormalize}
        setPasteNormalize={setPasteNormalize} indentGuides={indentGuides} setIndentGuides={setIndentGuides}
        replaceAllText={replaceAllText} wcpExportOpen={wcpExportOpen} setWcpExportOpen={setWcpExportOpen}
        wcpImportOpen={wcpImportOpen} setWcpImportOpen={setWcpImportOpen} wcpScene={wcpScene}
        wcpSelected={wcpSelected} chapterSeqs={chapterSeqs} selRef={selRef}
        jieWenJiOpen={jieWenJiOpen} setJieWenJiOpen={setJieWenJiOpen} hasGhostBar={companion && !!ghost}
        jieWenJiAction={enhancements.jieWenJiAction} openingText={openingText} getSelText={getSelText}
        insertAdvice={insertAdvice} clearAdvice={clearAdvice} pageGuide={pageGuide}
        namePrompt={namePrompt} setNamePrompt={setNamePrompt} submitNamePrompt={submitNamePrompt}
        styleNotePrompt={styleNotePrompt} setStyleNotePrompt={setStyleNotePrompt}
        companionStyleDims={companionStyleDims} setCompanionStyleDims={setCompanionStyleDims}
        companionStyleNote={companionStyleNote} setCompanionStyleNote={setCompanionStyleNote}
        exportFormatTab={exportFormatTab} setExportFormatTab={setExportFormatTab}
        projectName={projectName} volumes={volumes} chapters={chapters}
        importOpen={importOpen} setImportOpen={setImportOpen}
      />
    </div>
  )
}

