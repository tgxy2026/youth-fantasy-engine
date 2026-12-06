/**
 * 3.2.0 · WT1-4：模板迁移**执行**（严格备份 → 逐步写入 → 恢复日志）
 *
 * 方案 §3.6 原文要点（逐条落在这里）：
 *   1. 「先验证变更计划的配置/值基准」——`verifyBaseline` 两个基准都核，任一不符就停手；
 *   2. 「完成严格持久化备份并建立日志，再写入」——备份必须**读回校验**通过才继续；
 *   3. 「桌面/便携不能依赖跨文件事务，逐步写入须记录完成项」——`steps` 逐段落账；
 *   4. 「默认归档，不删除旧值；转换失败保留原值并列出条目」——只写能证明安全的；
 *   5. 「未解决前不能报告完整迁移成功」——有条目未解决 ⇒ `done-partial`，不装成功。
 *
 * 🔴 与 `plan.ts` 的分工（不许合并）：
 *   计划层只**推演**（纯函数、可反复算、错了只影响显示）；
 *   本层**动手**，输入必须是作者已确认的计划，绝不在写值现场重新推一遍 ——
 *   否则"作者看到的"和"实际执行的"可能不是同一份计划。
 *
 * 🔴 为什么执行要串行：迁移会改「定义 + 索引 + 值」三处。两路迁移同时跑，
 *   后写者会用自己读到的旧索引覆盖前者的条目（同 `store.ts` 的教训）。
 */
import * as db from '@/lib/db'
import { invalidateTemplateCache } from './cache'
import type { TemplateDef } from './definition'
import {
  planIsNoop, type TemplateChangePlan,
} from './plan'
import { beginTabMigrationLock } from './migrationGuard'
import {
  blockingMigrationOf, MIGRATION_LOG_VERSION,
  loadMigrationBackup, loadMigrationLog, saveMigrationBackup, saveMigrationLog,
  rowIdOfTarget, verifyMigrationBackup,
  type MigrationBackup, type MigrationLog,
  type MigrationState, type MigrationStep, type MigrationStepId,
  type ValueBackupEntry,
} from './migrationLog'
import { deleteTemplateDef, loadTemplateDef, loadTemplateIndex, saveTemplateDef } from './store'
import {
  backupValuesOf, checkConfigBaseline, checkValueBaseline, collectApprovedMaps, countValues,
  planValueWrites, sameDefIdentity, sameTemplateContent,
  type MigrationFailCode, type PlannedWrite, type ValueStore,
} from './migratePlan'

// 🔴 既有对外导出保持不变（迁移 API 的调用方与测试都从这里取）
export { convertValueForMigration } from './migratePlan'
export type { ConvertResult, MigrationFailCode } from './migratePlan'

// ────────────────────────── 值存储 ──────────────────────────

async function readValueStore(pid: string, tabId: string): Promise<ValueStore> {
  const [form, rows] = await Promise.all([
    db.getFormDataFor(pid, tabId),
    db.getTableRowsFor(pid, tabId),
  ])
  return { form, rows }
}

/**
 * 统计若干字段当前的**值条目数**（供升级预览等"先看规模再动手"的场景）。
 *
 * 🔴 口径必须与执行层内部一致：表单一条 + 每行一条，空串不算值。
 *    这个函数是那个口径的**唯一出口**，界面/预览不许自己数一遍 ——
 *    两处口径分叉，就会出现"预览说影响 3 条、实际改了 5 条"。
 */
export async function countValuesForFields(
  pid: string,
  tabId: string,
  fieldIds: readonly string[],
): Promise<Record<string, number>> {
  if (!pid || !tabId || fieldIds.length === 0) return {}
  const store = await readValueStore(pid, tabId)
  const out: Record<string, number> = {}
  for (const id of fieldIds) out[id] = countValues(store, id)
  return out
}

/**
 * 统一落库：先按「目标槽位」去重（同一槽位多次写取最后一次），
 * 再改内存副本、按需逐行 / 整份表单写盘。
 */
async function flushWrites(
  pid: string,
  tabId: string,
  store: ValueStore,
  writes: readonly PlannedWrite[],
): Promise<void> {
  if (writes.length === 0) return
  const dedup = new Map<string, PlannedWrite>()
  for (const w of writes) dedup.set(`${w.target}␁${w.fieldId}`, w)
  const list = [...dedup.values()]
  const touchedRows = new Set<string>()
  let formDirty = false

  for (const w of list) {
    if (w.target === 'form') {
      store.form[w.fieldId] = w.value
      formDirty = true
      continue
    }
    const id = rowIdOfTarget(w.target)
    const row = store.rows.find(r => r.id === id)
    if (!row) continue
    row.data = { ...row.data, [w.fieldId]: w.value }
    touchedRows.add(id)
  }

  if (formDirty) await db.saveFormDataFor(pid, tabId, store.form)
  const batch = store.rows.filter(row => touchedRows.has(row.id))
  if (batch.length > 0) await db.saveTableRows(batch)
}

