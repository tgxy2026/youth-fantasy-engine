// 语义检索 · 索引构建（S / D 剔除必须在切块之前）
//   · D 级（isPrunedForAI）在取数阶段即剔除，绝不送入嵌入模型；
//   · S 级（isSecretRow）带 secret:true 入索引，召回时按视角（hideSecretRows）剔除；
//   · 增量按「来源」（单章/单条设定）重写，不做块级复用，避免块序号错位残留。

import * as db from '@/lib/db'
import { isPrunedForAI, isSecretRow, SYSTEM_META_FIELDS } from '@/lib/ai/aiContext'
import { isInternalFieldKey, isParallelSetTab, isWorldSetTab, splitActive } from '@/lib/world/worldSets'
import { TABS } from '@/lib/schema'
import { loadFieldRules, type FieldRules } from '@/lib/semantic/fieldRules'
import type { IndexFieldRule } from '@/lib/templates/consumers'
import { chunkChapter, hashOf, toVectorBuffer, type Chunk } from '@/lib/semantic/chunk'
import { embedTexts, EMBED_BATCH, type EmbedConfig } from '@/lib/semantic/embed'
import {
  makeVecRow, putVectors, removeByRef, clearProjectVectors, vectorIndex, vectorIndexStrict, vectorStats,
  refKeyOf, splitRefKey,
  type VecIndex, type VecKind, type VecRow, type VecStats, type VecBasis,
} from '@/lib/semantic/store'
// ⚠️ 方向：indexer → settings → aiCore/session → db，不回头 import indexer ⇒ 不成环。
import { loadEmbeddingSettings, resolveEmbedConfig } from '@/lib/semantic/settings'
// 单来源索引的编排住在 `indexDoc.ts` —— 它对 `lib/db` **零依赖**，
// 好让知识库（#017）在不 import db 的前提下复用它（否则 deleteProject → knowledgeBase → db 成环）。
// 这里**原样再导出**，既有的 `from './indexer'` 调用点一个都不用改。
import { indexOneDoc, type IndexDoc } from '@/lib/semantic/indexDoc'
import { semanticCapability } from '@/lib/semantic/capability'
import { runComputeTask } from '@/lib/workers/computeBridge'
export { indexOneDoc }
export type { IndexDoc }

export interface CollectInput {
  chapters: { id: string; title: string; summary?: string; content: string }[]
  /**
   * `hiddenCols` ＝ 该表的隐藏列名（调用方从 schema 取）—— 不进索引文本，见 renderRow。
   * `rules` ＝ 该表的字段权限规则（模板治理来源）——
   *   `cf_*` 这种内部键**绝不能**写进向量文本，且**作者关掉的字段不许进索引**，见 renderRow。
   * `fieldRules` 是 3.2.0 前的旧形状（只描述自定义字段），保留给既有调用与测试；
   *   新代码一律传 `rules`。
   */
  tables: {
    tabId: string
    tabName: string
    rows: { id: string; data: Record<string, string> }[]
    hiddenCols?: string[]
    rules?: FieldRules
    fieldRules?: Record<string, AtlasIndexFieldRule>
  }[]
  cards: {
    tabId: string
    tabName: string
    rows: { id: string; name: string; data: Record<string, string> }[]
    hiddenCols?: string[]
    rules?: FieldRules
  }[]
}

/**
 * 3.2.0 前的索引规则形状（只描述自定义字段）。
 * 🔴 仅为既有调用 / 测试保留；新代码传 `FieldRules`（见 `fieldRules.ts`）。
 */
export interface AtlasIndexFieldRule {
  label: string
  aiReadable: boolean
  appliesTo: '*' | string[]
}

/** 条目类别所在的列（图鉴四页签一致） */
const CATEGORY_COL = '类别'

function legacyRulesOf(fieldRules?: Record<string, AtlasIndexFieldRule>): FieldRules {
  if (!fieldRules) return { kind: 'none' }
  const rules: Record<string, IndexFieldRule> = {}
  for (const [k, v] of Object.entries(fieldRules)) {
    rules[k] = {
      id: k, source: 'custom', label: v.label,
      aiReadable: v.aiReadable, appliesTo: v.appliesTo, archived: false,
    }
  }
  // 🔴 authoritative=false：旧调用只给了自定义字段规则，不能拿它去裁内置列
  return { kind: 'rules', rules, templateDigest: '', authoritative: false }
}

