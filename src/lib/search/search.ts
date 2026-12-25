/**
 * 离线全文检索引擎（v1.3 新增 · P0 可用性缺口）
 * 纯前端、零依赖、可离线（便携版 / 桌面版均可用）。
 * 覆盖三类文档：章节正文（chapter）、角色卡（character）、设定表（setting）。
 * 中文采用「单字 + 二元」分词，英文/数字按词切分，兼顾召回与排名。
 *
 * 设计取舍：不引入 MiniSearch 等外部库，避免便携单文件构建的体积膨胀与版本漂移；
 * 自实现的倒排索引对小说体量（百万字级）足够轻快，且分词对中文友好。
 */
import * as db from '@/lib/db'
import { TABS, tabVisible, type VisCtx } from '@/lib/schema'
import { filterRowsInPiece } from '@/lib/collection/scope'
import { tokenize } from '@/lib/editor/tokenize'
import { contentRevision } from '@/lib/editor/editorViewMath'
import { ATLAS_TABS, atlasFieldsForCategory, isAtlasTab, resolveAtlasFields, atlasSearchText } from '@/lib/atlas/schema'
import { loadAtlasSchema } from '@/lib/atlas/persistence'
import type { AtlasSchemaConfig } from '@/lib/atlas/types'
import { isTemplateTab } from '@/lib/templates/eligible'
import { loadTemplateDef } from '@/lib/templates/store'
import { resolveTemplateForTab } from '@/lib/templates/resolve'
import { atlasFieldOfTemplate } from '@/lib/templates/render'
import { resolveRowTitle } from '@/lib/settings/rowTitle'
import { onDbChange } from '@/lib/db/changeBus'
import { subscribeStorageContext } from '@/lib/storage/contextEpoch'
import { runComputeTask } from '@/lib/workers/computeBridge'
import {
  buildSearchIndexData, computeChapterHitOffsets, querySearchIndexData, makeSearchSnippet,
  type SearchIndexData,
} from '@/lib/workers/computeKernel'
import type { FtsSearchHit } from '@/lib/storage/storeOps'
import type { CardRecord, Chapter, TableRow, Volume } from '@/lib/types'

// 🔬 分词口径的**单一真源**已移到 `./tokenize`（纯函数，不 import db）——
//    好让「知识库」的关键词降级召回也能用它而不与 db 成环。
//    这里原样再导出，既有的 `from './search'` 调用点无需改动。
export { tokenize }

export type SearchDocType = 'chapter' | 'character' | 'setting'

export interface SearchDoc {
  id: string
  type: SearchDocType
  title: string
  body: string
  tabId?: string
  chapterId?: string
  /** 来源页签名（用于结果徽标，如「主要角色」「名词术语」） */
  source?: string
  /**
   * 章节文档的 `body` = 标题 + 摘要 + 正文，而正文编辑器只认**正文**坐标。
   * 这里记下正文在 `body` 里的起始下标，命中位置落在这之前（标题/摘要里）就无法定位到正文。
   */
  contentStart?: number
  /** 索引那一刻**正文**的指纹；打开时与当前正文比对，对不上就只开章节、不瞎定位 */
  contentRevision?: string
}

export interface SearchResult extends SearchDoc {
  score: number
  /** 命中摘要（带省略号上下文） */
  snippet: string
  /**
   * 命中处在**正文**里的字符偏移（UTF-16）。
   *
   * 🔴 只有章节正文且命中确实落在正文段里才有值：命中在标题/摘要里时打开章节就好，
   *    给一个假偏移会把作者丢到无关的句子（3.3.1 · T1 的验收口径要求「不落到错误位置」）。
   */
  matchAt?: number
  /** 命中长度，用来在正文里选中这一句 */
  matchLength?: number
  /** 同一章里第几处命中（1 起）与总计；只有一章命中多次才会拆成多行 */
  hitIndex?: number
  hitCount?: number
}


/**
 * 章节文档里「整段短语」出现的全部位置，并换算成**正文坐标**。
 */
