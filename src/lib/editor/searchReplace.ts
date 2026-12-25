/**
 * 搜索替换的语料与口径（4.0 · Phase A：兼容包装 + V2 查询接口）
 *
 * 【保留 3.9.5 契约】调用方只决定把哪些章交给它（本章 = 只传当前章，全书 = 传全部），
 * 命中统计、章名命中标记、替换本身都在这里，界面只负责渲染。
 *
 * 🔴 两个口径必须分清：
 *   · 搜索语料 = **正文 + 章名**（章名便于定位）；
 *   · 替换只改**正文** —— 章名不参与替换。
 *   所以「只命中章名」的章 `count === 0`、`titleHit === true`，**不计入**可替换数量；
 *   否则会出现「提示替换 3 处，实际只改了 2 处」。
 *
 * 旧导出（searchChapters / replaceableCount / replaceTargets / replaceAllInContent）保持默认
 * `literal: true, caseSensitive: true, wholeWord: false`，行为与 3.9.5 逐字一致；内部统一走
 * `searchQuery.ts` 内核。新增带 Query 的 `searchChaptersV2` / `replaceAllWithQuery` / `planReplace`。
 */
import type { Chapter } from '@/lib/types'
import { contextSnippet } from '@/lib/ai/contextSnippet'
import {
  compileQuery, type CompiledQuery, type MatchSpan, type SearchQuery,
} from '@/lib/editor/searchQuery'

/** 每条命中最多展示几段上下文（多了刷屏，也拖慢大书搜索） */
export const MAX_HIT_CONTEXTS = 5
/** 替换预览最多展示几条样例 */
export const MAX_REPLACE_SAMPLES = 5
/** 3.9.5 默认查询：字面、区分大小写、非全字 */
export const LEGACY_SEARCH_QUERY: Omit<SearchQuery, 'text'> = {
  literal: true,
  caseSensitive: true,
  wholeWord: false,
}

export interface SearchMatchRange {
  /** 正文内偏移（UTF-16，与编辑器选区同口径） */
  offset: number
  length: number
}

export interface SearchHit {
  chapter: Chapter
  /** 正文命中处数（= 这条记录里可替换的数量） */
  count: number
  /** 章名是否含关键词：只用于定位与提示，不参与替换 */
  titleHit: boolean
  contexts: string[]
  /** 正文前若干处命中的位置（与 contexts 一一对应，用于精确跳转定位） */
  matches?: SearchMatchRange[]
  /** 正文第一处命中的位置（仅章名命中时无） */
  firstMatch?: SearchMatchRange
  /** 该章正文命中数触及扫描上限（只影响统计/显示；替换仍会处理全部命中） */
  truncated?: boolean
}

function buildHit(chapter: Chapter, compiled: CompiledQuery): SearchHit | null {
  const content = chapter.content || ''
  const found = compiled.countAndSample(content, MAX_HIT_CONTEXTS)
  const count = found.count
  const contexts = found.samples.map(m => contextSnippet(content, m.index, m.length))
  const titleHit = compiled.findNext(chapter.title || '', 0) !== null
  if (count === 0 && !titleHit) return null
  const hit: SearchHit = { chapter, count, titleHit, contexts }
  if (found.samples.length > 0 && count > 0) {
    hit.matches = found.samples.map(m => ({ offset: m.index, length: m.length }))
    hit.firstMatch = hit.matches[0]
  }
  if (found.truncated) hit.truncated = true
  return hit
}

/** V2：按查询对象搜索一批章节（语料 = 正文 + 章名，统计 = 正文）；非法查询返回空结果 */
export function searchChaptersV2(chapters: readonly Chapter[], query: SearchQuery): SearchHit[] {
  const compiled = compileQuery(query)
  if (!compiled.valid) return []
  const out: SearchHit[] = []
  for (const chapter of chapters) {
    const hit = buildHit(chapter, compiled)
    if (hit) out.push(hit)
  }
  return out
}

