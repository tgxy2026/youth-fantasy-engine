// ============ 语义检索 · FTS5 + 向量 RRF 混合召回（3.9.0 · Phase A1）============
//
// 为什么单独成文件、且不塞进 `recall.ts` / `inject.ts`：
//   `recall.ts` 已是纯向量/关键词两路的唯一实现；本模块只是**编排第三路（原生 FTS5）**并做
//   RRF（Reciprocal Rank Fusion）重排。它读实时库表做权限复核、读库名做查询词抽取 ——
//   与"向量余弦"是两件事，混进 recall.ts 会让那个文件同时承担 IO 与融合，违背既有边界。
//
// 🔴 依赖方向：`hybridRecall → {db, schema, secrecy, aliases, fieldRules, recall}`，
//    **绝不 import `ai/aiContext`**（否则 inject → hybridRecall → aiContext 成环）。
//
// 🔴 三条纪律：
//   1. **永不抛**：任何一步失败都静默降级（少一路召回，不影响主链路）。
//   2. **FTS 命中必须走实时校验分支**：`index.sqlite` 的 `fts_docs` 不带 `basis`，
//      直接丢进 `gate.fieldsStillValid` 会因为没有依据被全部误杀。这里改为**回读实时库表**，
//      逐条复核 D/S 级、`__` 内部草稿、字段权限与 tab 可见性后，才构造成 `RecallHit`。
//   3. **同源限流 / 焦点章排除 / 锚点白名单**与向量路共用同一口径（`takeByRefCap` 等）。

import * as db from '@/lib/db'
import { TABS, tabVisible } from '@/lib/schema'
import { isPrunedForAI, isSecretRow } from '@/lib/ai/secrecy'
import { readAliases } from '@/lib/settings/aliases'
import { loadFieldRules, type FieldRules } from '@/lib/semantic/fieldRules'
import { recallRelevant, keywordRecallRelevant, takeByRefCap, type RecallHit } from '@/lib/semantic/recall'
import type { EmbedConfig } from '@/lib/semantic/embed'
import type { FtsSearchHit } from '@/lib/storage/storeOps'
import type { CardRecord, Chapter, Project, TableRow } from '@/lib/types'

// ============ 查询词抽取（纯函数）============

/** 短关键词：2–8 字为主（已知专名允许略长到 12，避免漏掉长组织名） */
const TERM_MIN = 2
const TERM_MAX_NAME = 12
const TERM_MAX_SEG = 8
const MAX_TERMS = 12

export interface QueryTermInput {
  title?: string
  summary?: string
  /** 焦点章正文末尾（"此刻写到哪"的语感与出场实体都在这里） */
  tail?: string
  /** 已知角色 / 条目名（含别称）—— 命中它们是最精确的专名召回 */
  knownNames?: readonly string[]
}

/** 把一段文本按「非汉字」切开，返回连续的汉字片段 */
function splitCjkRuns(s: string): string[] {
  return s
    .split(/[^\u4e00-\u9fa5]+/)
    .map(x => x.trim())
    .filter(Boolean)
}

/**
 * 从焦点章提取用于 FTS5 的**短关键词串**。
 *
 * 🔴 为什么不能把整段 900 字正文直接丢进 FTS5 `trigram`：`trigram` 分词器按 3 字滑窗建索引，
 *    一段自然语言查询几乎不可能整段命中（等于 0 命中）；而 < 3 字虽会退回 `instr`，却需要**精确子串**。
 *    真正有效的是「已知专名 + 标题里的实词」这种短串。
 *
 * 口径（**纯函数**，好单测）：
 *   1. 已知角色 / 条目名里**在焦点文本中出现**的 —— 最优先（真正的专有名词）；
 *   2. 焦点章标题按标点切出来的 2–8 字片段 —— 标题就是本章主题；
 *   3. 摘要 / 末尾正文里的专名识别**靠第 1 步**完成（对整段自然语言做 n-gram 只会引入噪声）。
 * 去重保序，封顶 `MAX_TERMS`。
 */
