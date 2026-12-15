/**
 * GeoMapEditor 的状态与交互（2026-12-15 地图模块重写 + 3.9.5 制图风格 / 分图比例尺 / 跨图穿透）。
 *
 * · 底层「地图格子」仍是绝对格坐标 `"gx,gy;gx,gy;…"`，每张地图通过《地图》表 `每格公里` 设置独立比例尺；
 *   单张图内网格统一（无精/粗聚合大格），世界坐标 = 格坐标 × G，换算只在本文件的 toViewBox→vbToWorld→cellOf 一条链上完成。
 *
 * 交互模型：
 *   · tool = 'select'：点范围选中、双击有下级详图的范围直接穿透进入、拖范围整树平移（吸附整格）、拖空白平移、点空白新增地点；
 *   · tool = 'paint' / 'erase'：对 paintTarget 框选绘制 —— 单击一格，拖拽框选一片批量涂 / 擦；
 *     落库一次（pointerup），撤销 / 重做按一次「笔划 / 框选 / 移动」回退；
 *   · 右键拖动平移、右键原地松开退出绘制；Esc 退出绘制 / 取消选中；V / B / E 切工具；Ctrl+Z / Y 撤销重做。
 *
 * 约束（与旧版及 Agent mapOps 一致）：
 *   · 涂格必须落在所有【已绘制】祖先范围之内（无飞地）；
 *   · 同一格不能属于无祖先关系的两个范围；
 *   · 擦除时被子孙占用的格保留并跳过。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { PointerEvent as RPointerEvent } from 'react'
import * as db from '@/lib/db'
import type { CardRecord, TableRow } from '@/lib/types'
import { TABS } from '@/lib/schema'
import { uid } from '@/lib/app/id'
import { tableLeaseKey, waitForAgentForm } from '@/lib/agentHost/formLease'
import { showToast, confirmDialog } from '@/components/dialogs/dialogs'
import { CUSTOM_OPTIONS_EVENT, resolveOptions, type ResolvedOption } from '@/components/common/CustomSelect'
import { MAP_CARTO_STYLES, MAP_CARTO_STYLE_IDS, type MapCartoStyleId } from '@/lib/settings/palette'
import { usePersistedEnum } from '@/lib/settings/uiPrefs'
import {
  BUILTIN_CATEGORIES, G, hashNum, locEquals, cardLocEquals, parseCells, serializeCells,
  shapeOf, shapeOfCells, buildChildMap, subtreeIds, cellKey,
  parseKmPerCell, resolveChildMap, buildMapBreadcrumbs,
  worldToHex, offsetToAxial, translateHexCell,
} from '@/components/world/geoMapGeometry'
import type { SpaceShape, Marker, Linked } from '@/components/world/geoMapGeometry'
import { applyBrush, rectCells, type BrushRules } from '@/components/world/geoMapPaint'

type MapTool = 'select' | 'paint' | 'erase'
type ViewState = { x: number; y: number; k: number }

/** 一次可撤销的格子改动（一个范围一格前后串） */
interface CellEdit { id: string; before: string; after: string }

/** 框选笔划：按下时记下起点与对照规则，松手时一次性落库 */
interface StrokeState {
  id: string
  action: 'paint' | 'erase'
  before: string
  base: Set<string>
  rules: BrushRules
  start: { gx: number; gy: number }
}

type Drag =
  | { kind: 'node'; name: string; startVX: number; startVY: number; startHex: { gx: number; gy: number }; origView: ViewState; moved: boolean }
  | { kind: 'pan' | 'pan2' | 'stroke'; startVX: number; startVY: number; origView: ViewState; moved: boolean }

interface HotActions {
  undo: () => Promise<void>
  redo: () => Promise<void>
  chooseTool: (t: MapTool) => void
  finishPaint: () => void
  tool: MapTool
  mapMode: '格子' | '图片'
  pickerOpen: boolean
  addPos: { x: number; y: number } | null
  setAddPos: (v: { x: number; y: number } | null) => void
  selected: string | null
  setSelected: (v: string | null) => void
}

