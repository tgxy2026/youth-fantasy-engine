/**
 * 正文选区摘录 · 纯函数层（4.0 · Phase D · D-2）
 *
 * 把正文选区转成「灵感素材」或「参考资料」时用到的全部判定与拼装逻辑：
 *   ① 选区归一（换行统一、去首尾空白）；
 *   ② 灵感类型建议（短句 / 带引号 ⇒ 金句，其余 ⇒ 场景；作者仍可改）；
 *   ③ 来源文案（《书名》第 N 章 · 章名）；
 *   ④ 灵感行字段（只写该表真实存在的列；不猜名称）；
 *   ⑤ 近似查重提示（复用 ideasConvert 的相似度口径，只提示不拦）；
 *   ⑥ 参考资料上限预检（KB_MAX_DOCS / KB_MAX_CHARS；超长如实告知截断）。
 * 不碰 db / React（写库在 selectionCaptureOps.ts，界面在 SelectionCaptureMenu.tsx）。
 */
import { IDEA_DUP_THRESHOLD, ideaSimilarity, type IdeaRowLite } from '@/lib/forms/ideasConvert'
import { KB_MAX_CHARS, KB_MAX_DOCS } from '@/lib/search/knowledgeBase'

/** 与 schema（ideas 表「类型」列）一致的可选值；未知值会回落到建议值 */
export const IDEA_CAPTURE_TYPES = ['点子', '桥段', '金句', '场景', '人物', '世界观', '其他'] as const

/** 选区归一：统一换行、去掉首尾空白（保留正文内部换行与标点） */
export function normalizeSelection(raw: string): string {
  return String(raw ?? '').replace(/\r\n?/g, '\n').trim()
}

/** 按长度 / 引号给灵感类型建议（短句或带引号 ⇒ 金句，否则 ⇒ 场景） */
export function suggestIdeaType(text: string): '金句' | '场景' {
  const t = normalizeSelection(text)
  if (t.length <= 40) return '金句'
  if (/^[“"「『《（(].*[”"」』》）)]$/.test(t)) return '金句'
  return '场景'
}

/** 拼来源文案：优先「《书名》第 N 章 · 章名」，缺项逐级降级 */
export function formatCaptureSource(input: { bookTitle?: string; chapterNo?: number; chapterTitle?: string }): string {
  const book = String(input.bookTitle ?? '').trim()
  const title = String(input.chapterTitle ?? '').trim()
  const n = Number(input.chapterNo)
  const hasNo = Number.isFinite(n) && n > 0
  const head = book ? `《${book}》` : ''
  const chap = hasNo ? `第 ${Math.floor(n)} 章` : ''
  const lead = head + chap
  if (lead) return title ? `${lead} · ${title}` : lead
  return title || '未标注来源'
}

export interface IdeaCapturePlan {
  ok: boolean
  reason: string
  fields: Record<string, string>
}

/**
 * 拼一条「灵感素材」新行的字段（只写表里存在的列）。
 * 编号由调用方用 `nextAutoCode` 统一生成，这里不手拼；`名称` 类字段不猜。
 */
export function planIdeaCapture(input: {
  text: string
  type?: string
  source: string
  columns: readonly string[]
}): IdeaCapturePlan {
  const text = normalizeSelection(input.text)
  if (!text) return { ok: false, reason: '选区是空的，没有可保存的内容', fields: {} }
  if (!input.columns.includes('内容')) {
    return { ok: false, reason: '《灵感素材》表里没有「内容」列，无法写入', fields: {} }
  }
  const rawType = String(input.type ?? '').trim()
  const type = (IDEA_CAPTURE_TYPES as readonly string[]).includes(rawType) ? rawType : suggestIdeaType(text)
  const fields: Record<string, string> = { 内容: text }
  if (input.columns.includes('类型')) fields['类型'] = type
  if (input.columns.includes('来源/出处')) fields['来源/出处'] = String(input.source ?? '').trim()
  if (input.columns.includes('状态')) fields['状态'] = '未用'
  return { ok: true, reason: '', fields }
}

/** 近似重复提示：返回与新摘录相似的既有灵感标签（编号优先；无编号用行号）。只提示、不拦截保存 */
export function findCaptureDuplicatePeers(text: string, existing: readonly IdeaRowLite[]): string[] {
  const norm = normalizeSelection(text)
  if (!norm) return []
  const out: string[] = []
  existing.forEach((r, i) => {
    const other = String(r.text ?? '')
    if (!normalizeSelection(other)) return
    if (ideaSimilarity(norm, other) < IDEA_DUP_THRESHOLD) return
    const label = (r.code || '').trim() || `第 ${i + 1} 行`
    if (!out.includes(label)) out.push(label)
  })
  return out
}

export interface KbCapturePrecheck {
  ok: boolean
  error?: string
  /** 正文超过单篇上限（importDoc 会截到 KB_MAX_CHARS 并如实告知） */
  truncated?: boolean
}

/** 参考资料入库前预检：数量上限直接拒绝；超长标记截断（不静默丢） */
export function kbCapturePrecheck(input: { docCount: number; textLength: number }): KbCapturePrecheck {
  if (input.textLength <= 0) return { ok: false, error: '选区是空的，没有可保存的内容' }
  if (input.docCount >= KB_MAX_DOCS) {
    return { ok: false, error: `单个项目最多挂载 ${KB_MAX_DOCS} 篇参考资料，请先删掉一些` }
  }
  return { ok: true, ...(input.textLength > KB_MAX_CHARS ? { truncated: true } : {}) }
}

/** 参考资料默认标题：「来源 摘录」（截 80 字） */
export function defaultKbCaptureTitle(source: string): string {
  const s = String(source ?? '').trim()
  return `${s || '正文摘录'} 摘录`.slice(0, 80)
}
