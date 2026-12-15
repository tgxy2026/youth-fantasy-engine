/**
 * GeoMapEditor 的状态与交互（2026-12-15 地图模块重写 · 统一度量单位）。
 *
 * 🔴 统一口径：**1 格 = 1 公里**，恒 1km —— 代码里没有精度档位、没有档位切换、没有聚合大格。
 *    世界坐标 = 格坐标 × G，换算只在本文件的 toViewBox→vbToWorld→cellOf 一条链上完成。
 *    （旧实现 selRect 起点用原始 viewBox、`cellAt` 又按档位再除一次：10km 档点一下画布 480 格变 0 格。）
 *
 * 交互模型：
 *   · tool = 'select'：点范围选中、拖范围整树平移（吸附整格）、拖空白平移、点空白新增地点；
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
import {
  BUILTIN_CATEGORIES, G, hashNum, locEquals, cardLocEquals, parseCells, serializeCells,
  shapeOf, shapeOfCells, buildChildMap, subtreeIds, cellKey,
} from '@/components/world/geoMapGeometry'
import type { SpaceShape, Marker, Linked } from '@/components/world/geoMapGeometry'
import { applyBrush, rectCells, type BrushRules } from '@/components/world/geoMapPaint'

/**
 * 顶层色相环：固定、分散的 10 个色相。
 * 🔴 原来直接 `hashNum(id) % 360` 取任意色相 —— 容易撞出荧光绿 / 土黄 / 品红这类刺眼组合。
 * 收成固定色环后色相分布可控；仍按 id 哈希取色 ⇒ 同一张图重开颜色不变，增删别的地图也不串色。
 */
const SPACE_HUE_RING = [212, 158, 268, 32, 340, 190, 96, 250, 16, 300]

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
  | { kind: 'node'; name: string; startVX: number; startVY: number; origView: ViewState; moved: boolean }
  | { kind: 'pan' | 'pan2' | 'stroke'; startVX: number; startVY: number; origView: ViewState; moved: boolean }

interface HotActions {
  undo: () => Promise<void>
  redo: () => Promise<void>
  chooseTool: (t: MapTool) => void
  finishPaint: () => void
  tool: MapTool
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
  /** 拖拽中的整组格偏移（格数）：Map<空间id, {dx,dy}> */
  const [dragOverride, setDragOverride] = useState<Map<string, { dx: number; dy: number }>>(new Map())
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

