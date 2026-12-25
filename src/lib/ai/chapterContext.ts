/**
 * 章节侧上下文素材（从 `aiContext.ts` 拆出的，2026-11-28 · 3.8.0 拆分收尾）。
 *
 * 【为什么拆】`aiContext.ts` 在 3.8.0 收官后仍有 1140 行，处在 structureGates 800–1200
 *   软上限区间。章节清单 / 正文取用 / 角色名单 / 续写素材 / 相关章节召回这几块都只依赖
 *   chapters + volumes + 章的台账，和「页签资料装配」互不相干，整块下沉后两边各自单一职责。
 *
 * 🔴 搬动时逐条保住的红线：
 *   · 叙事序唯一真源 `flattenAll`（含孤儿章垫底），不许手写 `[...flattenChapters, ...orphans]`；
 *   · 锚点裁剪在锚点找不到时**不裁剪**（宁可多带，不要把上下文清空）；
 *   · 角色名单剔除 D 级（终结 / 弃用），别称一并纳入；
 *   · 续写焦点章找不到 ⇒ `found: false`，由调用方提示作者，绝不硬发；
 *   · 相关章节召回的人物共现 / 叙事邻接打分口径保持原样。
 *
 * 为了不打断既有 import 路径，`aiContext.ts` 会原样 re-export 本文件的公开函数。
 */
import * as db from '@/lib/db'
import { readAliases } from '@/lib/settings/aliases'
import { splitNames } from '@/lib/audit/audit'
import { clipText } from '@/lib/editor/textClip'
import { sortChapters, flattenChapters, flattenAll, orphanChapters, chapterSeqMap } from '@/lib/outline/chapterSeq'
import { pickContinuationSources, type ContinuationPickOpts } from '@/lib/editor/continuationPick'
import { tabVisible, type VisCtx, TABS } from '@/lib/schema'
import { isPrunedForAI } from '@/lib/ai/secrecy'
import { filterRowsInPiece } from '@/lib/collection/scope'
import type { Chapter, Volume } from '@/lib/types'

/** 4.1.0 合集：章节类素材只用指定篇目（空 pieceId = 不带任何章节） */
export interface PieceChapterScope { pieceId: string }

function restrictToPiece(vols: Volume[], chs: Chapter[], scope?: PieceChapterScope): [Volume[], Chapter[]] {
  if (!scope) return [vols, chs]
  const target = (scope.pieceId ?? '').trim()
  if (!target) return [[], []]
  const kept = vols.filter(v => v.id === target)
  const ids = new Set(kept.map(v => v.id))
  return [kept, chs.filter(c => ids.has(c.volumeId))]
}

/**
 * 4.1.0：未显式传 scope 时，短篇小说合集按焦点章所在卷自动派生（有焦点章派生、无焦点不带章节）。
 * 普通项目 / 散文合集返回 undefined，保持改造前口径。
 */
async function autoPieceScope(projectId: string, focusChapterId?: string, explicit?: PieceChapterScope): Promise<PieceChapterScope | undefined> {
  if (explicit) return explicit
  try {
    const proj = await db.getProject(projectId)
    const kind = proj?.collection?.kind
    if (kind !== 'short-story' && kind !== 'essay') return undefined
    if (!focusChapterId) return { pieceId: '' }
    const chs = await db.getChaptersFor(projectId)
    return { pieceId: chs.find(c => c.id === focusChapterId)?.volumeId ?? '' }
  } catch {
    return undefined
  }
}

function clip(s: string, n: number): string {
  return clipText(s, n, true) // 压空白再截断 —— 见 lib/textClip.ts
}

/**
 * 把叙事序列表截到锚点章为止（含锚点本身）。
 * ⚠️ 锚点找不到时**不裁剪** —— 宁可多带，也不要把上下文清空（锚点章被删属异常情况）。
 */
function cutListAtAnchor<T extends { id: string }>(list: T[], anchorId?: string): T[] {
  if (!anchorId) return list
  const i = list.findIndex(c => c.id === anchorId)
  if (i < 0) return list
  return list.slice(0, i + 1)
}

/** 锚点及其之前全部章节的 id 集合（用于过滤「相关章节召回」）。返回 null = 无法判定，调用方跳过过滤。 */
export async function idsUpToAnchor(anchorId: string): Promise<Set<string> | null> {
  try {
    const [vols, chs] = await Promise.all([db.getAllVolumes(), db.getAllChapters()])
    // 🔴 走唯一真源（含孤儿章垫底）：原先这里手写 `[...flattenChapters(), ...orphans]`
    const flat = flattenAll(vols, chs)
    const i = flat.findIndex(c => c.id === anchorId)
    if (i < 0) return null
    return new Set(flat.slice(0, i + 1).map(c => c.id))
  } catch {
    return null
  }
}

