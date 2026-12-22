/**
 * 同步冲突 · **可原位恢复的记录类型**与字段级差异（3.8.4 · 第 7 批 F2）
 *
 * 【为什么单独一个纯模块】
 * 「恢复云端那一版」原先只支持章节（`chapters`），判定散在 `db/syncConflicts.ts` 里，
 * 面板侧另有一份 `conflictActions.decideConflictRestore` —— 两份判据必须逐条对齐，
 * 否则会出现「按钮能点、点下去必然报错」。这里把**两侧共用的口径**抽成纯函数：
 *   · 哪些 store 允许原位恢复；
 *   · 云端副本本身够不够格（主键 / 项目归属 / 必需字段）；
 *   · 本机那条记录自冲突以来有没有被改过（逐字段比，不只比正文）；
 *   · 冲突详情里给作者看的**字段级差异**（原面板只有两侧整段 JSON，几十万字时根本对不出哪变了）。
 *
 * 🔴 安全规则（与 3.1 起逐条一致，不得放宽）：
 *   云端缺失 / 本机缺失 / 跨项目归属 / 副本字段不全 / 本机事后有改动 —— 一律拒绝并说清原因。
 */
import { conflictStoreLabel } from '@/lib/sync/conflictView'
import { eqRecord } from '@/lib/sync/syncMerge'

/** 允许「恢复云端那一版」的 store —— 只有这三类能原位覆盖（其余一律只给导出） */
const RESTORABLE_STORES = ['chapters', 'cardRecords', 'tableRows'] as const
export type RestorableConflictStore = typeof RESTORABLE_STORES[number]

export function isRestorableConflictStore(store: string): store is RestorableConflictStore {
  return (RESTORABLE_STORES as readonly string[]).includes(store)
}

/**
 * 逐字段比对用的字段清单。
 * 🔴 章节这一份与 3.1 起的 `chapterFields` **一字不差** —— 少一个字段就会把
 *    「作者在冲突后改了它」误判成「没改」，从而静默覆盖新稿。
 */
const RECORD_FIELDS: Record<RestorableConflictStore, readonly string[]> = {
  chapters: ['id', 'projectId', 'volumeId', 'order', 'title', 'content', 'summary',
    'status', 'wordCount', 'createdAt', 'updatedAt', 'excludeFromNumbering', 'aiAssist', 'aiSpans'],
  cardRecords: ['id', 'projectId', 'tabId', 'name', 'data', 'order', 'createdAt', 'portrait', 'portrait2'],
  tableRows: ['id', 'projectId', 'tabId', 'data', 'order', 'updatedAt', 'createdAt', 'atlasImage'],
}

const CHAPTER_STATUSES = ['构思', '细纲', '草稿', '修改', '完稿', '已发布']

/** 本机这条记录自冲突以来**有没有被改过**（null / 非对象一律按「不一样」处理 ⇒ 拒绝恢复） */
export function sameConflictRecord(store: string, a: unknown, b: unknown): boolean {
  const fields = RECORD_FIELDS[store as RestorableConflictStore]
  if (!fields) return false
  if (!a || typeof a !== 'object' || !b || typeof b !== 'object') return false
  const x = a as Record<string, unknown>
  const y = b as Record<string, unknown>
  return fields.every(key => eqRecord(x[key], y[key]))
}

/**
 * 云端副本够不够格做原位恢复。返回 null = 可以；返回字符串 = 必须拒绝的人话原因。
 * 🔴 判定顺序与历史实现一致：先类型、再主键与项目归属、最后必需字段。
 */
