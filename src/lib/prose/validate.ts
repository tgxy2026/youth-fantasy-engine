// ============ 语料库 · 候选校验 V1–V7（4.1.1 · Phase 2）============
//
// 模型接错 JSON / 乱编原句 / 擅自改写 / 抄全书 —— 都在这里拦下；拦不下的标成提示交给人。
//   V1 字段齐全（quote / title / type / techniques / actions 必填）
//   V2 quote 必须是原文连续子串（原文不改一字，带省略号直接判不过）
//   V3 去专名只看 replacements（from 必须真实出现在 quote 里），替换后即卡片正文
//   V4 枚举与范围（七类 / 四动作 / 视角 / 力度，手法标签 1–4 个；未知手法标签丢弃并警告）
//   V5 字数 80–250（与卡片同口径：countWords）
//   V6 去 AI 味词表命中只警告、不改原文
//   V7 与现有卡片 / 本批其它候选查重，相似度 ≥ 0.8 判重复
// 🔴 校验只做「判定与建议」，从不改写原文；是否入库由人在审核表里点「通过」。
import {
  checkQuoteInSource, applyReplacements, validateCandidateShape, similarity, countWords,
  LIMITS, CONTRACT, type ProseCard,
} from '../../../shared/proseLibrary.mjs'
import { DEAI_TELL_HARD, DEAI_TELL_SOFT } from '@/lib/ai/deAiStyle'

export interface ReviewCard {
  uid: string
  title: string
  type: string
  techniques: string[]
  scene: string[]
  mood: string[]
  actions: string[]
  genres: string[]
  pov: string
  strength: string
  body: string
  quote: string
  replacements: { from: string; to: string }[]
  sourceKind: string
  sourceName: string
  note: string
  /** 有替换词 → 正文与原文有差异（审核表标「已去专名」） */
  deviated: boolean
}

export interface ReviewedCandidate {
  uid: string
  ok: boolean
  errors: string[]
  warnings: string[]
  card: ReviewCard | null
}

const DEAI_WORDS: string[] = (() => {
  const out: string[] = []
  for (const arr of Object.values(DEAI_TELL_HARD)) for (const w of arr) if (w) out.push(w)
  for (const w of DEAI_TELL_SOFT) if (w) out.push(w)
  return [...new Set(out)].sort((a, b) => b.length - a.length)
})()

/** V6：返回命中的去 AI 味词（只提示，不改原文） */
export function findDeAiHits(text: string): string[] {
  const s = String(text || '')
  const hits: string[] = []
  for (const w of DEAI_WORDS) {
    if (w.length >= 2 && s.includes(w)) hits.push(w)
    if (hits.length >= 8) break
  }
  return hits
}

function asStringArray(v: unknown): string[] {
  if (!Array.isArray(v)) return []
  const out: string[] = []
  for (const x of v) {
    const s = String(x == null ? '' : x).trim()
    if (s && !out.includes(s)) out.push(s)
  }
  return out
}

/** 把用户分栏填写的作品名称与作者/笔名拼成标准摘录来源（自动去除多余外层书名号） */
export function formatExcerptSourceName(workTitle: string, author: string): string {
  const work = String(workTitle || '').trim().replace(/^[《「『]+|[》」』]+$/g, '').trim()
  const who = String(author || '').trim()
  if (!work && !who) return ''
  if (!work) return who
  if (!who) return `《${work}》`
  return `《${work}》·${who}`
}

/** 把已保存的 source 字符串拆回「来源类型 + 作品名称 + 作者/笔名」（兼容旧卡片自由格式） */
export function parseExcerptSource(source: string): { kind: string; workTitle: string; author: string } {
  const s = String(source || '').trim()
  if (s.startsWith('摘录')) {
    const rest = s.replace(/^摘录\s*[:：]?\s*/, '').trim()
    const m = /^《([^《》]+)》\s*[·\-—:：]?\s*(.*)$/.exec(rest)
    if (m) return { kind: '摘录', workTitle: m[1].trim(), author: m[2].trim() }
    return { kind: '摘录', workTitle: rest, author: '' }
  }
  if (CONTRACT.sourceKinds.includes(s)) return { kind: s, workTitle: '', author: '' }
  return { kind: '自写', workTitle: '', author: '' }
}

