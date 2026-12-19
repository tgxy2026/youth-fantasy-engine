/**
 * 设定变更 · 影响面分析（4.0 · Phase D · D-1）
 *
 * 【只读、只提示】给定一条「设定变更」行（旧称 → 新称、生效起始章、关联设定条目）
 * 与 `findMentions` 扫出的章节命中，按生效章切两段：
 *   · **已写章节**：生效章**之前**就出现新称的章 —— 疑似前文与设定冲突，提示作者核对；
 *   · **待写章节**：生效章**起**仍在用旧称的章 —— 需在正文里替换 / 补过渡；
 *   · **影响条目**：关联设定条目里引用了旧称的行（只扫被关联的条目，不扫全书）。
 * 全部结论仅展示：不落库、不改正文、不合并实体、不自动替换（规划红线）。
 *
 * 【章序】章节由调用方按「卷序 + 章序」排好传入（本模块按数组下标比较，不按章名/数字字符串）；
 * `findMentions` 的命中按 `chapterId` 回查下标，未知章排在最后。
 *
 * 【边界】纯函数：不读 db、不碰 React；输入数据由面板读取后传入（读失败由面板报错误态，
 * 不把「读不到」当成「没有影响」）。
 */
import type { MentionHit } from '@/lib/search/mentions'
import { isInternalFieldKey } from '@/lib/world/worldSets'

/** 章序表项（调用方按叙事序排好） */
export interface ImpactChapterRef {
  id: string
  title: string
  volumeId: string
  volumeTitle: string
  /** 卷序（仅展示/排序参考；数组本身已是最终顺序） */
  volumeOrder: number
  order: number
}

/** 一行关联设定条目的输入（由面板从全表行里预取，纯函数只做匹配） */
export interface ImpactRowInput {
  tabId: string
  tabName: string
  rowId: string
  /** 该行在所属表里的展示名（如 displayCol 值 / 卡名） */
  rowName: string
  data: Record<string, string>
}

/** 章节侧的一条影响结果（由 MentionHit 派生，附带 inContent：仅标题/摘要命中时为 false） */
export interface ImpactHitView {
  chapterId: string
  chapterTitle: string
  volumeTitle: string
  hits: number
  matchedTerms: string[]
  snippet: string
  /** 命中的片段是否落在正文里（false = 只在章名/摘要命中，正文未出现） */
  inContent: boolean
  contentOffset?: number
  matchLength?: number
  revision?: string
}

export interface ImpactEntryMatch {
  field: string
  snippet: string
  terms: string[]
}

export interface ImpactEntryRef {
  tabId: string
  tabName: string
  rowId: string
  rowName: string
  matches: ImpactEntryMatch[]
  hits: number
}

export interface ChangelogImpactInput {
  oldTerm: string
  oldAliases?: string[]
  newTerm: string
  newAliases?: string[]
  /** 生效起始章（文本：章号 / 「第N章」/ 章名；空 = 全书立即生效） */
  effectiveChapter?: string
  /** 叙事序章表 */
  chapters: readonly ImpactChapterRef[]
  oldHits: readonly MentionHit[]
  newHits: readonly MentionHit[]
  /** 关联设定条目（已拆分好的条目名或「表名:名称」） */
  entryNames?: readonly string[]
  /** 全表行的极简投影（用于扫描关联条目是否引用旧称） */
  rows?: readonly ImpactRowInput[]
  /** 本次会话临时忽略的短语（避免常用词误报；不持久化） */
  ignoredTerms?: readonly string[]
  /** 来自「设定变更」表自身的行 id（扫描影响条目时跳过自己） */
  excludeRowIds?: readonly string[]
  /** 章节正文映射（传入时，忽略部分称法后会基于剩余称法重算 hits 与 snippet） */
  chapterTexts?: Readonly<Record<string, string>>
}

export interface EffectiveChapterResolution {
  /** 生效章在章表里的下标（0 起）；bookWide 时为 0 */
  index: number
  chapter?: ImpactChapterRef
  bookWide: boolean
  /** 写了生效章但对不上章表时的提示（按全书生效兜底） */
  warning?: string
}