export function extractQueryTerms(input: QueryTermInput): string[] {
  const text = [input.title ?? '', input.summary ?? '', input.tail ?? ''].join('\n')
  const out: string[] = []
  const seen = new Set<string>()
  const push = (raw: string, maxLen: number) => {
    const t = raw.trim()
    if (!t) return
    const len = Array.from(t).length
    if (len < TERM_MIN || len > maxLen) return
    if (seen.has(t)) return
    seen.add(t)
    out.push(t)
  }

  for (const n of input.knownNames ?? []) {
    if (out.length >= MAX_TERMS) break
    const name = n.trim()
    if (!name) continue
    if (text.includes(name)) push(name, TERM_MAX_NAME)
  }
  for (const seg of splitCjkRuns(input.title ?? '')) {
    if (out.length >= MAX_TERMS) break
    push(seg, TERM_MAX_SEG)
  }
  return out
}

// ============ 已知专名收集 ============

const NAME_CARD_TABS = ['char-main', 'char-secondary', 'char-npc'] as const
const NAME_TABLE_TABS = ['terms', 'nations', 'items', 'races', 'geography'] as const
const TABS_BY_ID = new Map(TABS.map(t => [t.id, t]))

type RowLoader = {
  cards?: (pid: string, tabId: string) => Promise<CardRecord[]>
  tables?: (pid: string, tabId: string) => Promise<TableRow[]>
}

/**
 * 收集项目内已知的角色 / 条目名（含别称），供查询词抽取把专名"点出来"。
 * 🔴 D 级（终结 / 弃用）不进名单 —— 与 `loadCharacterNames` 同口径，别让已弃用的人物再被召回。
 */
export async function gatherKnownNames(projectId: string, loaders: RowLoader = {}): Promise<string[]> {
  const loadCards = loaders.cards ?? db.getCardRecordsFor
  const loadTables = loaders.tables ?? db.getTableRowsFor
  const [cardLists, tableLists] = await Promise.all([
    Promise.all(NAME_CARD_TABS.map(tabId => loadCards(projectId, tabId).catch((): CardRecord[] => []))),
    Promise.all(NAME_TABLE_TABS.map(tabId => loadTables(projectId, tabId).catch((): TableRow[] => []))),
  ])
  const out = new Set<string>()
  for (let i = 0; i < NAME_CARD_TABS.length; i++) {
    const tabId = NAME_CARD_TABS[i]
    for (const row of cardLists[i]) {
      if (isPrunedForAI(row.data)) continue
      if (row.name?.trim()) out.add(row.name.trim())
      for (const a of readAliases(tabId, row.data)) out.add(a)
    }
  }
  for (let i = 0; i < NAME_TABLE_TABS.length; i++) {
    const tabId = NAME_TABLE_TABS[i]
    for (const row of tableLists[i]) {
      if (isPrunedForAI(row.data)) continue
      const name = String(row.data?.['名称'] ?? '').trim()
      if (name) out.add(name)
      for (const a of readAliases(tabId, row.data)) out.add(a)
    }
  }
  return [...out]
}

// ============ RRF 融合（纯函数）============

export interface RankedList {
  hits: RecallHit[]
  weight: number
}

/** 命中身份键（跨路去重用）：同一来源同一块只算一条，分数相加 */
export function hitKey(h: RecallHit): string {
  return `${h.kind}::${h.refId}::${h.chunkIdx}`
}

/**
 * Reciprocal Rank Fusion：`score(d) = Σ_r weight_r / (k + rank_r(d))`。
 * 🔴 `rank` 从 1 起（与公式一致）；同分按 refId / chunkIdx 稳定排序，保证输出确定性。
 */