interface RenderRowResult {
  text: string
  /** 实际进入文本的字段（含当时的取值摘要）—— 落进块依据，召回时逐字段复核 */
  fields: VecBasis['fields']
}

/**
 * 行 → 可嵌入文本 + 字段依据（含值 digest 与当时显示名 label）。
 * rules 给出即权威：缺失/不适用/unavailable/none 的自定义字段一律跳过，防止禁读内容或 cf_* 内部键进入向量。
 */
function renderRow(
  data: Record<string, string> | undefined,
  opts: { head?: string; hiddenCols?: Set<string>; rules: FieldRules; category?: string },
): RenderRowResult {
  const lines: string[] = []
  const fields: VecBasis['fields'] = []
  if (opts.head && opts.head.trim()) lines.push(opts.head.trim())
  const category = (opts.category ?? '').trim()

  for (const [k, v] of Object.entries(data ?? {})) {
    const val = (v ?? '').trim()
    if (!val) continue
    // 内部字段（子集标记之类）不参与语义 —— 它们只是结构占位
    if (!k.trim() || k.endsWith('::')) continue
    // 🔴 3.8.1：设定草稿箱（`__` 前缀）**绝不进语义索引** —— 索引文本会经〖语义召回〗
    //    原样注回提示词，放进来就等于把界面写着「不发给 AI」的整段草稿静默发出去。
    //    与 `aiContext.renderForm` 的兜底循环同一口径（见 worldSets.FREE_DRAFT_KEY）。
    if (isInternalFieldKey(k)) continue
    // 🔴 隐藏列（坐标串之类）与系统元数据列（保密等级）不进索引文本 ——
    //    与 `aiContext.renderTable` 同一口径。
    if (opts.hiddenCols?.has(k) || SYSTEM_META_FIELDS.has(k)) continue

    const isCustom = k.startsWith('cf_')
    let rule: IndexFieldRule | undefined
    if (opts.rules.kind === 'rules') {
      rule = opts.rules.rules[k]
      // 自定义字段缺席 ⇒ 已归档 / 已删除 / 关闭了 AI 参考，一律不进
      if (!rule && isCustom) continue
      // 内置字段缺席：权威规则下视为已归档；旧形状的规则表不管内置列
      if (!rule && opts.rules.authoritative) continue
      if (rule && !rule.aiReadable) continue
      if (rule && rule.appliesTo !== '*' && !rule.appliesTo.includes(category)) continue
    } else if (isCustom) {
      // unavailable：无法证明授权；none：没有规则可依 —— 都不许猜
      continue
    }

    const label = rule?.label ?? k
    lines.push(`${label}：${val}`)
    // 🔴 记下当时的显示名：另一台设备同步来新定义（改名）后，旧块文本里仍是旧名字，
    //    召回闸据此整块丢弃 —— 只比存储键 / 字段 ID 抓不到「只改 label」。
    fields.push({ id: rule?.id ?? k, key: k, digest: hashOf(val), label })
  }
  return { text: lines.join('\n').trim(), fields }
}

/** 章节 → 可索引文本（唯一口径，供全量收集、增量更新与保存指纹共用）。 */
export function chapterIndexText(c: { title?: string; summary?: string; content?: string }): string {
  return [c.title?.trim() ?? '', c.summary?.trim() ?? '', c.content ?? '']
    .filter(x => x.trim())
    .join('\n')
    .trim()
}

/**
 * 章节内容的「变没变」指纹（＝ `chapterIndexText` 的哈希）。
 *
 * 给保存路径做**廉价首道闸**用：改状态 / 调排序 / 重复存同一份稿时，正文其实没动，
 * 不该为此去查一次索引库（一次拖拽排序会落库几十章，各查一遍全表游标就白烧时间）。
 * 用哈希而不是原文，是为了不把整章正文常驻在内存里（几千章就是几 MB）。
 */
export function chapterFingerprint(c: { title?: string; summary?: string; content?: string }): string {
  return hashOf(chapterIndexText(c))
}

/**
 * 把原始数据收敛成索引条目（**纯函数**，可单测）。
 *
 * 🔴 这里是 S/D 剔除的**唯一入口** —— 无论将来新增哪种来源（知识库 #017 等），
 *    都必须从这里过一道，别在别处另开一条"直接切块"的路。
 */
