/**
 * 按项目隔离的最近章节历史栈（3.9.2 · Phase B3）。
 * 纯函数实现，维护最近访问顺序与循环快切能力。
 */

export const MAX_RECENT_CHAPTERS = 10

export interface RecentChapterEntry {
  chapterId: string
  visitedAt: number
}

export function pushRecentChapter(
  list: readonly RecentChapterEntry[],
  chapterId: string,
  now = Date.now(),
  limit = MAX_RECENT_CHAPTERS,
): RecentChapterEntry[] {
  if (!chapterId) return [...list]
  const filtered = list.filter(item => item.chapterId !== chapterId)
  return [{ chapterId, visitedAt: now }, ...filtered].slice(0, Math.max(1, limit))
}

export function pruneRecentChapters(
  list: readonly RecentChapterEntry[],
  validIds: ReadonlySet<string>,
): RecentChapterEntry[] {
  return list.filter(item => validIds.has(item.chapterId))
}

/**
 * 计算按最近访问序列向前/向后切换的目标章节 ID。
 * `dir === 1` 切到上一个访问的章节（`list[1]`），`dir === -1` 切到队尾最远章。
 */
export function pickAdjacentRecentChapter(
  list: readonly RecentChapterEntry[],
  currentChapterId: string | null,
  dir: -1 | 1 = 1,
): string | null {
  const candidates = list.filter(item => item.chapterId !== currentChapterId)
  if (candidates.length === 0) return null
  return dir === 1 ? candidates[0].chapterId : candidates[candidates.length - 1].chapterId
}
