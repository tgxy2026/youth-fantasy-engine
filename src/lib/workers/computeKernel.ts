/**
 * Web Worker / Node 共享纯计算内核（零 DB / 零 DOM / 零 React 依赖）。
 *
 * 将全文检索建索引与打分、语义切块与哈希比对、余弦批量评分、数据体检表扫、
 * 大文本导出拼装与世界包指纹计算集中到单一真源，避免主线程卡顿与多份重复实现。
 */
import { forEachToken, tokenize } from '@/lib/editor/tokenize'
import { chunkChapter, hashOf, type Chunk } from '@/lib/semantic/chunk'
import { chapterSeqMap, orphanChapters } from '@/lib/outline/chapterSeq'
import type { AuditIssue, AuditLocation } from '@/lib/audit/audit'
import type { VecKind } from '@/lib/semantic/store'
import { splitNovelText, type SplitResult } from '@/lib/bookbreak/split'
import type { Chapter, Volume } from '@/lib/types'
import {
  runEditorScanRefs,
  runEditorProseTelemetry,
  type EditorScanRefsInput,
  type EditorProseTelemetryInput,
} from '@/lib/workers/editorCompute'
import type { RefRangeScanResult } from '@/lib/editor/decorations'
import type { ProseTelemetryResult } from '@/lib/editor/proseTelemetry'

// ============ 1. 全文检索建索引与查询 ============

export interface KernelSearchDoc {
  id: string
  type: 'chapter' | 'character' | 'setting'
  title: string
  body: string
  tabId?: string
  chapterId?: string
  source?: string
  contentStart?: number
  contentRevision?: string
}

export interface KernelSearchResult extends KernelSearchDoc {
  score: number
  snippet: string
  matchAt?: number
  matchLength?: number
  hitIndex?: number
  hitCount?: number
}

export interface SearchIndexData {
  docs: KernelSearchDoc[]
  /** 紧凑倒排表：[docIdx, tf, docIdx, tf, ...]（docIdx 单调递增，免除嵌套 Map 开销） */
  inv: Map<string, number[]>
  /** 按文档下标直访的标题词集 */
  titleTok: Set<string>[]
}

const MAX_HITS_PER_CHAPTER = 3
const HAS_ASCII_LETTER = /[a-zA-Z]/

/**
 * 找第一个命中位置（整段短语优先，找不到再退到任一二元组）。
 */
function firstMatchPos(body: string, query: string): number {
  const trimmed = query.trim()
  if (!trimmed) return -1
  const hasAscii = HAS_ASCII_LETTER.test(trimmed)
  const ql = hasAscii ? trimmed.toLowerCase() : trimmed
  const hay = hasAscii ? body.toLowerCase() : body
  const exact = hay.indexOf(ql)
  if (exact >= 0) return exact
  let pos = -1
  const runs = ql.match(/[㐀-䶿ㆠ-㏿一-鿿豈-﫿]+/g)
  if (runs) {
    for (const run of runs) {
      for (let i = 0; i + 1 < run.length; i++) {
        const p = hay.indexOf(run[i] + run[i + 1])
        if (p >= 0 && (pos < 0 || p < pos)) pos = p
      }
    }
  }
  return pos
}

/** 从命中位置截取带上下文的摘要 */
export function makeSearchSnippet(body: string, query: string, pos = firstMatchPos(body, query)): string {
  if (!body) return ''
  if (pos < 0) return body.slice(0, 60) + (body.length > 60 ? '…' : '')
  const start = Math.max(0, pos - 30)
  const end = Math.min(body.length, pos + 60)
  return (start > 0 ? '…' : '') + body.slice(start, end).replace(/\n/g, ' ') + (end < body.length ? '…' : '')
}

