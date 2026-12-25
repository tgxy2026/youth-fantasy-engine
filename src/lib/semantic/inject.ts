// ============ 语义检索 · 上下文注入 ============
//
// 把「召回」包装成「一段可直接 push 进上下文的文本」。
//
// 为什么单独一层（而不是塞进 `aiContext`）：
//   `aiContext.ts` 已是近 900 行的文件（贴着结构闸门的软限），而这一段要读库、要调嵌入、
//   要渲染格式 —— 塞进去只会让它更难读。放这里之后 `aiContext` 只需加三行调用。
//
// 🔴 依赖方向：`inject → {db, recall, settings}`，**不 import `aiContext`** ——
//    因为 `indexer → aiContext`（要用 S/D 判据），若这里再反向 import 就成环了。
//    （`aiContext` 能安全 import 本文件，正是因为它只出不进。）

import * as db from '@/lib/db'
import { clipText } from '@/lib/editor/textClip'
import { keywordRecallRelevant, recallRelevant, type RecallHit } from '@/lib/semantic/recall'
import { filterRecallHitsByPermission } from '@/lib/semantic/gate'
import type { VecKind } from '@/lib/semantic/store'
import { resolveEmbedConfig } from '@/lib/semantic/settings'
import { semanticCapability, type SemanticCapability } from '@/lib/semantic/capability'
import {
  extractQueryTerms, gatherKnownNames, hitKey, hybridRecallRelevant,
  type HybridRecallDeps,
} from '@/lib/semantic/hybridRecall'
import type { FtsSearchHit } from '@/lib/storage/storeOps'
import type { CardRecord, Chapter, Project, TableRow } from '@/lib/types'

/** 混合召回段表头：区分「语义 + 全文」「仅 FTS5」—— 不给错误的置信暗示 */
const HYBRID_HEADER =
  '（结合**语义向量**与**本地全文 FTS5** 两路检索、按融合排名从全书捞出的片段，供判断前文与设定是否一致）'
const FTS_HEADER =
  '（按**本地全文 FTS5** 匹配到的片段 —— 命中的是字面出现过的专名/关键词，供判断前文与设定是否一致）'

/** 命中类别的显示名（渲染召回段时标「这条来自哪儿」） */
const RECALL_KIND_LABEL: Record<VecKind, string> = {
  chapter: '章节', setting: '设定', summary: '摘要', kb: '资料', tavern: '对话',
}

/** 查询文本取焦点章正文的前多少字（摘要已给出主题，正文前段补"当下的语感与场景"） */
const SEMANTIC_QUERY_CHARS = 900

export interface SemanticInjectOptions {
  projectId: string
  focusChapterId: string
  /** 角色视角：剔除 S 级来源（D 级在索引阶段就不存在了） */
  hideSecretRows?: boolean
  /** 叙事锚点白名单（只对章节类命中生效） */
  allowChapterIds?: Set<string> | null
  /** 4.1.0 合集篇目隔离：非章节命中只保留这些设定行/卡片 id（无公共层；不传 = 不限制） */
  allowRefIds?: Set<string> | null
  /**
   * 角色视角：从 FTS5 路剔除的作者侧页签（伏笔 / 爽点等未来向资料）。
   * 向量/关键词路的页签隔离在索引阶段已完成，这里只补 FTS 这一路。
   */
  denyTabIds?: Set<string> | null
  /** 最多注入几条，默认 6 */
  limit?: number
  signal?: AbortSignal
  /** 单测注入点（生产不传） */
  deps?: {
    loadChapters?: () => Promise<{ id: string; title?: string; summary?: string; content?: string }[]>
    /** 3.5.5：能力探测（ACP 模式下走关键词降级） */
    capability?: () => Promise<SemanticCapability>
    resolveConfig?: typeof resolveEmbedConfig
    recall?: typeof recallRelevant
    keywordRecall?: typeof keywordRecallRelevant
    filterHits?: typeof filterRecallHitsByPermission
    /** 3.9.0：原生 FTS5 路（未传则按 db.hasNativeFtsSearch 判断） */
    hasNativeFts?: () => boolean
    searchFts?: (projectId: string, query: string, limit: number) => Promise<FtsSearchHit[] | null>
    knownNames?: () => Promise<string[]>
    getChapter?: (id: string) => Promise<Chapter | undefined>
    getTableRows?: (pid: string, tabId: string) => Promise<TableRow[]>
    getCardRecords?: (pid: string, tabId: string) => Promise<CardRecord[]>
    getProject?: (pid: string) => Promise<Project | undefined>
  }
}

