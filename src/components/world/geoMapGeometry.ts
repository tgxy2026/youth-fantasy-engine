/**
 * 地图编辑的几何与纯工具（2026-09-19 从 GeoMapEditor.tsx 抽出，D4 组件拆分收尾）。
 * 纯搬家：语句一字未改，只给原本私有的工具与类型补了 export。无 React 依赖，可单独测。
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
/** 每个格子的屏幕边长（逻辑像素）。格子档位（每格代表多少公里）由右上角切换。 */
export const G = 36
/** 格子档位：每格边长代表的公里数（1km 精细 / 10km 快速铺大块） */
export const CELL_KM_STEPS = [1, 10]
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
export function serializeCells(set: Set<string>): string {
  return [...set].join(';')
}

/**
 * 计算格子集合的紧凑外轮廓 SVG 路径（仅输出外边界边段，跳过内部相邻边）：
 * cellPx 为单个底层 1km 格在世界坐标系中的像素边长（即 `G / cellKm`）。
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
/**
 * 计算格子集合的**封闭**填充路径（可用于 fill 与 stroke）。
 *
 * 🔴 与 `computeCellOutlinePath` 的区别：后者输出的是散开的边段（每段一个 M…L），
 *    只适合描边 —— 拿它去 fill，每段都是零面积线段，**填充什么也看不到**（渲染出来是空框）。
 *    这里把每条外边界统一绕向（上→右→下→左），再首尾相接拼成闭环，才能形成实心区域。
 *    · 父范围内的洞会自然得到相反绕向 → `fillRule="evenodd"` 下正确留空；
 *    · 对角相接的格子可能在顶点处接成 8 字形 → evenodd 下填色仍等价。
 */
export function computeCellFillPath(cells: ReadonlySet<string>, cellPx = G): string {
  if (!cells.size || cellPx <= 0) return ''
  type Pt = [number, number]
  const keyOf = (x: number, y: number) => `${x},${y}`
  /** 顶点 → 从该顶点出发的有向边终点列表 */
  const out = new Map<string, Pt[]>()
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
  const scaled = (n: number) => Number((n * cellPx).toFixed(2))
  const loops: string[] = []
  while (out.size > 0) {
    const startKey = out.keys().next().value as string
    const [sx, sy] = startKey.split(',').map(Number)
    const pts: Pt[] = [[sx, sy]]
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
    if (pts.length >= 3) loops.push('M' + pts.map(([x, y]) => `${scaled(x)} ${scaled(y)}`).join(' L') + ' Z')
  }
  return loops.join(' ')
}

/** 空间形状：绝对格坐标集合 + 包围盒（逻辑像素） */
export interface SpaceShape { cells: Set<string>; bbox: { x: number; y: number; w: number; h: number } }
export function shapeOf(row: TableRow | undefined): SpaceShape {
  const cells = parseCells(row?.data['地图格子'])
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
  for (const k of cells) {
    const [gx, gy] = k.split(',').map(Number)
    minX = Math.min(minX, gx); minY = Math.min(minY, gy)
    maxX = Math.max(maxX, gx); maxY = Math.max(maxY, gy)
  }
  return { cells, bbox: { x: minX * G, y: minY * G, w: (maxX - minX + 1) * G, h: (maxY - minY + 1) * G } }
}

/** 按档位 n（每格 = n 公里）聚合格子：
 * 满 n×n 的块 → 一个大格（块索引坐标，渲染尺寸 G）；零散格保持 1km 格（渲染尺寸 G/n）。
 * 底层数据始终是 1km 格集合，档位只影响显示聚合与涂格笔刷大小——比例尺真实。 */
export function aggregateCells(cells: Set<string>, n: number): { full: [number, number][]; rest: [number, number][] } {
  const full: [number, number][] = []
  const rest: [number, number][] = []
  if (n <= 1) {
    for (const k of cells) { const [gx, gy] = k.split(',').map(Number); rest.push([gx, gy]) }
    return { full, rest }
  }
  const visited = new Set<string>()
  for (const k of cells) {
    if (visited.has(k)) continue
    const [gx, gy] = k.split(',').map(Number)
    const bx = Math.floor(gx / n) * n, by = Math.floor(gy / n) * n
    let ok = true
    for (let dx = 0; dx < n; dx++) {
      for (let dy = 0; dy < n; dy++) {
        if (!cells.has(`${bx + dx},${by + dy}`)) { ok = false; break }
      }
      if (!ok) break
    }
    if (ok) {
      full.push([bx / n, by / n])
      for (let dx = 0; dx < n; dx++) for (let dy = 0; dy < n; dy++) visited.add(`${bx + dx},${by + dy}`)
    } else rest.push([gx, gy])
  }
  return { full, rest }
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
