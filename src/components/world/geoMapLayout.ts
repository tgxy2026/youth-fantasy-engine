/**
 * 地图编辑器 · 布局纯计算（4.0 · Phase 0 从 GeoMapEditor 原样抽出）
 *
 * 区域轮廓（浏览态有机海岸 / 绘制态精确六边形）、视觉重心（父标签避让子范围）、
 * 2D 屏幕空间标签防堆叠与 LOD 排布 —— 全是纯函数，不碰 React / db。
 */
import type { TableRow } from '@/lib/types'
import {
  G, computeOrganicFillPath, computeCellFillPath,
  computeVisualCenter, computeFreeVisualCenter,
  type SpaceShape, type Marker,
} from '@/components/world/geoMapGeometry'
import type { MapTool, ViewState } from '@/components/world/geoMapModelTypes'

/** 绘制态区域外轮廓的小圆角半径（世界坐标） */
export const OUTLINE_CORNER = G * 0.24

export function categoryTextureId(category: string): string | null {
  if (category.includes('山')) return 'gm-pat-mountain'
  if (category.includes('秘') || category.includes('禁')) return 'gm-pat-secret'
  if (category.includes('遗')) return 'gm-pat-ruin'
  return null
}

export function isPointLandmark(category: string, cellCount: number): boolean {
  if (cellCount <= 0 || cellCount > 4) return false
  return category === '城市' || category === '遗迹' || category === '秘境' || category === '禁地'
}

/**
 * 每个范围的填充轮廓（世界坐标）：
 * · 浏览态（browseMode）使用有机海岸线与国界（`computeOrganicFillPath`）；
 * · 绘制态（tool !== 'select'）使用精确网格圆角边界（`computeCellFillPath`），对齐涂擦格。
 */
export function buildMapOutlines(args: {
  markers: Marker[]
  spaceShapes: Map<string, SpaceShape>
  tool: MapTool
  mapSeed: number
}): Map<string, string> {
  const { markers, spaceShapes, tool, mapSeed } = args
  const m = new Map<string, string>()
  // 绘制态（画笔/橡皮）用精确六边形边界；选择 / 图钉 / 标尺都用浏览态有机轮廓
  const organic = tool !== 'paint' && tool !== 'erase'
  for (const mk of markers) {
    const shape = spaceShapes.get(mk.id)
    if (!shape || shape.cells.size === 0) continue
    m.set(
      mk.id,
      organic
        ? computeOrganicFillPath(shape.cells, G, mapSeed)
        : computeCellFillPath(shape.cells, G, OUTLINE_CORNER),
    )
  }
  return m
}

/** 每个已绘制范围的「子范围避让」视觉重心（父级标签自动躲开已绘制子级，落到宽敞腹地） */
export function computeMarkerVisualCenters(args: {
  markers: Marker[]
  spaceShapes: Map<string, SpaceShape>
  drawnIds: Set<string>
}): { visualCenters: Map<string, { x: number; y: number }>; hasDrawnChildrenById: Set<string> } {
  const { markers, spaceShapes, drawnIds } = args
  const byName = new Map<string, Marker>()
  for (const mk of markers) byName.set(mk.name, mk)
  const childCells = new Map<string, Set<string>>()
  const hasChild = new Set<string>()
  for (const mk of markers) {
    if (!drawnIds.has(mk.id) || !mk.parent) continue
    const p = byName.get(mk.parent)
    const s = spaceShapes.get(mk.id)
    if (!p || p.id === mk.id || !s || s.cells.size === 0) continue
    hasChild.add(p.id)
    let occ = childCells.get(p.id)
    if (!occ) { occ = new Set<string>(); childCells.set(p.id, occ) }
    for (const c of s.cells) occ.add(c)
  }
  const centers = new Map<string, { x: number; y: number }>()
  for (const mk of markers) {
    const shape = spaceShapes.get(mk.id)
    if (!shape || shape.cells.size === 0) continue
    const occ = childCells.get(mk.id)
    centers.set(
      mk.id,
      occ && occ.size > 0
        ? computeFreeVisualCenter(shape.cells, occ, G)
        : computeVisualCenter(shape.cells, G),
    )
  }
  return { visualCenters: centers, hasDrawnChildrenById: hasChild }
}

export interface LabelLayout {
  x: number; y: number; pointX: number; pointY: number
  fsView: number; showLabel: boolean; isPoint: boolean; isNorthBanner: boolean
}

/**
 * 2D 屏幕空间标签防堆叠与层级 LOD 排布（浏览与绘制共用）：
 * · 优先级：悬停/选中 > 浅层级 > 有下级详图 > 面积较大；
 * · 顶级大陆若有子范围，标题优雅上浮至北缘上方，避免压住内部大洲；
 * · 冲突时尝试微调偏移，仍碰撞且非悬停/选中/顶级时在当前缩放下自动让位，消除文字堆叠。
 */
