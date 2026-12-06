/**
 * 模板迁移 · 纯规划与值转换（3.8.4 · C3/F5 从 migrate.ts 拆出）
 *
 * 只做「读入内存 → 算差值 → 得出将写入的槽位 / 失败项 / 人工项」，不碰数据库、不发请求。
 * 备份与执行顺序仍由 `migrate.ts` 掌握 —— 计划与动手必须分开，作者确认过的计划不能被重算。
 */
import type { TableRow } from '@/lib/types'
import { MAX_TEXT_LEN } from '@/lib/atlas/values'
import type { TemplateDef } from './definition'
import type { TemplateChangePlan } from './plan'
import {
  targetOfForm, targetOfRow, rowIdOfTarget,
  type ManualFieldPending, type MigrationFailure, type ValueBackupEntry, type ValueTarget,
} from './migrationLog'
import type { TemplateFieldType } from './types'

export interface ValueStore {
  form: Record<string, string>
  rows: TableRow[]
}

/** 列出某字段有值的位置（表单一条 + 每行一条） */
function targetsWithValue(store: ValueStore, fieldId: string): ValueTarget[] {
  const out: ValueTarget[] = []
  const fv = store.form[fieldId]
  if (typeof fv === 'string' && fv.trim() !== '') out.push(targetOfForm())
  for (const r of store.rows) {
    const v = r.data?.[fieldId]
    if (typeof v === 'string' && v.trim() !== '') out.push(targetOfRow(r.id))
  }
  return out
}

function readAt(store: ValueStore, target: ValueTarget, fieldId: string): string {
  if (target === 'form') return store.form[fieldId] ?? ''
  const id = rowIdOfTarget(target)
  const row = store.rows.find(r => r.id === id)
  return row?.data?.[fieldId] ?? ''
}

export function countValues(store: ValueStore, fieldId: string): number {
  return targetsWithValue(store, fieldId).length
}

// ────────────────────────── 类型转换 ──────────────────────────

export type ConvertResult = { ok: true; value: string } | { ok: false; reason: string }

/** 布尔存储串的合法写法（与 `coerceAiValue` 同一口径，免得两处认的不一样） */
const TRUE_WORDS = new Set(['true', '是', '1', '真', 'yes'])
const FALSE_WORDS = new Set(['false', '否', '0', '假', 'no'])

/**
 * 逐值类型转换。
 *
 * 🔴 判据与 `plan.valuePlanForTypeChange` **必须一致**：计划说 "convert" 的类型组合，
 *    这里才尝试；其余组合一律返回失败（转人工），不发明计划没承诺过的转换。
 * 🔴 失败不返回空串：调用方保留原值并记一条失败 ——"转换失败变空白"等于静默删数据。
 */
export function convertValueForMigration(
  from: TemplateFieldType,
  to: TemplateFieldType,
  raw: string,
  opts: { options?: readonly string[] } = {},
): ConvertResult {
  const v = raw ?? ''
  if (v.trim() === '') return { ok: true, value: '' }
  if (from === to) return { ok: true, value: v }

  if (from === 'text' && to === 'textarea') return { ok: true, value: v }
  if (from === 'number' && to === 'text') return { ok: true, value: v }
  if (from === 'select' && to === 'text') return { ok: true, value: v }
  if (from === 'boolean' && to === 'text') return { ok: true, value: v }

  if (from === 'textarea' && to === 'text') {
    const t = v.trim()
    if (t.length > MAX_TEXT_LEN) {
      return { ok: false, reason: `长文本 ${t.length} 字，超出短文本上限 ${MAX_TEXT_LEN} 字` }
    }
    return { ok: true, value: t }
  }

  if (from === 'text' && to === 'number') {
    const t = v.trim().replace(/\s+/g, '')
    if (!/^-?\d+(\.\d+)?$/.test(t) || !Number.isFinite(Number(t))) {
      return { ok: false, reason: `不是可解析的数字：${v.trim().slice(0, 40)}` }
    }
    return { ok: true, value: t }
  }

  if (from === 'text' && to === 'select') {
    const options = opts.options ?? []
    const t = v.trim()
    if (!options.includes(t)) return { ok: false, reason: `不在新选项内：${t.slice(0, 40)}` }
    return { ok: true, value: t }
  }

  if (from === 'text' && to === 'boolean') {
    const t = v.trim().toLowerCase()
    if (TRUE_WORDS.has(t)) return { ok: true, value: 'true' }
    if (FALSE_WORDS.has(t)) return { ok: true, value: 'false' }
    return { ok: false, reason: `不是「是 / 否」：${v.trim().slice(0, 20)}` }
  }

  return { ok: false, reason: '该类型组合不在自动转换范围内，需人工处理' }
}

// ────────────────────────── 准入：基准核对 ──────────────────────────

