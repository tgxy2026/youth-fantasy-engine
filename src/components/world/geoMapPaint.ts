/**
 * 地图格子的「涂 / 擦」纯规则层（2026-12-15 重写抽出）。
 *
 * 原实现把这套校验埋在那个 700 行的 hook 里、且带着 cellKm 二次换算：
 *   · `selRect` 的起点用原始 viewBox 坐标、终点用世界坐标（放大 / 平移后框选会错位）；
 *   · `cellAt` 之后再 `Math.floor(gx / cellKm)` —— 档位为 10 时把 1km 格坐标又除了一次。
 * 实测（2026-12-15，示例项目 10km 档的「中州」480 格）点一下画布直接变成 0 格。
 * 现在统一 1 格 = 1 公里、坐标只在一个地方换算，规则收成纯函数可单测。
 *
 * 规则（与旧版一致）：
 *   · 涂：必须落在所有【已绘制】祖先范围之内（空祖先 = 顶级，不限）；
 *         同一格不能同时属于无祖先关系的两个范围（占用冲突则跳过）；
 *   · 擦：被子孙范围占用的格不能擦（跳过并计入 skipped）。
 */
import { cellKey } from '@/components/world/geoMapGeometry'

/** 一次涂/擦要对照的其它范围格集合 */
export interface BrushRules {
  /** 已绘制的祖先范围格集合（涂格必须 ⊆ 每一个；未绘制的祖先不收） */
  ancestorSets: ReadonlyArray<ReadonlySet<string>>
  /** 与本范围无祖先关系的其它范围格集合（同格不得占用） */
  foreignSets: ReadonlyArray<ReadonlySet<string>>
  /** 子孙范围格集合（擦除时不可动） */
  descendantSets: ReadonlyArray<ReadonlySet<string>>
}

export interface BrushOutcome {
  next: Set<string>
  added: number
  removed: number
  skipped: number
}

/**
 * 对 `current` 应用一批格子的涂 / 擦，返回新集合与计数。
 * `touch` 里去重后逐格校验；不修改传入的集合。
 */
export function applyBrush(
  current: ReadonlySet<string>,
  touch: Iterable<string>,
  action: 'paint' | 'erase',
  rules: BrushRules,
): BrushOutcome {
  const next = new Set(current)
  let added = 0
  let removed = 0
  let skipped = 0
  if (action === 'erase') {
    for (const k of touch) {
      if (!next.has(k)) continue
      let blocked = false
      for (const d of rules.descendantSets) {
        if (d.has(k)) { blocked = true; break }
      }
      if (blocked) { skipped++; continue }
      next.delete(k)
      removed++
    }
    return { next, added, removed, skipped }
  }
  for (const k of touch) {
    if (next.has(k)) continue
    let bad = false
    for (const a of rules.ancestorSets) {
      if (a.size > 0 && !a.has(k)) { bad = true; break }
    }
    if (!bad) {
      for (const f of rules.foreignSets) {
        if (f.has(k)) { bad = true; break }
      }
    }
    if (bad) { skipped++; continue }
    next.add(k)
    added++
  }
  return { next, added, removed, skipped }
}

/** 框选一次最多处理多少格（防止一拖把整个画布框进去把主线程卡死） */
export const MAX_BOX_CELLS = 20_000

/**
 * 矩形范围内的全部格 key（含边界）；超过 `limit` 返回 null 由调用方提示缩小范围。
 */
export function rectCells(
  x0: number, y0: number, x1: number, y1: number, limit = MAX_BOX_CELLS,
): string[] | null {
  const minX = Math.min(x0, x1), maxX = Math.max(x0, x1)
  const minY = Math.min(y0, y1), maxY = Math.max(y0, y1)
  const w = maxX - minX + 1
  const h = maxY - minY + 1
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return []
  if (w * h > limit) return null
  const out: string[] = []
  for (let gy = minY; gy <= maxY; gy++) {
    for (let gx = minX; gx <= maxX; gx++) out.push(cellKey(gx, gy))
  }
  return out
}