/** 章节文档里整段短语出现的全部位置，并换算成正文坐标 */
export function computeChapterHitOffsets(doc: KernelSearchDoc, query: string): number[] {
  const trimmed = query.trim()
  if (!trimmed || doc.type !== 'chapter' || doc.contentStart == null) return []
  const hasAscii = HAS_ASCII_LETTER.test(trimmed)
  const ql = hasAscii ? trimmed.toLowerCase() : trimmed
  const hay = hasAscii ? doc.body.toLowerCase() : doc.body
  const out: number[] = []
  for (let at = hay.indexOf(ql); at >= 0 && out.length < MAX_HITS_PER_CHAPTER; at = hay.indexOf(ql, at + ql.length)) {
    const inContent = at - doc.contentStart
    if (inContent >= 0) out.push(inContent)
  }
  return out
}

export function buildSearchIndexData(docs: KernelSearchDoc[]): SearchIndexData {
  const inv = new Map<string, number[]>()
  const titleTok: Set<string>[] = new Array(docs.length)
  for (let i = 0; i < docs.length; i++) {
    const d = docs[i]
    const tSet = new Set<string>()
    forEachToken(d.title, t => { tSet.add(t) })
    titleTok[i] = tSet
    forEachToken(d.body, t => {
      const arr = inv.get(t)
      if (!arr) {
        inv.set(t, [i, 1])
      } else if (arr[arr.length - 2] === i) {
        arr[arr.length - 1]++
      } else {
        arr.push(i, 1)
      }
    })
  }
  return { docs, inv, titleTok }
}

export function querySearchIndexData(index: SearchIndexData, raw: string, limit = 60): KernelSearchResult[] {
  const q = raw.trim()
  if (!q) return []
  const qTok = tokenize(q)
  if (qTok.length === 0) return []
  const docCount = index.docs.length
  const scores = new Int32Array(docCount)
  const touched: number[] = []
  for (let ti = 0; ti < qTok.length; ti++) {
    const t = qTok[ti]
    const postings = index.inv.get(t)
    if (!postings) continue
    for (let p = 0; p < postings.length; p += 2) {
      const i = postings[p]
      const tf = postings[p + 1]
      const prev = scores[i]
      if (prev === 0) touched.push(i)
      const bonus = index.titleTok[i].has(t) ? 5 : 0
      scores[i] = prev + tf + bonus
    }
  }
  // 先按得分降序排序候选文档，仅对前 limit 条计算正文偏移与摘要（百章长书避免全量 toLowerCase/切片开销）
  touched.sort((a, b) => scores[b] - scores[a])
  const out: KernelSearchResult[] = []
  for (let k = 0; k < touched.length; k++) {
    if (out.length >= limit) break
    const i = touched[k]
    const score = scores[i]
    const d = index.docs[i]
    const hits = computeChapterHitOffsets(d, q)
    if (hits.length > 1) {
      for (let n = 0; n < hits.length && out.length < limit; n++) {
        const at = hits[n]
        out.push({
          ...d, id: `${d.id}#${n + 1}`, score,
          snippet: makeSearchSnippet(d.body, q, d.contentStart! + at),
          matchAt: at, matchLength: q.length, hitIndex: n + 1, hitCount: hits.length,
        })
      }
      continue
    }
    out.push({
      ...d,
      score,
      snippet: hits.length === 1 ? makeSearchSnippet(d.body, q, d.contentStart! + hits[0]) : makeSearchSnippet(d.body, q),
      ...(hits.length === 1 ? { matchAt: hits[0], matchLength: q.length } : {}),
    })
  }
  return out
}

// ============ 2. 语义切块与余弦评分 ============

export interface SemanticDocLite {
  kind: VecKind
  refId: string
  title: string
  text: string
  secret: boolean
  basis?: {
    v: 1
    tabId: string
    templateDigest: string
    category: string
    headDigest?: string
    fields: { id: string; key: string; digest: string; label?: string }[]
  }
}

export interface PrepareChunksInput {
  docs: SemanticDocLite[]
  oldHashes: [string, string][]
  full: boolean
}