/** 章节清单：卷 → 章（标题 / 字数 / 摘要），不含正文 */
export async function buildChapterDigest(maxChapters = 200, anchorChapterId?: string, scope?: PieceChapterScope): Promise<string> {
  let vols: Volume[] = []
  let chs: Chapter[] = []
  try {
    ;[vols, chs] = await Promise.all([db.getAllVolumes(), db.getAllChapters()])
    if (scope) { [vols, chs] = restrictToPiece(vols, chs, scope) }
  } catch {
    return ''
  }
  if (chs.length === 0) return ''
  const lines: string[] = []
  // 必须按 (卷序, 章序) 展平：order 是卷内序号，直接全局按 order 排会把各卷同序号的章
  // 交错在一起，超过 maxChapters 截断时砍掉的子集也是错的（与 getChapterTexts 同源问题）。
  // 孤儿章（volumeId 指向不存在的卷）追加在叙事序末尾参与截断，否则会被 maxChapters 静默吞掉。
  // 🔴 全书叙事序（含孤儿章垫底）：走唯一真源，与导出 / 编辑器伴写 / 酒馆锚点同口径
  const sorted = flattenAll(vols, chs)
  // 酒馆模式：锚点裁剪 —— 只列到锚点章为止（之后再发生的事，此刻的角色不可能知道）
  const cut = cutListAtAnchor(sorted, anchorChapterId)
  const listed = cut.slice(0, maxChapters)
  const byVol = new Map<string, Chapter[]>()
  for (const c of listed) {
    const arr = byVol.get(c.volumeId) ?? []
    arr.push(c)
    byVol.set(c.volumeId, arr)
  }
  const volOrder = [...vols].sort((a, b) => a.order - b.order)
  const emit = (title: string, items: Chapter[]) => {
    if (items.length === 0) return
    lines.push(title)
    for (const c of items) {
      const sum = c.summary?.trim() ? ` — ${clip(c.summary, 120)}` : ''
      lines.push(`  ${c.title || '未命名章节'}（${c.wordCount || 0}字·${c.status}）${sum}`)
    }
  }
  for (const v of volOrder) emit(`◆ ${v.title || '未命名卷'}`, byVol.get(v.id) ?? [])
  // 孤儿章判定走唯一真源（口径与 flattenAll 同源）
  emit('◆ 未分卷', orphanChapters(vols, listed))
  if (cut.length > listed.length) lines.push(`（另有 ${cut.length - listed.length} 章未列出）`)
  return lines.join('\n')
}

/**
 * 已建档的角色姓名清单。
 * 用途：告诉模型「人物列只能填这些名字」，避免整理出「黑衣男子」「那个少年」这类无主人物。
 */
export async function loadCharacterNames(ctx: VisCtx = { type: 'full', features: [] }, scope?: PieceChapterScope): Promise<string[]> {
  const npcDef = TABS.find(t => t.id === 'char-npc')
  // NPC 页签「可见」才纳入：此处不可写成 !tabVisible —— 那会让完整项目反而丢掉全部 NPC 姓名
  const showNpc = npcDef ? tabVisible(npcDef.id, ctx) : false
  const ids = ['char-main', 'char-secondary', ...(showNpc ? ['char-npc'] : [])]
  // 短篇小说合集：按调用方传入的篇目范围过滤（未传时按 ctx 的当前篇目；普通项目 scope 为 undefined，行为不变）
  const effScope = scope ?? (ctx.collection === 'short-story' ? { pieceId: ctx.collectionPieceId ?? '' } : undefined)
  const out = new Set<string>()
  for (const id of ids) {
    try {
      const allRows = await db.getCardRecords(id)
      for (const r of (effScope ? filterRowsInPiece(allRows, effScope.pieceId) : allRows)) {
        // 🔴 D 级（终结 / 弃用）不进名单：这份名单是喂给 AI 的候选值 / 判重依据，
        //    带上它就等于告诉模型"这个已弃用的人物还在用"（连带别称也一并跳过）。
        if (isPrunedForAI(r.data)) continue
        if (r.name?.trim()) out.add(r.name.trim())
        // v1.6：别称一并纳入——模型识别正文/关系里的别称，且不会把它当成无主人物
        for (const a of readAliases(id, r.data)) out.add(a)
      }
    } catch { /* 单个页签读失败就跳过 */ }
  }
  return [...out]
}

