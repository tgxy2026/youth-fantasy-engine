/**
 * 地图编辑的几何与纯工具（2026-12-15 地图模块重写 · 统一度量单位）。
 *
 * 🔴 统一口径：**1 格 = 1 公里** —— 恒 1km，不再有「精 / 粗」两档、也不再有聚合大格。
 *    · 底层「地图格子」仍是 1km 绝对格坐标 `"gx,gy;gx,gy;…"`（数据格式与旧版完全一致）；
 *    · 世界坐标 = 格坐标 × G（G 为每格世界边长）。
 *    · 《地图》表的「每格公里」列作为历史字段保留（旧项目照常打开），渲染与绘制不再读取它。
 *
 * 无 React / DOM 依赖，可单独测。
 */
import type { CardRecord, TableRow } from '@/lib/types'
import { MAP_LAYER_COLORS } from '@/lib/settings/palette'

/** 内置类别：必须与 schema.ts 中 geography 表「类别」列的内置选项保持一致 */
export const BUILTIN_CATEGORIES = ['大陆', '区域', '国家', '城市', '秘境', '禁地', '遗迹', '山脉']

// 🔴 值收口到单一真源 `lib/palette.ts`（2.8.0 · #045/#046）
export const LAYER_COLORS = MAP_LAYER_COLORS

/** 字符串 → 稳定数值（用于哈希色相） */
export function hashNum(t: string): number {
  let h = 0
  for (let i = 0; i < t.length; i++) h = (h * 31 + t.charCodeAt(i)) >>> 0
  return h
}

/** 结构化联动匹配：仅按「地理位置」字段精确匹配地名（根治模糊提及/同名异写导致的错乱）。 */
export function locEquals(v: unknown, name: string): boolean {
  const s = (v ?? '').toString().trim()
  return s !== '' && s === name.trim()
}
/** 角色卡数据以「模块::字段」为 key，取出「地理位置」字段值做精确匹配。 */
export function cardLocEquals(data: Record<string, string>, name: string): boolean {
  for (const [k, v] of Object.entries(data)) {
    if (k.endsWith('::地理位置') && locEquals(v, name)) return true
  }
  return false
}

// ---------- 格子地图几何 ----------
/** 每个 1km 格子的世界坐标边长（逻辑像素） */
export const G = 36

/** 单格的规范 key：逗号分隔的整数格坐标 */
export function cellKey(gx: number, gy: number): string {
  return `${gx},${gy}`
}

/** 「地图格子」列的序列化格式：绝对格坐标 "gx,gy;gx,gy;…"。空 = 尚未绘制。 */
export function parseCells(s: string | undefined): Set<string> {
  const out = new Set<string>()
  if (!s) return out
  for (const part of s.split(';')) {
    const t = part.trim()
    if (/^-?\d+\s*,\s*-?\d+$/.test(t)) out.add(t.replace(/\s/g, ''))
  }
  return out
}
export function serializeCells(set: ReadonlySet<string>): string {
  return [...set].join(';')
}

/**
 * 计算格子集合的**散边** SVG 路径（仅输出外边界边段，跳过内部相邻边）：
 * 每段是独立的 `M…L` —— 只适合描边；要填充请用 `computeCellFillPath`（闭环）。
 * cellPx 为单个 1km 格在世界坐标系中的像素边长（默认 G）。
 */
export function computeCellOutlinePath(cells: ReadonlySet<string>, cellPx = G): string {
  if (!cells.size || cellPx <= 0) return ''
  const segs: string[] = []
  const fmt = (n: number) => Number(n.toFixed(2))
  for (const k of cells) {
    const [gx, gy] = k.split(',').map(Number)
    if (!Number.isFinite(gx) || !Number.isFinite(gy)) continue
    const x0 = fmt(gx * cellPx)
    const y0 = fmt(gy * cellPx)
    const x1 = fmt((gx + 1) * cellPx)
    const y1 = fmt((gy + 1) * cellPx)
    if (!cells.has(`${gx},${gy - 1}`)) segs.push(`M${x0} ${y0} L${x1} ${y0}`)
    if (!cells.has(`${gx},${gy + 1}`)) segs.push(`M${x0} ${y1} L${x1} ${y1}`)
    if (!cells.has(`${gx - 1},${gy}`)) segs.push(`M${x0} ${y0} L${x0} ${y1}`)
    if (!cells.has(`${gx + 1},${gy}`)) segs.push(`M${x1} ${y0} L${x1} ${y1}`)
  }
  return segs.join(' ')
}