// ────────────────────────── 类型转换 ──────────────────────────

export type MigrationResult =
  | { ok: true; state: 'noop' }
  | { ok: true; state: 'done' | 'done-partial'; log: MigrationLog }
  | {
    ok: false
    code: MigrationFailCode
    detail: string
    log: MigrationLog | null
    /** 失败后是否已恢复到迁移前（`false` 且 `log.state === 'rollback-failed'` ⇒ 需人工） */
    recovered: boolean
  }

export interface MigrationRequest {
  pid: string
  tabId: string
  /** 作者已确认的只读计划（`plan.ts` 产出） */
  plan: TemplateChangePlan
  /** 目标模板（要写入的定义） */
  to: TemplateDef
  /**
   * 计划所依据的旧定义（`null` = 首次采用模板）。
   * 🔴 必须原样传入：执行时拿它跟库里现状比对，才认得出"计划算完之后有人改过模板"。
   */
  expectedFrom: TemplateDef | null
  /**
   * 作者**显式确认**的同名映射：旧字段 id → 新字段 id。
   * 🔴 只接受计划里 `suggestedTargetId` 与之相符的项：显示名相同只是建议，
   *    执行层不许自己"看着像"就搬值。
   */
  approvedMaps?: Record<string, string>
}

/** 把备份里的原值写回去（恢复的唯一动作；幂等） */
async function restoreValues(
  pid: string,
  tabId: string,
  entries: readonly ValueBackupEntry[],
): Promise<number> {
  if (entries.length === 0) return 0
  const store = await readValueStore(pid, tabId)
  let n = 0
  for (const e of entries) {
    if (e.target === 'form') {
      if (store.form[e.fieldId] === e.value) continue
      store.form[e.fieldId] = e.value
    } else {
      const row = store.rows.find(r => r.id === rowIdOfTarget(e.target))
      if (!row) continue // 行已被作者删掉 ⇒ 不复活它，只记"跳过"
      if (row.data?.[e.fieldId] === e.value) continue
      row.data = { ...row.data, [e.fieldId]: e.value }
    }
    n += 1
    // 逐条落库：中途失败时，已恢复的部分必须已经持久化（否则回滚也只是"看起来恢复了"）
    if (e.target === 'form') await db.saveFormDataFor(pid, tabId, store.form)
    else {
      const row = store.rows.find(r => r.id === rowIdOfTarget(e.target))
      if (row) await db.saveTableRow(row)
    }
  }
  return n
}

// ────────────────────────── 执行 ──────────────────────────

let chain: Promise<unknown> = Promise.resolve()
function enqueue<T>(job: () => Promise<T>): Promise<T> {
  const run = chain.then(job, job)
  chain = run.then(() => undefined, () => undefined)
  return run
}

function step(id: MigrationStepId, ok: boolean, detail?: string): MigrationStep {
  return { id, at: Date.now(), ok, ...(detail ? { detail } : {}) }
}

/**
 * 执行一次模板迁移。
 *
 * 顺序（失败即停，已写的值按备份恢复）：
 *   准入 → 配置基准 → 值基准 → 占锁 → 备份+读回 → 写值 → 写模板 → 索引校验 → 缓存失效 → 结论
 */
export function applyTemplateMigration(req: MigrationRequest): Promise<MigrationResult> {
  return enqueue(() => runMigration(req))
}

/**
 * 「没有值需要迁移」的采用：只把模板定义落库（纯布局 / 改名 / 分组调整）。
 *
 * 🔴 为什么不能复用主流程：主流程会先做备份、再写值。这里一条值都不动，
 *    强行走备份只会留下一个"备份了什么也没改"的日志。但目录索引、缓存失效
 *    与读回校验一件都不能省 —— 它们保证作者点完「采用」后页面真的换了结构。
 */
