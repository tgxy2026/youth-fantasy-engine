// ============ 语料库 · 子页签共享样式与小工具 ============

export const PROSE_INPUT_CLS =
  'rounded bg-ink-900 border border-ink-700 px-2 py-1 text-12 text-ink-100 outline-none focus:border-amber/50'

export function splitTags(s: string): string[] {
  return [...new Set(s.split(/[,，、]/).map(x => x.trim()).filter(Boolean))]
}
