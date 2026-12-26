/**
 * 3.3.3 · B4：灵感素材（ideas）的**重复提示**与**转目标条目**（纯规划层）。
 *
 * 【重复提示】只做提示，不拦输入、不自动合并、不自动改状态 —— 作者写素材时经常故意留近似版本，
 * 软件替他删才是灾难。判据 = 文本归一后逐字相同，或字符二元组相似度 ≥ 0.8 且长度足够。
 *
 * 【转目标条目】作者选一个目标表（伏笔追踪 / 支线剧情 / 爽点节奏 / 名词术语 / 物品资源），确认后才建**一行**：
 *   · 目标行「备注」写 `来源：IDEA0003`，来源行「备注」追加 `→ 已转 F0007（伏笔追踪）`、状态改「已用」；
 *   · 同一个来源重复点同一个目标：目标表里已有 `来源：IDEA0003` 的行 ⇒ 直接回报"已转过"，**不再建**；
 *   · 目标缺失 / 取消 / 建行失败：来源行一个字段都不改（失败保留来源）；
 *   · 预览列出"会写进目标哪几列、哪些列留空"，不预览就不落库。
 */
import { nextAutoCode } from '@/lib/ai/autoCode'
import type { TableRow } from '@/lib/types'

// ── 重复提示 ─────────────────────────────────────────────────────
export const IDEA_DUP_THRESHOLD = 0.8
/** 太短的文本（"雪"、"剑"）谈相似度没有意义，只做逐字相同判定 */
const MIN_SIMILAR_CHARS = 6