/** 取指定章节的完整正文（AI 整理 / 校对用），带总字符上限 */
export async function getChapterTexts(ids: string[], charCap = 20000, scope?: PieceChapterScope): Promise<string> {
  if (ids.length === 0) return ''
  let chs: Chapter[] = []
  let vols: Volume[] = []
  try {
    ;[chs, vols] = await Promise.all([db.getAllChapters(), db.getAllVolumes()])
    if (scope) { [vols, chs] = restrictToPiece(vols, chs, scope) }
  } catch {
    return ''
  }
  // 必须按 (卷序, 章序) 排：order 是卷内序号，卷二第 1 章的 order 同样是 0，
  // 只按 order 排会让跨卷勾选的正文顺序错乱（1.9.2 修复）。
  const pick = sortChapters(
    vols,
    ids.map(id => chs.find(c => c.id === id)).filter((c): c is Chapter => !!c),
  )
  const out: string[] = []
  // 正文头带全局派生章号：模型引用「第N章」时与台账/时间线口径一致；
  // 「不计入序号」的章（seq=0）只给标题，避免模型臆造编号。
  const seqs = chapterSeqMap(vols, chs)
  let used = 0
  for (const c of pick) {
    const seq = seqs.get(c.id) ?? 0
    const head = `〖${seq > 0 ? `第${seq}章 · ` : ''}${c.title || '未命名章节'}〗\n`
    const room = charCap - used - head.length
    if (room <= 200) {
      out.push(`（其余章节因长度限制未带入）`)
      break
    }
    const body = c.content.length > room ? c.content.slice(0, room) + '…（本章后续因长度限制截断）' : c.content
    out.push(head + body)
    used += head.length + body.length
  }
  return out.join('\n\n')
}

/** 取最近 n 章有正文的章节（按真实叙事序），供「AI 深度审计」等全书级检查喂正文 */
export async function getRecentChapterTexts(n = 6, charCap = 16000, scope?: PieceChapterScope): Promise<string> {
  try {
    const [allVols, allChs] = await Promise.all([db.getAllVolumes(), db.getAllChapters()])
    const [vols, chs] = restrictToPiece(allVols, allChs, scope)
    const ids = flattenChapters(vols, chs).filter(c => c.content.trim()).slice(-n).map(c => c.id)
    return getChapterTexts(ids, charCap, scope)
  } catch {
    return ''
  }
}

/** 续写章节素材（2.9.2 · ③）—— 三块各自独立，见 `ContinuationPickOpts` */
export interface ContinuationSources {
  /** 焦点章是否找到（false ⇒ 其余字段全空，调用方须据此提示作者） */
  found: boolean
  /** 本章及前若干章的摘要（已拼成文本；空串表示没取到） */
  summaries: string
  /** 摘要区间里有章但未填摘要的数量（「不静默丢」） */
  missingSummaries: number
  /** 当前章之前若干章的正文（已拼成文本；每章取末尾，兼作衔接参照） */
  prevTexts: string
  /** 勾了但未带入的章数（空章 / 超字符上限） */
  droppedPrevTexts: number
}

const EMPTY_CONTINUATION_SOURCES: ContinuationSources = {
  found: false, summaries: '', missingSummaries: 0, prevTexts: '', droppedPrevTexts: 0,
}

/**
 * 颉文姬 · 「续写」的章节素材。
 *
 * 三块（各自独立开关，选项见 `continuationPick.ts`）：
 *   · summaries —— 本章及前若干章的「章节压缩摘要」
 *   · prevTexts —— 当前章之前若干章的正文（最吃预算；**每章取末尾**，兼作衔接参照 ——
 *     2026-10-09 起「上一章结尾」并入了这一项）
 *
 * 🔴 焦点章必须在叙事序里找得到，否则 `found: false` —— 调用方要据此提示作者，
 *    而不是当「没有素材」硬发（那会让模型凭空编）。
 * 🔴 与 `findRelatedChapters` 同口径：孤儿章（volumeId 指向不存在的卷）也并入叙事序，
 *    否则焦点章本身是孤儿时永远挑不到素材。
 */
