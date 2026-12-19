/**
 * 地图编辑 · 指针交互（4.0 · Phase 0 从 useGeoMapModel 原样抽出的纯行为拆分）
 *
 * 选择/绘制/橡皮/平移/框选/拖整树移动的 pointer 事件与双击穿透均逐字保留；
 * 坐标换算仍走唯一链：toViewBox → vbToWorld → cellOf(worldToHex)。
 */
import type { Dispatch, MutableRefObject, RefObject, SetStateAction } from 'react'
import type { PointerEvent as RPointerEvent } from 'react'
import * as db from '@/lib/db'
import type { TableRow } from '@/lib/types'
import { showToast } from '@/components/dialogs/dialogs'
import {
  G, cellKey, worldToHex, offsetToAxial, translateHexCell, parseCells, serializeCells,
  type Marker, type SpaceShape,
} from '@/components/world/geoMapGeometry'
import { applyBrush, rectCells } from '@/components/world/geoMapPaint'
import type { GeoMapPin } from '@/components/world/geoMapPins'
import type { CellEdit, Drag, MapTool, StrokeState, ViewState } from '@/components/world/geoMapModelTypes'

interface PointerArgs {
  view: ViewState
  setView: Dispatch<SetStateAction<ViewState>>
  /** 用户一碰画布即标记「视图已由用户控制」，阻止自动适配再次覆盖 */
  viewTouched: MutableRefObject<boolean>
  tool: MapTool
  editing: boolean
  mapMode: '格子' | '图片'
  paintTarget: string | null
  hoverCell: { gx: number; gy: number } | null
  toViewBox: (clientX: number, clientY: number) => { x: number; y: number }
  svgRef: RefObject<SVGSVGElement | null>
  dragRef: MutableRefObject<Drag | null>
  strokeRef: MutableRefObject<StrokeState | null>
  lastNodeClickRef: MutableRefObject<{ id: string; ts: number } | null>
  rawShapes: Map<string, SpaceShape>
  markers: Marker[]
  byId: Map<string, Marker>
  nameToMarker: Map<string, Marker>
  subtreeCache: Map<string, string[]>
  childMapByMarkerId: Map<string, TableRow>
  dragOverride: Map<string, { dq: number; dr: number }>
  rows: TableRow[]
  setHoverCell: Dispatch<SetStateAction<{ gx: number; gy: number } | null>>
  setBoxPreview: Dispatch<SetStateAction<{ x0: number; y0: number; x1: number; y1: number } | null>>
  setDraft: Dispatch<SetStateAction<{ id: string; cells: Set<string> } | null>>
  setDragOverride: Dispatch<SetStateAction<Map<string, { dq: number; dr: number }>>>
  setSelected: Dispatch<SetStateAction<string | null>>
  setAddPos: Dispatch<SetStateAction<{ x: number; y: number } | null>>
  setAllRows: Dispatch<SetStateAction<TableRow[]>>
  enterChildMap: (targetMapId: string) => void
  persistCells: (id: string, before: string, after: string) => Promise<void>
  finishPaint: () => void
  ancestorsOf: (id: string) => Set<string>
  pushUndo: (edits: CellEdit[]) => void
  // 4.0 Phase B：图钉 / 测距
  pins: GeoMapPin[]
  onPinClick: (id: string) => void
  onPinDrop: (id: string, x: number, y: number) => void
  setPinDragPos: Dispatch<SetStateAction<{ id: string; x: number; y: number } | null>>
  onPinAdd: (world: { x: number; y: number }) => void
  onMeasurePoint: (world: { x: number; y: number }) => void
  onMeasureHover: (world: { x: number; y: number } | null) => void
}