/** 归一：去首尾与连续空白、去标点/空白，全半角不统一（中文素材里两者常混用，不该因此判为不同） */
export function normalizeIdeaText(s: string): string {
  return String(s ?? '')
    .trim()
    .replace(/\s+/g, '')
    .replace(/[，。、；：！？…—·“”‘’《》〈〉【】（）()"'.,;:!?\-]/g, '')
}

function bigrams(s: string): Map<string, number> {
  const m = new Map<string, number>()
  for (let i = 0; i < s.length - 1; i++) {
    const g = s.slice(i, i + 2)
    m.set(g, (m.get(g) ?? 0) + 1)
  }
  return m
}

function bigramSimilarityFromMaps(
  ga: Map<string, number>,
  lenA: number,
  gb: Map<string, number>,
  lenB: number,
): number {
  const [small, big] = ga.size <= gb.size ? [ga, gb] : [gb, ga]
  let overlap = 0
  for (const [g, n] of small) {
    const m = big.get(g)
    if (m !== undefined) overlap += n < m ? n : m
  }
  return (2 * overlap) / (lenA - 1 + lenB - 1)
}

/** 字符二元组 Dice 系数（0~1）。比编辑距离稳：中文素材改几个字仍能认出来 */
export function ideaSimilarity(a: string, b: string): number {
  const x = normalizeIdeaText(a), y = normalizeIdeaText(b)
  if (!x || !y) return 0
  if (x === y) return 1
  if (x.length < MIN_SIMILAR_CHARS || y.length < MIN_SIMILAR_CHARS) return 0
  return bigramSimilarityFromMaps(bigrams(x), x.length, bigrams(y), y.length)
}

export interface IdeaRowLite {
  id: string
  /** 编号（IDEA0003）；空表示还没编号 */
  code: string
  text: string
}

export interface IdeaDupHint {
  /** 与哪几行重复；同组内所有行都指向彼此，方便两边都提示 */
  peers: string[]
  /** 逐字相同 */
  exact: boolean
}

/**
 * 逐行求重复提示。只跟**同表其它行**比，不跨表（同一个点子出现在伏笔里是正常引用）。
 * 预计算归一化文本与二元组，配合 Dice 理论上限剪枝消除 O(N²) 重复正则与 Map 构建。
 */
export function findIdeaDuplicates(items: readonly IdeaRowLite[]): Map<string, IdeaDupHint> {
  const out = new Map<string, IdeaDupHint>()
  const prepared: Array<{ id: string; label: string; norm: string; len: number; grams: Map<string, number> | null }> = []
  for (let i = 0; i < items.length; i++) {
    const item = items[i]
    const norm = normalizeIdeaText(item.text)
    if (norm.length === 0) continue
    prepared.push({
      id: item.id,
      label: item.code || `第 ${i + 1} 行`,
      norm,
      len: norm.length,
      grams: norm.length >= MIN_SIMILAR_CHARS ? bigrams(norm) : null,
    })
  }
  for (let i = 0; i < prepared.length; i++) {
    const a = prepared[i]
    for (let j = i + 1; j < prepared.length; j++) {
      const b = prepared[j]
      let score: number
      if (a.norm === b.norm) {
        score = 1
      } else {
        if (!a.grams || !b.grams) continue
        const denom = a.len - 1 + b.len - 1
        const maxOverlap = Math.min(a.len - 1, b.len - 1)
        if (2 * maxOverlap < IDEA_DUP_THRESHOLD * denom) continue
        score = bigramSimilarityFromMaps(a.grams, a.len, b.grams, b.len)
        if (score < IDEA_DUP_THRESHOLD) continue
      }
      const exact = score === 1
      const ha = out.get(a.id) ?? { peers: [], exact: true }
      const hb = out.get(b.id) ?? { peers: [], exact: true }
      ha.peers.push(b.label); hb.peers.push(a.label)
      ha.exact = ha.exact && exact; hb.exact = hb.exact && exact
      out.set(a.id, ha); out.set(b.id, hb)
    }
  }
  return out
}

// ── 转目标条目 ──────────────────────────────────────────────────
export interface IdeaTargetDef {
  tabId: string
  label: string
  /** 目标表里承接素材正文的列 */
  field: string
  /** 建行时一并写死的列（状态类默认值）；留空则不写 */
  defaults: Record<string, string>
  /** 预览时提示"这一列会留空"的关键列（不阻断） */
  important: string[]
  /** 写来源标记（来源：IDEA00xx）的列名；缺省「备注」。目标表没有「备注」列时用它指向备忘列（如名词术语用「命名备注」） */
  noteField?: string
}

export const IDEA_TARGETS: readonly IdeaTargetDef[] = [
  {
    tabId: 'foreshadow', label: '伏笔追踪', field: '伏笔内容',
    defaults: { 状态: '未回收', 重要度: '小伏笔' },
    important: ['埋设位置', '计划回收位置', '回收前置条件'],
  },
  {
    tabId: 'subplots', label: '支线剧情', field: '支线目标',
    defaults: { 类别: '其他', 状态: '规划中' },
    important: ['支线名称', '起点', '与主线汇合点'],
  },
  {
    tabId: 'hookpoints', label: '爽点节奏', field: '爽点内容',
    defaults: { 状态: '已排' },
    important: ['章节号', '爽点类型', '章末钩子'],
  },
  // 4.0 · Phase D：补两个表格型设定目标（名词术语 / 物品资源）。
  // 名称一律留空（不让正文首句冒充条目名，与「不猜测式自动补全」一致），预览会提示补名称。
  {
    tabId: 'terms', label: '名词术语', field: '定义（一句话）',
    defaults: { 类别: '其他', 状态: '使用中' },
    important: ['名称', '首次出现章节'],
    noteField: '命名备注',
  },
  {
    tabId: 'items', label: '物品资源', field: '能力/效果',
    defaults: { 类别: '其他' },
    important: ['名称', '品级', '来源/出处'],
  },
]

export function ideaTargetOf(tabId: string): IdeaTargetDef | undefined {
  return IDEA_TARGETS.find(t => t.tabId === tabId)
}

/** 目标行备注里的来源标记（同时是"是否已转过"的判据，不依赖额外索引) */
export function ideaSourceRef(code: string): string {
  return `来源：${code.trim() || '（未编号灵感）'}`
}

export interface IdeaPreviewRow {
  column: string
  value: string
}

export interface IdeaConversionPlan {
  ok: boolean
  reason: string
  fields: Record<string, string>
  preview: IdeaPreviewRow[]
  /** 目标表的重要列里会被留空的（只提示，不阻断） */
  emptyImportant: string[]
  /** 同一目标表已有本灵感的行（重复点击）→ 不建行，只回报 */
  reused?: { id: string; code: string }
}

/**
 * 规划一次转换（纯函数）：
 * @param targetRows 目标表现有行（用于编号补缺 + 判"已转过"）
 * @param columns    目标表列名（用于区分"本表没有这一列"）
 */
export function planIdeaConversion(input: {
  source: IdeaRowLite
  target: IdeaTargetDef
  targetRows: readonly TableRow[]
  columns: readonly string[]
}): IdeaConversionPlan {
  const { source, target, targetRows, columns } = input
  const text = String(source.text ?? '').trim()
  if (!text) {
    return { ok: false, reason: '这条灵感没有内容，不能转换', fields: {}, preview: [], emptyImportant: [] }
  }
  if (!columns.includes(target.field)) {
    return { ok: false, reason: `目标表没有「${target.field}」这一列，无法转换`, fields: {}, preview: [], emptyImportant: [] }
  }
  const ref = ideaSourceRef(source.code)
  const noteCol = target.noteField ?? '备注'
  const existed = targetRows.find(r => String(r.data[noteCol] ?? r.data['备注'] ?? '').includes(ref))
  if (existed) {
    return {
      ok: true, reason: '', fields: {}, preview: [], emptyImportant: [],
      reused: { id: existed.id, code: String(existed.data['编号'] ?? '') },
    }
  }
  const fields: Record<string, string> = {}
  if (columns.includes('编号')) fields['编号'] = nextAutoCode(target.tabId, [...targetRows])
  fields[target.field] = text
  for (const [k, v] of Object.entries(target.defaults)) if (columns.includes(k)) fields[k] = v
  if (columns.includes(noteCol)) fields[noteCol] = ref
  else if (noteCol !== '备注' && columns.includes('备注')) fields['备注'] = ref
  const preview = Object.entries(fields).map(([column, value]) => ({ column, value }))
  const emptyImportant = target.important
    .filter(c => columns.includes(c) && !fields[c])
  return { ok: true, reason: '', fields, preview, emptyImportant }
}

/** 来源行要写的归属：状态=已用、备注追加转换去向；已含同一去向时不重复追加 */
export function planIdeaSourcePatch(
  data: Record<string, string>,
  columns: readonly string[],
  target: { label: string; code: string },
): Record<string, string> {
  const patch: Record<string, string> = {}
  const mark = `→ 已转 ${target.code || '（未编号）'}（${target.label}）`
  if (columns.includes('状态')) patch['状态'] = '已用'
  if (columns.includes('备注')) {
    const old = String(data['备注'] ?? '').trim()
    patch['备注'] = old.includes(mark) ? old : (old ? `${old}\n${mark}` : mark)
  }
  return patch
}

/** 排序号：接在目标表末尾，避免 0 与既有行打架 */
export function ideaTargetOrder(rows: readonly TableRow[]): number {
  let max = 0
  for (const r of rows) max = Math.max(max, Number(r.order) || 0)
  return max + 1
}