/** 旧入口：字面、区分大小写、非全字（与 3.9.5 行为一致） */
export function searchChapters(chapters: readonly Chapter[], keyword: string): SearchHit[] {
  return searchChaptersV2(chapters, { text: keyword, ...LEGACY_SEARCH_QUERY })
}

/** 可替换处数（只算正文命中；只命中章名的章不贡献） */
export function replaceableCount(hits: readonly SearchHit[]): number {
  let total = 0
  for (const hit of hits) total += hit.count
  return total
}

/** 真正会被改写的章（count > 0），替换前据此统计「会动几章」 */
export function replaceTargets(hits: readonly SearchHit[]): SearchHit[] {
  return hits.filter(hit => hit.count > 0)
}

/** V2：按查询对象替换正文里的全部命中（正则支持 $ 引用；非法查询原样返回；可传入预编译查询避免循环重复编译） */
export function replaceAllWithQuery(
  content: string,
  query: SearchQuery,
  replacement: string,
  precompiled?: CompiledQuery,
): string {
  const compiled = precompiled ?? compileQuery(query)
  if (!compiled.valid) return content
  return compiled.replaceAll(content, replacement)
}

/** 旧入口：把正文里的关键词全部替换（空替换 = 删除） */
export function replaceAllInContent(content: string, keyword: string, replacement: string): string {
  return replaceAllWithQuery(content, { text: keyword, ...LEGACY_SEARCH_QUERY }, replacement)
}

function replacementSnippet(content: string, span: MatchSpan, expanded: string, pad = 12): string {
  const start = Math.max(0, span.index - pad)
  const end = Math.min(content.length, span.index + span.length + pad)
  const head = (start > 0 ? '…' : '') + content.slice(start, span.index)
  const tail = content.slice(span.index + span.length, end) + (end < content.length ? '…' : '')
  return (head + expanded + tail).replace(/\n/g, ' ')
}

export interface ReplaceSample {
  chapterId: string
  chapterTitle: string
  /** 替换前第一处命中附近的上下文片段 */
  before: string
  /** 替换后同一位置的上下文片段 */
  after: string
}

export interface ReplacePlan {
  valid: boolean
  error?: string
  /** 会被改写正文的章数 */
  chapterCount: number
  /** 会被替换的总处数（正文；章名不计） */
  totalMatches: number
  /** 最多 MAX_REPLACE_SAMPLES 条替换前后样例 */
  samples: ReplaceSample[]
  /** 替换文本提示（如正则模式下非法 $n 引用将按字面输出） */
  warning?: string
}

/**
 * 替换预览（纯计算、不写盘）：按命中集汇总「会动几章 / 共几处」，并取前 5 个目标章各生成
 * 一条「替换前 → 替换后」上下文样例。每章仅找第一处命中，不整本重写。
 */
export function planReplace(
  hits: readonly SearchHit[],
  query: SearchQuery,
  replacement: string,
): ReplacePlan {
  const compiled = compileQuery(query)
  if (!compiled.valid) {
    return { valid: false, error: compiled.error, chapterCount: 0, totalMatches: 0, samples: [] }
  }
  const targets = replaceTargets(hits)
  const samples: ReplaceSample[] = []
  for (const hit of targets) {
    if (samples.length >= MAX_REPLACE_SAMPLES) break
    const content = hit.chapter.content || ''
    const first = compiled.firstReplacement(content, replacement)
    if (!first) continue
    samples.push({
      chapterId: hit.chapter.id,
      chapterTitle: hit.chapter.title,
      before: contextSnippet(content, first.span.index, first.span.length),
      after: replacementSnippet(content, first.span, first.expanded),
    })
  }
  return {
    valid: true,
    chapterCount: targets.length,
    totalMatches: replaceableCount(hits),
    samples,
    warning: compiled.replacementWarning(replacement),
  }
}
