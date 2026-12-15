/**
 * 地图编辑的几何与纯工具（2026-12-15 地图模块重写 + 3.9.5 制图升级 / 分图比例尺 / 跨图穿透）。
 *
 * · 底层「地图格子」仍是绝对格坐标 `"gx,gy;gx,gy;…"`（数据格式与旧版完全一致）；
 * · 世界坐标 = 格坐标 × G（G 为每格世界边长）；
 * · 每张地图可通过《地图》表 `每格公里` 设置独立比例尺（默认 1 格 = 1 公里，支持 0.05km~500km+），
 *   单张图内网格统一，不再切精/粗聚合大格；
 * · 支持浏览态有机海岸线（`computeOrganicFillPath`）、视觉重心（`computeVisualCenter`）及跨图穿透解析。
 *
 * 无 React / DOM 依赖，可单独测。
 */
import type { CardRecord, TableRow } from '@/lib/types'
import { MAP_LAYER_COLORS } from '@/lib/settings/palette'

/** 默认单格边长（公里） */
export const DEFAULT_KM_PER_CELL = 1

/** 分图比例尺常用预设（单位：公里/格） */
export const MAP_SCALE_PRESETS = [0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 20, 50, 100, 500] as const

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

// ---------- 六边形格子地图几何（pointy-top odd-r hex） ----------
/** 单个六边形的水平宽度（逻辑像素；保持 G = 36 为基准宽度） */
export const G = 36
const SQRT3 = Math.sqrt(3)
export const HEX_W = G
export const HEX_R = G / SQRT3
export const HEX_H = 2 * HEX_R
export const HEX_ROW_H = 1.5 * HEX_R

/** 单格的规范 key：逗号分隔的整数格坐标 */
export function cellKey(gx: number, gy: number): string {
  return `${gx},${gy}`
}

/** 六边形格中心的世界坐标（pointy-top，奇数行右移半格） */
export function hexCenter(gx: number, gy: number, cellPx = G): { x: number; y: number } {
  const r = cellPx / SQRT3
  return {
    x: (gx + 0.5 + (gy & 1) * 0.5) * cellPx,
    y: (1.5 * gy + 1) * r,
  }
}

/** 六边形顺时针 6 顶点（世界坐标：上 → 右上 → 右下 → 下 → 左下 → 左上） */
export function hexVertices(gx: number, gy: number, cellPx = G): [number, number][] {
  const r = cellPx / SQRT3
  const { x: cx, y: cy } = hexCenter(gx, gy, cellPx)
  const hw = cellPx / 2
  const hr = r / 2
  return [
    [cx, cy - r],
    [cx + hw, cy - hr],
    [cx + hw, cy + hr],
    [cx, cy + r],
    [cx - hw, cy + hr],
    [cx - hw, cy - hr],
  ]
}

/** 供 SVG <polygon points="…"> 使用的六边形顶点字符串 */
export function hexPolygonPoints(gx: number, gy: number, cellPx = G): string {
  const fmt = (n: number) => Number(n.toFixed(2))
  return hexVertices(gx, gy, cellPx).map(([x, y]) => `${fmt(x)},${fmt(y)}`).join(' ')
}

/** odd-r 六边形的 6 个相邻格（顺序对应顺时针 6 条边：右上、右、右下、左下、左、左上） */
export function hexNeighbors(gx: number, gy: number): [number, number][] {
  const p = gy & 1
  return [
    [gx + p, gy - 1],
    [gx + 1, gy],
    [gx + p, gy + 1],
    [gx + p - 1, gy + 1],
    [gx - 1, gy],
    [gx + p - 1, gy - 1],
  ]
}

/** 世界坐标 → 最近的 odd-r 六边形格坐标 */
export function worldToHex(wx: number, wy: number, cellPx = G): { gx: number; gy: number } {
  const r = cellPx / SQRT3
  const px = wx - cellPx / 2
  const py = wy - r
  const qf = ((SQRT3 / 3) * px - (1 / 3) * py) / r
  const rf = ((2 / 3) * py) / r
  const sf = -qf - rf
  let rq = Math.round(qf)
  let rr = Math.round(rf)
  const rs = Math.round(sf)
  const dq = Math.abs(rq - qf)
  const dr = Math.abs(rr - rf)
  const ds = Math.abs(rs - sf)
  if (dq > dr && dq > ds) rq = -rr - rs
  else if (dr > ds) rr = -rq - rs
  return { gx: rq + ((rr - (rr & 1)) >> 1), gy: rr }
}

