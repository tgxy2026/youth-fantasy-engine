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
import { runComputeTask } from '@/lib/workers/computeBridge'
import {
  buildSearchIndexData, computeChapterHitOffsets, querySearchIndexData,
  type SearchIndexData,
} from '@/lib/workers/computeKernel'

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
  const chapters = pid ? await db.getChaptersFor(pid) : await db.getAllChapters()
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
  for (const tabId of ['char-main', 'char-secondary', 'char-npc']) {
    const tab = TABS.find(t => t.id === tabId)
    if (!tab || !tabVisible(tab.id, ctx)) continue
    const [recs, def] = await Promise.all([
      pid ? db.getCardRecordsFor(pid, tabId) : db.getCardRecords(tabId),
      pid ? loadTemplateDef(pid, tabId).catch(() => null) : Promise.resolve(null),
    ])
    const tplFields = def
      ? resolveTemplateForTab(tab, { def, purpose: 'search', ignoreAppliesTo: true }).fields.map(f => atlasFieldOfTemplate(f))
      : null
    for (const rec of recs) {
      const body = tplFields
        ? atlasSearchText(tplFields, rec.data)
        : Object.values(rec.data).filter(Boolean).join('\n')
      docs.push({ id: `card-${rec.id}`, type: 'character', title: rec.name, body, tabId, source: tab?.name })
    }
  }
  // 表格型设定（含人物关系、名词术语、国家势力等）—— 隐藏形态下跳过
  // 3.7.6：加载全量 ATLAS_TABS（含 nations / geography）及模板快照
  const atlasCfgs = new Map<string, AtlasSchemaConfig | null>()
  if (pid) {
    for (const id of ATLAS_TABS) {
      try {
        atlasCfgs.set(id, (await loadAtlasSchema(pid, id)).config)
      } catch {
        atlasCfgs.set(id, null)
      }
    }
  }
  for (const tab of TABS) {
    if (tab.type !== 'table') continue
    if (!tabVisible(tab.id, ctx)) continue
    const [rows, def] = await Promise.all([
      pid ? db.getTableRowsFor(pid, tab.id) : db.getTableRows(tab.id),
      pid && isTemplateTab(tab.id) ? loadTemplateDef(pid, tab.id).catch(() => null) : Promise.resolve(null),
    ])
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
  if (tabVisible('chapter-master', ctx)) {
    const vols = pid ? await db.getVolumesFor(pid) : await db.getAllVolumes()
    for (const v of vols) {
      const rows = pid ? await db.getTableRowsFor(pid, `chapter-vol-${v.id}`) : await db.getTableRows(`chapter-vol-${v.id}`)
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
      const docs = await buildDocs(ctx)
      this.indexData = buildSearchIndexData(docs)
      this._built = true
    })()
    return this._building
  }

  /** 将文档倒排建索引与分词评分下沉到 Web Worker（无 Worker 环境自动透明直调降级） */
  buildInWorker(ctx: VisCtx = { type: 'full', features: [] }): Promise<void> {
    if (this._building) return this._building
    this._building = (async () => {
      const docs = await buildDocs(ctx)
      const sessionId = `search-${++nextSearchSessionSeq}`
      this.workerSessionId = sessionId
      await runComputeTask('search:build', { sessionId, docs })
      this._built = true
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
    if (this.workerSessionId) {
      const sid = this.workerSessionId
      this.workerSessionId = null
      void runComputeTask('search:dispose', { sessionId: sid })
    }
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

export const SEARCH_TYPE_LABEL: Record<SearchDocType, string> = {
  chapter: '章节正文',
  character: '角色',
  setting: '设定',
}