export function collectIndexDocs(input: CollectInput): IndexDoc[] {
  const out: IndexDoc[] = []

  // 章节正文：章节不是"行"，没有保密等级字段 —— S/D 判定不适用
  for (const c of input.chapters ?? []) {
    const text = chapterIndexText(c)
    if (!text) continue
    out.push({ kind: 'chapter', refId: c.id, title: c.title?.trim() || '未命名章节', text, secret: false })
  }

  // 表格行
  for (const t of input.tables ?? []) {
    const hidden = t.hiddenCols?.length ? new Set(t.hiddenCols) : undefined
    const rules = t.rules ?? legacyRulesOf(t.fieldRules)
    for (const r of t.rows ?? []) {
      if (isPrunedForAI(r.data)) continue // 🔴 D 级：根本不进索引
      // 逐行取类别：类别限定的字段只对匹配的条目进索引（R04）
      const category = typeof r.data?.[CATEGORY_COL] === 'string' ? r.data[CATEGORY_COL] : ''
      const rendered = renderRow(r.data, { hiddenCols: hidden, rules, category })
      if (!rendered.text) continue
      out.push({
        kind: 'setting', refId: r.id, title: t.tabName, text: rendered.text,
        secret: isSecretRow(r.data),
        basis: {
          v: 1,
          tabId: t.tabId,
          templateDigest: rules.kind === 'rules' ? rules.templateDigest : '',
          category,
          fields: rendered.fields,
        },
      })
    }
  }

  // 角色卡
  for (const t of input.cards ?? []) {
    const hidden = t.hiddenCols?.length ? new Set(t.hiddenCols) : undefined
    const rules = t.rules ?? { kind: 'none' as const }
    for (const r of t.rows ?? []) {
      if (isPrunedForAI(r.data)) continue // 🔴 D 级：根本不进索引
      const rendered = renderRow(r.data, { head: r.name, hiddenCols: hidden, rules })
      if (!rendered.text) continue
      out.push({
        kind: 'setting', refId: r.id, title: r.name || t.tabName, text: rendered.text,
        secret: isSecretRow(r.data),
        basis: {
          v: 1,
          tabId: t.tabId,
          templateDigest: rules.kind === 'rules' ? rules.templateDigest : '',
          category: '',
          headDigest: hashOf((r.name ?? '').trim()),
          fields: rendered.fields,
        },
      })
    }
  }

  return out
}

// 读失败时不吞其余来源；incomplete=true 时调用方绝不能做孤儿清理
export interface LoadDocsResult {
  docs: IndexDoc[]
  /** 只要有一个来源读失败就为 true —— 此时调用方**绝不能做孤儿清理** */
  incomplete: boolean
  /** 非致命提醒（如某页签字段配置读失败，已按「只收公开内置字段」处理） */
  warnings?: string[]
}

