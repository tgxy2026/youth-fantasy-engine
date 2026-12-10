import '@/components/editor/editorMobile.css'
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { foldVh, foldZoomLength } from '@/lib/settings/theme'

import type { Chapter, Volume, ChapterStatus } from '@/lib/types'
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
// 导出模块（zip/EPUB/DOCX 打包器较重）——改为按需动态导入，避免拖入首屏主包
// 排版（含缩进单位设置）收进独立弹窗；缩进纯函数在 lib/indent.ts（有单测）
import { INDENT_UNITS } from '@/lib/editor/indent'
import { useEditorTextFormat, applyControlledInsert } from '@/components/editor/useEditorTextFormat'
import { useEditorMention } from '@/components/editor/useEditorMention'
import { EditorMentionPopup } from '@/components/editor/EditorMentionPopup'
// 3.2.0：中文标点自动配对（原先完全依赖输入法 ⇒ 微信有、搜狗没有，见 punctPair 文件头）
import { planPunctPair, planPunctPairAtCaret, planPunctPairFromClose, planPunctPairFromCloseAtCaret } from '@/lib/editor/punctPair'
import { nextVolumeNo } from '@/lib/outline/freeVolume'
import {
  FolderPlus, Trash2, PenLine,
  Save, ArrowLeft, ArrowRight, Maximize2, Minimize2, PanelRightClose, PanelRightOpen,
  ShieldAlert, History, Search, Lock, AlignLeft,
  GitBranch, Link2, SpellCheck, Feather,
  Command, Highlighter, BookOpen, Users, Wand2,
  Undo2, Redo2, FilePlus2, ChevronDown
} from 'lucide-react'
import HelpPopover from '@/components/common/HelpPopover'
import { showToast } from '@/components/dialogs/dialogs'
import { type VisCtx, EDITOR_ID } from '@/lib/schema'
import { Button } from '@/components/common/Button'
import { LoadingState } from '@/components/common/LoadingState'
import NovelEditorChapterTree from '@/components/editor/NovelEditorChapterTree'
import type { WcpSceneId } from '@/lib/wcp/wcpTypes'
import { NovelEditorCompanionMenu } from '@/components/editor/NovelEditorCompanionMenu'
import { NovelEditorStatusBar } from '@/components/editor/NovelEditorStatusBar'
import { NovelEditorOverlays } from '@/components/editor/NovelEditorOverlays'
import { NovelEditorSummaryBar } from '@/components/editor/NovelEditorSummaryBar'
import { NovelEditorSidePanes } from '@/components/editor/NovelEditorSidePanes'
import { NovelEditorWcpMenu } from '@/components/editor/NovelEditorWcpMenu'

interface Props {
  onStatsChange?: () => void
  onNavigate?: (id: string) => void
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

const STATUS_META: Record<ChapterStatus, { label: string; cls: string }> = {
  '构思': { label: '构思', cls: 'badge-gray' },
  '细纲': { label: '细纲', cls: 'badge-blue' },
  '草稿': { label: '草稿', cls: 'badge-amber' },
  '修改': { label: '修改', cls: 'badge-amber' },
  '完稿': { label: '完稿', cls: 'badge-green' },
  '已发布': { label: '已发布', cls: 'badge-green' },
}
const STATUS_LIST = Object.keys(STATUS_META) as ChapterStatus[]


/** HTML 转义（防止引用名高亮注入）。先探测再替换：绝大多数正文片段不含 <>&，可省掉多次全量 replace */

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