export interface ChangelogImpactReport {
  oldTerm: string
  newTerm: string
  effective: EffectiveChapterResolution
  /** 生效章之前出现新称（疑似前文冲突） */
  before: ImpactHitView[]
  /** 生效章起仍用旧称（待改） */
  after: ImpactHitView[]
  /** 关联设定条目中引用旧称的行 */
  entryRefs: ImpactEntryRef[]
  /** 关联了但找不到对应设定条目的名字 */
  unmatchedEntries: string[]
  ignoredTerms: string[]
}

/** 把「旧称/新称」输入拆成主名称 + 别称（顿号 / 逗号 / 分号分隔，首项为主名称） */
export function parseTermList(text: string): { name: string; aliases: string[] } {
  const parts = String(text ?? '')
    .split(/[、,，;；\n]/)
    .map(s => s.trim())
    .filter(Boolean)
  if (!parts.length) return { name: '', aliases: [] }
  const seen = new Set<string>([parts[0].toLowerCase()])
  const aliases: string[] = []
  for (const p of parts.slice(1)) {
    const k = p.toLowerCase()
    if (seen.has(k) || p === parts[0]) continue
    seen.add(k)
    aliases.push(p)
  }
  return { name: parts[0], aliases }
}

/** 解析生效起始章：空 ⇒ 全书立即生效；支持章号（12 / 第12章 / 12章）与章名 */
export function resolveEffectiveChapter(
  ref: string | undefined,
  chapters: readonly ImpactChapterRef[],
): EffectiveChapterResolution {
  const text = String(ref ?? '').trim()
  if (!text) return { index: 0, bookWide: true }
  // 精确章名优先：标题本身含数字（如「2049年的雪」）时不能被当成「第 2049 章」
  const exact = chapters.findIndex(c => c.title.trim() === text)
  if (exact >= 0) return { index: exact, chapter: chapters[exact], bookWide: false }
  const digit = text.match(/(\d+)/)
  if (digit) {
    const n = Number(digit[1])
    if (Number.isFinite(n) && n >= 1 && n <= chapters.length) {
      const idx = n - 1
      return { index: idx, chapter: chapters[idx], bookWide: false }
    }
  }
  const partial = text.length >= 2 ? chapters.findIndex(c => c.title.includes(text)) : -1
  if (partial >= 0) return { index: partial, chapter: chapters[partial], bookWide: false }
  return {
    index: 0,
    bookWide: true,
    warning: `生效起始章「${text}」在章节表里找不到，已按「全书立即生效」处理`,
  }
}

function makeSnippet(text: string, pos: number, len: number): string {
  const pad = 20
  const start = Math.max(0, pos - pad)
  const end = Math.min(text.length, pos + len + pad)
  return (start > 0 ? '…' : '') + text.slice(start, end).replace(/\s+/g, ' ') + (end < text.length ? '…' : '')
}

function collectTerms(oldTerm: string, aliases: readonly string[]): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const t of [oldTerm, ...aliases]) {
    const v = String(t ?? '').trim()
    if (!v) continue
    const k = v.toLowerCase()
    if (seen.has(k)) continue
    seen.add(k)
    out.push(v)
  }
  return out
}

