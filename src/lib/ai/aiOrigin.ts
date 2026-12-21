/**
 * AI 生成内容来源标识（4.0.2）—— 纯函数、零 React/DOM 依赖。
 *
 * 【存储约定（零迁移）】
 * 1. 结构化数据（表单 / 设定卡 / 表格行）：
 *    把来源映射序列化保存在 `data['__aiOrigin__']` 里（JSON 对象：`fieldKey -> AiModeTag`，
 *    以及可选的 `'*'` 表示整条记录由 AI 原生创建）。
 *    因键名以 `__` 开头，`isInternalFieldKey()` 已自动将其排除在 AI 上下文、导出、搜索、
 *    已填项数与表格可见列之外，无需数据库迁移。
 * 2. 正文编辑器：
 *    保存在 `Chapter.aiSpans?: AiTextSpan[]`（可选字段，老章 `undefined` 等价于空数组）。
 *    用户手动编辑任意 AI 片段时立即自动移除对应区间，无需弹窗确认；
 *    结构化字段则在用户手动编辑时弹窗询问是否移除标识。
 */
import { parsePlainObject } from '@/lib/ai/aiParse'
import type { AiModeTag, AiTextSpan } from '@/lib/types'

export const AI_ORIGIN_KEY = '__aiOrigin__'
export const AI_WHOLE_RECORD_KEY = '*'

export type AiOriginMap = Record<string, AiModeTag>

const VALID_MODES = new Set<AiModeTag>(['api', 'acp', 'mcp', 'wcp'])

function isAiModeTag(v: unknown): v is AiModeTag {
  return typeof v === 'string' && VALID_MODES.has(v as AiModeTag)
}

export function aiOriginModeLabel(mode: AiModeTag): string {
  switch (mode) {
    case 'api': return 'API'
    case 'acp': return 'ACP'
    case 'mcp': return 'MCP'
    case 'wcp': return 'WCP'
  }
}

/** 根据「是否通过 ACP 通道」推断前端内置 AI 调用的来源模式 */
export function resolveActiveAiMode(viaAcp: boolean): AiModeTag {
  return viaAcp ? 'acp' : 'api'
}

/** 读取 `data.__aiOrigin__`；缺失或损坏时安全返回空对象 */
export function readAiOrigin(data?: Record<string, string> | null): AiOriginMap {
  if (!data) return {}
  const raw = data[AI_ORIGIN_KEY]
  if (!raw || typeof raw !== 'string') return {}
  const parsed = parsePlainObject(raw)
  if (!parsed) return {}
  const out: AiOriginMap = {}
  for (const [k, v] of Object.entries(parsed)) {
    if (k && isAiModeTag(v)) out[k] = v
  }
  return out
}

/** 将来源映射写回 `data` 副本；映射为空时删除内部键，保持数据干净 */
export function writeAiOrigin(data: Record<string, string>, map: AiOriginMap): Record<string, string> {
  const entries = Object.entries(map).filter(([k, v]) => k && isAiModeTag(v))
  const next = { ...data }
  if (entries.length === 0) {
    delete next[AI_ORIGIN_KEY]
  } else {
    next[AI_ORIGIN_KEY] = JSON.stringify(Object.fromEntries(entries))
  }
  return next
}

/** 标记指定字段由 AI 生成（返回新的 `data` 副本） */
export function markAiFields(
  data: Record<string, string>,
  keys: readonly string[],
  mode: AiModeTag,
): Record<string, string> {
  const filtered = keys.filter(k => k && !k.startsWith('__'))
  if (filtered.length === 0) return data
  const map = readAiOrigin(data)
  for (const k of filtered) map[k] = mode
  return writeAiOrigin(data, map)
}

/** 合并一批非空 AI 产出值并记录来源模式（返回新 data 与实际写入键列表） */
export function mergeAiValuesWithOrigin(
  current: Record<string, string>,
  values: Record<string, string>,
  mode: AiModeTag,
): { data: Record<string, string>; keys: string[] } {
  const next = { ...current }
  const keys: string[] = []
  for (const [k, v] of Object.entries(values)) {
    if (v && v.trim()) { next[k] = v; keys.push(k) }
  }
  return { data: keys.length ? markAiFields(next, keys, mode) : next, keys }
}