export async function getContinuationSources(
  focusChapterId: string,
  opts: ContinuationPickOpts = {},
  scope?: PieceChapterScope,
): Promise<ContinuationSources> {
  try {
    const [allVols, allChs] = await Promise.all([db.getAllVolumes(), db.getAllChapters()])
    const effScope = scope ?? await autoPieceScope(db.getCurrentProjectId(), focusChapterId)
    const [vols, chs] = restrictToPiece(allVols, allChs, effScope)
    const flat = flattenAll(vols, chs)
    const pick = pickContinuationSources(
      flat.map(c => ({ id: c.id, title: c.title, summary: c.summary ?? '', content: c.content ?? '' })),
      focusChapterId,
      opts,
    )
    if (!pick.found) return { ...EMPTY_CONTINUATION_SOURCES }
    return {
      found: true,
      summaries: pick.summaries.map(s => `◆ ${s.title}：${s.summary}`).join('\n'),
      missingSummaries: pick.missingSummaries,
      prevTexts: pick.prevTexts.map(t => `〖${t.title}〗\n${t.content}`).join('\n\n'),
      droppedPrevTexts: pick.droppedPrevTexts,
    }
  } catch {
    return { ...EMPTY_CONTINUATION_SOURCES }
  }
}

/**
 * #015 相关章节召回：找出与指定章节最相关的若干章（按真实叙事序返回）。
 *
 * 为什么需要：AI 上下文有长度预算，长篇时章节清单往往只能塞进开头一部分，
 * 于是写到第 300 章时，模型看到的「前文」还是第 1～20 章 —— 诊断自然失准。
 * 与其平铺截断，不如优先带与「当前这章」真正相关的章节。
 *
 * 打分规则：
 *   · 人物共现 ×2 —— 取自章节台账的「出场人物」字段（数据驱动，比解析章节标题可靠）
 *   · 叙事邻接加成 —— 紧邻的前后章 +2，隔一章 +1（连续性校验最吃这一档）
 * 台账未登记时退化为「正文中出现过的角色名」共现，仍好过纯截断。
 */
export async function findRelatedChapters(focusChapterId: string, limit = 8, scope?: PieceChapterScope): Promise<Chapter[]> {
  let vols: Volume[] = []
  let chs: Chapter[] = []
  try {
    ;[vols, chs] = await Promise.all([db.getAllVolumes(), db.getAllChapters()])
    const effScope = scope ?? await autoPieceScope(db.getCurrentProjectId(), focusChapterId)
    if (effScope) { [vols, chs] = restrictToPiece(vols, chs, effScope) }
  } catch {
    return []
  }
  // 🔴 孤儿章（volumeId 指向不存在的卷）必须并入叙事序，与 `buildChapterDigest` / `idsUpToAnchor`
  //    口径一致：否则焦点章本身是孤儿时 `findIndex` 找不到、召回整体失效；
  //    其他孤儿章也会被排除在候选之外（明明写过的章却永远不进"相关章节"）。
  //    ⇒ 直接调唯一真源 `flattenAll`（2026-10-17 收敛，原为手写拼接）
  const flat = flattenAll(vols, chs)
  const idx = flat.findIndex(c => c.id === focusChapterId)
  if (idx < 0 || flat.length <= 1) return []

  // 台账只读一次：既取焦点章的实体，也建好各章实体表
  let rows: { id: string; data?: Record<string, string> }[] = []
  try {
    rows = (await db.getAllChapterLedgerRows()) as unknown as { id: string; data?: Record<string, string> }[]
  } catch {
    rows = []
  }
  const entityOf = new Map<string, Set<string>>()
  for (const r of rows) entityOf.set(String(r.id), new Set(splitNames(r?.data?.['出场人物'])))

  const focusEntities = entityOf.get(`ch-${focusChapterId}`) ?? new Set<string>()
  // 台账没登记 → 退化为焦点章正文里出现过的角色名
  if (focusEntities.size === 0) {
    try {
      const names = await loadCharacterNames(undefined, scope)
      const text = `${flat[idx].title} ${flat[idx].summary ?? ''} ${flat[idx].content ?? ''}`
      for (const n of names) if (n.length >= 2 && text.includes(n)) focusEntities.add(n)
    } catch {
      /* 拿不到角色名就只按邻接排序 */
    }
  }

  const scored = flat
    .map((c, i) => {
      if (c.id === focusChapterId) return { c, i, score: -1 }
      let score = 0
      if (focusEntities.size > 0) {
        const ents = entityOf.get(`ch-${c.id}`)
        if (ents && ents.size > 0) {
          let hit = 0
          for (const e of focusEntities) if (ents.has(e)) hit++
          score += hit * 2
        } else {
          // 台账缺登记时按正文共现补分
          const text = `${c.title} ${c.summary ?? ''} ${c.content ?? ''}`
          let hit = 0
          for (const e of focusEntities) if (text.includes(e)) hit++
          score += hit
        }
      }
      const d = Math.abs(i - idx)
      if (d === 1) score += 2
      else if (d === 2) score += 1
      return { c, i, score }
    })
    .filter(x => x.score > 0)
    .sort((a, b) => b.score - a.score || a.i - b.i)

  return scored.slice(0, limit).map(x => x.c)
}
