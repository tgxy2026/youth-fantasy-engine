/**
 * 自然段范围解析（3.9.2 · Phase A3 段落聚焦暗化）。
 * 兼容 `\n` 与 `\r\n`，返回覆盖当前光标或跨段选区的完整自然段 `[start, end]`。
 */

export interface TextSpan {
  start: number
  end: number
}

export function getParagraphRangeForSelection(
  text: string,
  selStart: number,
  selEnd = selStart,
): TextSpan | null {
  if (!text) return null
  const len = text.length
  const a = Math.max(0, Math.min(len, Math.min(selStart, selEnd)))
  const b = Math.max(0, Math.min(len, Math.max(selStart, selEnd)))

  // 若选区终点刚好落在换行符后一位（常见整行三击选中），回退一格避免点亮下一空段
  const endAnchor = b > a && text[b - 1] === '\n' ? b - 1 : b

  let start = 0
  if (a > 0) {
    const prevNl = text.lastIndexOf('\n', a - 1)
    start = prevNl === -1 ? 0 : prevNl + 1
  }

  let end = text.indexOf('\n', endAnchor)
  if (end === -1) end = len
  if (end > start && text[end - 1] === '\r') end--

  return end > start ? { start, end } : null
}
