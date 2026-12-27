import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { writerBudgetFor } from '@/lib/ai/aiWriterBudget'
import { PLOT_TYPE_COLORS } from '@/lib/settings/palette'
import { useMonoTheme } from '@/lib/settings/useMonoTheme'
import { monoCardBorder } from '@/lib/settings/monoMarks'
import type { FocusEvent as RFocusEvent, KeyboardEvent as RKeyboardEvent, PointerEvent as RPointerEvent } from 'react'
import { Loader2, Eraser, Sparkles, GitBranch, X, LayoutGrid, Undo2, Pencil } from 'lucide-react'
import { popPlotUndo, pushPlotUndo, runSequentialWithAbort, withCardEdit } from '@/components/outline/plotCanvasSession'
import { PlotCanvasHeader, type PlotLegendEntry } from '@/components/outline/PlotCanvasHeader'
import { PlotCanvasConnHandles, PlotCanvasEmptyState, PlotCanvasSvgEdges } from '@/components/outline/PlotCanvasOverlays'
import * as db from '@/lib/db'
import { canvasLeaseKey, registerFormEditor, waitForAgentForm } from '@/lib/agentHost/formLease'
import type { TableRow, TabDef, Volume } from '@/lib/types'
import { buildLedgerTreeGroups } from '@/lib/outline/chapterTreePicker'
import { ChapterTreePicker } from '@/components/common/ChapterTreePicker'
import { connKindOf, nextConnKind, type PlotConn } from '@/lib/outline/plotEdgeRoute'
import { aiBriefing } from '@/lib/ai/aiTasks'
import { buildUiProjectContext as buildProjectContext } from '@/lib/ai/aiContextUi'
import { STORY_TEMPLATES, getStoryTemplate } from '@/lib/outline/storyStructures'
import { useAIReady } from '@/lib/ai/useAIReady'
import { useAcpWriting } from '@/lib/agentHost/useAcpWriting'
import { acpGateMessage, acpGatedText } from '@/lib/agentHost/acpGate'
import { confirmDialog, showToast } from '@/components/dialogs/dialogs'
import TempAttachmentPicker from '@/components/ai/TempAttachmentPicker'
import { Button } from '@/components/common/Button'
import { usePersistedBool } from '@/lib/settings/uiPrefs'
import { currentUiZoom } from '@/lib/settings/theme'
import { dataDigestOf } from '@/lib/creative/plotCandidates'


// 🔴 'beat'（结构节拍）只由「按模板铺节点」本地生成（2.5.0 · A1），**不进 HEADER_TO_TYPE**
//    —— AI 章节简报解析永远不产 beat 卡，两套来源互不污染。
// 🔴 'idea'（灵感融合，2.5.1 · A3）只由灵感夹的「融合为情节卡」生成（同 beat 规则），
//    **不进 HEADER_TO_TYPE** —— AI 简报解析永远不会产 idea 卡。
type CardType = 'foreshadow' | 'hook' | 'character' | 'next' | 'beat' | 'idea'
interface CardItem { id: string; chapter: string; type: CardType; text: string; x: number; y: number; /** 灵感融合卡（idea）的溯源编号（1 起，指向融合时勾选的灵感条目）；旧快照无此字段 */ basedOn?: number[]; /** 3.7.0 · W2：推演卡的来源章节台账行 id 与生成时的那一行摘要；旧快照无此字段 */ basedOnId?: string; basedOnDigest?: string }
type Conn = PlotConn
interface PlotPersist { selected: string[]; cards: CardItem[]; conns: Conn[] }
/** 卡片内联编辑：标题 = 头部归属文本（chapter），要点 = 卡片正文 */
interface CardEdit { id: string; field: 'title' | 'body'; title: string; text: string }

const TYPE_META: Record<CardType, { label: string; color: string }> = {
  foreshadow: { label: '待办伏笔', color: PLOT_TYPE_COLORS.foreshadow },
  hook: { label: '钩子爽点', color: PLOT_TYPE_COLORS.hook },
  character: { label: '角色状态', color: PLOT_TYPE_COLORS.character },
  next: { label: '下一章衔接', color: PLOT_TYPE_COLORS.next },
  beat: { label: '结构节拍', color: PLOT_TYPE_COLORS.beat },
  idea: { label: '灵感融合', color: PLOT_TYPE_COLORS.idea },
}
/** 类型在色板中的固定次序 —— mono 下按它分配边框线型（保证六类互不相同） */
const TYPE_ORDER = Object.keys(TYPE_META)
const LEGEND_ITEMS: PlotLegendEntry[] = TYPE_ORDER.map(k => ({ key: k, ...TYPE_META[k as CardType] }))
const typeIndexOf = (t: CardType) => { const i = TYPE_ORDER.indexOf(t); return i < 0 ? 0 : i }

const HEADER_TO_TYPE: Record<string, CardType> = {
  '待办伏笔': 'foreshadow', '钩子与爽点': 'hook', '角色状态提醒': 'character', '下一章衔接': 'next',
}

