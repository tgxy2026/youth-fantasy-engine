/**
 * 地图编辑 · 测距纯函数（4.0 · Phase B）
 *
 * 口径：把两个世界坐标点落到最近的 odd-r 六边形格，再用轴向坐标差算 cube distance（格数），
 * 乘以该图「每格公里」得到实际距离；显示文案沿用 `formatDistance`（<1km 自动转米）。
 * 不落库、不改任何地图数据；纯图片模式不启用测距（由界面禁用）。
 */
import {
  DEFAULT_KM_PER_CELL, G, formatDistance, offsetToAxial, worldToHex,
} from '@/components/world/geoMapGeometry'

export interface MeasurePoint {
  x: number
  y: number
}

export interface MeasureResult {
  /** 两个格之间的六边形步数（cube distance，整数） */
  cells: number
  /** 实际距离（公里）= 格数 × 每格公里 */
  km: number
  /** 界面显示文本：「N 格 · 约 X 公里/米」 */
  label: string
}

/** 两个 odd-r 六边形格之间的轴向距离（立方体距离公式） */
export function hexAxialDistance(
  a: { gx: number; gy: number },
  b: { gx: number; gy: number },
): number {
  const ax = offsetToAxial(a.gx, a.gy)
  const bx = offsetToAxial(b.gx, b.gy)
  const dq = ax.q - bx.q
  const dr = ax.r - bx.r
  return Math.round((Math.abs(dq) + Math.abs(dr) + Math.abs(dq + dr)) / 2)
}

/** 由两个格坐标计算测距结果（kmPerCell 非法时回退 1） */
export function measureCells(
  a: { gx: number; gy: number },
  b: { gx: number; gy: number },
  kmPerCell: number,
): MeasureResult {
  const cells = hexAxialDistance(a, b)
  const per = Number.isFinite(kmPerCell) && kmPerCell > 0 ? kmPerCell : DEFAULT_KM_PER_CELL
  const km = cells * per
  return { cells, km, label: `${cells} 格 · 约 ${formatDistance(km)}` }
}

/** 由两个世界坐标点计算测距结果（世界坐标 → 最近格走唯一换算链） */
export function measureWorldPoints(a: MeasurePoint, b: MeasurePoint, kmPerCell: number): MeasureResult {
  const ca = worldToHex(a.x, a.y, G)
  const cb = worldToHex(b.x, b.y, G)
  return measureCells(ca, cb, kmPerCell)
}
