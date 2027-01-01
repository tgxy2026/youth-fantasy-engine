/**
 * 正文编辑器 3.9.2 增强功能总装配 Hook（保持 `useNovelEditorModel.ts` < 800 行）。
 * 收拢 Phase A/B/C 全部增量状态、统一装饰管线合成与跨组件动作联动。
 */
import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject, type RefObject } from 'react'
import * as db from '@/lib/db'
import type { AiTextSpan, Chapter } from '@/lib/types'
import type { RecordRef } from '@/lib/revision/revisionTypes'
import { usePersistedBool } from '@/lib/settings/uiPrefs'
import { countWords } from '@/lib/editor/textStats'
import { wordCountModeOf } from '@/lib/editor/wordCountMode'
import { type TextDecorationRange } from '@/lib/editor/decorations'
import { showLocateHighlight } from '@/lib/editor/locateHighlight'
import { useLocateHighlight } from '@/components/editor/useLocateHighlight'
import type { EditorSurface } from '@/lib/editor/editorSurface'
import { getParagraphRangeForSelection } from '@/lib/editor/paragraphRange'
import {
  CHAPTER_GOAL_EVENT, CHAPTER_GOAL_PRESETS, DEFAULT_CHAPTER_GOAL,
  computeWordsPerHour, createSpeedTracker, normalizeChapterGoal, recordWordSample,
} from '@/lib/editor/writingSpeed'
import { findEntityAtOffset } from '@/lib/editor/entityAtCaret'
import { locateChapterNote } from '@/lib/editor/chapterNotes'
import { parseBadHabitWords, type ProseTelemetryResult } from '@/lib/editor/proseTelemetry'
import { pickAdjacentRecentChapter, pruneRecentChapters, pushRecentChapter, type RecentChapterEntry } from '@/lib/editor/recentChapters'
import { runComputeTask } from '@/lib/workers/computeBridge'
import { captureOwnedOperation } from '@/lib/storage/ownedOperation'
import { mutateChapterSetting } from '@/lib/editor/chapterKvStore'
import { chapterContextSettingKey, normalizeChapterContextBinding } from '@/lib/revision/chapterContext'
import { copyText, showToast } from '@/components/dialogs/dialogs'
import { AI_ASSIST_ONLY_HINT, isAiAssistOnly } from '@/lib/ai/aiModePolicy'
import { measureCaretPopup, type RefName } from '@/components/editor/novelEditorHelpers'
import type { TtsSegment } from '@/lib/editor/ttsReader'
import type { TtsPlayRequest } from '@/components/editor/TtsPlayerBar'
import type { JieWenJiActionRequest } from '@/components/jiewenji/jieWenJiParts'
import type { ContextTab } from '@/components/editor/ChapterContextPanel'
import type { EntityPeekState } from '@/components/editor/EntityPeekPopover'
import type { SelectionRewriteAction } from '@/components/editor/EditorSelectionBar'
import { useChapterAuxStores } from '@/components/editor/useChapterAuxStores'
import { useEditorSelectionBar } from '@/components/editor/useEditorSelectionBar'
import { useEditorSlashMenu, type SlashActionId } from '@/components/editor/useEditorSlashMenu'

interface Args {
  loaded: boolean
  projectId: string
  activeId: string | null
  chapters: Chapter[]
  draftContent: string
  /** 当前章正文里未手动修改过的 AI 原生片段（正文行内标识） */
  aiSpans: readonly AiTextSpan[]
  withPunct: boolean
  refNames: RefName[]
  refRanges: TextDecorationRange[]
  highlightOn: boolean
  taRef: RefObject<EditorSurface | null>
  selRef: MutableRefObject<{ start: number; end: number } | null>
  onContentChange: (v: string) => void
  openChapter: (id: string) => void
  setShowRefs: (v: boolean | ((p: boolean) => boolean)) => void
  setShowSearch: (v: boolean | ((p: boolean) => boolean)) => void
  setJieWenJiOpen: (v: boolean) => void
  setModal: (m: null | 'format') => void
  typewriter: boolean
  setTypewriter: (v: boolean) => void
  openWcpExport: (scene: 'chapter-continue' | 'chapter-polish') => void
  wrapW: number
  showRefs: boolean
}