export type MigrationFailCode =
  | 'bad-request'
  | 'plan-blocked'
  | 'plan-baseline-mismatch'
  | 'pending-migration'
  | 'baseline-config-changed'
  | 'baseline-values-changed'
  | 'invalid-approved-map'
  | 'backup-failed'
  | 'write-failed'
  | 'template-rejected'
  | 'index-stale'
  | 'rollback-failed'

export function sameDefIdentity(a: TemplateDef | null, b: TemplateDef | null): boolean {
  if (a === null || b === null) return a === b
  return a.templateId === b.templateId
    && a.revision === b.revision
    && a.semanticDigest === b.semanticDigest
    && a.tabId === b.tabId
}

/**
 * 内容是否一字不差（**不含** revision / updatedAt）。
 *
 * 🔴 只给「计划判为 no-op、但目标定义可能与库里不同」的分支用：
 *    纯布局变化（字段顺序、分组改名、模板改名）不会产生值迁移，
 *    `planIsNoop()` 为真；但定义本身仍要落库，否则作者拖了半天顺序，
 *    一点「采用」却什么都没保存。
 */
export function sameTemplateContent(a: TemplateDef | null, b: TemplateDef | null): boolean {
  if (a === b) return true
  if (!a || !b) return false
  const canon = (d: TemplateDef) => JSON.stringify({
    tabId: d.tabId,
    templateId: d.templateId,
    name: d.name,
    nameFieldId: d.nameFieldId,
    groups: [...d.groups]
      .sort((x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0))
      .map(g => [g.id, g.label, g.order]),
    fields: [...d.fields]
      .sort((x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0))
      .map(f => [
        f.id, f.sourceKey, f.source, f.label, f.type, f.groupId, f.order,
        f.appliesTo, f.archived, Boolean(f.fixedOptions), f.unit ?? '',
        f.description ?? '', f.example ?? '', f.options ?? [],
        f.permissions.table, f.permissions.detail, f.permissions.search,
        f.permissions.aiRead, f.permissions.aiWrite,
      ]),
  })
  return canon(a) === canon(b)
}

/**
 * 配置基准：库里现状是否仍是"计划算的时候那份定义"。
 *
 * 🔴 为什么必须核：计划是异步算出来的，作者可能在另一个窗口又改了一版模板；
 *    拿着旧计划去改新定义，等于把作者刚做的改动悄悄抹掉。
 */
export function checkConfigBaseline(
  current: TemplateDef | null,
  expected: TemplateDef | null,
  plan: TemplateChangePlan,
): { ok: true } | { ok: false; code: MigrationFailCode; detail: string } {
  const planFromId = expected?.templateId ?? '<none>'
  if (plan.fromTemplateId !== planFromId) {
    return {
      ok: false,
      code: 'plan-baseline-mismatch',
      detail: `变更计划的起点（${plan.fromTemplateId}）与传入的旧定义（${planFromId}）不一致，请重新生成变更计划`,
    }
  }
  if (!sameDefIdentity(current, expected)) {
    return {
      ok: false,
      code: 'baseline-config-changed',
      detail: current
        ? `模板在执行前已被改动（现为 ${current.templateId} 第 ${current.revision} 版），请重新生成变更计划`
        : '模板在执行前已被改动（当前已无自定义模板），请重新生成变更计划',
    }
  }
  return { ok: true }
}

/**
 * 值基准：受影响字段的**值规模**是否仍与计划一致。
 *
 * 🔴 只在计划带了 `valueCounts` 时校验（`valueScaleKnown`）：没有规模数据就没得比，
 *    硬核只会把所有迁移都拒掉。规模变了 ⇒ 说明计划算完之后有人写过数据，
 *    转换清单已经不完整，必须重新推演。
 */
export function checkValueBaseline(
  plan: TemplateChangePlan,
  store: ValueStore,
): { ok: true } | { ok: false; detail: string } {
  if (!plan.valueScaleKnown) return { ok: true }
  const fieldIds = new Set<string>()
  for (const it of plan.items) if (it.fromId) fieldIds.add(it.fromId)
  let total = 0
  for (const id of fieldIds) total += countValues(store, id)
  if (total !== plan.affectedValueCount) {
    return {
      ok: false,
      detail: `受影响的值在执行前已变化（计划时 ${plan.affectedValueCount} 条，现在 ${total} 条），请重新生成变更计划`,
    }
  }
  return { ok: true }
}