export interface PrepareChunksResult {
  pending: { doc: SemanticDocLite; chunks: Chunk[] }[]
  skipped: number
  liveRefs: string[]
}

function groupOldHashes(entries: [string, string][]): Map<string, string[]> {
  const grouped = new Map<string, string[]>()
  for (const [k, h] of entries) {
    const sep = k.lastIndexOf('::')
    if (sep <= 0) continue
    const n = Number(k.slice(sep + 2))
    if (!Number.isInteger(n) || n < 0) continue
    const docKey = k.slice(0, sep)
    let list = grouped.get(docKey)
    if (!list) { list = []; grouped.set(docKey, list) }
    list[n] = h
  }
  return grouped
}

export function prepareSemanticChunks(input: PrepareChunksInput): PrepareChunksResult {
  const oldByDoc = input.full ? null : groupOldHashes(input.oldHashes)
  const pending: { doc: SemanticDocLite; chunks: Chunk[] }[] = []
  const liveRefs: string[] = []
  let skipped = 0
  for (const doc of input.docs) {
    const chunks = chunkChapter(doc.text)
    if (chunks.length === 0) continue
    const docKey = `${doc.kind}::${doc.refId}`
    liveRefs.push(docKey)
    if (oldByDoc) {
      const old = oldByDoc.get(docKey) ?? []
      let same = old.length === chunks.length
      if (same) {
        for (let i = 0; i < chunks.length; i++) {
          if (old[i] !== hashOf(chunks[i].text)) { same = false; break }
        }
      }
      if (same) {
        skipped += chunks.length
        continue
      }
    }
    pending.push({ doc, chunks })
  }
  return { pending, skipped, liveRefs }
}

export interface ScoreVectorsInput {
  queryVec: number[]
  items: { idx: number; vec: ArrayBuffer }[]
  minScore: number
}

function prepareQueryVec(queryVec: number[]): { qv: Float32Array; invNormA: number } | null {
  const qv = Float32Array.from(queryVec)
  let na = 0
  for (let i = 0; i < qv.length; i++) na += qv[i] * qv[i]
  if (na === 0) return null
  return { qv, invNormA: 1 / Math.sqrt(na) }
}

function cosineScoreVec(qv: Float32Array, invNormA: number, b: Float32Array): number {
  const n = Math.min(qv.length, b.length)
  if (n === 0) return -Infinity
  let dot = 0
  let nb = 0
  for (let i = 0; i < n; i++) {
    const bv = b[i]
    dot += qv[i] * bv
    nb += bv * bv
  }
  if (nb === 0) return -Infinity
  return (dot * invNormA) / Math.sqrt(nb)
}

export function scoreRecallVectorsKernel(input: ScoreVectorsInput): { idx: number; score: number }[] {
  const q = prepareQueryVec(input.queryVec)
  if (!q) return []
  const out: { idx: number; score: number }[] = []
  for (const item of input.items) {
    try {
      const score = cosineScoreVec(q.qv, q.invNormA, new Float32Array(item.vec))
      if (score >= input.minScore) out.push({ idx: item.idx, score })
    } catch {
      /* 跳过损坏向量行 */
    }
  }
  return out
}

interface ScoreVectorsCachedInput {
  cacheKey: string
  queryVec: number[]
  minScore: number
  /** 在缓存向量表中的行号 */
  indices: number[]
  /** 仅首次（或缓存失效）时携带：行号 → 独立副本的向量 buffer */
  rows?: { idx: number; vec: ArrayBuffer }[]
}

interface ScoreVectorsCachedResult {
  hits: { idx: number; score: number }[]
  cacheMiss: boolean
}

const VECTOR_SESSION_LIMIT = 3