export async function loadIndexDocsDetailed(): Promise<LoadDocsResult> {
  let incomplete = false
  const warnings: string[] = []
  const onFail = (e: unknown): never[] => {
    incomplete = true
    console.warn('[semantic] 读取待索引来源失败（本轮视为「不确定」，不做孤儿清理）：', e)
    return []
  }

  const pid = db.getCurrentProjectId()
  const chapters = (await (pid ? db.getChaptersFor(pid) : db.getAllChapters()).catch(onFail)) as CollectInput['chapters']

  const tables: CollectInput['tables'] = []
  const cards: CollectInput['cards'] = []
  // 隐藏列（如《地理风物》的「地图格子」坐标串）不进索引文本 —— 与 aiContext 同一口径
  const hiddenColsOf = (tab: (typeof TABS)[number]) => (tab.columns ?? []).filter(c => c.hidden).map(c => c.name)

  /**
   * 图鉴页签的字段**索引规则**（存储键 → 名字 / AI 可读 / 类别范围）。
   *
   * 🔴🔴 走**有效模板**（`loadFieldRules` 内部：采用快照 → 图鉴配置 → 内置），
   *    与提示词侧同一口径；不自己遍历配置原文，避免"提示词一套、索引另一套"（R04）。
   *    `ignoreAppliesTo: true` 是**故意**的：这里要的是**全表字段结构**，
   *    类别是否匹配由 `renderRow` 拿每行的 `类别` 逐行判（全表视图不该先砍掉再判）。
   *
   * 🔴 读配置失败时**不是**「没有规则」：`unavailable` ⇒ renderRow 跳过全部 `cf_*`，
   *    只保留公开内置字段，并给作者一条 warning。把读失败当"没规则"才会泄漏（Q2-4）。
   */
  const fieldRulesOf = async (tab: (typeof TABS)[number]): Promise<FieldRules> => {
    const rules = await loadFieldRules(pid, tab)
    if (rules.kind === 'unavailable') {
      warnings.push(`《${tab.name}》字段配置读取失败，本次只索引公开内置字段（${rules.reason}）`)
    }
    return rules
  }

  for (const tab of TABS) {
    if (tab.type === 'table') {
      const rows = await (pid ? db.getTableRowsFor(pid, tab.id) : db.getTableRows(tab.id)).catch(onFail)
      if (rows.length) {
        tables.push({
          tabId: tab.id,
          tabName: tab.name,
          rows: rows.map(r => ({ id: r.id, data: r.data })),
          hiddenCols: hiddenColsOf(tab),
          rules: await fieldRulesOf(tab),
        })
      }
    } else if (tab.type === 'card') {
      const rows = await (pid ? db.getCardRecordsFor(pid, tab.id) : db.getCardRecords(tab.id)).catch(onFail)
      if (rows.length) cards.push({
        tabId: tab.id,
        tabName: tab.name,
        rows: rows.map(r => ({ id: r.id, name: r.name, data: r.data })),
        hiddenCols: hiddenColsOf(tab),
        rules: await fieldRulesOf(tab),
      })
    } else if (tab.type === 'form') {
      const formRows: { id: string; name: string; data: Record<string, string> }[] = []
      if (!isParallelSetTab(tab.id)) {
        const formData = await (pid ? db.getFormDataFor(pid, tab.id) : db.getFormData(tab.id)).catch(() => null)
        if (formData && Object.values(formData).some(v => v && v.trim())) {
          formRows.push({ id: `form::${tab.id}`, name: tab.name, data: formData })
        }
      }
      if (isWorldSetTab(tab.id) || isParallelSetTab(tab.id)) {
        const subs = await (pid ? db.getSubSetsFor(pid, tab.id) : db.getSubSets(tab.id)).catch(() => [])
        if (subs.length > 0) {
          const activeIds = await (pid ? db.getActiveSubIdsFor(pid, tab.id) : db.getActiveSubIds(tab.id)).catch(() => [])
          const { active } = splitActive(subs, activeIds)
          for (const s of active) {
            if (s.data && Object.values(s.data).some(v => v && v.trim())) {
              formRows.push({ id: s.id, name: `${tab.name} · ${s.name || '未命名'}`, data: s.data })
            }
          }
        }
      }
      if (formRows.length) {
        cards.push({
          tabId: tab.id,
          tabName: tab.name,
          rows: formRows,
          hiddenCols: [],
          rules: await fieldRulesOf(tab),
        })
      }
    }
  }
  // 章节台账（按卷分表存在 chapter-vol-*）单独取一次 —— 它不在 TABS 的 table 里
  const ledger = await (pid ? db.getAllChapterLedgerRowsFor(pid) : db.getAllChapterLedgerRows()).catch(onFail)
  if (ledger.length) {
    tables.push({
      tabId: 'chapter-master',
      tabName: '章节总表',
      rows: ledger.map(r => ({ id: r.id, data: r.data })),
      rules: { kind: 'none' },
    })
  }

  return { docs: collectIndexDocs({ chapters, tables, cards }), incomplete, warnings }
}

/** 字段 AI 可见性变更时清空旧索引，防止已关闭字段的内容仍从旧向量被召回。 */
export async function invalidateIndex(projectId: string): Promise<void> {
  if (!projectId) return
  try {
    await clearProjectVectors(projectId)
  } catch (e) {
    // 清不掉也要让作者知道（否则他还以为旧索引已经废了）
    console.warn('[semantic] 作废旧索引失败（旧内容可能仍会被召回）：', e)
    throw e
  }
}

export interface IndexProgress {
  phase: '收集' | '嵌入' | '写入'
  done: number
  total: number
}