const CARD_W = 260
/**
 * 🔴 3.1.2：卡片坐标下限（载入自愈用）。
 *
 * 为什么需要：卡片以 (x,y) 为**中心**渲染（`-translate-x-1/2 -translate-y-1/2`），
 * 而滚动容器的 `scrollLeft` 到不了负数 ⇒ x < 130 的卡片左缘被裁、y 过小则上缘被裁。
 * `generate()` / `layBeats()` 的新卡本就落在 170 起，这里兜的是**旧快照**——
 * 3.1.2 前的示范项目种子把首列放在 x=80，「待办伏笔」四个字被啃得只剩「伏」右半边＋「笔」。
 * 拖拽钳制（x ≥ 138 / y ≥ 40）管得住今后的新位置，管不住已经落库的旧数据。
 */
const MIN_CARD_X = CARD_W / 2 + 40
const MIN_CARD_Y = 70
/** 卡片外接框留白：右/下侧预留一屏内的余量，卡片超出可视区时画布才扩展并出现滚动条 */
const PAD_X = CARD_W / 2 + 60
const PAD_Y = 160
/** 画布可扩展上限（防止误拖出天文数字尺寸） */
const MAX_W = 8000
const MAX_H = 6000

function parseBriefing(report: string, chapter: string): Omit<CardItem, 'id' | 'x' | 'y'>[] {
  const cards: Omit<CardItem, 'id' | 'x' | 'y'>[] = []
  const blocks = report.split(/^##\s+/m).slice(1)
  for (const block of blocks) {
    const nl = block.indexOf('\n')
    const header = (nl >= 0 ? block.slice(0, nl) : block).trim()
    const type = HEADER_TO_TYPE[header]
    if (!type) continue
    const body = nl >= 0 ? block.slice(nl + 1) : ''
    const lines = body.split('\n').map(l => l.replace(/^[-·*]\s*/, '').trim()).filter(Boolean)
    for (const line of lines) {
      if (line.length < 2) continue
      cards.push({ chapter, type, text: line })
    }
  }
  return cards
}

export default function PlotCanvas({ tab }: { tab: TabDef }) {
  const ai = useAIReady()
  // 3.5.6：ACP 就绪时「生成推演」走 Agent（复用 briefing 同一条管线），不再要求 API 模型。
  const acpWriting = useAcpWriting()
  const writingReady = ai.ready || !!acpWriting?.ready
  const [chapters, setChapters] = useState<TableRow[]>([])
  const [volumes, setVolumes] = useState<Volume[]>([])
  const [selected, setSelected] = useState<Set<string>>(new Set())
  // 🔴 mono（3.1.1）：卡片类型色失效 ⇒ 改由**边框线型 × 粗细**承载（配合头部已有的类型名文字）
  const mono = useMonoTheme()
  const ink = 'rgb(var(--ink-100))'
  const [cards, setCards] = useState<CardItem[]>([])
  const [dragCard, setDragCard] = useState<{ id: string; x: number; y: number } | null>(null)
  const dragCardRef = useRef<{ id: string; x: number; y: number } | null>(null)
  const cardById = useMemo(() => new Map(cards.map(c => [c.id, c])), [cards])
  /** 3.7.0 · W2：来源台账行的当前摘要（画布卡「来源已变化」只读角标；不改卡、不删卡） */
  const sourceDigests = useMemo(() => new Map(chapters.map(c => [c.id, dataDigestOf(c.data)])), [chapters])
  const [conns, setConns] = useState<Conn[]>([])
  const [connectMode, setConnectMode] = useState(false)
  const [pendingConn, setPendingConn] = useState<string | null>(null)
  const [generating, setGenerating] = useState<{ i: number; total: number } | null>(null)
  /** 推演信息密度：完整=章节全要素（准/慢/费 token）；简略=只喂「章节压缩摘要」（约原文 1/10，快/省 token） */
  const [briefMode, setBriefMode] = usePersistedBool('plot-canvas-brief-mode', false)
  /** 2.5.0 · A1：结构模板铺节点的临时选择（一次性动作不持久化 —— 铺出的卡片已进 plotCanvas 快照） */
  const [beatTplId, setBeatTplId] = useState('')
  /** 滚动容器可视尺寸（画布默认就这么大，不再固定硬撑滚动条） */
  const [vp, setVp] = useState({ w: 1200, h: 800 })
  const [panning, setPanning] = useState(false)
  const scrollRef = useRef<HTMLDivElement>(null)
  const dragRef = useRef<
    | { kind: 'card'; id: string; startX: number; startY: number; origX: number; origY: number; moved: boolean }
    | { kind: 'pan'; startX: number; startY: number; origLeft: number; origTop: number }
    | null
  >(null)
  const loadedRef = useRef(false)
  const saveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  /** 最新待落库快照 + 是否有未落库改动 —— 卸载冲刷用（不能读卸载那一刻闭包里的 state，那是旧值） */
  const snapRef = useRef<PlotPersist>({ selected: [], cards: [], conns: [] })
  const dirtyRef = useRef(false)
  /** C2：本地单步撤销栈（仅本次画布会话；不落库、不持久化，卸载即丢） */
  type CanvasSnapshot = { cards: CardItem[]; conns: Conn[] }
  const undoRef = useRef<CanvasSnapshot[]>([])
  const [undoDepth, setUndoDepth] = useState(0)
  /** C2：卡片标题/要点的内联编辑（Enter/失焦提交，Esc 取消；编辑期间禁止拖拽） */
  const [editing, setEditing] = useState<CardEdit | null>(null)
  const editingRef = useRef<CardEdit | null>(null)
  /** Esc 先把编辑态置空，随后输入框失焦 —— 用这个标记拦住那次「失焦提交」 */
  const cancelEditRef = useRef(false)
  /** 异步生成结束时取「当时的画布」做撤销快照（闭包里的 state 可能已过期） */
  const cardsRef = useRef(cards)
  const connsRef = useRef(conns)
  cardsRef.current = cards
  connsRef.current = conns
  /** 生成本次的取消器；卸载 / 切项目时中止，避免在已卸载组件上继续发请求 */
  const genAbortRef = useRef<AbortController | null>(null)

  const rememberCanvas = useCallback((snapshot?: CanvasSnapshot) => {
    undoRef.current = pushPlotUndo(undoRef.current, snapshot ?? { cards, conns })
    setUndoDepth(undoRef.current.length)
  }, [cards, conns])

  const undoCanvas = useCallback(() => {
    const popped = popPlotUndo(undoRef.current)
    if (!popped) return
    undoRef.current = popped.rest
    setUndoDepth(popped.rest.length)
    setCards([...popped.snapshot.cards])
    setConns([...popped.snapshot.conns])
    setPendingConn(null)
    setConnectMode(false)
    editingRef.current = null
    setEditing(null)
  }, [])

  const beginCardEdit = useCallback((c: CardItem, field: CardEdit['field']) => {
    const next: CardEdit = { id: c.id, field, title: c.chapter, text: c.text }
    cancelEditRef.current = false
    editingRef.current = next
    setEditing(next)
  }, [])

  const updateEditDraft = (patch: Partial<Pick<CardEdit, 'title' | 'text'>>) => {
    const cur = editingRef.current
    if (!cur) return
    const next = { ...cur, ...patch }
    editingRef.current = next
    setEditing(next)
  }

  const commitCardEdit = useCallback(() => {
    const ed = editingRef.current
    if (!ed) return
    editingRef.current = null
    setEditing(null)
    const { cards: next, changed } = withCardEdit(cardsRef.current, ed.id, ed.title.trim(), ed.text.trim())
    if (!changed) return
    rememberCanvas()
    setCards(next)
  }, [rememberCanvas])

  const cancelCardEdit = useCallback(() => {
    cancelEditRef.current = true
    editingRef.current = null
    setEditing(null)
  }, [])

  const onEditBlur = useCallback((e: RFocusEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    if (cancelEditRef.current) { cancelEditRef.current = false; return }
    const nextTarget = e.relatedTarget as HTMLElement | null
    if ((nextTarget?.dataset?.cardEdit || nextTarget?.dataset?.cardEditBtn) && e.currentTarget.closest('[data-plot-card]')?.contains(nextTarget)) return
    commitCardEdit()
  }, [commitCardEdit])

  const onEditKeyDown = (e: RKeyboardEvent<HTMLInputElement | HTMLTextAreaElement>, field: CardEdit['field']) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      cancelCardEdit()
      return
    }
    if (e.key === 'Enter' && !e.nativeEvent.isComposing && (field === 'title' || !e.shiftKey)) {
      e.preventDefault()
      commitCardEdit()
    }
  }

  // 载入章节 + 从项目库恢复推演快照（切页 / 重启后内容不丢）
  useEffect(() => {
    let alive = true
    const pid = db.getCurrentProjectId()
    // 画布有 300ms 防抖与卸载冲刷：打开期间不允许 Agent 改画布（页面租约）。
    const release = registerFormEditor(pid, canvasLeaseKey)
    void (async () => {
      // 若 Agent 正在写画布，先等它落盘再读，避免读到半旧数据后用本地状态覆盖。
      await waitForAgentForm(pid, canvasLeaseKey)
      if (!alive) return
      void db.getAllChapterLedgerRows().then(setChapters)
      void db.getAllVolumes().then(setVolumes)
      const p = await db.getSetting<PlotPersist>('plotCanvas', { selected: [], cards: [], conns: [] })
      if (!alive) return
      if (p.selected) setSelected(new Set(p.selected))
      // 🔴 3.1.2：旧快照坐标自愈 —— 会把滚出可见区的卡片挪回可见区内（见 MIN_CARD_* 注释）。
      //    只挪「越界」的卡，正常坐标一个像素都不动；自愈后的值随下次改动自动落库。
      if (p.cards) setCards(p.cards.map(c => ({
        ...c,
        x: Math.max(MIN_CARD_X, c.x ?? MIN_CARD_X),
        y: Math.max(MIN_CARD_Y, c.y ?? MIN_CARD_Y),
      })))
      if (p.conns) setConns(p.conns)
      loadedRef.current = true
    })()
    return () => { alive = false; release() }
  }, [])

  // 任何改动后（载入完成后）自动落库，形成持久化的推演快照
  useEffect(() => {
    if (!loadedRef.current) return
    snapRef.current = { selected: [...selected], cards, conns }
    dirtyRef.current = true
    clearTimeout(saveTimer.current)
    saveTimer.current = setTimeout(() => {
      saveTimer.current = undefined
      dirtyRef.current = false
      void db.setSetting('plotCanvas', snapRef.current)
    }, 300)
    return () => clearTimeout(saveTimer.current)
  }, [selected, cards, conns])

  /**
   * 2.6.3 · 跨页签草稿存活：**卸载时把还没落库的快照冲刷掉**。
   *
   * 🔴 上面那个 effect 的清理只做了 `clearTimeout` —— 而 `App.tsx` 是「切页签即卸载组件」，
   *    若正好在 300ms 防抖窗口内改过（拖完卡片 / 连完线立刻切走），这次改动就**再也写不进去**。
   *    这里补一次立即写入；取 ref 里的最新快照，不能读 state（卸载时闭包拿到的是旧值）。
   */
  useEffect(() => () => {
    if (!dirtyRef.current) return
    clearTimeout(saveTimer.current)
    saveTimer.current = undefined
    dirtyRef.current = false
    void db.setSetting('plotCanvas', snapRef.current)
  }, [])

  // C2：卸载（切页签 / 切项目）即中止在途生成；已生成的整批卡片按下方逻辑安全落回。
  useEffect(() => () => { genAbortRef.current?.abort() }, [])

  // 可视尺寸实测（容器变化时跟随）
  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const measure = () => {
      const w = el.clientWidth; const h = el.clientHeight
      if (w > 0 && h > 0) {
        setVp(prev => (Math.abs(prev.w - w) < 1 && Math.abs(prev.h - h) < 1 ? prev : { w, h }))
      }
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  /** 画布尺寸 = 可视尺寸，卡片超出时按外接框扩展（此时才出现滚动条） */
  const canvas = useMemo(() => {
    let needW = 0; let needH = 0
    for (const c of cards) {
      const cx = dragCard?.id === c.id ? dragCard.x : c.x
      const cy = dragCard?.id === c.id ? dragCard.y : c.y
      needW = Math.max(needW, cx + PAD_X)
      needH = Math.max(needH, cy + PAD_Y)
    }
    return {
      w: Math.min(MAX_W, Math.max(vp.w, Math.ceil(needW))),
      h: Math.min(MAX_H, Math.max(vp.h, Math.ceil(needH))),
    }
  }, [cards, dragCard, vp])

  const ledgerGroups = useMemo(() => buildLedgerTreeGroups(chapters, volumes), [chapters, volumes])
  const toggleChapter = (id: string) =>
    setSelected(prev => { const n = new Set(prev); n.has(id) ? n.delete(id) : n.add(id); return n })
  const toggleGroupChapters = (ids: string[], selectAll: boolean) =>
    setSelected(prev => {
      const n = new Set(prev)
      for (const id of ids) selectAll ? n.add(id) : n.delete(id)
      return n
    })

  const generate = async () => {
    if (!writingReady || generating) return
    const chosen = chapters.filter(c => selected.has(c.id))
    if (chosen.length === 0) { showToast('请先在左侧选择至少一个章节', 'info'); return }
    showToast('AI 生成推演需要 30–90 秒，请耐心等待（并非卡死）', 'info')
    const controller = new AbortController()
    genAbortRef.current = controller
    setGenerating({ i: 0, total: chosen.length })
    // ACP 发送器：本次只发所选章节的要素/压缩摘要与设定资料，逐章各一次（确认由闸门按 Agent 记账）
    const acp = acpWriting?.ready ? { generation: acpWriting.generation, name: acpWriting.name } : null
    const acpText = acp
      ? acpGatedText({
          task: 'briefing',
          generation: acp.generation,
          title: '发送章节资料至 ACP Agent',
          message: acpGateMessage(acp.name, '所选各章的章节要素（或压缩摘要）与设定资料', '生成推演卡片'),
          agentName: acp.name,
          ask: confirmDialog,
          askOnce: true,
        })
      : undefined
    try {
      const projCtx = (await buildProjectContext({ budget: await writerBudgetFor('plot-canvas') })).text
      // 续接在已有卡片右侧，避免与旧推演重叠；首列从可见区内起排，避免最左一列被裁切
      const baseX = cards.length ? Math.max(...cards.map(c => c.x)) + 360 : CARD_W / 2 + 40
      const outcome = await runSequentialWithAbort(chosen, controller.signal, async (ch, i) => {
        setGenerating({ i: i + 1, total: chosen.length })
        const title = `章节：${ch.data['章节号'] || ''} ${ch.data['章节标题'] || ''}`
        // 简略模式：只喂「章节压缩摘要」（约原文 1/10；无摘要则回退完整要素并提示）；完整模式：章节全要素
        let ctx: string
        if (briefMode) {
          const s = (ch.data['一句话事件'] || '').trim()
          if (!s) {
            showToast(`第 ${i + 1} 章「${ch.data['章节标题'] || ''}」未填章节压缩摘要，已用完整要素推演`, 'info')
            ctx = [
              title,
              `出场人物：${ch.data['出场人物'] || ''}`,
              `埋设伏笔：${ch.data['埋设伏笔编号'] || ''}`,
              `回收伏笔：${ch.data['回收伏笔编号'] || ''}`,
            ].filter(Boolean).join('\n')
          } else {
            ctx = [title, `事件：${s}`].join('\n')
          }
        } else {
          ctx = [
            title,
            ch.data['一句话事件'] ? `事件：${ch.data['一句话事件']}` : '',
            ch.data['出场人物'] ? `出场人物：${ch.data['出场人物']}` : '',
            ch.data['埋设伏笔编号'] ? `埋设伏笔：${ch.data['埋设伏笔编号']}` : '',
            ch.data['回收伏笔编号'] ? `回收伏笔：${ch.data['回收伏笔编号']}` : '',
          ].filter(Boolean).join('\n')
        }
        try {
          const res = await aiBriefing(projCtx, ctx, {
            signal: controller.signal,
            ...(acpText ? { acpText } : {}),
          })
          if (controller.signal.aborted) return []
          const parsed = parseBriefing(res.report, ch.data['章节标题'] || ch.data['章节号'] || `第${i + 1}章`)
          // 自动布局：每章一列，卡片纵向堆叠
          const colX = baseX + i * 360
          return parsed.map((c, j) => ({
            ...c, id: `c${Date.now()}_${i}_${j}`, x: colX, y: 110 + j * 130,
            basedOnId: ch.id, basedOnDigest: dataDigestOf(ch.data),
          }))
        } catch (e) {
          // 主动中止不算失败，也不弹错误（已生成的部分照常保留）
          if (controller.signal.aborted) return []
          showToast(`第 ${i + 1} 章推演失败：${e instanceof Error ? e.message : String(e)}`, 'error')
          return []
        }
      })
      const newCards = outcome.results.flat()
      if (newCards.length > 0) {
        // 撤销快照取「追加前一刻」的画布：生成期间作者若拖过卡，撤销也只回退这次生成。
        rememberCanvas({ cards: cardsRef.current, conns: connsRef.current })
        setCards(prev => [...prev, ...newCards])
      }
      if (outcome.aborted) {
        showToast(newCards.length > 0
          ? `已中止生成：保留已生成的 ${newCards.length} 张卡片`
          : '已中止生成，未写入新卡片', 'info')
      } else {
        showToast(`已为 ${chosen.length} 章生成推演卡片`, 'success')
      }
    } catch (e) {
      if (!controller.signal.aborted) {
        showToast(`生成推演失败：${e instanceof Error ? e.message : String(e)}`, 'error')
      }
    } finally {
      if (genAbortRef.current === controller) genAbortRef.current = null
      setGenerating(null)
    }
  }

  const clearCanvas = async () => {
    if (!cards.length && !conns.length) return
    const ok = await confirmDialog({
      title: '清空推演本',
      message: `将清空画布上的全部 ${cards.length} 张卡片与 ${conns.length} 条连线。可用「撤销上一步」恢复本次清空，确认吗？`,
      confirmText: '确认清空',
      danger: true,
    })
    if (!ok) return
    rememberCanvas()
    editingRef.current = null
    setEditing(null)
    setCards([]); setConns([]); setPendingConn(null); setConnectMode(false)
    const el = scrollRef.current
    if (el) { el.scrollLeft = 0; el.scrollTop = 0 }
  }

  /**
   * 2.5.0 · A1「按模板铺节点」：把所选结构的节拍铺成卡片 —— **纯本地零 AI**。
   * 与推演卡可混排、可连线：作者常用法＝先铺节拍骨架，再连出全书走向，最后对照排细纲。
   * 布局：接在现有卡片最右侧（与 generate 同口径），每行 3 张网格排列；STC 15 拍＝3×5。
   */
  const layBeats = () => {
    const tpl = getStoryTemplate(beatTplId)
    if (!tpl) return
    const baseX = cards.length ? Math.max(...cards.map(c => c.x)) + 360 : CARD_W / 2 + 40
    const PER_ROW = 3
    const stepX = 300
    const stepY = 170
    const newCards: CardItem[] = tpl.beats.map((b, i) => ({
      id: `b${Date.now()}_${i}`,
      chapter: tpl.name,
      type: 'beat',
      text: `${b.name}（${b.from}%-${b.to}%）：${b.brief}`,
      x: Math.min(MAX_W - 40, baseX + (i % PER_ROW) * stepX),
      y: Math.min(MAX_H - 40, 110 + Math.floor(i / PER_ROW) * stepY),
    }))
    rememberCanvas()
    setCards(prev => [...prev, ...newCards])
    showToast(`已铺出「${tpl.name}」${tpl.beats.length} 个节拍卡（紫色）`, 'success')
  }

  const removeCard = (id: string) => {
    rememberCanvas()
    if (editingRef.current?.id === id) {
      editingRef.current = null
      setEditing(null)
    }
    setCards(prev => prev.filter(c => c.id !== id))
    setConns(prev => prev.filter(([a, b]) => a !== id && b !== id))
    setPendingConn(p => (p === id ? null : p))
  }

  const removeConn = (idx: number) => {
    rememberCanvas()
    setConns(prev => prev.filter((_, i) => i !== idx))
  }

  const cycleConnKind = (idx: number) => {
    rememberCanvas()
    setConns(prev => prev.map((c, i) => {
      if (i !== idx) return c
      const nextKind = nextConnKind(connKindOf(c))
      return [c[0], c[1], nextKind]
    }))
  }

  // ---------- 卡片拖拽 ----------
  const onCardDown = (e: RPointerEvent<HTMLDivElement>, id: string) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return
    if ((e.target as HTMLElement | null)?.closest?.('[data-card-edit-btn]')) return
    // 编辑中的卡片不响应拖拽（否则在输入框里选字会把卡片拖走）
    if (editingRef.current?.id === id) return
    if (connectMode) {
      e.stopPropagation()
      if (!pendingConn) { setPendingConn(id); return }
      if (pendingConn !== id) {
        const exists = conns.some(([a, b]) => (a === pendingConn && b === id) || (a === id && b === pendingConn))
        if (!exists) {
          rememberCanvas()
          setConns(prev => [...prev, [pendingConn, id, 'cause']])
        }
      }
      setPendingConn(null)
      return
    }
    const card = cardById.get(id)
    if (!card) return
    e.stopPropagation()
    ;(e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId)
    dragRef.current = { kind: 'card', id, startX: e.clientX, startY: e.clientY, origX: card.x, origY: card.y, moved: false }
  }

  // ---------- 空白处左键拖动 = 平移画布 ----------
  const onBgDown = (e: RPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return
    const el = scrollRef.current
    if (!el) return
    ;(e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId)
    dragRef.current = { kind: 'pan', startX: e.clientX, startY: e.clientY, origLeft: el.scrollLeft, origTop: el.scrollTop }
    setPanning(true)
  }

  const onCanvasMove = (e: RPointerEvent<HTMLDivElement>) => {
    const d = dragRef.current
    if (!d) return
    // 🔴 除界面缩放：clientX 是视口像素，而 scrollLeft/scrollTop 是 CSS 像素
    const z = currentUiZoom()
    const dx = (e.clientX - d.startX) / z; const dy = (e.clientY - d.startY) / z
    if (d.kind === 'pan') {
      const el = scrollRef.current
      if (!el) return
      el.scrollLeft = d.origLeft - dx
      el.scrollTop = d.origTop - dy
      return
    }
    if (!d.moved && Math.hypot(dx, dy) > 3) d.moved = true
    if (!d.moved) return
    const nextPos = {
      id: d.id,
      x: Math.max(CARD_W / 2 + 8, Math.min(MAX_W - 40, d.origX + dx)),
      y: Math.max(40, Math.min(MAX_H - 40, d.origY + dy)),
    }
    dragCardRef.current = nextPos
    setDragCard(nextPos)
  }
  const onCanvasUp = useCallback(() => {
    const d = dragRef.current
    const preview = dragCardRef.current
    dragRef.current = null
    dragCardRef.current = null
    setDragCard(null)
    setPanning(false)
    if (d?.kind === 'card' && d.moved && preview && preview.id === d.id) {
      setCards(prev => prev.map(c => (c.id === preview.id ? { ...c, x: preview.x, y: preview.y } : c)))
    }
  }, [])

  const cardCenter = (id: string) => {
    if (dragCard?.id === id) return { x: dragCard.x, y: dragCard.y }
    const c = cardById.get(id)
    return c ? { x: c.x, y: c.y } : { x: 0, y: 0 }
  }

  const scrollable = canvas.w > vp.w + 1 || canvas.h > vp.h + 1

  return (
    <div className="flex flex-col h-full min-h-0">
      {/* 顶部通栏标题条（与左侧「选择章节」窗口左缘对齐） */}
      <div data-guide="page-header" className="px-4 py-2.5 border-b border-ink-700/60 bg-ink-900/95 backdrop-blur shrink-0">
        <PlotCanvasHeader
          title={tab.name}
          cardCount={cards.length}
          connCount={conns.length}
          legend={LEGEND_ITEMS}
          mono={mono}
          ink={ink}
          connectMode={connectMode}
          onToggleConnectMode={() => { setConnectMode(v => !v); setPendingConn(null) }}
          onResetView={() => {
            const el = scrollRef.current
            if (!el) return
            if (!cards.length) { el.scrollTo({ left: 0, top: 0, behavior: 'smooth' }); return }
            const minX = Math.min(...cards.map(c => c.x))
            const minY = Math.min(...cards.map(c => c.y))
            el.scrollTo({ left: Math.max(0, minX - CARD_W / 2 - 24), top: Math.max(0, minY - 64), behavior: 'smooth' })
          }}
        />
      </div>

      {/* 主体：左章节选择 + 右推演画布（两列等高） */}
      <div data-plot-layout className="flex-1 flex min-h-0">
        {/* 左侧：章节选择 */}
        <div data-guide="plot-chapters" data-plot-sidebar className="w-64 shrink-0 border-r border-ink-700/70 bg-ink-900/90 flex flex-col min-h-0">
          <div className="px-3 py-2.5 border-b border-ink-700/60">
            <div className="flex items-center gap-2 text-ink-100 font-medium"><GitBranch size={14} className="text-amber" /> 选择章节</div>
            <div className="text-10 text-ink-500 mt-0.5">多选后点「生成推演」，复用颉文姬「本章写作简报」同一 AI 管线</div>
          </div>
          <ChapterTreePicker
            mode="multi"
            groups={ledgerGroups}
            selectedIds={selected}
            onToggleMulti={toggleChapter}
            onToggleGroupMulti={toggleGroupChapters}
            emptyText="暂无《章节总表》数据。"
            placeholder="搜索卷名或章节名…"
          />
          <div className="p-2 border-t border-ink-700 space-y-1.5">
            {/* 信息密度：完整（章节全要素）/ 简略（压缩摘要） */}
            <div className="flex items-center justify-between gap-1.5 text-10 text-ink-500 px-0.5">
              <span>推演信息</span>
              <div className="flex rounded-md overflow-hidden border border-ink-700">
                <Button variant="toggle" size="xs" selected={!briefMode} onClick={() => setBriefMode(false)} title="喂入章节全要素：推演更准，但耗时长、费 token">完整</Button>
                <Button variant="toggle" size="xs" selected={briefMode} onClick={() => setBriefMode(true)} title="只喂「章节压缩摘要」（约原文 1/10）：速度快、省 token，适合快速过方向">简略</Button>
              </div>
            </div>
            {/* 🆕 3.0.3：临时附加文件 —— 推演时可临时参考作者递进来的一份资料 */}
            <TempAttachmentPicker />
            <Button variant="primary" disabled={!writingReady || generating != null} onClick={() => void generate()} className="w-full flex items-center justify-center gap-1.5 disabled:opacity-40 disabled:cursor-not-allowed transition-colors">
              {generating ? <><Loader2 size={12} className="animate-spin" /> 生成中 {generating.i}/{generating.total}</> : <><Sparkles size={12} /> 生成推演</>}
            </Button>
            {generating && (
              <Button variant="secondary" size="md"
                onClick={() => { genAbortRef.current?.abort(); showToast('正在中止生成，已完成的章节会保留', 'info') }}
                className="w-full flex items-center justify-center">
                <X size={11} /> 中止生成（保留已完成）
              </Button>
            )}
            <Button onClick={() => void clearCanvas()} variant="danger" size="md" className="w-full flex items-center justify-center"><Eraser size={11} /> 清空推演本</Button>
            <Button variant="secondary" size="md" disabled={undoDepth === 0} onClick={undoCanvas}
              className="w-full flex items-center justify-center disabled:opacity-40 disabled:cursor-not-allowed"
              title="仅撤销本次画布会话里的上一步（卡片增删 / 连线 / 清空）；不会改动已保存的其它数据">
              <Undo2 size={11} /> 撤销上一步
            </Button>

            {/* 2.5.0 · A1 结构模板铺节点：纯本地零 AI；选择不持久化（铺出的卡片已进快照） */}
            <div className="flex items-center gap-1.5 text-10 text-ink-500 px-0.5 pt-1">
              <LayoutGrid size={10} /> 结构模板
            </div>
            <select value={beatTplId} onChange={e => setBeatTplId(e.target.value)}
              className="w-full bg-ink-800 border border-ink-700 rounded-md text-ink-100 text-11 px-2 py-1 outline-none focus:border-amber/40"
              title="选一套叙事结构模板，把节拍一键铺成画布卡片（不耗 AI）；可与推演卡混排、连线">
              <option value="">选择模板…</option>
              {STORY_TEMPLATES.map(t => (
                <option key={t.id} value={t.id}>{t.name}（{t.beats.length} 拍）</option>
              ))}
            </select>
            <Button variant="secondary" disabled={!beatTplId} onClick={layBeats}
              className="w-full px-3 rounded-md disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
              title="把所选模板的全部节拍铺成结构卡（卡片右上角显示模板名）；已铺的推演卡不受影响">
              <LayoutGrid size={11} /> 按模板铺节点
            </Button>

            {!writingReady && <div className="text-10 text-ink-500 text-center whitespace-pre-line">{'未配置模型或 ACP 连接，\n生成按钮已禁用'}</div>}
          </div>
        </div>

        {/* 右侧：推演本画布 */}
        <div data-guide="plot-surface" data-plot-surface className="flex-1 min-w-0 min-h-0">
          <div
            ref={scrollRef}
            className={`h-full bg-ink-900 relative ${scrollable ? 'overflow-auto' : 'overflow-hidden'}`}
          >
            <div
              className="relative"
              style={{
                width: canvas.w, height: canvas.h,
                // mono 下点格去掉 alpha（半透明黑=灰，违背严格二值）：改 1px 纯黑实心点
                backgroundImage: mono
                  ? 'radial-gradient(circle, rgb(var(--ink-100)) 1px, transparent 1px)'
                  : 'radial-gradient(circle, rgb(var(--graph-grid) / 0.18) 1px, transparent 1px)',
                backgroundSize: '26px 26px',
                cursor: panning ? 'grabbing' : 'grab',
              }}
              onPointerDown={onBgDown}
              onPointerMove={onCanvasMove}
              onPointerUp={onCanvasUp}
              onPointerCancel={onCanvasUp}
            >
              {/* 连线层 */}
              <PlotCanvasSvgEdges width={canvas.w} height={canvas.h} conns={conns} mono={mono} cardCenter={cardCenter} />

              {cards.map(c => {
                const meta = TYPE_META[c.type]
                const monoBorder = monoCardBorder(typeIndexOf(c.type))
                const isPending = pendingConn === c.id
                const px = dragCard?.id === c.id ? dragCard.x : c.x
                const py = dragCard?.id === c.id ? dragCard.y : c.y
                return (
                  <div
                    key={c.id}
                    data-plot-card={c.id}
                    onPointerDown={e => onCardDown(e, c.id)}
                    className={`group absolute w-[260px] -translate-x-1/2 -translate-y-1/2 rounded-lg border bg-ink-850 shadow-lg select-none ${connectMode ? 'cursor-pointer' : 'cursor-grab'}`}
                    style={{ left: px, top: py, borderColor: isPending ? (mono ? ink : meta.color) : 'rgb(var(--graph-grid))', boxShadow: isPending ? `0 0 0 2px ${mono ? ink : meta.color}` : undefined, ...(mono ? monoBorder : {}) }}
                  >
                    <div className="flex items-center gap-1.5 px-2.5 py-1.5 border-b border-ink-700 group-hover:pr-12 group-focus-within:pr-12 transition-[padding]" style={mono ? { borderTopWidth: monoBorder.borderWidth, borderTopStyle: monoBorder.borderStyle, borderTopColor: ink } : { borderTopColor: meta.color }}>
                      {mono
                        ? <span className="w-2.5 h-2.5 shrink-0 inline-block rounded-sm" style={{ borderStyle: monoBorder.borderStyle, borderWidth: monoBorder.borderWidth, borderColor: ink }} />
                        : <span className="w-2 h-2 rounded-full inline-block shrink-0" style={{ background: meta.color }} />}
                      <span className="text-10 font-medium" style={{ color: mono ? ink : meta.color }}>{meta.label}</span>
                      {/* C-1 · 2.6.0：灵感融合卡兑现「每张卡标注用了哪几条灵感」——溯源编号显示在头部右侧（idea 卡 chapter 恒空）；
                          旧快照的 idea 卡没有 basedOn 字段 → 明示「未记录」，不留空白让人以为坏了 */}
                      {editing?.id === c.id ? (
                        <input
                          data-card-edit="title"
                          autoFocus={editing.field === 'title'}
                          value={editing.title}
                          onChange={e => updateEditDraft({ title: e.target.value })}
                          onKeyDown={e => onEditKeyDown(e, 'title')}
                          onBlur={onEditBlur}
                          onPointerDown={e => e.stopPropagation()}
                          onDoubleClick={e => e.stopPropagation()}
                          placeholder="卡片标题"
                          aria-label="卡片标题"
                          className="ml-auto min-w-0 w-28 !select-text bg-ink-800 border border-amber/40 rounded px-1 py-0.5 text-10 text-ink-100 outline-none"
                        />
                      ) : (
                        <span
                          className="text-11 text-ink-500 ml-auto truncate"
                          title="双击编辑标题"
                          onDoubleClick={e => { e.stopPropagation(); beginCardEdit(c, 'title') }}
                        >
                          {c.type === 'idea'
                            ? (c.chapter || (c.basedOn?.length ? `基于灵感 ${c.basedOn.map(n => '#' + n).join(' ')}` : '（未记录灵感来源）'))
                            : c.chapter}
                        </span>
                      )}
                    </div>
                    {editing?.id === c.id ? (
                      <textarea
                        data-card-edit="body"
                        autoFocus={editing.field === 'body'}
                        value={editing.text}
                        rows={3}
                        onChange={e => updateEditDraft({ text: e.target.value })}
                        onKeyDown={e => onEditKeyDown(e, 'body')}
                        onBlur={onEditBlur}
                        onPointerDown={e => e.stopPropagation()}
                        onDoubleClick={e => e.stopPropagation()}
                        placeholder="卡片要点（Shift+Enter 换行）"
                        aria-label="卡片要点"
                        className="w-full !select-text bg-ink-800 border border-amber/40 rounded px-2 py-1.5 text-12 text-ink-200 leading-snug outline-none resize-none"
                      />
                    ) : (
                      <div
                        className="px-2.5 py-2 text-12 text-ink-200 leading-snug"
                        title="双击编辑要点"
                        onDoubleClick={e => { e.stopPropagation(); beginCardEdit(c, 'body') }}
                      >{c.text}</div>
                    )}
                    {/* 3.7.0 · W2：来源台账已改 ⇒ 只读提示“来源已变化”，不改卡内容、不自动删卡 */}
                    {c.basedOnId && c.basedOnDigest && sourceDigests.get(c.basedOnId) !== undefined && sourceDigests.get(c.basedOnId) !== c.basedOnDigest && (
                      <div className="px-2.5 pb-1.5 text-11 text-amber">来源已变化（章节台账改过，这张卡仍保留）</div>
                    )}
                    <Button variant="bare" data-card-edit-btn="1"
                      onPointerDown={e => e.stopPropagation()}
                      onClick={e => { e.stopPropagation(); beginCardEdit(c, 'body') }}
                      onDoubleClick={e => e.stopPropagation()}
                      className="absolute -top-2.5 right-4 w-5 h-5 rounded-full bg-ink-800 border border-ink-600 text-ink-400 hover:text-amber hover:border-amber/50 items-center justify-center hidden group-hover:flex group-focus-within:flex"
                      title="编辑标题与要点"
                      aria-label="编辑卡片"
                    ><Pencil size={10} /></Button>
                    <Button variant="bare"
                      onPointerDown={e => e.stopPropagation()}
                      onClick={e => { e.stopPropagation(); removeCard(c.id) }}
                      className="absolute -top-2.5 -right-2 w-5 h-5 rounded-full bg-ink-800 border border-ink-600 text-ink-400 hover:text-danger hover:border-red-400 items-center justify-center hidden group-hover:flex group-focus-within:flex"
                      title="删除该卡"
                      aria-label="删除卡片"
                    ><X size={11} /></Button>
                  </div>
                )
              })}

              {/* 连线删除/关系切换手柄与空态提示 */}
              <PlotCanvasConnHandles conns={conns} connectMode={connectMode} cardCenter={cardCenter} onRemoveConn={removeConn} onCycleConnKind={cycleConnKind} />
              {cards.length === 0 && <PlotCanvasEmptyState />}
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