/** 在一条命中上应用「忽略短语」：返回过滤后的称法；全被忽略则返回空（该命中跳过） */
function applyIgnoredHit(
  hit: MentionHit,
  ignored: ReadonlySet<string>,
  chapterTexts?: Readonly<Record<string, string>>,
): MentionHit | null {
  if (!ignored.size) return hit
  const matched = hit.matchedTerms.filter(t => !ignored.has(t.toLowerCase()))
  if (!matched.length) return null
  if (matched.length === hit.matchedTerms.length) return hit
  const content = chapterTexts?.[hit.chapterId]
  if (typeof content !== 'string') return { ...hit, matchedTerms: matched }
  const lower = content.toLowerCase()
  let total = 0
  let firstPos = -1
  let firstLen = 0
  for (const term of matched) {
    const low = term.toLowerCase()
    if (!low) continue
    let idx = lower.indexOf(low)
    while (idx >= 0) {
      total++
      if (firstPos < 0 || idx < firstPos) { firstPos = idx; firstLen = term.length }
      idx = lower.indexOf(low, idx + low.length)
    }
  }
  if (total <= 0) {
    return {
      ...hit,
      matchedTerms: matched,
      hits: 1,
      contentOffset: undefined,
      matchLength: undefined,
    }
  }
  const pad = 30
  const start = Math.max(0, firstPos - pad)
  const end = Math.min(content.length, firstPos + firstLen + pad)
  const snippet = (start > 0 ? '…' : '') + content.slice(start, end).replace(/\n/g, ' ') + (end < content.length ? '…' : '')
  return {
    ...hit,
    matchedTerms: matched,
    hits: total,
    firstSnippet: snippet,
    contentOffset: firstPos,
    matchLength: firstLen,
  }
}

function toHitView(hit: MentionHit): ImpactHitView {
  return {
    chapterId: hit.chapterId,
    chapterTitle: hit.chapterTitle,
    volumeTitle: hit.volumeTitle,
    hits: hit.hits,
    matchedTerms: [...hit.matchedTerms],
    snippet: hit.firstSnippet,
    inContent: hit.contentOffset !== undefined,
    ...(hit.contentOffset !== undefined ? {
      contentOffset: hit.contentOffset,
      ...(hit.matchLength !== undefined ? { matchLength: hit.matchLength } : {}),
    } : {}),
    ...(hit.revision ? { revision: hit.revision } : {}),
  }
}

function entrySpecOf(raw: string): { tabName?: string; name: string } {
  const text = raw.trim()
  const m = text.match(/^(.+?)[:：](.+)$/)
  if (m && m[1].trim() && m[2].trim()) return { tabName: m[1].trim(), name: m[2].trim() }
  return { name: text }
}

function scanRowsForTerm(
  rows: readonly ImpactRowInput[],
  terms: readonly string[],
  excludeRowIds: ReadonlySet<string>,
): Map<string, { row: ImpactRowInput; matches: ImpactEntryMatch[]; hits: number }> {
  const out = new Map<string, { row: ImpactRowInput; matches: ImpactEntryMatch[]; hits: number }>()
  if (!terms.length) return out
  const lowered = terms.map(t => ({ raw: t, low: t.toLowerCase() }))
  for (const row of rows) {
    if (excludeRowIds.has(row.rowId)) continue
    for (const [field, value] of Object.entries(row.data ?? {})) {
      if (isInternalFieldKey(field)) continue
      const text = String(value ?? '')
      if (!text) continue
      const low = text.toLowerCase()
      const matchedTerms: string[] = []
      let hits = 0
      let firstPos = -1
      let firstLen = 0
      for (const t of lowered) {
        let idx = low.indexOf(t.low)
        while (idx >= 0) {
          hits++
          if (!matchedTerms.includes(t.raw)) matchedTerms.push(t.raw)
          if (firstPos < 0 || idx < firstPos) { firstPos = idx; firstLen = t.raw.length }
          idx = low.indexOf(t.low, idx + t.low.length)
        }
      }
      if (!hits) continue
      // 行内多个字段命中同一行：并为一条 ref（按 rowId 聚合），每字段一条 match
      const key = row.rowId
      const cur = out.get(key) ?? { row, matches: [], hits: 0 }
      cur.matches.push({ field, snippet: makeSnippet(text, firstPos, firstLen), terms: matchedTerms })
      cur.hits += hits
      out.set(key, cur)
    }
  }
  return out
}