export function describeRestorableProblem(store: string, key: unknown, server: unknown, projectId: string): string | null {
  const label = conflictStoreLabel(store)
  if (!isRestorableConflictStore(store) || !server || typeof server !== 'object' || Array.isArray(server)) {
    return '这类冲突暂不支持直接恢复，请先导出双方数据'
  }
  const rec = server as Record<string, unknown>
  if (typeof key !== 'string' || rec.id !== key || !rec.projectId || rec.projectId !== projectId) {
    return `冲突${label}不属于当前项目，请打开对应项目后恢复`
  }
  const missing = (): string => `冲突副本缺少${label}必需字段，请先导出双方数据`
  if (store === 'chapters') {
    const ok = typeof rec.content === 'string' && typeof rec.title === 'string' && typeof rec.summary === 'string'
      && typeof rec.wordCount === 'number' && typeof rec.volumeId === 'string' && typeof rec.order === 'number'
      && CHAPTER_STATUSES.includes(String(rec.status))
    return ok ? null : missing()
  }
  const dataOk = !!rec.data && typeof rec.data === 'object' && !Array.isArray(rec.data)
  const tabOk = typeof rec.tabId === 'string' && rec.tabId.length > 0
  const orderOk = typeof rec.order === 'number' && Number.isFinite(rec.order)
  if (store === 'cardRecords') return (tabOk && dataOk && orderOk && typeof rec.name === 'string') ? null : missing()
  return (tabOk && dataOk && orderOk) ? null : missing()
}

/** 差异里单侧值最多显示多少字符（超长截断，完整内容在导出文件里） */
const DIFF_VALUE_LIMIT = 60

function brief(value: unknown): string {
  if (value === undefined) return '（无）'
  if (value === null) return '（空）'
  const raw = typeof value === 'string' ? value : (JSON.stringify(value) ?? String(value))
  const flat = raw.replace(/\s+/g, ' ').trim()
  if (!flat) return '（空）'
  return flat.length > DIFF_VALUE_LIMIT ? `${flat.slice(0, DIFF_VALUE_LIMIT)}…` : flat
}

/**
 * 把一条记录摊平成「字段路径 → 可读值」。
 * 🔴 `data`（设定卡 / 表格行的字段字典）必须**逐键展开**：整块 JSON 对比等于没对比，
 *    作者要看的是「哪一栏从 A 变成了 B」。
 */
function flattenRecord(store: string, value: unknown): Map<string, string> {
  const out = new Map<string, string>()
  if (!value || typeof value !== 'object' || Array.isArray(value)) return out
  const rec = value as Record<string, unknown>
  const known = RECORD_FIELDS[store as RestorableConflictStore] ?? []
  const seen = new Set<string>()
  for (const key of [...known, ...Object.keys(rec)]) {
    if (seen.has(key)) continue
    seen.add(key)
    const v = rec[key]
    if (key === 'data' && v && typeof v === 'object' && !Array.isArray(v)) {
      for (const [field, fieldValue] of Object.entries(v as Record<string, unknown>)) {
        out.set(`data.${field}`, brief(fieldValue))
      }
      continue
    }
    out.set(key, brief(v))
  }
  return out
}

export interface ConflictFieldDiff {
  /** 字段路径；`data.xxx` 表示设定卡 / 表格行里的那一栏 */
  field: string
  local: string
  server: string
}

export interface ConflictFieldDiffResult {
  /** 最多 `limit` 条（按字段顺序，稳定的） */
  items: ConflictFieldDiff[]
  /** 实际不同的字段总数（可能多于 items.length） */
  total: number
}

/** 冲突双方**字段级**差异；任一侧缺失时返回空（面板已有「此侧已删除」的说明） */
export function conflictFieldDiff(
  c: { store: string; local?: unknown; server?: unknown },
  limit = 12,
): ConflictFieldDiffResult {
  if (c.local == null || c.server == null) return { items: [], total: 0 }
  const a = flattenRecord(c.store, c.local)
  const b = flattenRecord(c.store, c.server)
  const items: ConflictFieldDiff[] = []
  let total = 0
  for (const key of new Set([...a.keys(), ...b.keys()])) {
    const local = a.get(key) ?? '（无）'
    const server = b.get(key) ?? '（无）'
    if (local === server) continue
    total++
    if (items.length < limit) items.push({ field: key, local, server })
  }
  return { items, total }
}
