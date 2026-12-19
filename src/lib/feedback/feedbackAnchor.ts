/**
 * 读者反馈 · 「流失点章节」轻量章节锚定（4.0 · Phase D · D-4）
 *
 * 反馈表的「流失点章节」是自由文本（如「第12章」「第 12 章 雪夜」「雪夜」）。
 * 这里只做**只读匹配**：把作者写的章节线索对到真实章节，供分析面板给跳转链接；
 * 不改表结构、不新增列、不改写作者原文。匹配不到就什么都不显示（不猜）。
 */
export interface FeedbackChapterRef {
  id: string
  title: string
}

export interface FeedbackAnchorMatch {
  chapterId: string
  chapterTitle: string
}

/**
 * 把一段章节线索文本拆成多个 token（顿号/逗号/分号/斜杠分隔）并对到章节：
 *   · 数字形态（12 / 第12章 / 第十二章概不处理——只认阿拉伯数字）⇒ 按叙事序第 n 章；
 *   · 完整章名 ⇒ 精确匹配；部分章名（≥2 字）⇒ 唯一命中才算，多个命中不猜。
 */
export function resolveFeedbackChapterRefs(text: string, chapters: readonly FeedbackChapterRef[]): FeedbackAnchorMatch[] {
  const tokens = String(text ?? '').split(/[、,，;；/\n]+/).map(s => s.trim()).filter(Boolean)
  if (!tokens.length || !chapters.length) return []
  const out: FeedbackAnchorMatch[] = []
  const seen = new Set<string>()
  const push = (c: FeedbackChapterRef) => {
    if (seen.has(c.id)) return
    seen.add(c.id)
    out.push({ chapterId: c.id, chapterTitle: c.title })
  }
  for (const token of tokens) {
    const m = token.match(/^第?\s*(\d+)\s*章?$/) ?? token.match(/第\s*(\d+)\s*章/)
    if (m) {
      const n = Number(m[1])
      if (Number.isFinite(n) && n >= 1 && n <= chapters.length) push(chapters[n - 1])
      continue
    }
    const exact = chapters.find(c => c.title.trim() === token)
    if (exact) { push(exact); continue }
    if (token.length < 2) continue
    const hits = chapters.filter(c => c.title.includes(token))
    if (hits.length === 1) push(hits[0])
  }
  return out
}