/** 收集并校验作者确认的映射（不合法项直接拒，不"尽量照做"） */
export function collectApprovedMaps(
  plan: TemplateChangePlan,
  approved: Record<string, string> | undefined,
): { ok: true; maps: Map<string, string> } | { ok: false; detail: string } {
  const maps = new Map<string, string>()
  if (!approved) return { ok: true, maps }
  for (const [fromId, toId] of Object.entries(approved)) {
    const item = plan.items.find(i => i.fromId === fromId && i.disposition === 'suggested-map')
    if (!item) {
      return { ok: false, detail: `映射来源 ${fromId} 不在计划的同名建议里，不能据此搬值` }
    }
    if (item.suggestedTargetId !== toId) {
      return {
        ok: false,
        detail: `字段 ${fromId} 的建议目标是 ${item.suggestedTargetId ?? '（无）'}，与确认的 ${toId} 不一致`,
      }
    }
    maps.set(fromId, toId)
  }
  return { ok: true, maps }
}

// ────────────────────────── 写入计划 ──────────────────────────

/** 待写入的一条值（先算后写：备份必须覆盖"将要动"的全部槽位） */
export interface PlannedWrite {
  target: ValueTarget
  fieldId: string
  value: string
}

/**
 * 记下一条待写入（**只在内存里排队，绝不改 `store`**）。
 *
 * 🔴 为什么不能边算边改 `store`：备份必须在"值还没被动过"的那一刻取原值。
 *    一旦这里顺手改了内存副本，`backupValuesOf` 取到的就是新值 ⇒ 备份形同虚设，
 *    回滚会把"新值"写回去，作者以为恢复了、其实没恢复。
 */
function scheduleWrite(
  writes: PlannedWrite[],
  target: ValueTarget,
  fieldId: string,
  value: string,
): void {
  writes.push({ target, fieldId, value })
}

interface ValueWriteOutcome {
  writes: PlannedWrite[]
  failures: MigrationFailure[]
  manual: ManualFieldPending[]
}

/**
 * 把计划翻译成具体的值写入（**只算不写**）。
 *
 * 🔴 三种处置必须分开：
 *   · `convert`：逐值转换，失败保留原值并记条目；
 *   · 已确认映射：复制到新字段键（**旧键值保留**，不删 —— 删除不属于迁移的默认动作）；
 *   · `manual` 且未确认映射：一条都不动，按字段汇总成人工作业项。
 */
export function planValueWrites(
  store: ValueStore,
  plan: TemplateChangePlan,
  to: TemplateDef,
  approved: Map<string, string>,
): ValueWriteOutcome {
  const writes: PlannedWrite[] = []
  const failures: MigrationFailure[] = []
  const manual: ManualFieldPending[] = []
  const toById = new Map(to.fields.map(f => [f.id, f]))

  for (const item of plan.items) {
    if (!item.fromId) continue
    const targets = targetsWithValue(store, item.fromId)

    // 已确认映射：值复制到新字段（旧字段在新模板里可能已不存在，旧键值保留不删）
    const mappedTo = approved.get(item.fromId)
    if (mappedTo) {
      for (const t of targets) {
        scheduleWrite(writes, t, mappedTo, readAt(store, t, item.fromId))
      }
      continue
    }

    if (item.valuePlan === 'manual') {
      if (targets.length > 0) {
        manual.push({
          fieldId: item.fromId,
          label: toById.get(item.fromId)?.label ?? item.fromId,
          count: targets.length,
          reason: item.note ?? '该字段的定义变化无法自动映射，需作者逐条处理',
        })
      }
      continue
    }

    if (item.valuePlan !== 'convert' || !item.toId) continue
    const typeChange = item.changes.find(c => c.aspect === 'type')
    // 🔴 没有 type 变化却标了 convert = 计划与目标模板对不上；宁可不写，也不猜类型
    if (!typeChange) continue
    const toField = toById.get(item.toId)
    if (!toField) {
      manual.push({
        fieldId: item.fromId, label: item.fromId,
        count: targets.length, reason: '目标字段在新模板中不存在，无法写入',
      })
      continue
    }
    const fromType = typeChange.from as TemplateFieldType
    for (const t of targets) {
      const raw = readAt(store, t, item.fromId)
      const r = convertValueForMigration(fromType, toField.type, raw, { options: toField.options ?? [] })
      if (r.ok) {
        scheduleWrite(writes, t, item.fromId, r.value)
      } else {
        failures.push({
          target: t,
          fieldId: item.fromId,
          label: toField.label,
          reason: r.reason,
          value: raw,
        })
      }
    }
  }
  return { writes, failures, manual }
}

export function backupValuesOf(store: ValueStore, writes: readonly PlannedWrite[]): ValueBackupEntry[] {
  const seen = new Set<string>()
  const out: ValueBackupEntry[] = []
  for (const w of writes) {
    const k = `${w.target}␁${w.fieldId}`
    if (seen.has(k)) continue
    seen.add(k)
    out.push({ target: w.target, fieldId: w.fieldId, value: readAt(store, w.target, w.fieldId) })
  }
  return out
}
