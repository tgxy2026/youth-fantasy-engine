/**
 * 图鉴视图（3.1.3 骨架起步，后续迭代补齐）—— 四个图鉴页签的卡片墙：
 * 种族生物（races）/ 物品资源（items）/ 国家势力（nations）/ 地理风物（geography），
 * 页签白名单的唯一真源是 `ATLAS_TABS`，别按注释里的旧说法只认两页。
 *
 * 依据：方案 §3.1（页签布局）/ §3.2（卡片及详情）。
 *
 * 已落地：卡片网格、右侧详情（窄屏覆盖 + 返回）、无图占位、空态、按分组展示、
 *   就地编辑（`AtlasDetail` 编辑态 + 底部全局保存 `onSave`）、
 *   图片增换删（`readAtlasImage` → `onSaveImage` → `saveRowImage`）、卡片密度偏好（`atlas-density`）。
 * 仍未做：侧栏宽度拖拽（现为固定 `DETAIL_W`）、层级树联动。
 *
 * 🔴 数据口径：`rows` 由调用方传入 `filteredRows` —— 即**已并入未保存草稿、且已应用表头筛选**
 *    的那一份（与表格视图逐字一致）。图鉴不自己去读库，否则「表格里刚改、图鉴看不见」。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { BookOpen } from 'lucide-react'
import type { TableRow, TabDef } from '@/lib/types'
import type { VisCtx } from '@/lib/schema'
import {
  atlasCardBadges, atlasCategoryHiddenFields, atlasFieldsForCategory, atlasSections, atlasSummaryFields, resolveAtlasFields,
} from '@/lib/atlas/schema'
import type { AtlasImage, AtlasSchemaConfig } from '@/lib/atlas/types'
import type { TemplateDef } from '@/lib/templates/definition'
import { resolveTemplateForTab } from '@/lib/templates/resolve'
import { atlasFieldsOfTemplate } from '@/lib/templates/render'
import { usePersistedEnum } from '@/lib/settings/uiPrefs'
// 卡片排序（纯函数 + 单测钉住；编号比较与表格同口径，见该文件头）
import { ATLAS_ORDERS, sortAtlasRows, type AtlasOrder } from '@/lib/atlas/order'
import { atlasDetailNeighbour, atlasGridNeighbour, gridColumnCountFromTemplate } from '@/lib/atlas/navigation'
import { buildSemanticPreview } from '@/lib/atlas/semanticPreview'
import { ATLAS_MOUNT_CHUNK, atlasMountLimit, atlasMountMore, atlasEnsureMounted } from '@/lib/atlas/windowing'
import { Button } from '@/components/common/Button'
import { showToast } from '@/components/dialogs/dialogs'
import { useListWorkspaceView } from '@/components/common/useListWorkspaceView'
import { usePaneWorkspaceScroll } from '@/components/common/usePaneWorkspaceScroll'
import AtlasCard from './AtlasCard'
import AtlasDetail from './AtlasDetail'
import { useAtlasDetailFocus } from './useAtlasDetailFocus'

interface Props {
  projectId: string
  focusRowId?: string | null
  onFocusConsumed?: () => void
  tab: TabDef
  /** 项目形态上下文（透传给角色卡下拉，控制极简项目是否列出 NPC） */
  ctx?: VisCtx
  /** 跨表引用列的表格级候选缓存（与表格共享同一份一次读取结果） */
  refOptions?: Record<string, string[]>
  /** 已并入草稿 + 已筛选的行（`model.filteredRows`） */
  rows: TableRow[]
  /** 内置字段的显示名覆写（fieldAlias） */
  aliases?: Record<string, string>
  /**
   * 字段配置（项目级 `atlasSchema::<tabId>`）。
   * 🔴 必须传：不传就只能看到内置字段 —— 表现是「表格里新建的字段图鉴看不见」，
   *    而且不报任何错（本轮实测就踩过一次）。
   */
  config?: AtlasSchemaConfig | null
  /**
   * 3.2.0：项目已采用的模板快照。
   * 🔴 有它 ⇒ 字段 / 分组全部按快照解析，图鉴配置只在“未采用模板”时生效。
   */
  templateDef?: TemplateDef | null
  /** 「在表格中编辑」：切回表格视图（共享草稿与保存流程不变） */
  onEditInTable: () => void
  /** 主图保存（即选即存，落库由 model 负责） */
  onSaveImage?: (rowId: string, image: AtlasImage | null) => void | Promise<void>
  /** 项目图鉴图片已用字节（两个页签合计），用于容量提示 */
  imageUsage?: number
  /** 图片总上限；`Infinity` = 本机存储不限（仅云端账号模式才有 32MiB 约束） */
  imageLimit?: number
  /** 导出图鉴资料包（字段定义 + 条目 + 图片） */
  onExportPackage?: () => void
  /** 导入资料包（父组件负责解析、预览确认与落库） */
  onImportPackage?: (file: File) => void
  /**
   * 逐字段取值（含未保存草稿）。
   * 🔴 必须传 `model.cellVal`：详情只读展示也要看得见"表格里刚改还没保存"的值，
   *    否则就是「表格改了、点开详情还是旧的」——两套口径。
   */
  cellValue?: (row: TableRow, key: string) => string
  /** 就地编辑：写入共享草稿（父级 `model.setCellDraft`） */
  onCellChange?: (rowId: string, key: string, value: string) => void
  /** 某行是否有未保存改动 */
  dirtyOf?: (rowId: string) => boolean
  /** 全局保存进行中 */
  saving?: boolean
  /** 保存（= 表格底部同一个 `saveAll`） */
  onSave?: () => Promise<boolean>
  /**
   * 3.6.0：本页待保存的行数（含被筛选掉的行，由表格模型给）。
   * 🔴 图鉴视图里原本没有全局保存入口（浮钮被 `viewMode !== 'atlas'` 排除），
   *    于是「表格里改了几行、切到图鉴」之后只剩一句「还有修改待保存」却没有按钮 ——
   *    只能在详情里逐条编辑保存。这个数用于在工具条上补一个与表格同语义的保存入口。
   */
  dirtyCount?: number
  /** 撤销详情里本次改动：交回进入编辑态时的字段值快照 */
  onRevert?: (rowId: string, values: Record<string, string>) => void
  /**
   * 打开「字段设置」（3.6.0 · H2）。
   * 图鉴页本身没有字段设置入口（那是表格页的按钮），所以详情里的
   * 「另有 N 个字段不适用于本条目」提示需要一个回调把作者送过去。
   */
  onOpenFieldSettings?: () => void
  /** 批量勾选（4.0.2：与表格视图复用同一套勾选与 TableBatchBar） */
  selectedIds?: Set<string>
  onToggleSelect?: (rowId: string, shiftKey: boolean) => void
  onSelectAllVisible?: () => void
}