export function useGeoMapModel() {
  /** 全部地理行（跨所有地图）；画布只渲染当前地图的那一批 */
  const [allRows, setAllRows] = useState<TableRow[]>([])
  /** 《地图》表清单 + 当前地图 id（每张地图一块独立画布） */
  const [maps, setMaps] = useState<TableRow[]>([])
  const [mapId, setMapId] = useState('')
  const curMap = useMemo(() => maps.find(m => m.id === mapId), [maps, mapId])
  const curMapName = curMap?.data['名称'] || ''
  /** 本张地图的比例尺：1 格实际边长（公里，缺省 1） */
  const kmPerCell = useMemo(() => parseKmPerCell(curMap?.data['每格公里']), [curMap])
  /** 制图视觉风格（古籍舆图 / 极简地形 / 水墨山河 / 战术沙盘 / 星海秘图 / 鲜明政区） */
  const [mapStyle, setMapStyle] = usePersistedEnum<MapCartoStyleId>('geo-map-style', MAP_CARTO_STYLE_IDS, 'parchment')
  /**
   * 🔴 B8 底图模式与底图数据。
   * ⚠️ 「底图模式」是封闭枚举（schema 里限定 `['格子','图片']`）：缺省 / 空值 / 任何意外值
   *    一律按「格子」处理 —— 老地图没有这一列，天然走格子模式。
   */
  const mapMode: '格子' | '图片' = curMap?.data['底图模式'] === '图片' ? '图片' : '格子'
  const mapImage: string = mapMode === '图片' ? (curMap?.data['底图'] || '') : ''
  /** 底图解码后的像素尺寸（世界坐标 1px = 1 世界单位）；由 `<image>` 侧探测后回报 */
  const [mapImageSize, setMapImageSize] = useState<{ w: number; h: number } | null>(null)
  /** 当前地图的说明：非选中态显示在右侧面板 */
  const mapNote = curMap?.data['说明'] || ''
  /**
   * 当前地图上的地理行。
   * 🔴 未指定「所属地图」的行不显示在任何画布上（不能让它同时出现在每张图上）。
   */
  const rows = useMemo(
    () => (curMapName ? allRows.filter(r => (r.data['所属地图'] || '') === curMapName) : []),
    [allRows, curMapName],
  )
  const [fs, setFs] = useState<TableRow[]>([])
  const [tl, setTl] = useState<TableRow[]>([])
  const [chars, setChars] = useState<CardRecord[]>([])
  const [catOptions, setCatOptions] = useState<ResolvedOption[]>(
    BUILTIN_CATEGORIES.map(n => ({ name: n, builtinOrigin: n, kind: 'builtin' as const })),
  )
  const [loading, setLoading] = useState(true)
  const [view, setView] = useState<ViewState>({ x: 0, y: 0, k: 1 })
  const autoFitDone = useRef(false)
  const viewTouched = useRef(false)
  const [hover, setHover] = useState<string | null>(null)
  const [selected, setSelected] = useState<string | null>(null)
  /** 拖拽中的整组轴向格偏移：Map<空间id, {dq,dr}>（用轴坐标刚体平移，避免 odd-r 行奇偶剪切） */
  const [dragOverride, setDragOverride] = useState<Map<string, { dq: number; dr: number }>>(new Map())
  const [addPos, setAddPos] = useState<{ x: number; y: number } | null>(null)
  const [layers, setLayers] = useState({ foreshadow: true, character: false, timeline: false })
  /** 工具模式：选择 / 画笔 / 橡皮 */
  const [tool, setTool] = useState<MapTool>('select')
  /** 正在绘制的范围 id（null = 未进入绘制） */
  const [paintTarget, setPaintTarget] = useState<string | null>(null)
  /** 框选范围选择器（RangePicker）是否打开 */
  const [pickerOpen, setPickerOpen] = useState(false)
  const pendingToolRef = useRef<'paint' | 'erase'>('paint')
  /** 框选预览矩形（1km 格坐标，含起点与当前点） */
  const [boxPreview, setBoxPreview] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null)
  /** 指针当前悬停的格（绘制态显示一个格框） */
  const [hoverCell, setHoverCell] = useState<{ gx: number; gy: number } | null>(null)
  /** 笔划进行中的即时格子集合（不落库，松手后一次提交） */
  const [draft, setDraft] = useState<{ id: string; cells: Set<string> } | null>(null)
  /** 撤销 / 重做栈（每项一次笔划 / 框选 / 移动） */
  const [undoStack, setUndoStack] = useState<CellEdit[][]>([])
  const [redoStack, setRedoStack] = useState<CellEdit[][]>([])
  const editBusy = useRef(false)
  const undoStackRef = useRef(undoStack)
  undoStackRef.current = undoStack
  const redoStackRef = useRef(redoStack)
  redoStackRef.current = redoStack
  /** SVG 视口尺寸随容器实测，viewBox 与像素 1:1 */
  const [vp, setVp] = useState({ w: 1000, h: 700 })
  const wrapRef = useRef<HTMLDivElement>(null)
  const svgRef = useRef<SVGSVGElement>(null)
  const dragRef = useRef<Drag | null>(null)
  const strokeRef = useRef<StrokeState | null>(null)
  const pendingFocusNameRef = useRef<string | null>(null)
  const lastNodeClickRef = useRef<{ id: string; ts: number } | null>(null)

  // ---------- 数据加载 ----------
  const loadCategories = useCallback(async () => {
    const payload = await db.getCustomOptions('geography', '类别')
    setCatOptions(resolveOptions(BUILTIN_CATEGORIES, payload))
  }, [])

  const load = useCallback(async () => {
    setLoading(true)
    await waitForAgentForm(db.getCurrentProjectId(), tableLeaseKey('geography'))
    await waitForAgentForm(db.getCurrentProjectId(), tableLeaseKey('geomaps'))
    // 🔴 六维审计 P1：原先没有 try/catch/finally —— 任何读取 reject 都会让 setLoading(false)
    //    永不执行，地图页永久停在加载态。错误如实提示 + finally 必复位。
    try {
      const [gRows, fsRows, tlRows, mapRowsAll, charTabs] = await Promise.all([
        db.getTableRows('geography'),
        db.getTableRows('foreshadow'),
        db.getTableRows('timeline'),
        db.getTableRows('geomaps'),
        Promise.all(TABS.filter(t => t.type === 'card' && t.group === '角色管理').map(t => db.getCardRecords(t.id))),
      ])
      setAllRows(gRows)
      setMaps(mapRowsAll)
      setMapId(prev => (prev && mapRowsAll.some(m => m.id === prev) ? prev : (mapRowsAll[0]?.id ?? '')))
      setFs(fsRows)
      setTl(tlRows)
      setChars(charTabs.flat())
      await loadCategories()
    } catch (e) {
      showToast('地图数据加载失败：' + (e instanceof Error ? e.message : String(e)), 'error')
    } finally {
      setLoading(false)
    }
  }, [loadCategories])
  useEffect(() => { void load() }, [load])

  // 别处（表格里的下拉）增删类别时，图例与下拉同步刷新
  useEffect(() => {
    const onChanged = (e: Event) => {
      const d = (e as CustomEvent<{ tabId: string; colName: string }>).detail
      if (!d || d.tabId !== 'geography' || d.colName !== '类别') return
      void loadCategories()
    }
    window.addEventListener(CUSTOM_OPTIONS_EVENT, onChanged)
    return () => window.removeEventListener(CUSTOM_OPTIONS_EVENT, onChanged)
  }, [loadCategories])

  // 容器尺寸实测（必须用 clientWidth/clientHeight：界面缩放下 rect 是缩放后像素）
  useEffect(() => {
    const el = wrapRef.current
    if (!el) return
    const measure = () => {
      const w = el.clientWidth
      const h = el.clientHeight
      if (w > 0 && h > 0) setVp(prev => (prev.w === w && prev.h === h ? prev : { w, h }))
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [loading, rows.length])

  const categoryNames = useMemo(() => catOptions.map(o => o.name), [catOptions])
  const markers = useMemo<Marker[]>(() => rows.map(r => ({
    id: r.id,
    name: r.data['名称'] || '(未命名)',
    category: r.data['类别'] || '区域',
    parent: r.data['层级归属'] || '',
  })), [rows])
  const byId = useMemo(() => new Map(markers.map(m => [m.id, m])), [markers])
  /** 行数据按 id 索引，供读写「地图格子」形状 */
  const rowById = useMemo(() => new Map(rows.map(r => [r.id, r])), [rows])
  const nameToMarker = useMemo(() => {
    const m = new Map<string, Marker>()
    for (const mk of markers) m.set(mk.name, mk)
    return m
  }, [markers])
  const childMap = useMemo(() => buildChildMap(markers, nameToMarker), [markers, nameToMarker])
  const subtreeCache = useMemo(() => {
    const m = new Map<string, string[]>()
    for (const mk of markers) m.set(mk.id, subtreeIds(mk.id, childMap))
    return m
  }, [markers, childMap])
  const depthMap = useMemo(() => {
    const dm = new Map<string, number>()
    const dfs = (id: string, d: number) => {
      if (dm.has(id) && (dm.get(id) ?? 0) >= d) return
      dm.set(id, d)
      for (const c of childMap.get(id) ?? []) dfs(c.id, d + 1)
    }
    for (const mk of markers) if (!mk.parent || !nameToMarker.get(mk.parent)) dfs(mk.id, 0)
    return dm
  }, [markers, childMap, nameToMarker])

  /** 层级自适应制图配色：从当前风格调色板取低饱和和谐色，父子高跳色、同父兄弟错开。 */
  const spaceColors = useMemo(() => {
    const palette = MAP_CARTO_STYLES[mapStyle].palette
    const len = palette.length
    const m = new Map<string, string>()
    const idxCache = new Map<string, number>()
    const childIdx = new Map<string, number>()
    const colorIdxOf = (mk: Marker): number => {
      const cached = idxCache.get(mk.id)
      if (cached != null) return cached
      let ci: number
      const p = mk.parent ? nameToMarker.get(mk.parent) : null
      if (!p || p.id === mk.id) {
        ci = hashNum(mk.id) % len
      } else {
        const nth = childIdx.get(p.id) ?? 0
        childIdx.set(p.id, nth + 1)
        ci = (colorIdxOf(p) + 3 + nth * 2) % len
      }
      idxCache.set(mk.id, ci)
      return ci
    }
    for (const mk of markers) m.set(mk.id, palette[colorIdxOf(mk)])
    return m
  }, [markers, nameToMarker, mapStyle])

  /** 每个地点关联的详细子地图（用于画布穿透入口） */
  const childMapByMarkerId = useMemo(() => {
    const m = new Map<string, TableRow>()
    for (const mk of markers) {
      const child = resolveChildMap(mk.name, mapId, maps)
      if (child) m.set(mk.id, child)
    }
    return m
  }, [markers, mapId, maps])

  /** 跨图穿透面包屑（从根地图到当前地图） */
  const breadcrumbs = useMemo(() => buildMapBreadcrumbs(curMap, maps, allRows), [curMap, maps, allRows])

  /** 原始形状（不含拖拽偏移 / 笔划草稿） */
  const rawShapes = useMemo(() => {
    const m = new Map<string, SpaceShape>()
    for (const mk of markers) m.set(mk.id, shapeOf(rowById.get(mk.id)))
    return m
  }, [markers, rowById])

  /** 渲染形状 = 原始形状 + 拖拽偏移 + 笔划草稿（画布只吃这一份） */
  const spaceShapes = useMemo(() => {
    const withDrag = new Map<string, SpaceShape>()
    for (const mk of markers) {
      const s = rawShapes.get(mk.id) ?? shapeOfCells(new Set())
      const o = dragOverride.get(mk.id)
      if (o && (o.dq || o.dr)) {
        const cells = new Set<string>()
        for (const k of s.cells) {
          const [gx, gy] = k.split(',').map(Number)
          const shifted = translateHexCell(gx, gy, o.dq, o.dr)
          cells.add(cellKey(shifted.gx, shifted.gy))
        }
        withDrag.set(mk.id, shapeOfCells(cells))
      } else withDrag.set(mk.id, s)
    }
    if (draft) withDrag.set(draft.id, shapeOfCells(draft.cells))
    return withDrag
  }, [markers, rawShapes, dragOverride, draft])
  /** 已绘制（有格子）的空间 id（含草稿） */
  const drawnIds = useMemo(() => {
    const set = new Set<string>()
    for (const mk of markers) if ((spaceShapes.get(mk.id)?.cells.size ?? 0) > 0) set.add(mk.id)
    return set
  }, [markers, spaceShapes])

  const linked = useMemo(() => {
    const map = new Map<string, Linked>()
    for (const mk of markers) {
      const name = mk.name
      map.set(mk.id, {
        // 仅按结构化「地理位置」字段精确匹配（从《地理风物》选取，杜绝同名异写 / 模糊提及）
        foreshadow: fs.filter(r => locEquals(r.data['地理位置'], name)),
        character: chars.filter(r => cardLocEquals(r.data, name)),
        timeline: tl.filter(r => locEquals(r.data['地理位置'], name)),
      })
    }
    return map
  }, [markers, fs, tl, chars])

  // ---------- 坐标换算（屏幕 → viewBox → 世界 → 格） ----------
  const toViewBox = useCallback((clientX: number, clientY: number) => {
    const svg = svgRef.current
    if (!svg) return { x: 0, y: 0 }
    const ctm = svg.getScreenCTM()
    if (ctm) {
      const inv = ctm.inverse()
      const px = inv.a * clientX + inv.c * clientY + inv.e
      const py = inv.b * clientX + inv.d * clientY + inv.f
      return { x: px, y: py }
    }
    const r = svg.getBoundingClientRect()
    const z = Number(document.documentElement.style.zoom) || 1
    return { x: (clientX - r.left) / z, y: (clientY - r.top) / z }
  }, [])
  /** viewBox 坐标 → 世界坐标（去掉平移缩放） */
  const vbToWorld = (vx: number, vy: number, v: ViewState = view) => ({ x: (vx - v.x) / v.k, y: (vy - v.y) / v.k })
  /** 世界坐标 → 最近的 odd-r 六边形格坐标（全局唯一一处换算） */
  const cellOf = (wx: number, wy: number) => worldToHex(wx, wy, G)

  // 切入/切出纯图片静态模式时复位交互状态，并允许重新适配视口
  useEffect(() => {
    autoFitDone.current = false
    viewTouched.current = false
    if (mapMode !== '图片') return
    dragRef.current = null
    strokeRef.current = null
    setTool('select'); setPaintTarget(null); setSelected(null); setAddPos(null)
    setBoxPreview(null); setDraft(null); setHoverCell(null); setPickerOpen(false)
    setDragOverride(new Map())
  }, [mapMode])

  /** 居中内容：纯图片模式仅适配图片尺寸；六边形模式适配全部已绘制空间 */
  const fitView = useCallback(() => {
    const bboxes: { x: number; y: number; w: number; h: number }[] = []
    if (mapMode === '图片') {
      if (mapImage && mapImageSize) bboxes.push({ x: 0, y: 0, w: mapImageSize.w, h: mapImageSize.h })
    } else {
      for (const s of rawShapes.values()) if (s.cells.size > 0) bboxes.push(s.bbox)
    }
    if (bboxes.length === 0) { setView({ x: 0, y: 0, k: 1 }); return }
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
    for (const b of bboxes) {
      minX = Math.min(minX, b.x); minY = Math.min(minY, b.y)
      maxX = Math.max(maxX, b.x + b.w); maxY = Math.max(maxY, b.y + b.h)
    }
    const bw = (maxX - minX) || 1, bh = (maxY - minY) || 1
    const pad = Math.max(28, Math.min(vp.w, vp.h) * 0.045)
    const k = Math.min(3, Math.max(0.04, Math.min((vp.w - pad * 2) / bw, (vp.h - pad * 2) / bh)))
    const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2
    setView({ k, x: vp.w / 2 - cx * k, y: vp.h / 2 - cy * k })
  }, [rawShapes, vp, mapMode, mapImage, mapImageSize])

  /** 把某个范围放进视野（双击左侧树 / 详情「定位」） */
  const fitToMarker = useCallback((id: string) => {
    const shape = rawShapes.get(id)
    if (!shape || shape.cells.size === 0) return
    viewTouched.current = true
    const pad = Math.max(36, Math.min(vp.w, vp.h) * 0.12)
    const k = Math.min(3, Math.max(0.04, Math.min((vp.w - pad * 2) / shape.bbox.w, (vp.h - pad * 2) / shape.bbox.h)))
    setView({
      k,
      x: vp.w / 2 - (shape.bbox.x + shape.bbox.w / 2) * k,
      y: vp.h / 2 - (shape.bbox.y + shape.bbox.h / 2) * k,
    })
  }, [rawShapes, vp.w, vp.h])

  // 换地图：清视图适配标记、选中/工具/撤销栈（撤销栈按地图隔离）
  useEffect(() => {
    autoFitDone.current = false
    viewTouched.current = false
    setSelected(null); setAddPos(null); setHover(null); setHoverCell(null)
    setTool('select'); setPaintTarget(null); setDraft(null); setBoxPreview(null); setPickerOpen(false)
    setUndoStack([]); setRedoStack([])
  }, [mapId])

  useEffect(() => {
    // 只在「首次打开这张图、且用户还没动过视图」时自动适配一次；若带返回定位名则优先居中该地点
    if (autoFitDone.current || viewTouched.current || loading || !curMap || !wrapRef.current) return
    if (wrapRef.current.clientWidth !== vp.w || wrapRef.current.clientHeight !== vp.h || !vp.w || !vp.h) return
    if (mapImage && !mapImageSize) return

    const focusName = pendingFocusNameRef.current
    if (focusName) {
      pendingFocusNameRef.current = null
      if (mapMode !== '图片') {
        const targetMk = markers.find(m => m.name === focusName)
        if (targetMk) {
          autoFitDone.current = true
          setSelected(targetMk.id)
          const s = rawShapes.get(targetMk.id)
          if (s && s.cells.size > 0) fitToMarker(targetMk.id)
          else fitView()
          return
        }
      }
    }

    if (mapMode === '图片') {
      if (!(mapImage && mapImageSize)) return
      autoFitDone.current = true
      fitView()
      return
    }

    let hasShape = false
    for (const s of rawShapes.values()) if (s.cells.size > 0) { hasShape = true; break }
    if (!hasShape) return
    autoFitDone.current = true
    fitView()
  }, [loading, curMap, vp, mapMode, mapImage, mapImageSize, fitView, fitToMarker, markers, rawShapes])

  /** 穿透进入子地图 */
  const enterChildMap = useCallback((targetMapId: string) => {
    if (!targetMapId || targetMapId === mapId) return
    pendingFocusNameRef.current = null
    setMapId(targetMapId)
  }, [mapId])

  /** 点面包屑跳回上级地图，并定位到原穿透地点 */
  const navigateBreadcrumb = useCallback((targetMapId: string, focusMarkerName?: string) => {
    if (!targetMapId || targetMapId === mapId) return
    pendingFocusNameRef.current = focusMarkerName || null
    setMapId(targetMapId)
  }, [mapId])

  /** 点击式缩放（触摸设备没有滚轮；算式与滚轮同一套锚点） */
  const zoomBy = useCallback((factor: number) => {
    viewTouched.current = true
    setView(v => {
      const k = Math.min(3, Math.max(0.04, v.k * factor))
      const cx = vp.w / 2, cy = vp.h / 2
      const wx = (cx - v.x) / v.k; const wy = (cy - v.y) / v.k
      return { k, x: cx - wx * k, y: cy - wy * k }
    })
  }, [vp.w, vp.h])

  useEffect(() => {
    const svg = svgRef.current
    if (!svg) return
    const onWheel = (ev: WheelEvent) => {
      viewTouched.current = true
      ev.preventDefault()
      const p = toViewBox(ev.clientX, ev.clientY)
      setView(v => {
        const k = Math.min(3, Math.max(0.04, v.k * Math.exp(-ev.deltaY * 0.0012)))
        const wx = (p.x - v.x) / v.k; const wy = (p.y - v.y) / v.k
        return { k, x: p.x - wx * k, y: p.y - wy * k }
      })
    }
    svg.addEventListener('wheel', onWheel, { passive: false })
    return () => svg.removeEventListener('wheel', onWheel)
  }, [loading, rows.length, toViewBox])

  // ---------- 工具 / 绘制入口 ----------
  /** 沿「层级归属」向上的全部祖先 id */
  const ancestorsOf = (id: string): Set<string> => {
    const out = new Set<string>()
    let m = byId.get(id)
    while (m?.parent) {
      const p = nameToMarker.get(m.parent)
      if (!p || out.has(p.id)) break
      out.add(p.id)
      m = p
    }
    return out
  }
  const finishPaint = () => {
    dragRef.current = null
    strokeRef.current = null
    setTool('select'); setPaintTarget(null); setBoxPreview(null); setDraft(null); setHoverCell(null)
    setPickerOpen(false)
    showToast('已退出绘制', 'info')
  }
  const startPaint = (id: string, t: 'paint' | 'erase' = 'paint') => {
    if (!byId.get(id)) return
    setPaintTarget(id); setTool(t); setSelected(id); setAddPos(null)
    setBoxPreview(null); setDraft(null); setHoverCell(null); setPickerOpen(false)
  }
  const openPicker = (t: 'paint' | 'erase' = 'paint') => {
    pendingToolRef.current = t
    setPickerOpen(true)
  }
  const pickRange = (id: string) => {
    setPickerOpen(false)
    startPaint(id, pendingToolRef.current)
  }
  /** 点工具：选「选择」= 退出绘制；选「画笔 / 橡皮」= 有选中范围直接画，否则开选择器 */
  const chooseTool = (t: MapTool) => {
    if (t === 'select') {
      if (tool !== 'select' || paintTarget) finishPaint()
      return
    }
    if (paintTarget) { setTool(t); return }
    if (selected && byId.get(selected)) { startPaint(selected, t); return }
    openPicker(t)
  }

  // ---------- 撤销 / 重做 ----------
  const pushUndo = (edits: CellEdit[]) => {
    if (!edits.length) return
    setUndoStack(prev => [...prev.slice(-29), edits])
    setRedoStack([])
  }
  const applyCellEdits = async (edits: CellEdit[], side: 'before' | 'after'): Promise<boolean> => {
    if (editBusy.current) return false
    editBusy.current = true
    try {
      const fresh = await db.getTableRows('geography')
      const changed: TableRow[] = []
      for (const e of edits) {
        const r = fresh.find(x => x.id === e.id)
        if (!r) continue
        if ((r.data['地图格子'] || '') === e[side]) continue
        const upd: TableRow = { ...r, data: { ...r.data, '地图格子': e[side] } }
        await db.saveTableRow(upd)
        changed.push(upd)
      }
      if (changed.length) setAllRows(prev => prev.map(x => changed.find(u => u.id === x.id) ?? x))
      return true
    } catch (err) {
      showToast('撤销 / 重做保存失败：' + (err instanceof Error ? err.message : String(err)), 'error')
      return false
    } finally {
      editBusy.current = false
    }
  }
  const undo = async () => {
    if (editBusy.current || dragRef.current) return
    const entry = undoStackRef.current[undoStackRef.current.length - 1]
    if (!entry) return
    if (!(await applyCellEdits(entry, 'before'))) return
    setUndoStack(prev => prev.slice(0, -1))
    setRedoStack(prev => [...prev.slice(-29), entry])
    showToast('已撤销上一步', 'info')
  }
  const redo = async () => {
    if (editBusy.current || dragRef.current) return
    const entry = redoStackRef.current[redoStackRef.current.length - 1]
    if (!entry) return
    if (!(await applyCellEdits(entry, 'after'))) return
    setRedoStack(prev => prev.slice(0, -1))
    setUndoStack(prev => [...prev.slice(-29), entry])
    showToast('已重做', 'info')
  }
  /** 把一次格子修改落库并记入撤销栈（从 DB 读最新行，避免快速连续笔划用旧快照覆盖） */
  const persistCells = async (id: string, before: string, after: string) => {
    try {
      const fresh = await db.getTableRows('geography')
      const r = fresh.find(x => x.id === id)
      if (!r) return
      const upd: TableRow = { ...r, data: { ...r.data, '地图格子': after } }
      await db.saveTableRow(upd)
      setAllRows(prev => prev.map(x => (x.id === id ? upd : x)))
      pushUndo([{ id, before, after }])
    } catch (err) {
      showToast('保存失败：' + (err instanceof Error ? err.message : String(err)), 'error')
    }
  }

  // ---------- 指针交互 ----------
  const onPointerDown = (e: RPointerEvent<SVGElement>, kind: 'node' | 'pan', _mk?: Marker) => {
    viewTouched.current = true
    const rightBtn = e.button === 2
    if (e.button !== 0 && !rightBtn && e.pointerType === 'mouse') return
    e.preventDefault()
    svgRef.current?.setPointerCapture(e.pointerId)
    const v = toViewBox(e.clientX, e.clientY)
    // 🔴 纯图片静态模式：仅允许画布平移，禁止编辑 / 绘制 / 选中地点
    if (mapMode === '图片') {
      dragRef.current = { kind: 'pan', startVX: v.x, startVY: v.y, origView: view, moved: false }
      return
    }
    if (tool !== 'select') {
      if (rightBtn) {
        // 绘制模式右键拖动 = 平移；右键原地松开 = 退出绘制
        dragRef.current = { kind: 'pan2', startVX: v.x, startVY: v.y, origView: view, moved: false }
        return
      }
      if (!paintTarget || !byId.get(paintTarget)) return
      // 笔划开始：冻结一份对照规则（祖先 / 异系 / 子孙）
      const base = new Set(rawShapes.get(paintTarget)?.cells ?? [])
      const ancIds = ancestorsOf(paintTarget)
      const ancestorSets: Set<string>[] = []
      for (const a of ancIds) {
        const s = rawShapes.get(a)
        if (s && s.cells.size > 0) ancestorSets.push(s.cells)
      }
      const foreignSets: Set<string>[] = []
      for (const mk of markers) {
        if (mk.id === paintTarget || ancIds.has(mk.id)) continue
        const s = rawShapes.get(mk.id)
        if (s && s.cells.size > 0) foreignSets.push(s.cells)
      }
      const descendantSets: Set<string>[] = []
      for (const dId of subtreeCache.get(paintTarget) ?? [paintTarget]) {
        if (dId === paintTarget) continue
        const s = rawShapes.get(dId)
        if (s && s.cells.size > 0) descendantSets.push(s.cells)
      }
      const w = vbToWorld(v.x, v.y)
      strokeRef.current = {
        id: paintTarget, action: tool, before: serializeCells(base), base,
        rules: { ancestorSets, foreignSets, descendantSets }, start: cellOf(w.x, w.y),
      }
      dragRef.current = { kind: 'stroke', startVX: v.x, startVY: v.y, origView: view, moved: false }
      return
    }
    if (kind === 'node' && _mk) {
      e.stopPropagation()
      const w = vbToWorld(v.x, v.y)
      dragRef.current = { kind: 'node', name: _mk.id, startVX: v.x, startVY: v.y, startHex: cellOf(w.x, w.y), origView: view, moved: false }
    } else {
      dragRef.current = { kind: 'pan', startVX: v.x, startVY: v.y, origView: view, moved: false }
    }
  }

  const onPointerMove = (e: RPointerEvent<SVGElement>) => {
    const d = dragRef.current
    const v = toViewBox(e.clientX, e.clientY)
    if (!d) {
      // 绘制态：只更新悬停格预览
      if (mapMode !== '图片' && tool !== 'select') {
        const w = vbToWorld(v.x, v.y)
        const c = cellOf(w.x, w.y)
        setHoverCell(prev => (prev && prev.gx === c.gx && prev.gy === c.gy ? prev : c))
      } else if (hoverCell) setHoverCell(null)
      return
    }
    const dvx = v.x - d.startVX; const dvy = v.y - d.startVY
    if (!d.moved && Math.hypot(dvx, dvy) > 3) d.moved = true
    if (!d.moved) return
    if (d.kind === 'pan' || d.kind === 'pan2') {
      setView(prev => ({ x: d.origView.x + dvx, y: d.origView.y + dvy, k: prev.k }))
      return
    }
    if (d.kind === 'stroke') {
      const s = strokeRef.current
      if (!s) return
      const w = vbToWorld(v.x, v.y)
      const c = cellOf(w.x, w.y)
      const box = { x0: s.start.gx, y0: s.start.gy, x1: c.gx, y1: c.gy }
      setBoxPreview(box)
      const cells = rectCells(box.x0, box.y0, box.x1, box.y1)
      // 过大时只给预览框、不计算草稿（松手会提示缩小）
      setDraft(cells ? { id: s.id, cells: applyBrush(s.base, cells, s.action, s.rules).next } : null)
      return
    }
    if (d.kind === 'node') {
      const rootId = d.name
      const rootMk = byId.get(rootId)
      const rootShape = rawShapes.get(rootId)
      if (!rootMk || !rootShape || rootShape.cells.size === 0) return
      const w = vbToWorld(v.x, v.y, d.origView)
      const curHex = cellOf(w.x, w.y)
      const startAx = offsetToAxial(d.startHex.gx, d.startHex.gy)
      const curAx = offsetToAxial(curHex.gx, curHex.gy)
      let dq = curAx.q - startAx.q
      let dr = curAx.r - startAx.r
      const pMk = rootMk.parent ? nameToMarker.get(rootMk.parent) : null
      const pShape = pMk ? rawShapes.get(pMk.id) : null
      if (pShape && pShape.cells.size > 0) {
        const fits = (mq: number, mr: number): boolean => {
          for (const k of rootShape.cells) {
            const [gx, gy] = k.split(',').map(Number)
            const shifted = translateHexCell(gx, gy, mq, mr)
            if (!pShape.cells.has(cellKey(shifted.gx, shifted.gy))) return false
          }
          return true
        }
        if (!fits(dq, dr)) {
          if (fits(dq, 0)) dr = 0
          else if (fits(0, dr)) dq = 0
          else { dq = 0; dr = 0 }
        }
      }
      if (dq === 0 && dr === 0) return
      setDragOverride(prev => {
        const map = new Map(prev)
        for (const id of subtreeCache.get(rootId) ?? [rootId]) map.set(id, { dq, dr })
        return map
      })
    }
  }

  const onPointerUp = (e: RPointerEvent<SVGElement>) => {
    const d = dragRef.current
    dragRef.current = null
    if (!d) return
    if (d.kind === 'pan2') {
      if (!d.moved) finishPaint()
      return
    }
    if (d.kind === 'stroke') {
      const s = strokeRef.current
      strokeRef.current = null
      setBoxPreview(null)
      setDraft(null)
      if (!s) return
      const v = toViewBox(e.clientX, e.clientY)
      const w = vbToWorld(v.x, v.y)
      const end = cellOf(w.x, w.y)
      // 拖拽 = 框选矩形批量；单击 = 单格
      const cells = d.moved
        ? rectCells(s.start.gx, s.start.gy, end.gx, end.gy)
        : [cellKey(s.start.gx, s.start.gy)]
      if (!cells) {
        showToast('框选范围过大（超过 20000 格），请缩小范围重试', 'error')
        return
      }
      const out = applyBrush(s.base, cells, s.action, s.rules)
      if (out.added === 0 && out.removed === 0) {
        showToast(out.skipped > 0 ? `${out.skipped} 格越界、重叠或被占，未修改` : '没有可修改的格子', 'info')
        return
      }
      const after = serializeCells(out.next)
      void persistCells(s.id, s.before, after).then(() => {
        if (out.skipped > 0) {
          showToast(`已修改 ${out.added + out.removed} 格；${out.skipped} 格因越界 / 重叠 / 子孙占用被跳过`, 'info')
        }
      })
      return
    }
    if (d.kind === 'node' && d.name) {
      if (!d.moved) {
        const now = Date.now()
        const prev = lastNodeClickRef.current
        const childMap = childMapByMarkerId.get(d.name)
        if (prev && prev.id === d.name && now - prev.ts < 360 && childMap) {
          lastNodeClickRef.current = null
          enterChildMap(childMap.id)
          showToast(`已进入「${childMap.data['名称'] || '下级详图'}」`, 'info')
          return
        }
        lastNodeClickRef.current = { id: d.name, ts: now }
        setSelected(d.name); setAddPos(null)
        return
      }
      lastNodeClickRef.current = null
      const ids = [...new Set(subtreeCache.get(d.name) ?? [d.name])]
      const updates: { r: TableRow; upd: TableRow }[] = []
      const edits: CellEdit[] = []
      for (const id of ids) {
        const off = dragOverride.get(id)
        if (!off || (!off.dq && !off.dr)) continue
        const r = rows.find(x => x.id === id)
        if (!r) continue
        const before = r.data['地图格子'] || ''
        const cur = parseCells(before)
        if (cur.size === 0) continue
        const moved = new Set<string>()
        for (const k of cur) {
          const [gx, gy] = k.split(',').map(Number)
          const shifted = translateHexCell(gx, gy, off.dq, off.dr)
          moved.add(cellKey(shifted.gx, shifted.gy))
        }
        const after = serializeCells(moved)
        if (after === before) continue
        updates.push({ r, upd: { ...r, data: { ...r.data, '地图格子': after } } })
        edits.push({ id, before, after })
      }
      setDragOverride(new Map())
      if (updates.length) {
        void (async () => {
          try {
            for (const u of updates) await db.saveTableRow(u.upd)
            setAllRows(prev => prev.map(x => updates.find(u => u.r.id === x.id)?.upd ?? x))
            pushUndo(edits)
          } catch (err) {
            showToast('移动保存失败：' + (err instanceof Error ? err.message : String(err)), 'error')
          }
        })()
      }
      return
    }
    // 空白处：未发生位移即视为「点击空白新增」（纯图片模式下禁用）
    // （setPointerCapture 会把 click 转投到 svg，判定必须在 pointerup 里做，不能依赖 click）
    if (d.kind === 'pan' && !d.moved && mapMode !== '图片') {
      const v = toViewBox(e.clientX, e.clientY)
      const w = vbToWorld(v.x, v.y)
      setSelected(null)
      setAddPos({ x: w.x, y: w.y })
    }
  }

  const onPointerLeave = () => {
    if (!dragRef.current) setHoverCell(null)
  }

  // ---------- 数据写入（与旧版同口径） ----------
  const createMarker = async (name: string, category: string, parent: string) => {
    if (!addPos || !name.trim()) return
    const pid = db.getCurrentProjectId()
    const row: TableRow = {
      id: uid(), projectId: pid, tabId: 'geography', order: allRows.length,
      data: {
        '名称': name.trim(),
        '类别': category || '区域', ...(parent ? { '层级归属': parent } : {}),
        // 就地新增的地点默认落在当前地图上，否则新点会立刻从画布上消失
        ...(curMapName ? { '所属地图': curMapName } : {}),
      },
    }
    await db.saveTableRow(row)
    setAllRows(prev => [...prev, row])
    setAddPos(null)
    setSelected(row.id)
    showToast(`已登记「${name.trim()}」，在右侧点「开始绘制」为它画出地理形状`, 'success')
  }

  const updateSelected = async (patch: Record<string, string>) => {
    if (!selected) return
    const r = rows.find(x => x.id === selected)
    if (!r) return
    const updated: TableRow = { ...r, data: { ...r.data, ...patch } }
    await db.saveTableRow(updated)
    setAllRows(prev => prev.map(x => x.id === selected ? updated : x))
  }
  const clearCoords = async () => {
    if (!selected) return
    const nm = rows.find(x => x.id === selected)?.data['名称'] || '该范围'
    const ok = await confirmDialog({
      title: `清空「${nm}」的绘制？`,
      message: '这个范围画好的所有格子会被清掉并从地图上消失，《地理风物》档案仍完整保留。\n\n确定清空吗？',
      confirmText: '清空绘制',
      cancelText: '取消',
    })
    if (!ok) return
    await updateSelected({ '地图格子': '' })
    if (paintTarget === selected) finishPaint()
    setSelected(null)
    showToast(`已清空「${nm}」的绘制（《地理风物》条目保留）`, 'info')
  }
  const deleteMarker = async () => {
    if (!selected) return
    const r = rows.find(x => x.id === selected)
    const nm = r?.data['名称'] || '该地点'
    const ok = await confirmDialog({
      title: `删除地点「${nm}」？`,
      message:
        '注意：这是「连库删除」：\n'
        + `《地理风物》里的「${nm}」整条档案（范围与面积、相对地理位置、行程时间等全部字段）会一起消失，且无法撤销。\n\n`
        + '如果只是想擦掉它画好的格子、但保留档案 —— 请改用「清空绘制」。',
      confirmText: '确认两边一起删除',
      cancelText: '取消',
      danger: true,
    })
    if (!ok) return
    await db.deleteTableRow(selected)
    setAllRows(prev => prev.filter(x => x.id !== selected))
    if (paintTarget === selected) finishPaint()
    setSelected(null)
    showToast(`已删除「${nm}」（地图与《地理风物》同步移除）`, 'success')
  }
  const gotoTable = () => window.dispatchEvent(new CustomEvent('yfe:navigate', { detail: 'geography' }))

  /** 为某地点一键新建下级详图并直接进入 */
  const createChildMapForMarker = async (
    mk: Marker,
    opts: { name: string; kmPerCell: string; note: string; placeName?: string; parentMapName?: string },
  ) => {
    const name = opts.name.trim()
    if (!name) return
    if (maps.some(m => (m.data['名称'] || '') === name)) {
      showToast('已有同名地图，换个名字', 'error')
      return
    }
    const newId = uid()
    const row: TableRow = {
      id: newId,
      projectId: db.getCurrentProjectId(),
      tabId: 'geomaps',
      order: maps.length,
      data: {
        '编号': '',
        '名称': name,
        '每格公里': String(parseKmPerCell(opts.kmPerCell)),
        '说明': opts.note.trim(),
        '对应地点': (opts.placeName ?? mk.name).trim(),
        '上级地图': (opts.parentMapName ?? curMapName).trim(),
      },
    }
    await db.saveTableRow(row)
    await load()
    pendingFocusNameRef.current = null
    setMapId(newId)
    showToast(`已创建并进入详图「${name}」`, 'success')
  }

  /** 将一张已有地图绑定为当前选中地点的下级详图 */
  const bindChildMap = async (targetMapId: string, markerName: string) => {
    const target = maps.find(m => m.id === targetMapId)
    if (!target || target.id === mapId) return
    const updated: TableRow = {
      ...target,
      data: { ...target.data, '对应地点': markerName.trim(), '上级地图': curMapName },
    }
    await db.saveTableRow(updated)
    setMaps(prev => prev.map(m => (m.id === targetMapId ? updated : m)))
    showToast(`已将「${target.data['名称'] || ''}」关联为「${markerName}」的详图`, 'success')
  }

  /** 解除下级详图绑定 */
  const unbindChildMap = async (targetMapId: string) => {
    const target = maps.find(m => m.id === targetMapId)
    if (!target) return
    const updated: TableRow = {
      ...target,
      data: { ...target.data, '对应地点': '', '上级地图': '' },
    }
    await db.saveTableRow(updated)
    setMaps(prev => prev.map(m => (m.id === targetMapId ? updated : m)))
    showToast('已解除详图关联', 'info')
  }

  // ---------- 键盘快捷键 ----------
  const hotRef = useRef<HotActions | null>(null)
  hotRef.current = { undo, redo, chooseTool, finishPaint, tool, mapMode, pickerOpen, addPos, setAddPos, selected, setSelected }
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const h = hotRef.current
      if (!h) return
      if (h.mapMode === '图片') return
      const el = e.target as HTMLElement | null
      const tag = el?.tagName || ''
      const inField = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || !!el?.isContentEditable
      if (e.isComposing) return
      const mod = e.ctrlKey || e.metaKey
      const key = e.key.toLowerCase()
      if (key === 'escape') {
        if (h.pickerOpen) return
        if (h.tool !== 'select') { e.preventDefault(); h.finishPaint(); return }
        if (h.addPos) { e.preventDefault(); h.setAddPos(null); return }
        if (inField) return
        if (h.selected) h.setSelected(null)
        return
      }
      if (inField) return
      if (mod && key === 'z') { e.preventDefault(); if (e.shiftKey) void h.redo(); else void h.undo(); return }
      if (mod && key === 'y') { e.preventDefault(); void h.redo(); return }
      if (mod || e.altKey) return
      if (h.pickerOpen) return
      if (key === 'v') h.chooseTool('select')
      else if (key === 'b') h.chooseTool('paint')
      else if (key === 'e') h.chooseTool('erase')
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const selMarker = markers.find(m => m.id === selected) || null
  const selLinked = selected ? linked.get(selected) : undefined
  const anyLayerOn = layers.foreshadow || layers.character || layers.timeline

  return {
    curMap,
    curMapName,
    kmPerCell,
    mapStyle,
    setMapStyle,
    mapNote,
    mapMode,
    mapImage,
    mapImageSize,
    setMapImageSize,
    rows,
    wrapRef,
    svgRef,
    load,
    categoryNames,
    markers,
    byId,
    depthMap,
    spaceColors,
    spaceShapes,
    drawnIds,
    linked,
    childMapByMarkerId,
    breadcrumbs,
    enterChildMap,
    navigateBreadcrumb,
    createChildMapForMarker,
    bindChildMap,
    unbindChildMap,
    fitView,
    fitToMarker,
    zoomBy,
    onPointerDown,
    onPointerMove,
    onPointerUp,
    onPointerLeave,
    createMarker,
    updateSelected,
    clearCoords,
    deleteMarker,
    gotoTable,
    selMarker,
    selLinked,
    anyLayerOn,
    allRows,
    maps,
    mapId,
    setMapId,
    loading,
    view,
    hover,
    setHover,
    selected,
    /** 供图例 / 范围树 / 外部入口点选某个范围（等价于点画布上的那个空间） */
    selectMarker: setSelected,
    addPos,
    setAddPos,
    layers,
    setLayers,
    // 工具 / 绘制
    tool,
    paintTarget,
    chooseTool,
    startPaint,
    finishPaint,
    pickerOpen,
    setPickerOpen,
    openPicker,
    pickRange,
    boxPreview,
    hoverCell,
    // 撤销 / 重做
    undo,
    redo,
    canUndo: undoStack.length > 0,
    canRedo: redoStack.length > 0,
    vp,
  }
}