export function reciprocalRankFusion(lists: RankedList[], opts: { k?: number } = {}): RecallHit[] {
  const k = Math.max(1, opts.k ?? 60)
  const scoreByKey = new Map<string, number>()
  const firstByKey = new Map<string, RecallHit>()
  const order: string[] = []
  for (const list of lists) {
    list.hits.forEach((h, i) => {
      const key = hitKey(h)
      const add = list.weight / (k + (i + 1))
      if (!firstByKey.has(key)) {
        firstByKey.set(key, h)
        order.push(key)
        scoreByKey.set(key, add)
      } else {
        scoreByKey.set(key, (scoreByKey.get(key) ?? 0) + add)
      }
    })
  }
  const fused = order.map(key => ({ ...(firstByKey.get(key) as RecallHit), score: scoreByKey.get(key) ?? 0 }))
  fused.sort((a, b) => b.score - a.score || a.refId.localeCompare(b.refId) || a.chunkIdx - b.chunkIdx)
  return fused
}

// ============ FTS 命中的实时校验 ============

/** 每个词最多取多少条 FTS 候选（再乘词数），以及全程最多处理多少条（防止超大库拖慢装配） */
const FTS_LIMIT_PER_TERM = 24
const MAX_FTS_CANDIDATES = 60

function tableRowTitle(data: Record<string, string>): string {
  const direct = data['名称'] || data['标题'] || data['章节标题'] || data['术语']
  if (direct) return direct
  if (data['人物A'] || data['人物B']) return `${data['人物A'] ?? ''} → ${data['人物B'] ?? ''}`
  return Object.values(data).find(v => typeof v === 'string' && v.trim()) ?? ''
}

/** 取命中词附近的片段（FTS 的 snippet 来自索引快照，这里对**实时文本**重新取窗） */
function around(text: string, term: string, max = 400): string {
  const t = text.replace(/\s+/g, ' ').trim()
  if (!t) return ''
  const idx = term ? t.indexOf(term) : -1
  if (idx < 0) return t.slice(0, max)
  const start = Math.max(0, idx - Math.floor(max / 3))
  const end = Math.min(t.length, start + max)
  return (start > 0 ? '…' : '') + t.slice(start, end) + (end < t.length ? '…' : '')
}

function fieldNameOf(key: string): string {
  const i = key.lastIndexOf('::')
  return i >= 0 ? key.slice(i + 2) : key
}

/** 是否为 `__` 前缀的内部字段（如设定草稿箱）—— 绝不进提示词 */
function isInternalKey(key: string): boolean {
  return key.startsWith('__') || fieldNameOf(key).startsWith('__')
}

/**
 * 把实时行数据渲染成**仅授权字段**的文本。
 *
 * 🔴 这一步替代 `gate.fieldsStillValid`（那一版依赖索引块里的 `basis`，FTS 命中没有）。
 *    规则与 gate 对齐：`rules` 权威规则下字段缺席即跳过；`unavailable` 下 `cf_*` 跳过、内置放行；
 *    `none`（章节台账等）全部放行。`保密等级` 一类的系统元数据不喂给模型。
 */
function allowedDataText(data: Record<string, string>, rules: FieldRules, tabId: string): string {
  const isLedger = tabId.startsWith('chapter-vol-')
  const category = String(data['类别'] ?? '').trim()
  const lines: string[] = []
  for (const [key, rawVal] of Object.entries(data)) {
    if (typeof rawVal !== 'string' || !rawVal.trim()) continue
    if (isInternalKey(key)) continue
    const fname = fieldNameOf(key)
    if (fname === '保密等级') continue
    if (!isLedger && rules.kind === 'rules') {
      const rule = rules.rules[key]
      if (!rule) {
        if (key.startsWith('cf_') || rules.authoritative) continue
      } else {
        if (!rule.aiReadable) continue
        if (rule.appliesTo !== '*' && !rule.appliesTo.includes(category)) continue
      }
    } else if (!isLedger && rules.kind === 'unavailable') {
      if (key.startsWith('cf_')) continue
    }
    lines.push(rawVal.trim())
  }
  return lines.join('\n')
}