export interface RebuildResult {
  ok: boolean
  /** 本次参与索引的来源数 */
  docs: number
  /** 写入的块数 */
  chunks: number
  /** 因内容未变而跳过的块数 */
  skipped: number
  /** 清理掉的孤儿来源数（章节/条目已删） */
  removed: number
  /** 非致命提醒（如「有来源读失败，本轮跳过了孤儿清理」）—— 界面据此提示作者稍后重跑 */
  warning?: string
  error?: string
}

export interface RebuildOptions {
  projectId: string
  cfg: EmbedConfig
  signal?: AbortSignal
  onProgress?: (p: IndexProgress) => void
  /** 先整库清空再建（换嵌入模型后必须用它 —— 旧向量维度多半不一样） */
  full?: boolean
  /** 单测注入点（生产不传） */
  deps?: {
    /** 收集；返回数组＝视为「完整」，返回 `LoadDocsResult` 可带 `incomplete` 标记 */
    collectDocs?: () => Promise<IndexDoc[] | LoadDocsResult>
    embed?: typeof embedTexts
    index?: (projectId: string) => Promise<VecIndex>
    clear?: (projectId: string) => Promise<void>
    removeRef?: (projectId: string, refId: string) => Promise<void>
    put?: (rows: VecRow[]) => Promise<void>
  }
}

/** 某来源在旧索引里的块哈希（按块序号归位；无法解析的块直接忽略） */
function chunksOfRef(idx: VecIndex, kind: VecKind, refId: string): string[] {
  const prefix = `${kind}::${refId}::`
  const out: string[] = []
  for (const [k, h] of idx.hashes) {
    if (!k.startsWith(prefix)) continue
    const n = Number(k.slice(prefix.length))
    if (Number.isInteger(n) && n >= 0) out[n] = h
  }
  return out
}

/** 来源内容是否与旧索引完全一致（块数一致且逐块 hash 相同） */
function sameAsOld(idx: VecIndex, doc: IndexDoc, chunks: Chunk[]): boolean {
  const old = chunksOfRef(idx, doc.kind, doc.refId)
  if (old.length !== chunks.length) return false
  for (let i = 0; i < chunks.length; i++) {
    if (old[i] !== hashOf(chunks[i].text)) return false
  }
  return true
}

/**
 * 建索引（全量或增量）。
 *
 * 🔴 永不抛：失败收敛成 `{ ok: false, error }` —— 调用方（任务中心）据此提示，
 *    作者可以只重建一次就重试，不必担心把库搞坏（下一次 `full: true` 会清干净重来）。
 */
export async function rebuildIndex(opts: RebuildOptions): Promise<RebuildResult> {
  rebuildRunning = true
  try {
    return await rebuildIndexInner(opts)
  } finally {
    rebuildRunning = false
  }
}

/**
 * 是否有一次「重建索引」正在跑 —— 与「保存后自动索引」互斥用（见 `autoIndexChapterOnce`）。
 * 🔴 两者并发时各自的 `removeByRef` / `putVectors` 会交错（`full` 时还会整库清空），
 *    最终索引可能停在**旧内容**上；同时跑两遍也等于白烧一次嵌入额度。
 */
let rebuildRunning = false