  const {
    // 结构数据（卷 / 章 / 当前章 / 序号）
    isLite, loaded, volumes, chapters, activeId, active, flat, activeIdx, nextChapterNo, chapterSeqs, latestTarget,
    // 章节树交互（改名 / 增删 / 拖拽重排）
    expanded, setExpanded, dragKind, setDragKind, setDragId, overKey, setOverKey, openChapter, submitNamePrompt, removeVolume, removeChapter, restoreSnapshot, applyChapterContent, resetDrag, handleDrop, toggleExcludeNumbering, moveByKeyboard,
    // 正文与保存（diskError/diskPending = 真实落盘状态）
    draftContent, commitContent, onContentChange, updateContent, updateMeta, saving, savedFlash, diskError, diskPending, todayWords, load, storageOwner,
    // 引用名高亮叠层（只走 scanRefHighlight，盒模型与 textarea 对齐）
    highlightHTML, highlightDegraded, referenced, highlightRef, scheduleHighlightSync, refNames,
    // 编辑区 refs 与光标同步
    scrollRef, taRef, mirrorRef, ghostRef, selRef, syncSel, getSelText, syncTypewriter,
    // AI 伴写（ghost 叠层 / 钢笔设置 / 采纳）
    companion, setCompanion, companionLen, setCompanionLen, companionDeAi, setCompanionDeAi, companionStyleNote, setCompanionStyleNote, companionStyleDims, setCompanionStyleDims, companionStyleSpec, setCompanionStyleSpec, ghost, ghostBusy, dismissGhost, onEditorKeyDown, insertAdvice, clearAdvice, openingText,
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
  const [withPunct] = useWordCountWithPunct()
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
    taRef, selRef, indentUnit, pasteNormalize, updateContent, onContentChange,
  })
  const mention = useEditorMention({ enabled: loaded, refNames, taRef, mirrorRef, selRef, onContentChange, chapterId: active?.id ?? null })

  if (!loaded) return <LoadingState />

  /**
   * 编辑器按键总入口：**伴写先挑**（采纳 / 丢弃 / 手动触发，它处理时会 preventDefault），
   * 没被接手的键才轮到缩进。两层靠 `defaultPrevented` 分流，彼此不需要知道对方存在。
   */
  const handleEditorKeyDown = (e: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    onEditorKeyDown(e)
    if (e.defaultPrevented) return
    mention.onKeyDown(e)
    if (e.defaultPrevented) return
    // 输入法选字期间不抢键（中文写作的常态，抢了会打断候选词上屏）
    if (e.nativeEvent.isComposing) return
    if (e.key === 'Tab') {
      e.preventDefault()
      applyIndent(e.shiftKey ? 'out' : 'in')
      return
    }
    if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault()
      insertNewlineWithIndent()
    }
  }

  /** 动作转发 / pane 引用稳定的说明见上方 hook 区（treeActionRef / treePane） */
  const chapterTree = (
        <NovelEditorChapterTree
          pane={treePane}
          projectName={projectName}
          volumes={volumes}
          chapters={chapters}
          expanded={expanded}
          setExpanded={setExpanded}
          overKey={overKey}
          setOverKey={setOverKey}
          dragKind={dragKind}
          setDragKind={setDragKind}
          setDragId={setDragId}
          resetDrag={treeResetDrag}
          handleDrop={treeHandleDrop}
          moveByKeyboard={treeMoveByKeyboard}
          setNamePrompt={setNamePrompt}
          nextChapterNo={nextChapterNo}
          latestTarget={latestTarget}
          activeId={activeId}
          openChapter={treeOpenChapter}
          chapterSeqs={chapterSeqs}
          removeVolume={treeRemoveVolume}
          removeChapter={treeRemoveChapter}
          toggleExcludeNumbering={treeToggleExcludeNumbering}
          runExport={runExport}
          exportOpen={exportOpen}
          setExportOpen={setExportOpen}
          setExportFormatTab={setExportFormatTab}
          setImportOpen={setImportOpen}
        />
  )
  /**
   * 🔴 2026-11-15：伴写从「工具 → 辅助创作」拆成**工具栏独立按钮**，位置在颉文姬右侧。
   *   原因：作者反馈它藏在两层下拉里找不到；且「工具」里的分组也随之只剩
   *   整理与检查 / 版本与检索 / 写作视图 三项。
   *   能力不变：点开仍是 建议长度 / 去 AI 味 / 参考写作规范 / 文风补充 / 总开关。
   */
  const companionTools = (
    <NovelEditorCompanionMenu
      writingReady={writingReady}
      acpWriting={acpWriting}
      ghostBusy={ghostBusy}
      companion={companion}
      setCompanion={setCompanion}
      dismissGhost={dismissGhost}
      companionLen={companionLen}
      setCompanionLen={setCompanionLen}
      companionDeAi={companionDeAi}
      setCompanionDeAi={setCompanionDeAi}
      companionStyleSpec={companionStyleSpec}
      setCompanionStyleSpec={setCompanionStyleSpec}
      companionStyleNote={companionStyleNote}
      companionStyleDims={companionStyleDims}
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
      {!focusMode && !chapterCompact && chapterTree}
      <NovelEditorSidePanes
        chapterCompact={chapterCompact}
        chapterDrawer={chapterDrawer}
        setChapterDrawer={setChapterDrawer}
        chapterTree={chapterTree}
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
            <div className="flex flex-wrap items-center gap-2 px-4 min-h-12 py-1" data-editor-primary>
              {chapterCompact && <Button variant="secondary" size="sm" className="shrink-0"
                title="打开章节目录" onClick={() => setChapterDrawer(true)}><BookOpen size={14} />章节</Button>}
              <div className="flex items-center gap-1">
                <Button variant="ghost" disabled={activeIdx <= 0} onClick={() => openChapter(flat[activeIdx - 1].id)} iconOnly size="sm" className="p-1 disabled:opacity-30 transition-colors shrink-0" title="上一章">
                  <ArrowLeft size={14} />
                </Button>
                <Button variant="ghost"
                  disabled={activeIdx >= flat.length - 1}
                  onClick={() => openChapter(flat[activeIdx + 1].id)}
                  iconOnly size="sm"
                  className="p-1 text-ink-400 hover:text-ink-100 disabled:opacity-30 transition-colors shrink-0"
                  title="下一章"
                >
                  <ArrowRight size={14} />
                </Button>
              </div>
              <input
                value={active.title}
                onChange={e => updateMeta({ title: e.target.value })}
                // 🔴 3.2.2（审计 U2）：这里的标题**视觉上就是输入框本身**，没有 label 可关联 ——
                //    给读屏软件一个准确名称，否则只念"编辑框"。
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
              {/* 保存始终在标题行可见，按钮条件与提交机制沿用原逻辑。 */}
              <Button variant="primary" solid={draftContent !== active.content} size="sm" aria-label="保存正文"
                onClick={() => commitContent()}
                disabled={saving || draftContent === active.content}
                className={`relative rounded-lg transition-all shrink-0
                  ${draftContent !== active.content
                    ? ''
                    : '!bg-ink-800/50 !border-ink-700/60 !text-ink-500 cursor-not-allowed'}`}
                title={diskError ? `尚未写入磁盘：${diskError}` : saving ? '保存中…' : diskPending ? '正在写入…' : draftContent !== active.content ? '保存（Ctrl+S）' : '当前正文无待保存改动'}
              >
                <Save size={14} /> {saving ? '保存中…' : '保存'}
                {draftContent !== active.content && !saving && (
                  <span className="absolute -top-0.5 -right-0.5 w-1.5 h-1.5 rounded-full bg-amber animate-pulse" />
                )}
              </Button>
            </div>
            <div className="flex flex-wrap items-center gap-1 border-t border-ink-700/70 px-4 py-1" data-editor-utilities>
              {/* E1（2.6.2）撤销 / 恢复：直接调 execCommand 驱动**原生撤销栈** —— 与 Ctrl+Z / Ctrl+Y
                  完全同一栈，不另建自绘撤销栈（AI 插入 / 一键排版 / 缩进都走 execCommand('insertText')，
                  天然在栈里）。点击先把焦点还给正文 textarea：execCommand 的作用对象是聚焦的可编辑元素。 */}
              <Button variant="bare" iconOnly size="sm"
                onClick={() => { taRef.current?.focus(); document.execCommand('undo') }}
                className="text-ink-400 hover:text-ink-100 transition-colors shrink-0"
                title="撤销（与 Ctrl+Z 同一撤销栈）"
              >
                <Undo2 size={14} />
              </Button>
              <Button variant="bare" iconOnly size="sm"
                onClick={() => { taRef.current?.focus(); document.execCommand('redo') }}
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
              <Button variant="bare" aria-pressed={showRefs} data-refs-trigger onClick={() => afterSearchSubmit(() => setShowRefs(o => !o))} className={`h-8 px-3 text-12 border shrink-0 ${showRefs ? 'bg-amber/12 text-amber border-amber/30' : 'border-transparent text-ink-300 hover:text-amber hover:bg-ink-800/70'}`} title="本章资料：查看细纲、固定资料与正文引用">
                <Users size={14} /> 本章资料
              </Button>
              {secondaryTools}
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
              <Button variant="bare" aria-pressed={focusMode}
                onClick={() => afterSearchSubmit(() => setFocusMode(!focusMode))}
                className={`h-8 px-3 text-12 border shrink-0 ${focusMode ? 'bg-amber/12 text-amber border-amber/30' : 'border-transparent text-ink-300 hover:text-ink-100 hover:bg-ink-800/70'}`}
                title={focusMode ? '退出专注模式' : '专注模式'}>
                {focusMode ? <Minimize2 size={14} /> : <Maximize2 size={14} />} {focusMode ? '退出专注' : '专注'}
              </Button>
              {/* 工具栏总说明：逐个按钮讲清用途 */}
              <HelpPopover title="工具栏按钮速查" width="27rem" size={14} className="shrink-0">
                {'标题行保留章节导航、标题、状态与保存。\n工具行保留撤销/恢复、颉文姬、AI 伴写、本章资料、设定检索与专注以及 WCP 接力（「本页指引」在左下角侧栏）。其余操作在「工具」中按整理与检查、版本与检索、写作视图分组；都可点击或用键盘进入。\n\n【导航】← →：上一章 / 下一章（切章会先自动保存当前草稿）。\n【标题】中间输入框：改本章标题；右侧下拉：章节状态（构思/细纲/草稿/修改/完稿/已发布），会同步到章节总表与写作面板统计。\n\n【整理与检查】（「工具」菜单第一组）\n· ↶ / ↷：撤销 / 恢复 —— 与 Ctrl+Z / Ctrl+Y 同一个原生撤销栈（AI 插入、一键排版、缩进都可撤销）；点击会把焦点交回正文；\n· 敏感词检测（本章），命中可直接替换；\n· 排版与缩进：可设缩进单位，一键排版默认「保留你已有的缩进」、只清理多余空行与行尾空白（另有「统一为段首缩进」用于整章版面严格对齐）；\n· 校对（本章）：本地错别字直接查；AI 校对分「查错别字与语病」与「查逻辑与设定矛盾」两块，需配置模型或连接 ACP。\n· 伏笔闭环看板 / 连续性校验 / 文风体检（仅完整项目）：查全书伏笔闭环、时间线与设定冲突、本章坏习惯词与省略号。\n\n【AI 与接力】\n· 颉文姬：AI 编辑（校对·文字层/校对·逻辑层/综合诊断/选区改稿/审读/简报/设定补登/章后整理，需配置模型或连接 ACP）；\n· AI 伴写（颉文姬右侧，默认关闭）：停笔会在光标处透出一句浅灰续写建议（Ctrl+Enter 采纳、继续打字 / Esc / 移动光标即忽略、Alt+/ 换一句、Alt+\\ 手动触发，需配置模型或连接 ACP）；\n· WCP 接力：不用 API Key，导出本章续写 / 润色资料包给网页模型或本地 Agent，或粘贴回复 / 扫描 outbox 回流正文与候选。\n\n【导出】（2.8.0 起不在工具行）\n· 全书导出的唯一入口是左侧「章节」栏右上角的「导出」图标：本章 / 全本 TXT / Markdown / EPUB / DOCX / 平台粘贴版 / 按卷 / 按章节逐一导出；其中 DOCX 在弹窗里可选排版预设（字号 / 对齐 / 首行缩进 / 行距 / 字体，或「跟随默认」保持原样），也能一键导出投稿稿件（书名大号居中 + 简介 + 选定章节，简介默认取〈作品信息〉的「正式简介」）。\n\n【资料、版本与检索】\n· 保存：手动保存（Ctrl+S），有未保存的改动时高亮并带呼吸圆点；\n· 本章资料：展开右侧面板查看本章细纲、固定资料与正文引用（可就地跳转）；\n· 时光机 / 回收站（在「工具」菜单）：按时间点回滚或存命名快照 / 恢复误删的卷章；\n· 全文检索（Ctrl/Cmd+K 或「工具」菜单）：搜章节正文 / 角色 / 设定；\n· 搜索替换（在「工具」菜单）：先选模式 —— 「仅搜索」查本章或全书（正文与章名），点结果跳转，不改动任何正文；批量改写再切到「搜索并替换」；\n· 引用名内联高亮 / 前往本章细纲 / 小黑屋强制码字（在「工具」菜单写作视图组）。\n\n【视图】\n· 设定检索：显示 / 隐藏右侧或抽屉设定检索栏；\n· 专注：隐藏目录与检索栏只留正文。'}
              </HelpPopover>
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
              style={showRefs && refsDocked ? { paddingRight: foldZoomLength('26rem') } : undefined}>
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
                {/* 打字机模式测量层（不可见，用于计算光标纵向位置；内容起点与 textarea 严格一致：top-6 + px-6/8，无纵向 padding，否则光标纵向偏移） */}
                <div
                  ref={mirrorRef}
                  aria-hidden
                  className="novel-textarea absolute left-0 right-0 top-6 px-6 md:px-8 border border-transparent pointer-events-none"
                  style={{ visibility: 'hidden', height: 'auto', overflow: 'hidden', fontSize: `${fontSize}px`, lineHeight: 1.9, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}
                />
                {/* v1.3 引用名高亮叠层：与 textarea 内容区完全对齐（top-6/bottom-3 + px-6/8，无纵向 padding）；
                    overflow 必须 hidden（inline 压制），否则会冒出一条不可操作的幽灵滚动条 */}
                {/* 引用名高亮叠层：盒模型必须与 textarea 逐项一致（inset-0 + 同一套 px/pt/pb），否则两图层错位 */}
                {highlightOn && active && (
                  <div
                    ref={highlightRef}
                    aria-hidden
                  className="novel-textarea absolute inset-0 z-0 overflow-hidden pointer-events-none border border-transparent pl-6 md:pl-8 pr-[calc(1.5rem+8px)] md:pr-[calc(2rem+8px)] pt-6"
                  style={{ fontSize: `${fontSize}px`, lineHeight: 1.9, whiteSpace: 'pre-wrap', wordBreak: 'break-word', color: 'rgb(var(--ink-100))', paddingBottom: foldVh('40vh') }}
                    dangerouslySetInnerHTML={{ __html: highlightHTML }}
                  />
                )}
                {/* 2.2.0 AI 伴写 ghost 叠层：与高亮层同层（z-0）、盒模型逐项照抄（inset-0 + 同一套 px/pt/pb +
                    同一字号行高），否则 ghost 文字会与光标位置错位。
                    before / after 两段全透明（真字由上面的 textarea 或高亮层显色），只有建议段着色，
                    因此**只在光标后无正文时显示** —— 否则建议会压到后面的字上糊成一片。 */}
                {companion && ghost && (
                  <div
                    ref={ghostRef}
                    aria-hidden
                    className="novel-textarea absolute inset-0 z-0 overflow-hidden pointer-events-none border border-transparent pl-6 md:pl-8 pr-[calc(1.5rem+8px)] md:pr-[calc(2rem+8px)] pt-6"
                    style={{ fontSize: `${fontSize}px`, lineHeight: 1.9, whiteSpace: 'pre-wrap', wordBreak: 'break-word', paddingBottom: foldVh('40vh') }}
                  >
                    {/* 三段必须分行写：JSX 会吃掉"含换行的空白"，不会插入多余空格而把 ghost 挤偏一个字宽 */}
                    <span style={{ color: 'transparent' }}>{draftContent.slice(0, ghost.at)}</span>
                    <span className="ai-ghost">{ghost.text}</span>
                    <span style={{ color: 'transparent' }}>{draftContent.slice(ghost.at)}</span>
                  </div>
                )}
                {/* textarea 绝对铺满编辑区（inset-0）：滚动条天然贴最外缘（铺满=窗口右缘 / 限宽=文本块右缘），
                    自身 padding（pt-6 pb-[40vh] px-6/8）撑出死区，滚动条落在 padding 里不压文字；全编辑区唯一滚动元素。
                    ⚠️ pb-[40vh] 是「滚过结尾」留白（2.0.1）：末尾留出约四成视口的可滚动空间，写最后一行时能把它
                    推到屏幕中上部，不再被底边压掉半截——即老大反馈的「编辑页面不会自动延展」。
                    高亮叠层必须用同一套 padding，否则两图层内容总高不一致，滚动同步必然错位。 */}
                <textarea
                  ref={taRef}
                  value={draftContent}
                  onChange={e => {
                    const ta = e.currentTarget
                    const next = ta.value
                    const ev = e.nativeEvent as InputEvent
                    // 🔴🔴 3.2.2（2026-10-23 读者反馈修复）：**组合态一律不碰 DOM**。
                    //
                    //    历史：3.2.1 的 T-13 为了修「搜狗/微软拼音打“不补右半边」，放行了组合态里的补标点。
                    //    那个放行是错的 —— 组合期间的 `input` 事件里，`value` 是**未提交的预览串**；
                    //    我们补上 `”` 并把光标移回中间后，输入法提交自己的 `“` 时会插到我们移动后的光标处。
                    //    实测（CDP 模拟输入法）：`“` ⇒ `““”`，再按一下 ⇒ `“““”`，越打越多。
                    //    正解不是"组合态也补"，而是**等提交之后再补**：提交那个 `input` 事件的
                    //    `isComposing` 已经是 false，且 `data` 就是被提交的字符 ⇒ 走下面同一条判据即可。
                    //    （这同时修好了 T-13 想修的问题，且不破坏输入法。）
                    try {
                      if (ev.isComposing) { onContentChange(next); return }
                      // 判据看**这次输入事件自带的 data**，不再用「prev/next 长度差」——
                      // 长度差在组合态下从来对不上，是上一个 bug 的根源。
                      // 先按「左标点 ⇒ 补右」判；不成立再走**右标点兜底**——
                      // 搜狗在 `，` 之后会把引号上屏成 `”`（智能收尾规则），只认左标点就永远不配对。
                      const plan = planPunctPair(next, ta.selectionStart, ev.data)
                        ?? planPunctPairFromClose(next, ta.selectionStart, ev.data)
                      if (!plan) { onContentChange(next); return }
                      applyControlledInsert(ta, plan.value, onContentChange)
                      requestAnimationFrame(() => {
                        const el = taRef.current
                        if (el) el.setSelectionRange(plan.caret, plan.caret)
                      })
                    } finally { mention.onInput(ev.isComposing) }
                  }}
                  onCompositionEnd={e => {
                    // 🔴 3.2.2：组合结束是**另一个合法时机**，必须也补 —— 有些输入法把字留在组合里
                    //    就不再发提交 input 事件（实测 CDP 模拟如此），只靠 onChange 会一直不补。
                    //    与 onChange 那条判据结果相同、且幂等（右侧已有右标点就返回 null）。
                    const ta = e.currentTarget
                    const plan = planPunctPairAtCaret(ta.value, ta.selectionStart)
                      ?? planPunctPairFromCloseAtCaret(ta.value, ta.selectionStart)
                    if (!plan) return
                    applyControlledInsert(ta, plan.value, onContentChange)
                    requestAnimationFrame(() => {
                      const el = taRef.current
                      if (el) el.setSelectionRange(plan.caret, plan.caret)
                    })
                  }}
                  onKeyUp={() => { syncTypewriter(draftContent); syncSel() }}
                  onKeyDown={handleEditorKeyDown}
                  onPaste={handlePaste}
                  onClick={() => { syncTypewriter(draftContent); syncSel() }}
                  onSelect={syncSel}
                  onMouseUp={syncSel}
                  onScroll={scheduleHighlightSync}
                  placeholder="开始写作…（自动保存 · Ctrl+S 立即保存）"
                  className="novel-textarea absolute inset-0 z-10 overflow-y-auto px-6 md:px-8 pt-6"
                  style={{ fontSize: `${fontSize}px`, lineHeight: 1.9, color: highlightOn ? 'transparent' : undefined, caretColor: highlightOn ? 'rgb(var(--amber))' : undefined, paddingBottom: chapterCompact ? '2rem' : foldVh('40vh') }}
                  spellCheck={false}
                />
                {mention.popup && <EditorMentionPopup view={mention.popup} onPick={mention.pick} onHover={mention.hover} />}
              </div>
            </div>

            {highlightDegraded && active && (
              <div role="status" aria-live="polite"
                className="shrink-0 px-6 md:px-8 py-1 text-10 leading-relaxed text-amber/90 bg-amber/5 border-t border-amber/20">
                本章正文已超过 6 万字，引用名高亮与提及扫描已自动暂停（避免长文逐键扫描卡顿）；正文编辑与保存不受影响。
              </div>
            )}

            <NovelEditorStatusBar
              draftContent={draftContent}
              withPunct={withPunct}
              todayWords={todayWords}
              diskError={diskError}
              saving={saving}
              diskPending={diskPending}
              savedFlash={savedFlash}
              showPageWide={showPageWide}
              pageWide={pageWide}
              setPageWide={setPageWide}
              typewriter={typewriter}
              setTypewriter={setTypewriter}
              fontSize={fontSize}
              changeFontSize={changeFontSize}
              chapterId={active.id} taRef={taRef}
            />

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
          <div className="flex-1 flex flex-col items-center justify-center gap-4 text-ink-500">
            <PenLine size={32} className="text-ink-700" />
            <div className="text-sm">选择左侧章节，或新建一卷开始创作</div>
            {volumes.length === 0 && (
              <div className="flex items-center gap-2">
                <Button variant="primary" onClick={() => setNamePrompt({ kind: 'addVol', title: '新建卷', def: `第${nextVolumeNo(volumes)}卷` })} className="transition-colors">
                  <FolderPlus size={14} className="inline mr-1.5" />新建第一卷
                </Button>
                <Button variant="secondary" onClick={() => setNamePrompt({ kind: 'addFreeCh', title: '新建自由章节', def: `第${nextChapterNo}章` })} className="transition-colors">
                  <FilePlus2 size={14} className="inline mr-1.5" />新建自由章节
                </Button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* ============ 功能弹窗 ============ */}
      {modal === 'search' && (
        <GlobalSearch
          chapters={chapters}
          activeChapter={active}
          onOpenChapter={id => openChapter(id)}
          onReplaced={applyChapterContent}
          onClose={() => setModal(null)}
          owner={storageOwner}
        />
      )}
      <NovelEditorOverlays
        modal={modal}
        setModal={setModal}
        active={active}
        draftContent={draftContent}
        updateContent={updateContent}
        restoreSnapshot={restoreSnapshot}
        load={load}
        onStatsChange={onStatsChange}
        isLite={isLite}
        onNavigate={onNavigate}
        openChapter={openChapter}
        locateToEditor={locateToEditor}
        locateReturn={locateReturn}
        indentUnit={indentUnit}
        setIndentUnit={setIndentUnit}
        pasteNormalize={pasteNormalize}
        setPasteNormalize={setPasteNormalize}
        indentGuides={indentGuides}
        setIndentGuides={setIndentGuides}
        replaceAllText={replaceAllText}
        wcpExportOpen={wcpExportOpen}
        setWcpExportOpen={setWcpExportOpen}
        wcpImportOpen={wcpImportOpen}
        setWcpImportOpen={setWcpImportOpen}
        wcpScene={wcpScene}
        wcpSelected={wcpSelected}
        chapterSeqs={chapterSeqs}
        selRef={selRef}
        jieWenJiOpen={jieWenJiOpen}
        setJieWenJiOpen={setJieWenJiOpen}
        openingText={openingText}
        getSelText={getSelText}
        insertAdvice={insertAdvice}
        clearAdvice={clearAdvice}
        pageGuide={pageGuide}
        namePrompt={namePrompt}
        setNamePrompt={setNamePrompt}
        submitNamePrompt={submitNamePrompt}
        styleNotePrompt={styleNotePrompt}
        setStyleNotePrompt={setStyleNotePrompt}
        companionStyleDims={companionStyleDims}
        setCompanionStyleDims={setCompanionStyleDims}
        companionStyleNote={companionStyleNote}
        setCompanionStyleNote={setCompanionStyleNote}
        exportFormatTab={exportFormatTab}
        setExportFormatTab={setExportFormatTab}
        projectName={projectName}
        volumes={volumes}
        chapters={chapters}
        importOpen={importOpen}
        setImportOpen={setImportOpen}
      />
    </div>
  )
}

