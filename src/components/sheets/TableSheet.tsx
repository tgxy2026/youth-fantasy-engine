/**
 * 表格页签（世界构建 / 创作管理 / 运营维护各表的通用编辑器）。
 *
 * 本文件**只负责长相**：状态、effect、派生值与动作全部在 `useTableSheetModel()`（2026-09-19 拆出）。
 * 下面那行同名解构是刻意的 —— 让 JSX 保持原样、零改动，把「搬家」与「改造」分开做。
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { TabDef } from '@/lib/types'
import { Z } from '@/lib/app/zLayer'
import { getCurrentProjectId, saveTableRow } from '@/lib/db'
import { SABC_LABELS, type VisCtx } from '@/lib/schema'
import { Plus, Trash2, Save, Check, AlertTriangle, Sparkles, Settings2, LayoutTemplate } from 'lucide-react'
import HistoryTimeline from '@/components/outline/HistoryTimeline'
import StoryTimeline from '@/components/outline/StoryTimeline'
import StorylineView from '@/components/outline/StorylineView'
import RelationGraph from '@/components/world/RelationGraph'
import FactionGraph from '@/components/world/FactionGraph'
import HelpPopover from '@/components/common/HelpPopover'
import { AiOriginSummaryPill } from '@/components/common/AiOriginBadge'
import { AI_ORIGIN_KEY, hasAiRecord } from '@/lib/ai/aiOrigin'
import { PAGE_DESCRIPTION_CLASS, PAGE_HEADER_STICKY_CLASS, PAGE_TITLE_CLASS, pageSummary } from '@/components/common/PageHeader'
import AIDataSourceNote from '@/components/ai/AIDataSourceNote'
import AITemplateFill from '@/components/ai/AITemplateFill'
import AIOrganize from '@/components/ai/AIOrganize'
// 3.3.1 · P2：首次进入的分步引导（空态样板走这张表）
import { usePageGuide } from '@/components/help/usePageGuide'
import GuideOverlay from '@/components/help/GuideOverlay'
import { registerSelfGuide } from '@/lib/help/selfGuideRegistry'
import { SELF_MANAGED_GUIDE_TABS } from '@/lib/help/guides'
import FieldAliasButton, { tableAliasTargets } from '@/components/sheets/FieldAliasButton'
import { useFieldRenames } from '@/lib/templates/useFieldRenames'
import { confirmDialog, showToast } from '@/components/dialogs/dialogs'
import { Button } from '@/components/common/Button'
import { SaveFab } from '@/components/common/SaveFab'
import { LoadingState } from '@/components/common/LoadingState'
import TableSheetRow from '@/components/sheets/TableSheetRow'
import type { IdeaSource } from '@/components/sheets/IdeaConvertDialog'
import { findIdeaDuplicates } from '@/lib/forms/ideasConvert'
import type { IdeaDupHint } from '@/lib/forms/ideasConvert'
import TableRelationGroups from '@/components/sheets/TableRelationGroups'
import { useTableSheetModel, ROW_ACTION_COL_W } from '@/components/sheets/useTableSheetModel'
import { useTableSheetIO } from '@/components/sheets/useTableSheetIO'
import { useTableGridNav } from '@/components/sheets/useTableGridNav'
import TableSheetViewModes from '@/components/sheets/TableSheetViewModes'
import TableMoreMenu from '@/components/sheets/TableMoreMenu'
import TableSheetModals from '@/components/sheets/TableSheetModals'
import ChangelogImpactEntry from '@/components/sheets/ChangelogImpactPanel'
import AtlasView from '@/components/atlas/AtlasView'
import { isTemplateTab } from '@/lib/templates/eligible'
import type { AtlasColumn } from '@/lib/atlas/columns'
import { usePanScroll } from '@/lib/app/usePanScroll'
import { useRowWindow } from '@/components/sheets/useRowWindow'
import { captureWorkspaceView } from '@/lib/settings/workspaceRuntime'
import DraftSaveFeedback from '@/components/common/DraftSaveFeedback'
import PageInfoNotes from '@/components/common/PageInfoNotes'
import { useTableWorkspaceScroll } from './useTableWorkspaceScroll'
import { columnWindowOf, columnIsLive, type ColumnWindow } from '@/lib/sheets/columnWindow'
import { useTableBatchSelection } from './useTableBatchSelection'
import { BatchToggleButton } from '@/components/common/BatchActionBar'
import TableBatchBar from './TableBatchBar'

interface Props {
  tab: TabDef
  onNavigate?: (id: string, chapterId?: string) => void
  /** 可见性上下文：透传给角色选择下拉 / AI 整理，控制 NPC 角色卡与跨表引用范围 */
  ctx: VisCtx
  /** 数据体检 / 跨组件跳转带下来的目标行 id：挂载后滚动并高亮该行 */
  focusRowId?: string | null
  /** 高亮消费完毕后回调，用于清除上层 focusRowId 以便重复跳转 */
  onFocusConsumed?: () => void
}


/** 行窗口化阈值：小表全量渲染（零行为变化），超过就先窗口化再做别的优化 */
const ROW_WINDOW_THRESHOLD = 80