async function saveLayoutOnly(
  pid: string,
  tabId: string,
  to: TemplateDef,
  previous: TemplateDef | null,
): Promise<MigrationResult> {
  const release = beginTabMigrationLock(pid, tabId)
  const log: MigrationLog = {
    formatVersion: MIGRATION_LOG_VERSION,
    pid,
    tabId,
    state: 'prepared',
    startedAt: Date.now(),
    updatedAt: Date.now(),
    fromTemplateId: previous?.templateId ?? '<none>',
    toTemplateId: to.templateId,
    fromRevision: previous?.revision ?? null,
    toRevision: to.revision,
    steps: [step('verify', true, '无值需要迁移（仅布局 / 分组 / 名称变化）')],
    failures: [],
    manualFields: [],
    backupVerified: false,
    writtenValues: 0,
  }
  try {
    log.state = 'writing'
    const saved = await saveTemplateDef(pid, to)
    if (!saved.ok) {
      const detail = saved.violations.map(v => v.detail).join('；')
      throw new MigrationAbort('template-rejected', `目标模板未通过校验：${detail}`)
    }
    log.steps.push(step('template', true, `已切换到 ${to.templateId}`))

    const idx = await loadTemplateIndex(pid)
    const hit = idx.entries.find(e => e.tabId === tabId)
    if (!hit || hit.templateId !== to.templateId || hit.revision !== to.revision) {
      throw new MigrationAbort('index-stale', '模板目录索引与定义不一致（索引没跟上），请重试或从项目备份恢复')
    }
    log.steps.push(step('index', true, '目录索引一致'))
    invalidateTemplateCache(tabId)
    log.steps.push(step('invalidate', true, '模板缓存已失效'))

    log.state = 'done'
    log.note = '模板已保存；本次没有值需要迁移（未建立值备份）'
    log.updatedAt = Date.now()
    await saveMigrationLog(log)
    return { ok: true, state: 'done', log }
  } catch (e) {
    // 只回写模板定义（值没动过，不需要值恢复）
    const problems: string[] = []
    try {
      if (previous) {
        const r = await saveTemplateDef(pid, previous)
        if (!r.ok) problems.push(`旧模板回写被拒：${r.violations.map(v => v.detail).join('；')}`)
      } else {
        await deleteTemplateDef(pid, tabId)
      }
      invalidateTemplateCache(tabId)
      const now = await loadTemplateDef(pid, tabId)
      if (!sameDefIdentity(now, previous)) problems.push('旧模板回写后读回不一致')
    } catch (err) {
      problems.push(`恢复过程异常：${err instanceof Error ? err.message : String(err)}`)
    }
    const code: MigrationFailCode = e instanceof MigrationAbort ? e.code : 'write-failed'
    const detail = e instanceof Error ? e.message : String(e)
    log.state = problems.length === 0 ? 'rolled-back' : 'rollback-failed'
    log.note = problems.length === 0
      ? `保存模板未完成，已恢复到保存前：${detail}`
      : `保存模板未完成，且恢复不完整（${problems.join('；')}）：${detail}`
    log.updatedAt = Date.now()
    log.steps.push(step('template', false, detail))
    await saveMigrationLog(log).catch(() => { /* 日志写不进去时，调用方仍拿到失败结果 */ })
    return {
      ok: false,
      code: problems.length === 0 ? code : 'rollback-failed',
      detail: log.note,
      log,
      recovered: problems.length === 0,
    }
  } finally {
    release()
  }
}