type GridPt = [number, number]

/**
 * 把格子集合的边界拼成**有向闭环**（格坐标整数）。
 *
 * 每条外边界统一绕向（上→右→下→左）后首尾相接：
 *   · 父范围内的洞会自然得到相反绕向 → `fillRule="evenodd"` 下正确留空；
 *   · 对角相接的格子可能在顶点处接成 8 字形 → evenodd 下填色仍等价。
 * 边界图每个顶点入度 = 出度，从任一边出发都能回到起点（环路闭合）。
 */
function cellLoops(cells: ReadonlySet<string>): GridPt[][] {
  const keyOf = (x: number, y: number) => `${x},${y}`
  const out = new Map<string, GridPt[]>()
  const add = (x0: number, y0: number, x1: number, y1: number) => {
    const k = keyOf(x0, y0)
    const arr = out.get(k)
    if (arr) arr.push([x1, y1])
    else out.set(k, [[x1, y1]])
  }
  for (const k of cells) {
    const [gx, gy] = k.split(',').map(Number)
    if (!Number.isInteger(gx) || !Number.isInteger(gy)) continue
    if (!cells.has(keyOf(gx, gy - 1))) add(gx, gy, gx + 1, gy)
    if (!cells.has(keyOf(gx + 1, gy))) add(gx + 1, gy, gx + 1, gy + 1)
    if (!cells.has(keyOf(gx, gy + 1))) add(gx + 1, gy + 1, gx, gy + 1)
    if (!cells.has(keyOf(gx - 1, gy))) add(gx, gy + 1, gx, gy)
  }
  const loops: GridPt[][] = []
  while (out.size > 0) {
    const startKey = out.keys().next().value as string
    const [sx, sy] = startKey.split(',').map(Number)
    const pts: GridPt[] = [[sx, sy]]
    let cx = sx, cy = sy
    for (let guard = 0; guard < 200000; guard++) {
      const arr = out.get(keyOf(cx, cy))
      if (!arr || arr.length === 0) break
      const [nx, ny] = arr.pop()!
      if (arr.length === 0) out.delete(keyOf(cx, cy))
      if (nx === sx && ny === sy) break
      pts.push([nx, ny])
      cx = nx; cy = ny
    }
    if (pts.length >= 3) loops.push(pts)
  }
  return loops
}

/** 去掉直线上多余的共线折点（圆角化前需要知道真正的拐角） */
function simplifyLoop(pts: GridPt[]): GridPt[] {
  const n = pts.length
  const out: GridPt[] = []
  for (let i = 0; i < n; i++) {
    const a = pts[(i - 1 + n) % n], p = pts[i], b = pts[(i + 1) % n]
    const collinear = (a[0] === p[0] && p[0] === b[0]) || (a[1] === p[1] && p[1] === b[1])
    if (!collinear) out.push(p)
  }
  return out
}

/**
 * 闭环 → 圆角 SVG 路径：每个真拐角用二次贝塞尔（Q）倒角。
 *
 * 半径 `corner` 是**世界坐标**长度；每处再按相邻边长夹到一半以内（短边不会被吃没）。
 * 只有 ≥4 个真拐角的闭环才圆角化（单格 / 退化形状走直角路径，避免半径大于半格时画歪）。
 */
