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
import * as db from '@/lib/db'
import type { CardRecord, TableRow } from '@/lib/types'
import { showToast } from '@/components/dialogs/dialogs'
import type { ResolvedOption } from '@/components/common/CustomSelect'
import { MAP_CARTO_STYLES, MAP_CARTO_STYLE_IDS, type MapCartoStyleId } from '@/lib/settings/palette'
import { usePersistedEnum } from '@/lib/settings/uiPrefs'
import {
  BUILTIN_CATEGORIES, hashNum, locEquals, cardLocEquals,
  shapeOf, shapeOfCells, buildChildMap, subtreeIds, cellKey,
  parseKmPerCell, resolveChildMap, buildMapBreadcrumbs, translateHexCell,
} from '@/components/world/geoMapGeometry'
import type { SpaceShape, Marker, Linked } from '@/components/world/geoMapGeometry'
import type { MapTool, ViewState, CellEdit, StrokeState, Drag, MapUndoEntry } from '@/components/world/geoMapModelTypes'
import { GEO_MAP_PINS_FIELD } from '@/components/world/geoMapPins'
import { useGeoMapPins } from '@/components/world/useGeoMapPins'
import { useGeoMapDataLoader } from '@/components/world/useGeoMapDataLoader'
import { useGeoMapViewport } from '@/components/world/useGeoMapViewport'
import { useGeoMapMarkerOps } from '@/components/world/useGeoMapMarkerOps'
import { useGeoMapHotkeys } from '@/components/world/useGeoMapHotkeys'
import { useGeoMapPointer } from '@/components/world/useGeoMapPointer'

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
  /** 默认只读浏览模式（F-07A）：打开地图或切换地图时默认 false，需显式点「编辑地图」进入 */
  const [editing, setEditingState] = useState(false)
  /** 工具模式：选择 / 画笔 / 橡皮 */
  const [tool, setTool] = useState<MapTool>('select')
  /** 正在绘制的范围 id（null = 未进入绘制） */
  const [paintTarget, setPaintTarget] = useState<string | null>(null)
  /** 框选范围选择器（RangePicker）是否打开 */
  const [pickerOpen, setPickerOpen] = useState(false)
  const pendingToolRef = useRef<'paint' | 'erase'>('paint')
  /** 框选预览矩形（1km 格坐标，含起点与当前点） */
  const [boxPreview, setBoxPreview] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null)
  /** 标尺测距（世界坐标）：start/end 与是否已固定第二点 */
  const [measureStart, setMeasureStart] = useState<{ x: number; y: number } | null>(null)
  const [measureEnd, setMeasureEnd] = useState<{ x: number; y: number } | null>(null)
  const [measureFixed, setMeasureFixed] = useState(false)
  const resetMeasure = useCallback(() => {
    setMeasureStart(null)
    setMeasureEnd(null)
    setMeasureFixed(false)
  }, [])
  /** 指针当前悬停的格（绘制态显示一个格框） */
  const [hoverCell, setHoverCell] = useState<{ gx: number; gy: number } | null>(null)
  /** 笔划进行中的即时格子集合（不落库，松手后一次提交） */
  const [draft, setDraft] = useState<{ id: string; cells: Set<string> } | null>(null)
  /** 撤销 / 重做栈（每项一次笔划 / 框选 / 移动 / 图钉改动） */
  const [undoStack, setUndoStack] = useState<MapUndoEntry[]>([])
  const [redoStack, setRedoStack] = useState<MapUndoEntry[]>([])
  const pushUndoEntry = useCallback((entry: MapUndoEntry) => {
    setUndoStack(prev => [...prev.slice(-29), entry])
    setRedoStack([])
  }, [])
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

  const { load } = useGeoMapDataLoader({
    setAllRows, setMaps, setMapId, setFs, setTl, setChars, setCatOptions, setLoading,
  })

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

  // ---------- 图钉（4.0 Phase B）----------
  const pinsState = useGeoMapPins({
    curMap, mapId, mapMode, selectedMarker: selected, addPos, markers, spaceShapes,
    setMaps, setSelectedMarker: setSelected, setAddPos, pushUndoEntry,
  })
  const {
    pins, pinsCorrupted, selectedPin, selectedPinId, pinDragPos, setPinDragPos,
    danglingPinIds, selectPin, addPinAt, movePin, updatePin, removePin,
  } = pinsState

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
  const setEditing = useCallback((next: boolean | ((prev: boolean) => boolean)) => {
    setEditingState(prev => {
      const val = typeof next === 'function' ? next(prev) : next
      if (!val) {
        dragRef.current = null
        strokeRef.current = null
        setTool(cur => (cur === 'measure' ? 'measure' : 'select'))
        setPaintTarget(null)
        setAddPos(null)
        setBoxPreview(null)
        setDraft(null)
        setHoverCell(null)
        setPickerOpen(false)
        setDragOverride(new Map())
      }
      return val
    })
  }, [])
  // 切入/切出纯图片静态模式时复位交互状态，并允许重新适配视口
  useEffect(() => {
    autoFitDone.current = false
    viewTouched.current = false
    setEditingState(false)
    if (mapMode !== '图片') return
    dragRef.current = null
    strokeRef.current = null
    setTool('select'); setPaintTarget(null); setSelected(null); setAddPos(null)
    setBoxPreview(null); setDraft(null); setHoverCell(null); setPickerOpen(false)
    setDragOverride(new Map())
    resetMeasure()
  }, [mapMode, resetMeasure])

  const { fitView, fitToMarker, zoomBy } = useGeoMapViewport({
    vp, setView, rawShapes, mapMode, mapImage, mapImageSize, svgRef, loading,
    rowCount: rows.length, toViewBox, viewTouched,
  })

  // 换地图：清视图适配标记、编辑态/选中/工具/撤销栈（撤销栈按地图隔离）
  useEffect(() => {
    autoFitDone.current = false
    viewTouched.current = false
    setEditingState(false)
    setSelected(null); setAddPos(null); setHover(null); setHoverCell(null)
    setTool('select'); setPaintTarget(null); setDraft(null); setBoxPreview(null); setPickerOpen(false)
    setUndoStack([]); setRedoStack([])
    resetMeasure()
  }, [mapId, resetMeasure])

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
    if (!editing || !byId.get(id)) return
    setPaintTarget(id); setTool(t); setSelected(id); setAddPos(null)
    setBoxPreview(null); setDraft(null); setHoverCell(null); setPickerOpen(false)
  }
  const openPicker = (t: 'paint' | 'erase' = 'paint') => {
    if (!editing) return
    pendingToolRef.current = t
    setPickerOpen(true)
  }
  const pickRange = (id: string) => {
    setPickerOpen(false)
    startPaint(id, pendingToolRef.current)
  }
  /** 点工具：选「选择」= 退出绘制；选「画笔 / 橡皮 / 图钉」仅编辑态允许；「标尺」只读态也允许 */
  const chooseTool = (t: MapTool) => {
    if (t === 'select') {
      if (tool === 'paint' || tool === 'erase') {
        finishPaint()
        return
      }
      if (tool === 'pin' || tool === 'measure') {
        setTool('select')
        resetMeasure()
        selectPin(null)
        return
      }
      if (paintTarget) finishPaint()
      return
    }
    if (t !== 'measure' && !editing) return
    if (t === 'pin' || t === 'measure') {
      if (tool === t) {
        setTool('select')
        resetMeasure()
        selectPin(null)
        return
      }
      dragRef.current = null
      strokeRef.current = null
      setPaintTarget(null)
      setBoxPreview(null)
      setDraft(null)
      setHoverCell(null)
      setPickerOpen(false)
      setSelected(null)
      setAddPos(null)
      selectPin(null)
      resetMeasure()
      setTool(t)
      return
    }
    if (paintTarget) { setTool(t); return }
    if (selected && byId.get(selected)) { startPaint(selected, t); return }
    openPicker(t)
  }

  // ---------- 撤销 / 重做 ----------
  const pushUndo = (edits: CellEdit[]) => {
    if (!edits.length) return
    pushUndoEntry({ kind: 'cells', edits })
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
  /** 图钉撤销：把《地图》行的「地点图钉」整串写回 before/after */
  const applyPinRaw = async (mapId: string, raw: string): Promise<boolean> => {
    if (editBusy.current) return false
    editBusy.current = true
    try {
      const fresh = await db.getTableRows('geomaps')
      const r = fresh.find(x => x.id === mapId)
      if (!r) return false
      if ((r.data[GEO_MAP_PINS_FIELD] || '') === raw) return true
      const upd: TableRow = { ...r, data: { ...r.data, [GEO_MAP_PINS_FIELD]: raw } }
      await db.saveTableRow(upd)
      setMaps(prev => prev.map(x => (x.id === mapId ? upd : x)))
      return true
    } catch (err) {
      showToast('撤销 / 重做保存失败：' + (err instanceof Error ? err.message : String(err)), 'error')
      return false
    } finally {
      editBusy.current = false
    }
  }
  const applyUndoEntry = async (entry: MapUndoEntry, side: 'before' | 'after'): Promise<boolean> => {
    if (entry.kind === 'cells') return applyCellEdits(entry.edits, side)
    return applyPinRaw(entry.mapId, side === 'before' ? entry.before : entry.after)
  }
  const undo = async () => {
    if (!editing || editBusy.current || dragRef.current) return
    const entry = undoStackRef.current[undoStackRef.current.length - 1]
    if (!entry) return
    if (!(await applyUndoEntry(entry, 'before'))) return
    setUndoStack(prev => prev.slice(0, -1))
    setRedoStack(prev => [...prev.slice(-29), entry])
    showToast('已撤销上一步', 'info')
  }
  const redo = async () => {
    if (!editing || editBusy.current || dragRef.current) return
    const entry = redoStackRef.current[redoStackRef.current.length - 1]
    if (!entry) return
    if (!(await applyUndoEntry(entry, 'after'))) return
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
  const { onPointerDown, onPointerMove, onPointerUp, onPointerLeave } = useGeoMapPointer({
    view, setView, viewTouched, tool, editing, mapMode, paintTarget, hoverCell, toViewBox, svgRef, dragRef, strokeRef,
    lastNodeClickRef, rawShapes, markers, byId, nameToMarker, subtreeCache, childMapByMarkerId,
    dragOverride, rows, setHoverCell, setBoxPreview, setDraft, setDragOverride, setSelected,
    setAddPos, setAllRows, enterChildMap, persistCells, finishPaint, ancestorsOf, pushUndo,
    pins, onPinClick: selectPin,
    onPinDrop: (id, x, y) => { void movePin(id, x, y) },
    setPinDragPos,
    onPinAdd: pos => { void addPinAt(pos) },
    onMeasurePoint: handleMeasurePoint,
    onMeasureHover: handleMeasureHover,
  })

  const {
    createMarker, updateSelected, clearCoords, deleteMarker, gotoTable,
    createChildMapForMarker, bindChildMap, unbindChildMap,
  } = useGeoMapMarkerOps({
    rows, selected, paintTarget, maps, allRows, curMapName, mapId, addPos,
    setAllRows, setMaps, setSelected, setAddPos, setMapId, finishPaint, load,
    clearPendingFocusName: () => { pendingFocusNameRef.current = null },
  })

  // ---------- 标尺取点 ----------
  function handleMeasurePoint(w: { x: number; y: number }) {
    if (!measureStart || measureFixed) {
      setMeasureStart(w)
      setMeasureEnd(null)
      setMeasureFixed(false)
      return
    }
    setMeasureEnd(w)
    setMeasureFixed(true)
  }
  function handleMeasureHover(w: { x: number; y: number } | null) {
    if (!measureStart || measureFixed) return
    setMeasureEnd(w)
  }

  // ---------- 键盘快捷键 ----------
  useGeoMapHotkeys({ undo, redo, chooseTool, finishPaint, tool, editing, mapMode, pickerOpen, addPos, setAddPos, selected, setSelected })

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
    editing,
    setEditing,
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
    // 图钉（4.0 Phase B）
    pins,
    pinsCorrupted,
    selectedPin,
    selectedPinId,
    pinDragPos,
    setPinDragPos,
    danglingPinIds,
    selectPin,
    addPinAt,
    movePin,
    updatePin,
    removePin,
    // 标尺（4.0 Phase B）
    measureStart,
    measureEnd,
    measureFixed,
    handleMeasurePoint,
    handleMeasureHover,
    resetMeasure,
  }
}
