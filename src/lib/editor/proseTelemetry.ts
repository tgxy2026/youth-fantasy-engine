/**
 * 零 AI 消耗实时文体遥测（3.9.2 · Stage 0 / Phase C2）。
 *
 * 客观统计当前章节正文结构与坏习惯词命中，不生成虚构评分：
 *   ① 对话占比（中文双引号 “…”、直角引号 「…」/『…』、ASCII 直引号 "…" 字符比例）
 *   ② 超长段落列表（默认 > 180 字，便于移动端阅读节奏核对与定位）
 *   ③ 《写作规范》坏习惯词 + 英文省略号 `...` 命中位置与计数
 *   ④ 局部高频重复短语（2–3 字非虚词重复，Top 5）
 */
import type { TextDecorationRange } from '@/lib/editor/decorations'
import { scanAllPatterns } from '@/lib/editor/ahoCorasick'

export interface LongParagraphInfo {
  index: number
  start: number
  end: number
  length: number
  preview: string
}

export interface HabitHitInfo {
  word: string
  count: number
  ranges: Array<{ start: number; end: number }>
}

export interface RepeatedPhraseInfo {
  phrase: string
  count: number
}

export interface ProseTelemetryResult {
  totalChars: number
  dialogueChars: number
  dialogueRatio: number
  paragraphCount: number
  longParagraphs: LongParagraphInfo[]
  habitHits: HabitHitInfo[]
  repeatedPhrases: RepeatedPhraseInfo[]
  styleWarnRanges: TextDecorationRange[]
}

export const DEFAULT_LONG_PARA_LIMIT = 180

const DIALOGUE_RE = /“[^”\n]{1,600}”|「[^」\n]{1,600}」|『[^』\n]{1,600}』|"([^"\n]{1,600})"/g
const DIALOGUE_PUNCT_RE = /[，。！？、…,.!?：:；;]/
const ONE_LETTER_NUM_RE = /^[\p{L}\p{N}]$/u
const HAN_RUN_RE = /[\u4e00-\u9fff]{2,}/g

const FUNCTION_WORDS = new Set([
  '的是', '了一', '一个', '不是', '没有', '自己', '什么', '他们', '她们', '我们', '你们',
  '这个', '那个', '这样', '那样', '因为', '所以', '但是', '可是', '如果', '虽然', '已经',
  '还是', '就是', '只是', '可以', '能够', '应该', '知道', '觉得', '看着', '说道', '起来',
  '出来', '进去', '下去', '过来', '过去', '时候', '地方', '声音', '眼睛', '脸上',
])

/** 零分配字母数字统计（与 `/[\p{L}\p{N}]/gu` 严格一致） */
function countLetters(s: string): number {
  let count = 0
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    if (
      (c >= 0x4e00 && c <= 0x9fff)
      || (c >= 0x30 && c <= 0x39)
      || (c >= 0x41 && c <= 0x5a)
      || (c >= 0x61 && c <= 0x7a)
    ) {
      count++
    } else if (
      c <= 0x7f
      || c === 0x3000 || c === 0x3001 || c === 0x3002
      || (c >= 0x3008 && c <= 0x3011)
      || (c >= 0x2018 && c <= 0x2026)
      || c === 0xff01 || c === 0xff0c || c === 0xff1a || c === 0xff1b || c === 0xff1f
    ) {
      continue
    } else {
      const cp = s.codePointAt(i)!
      if (cp > 0xffff) i++
      if (ONE_LETTER_NUM_RE.test(String.fromCodePoint(cp))) count++
    }
  }
  return count
}

/**
 * 从《写作规范》「已知坏习惯清单」字段解析待检测词条（复用 styleAudit 同源口径）。
 */