/**
 * 焦点章的查询文本：标题 + 摘要 + 正文前段。
 * 空章（没标题也没正文）返回空串 ⇒ 调用方直接跳过（拿不出查询就别发请求）。
 */
export function focusQueryOf(
  c: { title?: string; summary?: string; content?: string } | null | undefined,
  chars: number = SEMANTIC_QUERY_CHARS,
): string {
  if (!c) return ''
  const head = `${c.title ?? ''}\n${c.summary ?? ''}`.trim()
  const body = (c.content ?? '').trim().slice(0, Math.max(0, chars))
  return [head, body].filter(Boolean).join('\n').trim()
}

/**
 * 命中 → 可注入文本（**纯函数**，渲染格式改动只在这里）。
 *
 * @param header     可换（自由对话用的是另一句话）
 * @param scoreLabel 🔴 分数的名字必须说实话：语义模式是余弦「相似度」，
 *                   关键词降级模式是词面「匹配度」。两者量纲不同，
 *                   降级时仍写「相似度 0.12」等于给模型一个错误的置信暗示。
 */
export function renderRecallHits(
  hits: RecallHit[],
  header = '（按语义相似度从全书捞出的片段，供判断前文与设定是否一致）',
  scoreLabel = '相似度',
): string {
  if (hits.length === 0) return ''
  const lines = [header]
  for (const h of hits) {
    const label = RECALL_KIND_LABEL[h.kind] ?? '资料'
    const name = (h.title || '未命名').trim()
    lines.push(`◆ ${label}｜${name}（${scoreLabel} ${h.score.toFixed(2)}）`)
    lines.push(clipText(h.text, 400, true))
  }
  return lines.join('\n')
}

/** 关键词降级模式下的默认表头（明说"这是词面匹配，不是语义"） */
export const KEYWORD_RECALL_HEADER =
  '（按**字面用词**从全书匹配到的片段 —— 当前用的是本地关键词降级，只能命中用词相近的内容，换种说法就匹配不到。供判断前文与设定是否一致）'

/**
 * 构造〖语义召回〗段。**永不抛**、拿不到东西返回空串 —— 调用方只管"空就不 push"。
 *
 * 静默跳过的四种情况（都是常态，不是错误）：
 *   ① 没配嵌入模型；② 焦点章不存在 / 空章；③ 索引为空；④ 嵌入或索引调用失败。
 *
 * 3.5.5 起多一条：**ACP 模式下嵌入发不出去**（模型请求全经 Agent），此时改走
 * `keywordRecallRelevant` 做本地词面匹配 —— 召回率会下降，但不会静默归零。
 * 返回的段落表头与分数名会标明「关键词降级 / 匹配度」，模型与作者都能看出这不是语义结果。
 */