/** Worker（或直调调度器）会话内的向量表缓存；按 (projectId, cacheVersion) 复用。 */
function scoreRecallVectorsCached(
  input: ScoreVectorsCachedInput,
  sessions: Map<string, Float32Array[]>,
): ScoreVectorsCachedResult {
  let table = sessions.get(input.cacheKey)
  if (input.rows) {
    // 任一 buffer 已 detach（byteLength=0）都视为不可用：宁可让主线程重发独立副本
    if (input.rows.some(r => !r.vec || r.vec.byteLength === 0)) {
      sessions.delete(input.cacheKey)
      return { hits: [], cacheMiss: true }
    }
    const next: Float32Array[] = []
    for (const r of input.rows) next[r.idx] = new Float32Array(r.vec)
    table = next
    sessions.delete(input.cacheKey)
    sessions.set(input.cacheKey, table)
    while (sessions.size > VECTOR_SESSION_LIMIT) {
      const oldest = sessions.keys().next().value
      if (oldest === undefined) break
      sessions.delete(oldest)
    }
  }
  if (!table) return { hits: [], cacheMiss: true }
  if (input.indices.some(idx => idx < 0 || idx >= table!.length || !table![idx])) {
    return { hits: [], cacheMiss: true }
  }
  const q = prepareQueryVec(input.queryVec)
  if (!q) return { hits: [], cacheMiss: false }
  const hits: { idx: number; score: number }[] = []
  for (let k = 0; k < input.indices.length; k++) {
    const idx = input.indices[k]
    const score = cosineScoreVec(q.qv, q.invNormA, table[idx])
    if (score >= input.minScore) hits.push({ idx, score })
  }
  return { hits, cacheMiss: false }
}

// ============ 3. 数据体检表格确定性扫描 ============

const PREFIX_TAB: Record<string, string> = {
  N: 'nations', G: 'geography', R: 'races', I: 'items', H: 'history',
  T: 'terms', F: 'foreshadow', LINE: 'subplots', S: 'secrets',
  C: 'changelog', IDEA: 'ideas', MAP: 'geomaps',
}
const CODE_RE = /^(N|G|R|I|H|T|F|LINE|S|C|IDEA|MAP)\d/i

export interface HealthTabColSpec {
  name: string
  type?: string
  refTab?: string
  refCol?: string
}

export interface HealthTabSpec {
  id: string
  name: string
  displayCol?: string
  columns: HealthTabColSpec[]
}

export interface HealthScanInput {
  tableTabs: HealthTabSpec[]
  rowsByTab: [string, { id: string; data: Record<string, string> }[]][]
}

export type HealthIssueDraft = Omit<AuditIssue, 'id'>