function roundedLoopPath(pts: GridPt[], cellPx: number, corner: number): string | null {
  const simp = simplifyLoop(pts)
  const n = simp.length
  if (n < 4) return null
  const fmt = (n2: number) => Number(n2.toFixed(2))
  const W: GridPt[] = simp.map(([x, y]) => [fmt(x * cellPx), fmt(y * cellPx)])
  const cmds: string[] = []
  for (let i = 0; i < n; i++) {
    const cur = W[i], prev = W[(i - 1 + n) % n], next = W[(i + 1) % n]
    const lenP = Math.hypot(cur[0] - prev[0], cur[1] - prev[1])
    const lenN = Math.hypot(next[0] - cur[0], next[1] - cur[1])
    if (lenP === 0 || lenN === 0) return null
    const d = Math.min(corner, lenP / 2, lenN / 2)
    const p1x = cur[0] + ((prev[0] - cur[0]) / lenP) * d
    const p1y = cur[1] + ((prev[1] - cur[1]) / lenP) * d
    const p2x = cur[0] + ((next[0] - cur[0]) / lenN) * d
    const p2y = cur[1] + ((next[1] - cur[1]) / lenN) * d
    cmds.push(`${i === 0 ? 'M' : 'L'}${fmt(p1x)} ${fmt(p1y)} Q${fmt(cur[0])} ${fmt(cur[1])} ${fmt(p2x)} ${fmt(p2y)}`)
  }
  return cmds.join(' ') + ' Z'
}

/**
 * 把格子集合拼成**封闭**填充路径（可 fill 也可 stroke）。
 *
 * 🔴 与 `computeCellOutlinePath` 的区别：后者是散开的边段（每段一个 M…L），只适合描边 ——
 *    拿它去 fill，每段都是零面积线段，**填充什么也看不到**（渲染出来是空框）。
 * 第三参 `corner`（世界坐标长度，默认 0）> 0 时给真拐角加圆角（Q）；默认保持直角闭环。
 */
export function computeCellFillPath(cells: ReadonlySet<string>, cellPx = G, corner = 0): string {
  if (!cells.size || cellPx <= 0) return ''
  const scaled = (n: number) => Number((n * cellPx).toFixed(2))
  const paths: string[] = []
  for (const pts of cellLoops(cells)) {
    if (corner > 0) {
      const rounded = roundedLoopPath(pts, cellPx, corner)
      if (rounded) { paths.push(rounded); continue }
    }
    paths.push('M' + pts.map(([x, y]) => `${scaled(x)} ${scaled(y)}`).join(' L') + ' Z')
  }
  return paths.join(' ')
}

/** 空间形状：绝对格坐标集合 + 包围盒（逻辑像素） */
export interface SpaceShape { cells: Set<string>; bbox: { x: number; y: number; w: number; h: number } }

/** 由格子集合直接算形状（画布即时草稿 / 渲染共用；统一 1 格 = 1 公里） */
export function shapeOfCells(cells: ReadonlySet<string>): SpaceShape {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
  for (const k of cells) {
    const [gx, gy] = k.split(',').map(Number)
    if (!Number.isFinite(gx) || !Number.isFinite(gy)) continue
    minX = Math.min(minX, gx); minY = Math.min(minY, gy)
    maxX = Math.max(maxX, gx); maxY = Math.max(maxY, gy)
  }
  if (!Number.isFinite(minX)) return { cells: new Set(cells), bbox: { x: 0, y: 0, w: 0, h: 0 } }
  return {
    cells: new Set(cells),
    bbox: { x: minX * G, y: minY * G, w: (maxX - minX + 1) * G, h: (maxY - minY + 1) * G },
  }
}

/** 从《地理风物》行读「地图格子」列 → 形状 */
export function shapeOf(row: TableRow | undefined): SpaceShape {
  return shapeOfCells(parseCells(row?.data['地图格子']))
}

export interface Marker { id: string; name: string; category: string; parent: string }
export interface Linked { foreshadow: TableRow[]; character: CardRecord[]; timeline: TableRow[] }

// ---------- 层级地理包含：树构建与包围盒 ----------
export function buildChildMap(markers: Marker[], nameToMarker: Map<string, Marker>): Map<string, Marker[]> {
  const m = new Map<string, Marker[]>()
  for (const mk of markers) {
    if (!mk.parent) continue
    const p = nameToMarker.get(mk.parent)
    if (!p || p.id === mk.id) continue
    if (!m.has(p.id)) m.set(p.id, [])
    m.get(p.id)!.push(mk)
  }
  return m
}
export function subtreeIds(rootId: string, childMap: Map<string, Marker[]>): string[] {
  const out: string[] = []
  const stack = [rootId]
  const seen = new Set<string>([rootId])
  while (stack.length) {
    const id = stack.pop()!
    out.push(id)
    for (const c of childMap.get(id) ?? []) if (!seen.has(c.id)) { seen.add(c.id); stack.push(c.id) }
  }
  return out
}