export function chapterHitOffsets(doc: SearchDoc, query: string): number[] {
  return computeChapterHitOffsets(doc, query)
}

/** 采集当前项目的全部可搜索文档
 * @param ctx 可见性上下文；自定义项目下未启用功能对应的页签数据不纳入检索，避免搜出本该看不见的设定
 */
async function buildDocs(ctx: VisCtx = { type: 'full', features: [] }): Promise<SearchDoc[]> {
  const pid = db.getCurrentProjectId()
  const docs: SearchDoc[] = []
  // 4.1.0 短篇小说合集：全文检索只覆盖当前篇目（章节 + 本篇设定；无公共层）
  const pieceScoped = ctx.collection === 'short-story'
  const pieceId = (ctx.collectionPieceId ?? '').trim()
  const scoped = <T extends { data?: Record<string, string> }>(rows: T[]): T[] =>
    (pieceScoped ? filterRowsInPiece(rows, pieceId) : rows)
  const charTabDefs = ['char-main', 'char-secondary', 'char-npc']
    .map(tabId => TABS.find(t => t.id === tabId))
    .filter((tab): tab is NonNullable<typeof tab> => !!tab && tabVisible(tab.id, ctx))
  const tableTabs = TABS.filter(tab => tab.type === 'table' && tabVisible(tab.id, ctx))

  // 并行拉取章节、角色卡、图鉴 schema、表格型设定与卷清单（后续按原顺序装入 docs，输出顺序完全一致）
  const [allChapters, charBundles, atlasCfgsEntries, tableBundles, allVols] = await Promise.all([
    pid ? db.getChaptersFor(pid) : db.getAllChapters(),
    Promise.all(charTabDefs.map(async tab => {
      const [recs, def] = await Promise.all([
        pid ? db.getCardRecordsFor(pid, tab.id) : db.getCardRecords(tab.id),
        pid ? loadTemplateDef(pid, tab.id).catch(() => null) : Promise.resolve(null),
      ])
      return { tab, recs: scoped(recs), def }
    })),
    pid
      ? Promise.all(ATLAS_TABS.map(async id => {
        try { return [id, (await loadAtlasSchema(pid, id)).config] as const }
        catch { return [id, null] as const }
      }))
      : Promise.resolve([] as readonly (readonly [string, AtlasSchemaConfig | null])[]),
    Promise.all(tableTabs.map(async tab => {
      const [rows, def] = await Promise.all([
        pid ? db.getTableRowsFor(pid, tab.id) : db.getTableRows(tab.id),
        pid && isTemplateTab(tab.id) ? loadTemplateDef(pid, tab.id).catch(() => null) : Promise.resolve(null),
      ])
      return { tab, rows: scoped(rows), def }
    })),
    tabVisible('chapter-master', ctx)
      ? (pid ? db.getVolumesFor(pid) : db.getAllVolumes())
      : Promise.resolve([] as Volume[]),
  ])
  const chapters = pieceScoped ? allChapters.filter(c => c.volumeId === pieceId) : allChapters
  const vols = pieceScoped ? allVols.filter(v => v.id === pieceId) : allVols

  for (const c of chapters) {
    docs.push({
      id: `ch-${c.id}`,
      type: 'chapter',
      title: c.title || '（未命名章节）',
      body: `${c.title}\n${c.summary}\n${c.content}`,
      chapterId: c.id,
      source: '章节正文',
      // 正文在 body 里的起点 = 标题 + 换行 + 摘要 + 换行；打开章节时用它把 body 坐标换算成正文坐标
      contentStart: c.title.length + 1 + c.summary.length + 1,
      contentRevision: contentRevision(c.content),
    })
  }
  // 角色卡（主要 / 次要 / NPC）—— 隐藏形态下跳过
  for (const { tab, recs, def } of charBundles) {
    const tplFields = def
      ? resolveTemplateForTab(tab, { def, purpose: 'search', ignoreAppliesTo: true }).fields.map(f => atlasFieldOfTemplate(f))
      : null
    for (const rec of recs) {
      const body = tplFields
        ? atlasSearchText(tplFields, rec.data)
        : Object.values(rec.data).filter(Boolean).join('\n')
      docs.push({ id: `card-${rec.id}`, type: 'character', title: rec.name, body, tabId: tab.id, source: tab.name })
    }
  }
  // 表格型设定（含人物关系、名词术语、国家势力等）—— 隐藏形态下跳过
  // 3.7.6：加载全量 ATLAS_TABS（含 nations / geography）及模板快照
  const atlasCfgs = new Map<string, AtlasSchemaConfig | null>(atlasCfgsEntries)
  for (const { tab, rows, def } of tableBundles) {
    const allAtlasFields = def
      ? resolveTemplateForTab(tab, { def, purpose: 'search', ignoreAppliesTo: true }).fields.map(f => atlasFieldOfTemplate(f))
      : isAtlasTab(tab.id)
        ? resolveAtlasFields(tab, { config: atlasCfgs.get(tab.id) ?? null, purpose: 'search', ignoreAppliesTo: true })
        : null
    const titleLabels = allAtlasFields ? Object.fromEntries(allAtlasFields.map(f => [f.key, f.label])) : undefined
    const titleKeys = allAtlasFields ? allAtlasFields.map(f => f.key) : undefined
    for (const r of rows) {
      const atlasFields = allAtlasFields ? atlasFieldsForCategory(allAtlasFields, r.data?.['类别']) : null
      const body = atlasFields
        ? atlasSearchText(atlasFields, r.data)
        : Object.entries(r.data).filter(([, v]) => v && v.trim()).map(([, v]) => v).join('\n')
      if (!body.trim()) continue
      let title = resolveRowTitle(tab, r.data, { labels: titleLabels, keys: titleKeys }) || '（未命名）'
      if (tab.id === 'relations') {
        const pair = `${r.data['人物A'] || ''} → ${r.data['人物B'] || ''}`.trim()
        if (pair) title = pair
      }
      docs.push({ id: `row-${r.id}`, type: 'setting', title, body, tabId: tab.id, source: tab.name })
    }
  }
  // 卷台账（按卷建表）：聚合所有 chapter-vol-<vid> 表，作为「设定」类检索源
  if (vols.length > 0) {
    const volRowLists = await Promise.all(
      vols.map(v => (pid ? db.getTableRowsFor(pid, `chapter-vol-${v.id}`) : db.getTableRows(`chapter-vol-${v.id}`))),
    )
    for (let vi = 0; vi < vols.length; vi++) {
      const v = vols[vi]
      const rows = volRowLists[vi]
      for (const r of rows) {
        const filled = Object.entries(r.data).filter(([, val]) => val && val.trim())
        if (filled.length === 0) continue
        const title = (r.data['章节标题']) || filled[0][1] || '（未命名）'
        const body = filled.map(([, val]) => val).join('\n')
        docs.push({ id: `row-${r.id}`, type: 'setting', title, body, tabId: `chapter-vol-${v.id}`, source: `${v.title || '未命名卷'}·章节台账` })
      }
    }
  }
  return docs
}

