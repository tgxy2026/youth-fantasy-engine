/**
 * 编辑器 `/` 斜杠命令触发与过滤纯逻辑（3.9.2 · Phase C4）。
 *
 * 🔴 严防误触发边界：
 *   · 仅当 `/` 位于行首或紧跟空白字符（空格 / 全角空格 / 制表符）之后才触发，
 *     输入 URL（`https://...`）、路径或中文斜杠连接词一律不弹出；
 *   · `isComposing === true` 时返回 null，绝不打断输入法选字。
 */

export interface SlashMatch {
  /** `/` 所在下标 */
  start: number
  /** 光标下标 */
  end: number
  /** `/` 之后的过滤词 */
  query: string
}

export interface SlashCommandMeta {
  id: string
  label: string
  hint: string
  keywords: string
}

const MAX_SLASH_QUERY = 16

export function detectSlashCommand(text: string, caret: number, composing = false): SlashMatch | null {
  if (composing) return null
  const pos = Math.max(0, Math.min(text.length, caret))
  const lineStart = text.lastIndexOf('\n', pos - 1) + 1
  const lineBefore = text.slice(lineStart, pos)
  const slashIdx = lineBefore.lastIndexOf('/')
  if (slashIdx < 0) return null

  // `/` 前必须是行首或空白字符（过滤 https:// 或 a/b）
  if (slashIdx > 0 && !/[\s\u3000]/.test(lineBefore[slashIdx - 1])) return null

  const query = lineBefore.slice(slashIdx + 1)
  if (query.length > MAX_SLASH_QUERY || /[\s/]/.test(query)) return null

  return {
    start: lineStart + slashIdx,
    end: pos,
    query,
  }
}

export function filterSlashCommands<T extends SlashCommandMeta>(items: readonly T[], query: string): T[] {
  const q = query.trim().toLowerCase()
  if (!q) return [...items]
  return items.filter(it =>
    it.label.toLowerCase().includes(q)
    || it.hint.toLowerCase().includes(q)
    || it.keywords.toLowerCase().includes(q)
    || it.id.toLowerCase().includes(q),
  )
}