async function runMigration(req: MigrationRequest): Promise<MigrationResult> {
  const { pid, tabId, plan, to } = req

  if (!pid || !tabId) return fail('bad-request', '缺少项目或页签标识，迁移未执行', null)
  if (plan.tabId !== tabId || to.tabId !== tabId) {
    return fail('bad-request', `变更计划 / 目标模板的页签（${plan.tabId} / ${to.tabId}）与请求的 ${tabId} 不一致`, null)
  }
  if (plan.blockers.length > 0) {
    return fail('plan-blocked', `变更计划存在 ${plan.blockers.length} 项阻断：${plan.blockers.map(b => b.detail).join('；')}`, null)
  }

  const pending = await blockingMigrationOf(pid, tabId)
  if (pending) {
    return fail(
      'pending-migration',
      `该页签上次迁移未收尾（${pending.state}），必须先完成恢复再迁移：${pending.note ?? '见迁移日志'}`,
      pending,
    )
  }

  // 幂等：同一份目标重复执行必须识别为 no-op（方案 §3.6 第 208 行）
  if (planIsNoop(plan)) {
    const current = await loadTemplateDef(pid, tabId)
    if (sameTemplateContent(current, to)) return { ok: true, state: 'noop' }
    return saveLayoutOnly(pid, tabId, to, current)
  }

  const current = await loadTemplateDef(pid, tabId)
  const cfg = checkConfigBaseline(current, req.expectedFrom, plan)
  if (!cfg.ok) return fail(cfg.code, cfg.detail, null)

  const store = await readValueStore(pid, tabId)
  const val = checkValueBaseline(plan, store)
  if (!val.ok) return fail('baseline-values-changed', val.detail, null)

  const approvedRes = collectApprovedMaps(plan, req.approvedMaps)
  if (!approvedRes.ok) return fail('invalid-approved-map', approvedRes.detail, null)

  const release = beginTabMigrationLock(pid, tabId)
  const log: MigrationLog = {
    formatVersion: MIGRATION_LOG_VERSION,
    pid,
    tabId,
    state: 'prepared',
    startedAt: Date.now(),
    updatedAt: Date.now(),
    fromTemplateId: plan.fromTemplateId,
    toTemplateId: to.templateId,
    fromRevision: req.expectedFrom?.revision ?? null,
    toRevision: to.revision,
    steps: [step('verify', true, '配置基准与值基准一致')],
    failures: [],
    manualFields: [],
    backupVerified: false,
    writtenValues: 0,
  }

  let backup: MigrationBackup | null = null
  try {
    // ── 备份（只备份"将要动"的槽位）──
    const outcome = planValueWrites(store, plan, to, approvedRes.maps)
    backup = {
      formatVersion: MIGRATION_LOG_VERSION,
      pid,
      tabId,
      at: Date.now(),
      def: req.expectedFrom,
      values: backupValuesOf(store, outcome.writes),
    }
    await saveMigrationBackup(backup)
    log.backupVerified = await verifyMigrationBackup(backup)
    if (!log.backupVerified) {
      log.state = 'rolled-back'
      log.note = '备份读回校验失败，未写入任何值'
      log.steps.push(step('backup', false, '备份读回不一致'))
      await saveMigrationLog(log)
      return fail('backup-failed', '迁移前备份读回校验失败，为保证安全已停手（数据未改动）', log, true)
    }
    log.steps.push(step('backup', true, `${backup.values.length} 个槽位已备份并读回校验`))
    log.state = 'writing'
    await saveMigrationLog(log)

    // ── 写值 ──
    await flushWrites(pid, tabId, store, outcome.writes)
    log.failures = outcome.failures
    log.manualFields = outcome.manual
    log.writtenValues = outcome.writes.length
    log.steps.push(step('values', true, `${outcome.writes.length} 条写入 / ${outcome.failures.length} 条转换失败 / ${outcome.manual.length} 个字段待人工`))
    log.updatedAt = Date.now()
    await saveMigrationLog(log)

    // ── 写模板定义 ──
    const saved = await saveTemplateDef(pid, to)
    if (!saved.ok) {
      const detail = saved.violations.map(v => v.detail).join('；')
      throw new MigrationAbort('template-rejected', `目标模板未通过校验：${detail}`)
    }
    log.steps.push(step('template', true, `已切换到 ${to.templateId}`))

    // ── 索引读回校验（同一份 store 写两处，必须核）──
    const idx = await loadTemplateIndex(pid)
    const hit = idx.entries.find(e => e.tabId === tabId)
    if (!hit || hit.templateId !== to.templateId || hit.revision !== to.revision) {
      throw new MigrationAbort('index-stale', '模板目录索引与定义不一致（索引没跟上），请重试或从项目备份恢复')
    }
    log.steps.push(step('index', true, '目录索引一致'))

    invalidateTemplateCache(tabId)
    log.steps.push(step('invalidate', true, '模板缓存已失效'))

    // ── 结论 ──
    const unresolved = log.failures.length + log.manualFields.length
    log.state = unresolved > 0 ? 'done-partial' : 'done'
    log.note = unresolved > 0
      ? `结构已切换；${log.failures.length} 条值转换失败、${log.manualFields.length} 个字段待人工处理（原值均未删除）`
      : '迁移完成，全部值已按新结构处理'
    log.updatedAt = Date.now()
    await saveMigrationLog(log)
    return { ok: true, state: log.state as 'done' | 'done-partial', log }
  } catch (e) {
    return rollbackAfterFailure(pid, tabId, log, backup, req.expectedFrom, e)
  } finally {
    release()
  }
}

class MigrationAbort extends Error {
  constructor(readonly code: MigrationFailCode, message: string) {
    super(message)
  }
}

/**
 * 失败收尾：按备份恢复 → 记日志。
 *
 * 🔴 恢复失败的后果必须**显式留痕**（`rollback-failed`），不能只把错误抛给调用方：
 *    那个状态是"禁止再迁移"的唯一依据，丢了就等于允许在脏数据上再迁一次。
 */