let nextSearchSessionSeq = 0

export class SearchEngine {
  private indexData: SearchIndexData | null = null
  private workerSessionId: string | null = null
  private _built = false
  private _building: Promise<void> | null = null

  get built() { return this._built }

  /** 构建索引（可重复调用，内部去重；保留同步查询兼容单测） */
  build(ctx: VisCtx = { type: 'full', features: [] }): Promise<void> {
    if (this._building) return this._building
    this._building = (async () => {
      try {
        const docs = await buildDocs(ctx)
        this.indexData = buildSearchIndexData(docs)
        this._built = true
      } catch (err) {
        this._building = null
        this._built = false
        throw err
      }
    })()
    return this._building
  }

  /** 将文档倒排建索引与分词评分下沉到 Web Worker（无 Worker 环境自动透明直调降级） */
  buildInWorker(ctx: VisCtx = { type: 'full', features: [] }): Promise<void> {
    if (this._building) return this._building
    this._building = (async () => {
      try {
        const docs = await buildDocs(ctx)
        const sessionId = `search-${++nextSearchSessionSeq}`
        this.workerSessionId = sessionId
        await runComputeTask('search:build', { sessionId, docs })
        this._built = true
      } catch (err) {
        this._building = null
        this._built = false
        throw err
      }
    })()
    return this._building
  }