export function useEditorEnhancements(args: Args) {
  const {
    loaded, projectId, activeId, chapters, draftContent, aiSpans, withPunct,
    refNames, refRanges, highlightOn, taRef, selRef, onContentChange,
    openChapter, setShowRefs, setJieWenJiOpen, setModal, typewriter, setTypewriter,
    openWcpExport, wrapW, showRefs,
  } = args

  // ---- A1: 单章目标字数（项目级 settingsKV 真源，兼容旧 localStorage） & 码字时速 & 选中字数 ----
  const [chapterGoal, setChapterGoal] = useState<number>(() => {
    const raw = localStorage.getItem('novel-chapter-goal')
    return raw !== null ? normalizeChapterGoal(raw) : DEFAULT_CHAPTER_GOAL
  })
  useEffect(() => {
    if (!projectId) return
    let alive = true
    const legacy = localStorage.getItem('novel-chapter-goal')
    const fallback = legacy !== null ? normalizeChapterGoal(legacy) : DEFAULT_CHAPTER_GOAL
    void db.getSettingFor<number>(projectId, 'goalChapter', fallback).then(val => {
      if (alive) setChapterGoal(normalizeChapterGoal(val, fallback))
    }).catch(() => undefined)
    const onGoalChanged = (e: Event) => {
      const detail = (e as CustomEvent<{ projectId?: string; value?: number }>).detail
      if (!detail || (detail.projectId && detail.projectId !== projectId)) return
      if (typeof detail.value === 'number') setChapterGoal(normalizeChapterGoal(detail.value))
    }
    window.addEventListener(CHAPTER_GOAL_EVENT, onGoalChanged)
    return () => { alive = false; window.removeEventListener(CHAPTER_GOAL_EVENT, onGoalChanged) }
  }, [projectId])

  const setChapterGoalValue = useCallback((value: number) => {
    const next = normalizeChapterGoal(value)
    setChapterGoal(next)
    try { localStorage.setItem('novel-chapter-goal', String(next)) } catch { /* ignore */ }
    if (projectId) {
      void db.setSettingFor(projectId, 'goalChapter', next)
      window.dispatchEvent(new CustomEvent(CHAPTER_GOAL_EVENT, { detail: { projectId, value: next } }))
    }
  }, [projectId])

  const cycleGoal = useCallback(() => {
    const idx = CHAPTER_GOAL_PRESETS.indexOf(chapterGoal as (typeof CHAPTER_GOAL_PRESETS)[number])
    const next = CHAPTER_GOAL_PRESETS[(idx + 1) % CHAPTER_GOAL_PRESETS.length]
    setChapterGoalValue(next)
  }, [chapterGoal, setChapterGoalValue])

  const [speedTracker, setSpeedTracker] = useState(createSpeedTracker)
  const wordMode = wordCountModeOf(withPunct)
  const chapterWords = useMemo(() => countWords(draftContent, wordMode), [draftContent, wordMode])
  const lastTrackedId = useRef<string | null>(null)
  useEffect(() => {
    if (!activeId) return
    if (lastTrackedId.current !== activeId) {
      lastTrackedId.current = activeId
      setSpeedTracker(recordWordSample(createSpeedTracker(), chapterWords))
      return
    }
    setSpeedTracker(prev => recordWordSample(prev, chapterWords))
  }, [activeId, chapterWords])
  const wordsPerHour = useMemo(() => computeWordsPerHour(speedTracker), [speedTracker])

  const [selSpan, setSelSpan] = useState<{ start: number; end: number }>({ start: 0, end: 0 })
  const syncSelSpan = useCallback(() => {
    const ta = taRef.current
    if (!ta) return
    const start = ta.selectionStart ?? 0
    const end = ta.selectionEnd ?? 0
    setSelSpan(prev => (prev.start === start && prev.end === end ? prev : { start, end }))
  }, [taRef])
  const selectedWords = useMemo(() => {
    if (selSpan.end <= selSpan.start) return 0
    return countWords(draftContent.slice(selSpan.start, selSpan.end), wordMode)
  }, [draftContent, selSpan, wordMode])

  // ---- A2: 听书状态提升 + 朗读段高亮 + 自动居中滚屏 + 防抢滚动 + 4.1.6 跨章连续朗读 ----
  const [ttsOpen, setTtsOpen] = useState(false)
  const [ttsPlayRequest, setTtsPlayRequest] = useState<TtsPlayRequest | null>(null)
  const [ttsActiveSeg, setTtsActiveSeg] = useState<TtsSegment | null>(null)
  const [ttsAutoNext, setTtsAutoNext] = usePersistedBool('editor-tts-auto-next', false)
  const pendingAutoPlayRef = useRef<{ originChapterId: string | null; chapterId: string; nonce: number } | null>(null)
  const [manualScrollPaused, setManualScrollPaused] = useState(false)
  const manualPauseUntil = useRef(0)
  const manualPauseTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const playNonce = useRef(0)

  const cancelAutoNext = useCallback(() => { pendingAutoPlayRef.current = null }, [])
  const armAutoPlayChapter = useCallback((targetChapterId: string) => {
    pendingAutoPlayRef.current = { originChapterId: activeId, chapterId: targetChapterId, nonce: ++playNonce.current }
  }, [activeId])
  useEffect(() => {
    const pending = pendingAutoPlayRef.current
    if (!pending) return
    if (!ttsOpen || (activeId !== pending.originChapterId && activeId !== pending.chapterId)) {
      pendingAutoPlayRef.current = null
      return
    }
    if (activeId !== pending.chapterId || !draftContent.trim()) return
    pendingAutoPlayRef.current = null
    setTtsPlayRequest({ nonce: pending.nonce, start: 0 })
  }, [activeId, draftContent, ttsOpen])

  useEffect(() => {
    const ta = taRef.current
    if (!ta || !ttsOpen) return
    const pauseAuto = () => {
      manualPauseUntil.current = Date.now() + 3000
      setManualScrollPaused(true)
      if (manualPauseTimer.current) clearTimeout(manualPauseTimer.current)
      manualPauseTimer.current = setTimeout(() => setManualScrollPaused(false), 3000)
    }
    ta.addEventListener('wheel', pauseAuto, { passive: true })
    ta.addEventListener('pointerdown', pauseAuto, { passive: true })
    return () => {
      ta.removeEventListener('wheel', pauseAuto)
      ta.removeEventListener('pointerdown', pauseAuto)
      if (manualPauseTimer.current) { clearTimeout(manualPauseTimer.current); manualPauseTimer.current = null }
    }
  }, [taRef, ttsOpen])

  useEffect(() => {
    if (!ttsActiveSeg || Date.now() < manualPauseUntil.current) return
    const ta = taRef.current
    if (!ta) return
    ta.scrollToOffset(ttsActiveSeg.start, 'center')
  }, [ttsActiveSeg, taRef])

  // ---- A3: 段落聚焦 ----
  const [focusDim, setFocusDim] = usePersistedBool('editor-focus-dim', false)

  // ---- B2: 双栏分屏对照 + B3 最近章节 ----
  const [splitOpen, setSplitOpen] = usePersistedBool('editor-split-ref', false)
  const splitDocked = wrapW >= 1160
  const toggleSplit = useCallback(() => {
    setSplitOpen(prev => {
      const next = !prev
      if (next) setShowRefs(false)
      return next
    })
  }, [setShowRefs, setSplitOpen])

  useEffect(() => {
    if (showRefs && splitOpen) setSplitOpen(false)
  }, [showRefs, splitOpen, setSplitOpen])

  const [recentChapters, setRecentChapters] = useState<RecentChapterEntry[]>([])
  useEffect(() => {
    if (!activeId) return
    setRecentChapters(prev => pushRecentChapter(prev, activeId))
  }, [activeId])
  useEffect(() => {
    const valid = new Set(chapters.map(c => c.id))
    setRecentChapters(prev => pruneRecentChapters(prev, valid))
  }, [chapters])

  const jumpRecent = useCallback((dir: -1 | 1) => {
    const target = pickAdjacentRecentChapter(recentChapters, activeId, dir)
    if (target) openChapter(target)
  }, [recentChapters, activeId, openChapter])

  // ---- B4 / C1: 批注 / 废稿 / 节拍 ----
  const aux = useChapterAuxStores(projectId, activeId, draftContent)
  const [beatsOpen, setBeatsOpen] = usePersistedBool('editor-beats-open', false)
  const [contextTabRequest, setContextTabRequest] = useState<{ nonce: number; tab: ContextTab } | null>(null)
  const tabNonce = useRef(0)

  const openContextTab = useCallback((tab: ContextTab) => {
    setSplitOpen(false)
    setShowRefs(true)
    setContextTabRequest({ nonce: ++tabNonce.current, tab })
  }, [setShowRefs, setSplitOpen])

  // ---- C2: 实时文体遥测 ----
  const [styleWarnOn, setStyleWarnOn] = usePersistedBool('editor-style-warn', false)
  const [badHabits, setBadHabits] = useState<string[]>([])
  useEffect(() => {
    void db.getFormData('style').then(data => {
      const key = Object.keys(data ?? {}).find(k => k.endsWith('::已知坏习惯清单'))
      setBadHabits(key ? parseBadHabitWords(String(data[key] ?? '')) : [])
    }).catch(() => undefined)
  }, [projectId, activeId])

  const [telemetry, setTelemetry] = useState<ProseTelemetryResult | null>(null)
  const telSeq = useRef(0)
  useEffect(() => {
    if (!loaded || !activeId) { setTelemetry(null); return }
    const timer = setTimeout(() => {
      const seq = ++telSeq.current
      void runComputeTask('editor:proseTelemetry', { text: draftContent, badHabits })
        .then(res => { if (seq === telSeq.current) setTelemetry(res) })
        .catch(() => undefined)
    }, 600)
    return () => clearTimeout(timer)
  }, [loaded, activeId, draftContent, badHabits])

  // ---- A4: 选区悬浮条 + 颉文姬外部请求 ----
  const selBar = useEditorSelectionBar({ enabled: loaded && !!activeId, taRef, chapterId: activeId, withPunct })
  const [jieWenJiAction, setJieWenJiAction] = useState<JieWenJiActionRequest | null>(null)
  const jwNonce = useRef(0)

  const triggerSelectionRewrite = useCallback((act: SelectionRewriteAction, range: { start: number; end: number }) => {
    if (isAiAssistOnly()) { showToast(AI_ASSIST_ONLY_HINT, 'info'); return }
    selRef.current = range
    setJieWenJiOpen(true)
    setJieWenJiAction({
      nonce: ++jwNonce.current,
      mode: 'edit',
      instruction: act === '去AI味' ? '润色' : act,
      ...(act === '去AI味' ? { extraRequirement: '去除套话与AI腔，保持人物口吻自然克制、句式有长短变化。' } : {}),
    })
  }, [selRef, setJieWenJiOpen])

  const triggerReadSelection = useCallback((range: { start: number; end: number }) => {
    setTtsOpen(true)
    setTtsPlayRequest({ nonce: ++playNonce.current, start: range.start, end: range.end })
  }, [])

  const triggerMoveToScratchpad = useCallback((range: { start: number; end: number }) => {
    const ta = taRef.current
    if (!ta || range.end <= range.start) return
    const selected = ta.value.slice(range.start, range.end)
    if (!selected.trim()) return
    void aux.scratchpadCtrl.addClip(selected).then(ok => {
      if (!ok) return
      if (taRef.current !== ta || ta.value.slice(range.start, range.end) !== selected) {
        showToast('已保存到废稿暂存匣；正文已变化，未自动删去原文', 'info')
        return
      }
      ta.focus()
      ta.replaceRange(range.start, range.end, '', range.start, range.start)
      selRef.current = { start: range.start, end: range.start }
      showToast('已移入本章废稿暂存匣（支持 Ctrl+Z 撤销）', 'success')
    })
  }, [aux.scratchpadCtrl, selRef, taRef])

  // ---- B1: 行内实体速览 ----
  const [entityPeek, setEntityPeek] = useState<EntityPeekState | null>(null)
  const openEntityPeekAt = useCallback((offset: number) => {
    const hit = findEntityAtOffset(draftContent, offset, refNames)
    if (!hit) { setEntityPeek(null); return false }
    const { left, top } = measureCaretPopup(taRef.current, hit.start, 332, 200, { left: 24, top: 24 })
    setEntityPeek({ hit: hit.item, left, top })
    return true
  }, [draftContent, refNames, taRef])

  const closeEntityPeek = useCallback(() => {
    setEntityPeek(null)
    requestAnimationFrame(() => taRef.current?.focus({ preventScroll: true }))
  }, [taRef])

  const pinRefToChapter = useCallback((ref: RecordRef) => {
    if (!activeId) return
    const key = chapterContextSettingKey(activeId)
    let already = false
    const owner = captureOwnedOperation(projectId)
    void mutateChapterSetting(
      projectId,
      key,
      raw => normalizeChapterContextBinding(raw, projectId),
      cur => {
        if (cur.pinnedRefs.some(r => r.kind === ref.kind && r.tabId === ref.tabId && r.id === ref.id)) {
          already = true
          return cur
        }
        return { ...cur, pinnedRefs: [...cur.pinnedRefs, ref], updatedAt: Date.now() }
      },
      owner,
    ).then(() => {
      showToast(already ? '已在「本章资料」中固定' : '已固定到「本章资料」', already ? 'info' : 'success')
    }).catch(() => {
      showToast('固定资料失败，请稍后重试', 'error')
    })
  }, [projectId, activeId])

  // ---- C4: 斜杠命令 ----
  const onSlashAction = useCallback((id: SlashActionId) => {
    if (id === 'focus-dim') setFocusDim(!focusDim)
    else if (id === 'typewriter') { const n = !typewriter; setTypewriter(n); try { localStorage.setItem('novel-typewriter', n ? '1' : '0') } catch { /* ignore */ } }
    else if (id === 'split') toggleSplit()
    else if (id === 'notes') openContextTab('notes')
    else if (id === 'scratchpad') openContextTab('scratchpad')
    else if (id === 'beats') setBeatsOpen(!beatsOpen)
    else if (id === 'format') setModal('format')
  }, [beatsOpen, focusDim, openContextTab, setBeatsOpen, setFocusDim, setModal, setTypewriter, toggleSplit, typewriter])

  const slash = useEditorSlashMenu({
    enabled: loaded && !!activeId, taRef, selRef,
    onContentChange, onExecute: onSlashAction, chapterId: activeId,
  })
  const existingEntityNames = useMemo(() => new Set(refNames.map(r => r.name)), [refNames])

  // ---- 统一装饰区间合流（直接驱动 CM6 DecorationSet） ----
  const noteRanges = useMemo<TextDecorationRange[]>(() => {
    const out: TextDecorationRange[] = []
    for (const n of aux.notesCtrl.notes) {
      if (n.resolved) continue
      const loc = locateChapterNote(n, draftContent)
      if (loc.status !== 'orphaned' && loc.length > 0) {
        out.push({ start: loc.offset, end: loc.offset + loc.length, kind: 'note-anchor' })
      }
    }
    return out
  }, [aux.notesCtrl.notes, draftContent])

  // 4.1.0：定位高亮（搜索 / 校对定位 / 批注 / 状态栏诊断 / 提及跳转共用）
  const locateRanges = useLocateHighlight(activeId, draftContent)

  const decorationActive = Boolean(
    highlightOn || focusDim || ttsActiveSeg || noteRanges.length > 0 || aiSpans.length > 0
    || locateRanges.length > 0
    || (styleWarnOn && (telemetry?.styleWarnRanges.length ?? 0) > 0),
  )

  const decorationRanges = useMemo<TextDecorationRange[]>(() => {
    if (!decorationActive) return []
    const all: TextDecorationRange[] = []
    if (highlightOn) all.push(...refRanges)
    if (focusDim) {
      const pr = getParagraphRangeForSelection(draftContent, selSpan.start, selSpan.end)
      if (pr) all.push({ start: pr.start, end: pr.end, kind: 'focus-active' })
    }
    if (ttsActiveSeg) all.push({ start: ttsActiveSeg.start, end: ttsActiveSeg.end, kind: 'tts-active' })
    if (noteRanges.length > 0) all.push(...noteRanges)
    for (const sp of aiSpans) {
      if (sp.end > sp.start) all.push({ start: sp.start, end: sp.end, kind: 'ai-generated', meta: sp.mode })
    }
    if (styleWarnOn && telemetry?.styleWarnRanges.length) {
      for (const r of telemetry.styleWarnRanges) {
        if (!r.meta || draftContent.slice(r.start, r.end) === r.meta) all.push(r)
      }
    }
    if (locateRanges.length > 0) all.push(...locateRanges)
    return all
  }, [decorationActive, highlightOn, refRanges, focusDim, draftContent, selSpan.start, selSpan.end, ttsActiveSeg, noteRanges, aiSpans, styleWarnOn, telemetry, locateRanges])

  const locateRange = useCallback((start: number, end: number) => {
    const ta = taRef.current
    if (!ta) return
    ta.focus()
    ta.setSelectionRange(start, end)
    syncSelSpan()
    ta.scrollToOffset(start, 'center')
    if (activeId) showLocateHighlight({ chapterId: activeId, start, end, content: draftContent })
  }, [syncSelSpan, taRef, activeId, draftContent])

  return {
    chapterGoal, setChapterGoalValue, cycleGoal, wordsPerHour, sessionNetWords: speedTracker.sessionNetWords,
    selectedWords, syncSelSpan,
    ttsOpen, setTtsOpen, ttsPlayRequest, manualScrollPaused, setTtsActiveSeg,
    ttsAutoNext, setTtsAutoNext, cancelAutoNext, armAutoPlayChapter,
    focusDim, setFocusDim,
    splitOpen, setSplitOpen, splitDocked, toggleSplit,
    recentChapters, jumpRecent,
    ...aux, beatsOpen, setBeatsOpen,
    contextTabRequest, openContextTab,
    telemetry, styleWarnOn, setStyleWarnOn,
    selBar, jieWenJiAction,
    expandBeatWithAi: (beatText: string) => {
      if (isAiAssistOnly()) { showToast(AI_ASSIST_ONLY_HINT, 'info'); return }
      setJieWenJiOpen(true)
      setJieWenJiAction({ nonce: ++jwNonce.current, mode: 'edit', beatText })
    },
    openJieWenJiPost: () => {
      setJieWenJiOpen(true)
      setJieWenJiAction({ nonce: ++jwNonce.current, mode: 'post' })
    },
    expandBeatWithWcp: (beatText: string) => {
      void copyText(beatText, '已复制节拍内容')
      openWcpExport('chapter-continue')
    },
    triggerSelectionRewrite, triggerReadSelection, triggerMoveToScratchpad,
    entityPeek, openEntityPeekAt, closeEntityPeek, pinRefToChapter,
    slash, existingEntityNames,
    decorationActive, decorationRanges, locateRange,
  }
}