/** 标记整条记录由 AI 原生创建（同时记录具体非空字段，方便逐字段提示与清理） */
export function markAiRecord(
  data: Record<string, string>,
  mode: AiModeTag,
  fieldKeys?: readonly string[],
): Record<string, string> {
  const map = readAiOrigin(data)
  map[AI_WHOLE_RECORD_KEY] = mode
  const keys = fieldKeys ?? Object.entries(data)
    .filter(([k, v]) => !k.startsWith('__') && typeof v === 'string' && v.trim().length > 0)
    .map(([k]) => k)
  for (const k of keys) {
    if (k && !k.startsWith('__')) map[k] = mode
  }
  return writeAiOrigin(data, map)
}

/**
 * 移除指定字段的 AI 标识；同时移除整条记录级 `'*'` 标记
 * （一旦某个字段被人工编辑并移除标识，这条记录就不再是 100% 未修改的 AI 原生条目）。
 */
export function clearAiField(data: Record<string, string>, key: string): Record<string, string> {
  const map = readAiOrigin(data)
  if (!(key in map) && !(AI_WHOLE_RECORD_KEY in map)) return data
  delete map[key]
  delete map[AI_WHOLE_RECORD_KEY]
  return writeAiOrigin(data, map)
}

/** 清除整条记录 / 整页表单的全部 AI 来源标识（返回新副本；本来无标识时原样返回） */
export function clearAllAiOrigin(data: Record<string, string>): Record<string, string> {
  if (!(AI_ORIGIN_KEY in data)) return data
  const next = { ...data }
  delete next[AI_ORIGIN_KEY]
  return next
}

/** 判断某字段是否带有 AI 标识（返回来源模式或 null） */
export function hasAiField(data: Record<string, string> | null | undefined, key: string): AiModeTag | null {
  if (!data || !key || key.startsWith('__')) return null
  const map = readAiOrigin(data)
  const direct = map[key]
  if (direct) return direct
  const whole = map[AI_WHOLE_RECORD_KEY]
  if (whole && (data[key] ?? '').trim().length > 0) return whole
  return null
}

/** 判断整条记录是否仍含有 AI 标识（整行原生或任意字段未修改） */
export function hasAiRecord(data: Record<string, string> | null | undefined): AiModeTag | null {
  if (!data) return null
  const map = readAiOrigin(data)
  if (map[AI_WHOLE_RECORD_KEY]) return map[AI_WHOLE_RECORD_KEY]
  const first = Object.values(map)[0]
  return first ?? null
}

/** 统计带有 AI 标识的非空字段数（可选传入可见/有效键集合） */
export function countAiFields(
  data: Record<string, string> | null | undefined,
  allowedKeys?: readonly string[],
): number {
  if (!data) return 0
  const map = readAiOrigin(data)
  const keys = allowedKeys
    ?? Object.keys(data).filter(k => !k.startsWith('__'))
  const whole = map[AI_WHOLE_RECORD_KEY]
  let count = 0
  for (const k of keys) {
    if (k.startsWith('__')) continue
    const val = (data[k] ?? '').trim()
    if (!val) continue
    if (map[k] || whole) count++
  }
  return count
}

// ==================== 正文 AI 片段区间 ====================

/** 归一化 AI 片段区间（过滤非法值、裁剪边界、排序并合并同模式重叠/相邻区间） */
export function normalizeAiSpans(raw: unknown, maxLen?: number): AiTextSpan[] {
  if (!Array.isArray(raw) || raw.length === 0) return []
  const cleaned: AiTextSpan[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const o = item as Record<string, unknown>
    const startRaw = typeof o.start === 'number' && Number.isFinite(o.start) ? Math.floor(o.start) : -1
    const endRaw = typeof o.end === 'number' && Number.isFinite(o.end) ? Math.floor(o.end) : -1
    const mode = isAiModeTag(o.mode) ? o.mode : null
    if (!mode || startRaw < 0) continue
    const start = maxLen !== undefined ? Math.min(startRaw, maxLen) : startRaw
    const end = maxLen !== undefined ? Math.min(endRaw, maxLen) : endRaw
    if (end <= start) continue
    cleaned.push({ start, end, mode })
  }
  if (cleaned.length <= 1) return cleaned
  cleaned.sort((a, b) => a.start - b.start || a.end - b.end)
  const merged: AiTextSpan[] = [cleaned[0]]
  for (let i = 1; i < cleaned.length; i++) {
    const cur = cleaned[i]
    const last = merged[merged.length - 1]
    if (cur.start <= last.end && cur.mode === last.mode) {
      if (cur.end > last.end) last.end = cur.end
    } else if (cur.start < last.end) {
      // 不同模式重叠时裁剪后段起点，避免视觉叠层冲突
      if (cur.end > last.end) {
        merged.push({ start: last.end, end: cur.end, mode: cur.mode })
      }
    } else {
      merged.push(cur)
    }
  }
  return merged
}

