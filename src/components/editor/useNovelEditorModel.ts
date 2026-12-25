/**
 * 正文编辑器的**状态与生命周期**（从 `NovelEditor.tsx` 拆出来的，2026-09-19；D4-2 二次拆分）。
 *
 * 【为什么这么拆】原文件 1764 行：逻辑 929 行 + 视图 652 行，JSX 直接用到 96 个
 *   组件作用域名字（全组件声明 152 个）。正文编辑器又是全项目最怕回归的地方
 *   （叠层盒模型、光标同步、卸载冲刷草稿都在这儿），所以拆法选**只搬不改**：
 *   把状态 / effect / 动作整体收进来，视图侧同名解构接回去 —— JSX 一个字不动。
 *
 * 【D4-2 二次拆分（2026-09-19）】本文件一度 1132 行，按「不碰 React 的 / 只服务一个功能的 / 其余」
 *   三层切开，同样只搬不改、同名解构接回：
 *   · `novelEditorHelpers.ts`    — 纯函数与常量（含 🔴 `scanRefHighlight`、卷章重排、ghost 阈值）；
 *   · `useNovelEditorHighlight.ts` — 引用名高亮：扫描 + 叠层滚动对齐；
 *   · `useNovelEditorGhost.ts`     — AI 伴写：防抖 / 缓存 / 熔断 / 采纳；
 *   · 本文件保留章节·卷·字数主链路与装配。
 *
 * 🔴 搬动时逐条保住的红线：
 *   · 高亮只走 `scanRefHighlight`（叠层与 textarea 盒模型逐项一致的前提）；
 *   · ghost 在**切章时必须清掉**（否则 Tab 会把上一章的建议插进新章 → 数据事故）；
 *   · 卸载时冲刷未保存草稿（`key={activeId}` 重挂时唯一可靠的落点）；
 *   · 界面缩放生效：量尺寸用 offsetHeight/clientWidth，绝不 getBoundingClientRect。
 */
import { useEffect, useState, useCallback, useRef, useMemo, useLayoutEffect } from 'react'
import type { Volume, Chapter, AiModeTag } from '@/lib/types'
import type { EditorSurface } from '@/lib/editor/editorSurface'
import * as db from '@/lib/db'
import { countWords } from '@/lib/editor/textStats'
import { restoreChapter } from '@/components/editor/restoreChapter'
import { registerEditorDraftFlush, flushEditorDraftNow } from '@/lib/editor/draftFlush'
import { useEditorLeaveBarrier } from '@/components/editor/useEditorLeaveBarrier'
import { useAgentWriteSync } from '@/components/editor/useAgentWriteSync'
import { captureWorkspaceView } from '@/lib/settings/workspaceRuntime'
import { useSaveHotkey } from '@/lib/app/useSaveHotkey'
import { saveFailureMessage } from '@/lib/app/saveFailureHint'

// 导出模块（zip/EPUB/DOCX 打包器较重）——改为按需动态导入，避免拖入首屏主包

import { computeAdviceInsert, computeAdviceClear } from '@/components/editor/adviceBlock'
import { showToast } from '@/components/dialogs/dialogs'
import { type VisCtx } from '@/lib/schema'
import { chapterSeqMap, flattenAll } from '@/lib/outline/chapterSeq'
import { syncChapterMaster } from '@/lib/outline/chapterMaster'
import { useAIReady } from '@/lib/ai/useAIReady'
import { writeSetPref, writeStringPref, usePersistedBool, usePersistedEnum } from '@/lib/settings/uiPrefs'
import { DEFAULT_INDENT_UNIT, INDENT_UNIT_IDS, type IndentUnit } from '@/lib/editor/indent'
import { DESKTOP, getDesktopState, subscribeDesktop } from '@/lib/app/desktop'
import { getPortableState, subscribePortable } from '@/lib/storage/fileBackend'
import { captureOwnedOperation } from '@/lib/storage/ownedOperation'
import { GHOST_CONTEXT_CHARS, orderedChapters, resyncChapterMasterNumbers } from '@/components/editor/novelEditorHelpers'
import { latestChapterTarget } from '@/lib/outline/chapterAppend'
import { useEditorChapterTarget } from '@/components/editor/useEditorChapterTarget'
import { useNovelEditorHighlight } from '@/components/editor/useNovelEditorHighlight'
import { useNovelEditorGhost } from '@/components/editor/useNovelEditorGhost'
import { useEditorAiOrigin } from '@/components/editor/useEditorAiOrigin'
import { useAcpWriting } from '@/lib/agentHost/useAcpWriting'
import { useManualSummary } from '@/components/editor/useManualSummary'
import { useEditorLayout } from '@/components/editor/useEditorLayout'
import { useEditorAiNoteQueue } from '@/components/editor/useEditorAiNoteQueue'
import { useEditorSummaryRegen } from '@/components/editor/useEditorSummaryRegen'
import { useEditorDragDrop } from '@/components/editor/useEditorDragDrop'
import { useEditorVolumesLoad } from '@/components/editor/useEditorVolumesLoad'
import { useEditorPromptOps } from '@/components/editor/useEditorPromptOps'

type Args = {
  /** 项目名（导出文件名 / 提示词里用） */
  projectName: string
  /** 可见性上下文：lite 形态与跨表引用范围 */
  ctx: VisCtx
  /** 顶层要求打开的章（跨页签跳转带下来） */
  openChapterId?: string | null
  openRequestId?: number
  /** 字数变化上报 */
  onStatsChange?: () => void
}