export function parseBadHabitWords(raw: string): string[] {
  if (!raw || !raw.trim()) return []
  const quoted = [...raw.matchAll(/[“"]([^”"]+)[”"]/g)].map(m => m[1].trim()).filter(Boolean)
  const explicit = raw
    .split(/[、/，,\n]/)
    .map(s => s.replace(/[“"”]/g, '').trim())
    .filter(w => w.length >= 2 && !w.includes('：') && !w.includes(':'))
  const stop = ['高频词', '滥用', '坏习惯', '清单', '自检']
  return [...new Set([...quoted, ...explicit])].filter(w => w && !stop.some(s => w.includes(s)))
}

export function computeProseTelemetry(
  text: string,
  opts: { longParaLimit?: number; badHabits?: readonly string[] } = {},
): ProseTelemetryResult {
  const longParaLimit = Math.max(60, opts.longParaLimit ?? DEFAULT_LONG_PARA_LIMIT)
  if (!text || !text.trim()) {
    return {
      totalChars: 0,
      dialogueChars: 0,
      dialogueRatio: 0,
      paragraphCount: 0,
      longParagraphs: [],
      habitHits: [],
      repeatedPhrases: [],
      styleWarnRanges: [],
    }
  }

  const totalChars = countLetters(text)
  let dialogueChars = 0
  DIALOGUE_RE.lastIndex = 0
  let dm: RegExpExecArray | null
  while ((dm = DIALOGUE_RE.exec(text)) !== null) {
    // ASCII 直引号常用于强调词（如 "青岚宗"）：短于 4 字且不含句读/标点时按引用跳过，避免误计
    if (dm[1] !== undefined) {
      const inner = dm[1]
      if (countLetters(inner) < 4 && !DIALOGUE_PUNCT_RE.test(inner)) continue
    }
    dialogueChars += countLetters(dm[0])
  }
  const dialogueRatio = totalChars > 0 ? Math.min(100, Math.round((dialogueChars / totalChars) * 100)) : 0

  // 按换行扫描段落并记录字符偏移
  const longParagraphs: LongParagraphInfo[] = []
  let paragraphCount = 0
  let cursor = 0
  while (cursor <= text.length) {
    const nl = text.indexOf('\n', cursor)
    const end = nl === -1 ? text.length : nl
    const rawLine = text.slice(cursor, end)
    const trimmed = rawLine.trim()
    if (trimmed.length > 0) {
      paragraphCount++
      const len = countLetters(trimmed)
      if (len > longParaLimit) {
        const leadingSpace = rawLine.length - rawLine.trimStart().length
        const pStart = cursor + leadingSpace
        const pEnd = cursor + rawLine.trimEnd().length
        longParagraphs.push({
          index: paragraphCount,
          start: pStart,
          end: pEnd,
          length: len,
          preview: trimmed.slice(0, 32) + (trimmed.length > 32 ? '…' : ''),
        })
      }
    }
    if (nl === -1) break
    cursor = nl + 1
  }

  // 坏习惯词 + 英文三点省略号（Aho-Corasick 单趟同步扫完）
  const habitHits: HabitHitInfo[] = []
  const styleWarnRanges: TextDecorationRange[] = []
  const words = [...new Set((opts.badHabits ?? []).map(w => w.trim()).filter(Boolean))]
  const allTargets = words.includes('...') ? words : [...words, '...']
  const foundMap = scanAllPatterns(text, allTargets)
  for (const w of allTargets) {
    const ranges = foundMap.get(w)
    if (!ranges || ranges.length === 0) continue
    habitHits.push({ word: w, count: ranges.length, ranges })
    for (let i = 0; i < ranges.length; i++) {
      styleWarnRanges.push({ ...ranges[i], kind: 'style-warn', meta: w })
    }
  }
  habitHits.sort((a, b) => b.count - a.count)

  // 局部高频 2-3 字词统计（过滤常见虚词；仅在 <= 120,000 字内运行）
  const phraseCount = new Map<string, number>()
  if (text.length <= 120_000) {
    HAN_RUN_RE.lastIndex = 0
    let rm: RegExpExecArray | null
    while ((rm = HAN_RUN_RE.exec(text)) !== null) {
      const seg = rm[0]
      for (let i = 0; i + 2 <= seg.length; i++) {
        const bi = seg.slice(i, i + 2)
        if (!FUNCTION_WORDS.has(bi)) phraseCount.set(bi, (phraseCount.get(bi) ?? 0) + 1)
      }
    }
  }
  const repeatedPhrases: RepeatedPhraseInfo[] = [...phraseCount.entries()]
    .filter(([, c]) => c >= 5)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh'))
    .slice(0, 5)
    .map(([phrase, count]) => ({ phrase, count }))

  return {
    totalChars,
    dialogueChars,
    dialogueRatio,
    paragraphCount,
    longParagraphs,
    habitHits,
    repeatedPhrases,
    styleWarnRanges,
  }
}