/** 详情侧栏默认宽度（方案 §3.1：默认 420px，允许 360～600 拖动 —— 拖动留到 F4） */
const DETAIL_W = 420
/** 主体可用宽度低于此值 ⇒ 详情覆盖主体并显示「返回」 */
const NARROW_BREAKPOINT = 960

type Density = 'compact' | 'standard' | 'loose'
/** 密度 → 卡片最小宽度（方案 §3.1 三档；网格用内联 style，避免动态 Tailwind 类名） */
const MIN_CARD_W: Record<Density, number> = { compact: 150, standard: 180, loose: 220 }
const DENSITY_LABEL: Record<Density, string> = { compact: '紧凑', standard: '标准', loose: '宽松' }

export default function AtlasView({
  tab, ctx, refOptions, rows, aliases, config, templateDef, onEditInTable, onSaveImage, imageUsage = 0, imageLimit, onExportPackage, onImportPackage,
  cellValue, onCellChange, dirtyOf, saving, onSave, onRevert, onOpenFieldSettings, dirtyCount = 0,
  selectedIds, onToggleSelect, onSelectAllVisible,
  focusRowId, onFocusConsumed,
  projectId,
}: Props) {
  const pkgInputRef = useRef<HTMLInputElement>(null)
  const hostRef = useRef<HTMLDivElement>(null)
  const [narrow, setNarrow] = useState(false)
  const pageId = 'atlas:' + tab.id
  const view = useListWorkspaceView(projectId, pageId, 'none')
  const [selectedId, setSelectedId] = useState<string | null>(() => view.choose(rows, focusRowId))
  const [focusNavId, setFocusNavId] = useState<string | null>(null)
  const [focusCardId, setFocusCardId] = useState<string | null>(null)
  const gridRef = useRef<HTMLDivElement>(null)
  const mountMoreRef = useRef<HTMLDivElement>(null)
  const navigationGuard = useRef<(() => boolean) | null>(null)
  const [guardRevision, setGuardRevision] = useState(0)
  const onNavigationStateChange = useCallback(() => setGuardRevision(value => value + 1), [])
  const selectedCache = useRef<TableRow | null>(null)
  const matchedSelected = selectedId ? rows.find(row => row.id === selectedId) ?? null : null
  if (matchedSelected) selectedCache.current = matchedSelected
  // Keep the old panel mounted until the filter effect can inspect its focus and guard state.
  const selected = matchedSelected ?? (selectedId && selectedCache.current?.id === selectedId ? selectedCache.current : null)
  const listRef = useRef<HTMLDivElement>(null), detailRef = useRef<HTMLDivElement>(null)
  const capture = usePaneWorkspaceScroll({ pageId, detailPageId: pageId,
    ownerKey: view.ownerKey, generation: view.generation, ready: true, query: '',
    selectedId, objectId: selectedId, targetId: focusRowId ?? null, listRef, detailRef, isCurrent: view.isCurrent })
  const restoreFocus = useAtlasDetailFocus(narrow, selectedId, listRef, detailRef)
  const select = (id: string | null, focusDetail = false) => {
    if (selectedId && id !== selectedId && (navigationGuard.current?.() || saving || dirtyOf?.(selectedId))) {
      showToast('请先结束编辑并保存草稿，或等待图片处理完成，再切换条目', 'info')
      return false
    }
    setFocusNavId(focusDetail ? id : null)
    capture(); setSelectedId(id)
    if (id === null && selectedId) restoreFocus(selectedId)
    return true
  }
  const remember = view.remember
  useEffect(() => { remember(selectedId) }, [selectedId, remember])
  useEffect(() => {
    if (!focusRowId || !rows.some(row => row.id === focusRowId)) return
    if (selectedId && selectedId !== focusRowId && (navigationGuard.current?.() || saving || dirtyOf?.(selectedId))) return
    capture(); setSelectedId(focusRowId); onFocusConsumed?.()
  }, [focusRowId, rows, capture, onFocusConsumed, selectedId, saving, dirtyOf, guardRevision])
  // 卡片密度（本机偏好：只影响显示，不进项目配置）
  const [density, setDensity] = usePersistedEnum<Density>('atlas-density', ['compact', 'standard', 'loose'], 'standard')
  /**
   * 卡片排序（3.2.0 · 2026-10-21 新增）。
   *
   * 🔴 原先图鉴顺序**完全跟着表格的自动排序走**（有「编号」列 ⇒ 编号升序，空白沉底），
   *    作者想按名字找条目只能回表格翻 —— 所以这里给它一个显式开关。
   * 🔴 只改**展示顺序**：不写库、不动 `row.order`、不影响导出与表格视图
   *    （要真正改顺序请改「编号」列，那才是数据层的唯一真源）。
   */
  const [orderKey, setOrderKey] = usePersistedEnum<AtlasOrder>(
    'atlas-order', ['code', 'name', 'recent'], 'code',
  )

  /**
   * 🔴 量 `offsetWidth` 而不是用媒体查询 / vw：
   *    本项目有「界面缩放」，vw 不随 zoom 变化（UI·布局红线），判据会失准。
   *    容器宽度才是真正决定「放不放得下侧栏」的量。
   */
  useEffect(() => {
    const el = hostRef.current
    if (!el) return
    const sync = () => setNarrow(el.offsetWidth < NARROW_BREAKPOINT)
    sync()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(sync)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const nameKey = templateDef
    ? templateDef.fields.find(f => f.id === templateDef.nameFieldId)?.sourceKey ?? tab.displayCol ?? '名称'
    : tab.displayCol ?? '名称'
  /** 采用模板后，图鉴字段与分组都以快照为准（图鉴配置不再参与） */
  const templateFields = useMemo(
    () => (templateDef
      ? atlasFieldsOfTemplate(resolveTemplateForTab(tab, {
        def: templateDef,
        purpose: 'detail',
        ignoreAppliesTo: true,
      }), tab)
      : null),
    [tab, templateDef],
  )
  /**
   * 🔴 详情按**选中条目自己的类别**解析（3.1.3 · R02）。
   *    之前这里完全没传类别 ⇒ 凡是"只适用某类别"的字段在详情里一律不显示
   *    （验收实测：魔兽条目的"食性"存了值，详情里却没有这一项）。
   *    表结构仍取全量（见 `atlasColumnsOf`），这里只决定"这一条看得见哪些"。
   */
  /**
   * 详情字段的**全量**口径（不按类别过滤，但仍排除归档与 detailVisible=false）。
   * 🔴 3.6.0 · H2 起它是「隐藏了几个字段」的求差基准；`detailFields` 由它过滤得出。
   */
  const allDetailFields = useMemo(
    () => templateFields ?? resolveAtlasFields(tab, { aliases, config, purpose: 'detail', ignoreAppliesTo: true }),
    [tab, aliases, config, templateFields],
  )
  const detailFields = useMemo(
    () => atlasFieldsForCategory(allDetailFields, selected?.data?.['类别']),
    [allDetailFields, selected],
  )
  /**
   * 3.6.1 · B5「按语义看」：用**与表格同一个解析器**拿到该页签的有效模板，
   * 再交给 `buildSemanticPreview` 做只读投影。页签不参与语义映射时它返回空数组。
   */
  const semanticGroups = useMemo(
    () => (selected
      ? buildSemanticPreview(
        resolveTemplateForTab(tab, {
          ...(templateDef ? { def: templateDef } : {}),
          config: config ?? null,
          aliases,
          purpose: 'detail',
          ignoreAppliesTo: true,
        }),
        selected,
        tab.id,
      )
      : []),
    [selected, tab, templateDef, config, aliases],
  )
  /**
   * 3.6.0 · H2：这一条因类别不匹配而看不见的字段。
   * 🔴 与 `detailFields` **同源**（同一份 `allDetailFields` 求差），所以卡片与详情的数字必然一致；
   *    口径解释在 `atlasCategoryHiddenFields` 里，那里只统计未归档的自定义字段。
   */
  const selectedHidden = useMemo(
    () => atlasCategoryHiddenFields(allDetailFields, selected?.data?.['类别']),
    [allDetailFields, selected],
  )
  /** 每张卡片的隐藏数（一行一次求差；卡片墙几百条也只是一次线性遍历） */
  const hiddenByRow = useMemo(() => {
    const map = new Map<string, number>()
    for (const row of rows) map.set(row.id, atlasCategoryHiddenFields(allDetailFields, row.data['类别']).count)
    return map
  }, [rows, allDetailFields])
  /** 摘要候选取全量（作者在字段设置里显式挑的展示项，不受类别砍） */
  const allSummaryFields = useMemo(
    () => atlasSummaryFields(
      tab.id,
      templateDef
        ? atlasFieldsOfTemplate(resolveTemplateForTab(tab, {
          def: templateDef,
          purpose: 'export',
          ignoreAppliesTo: true,
        }))
        : resolveAtlasFields(tab, { aliases, config, purpose: 'export', ignoreAppliesTo: true }),
      config,
    ),
    [tab, aliases, config, templateDef],
  )
  const sections = useMemo(() => {
    if (!templateFields) return atlasSections(tab, detailFields, config)
    // 采用模板：分组名与顺序取快照，字段取“已按类别过滤”的详情字段
    const groups = templateDef!.groups
    const labelOf = new Map(groups.map(g => [g.id, g.label]))
    const orderOf = new Map(groups.map(g => [g.id, g.order]))
    const byGroup = new Map<string, typeof detailFields>()
    for (const f of detailFields) {
      const arr = byGroup.get(f.groupId)
      if (arr) arr.push(f)
      else byGroup.set(f.groupId, [f])
    }
    return [...byGroup.entries()]
      .map(([id, fields]) => ({ id, label: labelOf.get(id) ?? id, fields }))
      .sort((a, b) => (orderOf.get(a.id) ?? 0) - (orderOf.get(b.id) ?? 0))
  }, [tab, config, detailFields, templateFields, templateDef])

  // 筛选变化把选中条目筛掉时关闭详情，**不**自动跳到别的条目（方案 §3.4）
  useEffect(() => {
    if (selectedId && !rows.some(r => r.id === selectedId) && !navigationGuard.current?.() && !saving && !dirtyOf?.(selectedId)) {
      const focusedInDetail = detailRef.current?.closest('aside')?.contains(document.activeElement)
      setSelectedId(null)
      if (focusedInDetail) restoreFocus(selectedId)
    }
  }, [rows, selectedId, saving, dirtyOf, guardRevision, restoreFocus])

  /** 卡片展示顺序（纯函数在 lib/atlas/order.ts，这里只负责接状态） */
  const orderedRows = useMemo(() => sortAtlasRows(tab, rows, orderKey), [tab, rows, orderKey])
  const orderedIds = useMemo(() => orderedRows.map(row => row.id), [orderedRows])
  /**
   * 渐进挂载：首屏只挂一批卡片，滚动到接近底部或键盘导航指向未挂载项时再续批。
   * 🔴 首屏起点要覆盖「上次选中的条目」—— 否则位置恢复（usePaneWorkspaceScroll）
   *    在深位置找不到锚点卡片，滚动会退化成 0。
   */
  const [visibleCount, setVisibleCount] = useState(() => {
    const anchor = focusRowId ?? selectedId
    const idx = anchor ? orderedRows.findIndex(row => row.id === anchor) : -1
    return atlasMountLimit(orderedRows.length, idx)
  })
  const visibleRows = useMemo(() => orderedRows.slice(0, visibleCount), [orderedRows, visibleCount])
  const ensureRowMounted = useCallback((id: string) => {
    const idx = orderedRows.findIndex(row => row.id === id)
    if (idx < 0) return
    setVisibleCount(count => atlasEnsureMounted(count, idx, orderedRows.length))
  }, [orderedRows])
  // 筛选 / 排序改变集合时收敛到一批；内容就地编辑（id 不变）不重置，避免打断阅读位置
  useEffect(() => {
    setVisibleCount(count => Math.min(orderedRows.length, Math.max(ATLAS_MOUNT_CHUNK, Math.min(count, orderedRows.length))))
  }, [orderedIds, orderedRows.length])
  // 跳转/详情上下条切换目标（含 focusRowId 与 selectedId）必须已挂载，否则关闭详情时的焦点与滚动恢复都会落空
  useEffect(() => { if (focusRowId) ensureRowMounted(focusRowId) }, [focusRowId, ensureRowMounted])
  useEffect(() => { if (selectedId) ensureRowMounted(selectedId) }, [selectedId, ensureRowMounted])
  useEffect(() => {
    if (visibleCount >= orderedRows.length) return
    const el = mountMoreRef.current
    if (!el) return
    if (typeof IntersectionObserver === 'undefined') {
      setVisibleCount(orderedRows.length)
      return
    }
    const io = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) {
        setVisibleCount(count => atlasMountMore(count, orderedRows.length))
      }
    }, { root: listRef.current, rootMargin: '800px 0px' })
    io.observe(el)
    return () => io.disconnect()
  }, [visibleCount, orderedRows.length])

  /** 键盘目标可能尚未挂载：先补批，再在后续帧里聚焦并做 O(1) 滚动定位 */
  const focusCardAfterMount = useCallback((target: string) => {
    const attempt = (left: number) => {
      const card = gridRef.current?.querySelector<HTMLButtonElement>(`[data-workspace-record="${target}"]`)
      if (!card) {
        if (left > 0) requestAnimationFrame(() => attempt(left - 1))
        return
      }
      card.focus({ preventScroll: true })
      const list = listRef.current
      if (!list) return
      const targetRect = card.getBoundingClientRect(), listRect = list.getBoundingClientRect()
      const scale = list.offsetHeight > 0 ? listRect.height / list.offsetHeight : 1
      if (targetRect.top < listRect.top) list.scrollTop -= (listRect.top - targetRect.top) / (scale || 1)
      else if (targetRect.bottom > listRect.bottom) list.scrollTop += (targetRect.bottom - listRect.bottom) / (scale || 1)
    }
    requestAnimationFrame(() => attempt(2))
  }, [])

  const activeCandidate = orderedRows.some(row => row.id === focusCardId) ? focusCardId
    : orderedRows.some(row => row.id === selectedId) ? selectedId : orderedRows[0]?.id ?? null
  // 当前候选若还没挂载（深位置筛选恢复），让第一个已挂载卡片保持可 Tab 进入
  const activeCard = activeCandidate && visibleRows.some(row => row.id === activeCandidate)
    ? activeCandidate
    : visibleRows[0]?.id ?? null

  return (
    <div ref={hostRef} className="relative flex-1 min-h-0 flex gap-4">
      {/* 列表：自己滚（与右侧详情各滚各的，方案 §3.1） */}
      <div ref={listRef} data-atlas-list tabIndex={-1} role="region" aria-label="图鉴条目"
        aria-hidden={narrow && !!selectedId ? true : undefined} className="flex-1 min-w-0 min-h-0 overflow-y-auto pr-1">
        {rows.length === 0 ? (
          <div className="h-full flex items-center justify-center">
            <div className="flex flex-col items-center gap-2 text-ink-500">
              <BookOpen size={26} className="text-ink-600" />
              <span className="text-13">图鉴里还没有条目</span>
              <span className="text-11 text-ink-600">切回表格点「新增一行」，或换一个筛选条件</span>
            </div>
          </div>
        ) : (
          <>
            {/* 工具条：条数 + 密度 + 资料包（方案 §3.1 必交付项） */}
            <div className="flex items-center gap-2 mb-2 flex-wrap">
              <span className="text-10 text-ink-500 mr-auto">共 {rows.length} 条 · 点卡片看完整资料</span>
              {/* 3.6.0：切到图鉴后仍要有和表格一致的保存入口（否则「改了没保存」无处落地） */}
              {dirtyCount > 0 && onSave && (
                <Button
                  variant="secondary"
                  onClick={() => void onSave()}
                  disabled={saving}
                  className="text-10"
                  title={`保存全部修改（${dirtyCount} 行）—— 与表格底部的保存是同一个动作`}
                >
                  {saving ? '保存中…' : `保存 ${dirtyCount} 行修改`}
                </Button>
              )}
              {/* 排序（3.2.0）：只改展示顺序，不改数据；想真正改顺序请改「编号」列 */}
              <div className="flex items-center gap-0.5 rounded-lg border border-ink-700 bg-ink-800 p-0.5"
                title="只影响这一屏的排列顺序，不改动任何数据">
                {ATLAS_ORDERS.map(o => (
                  <button
                    key={o.id}
                    type="button"
                    onClick={() => setOrderKey(o.id)}
                    title={o.hint}
                    className={`text-10 px-2 h-7 rounded-md transition-colors ${orderKey === o.id
                      ? 'bg-amber/20 text-amber'
                      : 'text-ink-400 hover:text-ink-100 hover:bg-ink-700/60'}`}
                  >
                    {o.label}
                  </button>
                ))}
              </div>
              {onImportPackage && (
                <>
                  <button
                    type="button"
                    onClick={() => pkgInputRef.current?.click()}
                    className="text-10 px-2.5 h-8 rounded-lg border border-ink-700 bg-ink-800 text-ink-300 hover:border-amber/40 hover:text-amber transition-colors"
                    title="导入图鉴资料包（含字段定义与图片）"
                  >
                    导入资料包
                  </button>
                  <input
                    ref={pkgInputRef}
                    type="file"
                    accept="application/json,.json"
                    className="hidden"
                    onChange={e => {
                      const f = e.target.files?.[0]
                      if (f) onImportPackage(f)
                      e.target.value = ''
                    }}
                  />
                </>
              )}
              {onToggleSelect && onSelectAllVisible && orderedRows.length > 0 && (
                <button
                  type="button"
                  onClick={onSelectAllVisible}
                  className="text-10 px-2.5 h-8 rounded-lg border border-ink-700 bg-ink-800 text-ink-300 hover:border-amber/40 hover:text-amber transition-colors"
                  title="全选当前筛选出的全部卡片，进行批量删除 / 改字段 / 导出"
                >
                  全选 ({orderedRows.length})
                </button>
              )}
              {onExportPackage && (
                <button
                  type="button"
                  onClick={onExportPackage}
                  className="text-10 px-2.5 h-8 rounded-lg border border-ink-700 bg-ink-800 text-ink-300 hover:border-amber/40 hover:text-amber transition-colors"
                  title="导出图鉴资料包：字段定义 + 全部条目 + 主图，可在别的项目导入"
                >
                  导出资料包
                </button>
              )}
              {/* 🔴 三块等高（2026-10-18 主人反馈：两小一大看着歪）：外壳统一 h-8，
                  内部按钮一律 h-full —— 高度只由外壳决定，加按钮/改字号都不会再错位。 */}
              <div className="flex items-center h-8 bg-ink-800 border border-ink-700 rounded-lg p-0.5">
                {(Object.keys(DENSITY_LABEL) as Density[]).map(k => (
                  <Button
                    key={k}
                    variant="bare"
                    onClick={() => setDensity(k)}
                    title={`卡片密度：${DENSITY_LABEL[k]}`}
                    className={`px-2 h-full rounded text-10 transition-colors ${
                      density === k ? 'bg-amber/15 text-amber' : 'text-ink-400 hover:text-ink-200'
                    }`}
                  >
                    {DENSITY_LABEL[k]}
                  </Button>
                ))}
              </div>
            </div>
            <div ref={gridRef} role="group" aria-label="图鉴卡片，可用方向键移动"
              className="grid gap-3 pb-1"
              style={{ gridTemplateColumns: `repeat(auto-fill, minmax(${MIN_CARD_W[density]}px, 1fr))` }}
              onKeyDown={event => {
                if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.nativeEvent.isComposing) return
                if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key)) return
                const current = event.target instanceof HTMLButtonElement ? event.target.dataset.workspaceRecord : undefined
                if (!current || !gridRef.current) return
                // 🔴 列数从网格样式读一次即可 —— 不再对每张卡调用 getBoundingClientRect()
                //    （卡片多时每次方向键都会触发整窗布局回流）。拿不到时按容器宽与卡片最小宽兜底。
                const grid = gridRef.current
                const columns = gridColumnCountFromTemplate(getComputedStyle(grid).gridTemplateColumns)
                  || Math.max(1, Math.floor((grid.clientWidth + 12) / (MIN_CARD_W[density] + 12)))
                const target = atlasGridNeighbour(orderedIds, current, columns, event.key)
                event.preventDefault()
                if (!target) return
                if (selectedId && !select(target)) return
                setFocusCardId(target)
                // 目标可能还在下一批未挂载：先补批，再在后续帧聚焦（只量目标卡片，O(1)）
                ensureRowMounted(target)
                focusCardAfterMount(target)
              }}
            >
              {visibleRows.map(row => (
                <AtlasCard
                  key={row.id}
                  row={row}
                  nameKey={nameKey}
                  density={density}
                  image={row.atlasImage}
                  badges={atlasCardBadges(tab.id, row.data)}
                  summaryFields={atlasFieldsForCategory(allSummaryFields, row.data['类别'])}
                  hiddenCount={hiddenByRow.get(row.id) ?? 0}
                  selected={row.id === selectedId}
                  checked={!!selectedIds?.has(row.id)}
                  batchActive={!!selectedIds && selectedIds.size > 0}
                  onToggleCheck={onToggleSelect ? shift => onToggleSelect(row.id, shift) : undefined}
                  tabIndex={row.id === activeCard ? 0 : -1}
                  onFocus={() => setFocusCardId(row.id)}
                  onOpen={() => {
                    setFocusCardId(row.id)
                    if (row.id === selectedId) {
                      detailRef.current?.closest('aside')?.querySelector<HTMLElement>('[data-atlas-nav]')?.focus({ preventScroll: true })
                    } else select(row.id, true)
                  }}
                />
              ))}
              {visibleRows.length < orderedRows.length && (
                <div ref={mountMoreRef} data-atlas-mount-more style={{ gridColumn: '1 / -1' }}
                  className="py-2 text-center text-10 text-ink-600">
                  已显示 {visibleRows.length} / {orderedRows.length} 条，继续滚动加载更多
                </div>
              )}
            </div>
          </>
        )}
      </div>

      {/* 详情：宽屏占右侧固定宽，窄屏覆盖主体（点「返回」关闭） */}
      {selected && (
        <div
          className={narrow ? 'absolute inset-0' : 'shrink-0 min-h-0 h-full'}
          style={narrow ? undefined : { width: DETAIL_W }}
        >
          <AtlasDetail
            key={selected.id}
            scrollRef={detailRef}
            tabId={tab.id}
            ctx={ctx}
            refOptions={refOptions}
            row={selected}
            nameKey={nameKey}
            badges={atlasCardBadges(tab.id, selected.data)}
            sections={sections}
            semanticGroups={semanticGroups}
            hiddenFields={selectedHidden}
            onOpenFieldSettings={onOpenFieldSettings}
            image={selected.atlasImage}
            // 🔴 不丢 Promise（3.1.3 · R10）：详情要 await 落库结果才能提示"已更新"
            onImageChange={img => onSaveImage?.(selected.id, img)}
            projectImageBytes={imageUsage}
            imageLimit={imageLimit}
            overlay={narrow}
            onClose={() => select(null)}
            onEditInTable={onEditInTable}
            navigationGuard={navigationGuard}
            onNavigationStateChange={onNavigationStateChange}
            navigation={{
              index: orderedRows.findIndex(row => row.id === selected.id), count: orderedRows.length,
              focus: focusNavId === selected.id,
              move: direction => {
                const target = atlasDetailNeighbour(orderedRows.map(row => row.id), selected.id, direction < 0 ? 'ArrowLeft' : 'ArrowRight')
                if (target && !saving && !dirtyOf?.(selected.id)) select(target, true)
              },
            }}
            cellValue={cellValue}
            onCellChange={onCellChange ? (k, v) => onCellChange(selected.id, k, v) : undefined}
            dirty={dirtyOf?.(selected.id) ?? false}
            saving={saving}
            onSave={onSave}
            onRevert={onRevert ? vals => onRevert(selected.id, vals) : undefined}
          />
        </div>
      )}
    </div>
  )
}