export function scanTableHealthKernel(input: HealthScanInput): HealthIssueDraft[] {
  const issues: HealthIssueDraft[] = []
  const tabNameById = new Map(input.tableTabs.map(t => [t.id, t.name]))
  const cache = new Map(input.rowsByTab)
  const push = (severity: AuditIssue['severity'], category: string, title: string, detail: string, location?: AuditLocation) => {
    issues.push({ severity, category, title, detail, location })
  }

  const refCache = new Map<string, Set<string>>()
  const refValues = (tabId: string, col: string) => {
    const key = `${tabId}\0${col}`
    let set = refCache.get(key)
    if (!set) {
      set = new Set<string>()
      for (const r of cache.get(tabId) ?? []) {
        const v = (r.data[col] || '').trim()
        if (v) set.add(v)
      }
      refCache.set(key, set)
    }
    return set
  }

  const codeIndex = new Map<string, Set<string>>()
  for (const t of input.tableTabs) {
    if (!t.columns.some(c => c.name === '编号')) continue
    const set = new Set<string>()
    for (const r of cache.get(t.id) ?? []) {
      const v = (r.data['编号'] || '').trim().toUpperCase()
      if (v) set.add(v)
    }
    codeIndex.set(t.id, set)
  }

  for (const t of input.tableTabs) {
    const rows = cache.get(t.id) ?? []
    const cols = t.columns
    const displayCol = t.displayCol

    for (const col of cols) {
      if (col.type !== 'tableRef' || !col.refTab || !col.refCol) continue
      const allowed = refValues(col.refTab, col.refCol)
      const selfRef = col.refTab === t.id
      const refName = selfRef ? t.name : (tabNameById.get(col.refTab) ?? col.refTab)
      for (const row of rows) {
        const v = (row.data[col.name] || '').trim()
        if (!v || allowed.has(v)) continue
        push(
          'error',
          selfRef ? '孤儿项' : '悬空引用',
          selfRef ? `「${col.name}」指向不存在的父级` : `「${col.name}」引用悬空`,
          `《${t.name}》·「${row.data[displayCol ?? ''] || '(无名称)'}」的「${col.name}」=「${v}」，但在${selfRef ? '本表' : `《${refName}》`}的「${col.refCol}」中找不到对应值。多半是源条目被改名或删除后残留，建议改为正确值或清理该行。`,
          { kind: 'row', tabId: t.id, rowId: row.id, hint: col.name },
        )
      }
    }

    if (cols.some(c => c.name === '编号')) {
      const byCode = new Map<string, { name: string; rowId: string }[]>()
      for (const row of rows) {
        const v = (row.data['编号'] || '').trim()
        if (!v) continue
        let list = byCode.get(v)
        if (!list) { list = []; byCode.set(v, list) }
        list.push({ name: row.data[displayCol ?? ''] || row.id, rowId: row.id })
      }
      for (const [code, list] of byCode) {
        if (list.length <= 1) continue
        push(
          'error',
          '编号冲突',
          `编号「${code}」重复`,
          `《${t.name}》中有 ${list.length} 行使用了相同编号「${code}」：${list.map(l => l.name).join('、')}。编号应唯一，重复会导致跳转与引用错位。`,
          { kind: 'row', tabId: t.id, rowId: list[0].rowId, hint: '编号' },
        )
      }
    }

    if (displayCol) {
      for (const row of rows) {
        if ((row.data[displayCol] || '').trim()) continue
        push(
          'warn',
          '必填空',
          `「${displayCol}」为空`,
          `《${t.name}》有一行的主标识「${displayCol}」未填写，该行缺少名称，会影响检索、联动与跳转定位。`,
          { kind: 'row', tabId: t.id, rowId: row.id, hint: displayCol },
        )
      }
    }

    for (const col of cols) {
      if (col.name === '编号' || col.type === 'tableRef' || !col.name.includes('编号')) continue
      for (const row of rows) {
        const raw = (row.data[col.name] || '').trim()
        if (!raw) continue
        for (const token of raw.split(/[,，、;\s]+/)) {
          if (!token) continue
          const m = token.match(CODE_RE)
          if (!m) continue
          const target = PREFIX_TAB[(m[1] ?? '').toUpperCase()]
          if (!target) continue
          const set = codeIndex.get(target)
          if (set && !set.has(token.toUpperCase())) {
            push(
              'error',
              '悬空引用(编号)',
              `「${col.name}」指向不存在的编号`,
              `《${t.name}》·「${row.data[displayCol ?? ''] || '(无名称)'}」的「${col.name}」含编码「${token}」，但《${tabNameById.get(target) ?? target}》中没有该编号。多半是对应条目被删或编号改过。`,
              { kind: 'row', tabId: t.id, rowId: row.id, hint: col.name },
            )
          }
        }
      }
    }
  }
  return issues
}

// ============ 4. 大体量正文导出渲染 & 世界包指纹 ============

/** O(C) 按卷分组并按章序排好，消除导出三路径重复的 O(V×C) filter 扫描 */
function groupChaptersByVolume(chapters: Chapter[]): Map<string, Chapter[]> {
  const byVol = new Map<string, Chapter[]>()
  for (let i = 0; i < chapters.length; i++) {
    const ch = chapters[i]
    let arr = byVol.get(ch.volumeId)
    if (!arr) { arr = []; byVol.set(ch.volumeId, arr) }
    arr.push(ch)
  }
  for (const arr of byVol.values()) {
    if (arr.length > 1) arr.sort((a, b) => a.order - b.order)
  }
  return byVol
}