export interface HybridRecallInput {
  projectId: string
  /** 向量 / 关键词路的查询文本（焦点章标题 + 摘要 + 正文前段） */
  queryText: string
  /** FTS5 路的关键词（由 {@link extractQueryTerms} 产出；空数组 = 不跑 FTS） */
  terms: string[]
  topK?: number
  hideSecretRows?: boolean
  allowChapterIds?: Set<string> | null
  /** 4.1.0 合集篇目隔离：只保留这些设定行 / 卡片 id（无公共层；不传 = 不限制） */
  allowRefIds?: Set<string> | null
  excludeRefIds?: Set<string> | null
  perRefCap?: number
  signal?: AbortSignal
  /** 能力档位（决定向量 / 关键词路） */
  mode: 'semantic' | 'keyword' | 'off'
  /** 语义模式下的嵌入配置（语义路 + 有配置才走向量） */
  vectorCfg?: EmbedConfig | null
  /** 角色视角下从 FTS 路剔除的作者侧页签（如伏笔 / 爽点 —— 未来向资料不许进沉浸档） */
  denyTabIds?: Set<string> | null
}

export interface HybridRecallDeps {
  hasNativeFts?: () => boolean
  searchFts?: (projectId: string, query: string, limit: number) => Promise<FtsSearchHit[] | null>
  getChapter?: (id: string) => Promise<Chapter | undefined>
  getTableRows?: (pid: string, tabId: string) => Promise<TableRow[]>
  getCardRecords?: (pid: string, tabId: string) => Promise<CardRecord[]>
  getProject?: (pid: string) => Promise<Project | undefined>
  loadRules?: (pid: string, tab: (typeof TABS)[number]) => Promise<FieldRules>
  recallVector?: typeof recallRelevant
  recallKeyword?: typeof keywordRecallRelevant
}

export interface HybridRecallResult {
  /** 融合并限流后的最终命中（供渲染） */
  hits: RecallHit[]
  /** 向量 / 关键词路的原始命中（**仍需过 gate 权限闸**） */
  baseHits: RecallHit[]
  /** FTS 路命中（**已在实时校验中复核权限**，无需再过 gate） */
  ftsHits: RecallHit[]
  usedFts: boolean
  usedVector: boolean
  usedKeyword: boolean
}

interface ResolvedDeps extends Required<Pick<HybridRecallDeps, 'hasNativeFts' | 'searchFts' | 'getChapter' | 'getTableRows' | 'getCardRecords' | 'getProject' | 'loadRules' | 'recallVector' | 'recallKeyword'>> {}

function resolveDeps(deps: HybridRecallDeps): ResolvedDeps {
  return {
    hasNativeFts: deps.hasNativeFts ?? db.hasNativeFtsSearch,
    searchFts: deps.searchFts ?? ((pid, q, limit) => db.searchAllByNativeFts(pid, q, limit)),
    getChapter: deps.getChapter ?? db.getChapter,
    getTableRows: deps.getTableRows ?? db.getTableRowsFor,
    getCardRecords: deps.getCardRecords ?? db.getCardRecordsFor,
    getProject: deps.getProject ?? db.getProject,
    loadRules: deps.loadRules ?? loadFieldRules,
    recallVector: deps.recallVector ?? recallRelevant,
    recallKeyword: deps.recallKeyword ?? keywordRecallRelevant,
  }
}

function isTabEnabled(project: Project | undefined, tabId: string): boolean {
  if (tabId.startsWith('chapter-vol-')) return true // 卷台账跟随「章节总表」，总是可见
  if (!project) return true // 读不到项目形态时保守放行（不因一次读失败把资料全丢）
  const type = project.projectType ?? 'full'
  if (type === 'full') return true
  return tabVisible(tabId, { type, features: project.features ?? [] })
}

interface FtsCaches {
  project: Project | undefined
  tables: Map<string, Promise<Map<string, TableRow>>>
  cards: Map<string, Promise<Map<string, CardRecord>>>
  rules: Map<string, Promise<FieldRules>>
}