function buildSource(sourceKind: string, sourceName: string): { source: string; error?: string } {
  const kind = CONTRACT.sourceKinds.includes(sourceKind) ? sourceKind : '摘录'
  const name = String(sourceName || '').trim()
  if (kind === '摘录') {
    if (!name) return { source: '', error: '摘录来源须填写书名与作者（如 《边城》·沈从文）' }
    const source = `摘录：${name}`
    if (!/《[^《》]+》\s*[·\-—:：]?\s*\S+/.test(name)) return { source, error: '摘录来源须写明书名（用《》括起）与作者，如 《边城》·沈从文' }
    return { source }
  }
  return { source: kind }
}

/**
 * 校验一批候选（模型返回的 JSON 对象数组可能缺字段 → 未知类型也按不通过处理，不抛错）。
 * @param rawList  模型输出的候选数组（或带 candidates 字段的对象已在调用方拍平）
 * @param ctx      原文、现有卡片（标题+正文，用于 V7 查重）与来源信息
 */
export function validateCandidates(
  rawList: unknown[],
  ctx: { sourceText: string; existing: { title: string; body: string }[]; sourceKind: string; sourceName: string; startUidIndex?: number },
): ReviewedCandidate[] {
  const out: { rc: ReviewedCandidate; offset: number }[] = []
  const acceptedBodies: { title: string; body: string }[] = [...(ctx.existing || [])]
  let seq = ctx.startUidIndex ?? 0
  for (const raw of Array.isArray(rawList) ? rawList : []) {
    const uid = `c${++seq}`
    const errors: string[] = []
    const warnings: string[] = []
    const c = (raw && typeof raw === 'object' ? raw as Record<string, unknown> : null)
    if (!c) { out.push({ rc: { uid, ok: false, errors: ['候选不是对象'], warnings, card: null }, offset: Number.MAX_SAFE_INTEGER }); continue }
    // ---- V1 字段齐全 ----
    const quote = typeof c.quote === 'string' ? c.quote.replace(/\r\n?/g, '\n').trim() : ''
    if (!quote) errors.push('缺少原文摘录（quote）')
    // ---- V4 枚举与范围 ----
    const shape = validateCandidateShape(c)
    for (const e of shape.errors) errors.push(e)
    for (const w of shape.warnings) warnings.push(w)
    const techniques = asStringArray(c.techniques).filter(t => CONTRACT.techniqueVocabulary.includes(t))
    if (asStringArray(c.techniques).length > 0 && techniques.length === 0) errors.push('手法标签全部不在起步词表内')
    // ---- V2 原文连续子串 ----
    let sourceOffset = Number.MAX_SAFE_INTEGER
    if (quote) {
      const q = checkQuoteInSource(quote, ctx.sourceText)
      if (!q.ok) errors.push('原文摘录不是所选文本的连续子串（不能改字、不能加省略号或拼接）')
      else sourceOffset = q.offset
    }
    // ---- V3 去专名替换 ----
    const repl = Array.isArray(c.replacements)
      ? (c.replacements as unknown[]).map(r => {
          const o = (r && typeof r === 'object' ? r as Record<string, unknown> : {})
          return { from: String(o.from == null ? '' : o.from), to: String(o.to == null ? '' : o.to) }
        })
      : []
    const applied = applyReplacements(quote, repl)
    for (const e of applied.errors) errors.push(e)
    const body = applied.text
    // 模型若额外输出了与原句及去专名结果都不同的 body（尝试擅自改写），按契约忽略并明确告警
    const rawModelBody = typeof c.body === 'string' ? c.body.replace(/\r\n?/g, '\n').trim() : ''
    if (rawModelBody && rawModelBody !== quote && rawModelBody !== body) {
      warnings.push('模型额外返回了改写正文，已按「不改写原文」规则忽略，仅保留原句+去专名替换（如需润色请直接在上方编辑框修改后再入库）')
    }
    // ---- V5 字数 ----
    if (body && (applied.words < LIMITS.bodyMinWords || applied.words > LIMITS.bodyMaxWords)) {
      errors.push(`正文须 ${LIMITS.bodyMinWords}–${LIMITS.bodyMaxWords} 字（当前 ${applied.words} 字）`)
    }
    // ---- 来源 ----
    const src = buildSource(ctx.sourceKind, ctx.sourceName)
    if (src.error) errors.push(src.error)
    // ---- V6 去 AI 味只提示 ----
    if (body) {
      const hits = findDeAiHits(body)
      if (hits.length) warnings.push(`去 AI 味词表命中（仅提示）：${hits.join('、')}`)
    }
    // ---- V7 查重（与现有 + 本批已通过者） ----
    const title = typeof c.title === 'string' ? c.title.trim() : ''
    if (body && body.length >= 8) {
      let worst = 0, worstTitle = ''
      for (const ex of acceptedBodies) {
        // 只比正文：短标题容易撞名（如两张都叫「雨夜」），不能据此判重复
        const sim = similarity(body, ex.body || '')
        if (sim > worst) { worst = sim; worstTitle = ex.title || '' }
      }
      if (worst >= LIMITS.dedupeSimilarity) errors.push(`与《${worstTitle}》重复度过高（${Math.round(worst * 100)}%）`)
    }
    const ok = errors.length === 0
    const card: ReviewCard | null = ok ? {
      uid,
      title,
      type: String(c.type),
      techniques,
      scene: asStringArray(c.scene).slice(0, LIMITS.sceneMax),
      mood: asStringArray(c.mood).slice(0, LIMITS.moodMax),
      actions: asStringArray(c.actions).filter(a => CONTRACT.cardActions.includes(a)),
      genres: asStringArray(c.genres).slice(0, LIMITS.genresMax),
      pov: c.pov == null || c.pov === '' ? '不限' : String(c.pov),
      strength: c.strength == null || c.strength === '' ? '中' : String(c.strength),
      body,
      quote,
      replacements: repl.filter(r => r.from),
      sourceKind: CONTRACT.sourceKinds.includes(ctx.sourceKind) ? ctx.sourceKind : '摘录',
      sourceName: String(ctx.sourceName || '').trim(),
      note: typeof c.note === 'string' ? c.note.trim().slice(0, 120) : '',
      deviated: repl.some(r => r.from && r.from !== r.to),
    } : null
    if (ok && card) acceptedBodies.push({ title: card.title, body: card.body })
    out.push({ rc: { uid, ok, errors, warnings, card }, offset: sourceOffset })
  }
  // 按原文出现顺序返回（模型偶尔乱序；失败项排末尾）。sort 为稳定排序，同位置保持原输入顺序
  out.sort((a, b) => a.offset - b.offset)
  return out.map(x => x.rc)
}

/** 审核通过的候选 → 提交给主进程 saveCard 的卡片对象（id 由主进程生成） */
export function reviewCardToCard(rc: ReviewCard, opts: { allowExternal: boolean; sourceText?: string }): Partial<ProseCard> {
  return {
    title: rc.title,
    type: rc.type,
    techniques: rc.techniques,
    scene: rc.scene,
    mood: rc.mood,
    actions: rc.actions,
    genres: rc.genres,
    pov: rc.pov,
    strength: rc.strength,
    source: rc.sourceKind === '摘录' ? `摘录：${rc.sourceName}` : rc.sourceKind,
    allowExternal: opts.allowExternal === true,
    enabled: true,
    body: rc.body,
  }
}

export { countWords }