export function renderChaptersToTxt(chapters: Chapter[], volumes: Volume[]): string {
  const byVol = groupChaptersByVolume(chapters)
  const parts: string[] = []
  for (const vol of volumes) {
    const chs = byVol.get(vol.id)
    if (!chs || chs.length === 0) continue
    parts.push(`\n\n─────────────\n${vol.title}\n─────────────\n`)
    for (const ch of chs) parts.push(`\n${ch.title}\n\n${ch.content || '（本章暂无内容）'}\n`)
  }
  const orphan = orphanChapters(volumes, chapters)
  if (orphan.length > 0) {
    parts.push('\n\n─────────────\n未分卷章节\n─────────────\n')
    for (const ch of orphan) parts.push(`\n${ch.title}\n\n${ch.content || '（本章暂无内容）'}\n`)
  }
  return parts.join('').trim() + '\n'
}

function mdIndentSafe(line: string): string {
  const m = /^[ \t]+/.exec(line)
  if (!m) return line
  const raw = m[0]
  if (!raw.includes('\t') && raw.length < 4) return line
  const width = raw.replace(/\t/g, '    ').length
  return '　'.repeat(Math.floor(width / 2)) + ' '.repeat(width % 2) + line.slice(raw.length)
}

export function renderBookToMarkdown(
  projectName: string,
  volumes: Volume[],
  chapters: Chapter[],
  opts: { headingOffset?: 0 | 1 | 2 | 3; dedupeTitleAcrossVolume?: boolean } = {},
): string {
  const dedupe = opts.dedupeTitleAcrossVolume === true
  const off = Math.min(3, Math.max(0, opts.headingOffset ?? 0))
  const h = (level: number) => '#'.repeat(level + off)
  let converted = false
  const mdBody = (content: string): string =>
    (content || '（本章暂无内容）')
      .replace(/\n{3,}/g, '\n\n')
      .split('\n')
      .map(l => {
        const safe = mdIndentSafe(l)
        if (safe !== l) converted = true
        return safe
      })
      .join('\n')

  const byVol = groupChaptersByVolume(chapters)
  const parts = [`${h(1)} ${projectName}`, '']
  for (const vol of volumes) {
    const chs = byVol.get(vol.id)
    if (!chs || chs.length === 0) continue
    parts.push(`${h(2)} ${vol.title}`, '')
    for (const ch of chs) {
      // 4.1.0/4.1.5 合集：篇目与唯一小节同名时只保留篇目标题，避免导出标题重复
      const dup = dedupe && chs.length === 1 && (vol.title ?? '').trim() !== '' && (ch.title ?? '').trim() === (vol.title ?? '').trim()
      if (!dup) parts.push(`${h(3)} ${ch.title}`, '')
      parts.push(mdBody(ch.content), '')
    }
  }
  const orphan = orphanChapters(volumes, chapters)
  if (orphan.length) {
    parts.push(`${h(2)} 未分卷章节`, '')
    for (const ch of orphan) parts.push(`${h(3)} ${ch.title}`, '', mdBody(ch.content), '')
  }
  if (converted) {
    parts.splice(2, 0,
      '<!-- 本文件的正文行首缩进已转为全角空格：Markdown 会把「4 个半角空格 / Tab」渲染成代码块，'
      + '转换只为保住阅读版式。原始缩进请以 TXT、平台粘贴版或软件内正文为准。 -->',
      '')
  }
  return parts.join('\n')
}

export function splitExportParagraphs(text: string): string[] {
  return text
    .replace(/\r\n/g, '\n')
    .split(/\n+/)
    .map(s => s.replace(/[ \t\u3000]+$/, ''))
    .filter(s => s.trim() !== '')
}