async function validateFtsHit(
  hit: FtsSearchHit,
  term: string,
  input: HybridRecallInput,
  deps: ResolvedDeps,
  cache: FtsCaches,
): Promise<RecallHit | null> {
  const pid = input.projectId
  const deny = input.denyTabIds

  if (hit.store === 'chapters') {
    const ch = await deps.getChapter(hit.pk).catch(() => undefined)
    if (!ch || ch.projectId !== pid) return null
    if (input.excludeRefIds?.has(hit.pk)) return null
    // 叙事锚点：锚点之后的章节不许召回（否则等于把「未来」喂给此刻）
    if (input.allowChapterIds && !input.allowChapterIds.has(hit.pk)) return null
    const live = `${ch.title ?? ''}\n${ch.summary ?? ''}\n${ch.content ?? ''}`
    return {
      kind: 'chapter', refId: hit.pk, chunkIdx: 0,
      text: around(live, term), title: ch.title ?? '', score: 0, secret: false,
    }
  }

  if (hit.store === 'tableRows') {
    const tabId = hit.tabId
    if (deny?.has(tabId) || !isTabEnabled(cache.project, tabId)) return null
    let rows = cache.tables.get(tabId)
    if (!rows) {
      rows = deps.getTableRows(pid, tabId)
        .then(list => new Map(list.map(r => [r.id, r])))
        .catch((): Map<string, TableRow> => new Map())
      cache.tables.set(tabId, rows)
    }
    const row = (await rows).get(hit.pk)
    if (!row) return null
    if (input.allowRefIds && !input.allowRefIds.has(hit.pk)) return null
    if (isPrunedForAI(row.data)) return null
    if (input.hideSecretRows && isSecretRow(row.data)) return null
    const tab = TABS_BY_ID.get(tabId)
    let rules: FieldRules = { kind: 'none' }
    if (tab) {
      let p = cache.rules.get(tabId)
      if (!p) { p = deps.loadRules(pid, tab).catch((): FieldRules => ({ kind: 'unavailable', reason: '读取失败' })); cache.rules.set(tabId, p) }
      rules = await p
    }
    const live = allowedDataText(row.data, rules, tabId)
    if (!live.trim()) return null
    return {
      kind: 'setting', refId: hit.pk, chunkIdx: 0,
      text: around(live, term), title: tableRowTitle(row.data), score: 0, secret: isSecretRow(row.data),
    }
  }

  if (hit.store === 'cardRecords') {
    const tabId = hit.tabId
    if (deny?.has(tabId) || !isTabEnabled(cache.project, tabId)) return null
    let cards = cache.cards.get(tabId)
    if (!cards) {
      cards = deps.getCardRecords(pid, tabId)
        .then(list => new Map(list.map(r => [r.id, r])))
        .catch((): Map<string, CardRecord> => new Map())
      cache.cards.set(tabId, cards)
    }
    const row = (await cards).get(hit.pk)
    if (!row) return null
    if (input.allowRefIds && !input.allowRefIds.has(hit.pk)) return null
    if (isPrunedForAI(row.data)) return null
    if (input.hideSecretRows && isSecretRow(row.data)) return null
    const tab = TABS_BY_ID.get(tabId)
    let rules: FieldRules = { kind: 'none' }
    if (tab) {
      let p = cache.rules.get(tabId)
      if (!p) { p = deps.loadRules(pid, tab).catch((): FieldRules => ({ kind: 'unavailable', reason: '读取失败' })); cache.rules.set(tabId, p) }
      rules = await p
    }
    const live = allowedDataText(row.data, rules, tabId)
    if (!live.trim()) return null
    return {
      kind: 'setting', refId: hit.pk, chunkIdx: 0,
      text: around(live, term), title: row.name ?? '', score: 0, secret: isSecretRow(row.data),
    }
  }

  return null
}