async function rebuildIndexInner(opts: RebuildOptions): Promise<RebuildResult> {
  const { projectId, cfg, signal, onProgress } = opts
  const full = opts.full === true
  const empty: RebuildResult = { ok: false, docs: 0, chunks: 0, skipped: 0, removed: 0 }
  if (!projectId) return { ...empty, error: '缺少项目 id' }
  if (!(cfg.model ?? '').trim()) return { ...empty, error: '未配置嵌入模型名' }

  const injectedCollect = opts.deps?.collectDocs
  const doEmbed = opts.deps?.embed ?? embedTexts
  // 🔴 增量重建读旧索引用**严格版**：`vectorIndex` 读失败会吞成空表 ⇒「读不到」被当成
  //    「没有旧索引」⇒ 全书逐块重新嵌入（白烧配额、毫无提示）。严格版失败即抛，下面如实报错。
  const doIndex = opts.deps?.index ?? vectorIndexStrict
  const doClear = opts.deps?.clear ?? clearProjectVectors
  const doRemoveRef = opts.deps?.removeRef ?? removeByRef
  const doPut = opts.deps?.put ?? putVectors

  onProgress?.({ phase: '收集', done: 0, total: 0 })
  let docs: IndexDoc[] = []
  let incomplete = false
  let collectWarnings: string[] = []
  try {
    if (injectedCollect) {
      const rr = await injectedCollect()
      if (Array.isArray(rr)) docs = rr
      else { docs = rr.docs; incomplete = rr.incomplete; collectWarnings = rr.warnings ?? [] }
    } else {
      const r = await loadIndexDocsDetailed()
      docs = r.docs
      incomplete = r.incomplete
      collectWarnings = r.warnings ?? []
    }
  } catch (e) {
    return { ...empty, error: `收集待索引资料失败：${e instanceof Error ? e.message : String(e)}` }
  }
  // 一条都没读到、而且确实有读失败 ⇒ 别谎报「这本书是空的」
  if (docs.length === 0) {
    return incomplete
      ? { ...empty, error: '读取待索引资料时出错（没能读到任何来源），请重试' }
      : {
        ok: true, docs: 0, chunks: 0, skipped: 0, removed: 0,
        warning: collectWarnings.length > 0 ? collectWarnings.join('；') : undefined,
      }
  }

  let old: VecIndex
  if (full) {
    old = { hashes: new Map(), refs: new Set() }
  } else {
    try {
      old = await doIndex(projectId)
    } catch (e) {
      return { ...empty, error: `读取旧索引失败，已中止重建（避免全书重新嵌入）：${e instanceof Error ? e.message : String(e)}` }
    }
  }

  // 切块 + 增量比对下沉 Worker（🔴 切块只在过滤之后发生，见文件头说明）
  const prepared = await runComputeTask('semantic:prepareChunks', {
    docs,
    oldHashes: Array.from(old.hashes.entries()),
    full,
  })
  const pending: { doc: IndexDoc; chunks: Chunk[] }[] = prepared.pending
  const liveRefs = new Set<string>(prepared.liveRefs)
  const skipped = prepared.skipped

  // 孤儿清理：旧索引里有、本次已不存在的来源（章节被删 / 条目被删）
  // 🔴 不清理的后果是**召回已删除的内容** —— 那是真 bug，不是浪费空间。
  // 🔴🔴 但清理的前提是「本轮收集是完整的」：有来源读失败时 liveRefs 不完整，
  //    此时清理 = 把「读不到」当成「已删除」，会静默删掉整章 / 整表的向量。宁可这轮不清。
  let removed = 0
  const skippedOrphanClean = !full && incomplete
  if (!full && !incomplete) {
    for (const ref of old.refs) {
      if (liveRefs.has(ref)) continue
      const { kind, refId } = splitRefKey(ref)
      if (!kind || !refId) continue
      try {
        await doRemoveRef(projectId, refId)
        removed++
      } catch {
        /* 单条清理失败不阻断整体 */
      }
    }
  }

  // 嵌入（按批次走，便于报真实进度）
  const texts: string[] = []
  const slots: { doc: IndexDoc; chunk: Chunk }[] = []
  for (const p of pending) {
    for (const c of p.chunks) {
      texts.push(c.text)
      slots.push({ doc: p.doc, chunk: c })
    }
  }
  const total = texts.length
  const rows: VecRow[] = []
  let embedded = 0
  for (let i = 0; i < total; i += EMBED_BATCH) {
    if (signal?.aborted) return { ok: false, docs: docs.length, chunks: rows.length, skipped, removed, error: '已取消' }
    const batch = texts.slice(i, i + EMBED_BATCH)
    let r
    try {
      r = await doEmbed(batch, cfg, signal)
    } catch (e) {
      return { ok: false, docs: docs.length, chunks: rows.length, skipped, removed, error: e instanceof Error ? e.message : String(e) }
    }
    if (!r.ok || !r.vectors) {
      return { ok: false, docs: docs.length, chunks: rows.length, skipped, removed, error: r.error ?? '嵌入失败' }
    }
    for (let j = 0; j < batch.length; j++) {
      const slot = slots[i + j]
      const vec = r.vectors[j]
      if (!slot || !vec || vec.length === 0) continue
      rows.push(makeVecRow({
        projectId,
        kind: slot.doc.kind,
        refId: slot.doc.refId,
        chunkIdx: slot.chunk.idx,
        text: slot.chunk.text,
        title: slot.doc.title,
        hash: hashOf(slot.chunk.text),
        vec: toVectorBuffer(vec),
        dim: vec.length,
        model: cfg.model.trim(),
        secret: slot.doc.secret,
        ...(slot.doc.basis ? { basis: slot.doc.basis } : {}),
      }))
    }
    embedded = Math.min(i + EMBED_BATCH, total)
    onProgress?.({ phase: '嵌入', done: embedded, total })
  }

  onProgress?.({ phase: '写入', done: 0, total: rows.length })
  try {
    if (full) await doClear(projectId)
    // 逐来源先删后写：章节变短时，旧的长块不会被留成孤儿
    const refsToRewrite = new Set(pending.map(p => refKeyOf(p.doc.kind, p.doc.refId)))
    for (const ref of refsToRewrite) {
      const { refId } = splitRefKey(ref)
      if (refId) await doRemoveRef(projectId, refId)
    }
    await doPut(rows)
  } catch (e) {
    return { ok: false, docs: docs.length, chunks: rows.length, skipped, removed, error: `写入索引失败：${e instanceof Error ? e.message : String(e)}` }
  }
  onProgress?.({ phase: '写入', done: rows.length, total: rows.length })

  const warnings = [...collectWarnings]
  if (skippedOrphanClean) {
    warnings.push('部分来源读取失败：本轮已跳过「清理已删除来源」，索引可能残留已删内容，建议稍后重跑一次')
  }

  return {
    ok: true, docs: docs.length, chunks: rows.length, skipped, removed,
    warning: warnings.length > 0 ? warnings.join('；') : undefined,
  }
}