  /** 同步检索（供 Node 基线测试与离线直调） */
  search(raw: string, limit = 60): SearchResult[] {
    if (!this._built || !this.indexData) return []
    return querySearchIndexData(this.indexData, raw, limit)
  }

  /** 异步 Worker 检索（UI 面板使用；未走 Worker 构建时自动退回同步检索） */
  async searchAsync(raw: string, limit = 60): Promise<SearchResult[]> {
    if (!this._built) return []
    if (!this.workerSessionId) return this.search(raw, limit)
    return runComputeTask('search:query', { sessionId: this.workerSessionId, query: raw, limit })
  }

  /** 释放 Worker 内缓存的倒排索引 */
  dispose(): void {
    this._built = false
    this._building = null
    if (this.workerSessionId) {
      const sid = this.workerSessionId
      this.workerSessionId = null
      void runComputeTask('search:dispose', { sessionId: sid })
    }
  }
}

interface SharedSearchEntry {
  key: string
  pid: string
  engine: SearchEngine
  activeRefs: number
  stale: boolean
  unsub: () => void
}

let sharedSearch: SharedSearchEntry | null = null

function searchCacheKey(pid: string, ctx: VisCtx): string {
  const features = [...(ctx.features ?? [])].sort().join(',')
  const piece = ctx.collection === 'short-story' ? (ctx.collectionPieceId ?? '') : ''
  return `${pid}\x00${ctx.type}\x00${features}\x00${ctx.collection ?? ''}\x00${piece}`
}

function retireSharedEntry(entry: SharedSearchEntry): void {
  entry.stale = true
  entry.unsub()
  if (sharedSearch === entry) sharedSearch = null
  if (entry.activeRefs <= 0) {
    entry.engine.dispose()
  }
}

/** 主动使模块级共享索引失效；若面板已关闭则立即释放 Worker 会话 */
export function invalidateSharedSearchEngine(): void {
  if (sharedSearch) retireSharedEntry(sharedSearch)
}

/**
 * 借用进程内复用的全量检索 Worker 会话（Ctrl/Cmd+K 多次开关免重建倒排）。
 * 当所属项目发生写库变更（`onDbChange`）或存储上下文切换时自动失效并回收旧会话。
 */
export function acquireSharedSearchEngine(
  ctx: VisCtx = { type: 'full', features: [] },
): { engine: SearchEngine; release: () => void } {
  const pid = db.getCurrentProjectId() ?? ''
  const key = searchCacheKey(pid, ctx)
  if (sharedSearch && (sharedSearch.stale || sharedSearch.key !== key)) {
    retireSharedEntry(sharedSearch)
  }
  let entry = sharedSearch
  if (!entry) {
    const created: SharedSearchEntry = {
      key,
      pid,
      engine: new SearchEngine(),
      activeRefs: 0,
      stale: false,
      unsub: () => undefined,
    }
    const offDb = onDbChange(fact => {
      if (!created.pid || fact.pid === created.pid) {
        retireSharedEntry(created)
      }
    })
    const offCtx = subscribeStorageContext(() => {
      retireSharedEntry(created)
    })
    created.unsub = () => {
      offDb()
      offCtx()
    }
    sharedSearch = created
    entry = created
  }
  entry.activeRefs += 1
  let released = false
  return {
    engine: entry.engine,
    release: () => {
      if (released) return
      released = true
      entry.activeRefs = Math.max(0, entry.activeRefs - 1)
      if (entry.stale && entry.activeRefs === 0) {
        entry.engine.dispose()
      }
    },
  }
}