/** 新增一段 AI 插入文本区间（同时把已存在、位于插入点之后的区间向后平移） */
export function addAiSpan(
  spans: readonly AiTextSpan[],
  start: number,
  end: number,
  mode: AiModeTag,
): AiTextSpan[] {
  const s = Math.max(0, Math.floor(start))
  const e = Math.max(0, Math.floor(end))
  if (e <= s) return [...spans]
  const insertedLen = e - s
  const shifted: AiTextSpan[] = []
  for (const sp of spans) {
    if (sp.end <= s) {
      shifted.push(sp)
    } else if (sp.start >= s) {
      shifted.push({ start: sp.start + insertedLen, end: sp.end + insertedLen, mode: sp.mode })
    } else {
      // 若刚好插在旧 AI 区间内部，拆成前后两段以保留各自来源模式
      shifted.push({ start: sp.start, end: s, mode: sp.mode })
      shifted.push({ start: e, end: sp.end + insertedLen, mode: sp.mode })
    }
  }
  shifted.push({ start: s, end: e, mode })
  return normalizeAiSpans(shifted)
}

/**
 * 在「既有区间已经随正文变动完成平移」之后，把新插入的 AI 文本区间合并进来（绝不二次平移！）。
 * 专供 `updateAiSpansOnEdit` 之后补记 AI 区间，避免 `insertAdvice` / 伴写采纳造成双重偏移。
 */
export function insertAiSpanNoShift(
  alreadyShiftedSpans: readonly AiTextSpan[],
  start: number,
  end: number,
  mode: AiModeTag,
): AiTextSpan[] {
  const s = Math.max(0, Math.floor(start))
  const e = Math.max(0, Math.floor(end))
  if (e <= s) return [...alreadyShiftedSpans]
  const next: AiTextSpan[] = []
  for (const sp of alreadyShiftedSpans) {
    if (sp.end <= s || sp.start >= e) {
      next.push(sp)
    } else {
      // 新 AI 区间覆盖到的重叠部分改归新来源模式，两侧残留部分保留旧模式
      if (sp.start < s) next.push({ start: sp.start, end: s, mode: sp.mode })
      if (sp.end > e) next.push({ start: e, end: sp.end, mode: sp.mode })
    }
  }
  next.push({ start: s, end: e, mode })
  return normalizeAiSpans(next)
}

/**
 * 根据一次最小 prefix/suffix 差异自动更新 AI 片段区间：
 * - 被编辑（替换、删除、或在严格内部插入字符）的 AI 片段 **立即自动移除**（无确认弹窗）；
 * - 编辑点之前的片段保持不变；
 * - 编辑点之后的片段整体平移 `delta`。
 */
export function updateAiSpansOnEdit(
  spans: readonly AiTextSpan[],
  oldText: string,
  newText: string,
): AiTextSpan[] {
  if (spans.length === 0 || oldText === newText) return [...spans]

  let prefix = 0
  const minLen = Math.min(oldText.length, newText.length)
  while (prefix < minLen && oldText.charCodeAt(prefix) === newText.charCodeAt(prefix)) {
    prefix++
  }
  let suffix = 0
  while (
    suffix < minLen - prefix &&
    oldText.charCodeAt(oldText.length - 1 - suffix) === newText.charCodeAt(newText.length - 1 - suffix)
  ) {
    suffix++
  }

  const editStart = prefix
  const editEndOld = oldText.length - suffix
  const delta = newText.length - oldText.length
  const nextLen = newText.length

  const out: AiTextSpan[] = []
  for (const sp of spans) {
    // 片段完全在编辑点之前（含紧贴结尾处继续向后打字）
    if (sp.end <= editStart) {
      out.push(sp)
      continue
    }
    // 片段完全在编辑点之后（含紧贴开头处向前插入）
    if (sp.start >= editEndOld) {
      const ns = sp.start + delta
      const ne = sp.end + delta
      if (ns >= 0 && ne > ns && ne <= nextLen) {
        out.push({ start: ns, end: ne, mode: sp.mode })
      }
      continue
    }
    // 其余情况（删除/替换重叠，或光标在片段严格内部 (start, end) 插入字符）：立即自动移除标识！
  }
  return out
}

/** 计算当前仍带 AI 标识的正文总字数 */
export function totalAiSpanChars(spans: readonly AiTextSpan[]): number {
  let total = 0
  for (const sp of spans) total += Math.max(0, sp.end - sp.start)
  return total
}
