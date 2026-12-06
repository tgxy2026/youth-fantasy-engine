/**
 * 图鉴卡片墙渐进挂载的纯计算（3.8.4 · 第 16 批）。
 *
 * 只回答「当前最多挂多少张卡」，不碰 DOM：
 *   · 首屏至少一批；
 *   · 锚点条目（上次选中 / 外部跳转）必须落在首屏范围内，否则滚动恢复找不到锚点；
 *   · 续批按固定步长推进，但绝不越过总条数。
 */
export const ATLAS_MOUNT_CHUNK = 120

export function atlasMountLimit(total: number, anchorIndex = -1, chunk = ATLAS_MOUNT_CHUNK): number {
  const count = Math.max(0, Math.floor(Number(total) || 0))
  const step = Math.max(1, Math.floor(Number(chunk) || ATLAS_MOUNT_CHUNK))
  const anchor = Number.isInteger(anchorIndex) && anchorIndex >= 0 ? anchorIndex : -1
  return Math.min(count, Math.max(step, anchor >= 0 ? anchor + step : step))
}

export function atlasMountMore(current: number, total: number, chunk = ATLAS_MOUNT_CHUNK): number {
  const count = Math.max(0, Math.floor(Number(total) || 0))
  const step = Math.max(1, Math.floor(Number(chunk) || ATLAS_MOUNT_CHUNK))
  const now = Math.max(0, Math.floor(Number(current) || 0))
  return Math.min(count, Math.max(now, 0) + step)
}

/** 键盘目标 / 锚点需要可见时，把挂载上限至少推到该下标 + 1。 */
export function atlasEnsureMounted(current: number, index: number, total: number): number {
  const count = Math.max(0, Math.floor(Number(total) || 0))
  if (!Number.isInteger(index) || index < 0) return Math.max(0, Math.floor(Number(current) || 0))
  return Math.min(count, Math.max(Math.floor(Number(current) || 0), index + 1))
}
