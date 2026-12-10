/**
 * 正文 `@` / `[[` 实体补全的纯逻辑（3.9.0 · Stage 3B / C2）。
 *
 * 只做「文本 → 触发区间 / 候选 / 替换结果」的纯计算：不碰 DOM、不读库、不弹层，
 * 因此 hook（useEditorMention）与单测共用同一份判据，避免浮层行为与测试各写一套。
 *
 * 🔴 插入策略：`@` 与 `[[` 两种触发符都**只替换成实体标准名（含别称时取别名指向的正式名）**，
 *    `[[` 本身不会留在正文里 —— 双链符号是静态站点的语法，留在网文正文里只会污染稿件。
 */

export interface MentionName {
  name: string
  type: 'character' | 'setting'
  /** 这一项是别称时，指向的正式名 */
  aliasOf?: string
}

export interface MentionMatch {
  trigger: '@' | '[['
  /** 触发符起点（含触发符） */
  start: number
  /** 光标位置（替换终点，不含） */
  end: number
  /** 触发符之后、光标之前的查询词 */
  query: string
}

export interface MentionKeyResult {
  action: 'prev' | 'next' | 'pick' | 'close' | null
  index: number
}

const MAX_MENTION_QUERY = 20
export const MAX_MENTION_CANDIDATES = 12

const BAD_QUERY = /[\s@\[\]]/u

function atCandidate(before: string): { start: number; query: string } | null {
  let i = before.lastIndexOf('@')
  while (i >= 0) {
    const query = before.slice(i + 1)
    // 连敲两个 @（@@x）不当作触发；查询里出现空白 / 括号 / @ 也视为已经写完
    if (query.length <= MAX_MENTION_QUERY && !BAD_QUERY.test(query) && before[i - 1] !== '@') return { start: i, query }
    if (i <= 0) break
    i = before.lastIndexOf('@', i - 1)
  }
  return null
}

function bracketCandidate(before: string): { start: number; query: string } | null {
  let i = before.lastIndexOf('[[')
  while (i >= 0) {
    const query = before.slice(i + 2)
    if (query.length <= MAX_MENTION_QUERY && !BAD_QUERY.test(query)) return { start: i, query }
    if (i <= 0) break
    i = before.lastIndexOf('[[', i - 1)
  }
  return null
}

/** 光标前最近的一个合法触发（选字态直接不识别，从根上杜绝 IME 冲突）。 */
export function detectMention(text: string, caret: number, composing = false): MentionMatch | null {
  if (composing) return null
  const pos = Math.max(0, Math.min(caret, text.length))
  const before = text.slice(0, pos)
  const at = atCandidate(before)
  const bracket = bracketCandidate(before)
  if (!at && !bracket) return null
  if (bracket && (!at || bracket.start > at.start)) {
    return { trigger: '[[', start: bracket.start, end: pos, query: bracket.query }
  }
  if (!at) return null
  return { trigger: '@', start: at.start, end: pos, query: at.query }
}

/**
 * 关键字过滤：前缀 > 包含 > 别称前缀 > 别称包含；同名只保留一条（角色优先于设定，
 * 因为 refNames 由角色卡先行装载）。最多 12 条，避免浮层盖住半屏正文。
 */
export function filterMentionNames(names: readonly MentionName[], query: string, limit = MAX_MENTION_CANDIDATES): MentionName[] {
  const q = query.trim().toLowerCase()
  const seen = new Set<string>()
  const ranked: { item: MentionName; score: number }[] = []
  for (const raw of names) {
    const name = raw.name.trim()
    if (!name || seen.has(name)) continue
    seen.add(name)
    const lower = name.toLowerCase()
    const alias = (raw.aliasOf ?? '').toLowerCase()
    let score = -1
    if (!q) score = 0
    else if (lower.startsWith(q)) score = 0
    else if (lower.includes(q)) score = 1
    else if (alias.startsWith(q)) score = 2
    else if (alias.includes(q)) score = 3
    if (score < 0) continue
    ranked.push({ item: { ...raw, name }, score })
  }
  ranked.sort((a, b) => a.score - b.score
    || a.item.name.length - b.item.name.length
    || a.item.name.localeCompare(b.item.name, 'zh'))
  return ranked.slice(0, Math.max(0, limit)).map(entry => entry.item)
}

/** 选中项写入正文时使用的名字：别称统一落正式名，避免同一实体在正文里两种叫法。 */
export function canonicalMentionName(item: MentionName): string {
  return item.aliasOf ?? item.name
}

/** 用标准名替换整个触发区间（触发符 + 查询词），返回新全文与插入后的光标。 */
export function applyMentionReplacement(text: string, match: MentionMatch, name: string): { next: string; caret: number } {
  return {
    next: text.slice(0, match.start) + name + text.slice(match.end),
    caret: match.start + name.length,
  }
}

/**
 * 浮层打开时的按键语义；Escape 关闭、Enter/Tab 插入、上下循环移动。
 * `isComposing` 是最后一道保险：调用方已提前判过组合态，这里再拒绝一次，
 * 防止未来有人绕过 hook 直接拿这个纯函数处理按键。
 */
export function mentionKeyAction(key: string, index: number, count: number, isComposing = false): MentionKeyResult {
  if (isComposing || count <= 0) return { action: null, index: Math.max(0, index) }
  if (key === 'ArrowUp') return { action: 'prev', index: (index - 1 + count) % count }
  if (key === 'ArrowDown') return { action: 'next', index: (index + 1) % count }
  if (key === 'Enter' || key === 'Tab') return { action: 'pick', index }
  if (key === 'Escape') return { action: 'close', index }
  return { action: null, index }
}