export function useNovelEditorModel({ ctx, openChapterId, openRequestId, onStatsChange }: Args) {
  const isLite = ctx.type !== 'full'
  const [volumes, setVolumes] = useState<Volume[]>([])
  const [chapters, setChapters] = useState<Chapter[]>([])
  const [activeId, setActiveId] = useState<string | null>(null)
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  // ---- 卷展开/折叠态的持久化 ----
  const expandedRef = useRef<Set<string>>(new Set())
  const volumesRef = useRef<Volume[]>([])
  volumesRef.current = volumes
  const seenVolIdsRef = useRef<Set<string> | null>(null)
  const projectId = db.getCurrentProjectId()
  const [storageOwner] = useState(() => captureOwnedOperation(projectId))
  const collapsedPrefKey = `editor-vol-collapsed:${projectId}`
  const lastChapterPrefKey = `editor-last-chapter:${projectId}`
  const persistCollapsed = useCallback((next: Set<string>, allVolIds: string[]) => {
    writeSetPref(collapsedPrefKey, allVolIds.filter(id => !next.has(id)))
  }, [collapsedPrefKey])
  const setExpandedPersist = useCallback((action: Set<string> | ((prev: Set<string>) => Set<string>)) => {
    const next = typeof action === 'function' ? action(expandedRef.current) : action
    expandedRef.current = next
    setExpanded(next)
    persistCollapsed(next, volumesRef.current.map(v => v.id))
  }, [persistCollapsed])
  const [savedFlash, setSavedFlash] = useState(false)
  const [diskError, setDiskError] = useState('')
  const [diskPending, setDiskPending] = useState(false)
  useEffect(() => {
    const sync = () => {
      if (DESKTOP) {
        const s = getDesktopState()
        setDiskError(s.lastError || (s.writeLocked ? s.writeLockReason : ''))
        setDiskPending(s.dirty || s.saving)
      } else {
        const s = getPortableState()
        setDiskError(s.lastError || (s.writeLocked ? s.writeLockReason : ''))
        setDiskPending(s.dirty || s.saving)
      }
    }
    sync()
    return DESKTOP ? subscribeDesktop(sync) : subscribePortable(sync)
  }, [])
  const [focusMode, setFocusMode] = useState(false)
  const [showSearch, setShowSearch] = usePersistedBool('editor-show-search', true)
  const [loaded, setLoaded] = useState(false)
  const [modal, setModal] = useState<null | 'sensitive' | 'history' | 'trash' | 'search' | 'lock' | 'foreshadow' | 'continuity' | 'typo' | 'style' | 'format'>(null)
  const [indentUnit, setIndentUnit] = usePersistedEnum<IndentUnit>('editor-indent-unit', INDENT_UNIT_IDS, DEFAULT_INDENT_UNIT)
  const [pasteNormalize, setPasteNormalize] = usePersistedBool('editor-paste-normalize', true)
  const [indentGuides, setIndentGuides] = usePersistedBool('editor-indent-guides', false)

  /** 光标位置（state 版）：点击/按键把光标挪到新位置时也要重新触发一次伴写 */
  const [caret, setCaret] = useState(0)

  /**
   * Esc 丢弃后记下「光标位置 + 当时正文长度」。
   * 为什么需要它（2026-09-17 实机验证抓到）：自动保存在停笔 2 秒后提交，`chapters` 一更新
   * `active` 就是新对象 → 伴写 effect 重跑 → 刚被 Esc 拒掉的建议又被弹回来。作者会觉得"Esc 根本没用"。
   * 只有光标真的动了、或正文真的变了（长度变化）才允许再次自动请求。
   */
  const ghostDismissed = useRef<{ at: number; len: number } | null>(null)

  // draftContent：当前章节的未保存内容（draftRef 同步镜像，供自动保存定时器读取最新值，防止 2 秒防抖期间 updateContent 的改动被旧值覆盖）
  const [draftContent, setDraftContent] = useState<string>('')
  const draftRef = useRef('')
  /** 4.0.2：正文 AI 原生片段标识（行内高亮；用户改到哪段就自动移除哪段，无确认弹窗） */
  const aiOrigin = useEditorAiOrigin()
  const aiOriginRef = useRef(aiOrigin)
  aiOriginRef.current = aiOrigin

  const [saving, setSaving] = useState(false)
  const [exportOpen, setExportOpen] = useState(false)
  /** C6（2.4.2）：导出格式弹窗（'platform' / 'markdown' / 'docx' / 'pdf'），null = 关闭 */
  const [exportFormatTab, setExportFormatTab] = useState<'platform' | 'markdown' | 'docx' | 'pdf' | null>(null)
  /** 3.0.1：正文批量导入弹窗开合（独立 state，不塞进 modal 联合类型） */
  const [importOpen, setImportOpen] = useState(false)
  /** 导出操作统一收口：按需动态加载 exporter 模块（含 zip/EPUB/DOCX 打包器），避免拖入首屏主包 */
  const runExport = useCallback(async (fn: (m: typeof import('@/lib/storage/exporter')) => void) => {
    const m = await import('@/lib/storage/exporter')
    fn(m)
    setExportOpen(false)
  }, [])
  // 码字体验：字号 / 打字机模式 / 今日码字
  const [fontSize, setFontSize] = useState<number>(() => {
    const v = Number(localStorage.getItem('novel-font-size'))
    return Number.isFinite(v) && v >= 14 && v <= 28 ? v : 17
  })
  const [typewriter, setTypewriter] = useState(() => localStorage.getItem('novel-typewriter') === '1')
  // 页宽：'1' = 码字区铺满窗口（默认）；'0' = 限制为舒适阅读宽度
  const [pageWide, setPageWide] = useState(() => localStorage.getItem('novel-page-wide') !== '0')
  const [todayWords, setTodayWords] = useState(0)
  const scrollRef = useRef<HTMLDivElement>(null)
  const taRef = useRef<EditorSurface | null>(null)
  const typewriterRafRef = useRef<number | null>(null)
  const autosaveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const flashTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const metaTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  // 🔴 待冲刷的元信息（标题/摘要）落库任务，**按章节 id 分别记账**（审计 2026-09-18 P2-8）。
  //    原先只存一个「最新那笔」的 metaFlush：改本章标题后 600ms 内切到别章再改标题，
  //    clearTimeout 会把前一次待落库的补丁**直接丢掉** —— 它只活在 chapters 状态里，
  //    重载即失（切章改标题是很常见的动作，不是极端场景）。
  //    按 id 记账后：同一章的补丁互相覆盖（保住防抖），跨章的各存一份，到点一起冲。
  const metaPending = useRef(new Map<string, () => Promise<void>>())
  /**
   * 把所有待落库的元信息补丁一起冲刷（防抖到点、组件卸载、离页屏障都走它；引用稳定，
   * 卸载 effect 依赖为空也不怕）。
   *
   * 🔴 3.3.0 · UX06：原来的实现是 `j().catch(() => {})` —— **单笔失败被吞、队列照样清空**。
   *    配上「清完就没人知道这笔记账」⇒ 标题/摘要的落库失败是**完全静默**的：界面显示新标题，
   *    库里还是旧的，重启即回退。现在改成：
   *      · 逐笔收集失败并**返回成败**，由调用方决定是否放行离页 / 是否提示；
   *      · 失败的那笔记账**放回队列**（同章覆盖语义不变），下一轮编辑或下一次离页会重试，
   *        而不是「报一次就算了、这一笔从此消失」。
   *    仍然保持「单笔失败不阻断其余」——省得一个坏章节把别的章一起卡住。
   */
  const metaFlush = useRef<() => Promise<{ ok: boolean; errors: unknown[] }>>(async () => {
    const jobs = [...metaPending.current.entries()]
    metaPending.current.clear()
    const errors: unknown[] = []
    await Promise.all(jobs.map(async ([id, job]) => {
      try {
        await job()
      } catch (e) {
        errors.push(e)
        // 期间又有新编辑入账时，以新那笔为准（新的补丁含旧补丁的全部键，重试不会回退）
        if (!metaPending.current.has(id)) metaPending.current.set(id, job)
      }
    }))
    return { ok: errors.length === 0, errors }
  })
  const {
    chapterPane, searchPane, wrapRef, wrapW, shortBody, BODY_MIN_H,
    chapterCompact, searchFits, searchPaneW, showPageWide,
  } = useEditorLayout(loaded, focusMode, showSearch, scrollRef)

  // ---- 引用名内联高亮（D4-2 拆出 / CM6 单核接入）----
  const {
    showRefs, setShowRefs, highlightOn, setHighlightOn, setDeferredContent,
    refRanges, referenced, refNames,
  } = useNovelEditorHighlight({ draftContent })

  const { load, loadTodayWords } = useEditorVolumesLoad({
    lastChapterPrefKey, collapsedPrefKey, seenVolIdsRef, expandedRef,
    setVolumes, setChapters, setActiveId, setExpanded, setExpandedPersist,
    persistCollapsed, setLoaded, setTodayWords,
  })


  // 从其他页签跳转进来时，直接打开目标章节
  // 🔴 只消费一次（2026-10-17 审计 P2）：依赖数组带 `chapters` 会让每次保存都重跑并无条件
  //    setActiveId(openChapterId)，把作者手动切到的章弹回目标章。按 id 记账只消费一次；
  //    章还没加载出来时保留 `chapters` 依赖做一次重试（不消费就不会被弹回）。
  /** A deleted chapter must not be flushed back into storage. */
  const skipFlushRef = useRef<string | null>(null)
  useEditorChapterTarget({ loaded, chapters, chapterId: openChapterId, requestId: openRequestId,
    setActiveId, expandedRef, setExpanded: setExpandedPersist })

  // 记住上次编辑位置：下次打开项目直接回到这里（2.6.1 社区反馈）。null 不写——
  // 删章置空后保留旧记录，读回时本来就有存在性校验。
  useEffect(() => {
    if (activeId) writeStringPref(lastChapterPrefKey, activeId)
  }, [activeId, lastChapterPrefKey])

  const active = useMemo(() => chapters.find(c => c.id === activeId) ?? null, [chapters, activeId])
  const { ready: aiReady } = useAIReady()
  // 3.5.4：手动「AI 生成摘要」可按当前模式走 ACP；3.5.6 起批量重算也走 ACP（regenAcp）。
  const acpWriting = useAcpWriting()
  const writingReady = acpWriting ? acpWriting.ready : aiReady
  // P0-2：用 ref 镜像最新 state，供卸载/切章冲刷（useEffect 闭包拿不到最新 state）
  const chaptersRef = useRef(chapters); chaptersRef.current = chapters
  const activeRef = useRef<Chapter | null>(null); activeRef.current = active
  const onStatsChangeRef = useRef(onStatsChange); onStatsChangeRef.current = onStatsChange
  const prevActiveIdRef = useRef<string | null>(null)

  /** 计算章节的全局序号与所属卷名（用于总表同步） */
  /** 章节 id → 全局派生序号（0 = 不计入序号）。侧栏显示与保存同步共用同一份，避免各自算一套。 */
  const chapterSeqs = useMemo(() => chapterSeqMap(volumes, chapters), [volumes, chapters])
  /** 下一个正文序号（供「新建章节」预填标题） */
  const nextChapterNo = useMemo(() => {
    let max = 0
    for (const v of chapterSeqs.values()) if (v > max) max = v
    return max + 1
  }, [chapterSeqs])

  /**
   * 「新建最新章节」的落点：最新真卷 + 卷内下一序号（没有真卷时为 null，按钮会禁用）。
   * 单独 memo 出来是为了让界面能显示"将挂到《第X卷》末尾"，而不是点完才知道挂哪去了。
   */
  const latestTarget = useMemo(() => latestChapterTarget(volumes, chapters), [volumes, chapters])

  // ============ 2.4.1 · B3 补做：编辑器内的 AI 产出记账 ============
  //
  // 「伴写采纳」（acceptGhost）与「选区改稿」（insertAdvice）都不直接写正文库，
  // 而是改草稿 → 由本文件各条保存路径统一落库。所以在**采纳那一刻**先把账挂起（带章节 id），
  // 到保存这一章时再用 withAiAssist 合并进去。
  //
  const { noteAiAssist, saveChapterWithAi, enqueueSave } = useEditorAiNoteQueue(activeRef, storageOwner)

  /** 章节定位：序号取全局派生序号（与标题无关），0 = 不计入序号 */
  const locate = (ch: Chapter) => {
    const vol = volumes.find(v => v.id === ch.volumeId)
    return { volTitle: vol?.title ?? '', no: chapterSeqs.get(ch.id) ?? 0 }
  }

  /** 切换「不计入序号」（序章 / 番外 / 后记不占正文号，但仍按真实位置参与排序） */
  const toggleExcludeNumbering = async (ch: Chapter) => {
    const next: Chapter = { ...ch, excludeFromNumbering: !ch.excludeFromNumbering, updatedAt: Date.now() }
    const nextChs = chapters.map(c => (c.id === ch.id ? next : c))
    setChapters(nextChs)
    await saveChapterWithAi(next)
    // 一章进出计数会牵动其后所有章的号，故全量重排
    await resyncChapterMasterNumbers(volumes, nextChs, storageOwner)
    showToast(
      next.excludeFromNumbering
        ? `「${ch.title}」已设为不计入序号，后续章节号已重排`
        : `「${ch.title}」已恢复计号，章节号已重排`,
      'success',
    )
  }

  // 切到某章节时，先冲刷"正在离开那一章"在 2 秒防抖窗口内尚未落库的正文，再初始化新章草稿
  useEffect(() => {
    const prevId = prevActiveIdRef.current
    if (prevId && prevId !== activeId) {
      // 取消离开章挂起的防抖保存，改由下方立即冲刷，避免旧的 setTimeout 后用新章内容错写
      clearTimeout(autosaveTimer.current)
      if (typewriterRafRef.current !== null) {
        cancelAnimationFrame(typewriterRafRef.current)
        typewriterRafRef.current = null
      }
      const leaving = chaptersRef.current.find(c => c.id === prevId)
      // 🔴 刚删除的章不许冲刷（2026-10-17 全量审计 P2）：`removeChapter` 里 setActiveId(null) 会
      //    触发本 effect，而此时 chapters 状态可能还留着这一章（load 未刷新）⇒ 冲刷把它写回正文库，
      //    结果「回收站一份 + 正文一份」。删除流程会在 load 之后清掉标记。
      if (leaving && skipFlushRef.current !== leaving.id && draftRef.current !== leaving.content) {
        const text = draftRef.current
        // 先同步内存态（快速切回时读到的是最新稿），落库走该章的串行队列
        const spansAtLeave = aiOriginRef.current.withSpans({ ...leaving, content: text }).aiSpans
        const optimistic: Chapter = { ...leaving, content: text, wordCount: countWords(text), updatedAt: Date.now() }
        if (spansAtLeave?.length) optimistic.aiSpans = spansAtLeave
        else delete optimistic.aiSpans
        setChapters(prev => prev.map(c => (c.id === leaving.id ? optimistic : c)))
        // 🔴 切章冲刷失败必须可见（2026-09-19 六维审计 P2-10）：原先没有 catch，
        //    落库失败时这段稿子静默丢失，作者只看到字数没变。
        void enqueueSave(leaving.id, async () => {
          const cur = chaptersRef.current.find(c => c.id === leaving.id) ?? optimistic
          const next: Chapter = { ...cur, content: text, wordCount: countWords(text), updatedAt: Date.now() }
          if (spansAtLeave?.length) next.aiSpans = spansAtLeave
          else delete next.aiSpans
          await saveChapterWithAi(next)
          return next
        })
          .then(() => onStatsChangeRef.current?.())
          .catch((e: unknown) => showToast(saveFailureMessage('自动保存失败：', e), 'error'))
      }
    }
    prevActiveIdRef.current = activeId
    const ch = chaptersRef.current.find(c => c.id === activeId)
    if (ch) {
      draftRef.current = ch.content ?? ''
      setDraftContent(ch.content ?? '')
      // ⚠️ 必须与上面同步、不走防抖（2.0.1）：若在 120ms 后才更新镜像，切章瞬间叠层渲染的仍是
      // 上一章正文，视觉上就是「切换/加载缓慢且内容显示异常」。这里直接同帧对齐。
      setDeferredContent(ch.content ?? '')
      aiOriginRef.current.resetForChapter(ch, ch.content ?? '')
    } else {
      aiOriginRef.current.resetForChapter(null, '')
    }
  }, [activeId, setDeferredContent, enqueueSave, saveChapterWithAi])

  // 外部 Agent 写入正文后原地刷新当前章（内部再判草稿是否干净；见 useAgentWriteSync 头注释）
  useAgentWriteSync({ activeId, activeRef, draftRef, setChapters, setVolumes, setDraftContent, setDeferredContent, onStatsChangeRef,
    onExternalContent: (oldText, nextText) => aiOriginRef.current.syncForTextChange(oldText, nextText) })

  // 🔴 关窗前冲刷草稿（2026-10-17 全量审计 P1）：
  //   1) 向 App 注册「立刻落草稿」的通道（beforeunload/pagehide 时先调它、再写盘）；
  //   2) 自己再挂 pagehide / visibilitychange(hidden)：切走应用 / 最小化时也主动落一次，
  //      「打字 → 立刻关窗」不再丢最后 ≤2 秒的正文（原先只有 React 卸载才冲刷，关窗不触发卸载）。
  useEffect(() => {
    const flush = () => {
      // IME 组合态期间切后台/失焦不强行落盘未上屏拼音
      if (taRef.current?.isComposing?.()) return
      void flushEditorDraftNow()
    }
    const onVis = () => { if (document.visibilityState === 'hidden') flush() }
    registerEditorDraftFlush(async () => {
      const ch = activeRef.current
      if (!ch || draftRef.current === ch.content) return
      const text = draftRef.current
      const id = ch.id
      const spansAtFlush = aiOriginRef.current.withSpans({ ...ch, content: text }).aiSpans
      await enqueueSave(id, async () => {
        const cur = chaptersRef.current.find(c => c.id === id) ?? ch
        const next: Chapter = { ...cur, content: text, wordCount: countWords(text), updatedAt: Date.now() }
        if (spansAtFlush?.length) next.aiSpans = spansAtFlush
        else delete next.aiSpans
        await saveChapterWithAi(next)
        return next
      })
    })
    window.addEventListener('pagehide', flush)
    document.addEventListener('visibilitychange', onVis)
    return () => {
      registerEditorDraftFlush(null)
      window.removeEventListener('pagehide', flush)
      document.removeEventListener('visibilitychange', onVis)
    }
  }, [enqueueSave, saveChapterWithAi])

  // 卸载时清理全部定时器，防止组件卸载后仍触发 setState（内存泄漏）
  useEffect(() => () => {
    clearTimeout(autosaveTimer.current)
    clearTimeout(flashTimer.current)
    clearTimeout(metaTimer.current)
    if (typewriterRafRef.current !== null) {
      cancelAnimationFrame(typewriterRafRef.current)
      typewriterRafRef.current = null
    }
    // 冲刷未落库的标题/摘要修改
    metaFlush.current?.()
    // P0-2：卸载前冲刷尚未落库的正文（2 秒防抖窗口内输入），防止切走 / 关项目丢稿
    const ch = activeRef.current
    if (ch && draftRef.current !== ch.content) {
      const text = draftRef.current
      const id = ch.id
      const spansAtUnmount = aiOriginRef.current.withSpans({ ...ch, content: text }).aiSpans
      // 卸载后仍可入队（闭包持有 ref）；同一章的队列保证与在途保存不互相覆盖
      void enqueueSave(id, async () => {
        const cur = chaptersRef.current.find(c => c.id === id) ?? ch
        const next: Chapter = { ...cur, content: text, wordCount: countWords(text), updatedAt: Date.now() }
        if (spansAtUnmount?.length) next.aiSpans = spansAtUnmount
        else delete next.aiSpans
        await saveChapterWithAi(next)
        return next
      }).catch(() => showToast('自动保存失败：' + '离开编辑器时仍有未落库的正文，请回到该章确认', 'error'))
    }
  }, [enqueueSave, saveChapterWithAi])

  // Ctrl/Cmd+S 保存（2.7.3：收敛到 useSaveHotkey）
  useSaveHotkey(
    () => { if (active && draftContent !== active.content) void commitContent() },
    !!active && draftContent !== active.content,
  )

  /**
   * 手动保存（可传入内容，自动保存时用，避免闭包中的过期 state）。
   * 🔴 3.3.0 · UX06：**必须返回成败**。原先 catch 里只 toast、函数返回 void，于是
   *    `openChapter` 的 `await commitContent(...)` 无论写盘成败都会继续切章 —— 失败时
   *    作者已在下一章，原稿只剩内存快照，一刷新就没。`{ ok: true }` 也包含「本来没东西可存」，
   *    调用方只需判 `ok === false`。
   */
  const commitContent = async (content?: string): Promise<{ ok: boolean; error?: unknown }> => {
    // 🔴 基准必须**现读 chaptersRef**：渲染闭包里的 active 可能是旧快照（见 enqueueSave 头注）
    const base = activeId ? chaptersRef.current.find(c => c.id === activeId) : null
    if (!base) return { ok: true }
    const text = content ?? draftRef.current
    if (text === base.content) return { ok: true }
    const spansAtCommit = aiOrigin.withSpans({ ...base, content: text }).aiSpans
    setSaving(true)
    try {
      const written = await enqueueSave(base.id, async () => {
        // 队列内再读一次：前一笔（标题补丁）刚落库/落状态时，这里能拿到最新标题与状态
        const cur = chaptersRef.current.find(c => c.id === base.id) ?? base
        const next: Chapter = { ...cur, content: text, wordCount: countWords(text), updatedAt: Date.now() }
        if (spansAtCommit?.length) next.aiSpans = spansAtCommit
        else delete next.aiSpans
        const { no } = locate(next)
        await Promise.all([saveChapterWithAi(next), syncChapterMaster(next, no, undefined, storageOwner)])
        return next
      })
      // 字段级合并回状态：只覆盖正文相关字段，**绝不**把旧标题/状态/摘要写回界面
      setChapters(prev => prev.map(c => {
        if (c.id !== written.id) return c
        const nextRow: Chapter = { ...c, content: written.content, wordCount: written.wordCount, updatedAt: written.updatedAt }
        if (written.aiSpans?.length) nextRow.aiSpans = written.aiSpans
        else delete nextRow.aiSpans
        return nextRow
      }))
      setSavedFlash(true)
      clearTimeout(flashTimer.current)
      flashTimer.current = setTimeout(() => setSavedFlash(false), 1500)
      onStatsChange?.()
      loadTodayWords()
      return { ok: true }
    } catch (e) {
      // 🔴 落库失败必须复位 saving 并如实报错 —— 原先没有 try/finally，一旦抛错按钮会永久停在
      //    「保存中…」，还会产生未捕获 rejection（2026-09-19 六维审计 P1-5）。
      showToast(saveFailureMessage('保存失败：', e), 'error')
      return { ok: false, error: e }
    } finally {
      setSaving(false)
    }
  }

  // 打字机模式：在 rAF 内通过 CM6 scrollIntoView 将光标行居中，合批高频击键
  const syncTypewriter = useCallback((_text?: string) => {
    if (typewriterRafRef.current !== null) {
      cancelAnimationFrame(typewriterRafRef.current)
      typewriterRafRef.current = null
    }
    if (!typewriter || !taRef.current) return
    typewriterRafRef.current = requestAnimationFrame(() => {
      typewriterRafRef.current = null
      const ta = taRef.current
      if (!ta) return
      ta.scrollToOffset(ta.selectionStart ?? 0, 'center')
    })
  }, [typewriter])

  // 内容变化：更新草稿 + 2 秒无输入自动保存（自动保存，防丢稿）
  const onContentChange = (v: string) => {
    // 用户改动到的 AI 片段立即自动移除标识（正文不弹确认框）；其余 AI 片段随文本平移
    aiOrigin.syncForTextChange(draftRef.current, v)
    draftRef.current = v
    setDraftContent(v)
    // 正文真的变了 → 解除「Esc 抑制」（抑制只管"没动过内容的重渲染"，不能管住作者的下一次落笔）
    ghostDismissed.current = null
    // 🔴 光标必须在这里同步一次，不能只靠 onKeyUp：**输入法上屏、粘贴、程序化插入都不产生 keyup**，
    //    只靠 keyUp 会让 caret/selRef 停在旧偏移；伴写据此误判"光标后还有正文"→ 永远不再出建议
    //    （2026-09-17 实机验证抓到：敲字后 30s 无建议，埋点显示 at=4617 而正文已 4618 字）
    if (taRef.current) {
      selRef.current = { start: taRef.current.selectionStart, end: taRef.current.selectionEnd }
      setCaret(taRef.current.selectionStart)
    }
    clearTimeout(autosaveTimer.current)
    // IME 组合态期间不启动自动保存，避免中文选词停顿超过 2 秒把未上屏拼音写入正文与快照（4.0.6 · T0.2）
    if (taRef.current?.isComposing?.()) {
      syncTypewriter(v)
      return
    }
    autosaveTimer.current = setTimeout(() => {
      if (taRef.current?.isComposing?.()) return
      void commitContent(draftRef.current)
    }, 2000)
    syncTypewriter(v)
  }

  /** 输入法组合态切换：组合中取消待触发保存，组合结束后若草稿有未保存改动则重新计时 2s 自动保存 */
  const onComposeStateChange = (composing: boolean) => {
    if (composing) {
      clearTimeout(autosaveTimer.current)
      return
    }
    const cur = activeRef.current
    if (cur && draftRef.current !== cur.content) {
      clearTimeout(autosaveTimer.current)
      autosaveTimer.current = setTimeout(() => {
        if (taRef.current?.isComposing?.()) return
        void commitContent(draftRef.current)
      }, 2000)
    }
  }

  /**
   * 切换章节：先冲刷未保存的正文与标题/摘要，**两样都成功才真的切**；失败返回 false，
   * 原章、原 DOM、原草稿一律留在原地（UX06）。另有 `captureWorkspaceView()` 在切换前记现场。
   */
  const openChapter = async (id: string): Promise<boolean> => {
    // 先记下「离开这一章时的光标/滚动」，再进保存屏障（屏障失败留在原地，现场仍有效）
    captureWorkspaceView()
    const cur = activeRef.current
    if (cur && draftRef.current !== cur.content) {
      const r = await commitContent(draftRef.current)
      if (!r.ok) {
        showToast('切换章节已取消：本章正文还没存上，请重试后再切', 'error')
        return false
      }
    }
    if (metaPending.current.size > 0) {
      const m = await metaFlush.current()
      if (!m.ok) {
        showToast(saveFailureMessage('切换章节已取消：本章标题或摘要还没存上：', m.errors[0]), 'error')
        return false
      }
    }
    clearTimeout(autosaveTimer.current)
    setActiveId(id)
    return true
  }

  // 🔴 3.3.0 · UX06 离页屏障：换页签 / 退出项目前先「存成功再走」（判定在 useEditorLeaveBarrier）。
  //    绝不复用 flushEditorDraftNow —— 那个是关窗兜底、故意吞失败。
  const commitContentRef = useRef(commitContent)
  commitContentRef.current = commitContent
  useEditorLeaveBarrier({ activeRef, draftRef, commitContentRef, metaPending, metaFlush, autosaveTimer })

  /** 正文字号调节（14~28px，本地记忆） */
  const changeFontSize = (delta: number) => {
    setFontSize(prev => {
      const v = Math.min(28, Math.max(14, prev + delta))
      try { localStorage.setItem('novel-font-size', String(v)) } catch { /* ignore */ }
      return v
    })
  }

  const updateContent = (content: string, aiInsert?: { start: number; end: number; mode: AiModeTag }) => {
    // 兼容外部调用（如敏感词替换、FocusLock 退出、时光机恢复等）：直接落库
    // 注意：必须立即落库，不能用防抖——否则在 600ms 内切换章节 / 退出项目会导致本次修改丢失
    // 🔴 基准现读 chaptersRef + 只写正文相关字段（字段级 patch）：
    //    整章写回会用闭包里过期的标题/状态覆盖别的保存路径刚落库的值（2026-10-17 审计 P1）
    const base = activeId ? chaptersRef.current.find(c => c.id === activeId) : null
    if (!base) return
    const prevText = draftRef.current
    if (aiInsert) aiOrigin.applyAiInsert(prevText, content, aiInsert)
    else aiOrigin.syncForTextChange(prevText, content)
    const spanPatch = aiOrigin.withSpans({ ...base, content }).aiSpans
    const wc = countWords(content)
    setChapters(prev => prev.map(c => {
      if (c.id !== base.id) return c
      const nextRow: Chapter = { ...c, content, wordCount: wc, updatedAt: Date.now() }
      if (spanPatch?.length) nextRow.aiSpans = spanPatch
      else delete nextRow.aiSpans
      return nextRow
    }))
    draftRef.current = content
    setDraftContent(content)
    void enqueueSave(base.id, async () => {
      const cur = chaptersRef.current.find(c => c.id === base.id) ?? base
      const merged = await db.patchChapter(base.id, { content, wordCount: wc, aiSpans: spanPatch ?? [] }, storageOwner)
      const row = merged ?? { ...cur, content, wordCount: wc, updatedAt: Date.now(), aiSpans: spanPatch ?? [] }
      const { no } = locate(row)
      await syncChapterMaster(row, no, undefined, storageOwner)
      return row
    })
      .then(() => {
        setSavedFlash(true)
        clearTimeout(flashTimer.current)
        flashTimer.current = setTimeout(() => setSavedFlash(false), 1200)
        onStatsChange?.()
      })
      .catch((err) => {
        console.error('章节保存失败', err)
        showToast('章节保存失败：' + (err instanceof Error ? err.message : String(err)), 'error')
      })
  }

  /** 标题/摘要等元信息更新：UI 即时更新，落库做 600ms 防抖（避免每个按键都写 IndexedDB + 同步总表） */
  const updateMeta = (patch: Partial<Chapter>) => {
    // 🔴 基准现读 chaptersRef（闭包 active 可能是旧快照）；落库走**字段级 patch**，
    //    只写 patch 里出现的键 —— 整章写回会把快照里过期的正文覆盖掉刚由自动保存落库的新稿
    const base = activeId ? chaptersRef.current.find(c => c.id === activeId) : null
    if (!base) return
    const next = { ...base, ...patch, updatedAt: Date.now() }
    setChapters(prev => prev.map(c => (c.id === next.id ? next : c)))
    const { no } = locate(next)
    const run = () => enqueueSave(base.id, async () => {
      const merged = await db.patchChapter(base.id, { ...patch, updatedAt: next.updatedAt }, storageOwner)
      const row = merged ?? next
      await syncChapterMaster(row, no, undefined, storageOwner)
      onStatsChange?.()
      return row
    }).then(() => { /* metaFlush 只关心完成，不关心返回值 */ })
    // 🔴 P2-8：按章节 id 入账（同章覆盖、跨章共存），不再共用一个"最新那笔"
    metaPending.current.set(next.id, run)
    clearTimeout(metaTimer.current)
    metaTimer.current = setTimeout(() => {
      // 🔴 UX06：防抖到点的这笔也要**报失败**（原先是静默吞掉）。这一笔记账已被放回队列，
      //    作者下一次编辑、切章或离页都会再试，所以这里只提示、不额外造重试循环。
      void metaFlush.current().then(r => {
        if (!r.ok) showToast(saveFailureMessage('标题/摘要保存失败：', r.errors[0]), 'error')
      })
    }, 600)
  }

  /**
   * 手动「AI 生成章节压缩摘要」：ACP 模式走 Agent、API 模式走原调用；
   * 归属、取消与迟到结果校验收在 `useManualSummary`（见该文件头）。
   */
  const { summarizing, genSummary, stopSummary } = useManualSummary({
    ready: writingReady,
    projectId: db.getCurrentProjectId(),
    chapterId: active?.id ?? null,
    text: draftContent,
    acp: acpWriting ? { generation: acpWriting.generation, name: acpWriting.name } : null,
    apply: summary => updateMeta({ summary }),
    live: () => ({
      projectId: db.getCurrentProjectId(),
      chapterId: activeRef.current?.id ?? null,
      text: draftRef.current,
      summary: activeRef.current?.summary,
    }),
  })

  /**
   * 批量重生成全书各章压缩摘要（约原文 1/10，覆盖现有摘要），用于把旧的一句式摘要刷新为内容摘要。
   *
   * 🔴 状态**必须放任务中心（模块级 store）**，不能是组件内 useState（2026-10-04 六维审计 P1）：
   *    切页签 = 卸载本组件 ⇒ 组件里的「正在跑」标记跟着消失，切回来按钮又是可点的 ——
   *    同一批章节于是被两个循环同时重生成（白烧额度；且两边各自 `syncChapterMaster` 互相覆盖，
   *    最后落库的是谁取决于谁后跑完）。`startTask` 对同 (ownerTab, kind) 的 running
   *    天然忽略重复发起，任务还跨页签存活、可中止。
   */
  const { regenAll, regenFailures, stopRegenAll, regenAllSummaries } = useEditorSummaryRegen(
    writingReady, acpWriting, saveChapterWithAi, storageOwner,
  )

  // 摘要框自适应高度：内容变多时自动展开，完整显示 AI 压缩摘要（不再是一行窄框）
  const summaryRef = useRef<HTMLTextAreaElement>(null)
  useLayoutEffect(() => {
    const el = summaryRef.current
    if (!el) return
    el.style.boxSizing = 'border-box'
    el.style.height = 'auto'
    const maxH = 180
    const h = Math.min(el.scrollHeight, maxH)
    el.style.height = h + 'px'
    el.style.overflowY = el.scrollHeight > maxH ? 'auto' : 'hidden'
  }, [active?.summary])

  // ---- 卷/章操作 ----
  // v1.6：新建/改名改走应用内 PromptModal（浏览器 prompt 在 Electron 桌面端无实现、点击无反应）
  const [namePrompt, setNamePrompt] = useState<null | { kind: 'addVol' | 'addCh' | 'addFreeCh' | 'addLastCh' | 'addPiece' | 'renVol' | 'renCh' | 'renPiece'; title: string; def: string; payload?: unknown }>(null)

  // ============ 颉文姬 · AI 编辑（v1.6 收官功能） ============
  const [jieWenJiOpen, setJieWenJiOpen] = useState(false)
  // 全局精灵点击唤起（JieWenJiSprite 派发事件，编辑器页打开完整面板）
  useEffect(() => {
    const onOpen = () => setJieWenJiOpen(true)
    window.addEventListener('jiewenji:open', onOpen)
    return () => window.removeEventListener('jiewenji:open', onOpen)
  }, [])
  // 选区缓存：textarea 的 onSelect/onMouseUp/onKeyUp 时同步，面板聚焦后仍可读取
  const selRef = useRef<{ start: number; end: number } | null>(null)
  const syncSel = () => {
    const ta = taRef.current
    if (ta) {
      selRef.current = { start: ta.selectionStart, end: ta.selectionEnd }
      // 伴写：光标位置进 state —— 点击/按键把光标挪到新位置时才可能产出新建议
      setCaret(ta.selectionStart)
    }
  }
  const getSelText = () => {
    const s = selRef.current
    if (!s || s.end <= s.start) return null
    return draftContent.slice(s.start, s.end) || null
  }

  // ---- AI 伴写（D4-2 拆出，同名解构接回；下游代码一个字没改）----
  // 上一章末尾（≤2000 字，全书卷章顺序的前一章；跨卷＝上一卷最后一章）——伴写前文不足
  // GHOST_CONTEXT_CHARS 时拿它补齐（2026-09-28 · 章首语境）。章节列表含正文本就在内存，
  // 同步派生零读库；产出是字符串，上一章内容没变时 useMemo 引用稳定，不会让 ghost effect 白跑。
  const prevChapterTail = useMemo(() => {
    const ordered = orderedChapters(volumes, chapters)
    const idx = ordered.findIndex(c => c.id === activeId)
    return idx > 0 ? (ordered[idx - 1].content || '').slice(-GHOST_CONTEXT_CHARS) : ''
  }, [volumes, chapters, activeId])
  const {
    companion, setCompanion, companionLen, setCompanionLen, companionDeAi, setCompanionDeAi,
    companionStyleNote, setCompanionStyleNote, companionStyleDims, setCompanionStyleDims,
    companionStyleSpec, setCompanionStyleSpec,
    styleNotePrompt, setStyleNotePrompt, ghost, ghostBusy, acceptGhost, dismissGhost, refreshGhost, onEditorKeyDown,
  } = useNovelEditorGhost({
    activeId, draftContent, aiReady, caret, setCaret, selRef, taRef, ghostDismissed, draftRef, onContentChange,
    // 3.5.5 · ACP 伴写：桌面 ACP 已连接时不必再配 API 模型
    acp: acpWriting ? { generation: acpWriting.generation, name: acpWriting.name, ready: acpWriting.ready } : null,
    // B3 补做：采纳即挂账一笔「续写」产出，随本章下次落库写进 aiAssist
    onAiAssist: (chars: number) => noteAiAssist('continued', chars),
    // 4.0.2：采纳的这句 AI 文本身份（正文行内标识，手动改到即自动去掉）
    onAiInsert: range => aiOrigin.markAiRange(range.start, range.end, range.mode),
    // 章首语境：当前章前文不足 2000 字时，伴写拿上一章末尾补齐
    prevChapterTail,
  })

  /** 建议段模式：AI 改稿以标记块写入原文下方，绝不动原文；作者自行取舍。
   *  纯内容计算外抽到 adviceBlock.ts（可独立验证）；这里只保留状态 / UI 接线。 */
  const insertAdvice = (rewritten: string, sel: { start: number; end: number } | null, mode: AiModeTag = 'api') => {
    const r = computeAdviceInsert(draftContent, sel, rewritten)
    if (!r.ok) {
      showToast('该位置已有建议段，请先处理或清除后再写入', 'info')
      return
    }
    updateContent(r.next, { start: r.bodyStart, end: r.bodyEnd, mode })
    // 🔴 B3 补做：选区改稿的产出也计入 —— 算**建议段正文**的字数（不含两端标记行）。
    //    这段是 AI 生成的，作者采不采用由他定，但"产出过"这件事要如实记（口径同其它来源）。
    noteAiAssist('polished', r.polishedChars)
    showToast('已写入建议段：请自行取舍，可用面板「清除全部建议段」一键清理', 'success')
  }
  const clearAdvice = () => {
    const r = computeAdviceClear(draftContent)
    if (!r.ok) {
      // 标记不成对时拒绝清除（避免孤立「开始」标记跨正文误删到下一个「结束」）
      if (r.reason === 'unpaired') {
        showToast(`建议段标记不配对（开始 ${r.starts} / 结束 ${r.ends}），请先手动修复异常标记`, 'error')
      } else {
        showToast('未找到建议段', 'info')
      }
      return
    }
    updateContent(r.next)
    showToast('已清除全部建议段', 'success')
  }
  // 作品开头（前 3 章）正文，供「黄金三章检查」使用
  const openingText = useMemo(() => {
    // 🔴 走唯一真源：原先手写版没给卷排序（volumes 顺序不作数），且把孤儿章整章丢掉
    const flat = flattenAll(volumes, chapters)
    return flat.slice(0, 3).map(c => `${c.title}\n${c.content}`).join('\n\n')
  }, [volumes, chapters])

  const { submitNamePrompt, removeVolume, removeChapter, applyChapterContent } = useEditorPromptOps({
    volumes, chapters, active, activeId, chaptersRef, draftRef, skipFlushRef,
    saveChapterWithAi, storageOwner, setExpandedPersist, setChapters, setActiveId,
    setDraftContent, setDeferredContent, load, locate, namePrompt, setNamePrompt, onStatsChange,
    collectionKind: ctx.collection,
    onExternalReplace: (id, _oldText, nextText) => {
      if (id === activeId) aiOrigin.syncForTextChange(draftRef.current, nextText)
    },
  })

  const restoreSnapshot = (
    chapterId: string,
    snapshotId: string,
    content: string,
  ): Promise<{ ok: boolean; message: string }> => restoreChapter({
    chapters: chaptersRef,
    active: activeRef,
    draft: draftRef,
    autosaveTimer,
    enqueueSave,
    locate,
    syncChapterMaster: (ch, no, owner) => syncChapterMaster(ch, no, undefined, owner),
    setSaving,
    applySaved: (written, text) => {
      // 恢复到历史快照 = 回到人工旧稿：清空该章 AI 片段标识（避免标识错位贴在旧文上）
      aiOriginRef.current.resetForChapter(written.aiSpans ? written : null, text)
      setChapters(prev => prev.map(c => {
        if (c.id !== written.id) return c
        const nextRow: Chapter = { ...c, content: written.content, wordCount: written.wordCount, updatedAt: written.updatedAt }
        if (written.aiSpans?.length) nextRow.aiSpans = written.aiSpans
        else delete nextRow.aiSpans
        return nextRow
      }))
      draftRef.current = text
      setDraftContent(text)
      setSavedFlash(true)
      clearTimeout(flashTimer.current)
      flashTimer.current = setTimeout(() => setSavedFlash(false), 1500)
      onStatsChange?.()
      loadTodayWords()
    },
  }, chapterId, snapshotId, content)

  const {
    dragKind, setDragKind, setDragId, overKey, setOverKey,
    resetDrag, handleDrop, moveByKeyboard,
  } = useEditorDragDrop({
    volumes, chapters, setVolumes, setChapters, saveChapterWithAi, storageOwner,
  })

  // 相邻章导航（全书叙事序：卷序 → 章序 → 孤儿章垫底，唯一真源）
  const flat = flattenAll(volumes, chapters)
  const activeIdx = flat.findIndex(c => c.id === activeId)

  const clearAiSpans = useCallback(async () => {
    const ch = activeId ? chaptersRef.current.find(c => c.id === activeId) : null
    if (!ch) return
    aiOriginRef.current.clearSpans()
    setChapters(prev => prev.map(c => {
      if (c.id !== ch.id) return c
      const nextRow: Chapter = { ...c }
      delete nextRow.aiSpans
      return nextRow
    }))
    try {
      await db.patchChapter(ch.id, { aiSpans: [] }, storageOwner)
    } catch (e) {
      showToast(saveFailureMessage('清除 AI 标识失败：', e), 'error')
    }
  }, [activeId, storageOwner])

  const hasPendingMeta = () => metaPending.current.size > 0
  const flushMetaNow = () => metaFlush.current()

  return {
    // 结构数据（卷 / 章 / 当前章 / 序号）
    isLite, loaded, volumes, chapters, activeId, active, flat, activeIdx, nextChapterNo, chapterSeqs,
    // 章节树交互（改名 / 增删 / 拖拽重排）；setExpanded 已是持久化包装（签名兼容 Dispatch）
    expanded, setExpanded: setExpandedPersist, dragKind, setDragKind, setDragId, overKey, setOverKey, openChapter, submitNamePrompt, removeVolume, removeChapter, restoreSnapshot, applyChapterContent, resetDrag, handleDrop, toggleExcludeNumbering, moveByKeyboard,
    // 正文与保存（diskError/diskPending = 真实落盘状态，见 savedFlash 附近的说明）
    draftContent, aiSpans: aiOrigin.aiSpans, clearAiSpans, commitContent, onContentChange, onComposeStateChange, updateContent, updateMeta, hasPendingMeta, flushMetaNow, saving, savedFlash, diskError, diskPending, todayWords, load,
    // 挂载捕获的存储归属：全文替换等编辑器内手动落库共用，迟到回执不得写进切换后的账号/存储
    storageOwner,
    // 引用名高亮（Worker 扫描输出区间直接喂给 CM6 DecorationSet）
    refRanges, referenced, refNames,
    // 编辑区 refs 与光标同步
    scrollRef, taRef, selRef, syncSel, getSelText, syncTypewriter,
    // AI 伴写（ghost 叠层 / 钢笔设置 / 采纳）
    companion, setCompanion, companionLen, setCompanionLen, companionDeAi, setCompanionDeAi, companionStyleNote, setCompanionStyleNote, companionStyleDims, setCompanionStyleDims, companionStyleSpec, setCompanionStyleSpec, ghost, ghostBusy, acceptGhost, dismissGhost, refreshGhost, onEditorKeyDown, insertAdvice, clearAdvice, openingText,
    // 摘要（本章摘要 / 批量重算）
    summarizing, genSummary, stopSummary, regenAllSummaries, regenAll, stopRegenAll, regenFailures, summaryRef,
    // 面板与尺寸（专注 / 检索栏 / 字号 / 页宽 / 打字机）
    focusMode, setFocusMode, showSearch, setShowSearch, fontSize, changeFontSize, typewriter, setTypewriter, pageWide, setPageWide, chapterPane, searchPane,
    // 三栏容器 ref + 正文列保底后的检索栏实际宽度 + 「铺满/限宽」开关显示与否
    wrapRef, wrapW, searchPaneW, showPageWide, chapterCompact, searchFits, shortBody, BODY_MIN_H,
    // 本章引用侧栏
    showRefs, setShowRefs, highlightOn, setHighlightOn,
    // 弹窗与抽屉
    modal, setModal, exportOpen, setExportOpen, styleNotePrompt, setStyleNotePrompt, namePrompt, setNamePrompt, jieWenJiOpen, setJieWenJiOpen,
    // C6 导出格式弹窗
    exportFormatTab, setExportFormatTab,
    // 3.0.1 正文批量导入弹窗
    importOpen, setImportOpen,
    // 「新建最新章节」的落点（null = 还没有真卷）
    latestTarget,
    // 编辑器缩进（2.4.0 · A5）：单位是偏好，缩进动作本身在 NovelEditor 的键盘处理里
    indentUnit, setIndentUnit, pasteNormalize, setPasteNormalize, indentGuides, setIndentGuides,
    // AI 就绪与导出
    aiReady, writingReady, acpWriting, runExport,
  }
}