/** odd-r 偏移坐标 ↔ 轴坐标（用于整树刚体平移，避免奇偶行错位剪切） */
export function offsetToAxial(gx: number, gy: number): { q: number; r: number } {
  return { q: gx - ((gy - (gy & 1)) >> 1), r: gy }
}
export function axialToOffset(q: number, r: number): { gx: number; gy: number } {
  return { gx: q + ((r - (r & 1)) >> 1), gy: r }
}
export function translateHexCell(gx: number, gy: number, dq: number, dr: number): { gx: number; gy: number } {
  const ax = offsetToAxial(gx, gy)
  return axialToOffset(ax.q + dq, ax.r + dr)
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

type GridPt = [number, number]

/** 整数顶点晶格 (u, v)：x = u * (cellPx / 2), y = v * (r / 2)，彻底消除浮点缝隙 */
function hexLatticeVertices(gx: number, gy: number): GridPt[] {
  const uc = 2 * gx + (gy & 1) + 1
  const vc = 3 * gy + 2
  return [
    [uc, vc - 2],
    [uc + 1, vc - 1],
    [uc + 1, vc + 1],
    [uc, vc + 2],
    [uc - 1, vc + 1],
    [uc - 1, vc - 1],
  ]
}

function latticeToWorld(u: number, v: number, cellPx: number): [number, number] {
  const r = cellPx / SQRT3
  return [u * (cellPx / 2), v * (r / 2)]
}

/**
 * 计算六边形格子集合的**散边** SVG 路径（仅输出外边界边段，跳过内部相邻边）：
 * 每段是独立的 `M…L` —— 只适合描边；要填充请用 `computeCellFillPath`（闭环）。
 */
export function computeCellOutlinePath(cells: ReadonlySet<string>, cellPx = G): string {
  if (!cells.size || cellPx <= 0) return ''
  const segs: string[] = []
  const fmt = (n: number) => Number(n.toFixed(2))
  for (const k of cells) {
    const [gx, gy] = k.split(',').map(Number)
    if (!Number.isInteger(gx) || !Number.isInteger(gy)) continue
    const verts = hexVertices(gx, gy, cellPx)
    const nbrs = hexNeighbors(gx, gy)
    for (let i = 0; i < 6; i++) {
      const [nx, ny] = nbrs[i]
      if (!cells.has(cellKey(nx, ny))) {
        const [x0, y0] = verts[i]
        const [x1, y1] = verts[(i + 1) % 6]
        segs.push(`M${fmt(x0)} ${fmt(y0)} L${fmt(x1)} ${fmt(y1)}`)
      }
    }
  }
  return segs.join(' ')
}

/**
 * 把六边形集合的外边界拼成**有向闭环**（整数顶点晶格 `(u, v)`）。
 * 父范围内的洞自然得到相反绕向 → `fillRule="evenodd"` 下正确留空。
 */
function cellLoops(cells: ReadonlySet<string>): GridPt[][] {
  const keyOf = (u: number, v: number) => `${u},${v}`
  const out = new Map<string, GridPt[]>()
  const add = (u0: number, v0: number, u1: number, v1: number) => {
    const k = keyOf(u0, v0)
    const arr = out.get(k)
    if (arr) arr.push([u1, v1])
    else out.set(k, [[u1, v1]])
  }
  for (const k of cells) {
    const [gx, gy] = k.split(',').map(Number)
    if (!Number.isInteger(gx) || !Number.isInteger(gy)) continue
    const verts = hexLatticeVertices(gx, gy)
    const nbrs = hexNeighbors(gx, gy)
    for (let i = 0; i < 6; i++) {
      const [nx, ny] = nbrs[i]
      if (!cells.has(cellKey(nx, ny))) {
        const [u0, v0] = verts[i]
        const [u1, v1] = verts[(i + 1) % 6]
        add(u0, v0, u1, v1)
      }
    }
  }
  const loops: GridPt[][] = []
  while (out.size > 0) {
    const startKey = out.keys().next().value as string
    const [su, sv] = startKey.split(',').map(Number)
    const pts: GridPt[] = [[su, sv]]
    let cu = su, cv = sv
    for (let guard = 0; guard < 200000; guard++) {
      const arr = out.get(keyOf(cu, cv))
      if (!arr || arr.length === 0) break
      const [nu, nv] = arr.pop()!
      if (arr.length === 0) out.delete(keyOf(cu, cv))
      if (nu === su && nv === sv) break
      pts.push([nu, nv])
      cu = nu; cv = nv
    }
    if (pts.length >= 3) loops.push(pts)
  }
  return loops
}

/** 去掉共线折点（兼容六边形 6 个方向：叉积 === 0 即共线） */
function simplifyLoop(pts: GridPt[]): GridPt[] {
  const n = pts.length
  const out: GridPt[] = []
  for (let i = 0; i < n; i++) {
    const a = pts[(i - 1 + n) % n], p = pts[i], b = pts[(i + 1) % n]
    const cross = (p[0] - a[0]) * (b[1] - p[1]) - (p[1] - a[1]) * (b[0] - p[0])
    if (cross !== 0) out.push(p)
  }
  return out
}

/**
 * 闭环 → 圆角 SVG 路径：每个真拐角用二次贝塞尔（Q）倒角。
 */
function roundedLoopPath(pts: GridPt[], cellPx: number, corner: number): string | null {
  const simp = simplifyLoop(pts)
  const n = simp.length
  if (n < 4) return null
  const fmt = (n2: number) => Number(n2.toFixed(2))
  const W: GridPt[] = simp.map(([u, v]) => {
    const [x, y] = latticeToWorld(u, v, cellPx)
    return [fmt(x), fmt(y)]
  })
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
 * 把六边形集合拼成**封闭**填充路径（可 fill 也可 stroke）。
 * 第三参 `corner`（世界坐标长度，默认 0）> 0 时给拐角加圆角（Q）；默认保持直边六边形闭环。
 */
export function computeCellFillPath(cells: ReadonlySet<string>, cellPx = G, corner = 0): string {
  if (!cells.size || cellPx <= 0) return ''
  const fmt = (n: number) => Number(n.toFixed(2))
  const paths: string[] = []
  for (const pts of cellLoops(cells)) {
    if (corner > 0) {
      const rounded = roundedLoopPath(pts, cellPx, corner)
      if (rounded) { paths.push(rounded); continue }
    }
    paths.push('M' + pts.map(([u, v]) => {
      const [x, y] = latticeToWorld(u, v, cellPx)
      return `${fmt(x)} ${fmt(y)}`
    }).join(' L') + ' Z')
  }
  return paths.join(' ')
}

/** 空间形状：绝对格坐标集合 + 实际六边形外接包围盒（逻辑像素） */
export interface SpaceShape { cells: Set<string>; bbox: { x: number; y: number; w: number; h: number } }

/** 由六边形格子集合直接算形状（画布即时草稿 / 渲染共用） */
export function shapeOfCells(cells: ReadonlySet<string>): SpaceShape {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
  const hw = HEX_W / 2
  for (const k of cells) {
    const [gx, gy] = k.split(',').map(Number)
    if (!Number.isInteger(gx) || !Number.isInteger(gy)) continue
    const { x: cx, y: cy } = hexCenter(gx, gy, G)
    minX = Math.min(minX, cx - hw)
    maxX = Math.max(maxX, cx + hw)
    minY = Math.min(minY, cy - HEX_R)
    maxY = Math.max(maxY, cy + HEX_R)
  }
  if (!Number.isFinite(minX)) return { cells: new Set(cells), bbox: { x: 0, y: 0, w: 0, h: 0 } }
  return {
    cells: new Set(cells),
    bbox: { x: minX, y: minY, w: maxX - minX, h: maxY - minY },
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

// ---------- 分图比例尺纯函数 ----------

/** 解析单张地图「每格公里」（非法 / 空值回退 DEFAULT_KM_PER_CELL = 1） */
export function parseKmPerCell(raw: string | undefined): number {
  if (!raw) return DEFAULT_KM_PER_CELL
  const n = Number(raw.trim())
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_KM_PER_CELL
  return Math.min(100000, Math.max(0.001, n))
}

function fmtCleanNum(n: number, decimals = 2): string {
  return Number(n.toFixed(decimals)).toString()
}

/** 格式化长度（< 1km 自动转为米） */
export function formatDistance(km: number, compact = false): string {
  if (!Number.isFinite(km) || km <= 0) return compact ? '0m' : '0 米'
  if (km < 1) {
    const m = km * 1000
    const txt = m >= 10 ? fmtCleanNum(m, 1) : fmtCleanNum(m, 2)
    return compact ? `${txt}m` : `${txt} 米`
  }
  const txt = km >= 100 ? fmtCleanNum(km, 0) : fmtCleanNum(km, 2)
  return compact ? `${txt}km` : `${txt} 公里`
}

/** 根据格数与本图比例尺计算实际面积描述 */
export function formatArea(cells: number, kmPerCell: number): string {
  if (cells <= 0 || !Number.isFinite(kmPerCell) || kmPerCell <= 0) return '0 平方公里'
  const areaKm2 = cells * kmPerCell * kmPerCell
  if (areaKm2 < 0.01) {
    return `${Math.round(areaKm2 * 1_000_000).toLocaleString('en-US')} 平方米`
  }
  if (areaKm2 < 1) {
    return `${fmtCleanNum(areaKm2 * 100, 2)} 公顷`
  }
  const v = areaKm2 >= 100 ? Math.round(areaKm2) : Number(areaKm2.toFixed(2))
  return `${v.toLocaleString('en-US')} 平方公里`
}

export interface ScaleBarInfo {
  widthPx: number
  distanceKm: number
  label: string
  halfLabel: string
}

/** 按 1-2-5 整洁序列计算动态双色刻度尺 */
export function computeScaleBar(viewK: number, kmPerCell: number, targetPx = 96): ScaleBarInfo {
  const kSafe = Math.max(viewK, 0.01)
  const kmSafe = Math.max(kmPerCell, 0.001)
  const pxPerKm = (G * kSafe) / kmSafe
  const rawKm = targetPx / pxPerKm
  const exp = Math.floor(Math.log10(Math.max(rawKm, 1e-6)))
  const base = Math.pow(10, exp)
  const candidates = [1, 2, 5, 10].map(m => m * base)
  let bestKm = candidates[0]
  let bestDiff = Infinity
  for (const c of candidates) {
    const w = c * pxPerKm
    const diff = Math.abs(w - targetPx)
    if (diff < bestDiff) {
      bestDiff = diff
      bestKm = c
    }
  }
  return {
    widthPx: Math.max(36, Math.min(200, Math.round(bestKm * pxPerKm))),
    distanceKm: bestKm,
    label: formatDistance(bestKm, true),
    halfLabel: formatDistance(bestKm / 2, true),
  }
}

/** 为新建下级详图推荐一个更精细的默认比例尺 */
export function suggestChildScale(parentKm: number, category: string): number {
  const p = Number.isFinite(parentKm) && parentKm > 0 ? parentKm : DEFAULT_KM_PER_CELL
  const isLocal = category === '城市' || category === '遗迹' || category === '秘境' || category === '禁地'
  const target = isLocal
    ? (p >= 1 ? 0.1 : Math.max(0.05, p / 5))
    : Math.max(0.1, p / 10)
  // 对齐到 MAP_SCALE_PRESETS 中最接近且尽量小于 parentKm 的预设
  const strictlySmaller = MAP_SCALE_PRESETS.filter(v => v < p)
  const pool = strictlySmaller.length > 0 ? strictlySmaller : MAP_SCALE_PRESETS
  let best: number = pool[0]
  let bestDist = Infinity
  for (const cand of pool) {
    const d = Math.abs(Math.log10(cand) - Math.log10(target))
    if (d < bestDist) {
      bestDist = d
      best = cand
    }
  }
  return best
}

// ---------- 制图级轮廓与视觉重心 ----------

function vertexNoise(vx: number, vy: number, seed: number): [number, number] {
  let h1 = ((vx * 73856093) ^ (vy * 19349663) ^ (seed * 83492791)) >>> 0
  h1 = ((h1 ^ (h1 >>> 16)) * 0x45d9f3b) >>> 0
  let h2 = ((vx * 83492791) ^ (vy * 73856093) ^ ((seed + 17) * 19349663)) >>> 0
  h2 = ((h2 ^ (h2 >>> 16)) * 0x45d9f3b) >>> 0
  const rx = ((h1 & 0xffff) / 0xffff) * 2 - 1
  const ry = ((h2 & 0xffff) / 0xffff) * 2 - 1
  return [rx, ry]
}

/**
 * 浏览态有机海岸线 / 国界填充路径（基于六边形晶格顶点做确定性微扰 + C¹ 平滑闭环）。
 *
 * · 单格返回圆润六边形小岛；
 * · 多格基于 `cellLoops` 的整数晶格边界顶点 `(u, v)`，按 `(u, v, seed)` 施加 ≤0.11*r 的确定性微扰，
 *   再用中点二次贝塞尔曲线（Q）连成光滑闭环：同一张图上相邻区域共享晶格顶点，边界严丝合缝。
 */
export function computeOrganicFillPath(cells: ReadonlySet<string>, cellPx = G, seed = 1): string {
  if (!cells.size || cellPx <= 0) return ''
  if (cells.size === 1) {
    return computeCellFillPath(cells, cellPx, cellPx * 0.16)
  }
  const fmt = (n: number) => Number(n.toFixed(2))
  const r = cellPx / SQRT3
  const amp = r * 0.11
  const paths: string[] = []
  for (const pts of cellLoops(cells)) {
    if (pts.length < 3) continue
    const warped: GridPt[] = pts.map(([u, v]) => {
      const [wx, wy] = latticeToWorld(u, v, cellPx)
      const [rx, ry] = vertexNoise(u, v, seed)
      return [wx + rx * amp, wy + ry * amp]
    })
    const n = warped.length
    const mid = (a: GridPt, b: GridPt): GridPt => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]
    const m0 = mid(warped[n - 1], warped[0])
    const cmds: string[] = [`M${fmt(m0[0])} ${fmt(m0[1])}`]
    for (let i = 0; i < n; i++) {
      const p = warped[i]
      const mNext = mid(p, warped[(i + 1) % n])
      cmds.push(`Q${fmt(p[0])} ${fmt(p[1])} ${fmt(mNext[0])} ${fmt(mNext[1])}`)
    }
    paths.push(cmds.join(' ') + ' Z')
  }
  return paths.join(' ')
}

/**
 * 计算六边形格子集合的内部视觉重心（6 邻域多源 BFS 找离边界最深的内部格中心）。
 * 即使 L 型 / C 型大陆也能保证地名落在实际陆地内部而非海面角落。
 */
export function computeVisualCenter(cells: ReadonlySet<string>, cellPx = G): { x: number; y: number } {
  if (!cells.size || cellPx <= 0) return { x: 0, y: 0 }
  const coords: [number, number][] = []
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
  for (const k of cells) {
    const [gx, gy] = k.split(',').map(Number)
    if (!Number.isInteger(gx) || !Number.isInteger(gy)) continue
    coords.push([gx, gy])
    const { x, y } = hexCenter(gx, gy, cellPx)
    if (x < minX) minX = x
    if (y < minY) minY = y
    if (x > maxX) maxX = x
    if (y > maxY) maxY = y
  }
  if (!coords.length) return { x: 0, y: 0 }

  const dist = new Map<string, number>()
  const queue: [number, number][] = []
  for (const [gx, gy] of coords) {
    const isEdge = hexNeighbors(gx, gy).some(([nx, ny]) => !cells.has(cellKey(nx, ny)))
    if (isEdge) {
      const k = cellKey(gx, gy)
      dist.set(k, 1)
      queue.push([gx, gy])
    }
  }
  let head = 0
  while (head < queue.length) {
    const [cx, cy] = queue[head++]
    const d = dist.get(cellKey(cx, cy)) ?? 1
    for (const [nx, ny] of hexNeighbors(cx, cy)) {
      const nk = cellKey(nx, ny)
      if (cells.has(nk) && !dist.has(nk)) {
        dist.set(nk, d + 1)
        queue.push([nx, ny])
      }
    }
  }
  const boxCx = (minX + maxX) / 2
  const boxCy = (minY + maxY) / 2
  let best: [number, number] = coords[0]
  let bestD = -1
  let bestDistToCenter = Infinity
  for (const [gx, gy] of coords) {
    const d = dist.get(cellKey(gx, gy)) ?? 1
    const { x, y } = hexCenter(gx, gy, cellPx)
    const dc = (x - boxCx) * (x - boxCx) + (y - boxCy) * (y - boxCy)
    if (d > bestD || (d === bestD && dc < bestDistToCenter)) {
      bestD = d
      bestDistToCenter = dc
      best = [gx, gy]
    }
  }
  return hexCenter(best[0], best[1], cellPx)
}

/**
 * 子范围避让版视觉重心：先扣除已被子范围占用的格子，把父级地名优先落到宽敞未覆盖的腹地；
 * 若父级全部格子都被子范围占满，则安全回退到整体 `computeVisualCenter`。
 */
export function computeFreeVisualCenter(
  cells: ReadonlySet<string>,
  occupiedByChildren: ReadonlySet<string>,
  cellPx = G,
): { x: number; y: number } {
  if (!cells.size || cellPx <= 0) return { x: 0, y: 0 }
  if (!occupiedByChildren.size) return computeVisualCenter(cells, cellPx)
  const free = new Set<string>()
  for (const k of cells) if (!occupiedByChildren.has(k)) free.add(k)
  return free.size > 0 ? computeVisualCenter(free, cellPx) : computeVisualCenter(cells, cellPx)
}

// ---------- 跨图穿透（Drill-Down）解析 ----------

/**
 * 查找某地点关联的详细子地图：
 * 1) 优先匹配 `对应地点 === markerName`；
 * 2) 兜底按地图名匹配 `名称 === markerName | `${markerName}详图` | `${markerName}地图` | `${markerName}平面图``。
 */
export function resolveChildMap(markerName: string, currentMapId: string, maps: TableRow[]): TableRow | null {
  const target = markerName.trim()
  if (!target) return null
  const explicit = maps.find(m => m.id !== currentMapId && (m.data['对应地点'] || '').trim() === target)
  if (explicit) return explicit
  const aliases = new Set([target, `${target}详图`, `${target}地图`, `${target}平面图`])
  return maps.find(m => m.id !== currentMapId && aliases.has((m.data['名称'] || '').trim())) ?? null
}

export interface MapBreadcrumb {
  id: string
  name: string
  /** 返回该上级地图后可自动定位到的地点名 */
  focusMarkerName?: string
}

/**
 * 构建从根地图到当前地图的面包屑路径（防环，最多 8 层）。
 * 若未显式写 `上级地图`，会自动根据 `对应地点`（或去后缀名）反查该地点的 `所属地图`。
 */
export function buildMapBreadcrumbs(
  currentMap: TableRow | undefined,
  maps: TableRow[],
  allRows: TableRow[],
): MapBreadcrumb[] {
  if (!currentMap) return []
  const byName = new Map<string, TableRow>()
  for (const m of maps) {
    const nm = (m.data['名称'] || '').trim()
    if (nm && !byName.has(nm)) byName.set(nm, m)
  }
  const rowByName = new Map<string, TableRow>()
  for (const r of allRows) {
    const nm = (r.data['名称'] || '').trim()
    if (nm && !rowByName.has(nm)) rowByName.set(nm, r)
  }

  const chain: MapBreadcrumb[] = []
  const seen = new Set<string>()
  let cur: TableRow | undefined = currentMap
  let pendingFocus: string | undefined

  for (let hop = 0; hop < 8 && cur && !seen.has(cur.id); hop++) {
    seen.add(cur.id)
    const curName = (cur.data['名称'] || '').trim() || '未命名'
    chain.push({ id: cur.id, name: curName, ...(pendingFocus ? { focusMarkerName: pendingFocus } : {}) })

    const linkPlace: string = (cur.data['对应地点'] || '').trim()
    const guessedPlace: string = linkPlace || curName.replace(/(?:详图|地图|平面图)$/, '').trim()
    const explicitParentName: string = (cur.data['上级地图'] || '').trim()
    let parentMap: TableRow | undefined = explicitParentName ? byName.get(explicitParentName) : undefined
    if (!parentMap && guessedPlace) {
      const placeRow = rowByName.get(guessedPlace)
      const ownerMapName = (placeRow?.data['所属地图'] || '').trim()
      if (ownerMapName && ownerMapName !== curName) {
        parentMap = byName.get(ownerMapName)
      }
    }
    if (!parentMap || seen.has(parentMap.id)) break
    pendingFocus = guessedPlace || undefined
    cur = parentMap
  }

  return chain.reverse()
}
