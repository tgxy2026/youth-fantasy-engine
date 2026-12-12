/**
 * 光标处实体识别（3.9.2 · Phase B1 行内实体速览卡）。
 * 纯函数实现，按名字长度降序优先匹配，避免短别称抢占长标准名。
 */
import type { RefName } from '@/lib/editor/decorations'

export interface CaretEntityHit {
  item: RefName
  start: number
  end: number
  matchedText: string
}

/**
 * 给定正文与字符偏移 `offset`，查找覆盖该位置的最长已登记实体/别称。
 */
export function findEntityAtOffset(
  text: string,
  offset: number,
  refNames: readonly RefName[],
): CaretEntityHit | null {
  if (!text || refNames.length === 0) return null
  const pos = Math.max(0, Math.min(text.length, offset))

  // 按名称长度降序排列（同长角色卡优先）
  const sorted = [...refNames]
    .filter(r => r.name.trim().length >= 2)
    .sort((a, b) => b.name.length - a.name.length || (a.type === 'character' ? -1 : 1))

  const maxLen = sorted[0]?.name.length ?? 0
  if (maxLen < 2) return null

  const winStart = Math.max(0, pos - maxLen)
  const winEnd = Math.min(text.length, pos + maxLen)
  const windowText = text.slice(winStart, winEnd)
  const relPos = pos - winStart

  for (const item of sorted) {
    const nm = item.name.trim()
    let from = 0
    while (from <= windowText.length - nm.length) {
      const idx = windowText.indexOf(nm, from)
      if (idx < 0) break
      const end = idx + nm.length
      // 允许光标落在实体起止边界上（idx <= relPos <= end）
      if (idx <= relPos && relPos <= end) {
        return {
          item,
          start: winStart + idx,
          end: winStart + end,
          matchedText: nm,
        }
      }
      from = idx + 1
    }
  }
  return null
}