export function renderBookToPlatformText(
  volumes: Volume[],
  chapters: Chapter[],
  opts: { chapterTitle?: 'as-is' | 'numbered' | 'none'; paragraphGap?: 'blank' | 'compact'; includeVolumeTitle?: boolean; dedupeTitleAcrossVolume?: boolean } = {},
): string {
  const title = opts.chapterTitle ?? 'as-is'
  const gap = opts.paragraphGap ?? 'blank'
  const withVolTitle = opts.includeVolumeTitle ?? true
  const dedupe = opts.dedupeTitleAcrossVolume === true
  const seqMap = title === 'numbered' ? chapterSeqMap(volumes, chapters) : null
  const titleLine = (ch: Chapter): string | null => {
    if (title === 'none') return null
    if (title === 'numbered') {
      const no = seqMap?.get(ch.id) ?? 0
      return no > 0 ? `第${no}章 ${ch.title}` : ch.title
    }
    return ch.title
  }
  const emitChapter = (parts: string[], ch: Chapter, skipTitle = false) => {
    const t = skipTitle ? null : titleLine(ch)
    if (t) parts.push(t, '')
    parts.push(splitExportParagraphs(ch.content).join(gap === 'compact' ? '\n' : '\n\n'), '')
  }
  const byVol = groupChaptersByVolume(chapters)
  const parts: string[] = []
  for (const vol of volumes) {
    const chs = byVol.get(vol.id)
    if (!chs || chs.length === 0) continue
    if (withVolTitle) parts.push(vol.title, '')
    for (const ch of chs) {
      const dup = dedupe && withVolTitle && chs.length === 1 && (vol.title ?? '').trim() !== '' && (ch.title ?? '').trim() === (vol.title ?? '').trim()
      emitChapter(parts, ch, dup)
    }
  }
  const orphan = orphanChapters(volumes, chapters)
  if (orphan.length) {
    if (withVolTitle) parts.push('未分卷章节', '')
    for (const ch of orphan) emitChapter(parts, ch)
  }
  return parts.join('\n')
}

