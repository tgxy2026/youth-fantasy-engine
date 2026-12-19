/**
 * 知识库 · 可选元数据的归一化与轻量过滤（4.0 · Phase D · D-5）
 *
 * 【定位】纯函数（不碰 IndexedDB / db）：给 `knowledgeBase.ts` 的导入 / bundle 还原、
 * `selectionCaptureOps` 的摘录入库与面板的标签筛选共用一套口径，避免"界面一套、存储一套"。
 *
 * 【容错】旧数据没有这些字段；导入包 / 恶意或畸形标签（非字符串、超长、重复）在这里过滤，
 * 而不是让还原整包失败。标签上限 12 个 / 每个 24 字，来源 ≤80 字，备注 ≤200 字。
 */

export const KB_TAG_MAX_COUNT = 12
export const KB_TAG_MAX_LEN = 24
const KB_SOURCE_MAX_LEN = 80
const KB_NOTE_MAX_LEN = 200

export interface KbMetaFields {
  tags?: string[]
  source?: string
  note?: string
}

/** 标签归一：接受字符串数组或逗号/顿号分隔的字符串；去空、截长、去重（大小写不敏感），上限 12 个 */
export function normalizeKbTags(input: unknown): string[] | undefined {
  const raw: unknown[] = Array.isArray(input)
    ? input
    : (typeof input === 'string' ? input.split(/[，,、]/) : [])
  const out: string[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const t = item.trim().slice(0, KB_TAG_MAX_LEN)
    if (!t) continue
    const k = t.toLowerCase()
    if (seen.has(k)) continue
    seen.add(k)
    out.push(t)
    if (out.length >= KB_TAG_MAX_COUNT) break
  }
  return out.length ? out : undefined
}

function normalizeTextMeta(input: unknown, maxLen: number): string | undefined {
  if (typeof input !== 'string') return undefined
  const t = input.trim()
  if (!t) return undefined
  return t.slice(0, maxLen)
}

/** 元数据归一：只保留合法字段；全空返回空对象（调用方只展开，不写 undefined 键） */
export function normalizeKbMeta(input: { tags?: unknown; source?: unknown; note?: unknown }): KbMetaFields {
  const out: KbMetaFields = {}
  const tags = normalizeKbTags(input.tags)
  if (tags) out.tags = tags
  const source = normalizeTextMeta(input.source, KB_SOURCE_MAX_LEN)
  if (source) out.source = source
  const note = normalizeTextMeta(input.note, KB_NOTE_MAX_LEN)
  if (note) out.note = note
  return out
}

/** 从文档对象里摘出可选元数据（供 bundle 导出 / 对象展开，缺省不写空键） */
export function pickKbMeta(doc: { tags?: string[]; source?: string; note?: string }): KbMetaFields {
  return normalizeKbMeta({ tags: doc.tags, source: doc.source, note: doc.note })
}

export interface KbFilterInput {
  query?: string
  /** 精确匹配某个标签（大小写不敏感）；空 = 不限 */
  tag?: string
}

/** 本地轻量过滤（不依赖嵌入模型）：按标题/来源/备注/标签关键词 + 标签精确筛选 */
export function filterKbDocs<T extends { title: string; tags?: string[]; source?: string; note?: string }>(
  docs: readonly T[],
  filter: KbFilterInput,
): T[] {
  const q = String(filter.query ?? '').trim().toLowerCase()
  const tag = String(filter.tag ?? '').trim().toLowerCase()
  return docs.filter(d => {
    if (tag && !(d.tags ?? []).some(t => t.toLowerCase() === tag)) return false
    if (!q) return true
    const hay = [d.title, d.source ?? '', d.note ?? '', ...(d.tags ?? [])].join('\n').toLowerCase()
    return hay.includes(q)
  })
}

/** 文档列表里出现过的全部标签（稳定顺序：按首次出现；供筛选下拉） */
export function kbTagOptions(docs: readonly { tags?: string[] }[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const d of docs) {
    for (const t of d.tags ?? []) {
      const k = t.toLowerCase()
      if (seen.has(k)) continue
      seen.add(k)
      out.push(t)
    }
  }
  return out
}