// （`indexOneDoc` 已移到 `indexDoc.ts` —— 它对 db 零依赖，供知识库 #017 复用；
//   本文件顶部已 import 并原样再导出，调用点无需改动。）

/** `autoIndexChapter` 的注入点（生产不传；单测用来绕开真实库与真实嵌入） */
export interface AutoIndexDeps {
  loadSettings?: typeof loadEmbeddingSettings
  resolveConfig?: typeof resolveEmbedConfig
  /** 索引导读（**只读轻量游标字段**，不碰 vec）—— 兼作「索引建过没有」与「内容变没变」两个判据 */
  index?: typeof vectorIndex
  chapters?: typeof db.getAllChapters
  indexOne?: typeof indexOneDoc
  /** 当前项目 id（默认读库；单测注入，否则 Node 环境拿不到项目会直接早退） */
  projectId?: () => string
  /** 3.5.5：能力探测（ACP 模式下嵌入发不出去，自动索引直接跳过） */
  capability?: () => Promise<{ mode: 'semantic' | 'keyword' | 'off' }>
}

// 同一章的自动索引**串行跑**，在飞期间的重复请求合并成「跑完再补一次」。
// 🔴 为什么必须串行：两轮 `indexOneDoc` 并发时，各自的 `removeByRef` / `putVectors` 会交错，
//    真出事的那种排布是「A 删 → B 删 → B 写 → A 写」—— 后写的 A 带着**更旧**的正文，
//    索引就停在旧内容上。同时跑两遍也等于白烧一次嵌入额度。
// 「尾随补跑一次」而不是简单丢弃：丢弃会让**最后一次**保存的内容永远进不了索引。
const autoRunning = new Set<string>()
const autoDirty = new Set<string>()

/**
 * 章节保存后自动更新本章索引（默认关，永不抛、不阻塞保存）。
 * 四重守卫防误烧额度：开关启用、模型已配置、索引已存在、本章内容确有变化。
 */
export async function autoIndexChapter(chapterId: string, deps?: AutoIndexDeps): Promise<void> {
  if (!chapterId) return
  if (autoRunning.has(chapterId)) { autoDirty.add(chapterId); return }
  autoRunning.add(chapterId)
  try {
    do {
      autoDirty.delete(chapterId)
      await autoIndexChapterOnce(chapterId, deps)
    } while (autoDirty.has(chapterId))
  } finally {
    autoRunning.delete(chapterId)
    autoDirty.delete(chapterId)
  }
}