export async function buildSemanticRecallBlock(opts: SemanticInjectOptions): Promise<string> {
  try {
    const cap = await (opts.deps?.capability ?? semanticCapability)()
    // 🔴 3.9.0：桌面 / 便携端即便没配嵌入模型，只要有原生 FTS5 就仍能召回。
    const hasFts = (opts.deps?.hasNativeFts ?? db.hasNativeFtsSearch)()
    const byKeyword = cap.mode === 'keyword'

    // 语义模式下才需要嵌入配置（关键词 / 仅 FTS 路都不发嵌入请求）
    let cfg = null as Awaited<ReturnType<typeof resolveEmbedConfig>>
    if (cap.mode === 'semantic') {
      cfg = await (opts.deps?.resolveConfig ?? resolveEmbedConfig)()
    }

    // 既无嵌入、又无原生 FTS5、也不是关键词降级 ⇒ 才真的没有召回手段
    if (cap.mode === 'off' && !hasFts) return ''
    if (cap.mode === 'semantic' && !cfg && !hasFts) return ''

    const loadChapters = opts.deps?.loadChapters ?? db.getAllChapters
    const chapters = await loadChapters().catch(() => [])
    const focus = chapters.find(c => c.id === opts.focusChapterId)
    const query = focusQueryOf(focus)
    if (!query) return ''

    // FTS5 路的关键词：已知专名（全项目）命中焦点文本 + 标题实词
    let terms: string[] = []
    if (hasFts) {
      try {
        const knownNames = await (opts.deps?.knownNames ?? (() => gatherKnownNames(opts.projectId)))()
        terms = extractQueryTerms({
          title: focus?.title,
          summary: focus?.summary,
          tail: (focus?.content ?? '').slice(-900),
          knownNames,
        })
      } catch {
        terms = []
      }
    }

    const hybridDeps: HybridRecallDeps = {
      hasNativeFts: opts.deps?.hasNativeFts,
      searchFts: opts.deps?.searchFts,
      getChapter: opts.deps?.getChapter,
      getTableRows: opts.deps?.getTableRows,
      getCardRecords: opts.deps?.getCardRecords,
      getProject: opts.deps?.getProject,
      recallVector: opts.deps?.recall,
      recallKeyword: opts.deps?.keywordRecall,
    }

    const hybrid = await hybridRecallRelevant({
      projectId: opts.projectId,
      queryText: query,
      terms,
      topK: opts.limit,
      hideSecretRows: opts.hideSecretRows === true,
      allowChapterIds: opts.allowChapterIds ?? null,
      allowRefIds: opts.allowRefIds ?? null,
      // 🔴 焦点章自己不进召回：它的正文此刻正在提示里。
      excludeRefIds: new Set([opts.focusChapterId]),
      mode: cap.mode,
      vectorCfg: cfg,
      denyTabIds: opts.denyTabIds ?? null,
      signal: opts.signal,
    }, hybridDeps)

    const filterHits = opts.deps?.filterHits ?? filterRecallHitsByPermission
    const gateOpts = {
      projectId: opts.projectId,
      hideSecretRows: opts.hideSecretRows === true,
      chapterIds: new Set(chapters.map(c => c.id)),
    }

    const inPiece = (h: RecallHit) => !opts.allowRefIds || h.kind === 'chapter' || opts.allowRefIds.has(h.refId)
    // 有 FTS 命中：向量 / 关键词块仍需过权限闸；FTS 命中已在实时校验中复核（无需再 gate）
    if (hybrid.ftsHits.length > 0) {
      const gatedBase = await filterHits(hybrid.baseHits, gateOpts)
      const allowed = new Set<string>([
        ...hybrid.ftsHits.map(hitKey),
        ...gatedBase.map(hitKey),
      ])
      const finalHits = hybrid.hits.filter(h => allowed.has(hitKey(h)) && inPiece(h))
      if (finalHits.length === 0) return ''
      if (hybrid.usedVector) return renderRecallHits(finalHits, HYBRID_HEADER, '综合相关度')
      return renderRecallHits(finalHits, FTS_HEADER, '全文匹配')
    }

    // 无 FTS：原有两路（语义 / 关键词降级），权限闸与渲染口径保持一字不差
    const allowed = (await filterHits(hybrid.baseHits, gateOpts)).filter(inPiece)
    return byKeyword
      ? renderRecallHits(allowed, KEYWORD_RECALL_HEADER, '匹配度')
      : renderRecallHits(allowed)
  } catch {
    return ''
  }
}