async function collectFtsHits(input: HybridRecallInput, deps: ResolvedDeps): Promise<RecallHit[]> {
  const limit = Math.max(8, (input.topK ?? 6) * 4)
  const cache: FtsCaches = {
    project: await deps.getProject(input.projectId).catch(() => undefined),
    tables: new Map(), cards: new Map(), rules: new Map(),
  }
  const seen = new Set<string>()
  const out: RecallHit[] = []
  for (const term of input.terms) {
    if (input.signal?.aborted) break
    if (out.length >= MAX_FTS_CANDIDATES) break
    let hits: FtsSearchHit[] | null
    try {
      hits = await deps.searchFts(input.projectId, term, Math.min(FTS_LIMIT_PER_TERM, limit))
    } catch {
      hits = null
    }
    // null = 本后端没有原生 FTS5 或索引暂不可用 ⇒ 直接放弃 FTS 路，由调用方降级（不假装搜过）
    if (!hits) return out
    for (const hit of hits) {
      if (out.length >= MAX_FTS_CANDIDATES) break
      const id = `${hit.store}::${hit.pk}`
      if (seen.has(id)) continue
      seen.add(id)
      const rh = await validateFtsHit(hit, term, input, deps, cache)
      if (rh) out.push(rh)
    }
  }
  return out
}

/**
 * 三路召回 + RRF 融合。**永不抛**（任何一路失败只是少一路）。
 *
 * 路的选择：
 *   · 向量路 —— `mode='semantic'` 且有嵌入配置；
 *   · 关键词路 —— `mode='keyword'` 且**无**原生 FTS5（有 FTS5 时 FTS 是更强的字面匹配，取代它）；
 *   · FTS5 路 —— 本机有原生 FTS5 且抽到了关键词（与向量路并行融合）。
 */
export async function hybridRecallRelevant(
  input: HybridRecallInput,
  depsIn: HybridRecallDeps = {},
): Promise<HybridRecallResult> {
  const deps = resolveDeps(depsIn)
  const topK = Math.max(1, input.topK ?? 6)
  const perRefCap = Math.max(1, input.perRefCap ?? 2)
  const shared = {
    projectId: input.projectId,
    topK,
    hideSecretRows: input.hideSecretRows === true,
    allowChapterIds: input.allowChapterIds ?? null,
    ...(input.allowRefIds ? { allowRefIds: input.allowRefIds } : {}),
    excludeRefIds: input.excludeRefIds ?? null,
    signal: input.signal,
    perRefCap,
  }

  const hasFts = input.terms.length > 0 && deps.hasNativeFts()
  let usedVector = false
  let usedKeyword = false

  // 两路并行：向量（或关键词降级）与 FTS5 互不依赖，串行会白白多等一个 RTT。
  const basePromise: Promise<RecallHit[]> = (() => {
    if (input.mode === 'semantic' && input.vectorCfg) {
      usedVector = true
      return deps.recallVector(input.queryText, { ...shared, cfg: input.vectorCfg }).catch((): RecallHit[] => [])
    }
    // 有 FTS5 时关键词路被更强的字面匹配取代（避免两路字面噪声叠加）
    if (input.mode === 'keyword' && !hasFts) {
      usedKeyword = true
      return deps.recallKeyword(input.queryText, { ...shared }).catch((): RecallHit[] => [])
    }
    return Promise.resolve([])
  })()
  const ftsPromise: Promise<RecallHit[]> = hasFts ? collectFtsHits(input, deps) : Promise.resolve([])

  const [baseHits, ftsResult] = await Promise.all([basePromise, ftsPromise])

  const lists: RankedList[] = []
  if (baseHits.length) lists.push({ hits: baseHits, weight: 1 })
  const ftsHits = ftsResult
  const usedFts = ftsHits.length > 0
  if (usedFts) lists.push({ hits: ftsHits, weight: 1 })

  const fused = lists.length > 0 ? reciprocalRankFusion(lists) : []
  const hits = fused.length > 0 ? takeByRefCap(fused, topK, perRefCap) : []
  return { hits, baseHits, ftsHits, usedFts, usedVector, usedKeyword }
}