/**
 * 章节 FTS5 快速首屏检索（3.8.0 · Phase S4-2）：
 * 全量 Worker 倒排尚未就绪时直接走本地索引 FTS5 命中章节并精确换算正文坐标。
 */
export async function searchChaptersFtsQuick(raw: string, limit = 40): Promise<SearchResult[]> {
  const needle = raw.trim()
  if (!needle) return []
  const pid = db.getCurrentProjectId()
  if (!pid) return []
  const matched = await db.searchChaptersByFts(pid, needle, limit)
  const out: SearchResult[] = []
  for (const { chapter: c, snippet } of matched) {
    const title = c.title || '（未命名章节）'
    const summary = c.summary || ''
    const content = c.content || ''
    const doc: SearchDoc = {
      id: `ch-${c.id}`,
      type: 'chapter',
      title,
      body: `${title}\n${summary}\n${content}`,
      chapterId: c.id,
      source: '章节正文',
      contentStart: c.title.length + 1 + summary.length + 1,
      contentRevision: contentRevision(content),
    }
    const offsets = computeChapterHitOffsets(doc, needle)
    out.push({
      ...doc,
      score: offsets.length || 1,
      snippet: snippet || title,
      ...(offsets.length > 0 ? { matchAt: offsets[0], matchLength: needle.length } : {}),
    })
  }
  return out
}

/** 原生 FTS5 命中还原成界面结果时要用的单条文档。 */
export interface FtsResultRecord {
  title: string
  body: string
  tabId: string
  /** 结果徽标上的来源名，如「主要角色」「名词术语」「第一卷·章节台账」 */
  source: string
}

export interface FtsResultLookup {
  chapters: Map<string, SearchDoc>
  cards: Map<string, FtsResultRecord>
  rows: Map<string, FtsResultRecord>
}

/**
 * 把 FTS5 命中还原成与 Worker 倒排同形状的结果（纯函数，便于单测）。
 * 角色/设定按 `ctx` 过滤掉隐藏页签；章节偏移一律换算成正文坐标。
 */
export function ftsHitsToResults(
  hits: FtsSearchHit[],
  query: string,
  ctx: VisCtx,
  limit: number,
  lookup: FtsResultLookup,
): SearchResult[] {
  const needle = query.trim()
  if (!needle) return []
  const out: SearchResult[] = []
  for (const hit of hits) {
    if (out.length >= limit) break
    const score = hits.length - out.length
    if (hit.store === 'chapters') {
      const doc = lookup.chapters.get(hit.pk)
      if (!doc) continue
      const offsets = computeChapterHitOffsets(doc, needle)
      if (offsets.length > 1) {
        offsets.forEach((at, n) => {
          if (out.length >= limit) return
          out.push({
            ...doc, id: `${doc.id}#${n + 1}`, score,
            snippet: makeSearchSnippet(doc.body, needle, doc.contentStart! + at),
            matchAt: at, matchLength: needle.length, hitIndex: n + 1, hitCount: offsets.length,
          })
        })
        continue
      }
      out.push({
        ...doc, score,
        snippet: hit.snippet || makeSearchSnippet(doc.body, needle),
        ...(offsets.length === 1 ? { matchAt: offsets[0], matchLength: needle.length } : {}),
      })
      continue
    }
    if (hit.store !== 'cardRecords' && hit.store !== 'tableRows') continue
    if (!hit.tabId || !tabVisible(hit.tabId, ctx)) continue
    const rec = (hit.store === 'cardRecords' ? lookup.cards : lookup.rows).get(hit.pk)
    if (!rec) continue
    out.push({
      id: `${hit.store === 'cardRecords' ? 'card' : 'row'}-${hit.pk}`,
      type: hit.store === 'cardRecords' ? 'character' : 'setting',
      title: rec.title || hit.title,
      body: rec.body,
      tabId: rec.tabId,
      source: rec.source,
      score,
      snippet: hit.snippet || makeSearchSnippet(rec.body, needle),
    })
  }
  return out.slice(0, limit)
}