export function useGeoMapPointer(args: PointerArgs) {
  const {
    view, setView, viewTouched, tool, editing, mapMode, paintTarget, hoverCell, toViewBox, svgRef, dragRef, strokeRef,
    lastNodeClickRef, rawShapes, markers, byId, nameToMarker, subtreeCache, childMapByMarkerId,
    dragOverride, rows, setHoverCell, setBoxPreview, setDraft, setDragOverride, setSelected,
    setAddPos, setAllRows, enterChildMap, persistCells, finishPaint, ancestorsOf, pushUndo,
    pins, onPinClick, onPinDrop, setPinDragPos, onPinAdd, onMeasurePoint, onMeasureHover,
  } = args

  /** viewBox 坐标 → 世界坐标（去掉平移缩放） */
  const vbToWorld = (vx: number, vy: number, v: ViewState = view) => ({ x: (vx - v.x) / v.k, y: (vy - v.y) / v.k })
  /** 世界坐标 → 最近的 odd-r 六边形格坐标（全局唯一一处换算） */
  const cellOf = (wx: number, wy: number) => worldToHex(wx, wy, G)

  const onPointerDown = (e: RPointerEvent<SVGElement>, kind: 'node' | 'pan' | 'pin', _mk?: Marker, pinId?: string) => {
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
    // 图钉拖动（仅编辑模式 + 六边形模式；纯图片模式已在上面截断）
    if (kind === 'pin' && pinId && !rightBtn) {
      const pin = pins.find(p => p.id === pinId)
      if (pin) {
        e.stopPropagation()
        if (!editing) {
          onPinClick(pinId)
          return
        }
        dragRef.current = {
          kind: 'pin', id: pinId, startVX: v.x, startVY: v.y, origView: view,
          origX: pin.x, origY: pin.y, moved: false,
        }
        return
      }
    }
    // 图钉 / 标尺工具：左键拖空白平移，原地松开在 pointerup 处理（落钉 / 取点）
    if (tool === 'pin' || tool === 'measure') {
      dragRef.current = { kind: 'pan', startVX: v.x, startVY: v.y, origView: view, moved: false }
      return
    }
    if (tool !== 'select') {
      if (!editing) return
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
      // 标尺工具：实时预览终点
      if (mapMode !== '图片' && tool === 'measure') {
        onMeasureHover(vbToWorld(v.x, v.y))
      }
      // 绘制态：只更新悬停格预览（图钉 / 标尺不显示格框）
      if (mapMode !== '图片' && (tool === 'paint' || tool === 'erase')) {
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
    if (d.kind === 'pin') {
      setPinDragPos({
        id: d.id,
        x: d.origX + (v.x - d.startVX) / d.origView.k,
        y: d.origY + (v.y - d.startVY) / d.origView.k,
      })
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
      // 只读模式下严禁拖动移动区域（改为平移画布，避免误改数据）
      if (!editing) {
        setView(prev => ({ x: d.origView.x + dvx, y: d.origView.y + dvy, k: prev.k }))
        return
      }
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
    if (d.kind === 'pin') {
      setPinDragPos(null)
      if (!d.moved) { onPinClick(d.id); return }
      const v = toViewBox(e.clientX, e.clientY)
      onPinDrop(d.id, d.origX + (v.x - d.startVX) / d.origView.k, d.origY + (v.y - d.startVY) / d.origView.k)
      return
    }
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
      if (!editing) {
        setDragOverride(new Map())
        return
      }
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
    // 空白处：测距始终可用；落钉 / 新增地点仅编辑模式可用
    if (d.kind === 'pan' && !d.moved && mapMode !== '图片') {
      const v = toViewBox(e.clientX, e.clientY)
      const w = vbToWorld(v.x, v.y)
      if (tool === 'measure') { onMeasurePoint(w); return }
      if (!editing) { setSelected(null); return }
      if (tool === 'pin') { onPinAdd(w); return }
      setSelected(null)
      setAddPos({ x: w.x, y: w.y })
    }
  }

  const onPointerLeave = () => {
    if (!dragRef.current) {
      setHoverCell(null)
      if (tool === 'measure') onMeasureHover(null)
    }
  }

  return { onPointerDown, onPointerMove, onPointerUp, onPointerLeave }
}
