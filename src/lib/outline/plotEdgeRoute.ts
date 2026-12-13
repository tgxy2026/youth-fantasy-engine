import { PLOT_EDGE_COLORS } from '@/lib/settings/palette'

export type ConnKind = 'cause' | 'branch' | 'loop'
export type PlotConn = [string, string] | [string, string, ConnKind]

export const CONN_KIND_ORDER: readonly ConnKind[] = ['cause', 'branch', 'loop'] as const

export const CONN_KIND_META: Record<ConnKind, { label: string; color: string; dash?: string }> = {
  cause: { label: '因果', color: 'rgb(var(--graph-edge-label))' },
  branch: { label: '分支', color: PLOT_EDGE_COLORS.branch, dash: '6 4' },
  loop: { label: '回环', color: PLOT_EDGE_COLORS.loop, dash: '2 4' },
}

export function connKindOf(conn: PlotConn): ConnKind {
  const k = conn[2]
  return k === 'branch' || k === 'loop' ? k : 'cause'
}

export function nextConnKind(kind: ConnKind): ConnKind {
  const idx = CONN_KIND_ORDER.indexOf(kind)
  return CONN_KIND_ORDER[(idx + 1) % CONN_KIND_ORDER.length]
}

/** 计算同源多条连线的水平错开偏移（8px 步进，避免同列目标卡的竖线段重合）。 */
export function computeConnOffsets(conns: readonly PlotConn[]): number[] {
  const groups = new Map<string, number[]>()
  conns.forEach(([a], idx) => {
    const arr = groups.get(a) ?? []
    arr.push(idx)
    groups.set(a, arr)
  })
  const offsets = new Array<number>(conns.length).fill(0)
  for (const indices of groups.values()) {
    if (indices.length <= 1) continue
    const mid = (indices.length - 1) / 2
    indices.forEach((edgeIdx, k) => {
      offsets[edgeIdx] = (k - mid) * 8
    })
  }
  return offsets
}

export interface OrthogonalEdgeGeometry {
  d: string
  mx: number
  my: number
}

/**
 * 生成带 6px 圆角的正交折线（同水平/同竖直且无偏移时退化为直线）。
 */
export function buildOrthogonalEdgePath(
  pa: { x: number; y: number },
  pb: { x: number; y: number },
  offset = 0,
): OrthogonalEdgeGeometry {
  const dx = pb.x - pa.x
  const dy = pb.y - pa.y
  const f = (n: number) => Number(n.toFixed(1))

  if (Math.abs(dy) < 4 && Math.abs(offset) < 0.5) {
    return {
      d: `M ${f(pa.x)} ${f(pa.y)} L ${f(pb.x)} ${f(pb.y)}`,
      mx: (pa.x + pb.x) / 2,
      my: (pa.y + pb.y) / 2,
    }
  }
  if (Math.abs(dx) < 4 && Math.abs(offset) < 0.5) {
    return {
      d: `M ${f(pa.x)} ${f(pa.y)} L ${f(pb.x)} ${f(pb.y)}`,
      mx: (pa.x + pb.x) / 2,
      my: (pa.y + pb.y) / 2,
    }
  }

  // 横→竖→横正交三段，x 中点按 offset 错开；若横向间距过窄则给一个微小的横向拐点避开重合
  const mx = (pa.x + pb.x) / 2 + offset
  const my = (pa.y + pb.y) / 2
  const sx1 = mx >= pa.x ? 1 : -1
  const sx2 = pb.x >= mx ? 1 : -1
  const sy = dy >= 0 ? 1 : -1
  const r = Math.min(6, Math.abs(mx - pa.x) / 2, Math.abs(pb.x - mx) / 2, Math.abs(dy) / 2)

  if (r < 1) {
    return {
      d: `M ${f(pa.x)} ${f(pa.y)} L ${f(mx)} ${f(pa.y)} L ${f(mx)} ${f(pb.y)} L ${f(pb.x)} ${f(pb.y)}`,
      mx,
      my,
    }
  }

  const p1x = mx - sx1 * r
  const p2y = pa.y + sy * r
  const p3y = pb.y - sy * r
  const p4x = mx + sx2 * r
  const d = [
    `M ${f(pa.x)} ${f(pa.y)}`,
    `L ${f(p1x)} ${f(pa.y)}`,
    `Q ${f(mx)} ${f(pa.y)} ${f(mx)} ${f(p2y)}`,
    `L ${f(mx)} ${f(p3y)}`,
    `Q ${f(mx)} ${f(pb.y)} ${f(p4x)} ${f(pb.y)}`,
    `L ${f(pb.x)} ${f(pb.y)}`,
  ].join(' ')
  return { d, mx, my }
}