function chapterSearchDoc(c: Chapter): SearchDoc {
  const title = c.title || '（未命名章节）'
  const summary = c.summary || ''
  const content = c.content || ''
  return {
    id: `ch-${c.id}`,
    type: 'chapter',
    title,
    body: `${title}\n${summary}\n${content}`,
    chapterId: c.id,
    source: '章节正文',
    contentStart: c.title.length + 1 + c.summary.length + 1,
    contentRevision: contentRevision(content),
  }
}

function filledValues(data: Record<string, unknown> | undefined): string {
  return Object.values(data ?? {})
    .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
    .join('\n')
}

/** 当前后端是否有原生 FTS5（桌面/便携）；Web 的 IDB 为 false，走共享 Worker。 */
export function nativeFtsSearchAvailable(): boolean {
  return db.hasNativeFtsSearch()
}

/**
 * 桌面/便携端直连 SQLite FTS5 全表检索（章节 + 角色卡 + 设定表）。
 * 返回 null = 后端没有原生索引或查询暂不可用，调用方继续走共享 Worker 倒排。
 */
export async function searchNativeFts(
  ctx: VisCtx,
  raw: string,
  limit = 60,
): Promise<SearchResult[] | null> {
  const needle = raw.trim()
  if (!needle) return []
  const pid = db.getCurrentProjectId()
  if (!pid || !db.hasNativeFtsSearch()) return null
  const hits = await db.searchAllByNativeFts(pid, needle, Math.max(limit, 60))
  if (hits === null) return null

  const chapters = new Map<string, SearchDoc>()
  const cards = new Map<string, FtsResultRecord>()
  const rows = new Map<string, FtsResultRecord>()
  const cardTabs = new Map<string, Map<string, CardRecord>>()
  const rowTabs = new Map<string, Map<string, TableRow>>()
  let volumes: Volume[] | null = null

  for (const hit of hits) {
    if (hit.store === 'chapters') {
      const ch = await db.getChapter(hit.pk)
      if (ch && ch.projectId === pid) chapters.set(hit.pk, chapterSearchDoc(ch))
      continue
    }
    if (hit.store === 'cardRecords') {
      const tab = TABS.find(t => t.id === hit.tabId)
      if (!tab || !tabVisible(tab.id, ctx)) continue
      let byId = cardTabs.get(hit.tabId)
      if (!byId) {
        const recs = await db.getCardRecordsFor(pid, hit.tabId)
        byId = new Map(recs.map(r => [r.id, r]))
        cardTabs.set(hit.tabId, byId)
      }
      const rec = byId.get(hit.pk)
      if (!rec) continue
      cards.set(hit.pk, {
        title: rec.name, body: filledValues(rec.data), tabId: hit.tabId, source: tab.name,
      })
      continue
    }
    if (hit.store !== 'tableRows' || !hit.tabId) continue
    if (!tabVisible(hit.tabId, ctx)) continue
    let source = ''
    if (hit.tabId.startsWith('chapter-vol-')) {
      volumes ??= await db.getVolumesFor(pid)
      const v = volumes.find(x => x.id === hit.tabId.slice('chapter-vol-'.length))
      source = `${v?.title || '未命名卷'}·章节台账`
    } else {
      const tab = TABS.find(t => t.id === hit.tabId)
      if (!tab || tab.type !== 'table') continue
      source = tab.name
    }
    let byId = rowTabs.get(hit.tabId)
    if (!byId) {
      const recs = await db.getTableRowsFor(pid, hit.tabId)
      byId = new Map(recs.map(r => [r.id, r]))
      rowTabs.set(hit.tabId, byId)
    }
    const row = byId.get(hit.pk)
    if (!row) continue
    rows.set(hit.pk, { title: hit.title, body: filledValues(row.data), tabId: hit.tabId, source })
  }
  return ftsHitsToResults(hits, needle, ctx, limit, { chapters, cards, rows })
}

export const SEARCH_TYPE_LABEL: Record<SearchDocType, string> = {
  chapter: '章节正文',
  character: '角色',
  setting: '设定',
}