export default function TableSheet({ tab, onNavigate, ctx = { type: 'full', features: [] }, focusRowId, onFocusConsumed }: Props) {
  const model = useTableSheetModel({ tab, focusRowId, onFocusConsumed, collectionKind: ctx.collection, pieceId: ctx.collectionPieceId })
  /** 「历法规则」弹窗（历法清单 + 一年几个月 / 每月几天） */
  const [showCalRule, setShowCalRule] = useState(false)
  /** 「资料提及」面板（3.1 P1）：行内放大镜按钮打开，纯读不落库 */
  const [mention, setMention] = useState<{ name: string; aliases: string[] } | null>(null)
  /** 3.1.3：字段设置弹窗（自定义字段增删改、归档恢复、排序） */
  const [showFieldMgr, setShowFieldMgr] = useState(false)
  /** 3.2.0：模板管理弹窗（七个页签；采用后结构由模板快照决定） */
  const [showTemplate, setShowTemplate] = useState(false)
  /**
   * 批量处理模式（4.0.2 主人反馈）：复选框默认不出现，避免占用列宽/把序号与复选框上下堆叠撑高行；
   * 只有点表头「批量处理」开关后才显示行首勾选框（复选框在左、序号在右同一行），
   * 退出批量模式时清空已选，操作栏与勾选框一并收起。
   */
  const [batchMode, setBatchMode] = useState(false)
  useEffect(() => {
    setShowCalRule(false); setMention(null); setShowFieldMgr(false); setShowTemplate(false); setBatchMode(false)
  }, [model.recordOwnerKey])
  /** 字段显示名（2.7.3）：只改界面上的字，存储键一个字节都不碰 */
  const aliasTargets = useMemo(
    () => tableAliasTargets((tab.columns ?? []).filter(c => !c.hidden)),
    [tab],
  )
  const aliasCols = useMemo(() => aliasTargets.map(t => t.key), [aliasTargets])
  const { labels: aliasLabels, renamed: aliasRenamed, save: saveRenames } = useFieldRenames(tab.id, aliasCols)

  /**
   * 表头显示名 / 悬停说明（3.1.3）：自定义字段用它的**字段名**，内置字段仍走别名单。
   * 🔴 两者都只影响显示 —— 存储键永远是 `col.name`（内置＝列名，自定义＝`cf_*`）。
   */
  const colLabelOf = (col: AtlasColumn) => col.templateLabel ?? col.atlasField?.label ?? aliasLabels[col.name] ?? col.name
  const colTitleOf = (col: AtlasColumn) => col.atlasField
    ? (col.atlasField.description || `自定义字段（存储键 ${col.name}，改名不影响已填内容）`)
    : (col.templateLabel && col.templateLabel !== col.name
      ? `${col.name}（模板显示名；存储键不变）`
      : aliasLabels[col.name] === col.name ? undefined : `${col.name}（存储键不变，AI 按当前名称理解）`)

  const {
    // 落库与装载
    rows, setRows, setDrafts, drafts, saving, saved, dirtyKeys, saveAll, loaded,
    // 行编辑（图鉴详情的就地编辑走的也是这一份草稿，不另开一套）
    addRow, setCellDraft, cellVal, isRowDirty, revertCellDrafts,
    // 排序与筛选
    sortedRows, filteredRows, colFilters, setColFilters, filterOptionsOf,
    // 列宽与拖拽
    widthOf, onResizeStart, totalWidth,
    // 树形层级
    bodyRows, 
    // 编号
    codeError,
    // 视图与高亮
    viewMode, setViewMode: storeViewMode, isTimelineCapable, isGraphCapable, isStorylineCapable, isAtlasCapable, isMaster, aiCap, writingReady, blockedHint,
    // 图鉴字段配置（3.1.3）
    effectiveColumns, atlasConfig, saveRowImage, atlasImageUsage, atlasImageLimit, importAtlasPackage,
    // 采用模板（3.2.0）
    templateDef,
    // 人物关系分组
    relationGroups,
    // 历法
    calendars, calendarRule,
    // AI 入口
    tableFields, showFill, setShowFill, showOrganize, setShowOrganize, setShowImport, fillRow, setFillRow, setShowFeedbackAI, setShowDedupAI, handleFill, handleFillRow, handleOrganize,
  } = model
  const setViewMode: typeof storeViewMode = next => { captureWorkspaceView(); storeViewMode(next) }
  /** 导入 / 导出 / 清空（见 useTableSheetIO） */
  const { atlasFieldTypes, exportAtlasPackage, importAtlasPackageFile, moreItems, canClear, clearAll } = useTableSheetIO({
    tab, rows, setRows, setDrafts, sortedRows, effectiveColumns, atlasConfig,
    isAtlasCapable, isMaster, importAtlasPackage, beginOperation: model.beginOperation,
    colLabelOf, setShowImport,
  })

  // ── 3.3.3 · B4：灵感素材的重复提示与「转目标条目」 ──────────────────
  const [ideaConvert, setIdeaConvert] = useState<IdeaSource | null>(null)

  /**
   * 重复提示：**只提示**（行号列一个小黄点），不拦输入、不合并、不删。
   * 🔴 走 `sortedRows` + 草稿值：作者刚改的近似文本应当立刻提示，不必先保存。
   */
  const ideaDup = useMemo(() => {
    if (tab.id !== 'ideas') return new Map<string, IdeaDupHint>()
    return findIdeaDuplicates(sortedRows.map(r => ({
      id: r.id,
      code: cellVal(r, '编号').trim(),
      text: cellVal(r, '内容'),
    })))
  }, [tab.id, sortedRows, cellVal])

  const draftsRef = useRef(drafts)
  draftsRef.current = drafts
  const openMentions = useCallback((name: string, aliases: string[]) => {
    setMention({ name, aliases })
  }, [])
  const openIdeaConvert = useCallback((row: (typeof rows)[number]) => {
    const data: Record<string, string> = { ...row.data, ...(draftsRef.current[row.id] ?? {}) }
    setIdeaConvert({ row, code: String(data['编号'] ?? ''), text: String(data['内容'] ?? ''), data })
  }, [])

  /**
   * 目标行已建成后的来源标记：先写库，再同步界面（删掉这条草稿，避免"已保存"与草稿打架）。
   * 🔴 失败只提示、不回滚目标行 —— 目标行是作者确认过的成果，不能因为标记失败把它删掉。
   */
  const handleIdeaConverted = async (info: { sourceId: string; label: string; code: string; sourcePatch: Record<string, string> }) => {
    const base = rows.find(r => r.id === info.sourceId)
    if (!base) return
    const next = { ...base, data: { ...base.data, ...(drafts[base.id] ?? {}), ...info.sourcePatch } }
    try {
      await saveTableRow(next)
      setRows(prev => prev.map(r => (r.id === next.id ? next : r)))
      setDrafts(prev => {
        if (!(next.id in prev)) return prev
        const copy = { ...prev }
        delete copy[next.id]
        return copy
      })
    } catch {
      showToast(`已建 ${info.label} ${info.code || ''}，但这条灵感的「已用 / 备注」没保存成功，请手动改一下`, 'error')
    }
  }

  /** 3.3.1 · P2/P3：只有「自管页」（目前是伏笔追踪的空态样板）在组件内托管，其余表格页由 App 层托管 */
  const pageGuide = usePageGuide({
    tabId: tab.id, ready: loaded, busy: dirtyKeys.length > 0, enabled: SELF_MANAGED_GUIDE_TABS.has(tab.id),
  })
  // 🔴 2026-11-15：登记给侧栏「本页指引」—— 否则左下角写「此页无」、页头却有按钮，自相矛盾。
  const guideStartRef = useRef(pageGuide.start)
  guideStartRef.current = pageGuide.start
  useEffect(() => {
    if (!pageGuide.guide) return
    return registerSelfGuide(tab.id, () => guideStartRef.current())
  }, [pageGuide.guide, tab.id])

  /**
   * 宽表格「左键按住拖动平移」（2026-10-17 主人反馈）＋ **表头冻结**。
   *   原状：横向只能拖底部滚动条；表格一长往下翻，表头（列名 + 筛选框）就滚没了。
   *   现在：左键按住表格左右一拖即横向平移（阈值 4px，单击仍正常进单元格）；
   *        表格内容区独立纵向滚动，表头 `sticky` 钉在顶部，`maxHeight` 只在**内容确实长**时才生效。
   *   按键口径：只认**左键**（主人 review 拍板「保留一个常用的就好」；右键就是系统菜单，本表格没有自有右键菜单）。
   * 🔴 必须放在 `if (!loaded) return` **之前** —— React 要求 hook 的调用顺序每次渲染都一致。
   */
  const pan = usePanScroll<HTMLDivElement>()

  /**
   * 行窗口化（3.2.3 · P2）：行数超过阈值时只挂视口附近的行。
   * 实测依据见 `docs/归档/3.2/3.2.3-P1行级读取上提-2026-10-25.md` —— 取数放大修完后，
   * 300 行 × 74 列的首屏 12.7 s 全部花在「22,200 个单元格全量挂 DOM」上。
   * 🔴 阈值以下是全量渲染（小表零行为变化）；跳转聚焦的行用 `pinnedId` 强制留在窗口里。
   */
  const rowIds = useMemo(() => model.bodyRows.map(entry => entry.row.id), [model.bodyRows])
  /** 跳转聚焦：只在目标行**变化**时滚一次（否则高亮期间每次输入都会把容器拉回去） */
  const lastFocusId = useRef<string | null>(null)
  const [restoreRowId, pinRestore] = useState<string | null>(null)
  const [pendingRevealId, setPendingRevealId] = useState<string | null>(null)
  const rowWindow = useRowWindow({
    ids: rowIds,
    rowRefs: model.rowRefs,
    scrollRef: pan.ref,
    enabled: loaded && viewMode === 'table' && rowIds.length > ROW_WINDOW_THRESHOLD,
    pinnedId: focusRowId ?? restoreRowId ?? pendingRevealId,
  })
  const revealRow = rowWindow.revealId
  useTableWorkspaceScroll({ tabId: tab.id, ready: loaded && viewMode === 'table' && tab.id !== 'relations',
    ids: rowIds, filters: colFilters, scrollRef: pan.ref, revealId: revealRow, focusRowId, pinRestore })

  /**
   * 横向列窗口（3.8.4 · 批 17）：自定义字段很多时只给视口附近的列挂真实编辑控件。
   * 🔴 行窗口、表格总宽、列锚点恢复都不变：占位 td/th 仍保留原列宽与 data-workspace-column，
   *    因此 `useTableWorkspaceScroll` 仍能按列节点恢复横向位置。
   */
  const columnWidthsKey = effectiveColumns.map(col => widthOf(col.name)).join(',')
  const columnWidths = useMemo(() => (columnWidthsKey ? columnWidthsKey.split(',').map(Number) : []), [columnWidthsKey])
  const columnWidthsRef = useRef<number[]>([])
  columnWidthsRef.current = columnWidths
  const [measuredColumnWindow, setMeasuredColumnWindow] = useState<ColumnWindow | null>(null)
  /**
   * 首帧回退：还没量到滚动容器时，先用窗口宽度估一个窗口。
   * 🔴 否则宽表第一次提交仍会把几十列 × 所有窗口行的重控件全部挂进 DOM，
   *    布局 effect 虽能在绘制前改回来，但那次插入本身的成本已经付掉了。
   */
  const fallbackViewport = typeof window === 'undefined' ? 1280 : Math.max(640, window.innerWidth - 360)
  const columnWindow = useMemo(
    () => measuredColumnWindow ?? columnWindowOf(columnWidths, 40 + ROW_ACTION_COL_W, fallbackViewport, 0),
    [measuredColumnWindow, columnWidths, fallbackViewport],
  )
  const syncColumnWindow = useCallback(() => {
    const el = pan.ref.current
    if (!el) return
    const next = columnWindowOf(columnWidthsRef.current, 40 + ROW_ACTION_COL_W, el.clientWidth, el.scrollLeft)
    setMeasuredColumnWindow(prev => (prev && prev.start === next.start && prev.end === next.end && prev.enabled === next.enabled ? prev : next))
  }, [pan.ref])
  useLayoutEffect(() => {
    if (loaded && viewMode === 'table') syncColumnWindow()
  }, [syncColumnWindow, loaded, viewMode, columnWidthsKey])
  useEffect(() => {
    const el = pan.ref.current
    if (!el || !loaded || viewMode !== 'table') return
    let raf = 0
    const onScroll = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(syncColumnWindow) }
    el.addEventListener('scroll', onScroll, { passive: true })
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(onScroll) : null
    ro?.observe(el)
    return () => { cancelAnimationFrame(raf); el.removeEventListener('scroll', onScroll); ro?.disconnect() }
  }, [syncColumnWindow, loaded, viewMode, pan.ref])

  const handleAddRow = async () => {
    const newId = await addRow()
    if (newId) setPendingRevealId(newId)
  }

  // Q-07：新增行后若不在当前可视区内，滚动到新行（最多 20 帧每 4 帧补写直到稳定；已在视口内则不跳）
  useLayoutEffect(() => {
    if (!pendingRevealId || !loaded || viewMode !== 'table' || tab.id === 'relations') return
    if (!rowIds.includes(pendingRevealId)) { setPendingRevealId(null); return }
    const el = pan.ref.current
    if (!el) return
    const existing = model.rowRefs.current[pendingRevealId]
    if (existing) {
      const box = el.getBoundingClientRect()
      const headerH = el.querySelector('thead tr')?.getBoundingClientRect().height ?? 0
      const r = existing.getBoundingClientRect()
      if (r.top >= box.top + headerH - 1 && r.bottom <= box.bottom + 1) {
        setPendingRevealId(null)
        return
      }
    }
    let cancelled = false, raf = 0, frameNo = 0, lastTop = -1, stable = 0
    revealRow(pendingRevealId)
    const step = () => {
      if (cancelled) return
      const rowEl = model.rowRefs.current[pendingRevealId]
      if (!rowEl) {
        if (frameNo % 4 === 0) revealRow(pendingRevealId)
      } else {
        const box = el.getBoundingClientRect()
        const r = rowEl.getBoundingClientRect()
        if (r.bottom > box.bottom + 1 || r.top < box.top) {
          rowEl.scrollIntoView({ block: 'nearest' })
        }
        if (Math.abs(el.scrollTop - lastTop) < 1) stable++
        else stable = 0
        lastTop = el.scrollTop
        if (stable >= 2) { setPendingRevealId(null); return }
      }
      if (++frameNo >= 20) { setPendingRevealId(null); return }
      raf = requestAnimationFrame(step)
    }
    raf = requestAnimationFrame(step)
    return () => { cancelled = true; cancelAnimationFrame(raf) }
  }, [pendingRevealId, loaded, viewMode, tab.id, rowIds, pan.ref, model.rowRefs, revealRow])

  /**
   * 跳转聚焦先「滚到附近」：虚拟化后目标行可能压根没挂载，靠 scrollIntoView 会扑空。
   * 模型侧再用有界轮询接住高亮（见 `useTableSheetModel` 的 focusRowId effect）。
   */
  useEffect(() => {
    if (!focusRowId || lastFocusId.current === focusRowId) return
    lastFocusId.current = focusRowId
    revealRow(focusRowId)
  }, [focusRowId, revealRow])

  /**
   * 「右边还有内容」渐隐提示（3.1.2 视觉巡检 C 条）：
   *   列一多，表格总宽就会超过容器（table-fixed 的正常机制），最右一列常被切掉半个列名 ——
   *   那不是渲染坏了，但界面上**没有任何「还能往右滑」的暗示**，作者第一眼会当成 bug。
   *   这里在容器右缘压一道渐隐；滑到最右（没有更多内容）时它自动消失，不留常驻装饰。
   */
  const [scrollHint, setScrollHint] = useState(false)
  const syncScrollHint = useCallback(() => {
    const el = pan.ref.current
    setScrollHint(!!el && el.scrollWidth - el.clientWidth - el.scrollLeft > 4)
  }, [pan.ref])
  useEffect(() => {
    syncScrollHint()
    syncColumnWindow()
    const el = pan.ref.current
    if (!el || typeof ResizeObserver === 'undefined') return
    // 容器尺寸变了（窗口缩放 / 界面缩放 / 列宽拖拽）也要重算，否则提示会僵在旧状态
    const ro = new ResizeObserver(() => { syncScrollHint(); syncColumnWindow() })
    ro.observe(el)
    return () => ro.disconnect()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- rows/totalWidth 变化会改变 scrollWidth，需重算
  }, [syncScrollHint, syncColumnWindow, rows.length, totalWidth, tab.id])

  /** 批量勾选与批量操作（4.0.2）：只读汇总母表不开放 */
  const visibleRowsForBatch = useMemo(() => (tab.id === 'relations' ? filteredRows : bodyRows.map(e => e.row)), [tab.id, filteredRows, bodyRows])
  const editableBatchColumns = useMemo(() => effectiveColumns.filter(col => !col.hidden && col.name !== model.codeCol), [effectiveColumns, model.codeCol])
  const batch = useTableBatchSelection({
    tab, ownerKey: model.recordOwnerKey, isMaster, rows, visibleRows: visibleRowsForBatch, drafts,
    codeCol: model.codeCol, effectiveColumns, colLabelOf, cellVal, setCellDraft, onSaveNow: saveAll, setRows, setDrafts,
  })
  const clearBatchSelection = batch.clearSelection
  const toggleBatchMode = useCallback(() => {
    if (batchMode) clearBatchSelection()
    setBatchMode(prev => !prev)
  }, [batchMode, clearBatchSelection])
  const exitBatchMode = useCallback(() => {
    clearBatchSelection()
    setBatchMode(false)
  }, [clearBatchSelection])

  /** 设定表方向键（见 useTableGridNav） */
  const onGridKeyDown = useTableGridNav()

  if (model.loadError) return <div role="alert" className="rounded-xl border border-danger/40 p-5 text-13 text-ink-200">
    <h1 className="mb-2 font-semibold">暂时无法读取{tab.name}</h1>
    <p className="mb-3 text-ink-400">请确认存储连接后重新读取。</p>
    <Button onClick={model.retry} variant="secondary">重试读取表格</Button>
  </div>
  if (!loaded) return <LoadingState />

  return (
    /* 3.7.5（Q-06）：根节点竖向 flex 并撑满内容区 ⇒ 表格吃满剩余高度，只有内容真超出才滚动 */
    <div className="page-enter h-full flex flex-col min-h-0">
      {/* 头部
          🔴🔴 2026-10-09 主人反馈「缩小窗口时页面显示异常」：本页工具条很长（历史事件表 1105px），
          原来它是 `shrink-0`（不可压缩）、而左侧标题容器只有 `min-w-0`（**能被压到 0 宽**）——
          于是可用宽度不足时标题与描述被压成一条竖缝、工具条右侧被裁掉。
          现在改成「**放不下就折行**」：
            · header 加 `flex-wrap` —— 一行塞不下时工具条整体落到第二行；
            · 左栏 `flex-1` + `min-w-[14rem]` —— flex-basis 归零，让换行判断不受它那长描述影响
              （否则宽屏也会误判成"放不下"），同时保底 224px 不再被压成 0；
            · 工具条去掉 `shrink-0` 并加 `flex-wrap justify-end ml-auto` ——
              它独占一行时会被压到行宽、内部按钮再按需折行，且始终靠右。
          宽屏下三者都不生效 ⇒ 版式与改动前逐像素一致。 */}
      <header className={`${PAGE_HEADER_STICKY_CLASS} mb-5 flex flex-wrap items-start justify-between gap-x-4 gap-y-2`} style={{ zIndex: Z.pageBase }}>
        <div className="min-w-[14rem] flex-1">
          <div className="flex items-center gap-2">
            <h1 className={PAGE_TITLE_CLASS}>{tab.name}</h1>
            <HelpPopover title={`${tab.name} · 怎么用`} width="23rem" size={14}>{`这是「${tab.name}」数据表，常见操作：

· 右上「新增一行」添加记录；表格内直接点单元格编辑，改完点「保存」（或 Ctrl+S）。
· 列宽可拖拽：拖动列标题右缘的分隔条调整宽度，只改当前列、不挤压其他列；整体超出页面时表格底部出现横向滑条。
· 表头筛选：每列标题下方都有筛选框——文本列输入关键字按「包含」匹配；下拉列点开选值按「精确」匹配，候选值与行内下拉完全一致（含你自己新增的自定义值，以及被隐藏 / 改名后的内置项），在行内改动选项后表头会立即同步。
· 下拉类型的列（如状态、关系类型）点击即弹出选项，可自定义 / 重命名；但「保密等级」「历法」等固定 / 受管列是封闭枚举，不提供自定义入口。
· 部分列是专用控件：真实日期列（如发布日期、写作进度日期）点开弹出月历选择；人物关系的「人物A / 人物B」从已创建角色卡中选择、不可手填。
· 带「编号 / 章节号」的表按编号自动排序，空白沉底（章节总表例外：按创建时间倒序，最新写的章节在最上面）；编号不可重复，删除后的编号会被后续新增的条目补上（补最小的空号），删除前有引用检查提示。
· 单元格里出现 F0001 / H0001 这类编号，会自动生成跳转按钮，直达伏笔表 / 历史事件。
· 历史事件、时间脉络页签可在右上「表格 ⇄ 时间轴」切换视图；时间轴按「历法」列的数值判定跨历法先后顺序。历法的全部设置都在页头「历法规则」里统一管理（新增 / 改名 / 删除 / 改数值），表格的「历法」列只做选择 —— 改名会连带更新两张表里已引用旧名的行，删除则只把历法从清单移除、已填的行保留旧名文本。
· 这两张表的时间是「发生时间 / 结束时间」两端：一天内的事两端填同一天，持续性的事件填上结束时间，时间轴会用一段横条画出这段时长。年份可填负数与 0（如 -300 = 公元前 300 年）；「一年几个月、每月几天」在页头「历法规则」里改（默认 12 月 × 30 天）。
· 时间轴的「间距」可切「等距」（默认）与「按时间」：按真实时间差排布；遇到超长空档会自动压缩，并在轴上画断裂符 ⟋⟋ 标出真实跨度（悬停看详情），避免整条轴被一个空档撑爆。
· 人物关系按「人物A / 人物B」自动归入双方文件夹，便于按人查阅；右上「表格 ⇄ 关系图」可切换关系图。同一对人物 / 势力可登记多条关系（「人物A → 人物B」为有向，A 是视角主体；如既「盟友」又「暗中提防」），只有「同对同向 + 同类型」才算重复。
· 关系图交互：「拖动节点」微调布局、「拖拽空白处平移」画布、「滚轮缩放」（0.4x–3x）、「点击节点收起/展开」其关系边；工具栏有放大/缩小/重置视图；底部图例按关系类型着色——自定义的关系类型也有专属颜色。同一对的多条关系会分弧铺开、并用箭头标出各自方向。
· 伏笔追踪可切到「剧情线」视图：自动聚合伏笔（埋设/回收）、爽点、时间脉络事件，按章节串成一条叙事主线；顶部统计悬空伏笔与「已到点未回收」的警示。
· 带「上级 / 层级归属」列的表（国家势力、地理风物、种族生物、物品资源、历史事件、名词术语等）支持「树形层级」：按隶属关系折叠 / 展开，行首的树形图标按钮可在某条下新增子条目（编号形如「父编号-001」，父级顺序号不变），父级下拉自动排除自身与子孙防成环。
· 行首操作会按表格能力显示：适用时可删除此行、AI 补全本行空白（只填当前行未填字段，不影响其他行 / 表）或新增子条目；母表、无 AI 能力或无层级的表会隐藏不适用操作。章节总表行首另有「打开正文」按钮。
· 批量：右上角的 AI 按钮（不同表显示为「AI 整理」或「AI 新增」，部分表没有这个按钮）——「AI 整理」从章节正文 / 已有设定批量整理出尚未登记的条目并落盘（不重复生成）；「AI 新增」则新建一行并由 AI 补全整行。
· 右上「导入导出」菜单包含**批量导入**（粘贴表格 / CSV / 纯文本或上传文件，散文式设定可用「AI 智能拆分」自动解析成多条）与**导出 CSV**（Excel 可直接打开）；人物关系 / 历史事件页头另有独立的**清空**按钮（点按后需二次确认才删除）。
· CSV 是**通用交换格式，不是无损备份**：多维候选会被铺成一段纯文本、图片与附件根本不在文件里、换行以外的排版也还原不回来。要原样搬运（含字段定义与主图），请用图鉴页签的「导出资料包」。${isAtlasCapable ? '\n· 图鉴卡片可用方向键按网格移动；打开详情后，↑ / ← 看上一条，↓ / → 看下一条，也可点上一条 / 下一条。编辑或图片处理期间请先完成当前操作。' : ''}`}
            <AIDataSourceNote feature="organize-rows" />
          </HelpPopover>
          </div>
          <p className={PAGE_DESCRIPTION_CLASS} title={tab.description}>{pageSummary(tab.description, `「${tab.name}」数据表：新增一行后直接在表格内填写、筛选并保存。`)}</p>
        </div>
        <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
          <span className={`text-11 transition-opacity ${saved ? 'opacity-100 text-success' : 'opacity-0'}`}>
            <Check size={11} className="inline -mt-0.5 mr-0.5" />已保存
          </span>
          <span className="text-10 text-ink-500">
            {tab.id === 'relations'
              ? `共 ${rows.length} 条关系 · ${relationGroups.filter(g => !g.unnamed).length} 位人物`
              : tab.newestFirst
                ? `共 ${filteredRows.length} 行 · 按创建时间倒序`
                : tab.columns?.some(c => c.name === '编号' || c.name === '章节号')
                  ? `共 ${filteredRows.length} 行 · 按编号排序`
                  : `共 ${filteredRows.length} 行 · 按编辑时间排序`}
          </span>
          {/* 字段显示名 + 字段设置＝同一件事的两个入口（2026-10-18 主人反馈）。
              图鉴页签把它并进「字段设置」面板，这里就不再单独出现；其他表格没有那个面板，
              仍用「字段名」按钮 —— 两边写的是同一份 `fieldAlias` 存储。 */}
          {aliasCols.length > 0 && !isAtlasCapable && !templateDef && (
            <FieldAliasButton
              tabId={tab.id}
              tabName={tab.name}
              intro="给这一页的列起你自己看得懂的名字（例如把「契约/驯化关系」改成「外勤预约」）。"
              targets={aliasTargets}
            />
          )}
          {/* 3.2.0 T1：模板管理（七个页签）。采用过模板后，字段设置 / 字段名都收进这里 ——
              结构只认一份快照，避免两个入口各改一半。 */}
          {isTemplateTab(tab.id) && (
            <Button variant="secondary" onClick={() => setShowTemplate(true)}
              className="flex items-center gap-1.5"
              title={templateDef
                ? `模板「${templateDef.name}」第 ${templateDef.revision} 版：编辑字段与分组、预览变更、恢复到迁移前`
                : '套用模板：把当前结构固定成一份可编辑快照，或从空白开始设计这一页'}
            >
              <LayoutTemplate size={12} /> {templateDef ? '模板' : '套用模板'}
            </Button>
          )}
          {/* 3.1.3：字段设置（自定义字段增删改 / 归档恢复 / 排序 + 内置字段显示名），只对图鉴页签出现 */}
          {isAtlasCapable && !templateDef && (
            <Button variant="secondary" onClick={() => setShowFieldMgr(true)}
              className="flex items-center gap-1.5"
              title="字段设置：加自定义字段（例如魔兽的「食性」、丹药的「副作用」），改内置字段的显示名，可归档 / 恢复 / 调整顺序"
            >
              <Settings2 size={12} /> 字段设置
            </Button>
          )}
          {!isMaster && (
          <Button variant="bare"
            onClick={saveAll}
            disabled={dirtyKeys.length === 0 || saving}
            className={`flex items-center gap-1.5 px-3.5 h-9 rounded-lg text-13 font-medium border transition-colors
              ${dirtyKeys.length > 0
                ? 'bg-amber/15 text-amber border-amber/40 hover:bg-amber/25'
                : 'bg-ink-800 text-ink-500 border-ink-700 cursor-not-allowed'}`}
            title={dirtyKeys.length > 0 ? '保存全部（Ctrl+S）' : '无未保存的改动'}
          >
            <Save size={13} /> {saving ? '保存中…' : '保存'}
          </Button>
          )}
          {/* 3.1.2 B 条：低频 / 危险操作收进「更多」菜单（原「清空全部」是常驻红按钮 ——
              危险色常驻会压住整页的重点，且它与「导入 / 导出」一起把工具条挤到折行） */}
          <TableMoreMenu items={moreItems} />
          {/* A4：破坏性操作不留裸图标 —— 可见文字「清空」+ tooltip；常态中性、hover 才红（危险色不常驻） */}
          {/* A4：破坏性操作不留裸图标 —— 可见文字「清空」+ tooltip；常态中性、hover 才红（既有测试 visualToolbarA2G / atlasFields 锁定「危险色不常驻」） */}
          {canClear && (
            <Button variant="bare" onClick={() => void clearAll()}
              aria-label={`清空「${tab.name}」中所有 ${rows.length} 条记录`}
              title={`清空「${tab.name}」中所有 ${rows.length} 条记录（会先问你一次，删了不可恢复）`}
              className="flex items-center gap-1.5 px-3.5 h-9 rounded-lg text-13 bg-ink-800/75 border border-ink-700 text-ink-400 hover:text-danger hover:border-danger/40 hover:bg-danger/10 ws-control transition-colors">
              <Trash2 size={13} /> 清空
            </Button>
          )}
          <TableSheetViewModes
            viewMode={viewMode}
            setViewMode={setViewMode}
            isAtlasCapable={isAtlasCapable}
            isTimelineCapable={isTimelineCapable}
            isGraphCapable={isGraphCapable}
            isStorylineCapable={isStorylineCapable}
            onShowCalRule={() => setShowCalRule(true)}
            calendarRule={calendarRule}
          />
          {/* 2026-11-15：入口统一到左下角「本页指引」（已登记给侧栏），页头不再重复 */}
          {!isMaster && (
          <Button onClick={handleAddRow} variant="primary" size="md" data-guide="table-new" className="flex items-center shrink-0">
            <Plus size={14} /> {tab.id === 'relations' ? '新增一条关系' : '新增一行'}
          </Button>
          )}
          {aiCap !== 'none' && !isMaster && (
            <Button variant="secondary" onClick={() => (aiCap === 'organize' ? setShowOrganize(true) : setShowFill(true))} disabled={!writingReady} className="flex items-center gap-1.5 transition-colors shrink-0 disabled:hover:bg-ink-800" title={ !writingReady ? blockedHint : aiCap === 'organize' ? '让 AI 从章节正文 / 已有设定中整理出尚未登记的条目（不会重复生成）' : 'AI 新增一行：提供粗略设定，由 AI 补全整行字段后落盘（不影响已有行 / 其他表）' }>
              <Sparkles size={14} /> {aiCap === 'organize' ? 'AI 整理' : 'AI 新增'}
            </Button>
          )}
          {/* 读者反馈：AI 分析（运营维护组，不接补全/整理，单独开分析入口） */}
          {tab.id === 'feedback' && (
            <Button variant="secondary" onClick={() => setShowFeedbackAI(true)} disabled={!writingReady} className="flex items-center gap-1.5 transition-colors shrink-0 disabled:hover:bg-ink-800" title={!writingReady ? blockedHint : '用 AI 分析读者反馈数据：流失归因 + 应对建议'}>
              <Sparkles size={14} /> AI 分析反馈
            </Button>
          )}
          {/* 名词术语：AI 查重（在「AI 新增」之外，额外提供同义/重复归一入口） */}
          {tab.id === 'terms' && (
            <Button variant="secondary" onClick={() => setShowDedupAI(true)} disabled={!writingReady} className="flex items-center gap-1.5 transition-colors shrink-0 disabled:hover:bg-ink-800" title={!writingReady ? blockedHint : '用 AI 查找同义/重复的术语，建议合并归一'}>
              <Sparkles size={14} /> AI 查重
            </Button>
          )}
          {/* 设定变更：影响面分析（4.0 Phase D）—— 只读扫描正文与关联设定，只提示不改稿 */}
          {tab.id === 'changelog' && (
            <ChangelogImpactEntry rows={rows} drafts={model.drafts} onNavigate={onNavigate} />
          )}
          {/* 知情权限语义底色图例（避免与 AI 标识混淆） */}
          {tab.id === 'secrets' && (
            <span className="inline-flex items-center gap-1.5 text-10 text-ink-500">
              <span className="inline-flex items-center gap-1"><span className="w-2 h-2 rounded-sm bg-danger/40" />高风险</span>
              <span className="inline-flex items-center gap-1"><span className="w-2 h-2 rounded-sm bg-amber/40" />中风险</span>
            </span>
          )}
          {/* AI 来源汇总胶囊：统一固定在工具栏最右侧（截图反馈：原在 AI 新增前，倒数第二） */}
          {model.aiOriginRowCount > 0 && (
            <AiOriginSummaryPill
              count={model.aiOriginRowCount}
              label={`AI 原生 ${model.aiOriginRowCount} 行`}
              onClearAll={() => {
                const targets = rows.filter(r => hasAiRecord({ ...r.data, ...(drafts[r.id] ?? {}) }) !== null)
                if (!targets.length) return
                void confirmDialog({
                  title: `清除「${tab.name}」全部 AI 标识`,
                  message: `确定移除本表 ${targets.length} 行的 AI 来源标识？（内容本身不会改变）`,
                  confirmText: `清除 ${targets.length} 行标识`,
                }).then(async ok => {
                  if (!ok) return
                  let done = 0
                  for (const r of targets) {
                    const merged = { ...r.data, ...(drafts[r.id] ?? {}) }
                    delete merged[AI_ORIGIN_KEY]
                    await saveTableRow({ ...r, data: merged })
                    done++
                  }
                  setRows(prev => prev.map(r => {
                    if (!targets.some(t => t.id === r.id)) return r
                    const nextData = { ...r.data }
                    delete nextData[AI_ORIGIN_KEY]
                    return { ...r, data: nextData }
                  }))
                  setDrafts(prev => {
                    const next = { ...prev }
                    for (const t of targets) {
                      if (!next[t.id]) continue
                      const patch = { ...next[t.id] }
                      delete patch[AI_ORIGIN_KEY]
                      if (Object.keys(patch).length === 0) delete next[t.id]
                      else next[t.id] = patch
                    }
                    return next
                  })
                  showToast(`已清除 ${done} 行的 AI 来源标识`, 'success')
                })
              }}
            />
          )}
        </div>
      </header>

      {/* 编号规则 + 填写说明：3.7.5（Q-06）合并成顶部一块「信息说明」，默认收起。
          原先编号规则在上、tips 在页面底部，两头把表格夹住；表格还写死 62vh ⇒ 窗口再高也只滚那么点。 */}
      <PageInfoNotes codeRule={tab.codeRule} tips={tab.tips} />

      {/* 编号校验错误：存在重复编号时阻止保存并提示修改 */}
      {codeError && (
        <div className="mb-4 rounded-lg border border-danger/40 bg-danger/10 px-3.5 py-2.5 flex items-start gap-2 animate-pulse">
          <AlertTriangle size={12} className="mt-0.5 shrink-0 text-danger" />
          <span className="text-11 text-danger leading-relaxed">
            <b>编号校验未通过，无法保存：</b>{codeError}。请修改编号后重新保存。
          </span>
        </div>
      )}

      {/* history / timeline 页签可切到时间轴视图；人物关系可切到关系图 */}
      <DraftSaveFeedback state={model.saveState} dirty={dirtyKeys.length > 0} onRetry={() => void saveAll()} />
      {!isMaster && (viewMode === 'table' || viewMode === 'atlas' || tab.id === 'relations') && (
        <TableBatchBar
          tab={tab}
          selectedCount={batch.selectedCount}
          visibleCount={batch.visibleCount}
          allVisibleSelected={batch.allVisibleSelected}
          deleting={batch.deleting}
          batchMode={batchMode}
          onExitBatch={exitBatchMode}
          editableColumns={editableBatchColumns}
          colLabelOf={colLabelOf}
          filterOptionsOf={filterOptionsOf}
          refOptions={model.refOptions}
          calendars={calendars.map(c => c.name)}
          onSelectAllVisible={batch.selectAllVisible}
          onClearSelection={batch.clearSelection}
          onBatchDelete={() => void batch.batchDelete()}
          onBatchUpdateField={batch.batchUpdateField}
          onBatchExportCsv={batch.batchExportCsv}
          onBatchCopyList={batch.batchCopyList}
        />
      )}
      {viewMode === 'atlas' && isAtlasCapable ? (
        /* ============ 3.1.3 图鉴视图（卡片墙 + 详情，实现已拆到 components/atlas） ============ */
        <AtlasView
          projectId={getCurrentProjectId()}
          focusRowId={focusRowId}
          onFocusConsumed={onFocusConsumed}
          tab={tab}
          ctx={ctx}
          refOptions={model.refOptions}
          rows={filteredRows}
          aliases={aliasLabels}
          config={atlasConfig}
          templateDef={templateDef}
          onEditInTable={() => setViewMode('table')}
          onSaveImage={saveRowImage}
          imageUsage={atlasImageUsage}
          imageLimit={atlasImageLimit}
          onExportPackage={exportAtlasPackage}
          onImportPackage={file => void importAtlasPackageFile(file)}
          // 3.6.0 · H2：图鉴详情里「另有 N 个字段不适用于本条目」的提示要能直达字段设置
          // 🔴 采用过模板时字段设置不生效（结构由模板快照决定），那时不给这个入口，避免点进去白改一通
          onOpenFieldSettings={isAtlasCapable && !templateDef ? () => setShowFieldMgr(true) : undefined}
          // 🟢 3.1.3 详情就地编辑：值与草稿全走表格这一份，详情不持有第二份数据
          cellValue={cellVal}
          onCellChange={setCellDraft}
          dirtyOf={id => {
            const r = rows.find(x => x.id === id)
            return r ? isRowDirty(r) : false
          }}
          saving={saving}
          onSave={saveAll}
          dirtyCount={dirtyKeys.length}
          onRevert={revertCellDrafts}
          selectedIds={isMaster ? undefined : batch.selectedIds}
          onToggleSelect={isMaster ? undefined : batch.toggleRow}
          onSelectAllVisible={isMaster ? undefined : batch.selectAllVisible}
        />
      ) : viewMode === 'graph' ? (
        /* 🔴 3.6.0：视图一律吃 `filteredRows`（= 已并入未保存草稿 + 已应用表头筛选），
            此前这里传的是 `rows`（库值），于是「表格里改了关系人 / 类型、还没点保存就切到关系图」
            看到的还是旧连线 —— 与图鉴（一直用 filteredRows）两套口径。 */
        tab.id === 'faction-rels'
          ? <FactionGraph rows={filteredRows} onNavigate={onNavigate} />
          : <RelationGraph rows={filteredRows} />
      ) : viewMode === 'storyline' && tab.id === 'foreshadow' ? (
        <StorylineView />
      ) : viewMode === 'timeline' && tab.id === 'history' ? (
        <HistoryTimeline rows={filteredRows} tab={tab} calendars={calendars} calendarRule={calendarRule} />
      ) : viewMode === 'timeline' && tab.id === 'timeline' ? (
        <StoryTimeline rows={filteredRows} tab={tab} calendars={calendars} calendarRule={calendarRule} />
  ) : tab.id === 'relations' ? (
    /* ============ 人物关系：按人物分组的文件夹视图（实现已拆到 TableRelationGroups） ============ */
    <TableRelationGroups tab={tab} model={model} ctx={ctx}
      onOpenMentions={(name, aliases) => setMention({ name, aliases })}
      selectedIds={batch.selectedIds}
      onToggleSelect={batch.toggleRow}
      onToggleGroup={ids => batch.toggleMany(ids)} />
  ) : (
        <>
      {/* 表格 */}
      <div className="relative flex-1 min-h-0 flex flex-col rounded-xl border border-ink-700 bg-ink-850 overflow-hidden">
        {/* 🔴 表头冻结 + 左键拖拽平移（2026-10-17）：纵向滚动收进本容器（maxHeight 只在内容长时生效），
            表头 sticky 钉顶；横向既可拖滚动条，也可左键按住直接拖动。 */}
        <div
          ref={pan.ref}
          data-table-scroll
          data-guide="table-body"
          onKeyDown={onGridKeyDown}
          onScroll={syncScrollHint}
          onMouseDown={pan.handlers.onMouseDown}
          onMouseMove={pan.handlers.onMouseMove}
          onMouseUp={pan.handlers.onMouseUp}
          onMouseLeave={pan.handlers.onMouseLeave}
          onClickCapture={pan.handlers.onClickCapture}
          className={
            'flex-1 min-h-0 overflow-x-auto overflow-y-auto ' +
            (pan.dragging ? 'cursor-grabbing select-none ' : 'cursor-grab ')
          }
        >
          <table className="text-12 table-fixed" style={{ width: totalWidth || undefined, minWidth: '100%' }}>
            {/* 🔴 sticky 表头：tr 上 sticky + 每个 th 补不透明背景（否则滚动时下面几行会透出来） */}
            <thead>
              <tr className="sticky top-0 z-10 bg-ink-800 border-b border-ink-700">
                <th className="bg-ink-800 border-r border-ink-700/35 w-10 px-1 py-2 align-middle text-ink-500 text-10 font-medium">
                  {!isMaster && visibleRowsForBatch.length > 0 ? (
                    <BatchToggleButton
                      active={batchMode}
                      compact
                      onClick={toggleBatchMode}
                      title={batchMode
                        ? '退出批量处理（收起勾选框并清空已选）'
                        : '批量处理：开启后可勾选多行，批量改字段 / 导出 / 复制 / 删除'}
                    />
                  ) : '#'}
                </th>
                <th className="bg-ink-800 px-1 py-2.5 align-middle" style={{ width: ROW_ACTION_COL_W }} />
                {effectiveColumns.map((col, colIndex) => !columnIsLive(colIndex, columnWindow) ? (
                  /* 横向窗口外的列：保留同宽表头（含筛选行的占位高度），不挂筛选框 / 拖拽手柄 */
                  <th key={col.name} data-workspace-column={col.name} aria-hidden className="bg-ink-800 border-r border-ink-700/35 last:border-r-0 px-2.5 py-2 align-middle text-left text-ink-200 text-12 font-semibold whitespace-nowrap relative" style={{ width: widthOf(col.name) }}>
                    <div className="truncate opacity-60" title={colTitleOf(col)}>{colLabelOf(col)}</div>
                    <div className="mt-1.5 h-7" />
                  </th>
                ) : (
                  <th key={col.name} data-workspace-column={col.name} className="bg-ink-800 border-r border-ink-700/35 last:border-r-0 px-2.5 py-2 align-middle text-left text-ink-200 text-12 font-semibold whitespace-nowrap relative" style={{ width: widthOf(col.name) }}>
                    <div className="truncate" title={colTitleOf(col)}>{colLabelOf(col)}</div>
                    {col.type === 'select' && col.options ? (
                      <select
                        value={colFilters[col.name] ?? ''}
                        onChange={e => setColFilters(prev => ({ ...prev, [col.name]: e.target.value }))}
                        className="mt-1.5 w-full h-7 !py-0 text-11 px-1.5 rounded-md bg-ink-900/75 border border-ink-700/80 text-ink-100 outline-none focus:border-amber/50 transition-colors"
                      >
                        <option value="">全部</option>
                        {/* 与行内下拉同口径：内置（去隐藏/应用改名）+ 用户自定义项 */}
                        {filterOptionsOf(col).map(opt => (
                          <option key={opt} value={opt}>{SABC_LABELS[opt] ?? opt}</option>
                        ))}
                      </select>
                    ) : (
                      <input
                        value={colFilters[col.name] ?? ''}
                        onChange={e => setColFilters(prev => ({ ...prev, [col.name]: e.target.value }))}
                        placeholder="筛选"
                        className="mt-1.5 w-full h-7 !py-0 text-11 px-2 rounded-md bg-ink-900/75 border border-ink-700/80 text-ink-100 placeholder:text-ink-500 outline-none focus:border-amber/50 transition-colors"
                      />
                    )}
                    <div
                      onMouseDown={e => onResizeStart(e, col.name)}
                      data-nodrag
                      className="absolute top-0 right-0 h-full w-1.5 cursor-col-resize hover:bg-amber/30 transition-colors"
                      title="拖拽调整列宽"
                    />
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-ink-700/50">
              {(rows.length === 0 || bodyRows.length === 0) && (
                <tr>
                  <td colSpan={effectiveColumns.length + 2} className="px-4 py-16 text-center text-ink-500">
                    <div data-guide="table-empty" className="flex flex-col items-center gap-2">
                      <Plus size={20} className="text-ink-600" />
                      <span>{rows.length === 0 ? (isMaster ? '各卷台账还没有章节，去左侧各卷「章节台账」表录入即可在此汇总显示' : tab.id === 'relations' ? '还没有记录，点击右上角「新增一条关系」开始' : '还没有记录，点击右上角「新增一行」开始') : '没有符合筛选条件的记录'}</span>
                    </div>
                  </td>
                </tr>
              )}
              {/* 窗口上方的行用一条撑高占位行顶上：表格结构不变（sticky 表头 / table-fixed 列宽 / 拖拽平移都不受影响） */}
              {rowWindow.topPad > 0 && (
                <tr aria-hidden data-row-spacer="top">
                  <td colSpan={effectiveColumns.length + 2} style={{ height: rowWindow.topPad, padding: 0, border: 0 }} />
                </tr>
              )}
              {bodyRows.slice(rowWindow.start, rowWindow.end).map((entry, i) => (
                <TableSheetRow
                  key={entry.row.id}
                  tab={tab}
                  model={model}
                  entry={entry}
                  index={rowWindow.start + i}
                  onNavigate={onNavigate}
                  onOpenMentions={openMentions}
                  dupHint={ideaDup.get(entry.row.id)}
                  onConvert={tab.id === 'ideas' ? openIdeaConvert : undefined}
                  rowDraft={model.drafts[entry.row.id]}
                  isHighlighted={model.hlRowId === entry.row.id}
                  isCollapsed={model.collapsed.has(entry.row.id)}
                  isCodeInvalid={model.isInvalidCode(entry.row)}
                  isSelected={batchMode && batch.selectedIds.has(entry.row.id)}
                  onToggleSelect={isMaster || !batchMode ? undefined : batch.toggleRow}
                  liveColumns={columnWindow}
                  ctx={ctx}
                />
              ))}
              {rowWindow.bottomPad > 0 && (
                <tr aria-hidden data-row-spacer="bottom">
                  <td colSpan={effectiveColumns.length + 2} style={{ height: rowWindow.bottomPad, padding: 0, border: 0 }} />
                </tr>
              )}
            </tbody>
          </table>
        </div>
        {/* C 条：右侧渐隐提示（只在确实还有内容没露出来时出现；纯装饰，不接鼠标事件） */}
        {scrollHint && (
          <div
            aria-hidden
            className="pointer-events-none absolute inset-y-0 right-0 w-10 bg-gradient-to-l from-ink-850 via-ink-850/70 to-transparent"
            style={{ zIndex: Z.pageBase }}
          />
        )}
      </div>
        </>
      )}

      {dirtyKeys.length > 0 && !isMaster && viewMode !== 'atlas' && (
        <SaveFab onClick={saveAll} label={`保存 ${dirtyKeys.length} 行修改`} />
      )}

      {showFill && (
        <AITemplateFill
          fields={tableFields}
          tabId={tab.id}
          draftScope={`table::${tab.id}`}
          title={`AI 新增 · ${tab.name}`}
          sketchPlaceholder="例如：北境最大的商盟，掌控三条主干商路，与皇室关系微妙，暗中资助主角……"
          onSubmit={handleFill}
          onClose={() => setShowFill(false)}
        />
      )}

      {fillRow && (
        <AITemplateFill
          fields={tableFields}
          tabId={tab.id}
          existing={fillRow.data}
          draftScope={`row::${tab.id}::${fillRow.id}`}
          title={`AI 补全本行空白 · ${tab.name}`}
          sketchPlaceholder="补充这一行已填内容的背景 / 细节，让 AI 补全其余空白字段（已填的不会动）…"
          onSubmit={(values, mode) => handleFillRow(fillRow, values, mode)}
          onClose={() => setFillRow(null)}
        />
      )}

      {showOrganize && (
        <AIOrganize
          tab={tab}
          existing={sortedRows.map(r => r.data)}
          calendars={calendars}
          ctx={ctx}
          onAdd={handleOrganize}
          onClose={() => setShowOrganize(false)}
        />
      )}
      <TableSheetModals
        tab={tab}
        ctx={ctx}
        model={model}
        atlasFieldTypes={atlasFieldTypes}
        aliasCols={aliasCols}
        aliasRenamed={aliasRenamed}
        onSaveAliases={next => saveRenames(next, {})}
        showFieldMgr={showFieldMgr}
        onCloseFieldMgr={() => setShowFieldMgr(false)}
        showTemplate={showTemplate}
        onCloseTemplate={() => setShowTemplate(false)}
        showCalRule={showCalRule}
        onCloseCalRule={() => setShowCalRule(false)}
        mention={mention}
        onCloseMention={() => setMention(null)}
        onNavigate={onNavigate}
        ideaConvert={ideaConvert}
        onCloseIdeaConvert={() => setIdeaConvert(null)}
        onIdeaConverted={handleIdeaConverted}
      />
      {/* 3.3.1 · P2：本页分步引导层（空态样板：先讲「空表不是出错」，再指到「新增一行」） */}
      {pageGuide.running && pageGuide.guide && (
        <GuideOverlay
          guide={pageGuide.guide}
          startStep={pageGuide.startStep}
          onClose={pageGuide.close}
          onDisableAuto={pageGuide.disableAuto}
        />
      )}
      {model.renameModal}
    </div>
  )
}