function findEntryRows(
  spec: { tabName?: string; name: string },
  rows: readonly ImpactRowInput[],
  excludeRowIds: ReadonlySet<string>,
): ImpactRowInput[] {
  const name = spec.name.trim()
  if (!name) return []
  const pool = rows.filter(r => !excludeRowIds.has(r.rowId)
    && (!spec.tabName || r.tabName === spec.tabName || r.tabId === spec.tabName))
  const exact = pool.filter(r => r.rowName.trim() === name)
  if (exact.length) return exact
  // 非精确：允许条目名是行名的一部分（作者常只写半截名）；长名才做包含匹配，避免单字误抓
  if (name.length < 2) return []
  return pool.filter(r => r.rowName.includes(name))
}

/**
 * 生成影响面报告（纯函数）。
 * 顺序：章节按传入章表顺序；同一章内保持 findMentions 的原顺序。
 */
export function buildChangelogImpact(input: ChangelogImpactInput): ChangelogImpactReport {
  const chapters = input.chapters
  const ignoredTerms = (input.ignoredTerms ?? []).map(t => t.trim()).filter(Boolean)
  const ignored = new Set(ignoredTerms.map(t => t.toLowerCase()))
  const indexOf = new Map(chapters.map((c, i) => [c.id, i]))
  const orderOf = (hit: MentionHit) => indexOf.get(hit.chapterId) ?? chapters.length

  const effective = resolveEffectiveChapter(input.effectiveChapter, chapters)

  const filterAndSort = (hits: readonly MentionHit[], keep: (idx: number) => boolean): ImpactHitView[] => {
    const out: { idx: number; order: number; view: ImpactHitView }[] = []
    hits.forEach((hit, i) => {
      const filtered = applyIgnoredHit(hit, ignored, input.chapterTexts)
      if (!filtered) return
      const idx = orderOf(filtered)
      if (!keep(idx)) return
      out.push({ idx, order: i, view: toHitView(filtered) })
    })
    out.sort((a, b) => (a.idx - b.idx) || (a.order - b.order))
    return out.map(x => x.view)
  }

  const before = filterAndSort(input.newHits, idx => idx < effective.index)
  const after = filterAndSort(input.oldHits, idx => idx >= effective.index)

  // 关联设定条目 → 先定位目标行，再仅对命中目标行扫描旧称（跳过已忽略称法，避免全表扫描）
  const entryNames = (input.entryNames ?? []).map(s => s.trim()).filter(Boolean)
  const excludeRowIds = new Set(input.excludeRowIds ?? [])
  const rows = input.rows ?? []
  const oldTerms = collectTerms(input.oldTerm, input.oldAliases ?? []).filter(t => !ignored.has(t.toLowerCase()))
  const entryRefs: ImpactEntryRef[] = []
  const unmatchedEntries: string[] = []
  if (entryNames.length && rows.length && oldTerms.length) {
    const targetRows: ImpactRowInput[] = []
    const seenRow = new Set<string>()
    for (const rawEntry of entryNames) {
      const spec = entrySpecOf(rawEntry)
      const targets = findEntryRows(spec, rows, excludeRowIds)
      if (!targets.length) { unmatchedEntries.push(rawEntry); continue }
      for (const row of targets) {
        if (seenRow.has(row.rowId)) continue
        seenRow.add(row.rowId)
        targetRows.push(row)
      }
    }
    if (targetRows.length) {
      const scanned = scanRowsForTerm(targetRows, oldTerms, excludeRowIds)
      for (const row of targetRows) {
        const hit = scanned.get(row.rowId)
        if (!hit) continue
        entryRefs.push({
          tabId: row.tabId,
          tabName: row.tabName,
          rowId: row.rowId,
          rowName: row.rowName,
          matches: hit.matches,
          hits: hit.hits,
        })
      }
    }
  }

  return {
    oldTerm: input.oldTerm.trim(),
    newTerm: input.newTerm.trim(),
    effective,
    before,
    after,
    entryRefs,
    unmatchedEntries,
    ignoredTerms,
  }
}

/** 报告概要计数（界面标题 / 测试用） */
export function impactCounts(report: ChangelogImpactReport): { before: number; after: number; entries: number } {
  return { before: report.before.length, after: report.after.length, entries: report.entryRefs.length }
}