async function rollbackAfterFailure(
  pid: string,
  tabId: string,
  log: MigrationLog,
  backup: MigrationBackup | null,
  expectedFrom: TemplateDef | null,
  err: unknown,
): Promise<MigrationResult> {
  const code: MigrationFailCode = err instanceof MigrationAbort ? err.code : 'write-failed'
  const detail = err instanceof Error ? err.message : String(err)
  let restored = false
  const problems: string[] = []
  try {
    if (!backup) {
      problems.push('没有可用的备份')
    } else {
      await restoreValues(pid, tabId, backup.values)
      if (expectedFrom) {
        const r = await saveTemplateDef(pid, expectedFrom)
        if (!r.ok) problems.push(`旧模板回写被拒：${r.violations.map(v => v.detail).join('；')}`)
      } else {
        await deleteTemplateDef(pid, tabId)
      }
      invalidateTemplateCache(tabId)
      // 恢复也要核：定义回不去就等于没恢复
      const now = await loadTemplateDef(pid, tabId)
      if (!sameDefIdentity(now, expectedFrom)) problems.push('旧模板回写后读回不一致')
      restored = problems.length === 0
    }
  } catch (e) {
    problems.push(`恢复过程异常：${e instanceof Error ? e.message : String(e)}`)
  }

  log.state = restored ? 'rolled-back' : 'rollback-failed'
  log.note = restored
    ? `迁移已中止并恢复到迁移前：${detail}`
    : `迁移已中止，但恢复不完整（${problems.join('；')}）：${detail}`
  log.steps.push(step('values', false, detail))
  log.updatedAt = Date.now()
  await saveMigrationLog(log).catch(() => { /* 日志都写不进去时，调用方仍拿到失败结果 */ })
  return { ok: false, code: restored ? code : 'rollback-failed', detail: log.note, log, recovered: restored }
}

function fail(
  code: MigrationFailCode,
  detail: string,
  log: MigrationLog | null,
  recovered = false,
): MigrationResult {
  return { ok: false, code, detail, log, recovered }
}

// ────────────────────────── 恢复 ──────────────────────────

export type RecoveryResult =
  | { ok: true; state: 'recovered'; restoredValues: number }
  | { ok: true; state: 'nothing-to-do'; log: MigrationLog }
  | { ok: false; code: 'no-log' | 'no-backup' | 'restore-incomplete'; detail: string }

/**
 * 手工/启动时恢复一个页签到迁移前。
 *
 * 🔴 幂等：已 `done` / `done-partial` 的迁移**不允许**用本函数回退 ——
 *    结构已经切过去，作者可能已经在写新字段了；那种情况该走"再迁移一次"，
 *    而不是把值按旧槽位硬搬回去（会覆盖新内容）。故这里只处理阻断态。
 */
export async function recoverTemplateMigration(pid: string, tabId: string): Promise<RecoveryResult> {
  const log = await loadMigrationLog(pid, tabId)
  if (!log) return { ok: false, code: 'no-log', detail: '没有该页签的迁移日志' }
  if (!isBlockingRecovery(log.state)) {
    return { ok: true, state: 'nothing-to-do', log }
  }
  const backup = await loadMigrationBackup(pid, tabId)
  if (!backup) {
    log.state = 'rollback-failed'
    log.note = '迁移日志存在但没有备份，无法自动恢复；请从项目正式备份恢复该页签'
    log.updatedAt = Date.now()
    await saveMigrationLog(log)
    return { ok: false, code: 'no-backup', detail: log.note }
  }

  const problems: string[] = []
  let restoredValues = 0
  try {
    restoredValues = await restoreValues(pid, tabId, backup.values)
    if (backup.def) {
      const r = await saveTemplateDef(pid, backup.def)
      if (!r.ok) problems.push(`旧模板回写被拒：${r.violations.map(v => v.detail).join('；')}`)
    } else {
      await deleteTemplateDef(pid, tabId)
    }
    invalidateTemplateCache(tabId)
    const now = await loadTemplateDef(pid, tabId)
    if (!sameDefIdentity(now, backup.def)) problems.push('旧模板回写后读回不一致')
  } catch (e) {
    problems.push(`恢复过程异常：${e instanceof Error ? e.message : String(e)}`)
  }

  if (problems.length > 0) {
    log.state = 'rollback-failed'
    log.note = `恢复未完成：${problems.join('；')}`
    log.updatedAt = Date.now()
    await saveMigrationLog(log)
    return { ok: false, code: 'restore-incomplete', detail: log.note }
  }

  log.state = 'rolled-back'
  log.note = '已恢复到迁移前（作者手动恢复）'
  log.updatedAt = Date.now()
  await saveMigrationLog(log)
  return { ok: true, state: 'recovered', restoredValues }
}

function isBlockingRecovery(state: MigrationState): boolean {
  return state === 'prepared' || state === 'writing' || state === 'rollback-failed'
}