  /** 层级自适应配色：顶级取固定色相环；子级 = 父色相 +140°（高对比），同父兄弟再 +45° 错开。 */
  const spaceColors = useMemo(() => {
    const m = new Map<string, string>()
    const hueCache = new Map<string, number>()
    const childIdx = new Map<string, number>()
    const hueOf = (mk: Marker): number => {
      const cached = hueCache.get(mk.id)
      if (cached != null) return cached
      let h: number
      const p = mk.parent ? nameToMarker.get(mk.parent) : null
      if (!p || p.id === mk.id) {
        h = SPACE_HUE_RING[hashNum(mk.id) % SPACE_HUE_RING.length]
      } else {
        h = (hueOf(p) + 140 + (childIdx.get(p.id) ?? 0) * 45) % 360
        childIdx.set(p.id, (childIdx.get(p.id) ?? 0) + 1)
      }
      hueCache.set(mk.id, h)
      return h
    }
    for (const mk of markers) m.set(mk.id, `hsl(${hueOf(mk)} 56% 57%)`)
    return m
  }, [markers, nameToMarker])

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
      if (o && (o.dx || o.dy)) {
        const cells = new Set<string>()
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
        for (const k of s.cells) {
          const [gx, gy] = k.split(',').map(Number)
          cells.add(cellKey(gx + o.dx, gy + o.dy))
          minX = Math.min(minX, gx + o.dx); minY = Math.min(minY, gy + o.dy)
          maxX = Math.max(maxX, gx + o.dx); maxY = Math.max(maxY, gy + o.dy)
        }
        withDrag.set(mk.id, {
          cells,
          bbox: { x: minX * G, y: minY * G, w: (maxX - minX + 1) * G, h: (maxY - minY + 1) * G },
        })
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
  /** 世界坐标 → 绝对 1km 格坐标（全局唯一一处换算） */
  const cellOf = (wx: number, wy: number) => ({ gx: Math.floor(wx / G), gy: Math.floor(wy / G) })

  /** 居中内容：全部已绘制空间 + 底图图片 */
  const fitView = useCallback(() => {
    const bboxes: { x: number; y: number; w: number; h: number }[] = []
    for (const s of rawShapes.values()) if (s.cells.size > 0) bboxes.push(s.bbox)
    if (mapImage && mapImageSize) bboxes.push({ x: 0, y: 0, w: mapImageSize.w, h: mapImageSize.h })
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
  }, [rawShapes, vp, mapImage, mapImageSize])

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
    // 只在「首次打开这张图、且用户还没动过视图」时自动适配一次
    if (autoFitDone.current || viewTouched.current || loading || !curMap || !wrapRef.current) return
    let hasShape = false
    for (const s of rawShapes.values()) if (s.cells.size > 0) { hasShape = true; break }
    if (!hasShape && !(mapImage && mapImageSize)) return
    if (wrapRef.current.clientWidth !== vp.w || wrapRef.current.clientHeight !== vp.h || !vp.w || !vp.h) return
    if (mapImage && !mapImageSize) return
    autoFitDone.current = true
    fitView()
  }, [loading, curMap, vp, mapImage, mapImageSize, fitView, rawShapes])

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
      dragRef.current = { kind: 'node', name: _mk.id, startVX: v.x, startVY: v.y, origView: view, moved: false }
    } else {
      dragRef.current = { kind: 'pan', startVX: v.x, startVY: v.y, origView: view, moved: false }
    }
  }

  const onPointerMove = (e: RPointerEvent<SVGElement>) => {
    const d = dragRef.current
    const v = toViewBox(e.clientX, e.clientY)
    if (!d) {
      // 绘制态：只更新悬停格预览
      if (tool !== 'select') {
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
      let sx = Math.round((dvx / d.origView.k) / G)
      let sy = Math.round((dvy / d.origView.k) / G)
      const pMk = rootMk.parent ? nameToMarker.get(rootMk.parent) : null
      const pShape = pMk ? rawShapes.get(pMk.id) : null
      if (pShape && pShape.cells.size > 0) {
        const fits = (mx: number, my: number): boolean => {
          for (const k of rootShape.cells) {
            const [gx, gy] = k.split(',').map(Number)
            if (!pShape.cells.has(cellKey(gx + mx, gy + my))) return false
          }
          return true
        }
        if (!fits(sx, sy)) {
          if (fits(sx, 0)) sy = 0
          else if (fits(0, sy)) sx = 0
          else { sx = 0; sy = 0 }
        }
      }
      if (sx === 0 && sy === 0) return
      setDragOverride(prev => {
        const map = new Map(prev)
        for (const id of subtreeCache.get(rootId) ?? [rootId]) map.set(id, { dx: sx, dy: sy })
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
        setSelected(d.name); setAddPos(null)
        return
      }
      const ids = [...new Set(subtreeCache.get(d.name) ?? [d.name])]
      const updates: { r: TableRow; upd: TableRow }[] = []
      const edits: CellEdit[] = []
      for (const id of ids) {
        const off = dragOverride.get(id)
        if (!off || (!off.dx && !off.dy)) continue
        const r = rows.find(x => x.id === id)
        if (!r) continue
        const before = r.data['地图格子'] || ''
        const cur = parseCells(before)
        if (cur.size === 0) continue
        const moved = new Set<string>()
        for (const k of cur) {
          const [gx, gy] = k.split(',').map(Number)
          moved.add(cellKey(gx + off.dx, gy + off.dy))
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
    // 空白处：未发生位移即视为「点击空白新增」
    // （setPointerCapture 会把 click 转投到 svg，判定必须在 pointerup 里做，不能依赖 click）
    if (d.kind === 'pan' && !d.moved) {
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

  // ---------- 键盘快捷键 ----------
  const hotRef = useRef<HotActions | null>(null)
  hotRef.current = { undo, redo, chooseTool, finishPaint, tool, pickerOpen, addPos, setAddPos, selected, setSelected }
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const h = hotRef.current
      if (!h) return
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
    curMapName,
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
