/**
 * 章节树 · 大列表窗口切片（3.8.4 · C1）
 *
 * 输入是**当前真正渲染的章节顺序**（只含展开卷里的章），返回应当渲染的窗口区间。
 * 纯函数、零依赖 —— 组件只负责 `slice(start, end)` 与画「显示更多」入口。
 *
 * 规则：
 *  · 总数不超过 `size` ⇒ 全量（start=0, end=总数）；
 *  · 否则以锚点章为中心取 `size` 条，并夹在列表两端；
 *  · 没有锚点（首次打开尚未选章）⇒ 取**末尾**窗口 —— 对齐既有「首次打开停在最新一章」的体验；
 *  · 锚点不在当前可见列表（例如所在卷被折叠）⇒ 同样退到末尾窗口。
 */
export interface ChapterTreeWindow {
  start: number
  end: number
}

export function chapterTreeWindow(
  ids: readonly string[],
  anchorId: string | null | undefined,
  size: number,
): ChapterTreeWindow {
  const total = ids.length
  const limit = Math.max(1, Math.floor(size))
  if (total <= limit) return { start: 0, end: total }
  const at = anchorId ? ids.indexOf(anchorId) : -1
  // 无锚点 / 锚点不在可见列表 ⇒ 末尾窗口（最新章）
  if (at < 0) return { start: total - limit, end: total }
  const maxStart = total - limit
  const start = Math.min(maxStart, Math.max(0, at - Math.floor(limit / 2)))
  return { start, end: start + limit }
}