function stableStringify(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v) ?? 'null'
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(',')}]`
  const o = v as Record<string, unknown>
  return `{${Object.keys(o).sort().map(k => `${JSON.stringify(k)}:${stableStringify(o[k])}`).join(',')}}`
}

export function stableWorldFingerprint(pack: { tables?: unknown[]; activeSubs?: Record<string, string[]> }): string {
  return hashOf(stableStringify({ tables: pack.tables ?? [], activeSubs: pack.activeSubs ?? {} }))
}

// ============ 任务调度器（Worker 与直调共用） ============

export interface ComputeTaskPayloads {
  'search:build': { sessionId: string; docs: KernelSearchDoc[] }
  'search:query': { sessionId: string; query: string; limit: number }
  'search:dispose': { sessionId: string }
  'semantic:prepareChunks': PrepareChunksInput
  'semantic:scoreVectors': ScoreVectorsInput
  'semantic:scoreVectorsCached': ScoreVectorsCachedInput
  'health:scanTables': HealthScanInput
  'export:renderBook': {
    format: 'txt' | 'md' | 'platform'
    projectName: string
    volumes: Volume[]
    chapters: Chapter[]
    headingOffset?: 0 | 1 | 2 | 3
    platformOpts?: { chapterTitle?: 'as-is' | 'numbered' | 'none'; paragraphGap?: 'blank' | 'compact'; includeVolumeTitle?: boolean; dedupeTitleAcrossVolume?: boolean }
    dedupeTitleAcrossVolume?: boolean
  }
  'world:fingerprint': { tables: unknown[]; activeSubs: Record<string, string[]> }
  'bookbreak:previewSplit': { raw: string; maxChunks?: number }
  'editor:scanRefs': EditorScanRefsInput
  'editor:proseTelemetry': EditorProseTelemetryInput
}

export interface ComputeTaskResults {
  'search:build': { docCount: number }
  'search:query': KernelSearchResult[]
  'search:dispose': boolean
  'semantic:prepareChunks': PrepareChunksResult
  'semantic:scoreVectors': { idx: number; score: number }[]
  'semantic:scoreVectorsCached': ScoreVectorsCachedResult
  'health:scanTables': HealthIssueDraft[]
  'export:renderBook': string
  'world:fingerprint': string
  'bookbreak:previewSplit': SplitResult
  'editor:scanRefs': RefRangeScanResult
  'editor:proseTelemetry': ProseTelemetryResult
}

export type ComputeTaskName = keyof ComputeTaskPayloads

export function createComputeDispatcher() {
  const searchSessions = new Map<string, SearchIndexData>()
  const vectorSessions = new Map<string, Float32Array[]>()

  return function executeTask<K extends ComputeTaskName>(
    task: K,
    payload: ComputeTaskPayloads[K],
  ): ComputeTaskResults[K] {
    switch (task) {
      case 'search:build': {
        const p = payload as ComputeTaskPayloads['search:build']
        searchSessions.set(p.sessionId, buildSearchIndexData(p.docs))
        return { docCount: p.docs.length } as ComputeTaskResults[K]
      }
      case 'search:query': {
        const p = payload as ComputeTaskPayloads['search:query']
        const index = searchSessions.get(p.sessionId)
        return (index ? querySearchIndexData(index, p.query, p.limit) : []) as ComputeTaskResults[K]
      }
      case 'search:dispose': {
        const p = payload as ComputeTaskPayloads['search:dispose']
        return searchSessions.delete(p.sessionId) as ComputeTaskResults[K]
      }
      case 'semantic:prepareChunks':
        return prepareSemanticChunks(payload as ComputeTaskPayloads['semantic:prepareChunks']) as ComputeTaskResults[K]
      case 'semantic:scoreVectors':
        return scoreRecallVectorsKernel(payload as ComputeTaskPayloads['semantic:scoreVectors']) as ComputeTaskResults[K]
      case 'semantic:scoreVectorsCached':
        return scoreRecallVectorsCached(payload as ComputeTaskPayloads['semantic:scoreVectorsCached'], vectorSessions) as ComputeTaskResults[K]
      case 'health:scanTables':
        return scanTableHealthKernel(payload as ComputeTaskPayloads['health:scanTables']) as ComputeTaskResults[K]
      case 'export:renderBook': {
        const p = payload as ComputeTaskPayloads['export:renderBook']
        if (p.format === 'txt') return renderChaptersToTxt(p.chapters, p.volumes) as ComputeTaskResults[K]
        if (p.format === 'md') return renderBookToMarkdown(p.projectName, p.volumes, p.chapters, { headingOffset: p.headingOffset, dedupeTitleAcrossVolume: p.dedupeTitleAcrossVolume }) as ComputeTaskResults[K]
        return renderBookToPlatformText(p.volumes, p.chapters, p.platformOpts) as ComputeTaskResults[K]
      }
      case 'world:fingerprint':
        return stableWorldFingerprint(payload as ComputeTaskPayloads['world:fingerprint']) as ComputeTaskResults[K]
      case 'bookbreak:previewSplit': {
        const p = payload as ComputeTaskPayloads['bookbreak:previewSplit']
        return splitNovelText(p.raw, { maxChunks: p.maxChunks }) as ComputeTaskResults[K]
      }
      case 'editor:scanRefs':
        return runEditorScanRefs(payload as ComputeTaskPayloads['editor:scanRefs']) as ComputeTaskResults[K]
      case 'editor:proseTelemetry':
        return runEditorProseTelemetry(payload as ComputeTaskPayloads['editor:proseTelemetry']) as ComputeTaskResults[K]
      default:
        throw new Error(`Unknown compute task: ${String(task)}`)
    }
  }
}