export function buildMapLabelLayouts(args: {
  markers: Marker[]
  drawnIds: Set<string>
  hover: string | null
  selected: string | null
  depthMap: Map<string, number>
  childMapByMarkerId: Map<string, TableRow>
  spaceShapes: Map<string, SpaceShape>
  visualCenters: Map<string, { x: number; y: number }>
  hasDrawnChildrenById: Set<string>
  tool: MapTool
  kSafe: number
  view: ViewState
}): Map<string, LabelLayout> {
  const {
    markers, drawnIds, hover, selected, depthMap, childMapByMarkerId,
    spaceShapes, visualCenters, hasDrawnChildrenById, tool, kSafe, view,
  } = args
  const browseMode = tool !== 'paint' && tool !== 'erase'
  const out = new Map<string, LabelLayout>()
  const drawn = markers.filter(m => drawnIds.has(m.id))
  const sorted = [...drawn].sort((a, b) => {
    const aAct = hover === a.id || selected === a.id ? 1 : 0
    const bAct = hover === b.id || selected === b.id ? 1 : 0
    if (aAct !== bAct) return bAct - aAct
    const da = depthMap.get(a.id) ?? 0
    const db2 = depthMap.get(b.id) ?? 0
    if (da !== db2) return da - db2
    const aDrill = childMapByMarkerId.has(a.id) ? 1 : 0
    const bDrill = childMapByMarkerId.has(b.id) ? 1 : 0
    if (aDrill !== bDrill) return bDrill - aDrill
    return (spaceShapes.get(b.id)?.cells.size ?? 0) - (spaceShapes.get(a.id)?.cells.size ?? 0)
  })

  const occupied: Array<{ x0: number; y0: number; x1: number; y1: number }> = []
  const overlaps = (a: { x0: number; y0: number; x1: number; y1: number }) =>
    occupied.some(b => a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0)

  for (const mk of sorted) {
    const shape = spaceShapes.get(mk.id)
    if (!shape || shape.cells.size === 0) continue
    const center = visualCenters.get(mk.id) ?? { x: shape.bbox.x + shape.bbox.w / 2, y: shape.bbox.y + shape.bbox.h / 2 }
    const depth = depthMap.get(mk.id) ?? 0
    const active = hover === mk.id || selected === mk.id
    const isPoint = browseMode && isPointLandmark(mk.category, shape.cells.size)
    const isNorthBanner = depth === 0 && hasDrawnChildrenById.has(mk.id)
    const childMap = childMapByMarkerId.get(mk.id)

    const fsBase = 20
    const fs = Math.max(15, fsBase - depth * 1.5)
    const fsScreen = Math.min(16, Math.max(11, fs * 0.75))
    const fsView = fsScreen / kSafe
    const wPx = shape.bbox.w * view.k
    const needPx = (mk.name.length + 1.5) * fsScreen * 0.65
    const showLabel = depth === 0 || active || isPoint || wPx >= needPx

    const baseX = isNorthBanner ? shape.bbox.x + shape.bbox.w / 2 : center.x
    const baseY = isNorthBanner
      ? shape.bbox.y - 16 / kSafe
      : (isPoint ? center.y + 13 / kSafe : center.y)

    if (!showLabel) {
      out.set(mk.id, { x: baseX, y: baseY, pointX: center.x, pointY: center.y, fsView, showLabel: false, isPoint, isNorthBanner })
      continue
    }

    const sx = baseX * view.k + view.x
    const sy = baseY * view.k + view.y
    const hw = (mk.name.length * fsScreen * (depth === 0 ? 1.15 : 0.96)) / 2 + 6
    const th = fsScreen * 0.6 + 3
    const bh = fsScreen * 0.6 + (browseMode && childMap ? 18 : 3)

    const candidates: [number, number][] = isNorthBanner
      ? [[0, 0]]
      : (isPoint
          ? [[0, 0], [0, -28], [34, -14], [-34, -14], [0, 22], [34, 16], [-34, 16]]
          : [[0, 0], [0, -26], [0, 26], [36, 0], [-36, 0], [0, -48], [0, 48]])

    let picked: [number, number] | null = null
    for (const [ox, oy] of candidates) {
      const box = { x0: sx + ox - hw, y0: sy + oy - th, x1: sx + ox + hw, y1: sy + oy + bh }
      if (!overlaps(box)) {
        picked = [ox, oy]
        occupied.push(box)
        break
      }
    }

    // 仅当前选中或北端横幅在全候选碰撞时强制兜底显示；普通顶层区域碰撞时避让隐藏，防止默认视野堆叠
    if (!picked && (active || isNorthBanner)) {
      picked = [0, 0]
      occupied.push({ x0: sx - hw, y0: sy - th, x1: sx + hw, y1: sy + bh })
    }

    out.set(mk.id, {
      x: baseX + (picked ? picked[0] / kSafe : 0),
      y: baseY + (picked ? picked[1] / kSafe : 0),
      pointX: center.x,
      pointY: center.y,
      fsView,
      showLabel: !!picked,
      isPoint,
      isNorthBanner,
    })
  }
  return out
}