/** 单轮：守卫 → 早退 → 真正重建这一章的索引（**永不抛**，见 `autoIndexChapter` 说明） */
async function autoIndexChapterOnce(chapterId: string, deps?: AutoIndexDeps): Promise<void> {
  try {
    // 🔴 有「重建索引」在跑就跳过这一轮：两者并发会交错写同一批向量块（见 `rebuildRunning`）。
    //    重建本就是全书的活，跑完再存一次即入索引，不值得冒「索引停在旧内容」的险。
    if (rebuildRunning) return
    const s = await (deps?.loadSettings ?? loadEmbeddingSettings)()
    if (!s.autoIndexOnSave) return
    // 🔴 3.5.5：ACP 模式下嵌入请求发不出去。不在这里早退的话，**每次保存**都会走一遍
    //    「切块 → 尝试嵌入 → 被模式租约拒绝 → 吞掉异常」的完整流程 —— 结果永远一样，
    //    纯粹白费读库与切块，还会在控制台刷一串 warn 把真正的问题埋掉。
    const cap = await (deps?.capability ?? semanticCapability)()
    if (cap.mode !== 'semantic') return
    const cfg = await (deps?.resolveConfig ?? resolveEmbedConfig)(s)
    if (!cfg) return
    const projectId = (deps?.projectId ?? db.getCurrentProjectId)()
    if (!projectId) return

    // ③ 没建过索引就不自作主张 —— 用 `vectorIndex`（游标只带 id / hash / refId 这类轻量字段）
    //    而**不是** `vectorStats`：后者走 `idbLoad`，会把整个项目的 vec buffer 全读回来反序列化
    //    （大库十几 MB），而这里要回答的只是「索引存在吗」。
    const idx = await (deps?.index ?? vectorIndex)(projectId)
    if (idx.refs.size === 0) return

    const chapters = await (deps?.chapters ?? db.getAllChapters)().catch(() => [])
    const ch = chapters.find(c => c.id === chapterId)
    if (!ch) return
    const text = chapterIndexText(ch)
    const doc: IndexDoc = {
      kind: 'chapter', refId: ch.id, title: ch.title?.trim() || '未命名章节', text, secret: false,
    }

    // ④ 内容与旧索引逐块一致 ⇒ **一个嵌入请求都不发**（改状态 / 改排序 / 重存同一份稿都走这条）
    const chunks = chunkChapter(text)
    if (chunks.length > 0 && sameAsOld(idx, doc, chunks)) return

    await (deps?.indexOne ?? indexOneDoc)(doc, projectId, cfg)
  } catch (e) {
    // 索引坏了绝不影响存稿 —— 作者甚至不该知道这件事失败了
    console.warn('[semantic] 自动更新本章索引失败（不影响保存）：', e)
  }
}

export interface IndexStatus {
  stats: VecStats | null
  /** 索引与当前嵌入模型是否匹配（不匹配 ⇒ 召回会整体返回空） */
  fresh: boolean
  reason: string
}

/**
 * 索引状态（界面用）。
 * ⚠️ 只比对 `stats.model`（最近一次写入的模型名）而**不逐行扫** —— 逐行扫要读全部行，
 *    对一个"打开面板就要显示"的查询来说太贵。行级守卫仍然在 `recall.checkIndexFreshness`，
 *    两道加起来：界面提示靠这里，实际召回安全靠那边。
 */
export async function indexStatus(projectId: string, cfg: EmbedConfig | null): Promise<IndexStatus> {
  const stats = await vectorStats(projectId)
  if (!stats || stats.chunks === 0) return { stats: stats, fresh: false, reason: '尚未建立索引' }
  // 🔴 Q2：升级前建的索引没有字段授权依据，召回侧会整块隔离 —— 界面必须提示重建，
  //    不能显示「索引可用」然后让作者纳闷为什么召回是空的。
  if (stats.baseless > 0) {
    return { stats, fresh: false, reason: `索引缺少字段权限依据（${stats.baseless} 块，升级前的旧索引），请重建` }
  }
  if (!cfg) return { stats, fresh: false, reason: '未选择嵌入模型' }
  if (stats.model !== (cfg.model ?? '').trim()) return { stats, fresh: false, reason: '嵌入模型已变更，请重建索引' }
  return { stats, fresh: true, reason: '' }
}
