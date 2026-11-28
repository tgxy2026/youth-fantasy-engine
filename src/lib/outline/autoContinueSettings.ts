/**
 * 逐章连写 / 优化工单 / 创意写作共用的「章后设定抽取与补登」逻辑（无 React 依赖）。
 */
import * as db from '@/lib/db'
import { requireProviderFor } from '@/lib/ai'
import type { CallRequestContext } from '@/lib/ai/callTracking'
import type { AttemptBudget } from '@/lib/ai/requestLedger'
import { checkEntityEvidence, describeEvidence } from '@/lib/ai/evidenceCheck'
import { askSoft } from '@/lib/editor/wordRange'
import { parseObjectArrayDetailed, asText } from '@/lib/ai/aiParse'
import { aiExtractSettingEntitiesWithStatus } from '@/lib/ai/aiTasks'
import type { StepResultState } from '@/lib/revision/revisionTypes'
import {
  classify, commitEntities, loadRegistry, normName,
  type CommitWrittenItem, type LedgerItem,
} from '@/lib/settings/settingLedger'
import { loadDraftMappingContexts, type DraftMappingContext } from '@/lib/flow/draftMapping'
import { resolveSemanticWrite } from '@/lib/templates/semanticWrite'
import { registerPrompt } from '@/lib/ai/promptSettings'

/** 已有设定更新策略（创建任务时由用户选择） */
export type ContinueStrategy = 'add-only' | 'confirm' | 'auto-update'

interface SettingUpdate { name: string; note: string }

/** 「设定更新侦测」的可编辑正文（出厂默认；作者可在「模型设置 → AI 提示词」里改） */
let P_setting_update_detect = `你是小说设定状态追踪与更新侦探。对比本章正文与已有设定资料，精准找出本章中发生的「实质性新信息与状态变化」（如：境界修为突破或跌落、人际/阵营关系确立或破裂、关键法宝道具获得/消耗/损毁、地点遭遇摧毁或易主、角色负伤/中毒/生死状态改变等）。

规则：
1. 聚焦实质状态变化：只报对后文有持续影响的长期状态演变，日常临时琐事（如「喝了一杯茶」「看了对方一眼」）绝不当作设定变化上报。
2. 实体名严格对齐：name 必须严格使用已有设定中的登记原名，不得擅自加前缀、称号或别名（如已有「萧凡」，不得写成「萧凡师兄」或「少年萧凡」）。
3. 事实求是：只报在本章正文中确有白纸黑字依据的变化，严禁脑补推测；没有实质变化时返回空数组 []。
4. 返回 JSON 数组，元素形如 {"name":"实体登记名","note":"一句话客观描述变化，如 突破至凝气四层"}，最多 10 条。
5. 只输出一个 JSON 数组，不要任何解释说明、不要 markdown 代码块标记。`

export type SettingsCommitState = 'done' | 'partial' | 'failed' | 'skipped' | 'cancelled'
export type SettingsCommitReason =
  | 'budget-exhausted'
  | 'extract-failed'
  | 'registry-unavailable'
  | 'commit-failed'
  | 'update-failed'
  | 'confirm-unavailable'
  | 'confirm-cancelled'
  | 'evidence-invalid'
export interface SettingsCommitResult {
  created: number
  failed: string[]
  written: CommitWrittenItem[]
  confirm?: { candidates: number; chosen: number }
  errors?: string[]
  state: SettingsCommitState
  reasons: SettingsCommitReason[]
}

/**
 * 由原因码与写入结果推出状态（唯一判据，避免各分支各写一套）。
 * 导出为纯函数：状态推导是 E 包契约的核心，必须能脱离模型与存储穷举单测。
 */
export function settingsCommitState(
  created: number, failed: readonly string[], reasons: readonly SettingsCommitReason[],
): SettingsCommitState {
  if (reasons.includes('budget-exhausted')) return 'skipped'
  if (reasons.includes('confirm-cancelled')) return 'cancelled'
  if (reasons.includes('confirm-unavailable')) return 'skipped'
  if (reasons.includes('registry-unavailable') || reasons.includes('extract-failed')) return 'failed'
  if (failed.length > 0) return created > 0 ? 'partial' : 'failed'
  if (reasons.includes('commit-failed') || reasons.includes('update-failed')) return 'failed'
  return 'done'
}

export async function extractAndCommitSettings(
  body: string, title: string, strategy: ContinueStrategy,
  onConfirm?: (cands: LedgerItem[]) => Promise<LedgerItem[] | null>,
  signal?: AbortSignal,
  request?: CallRequestContext,
  budget?: AttemptBudget,
  acpText?: (prompt: string) => Promise<string>,
): Promise<SettingsCommitResult> {
  if (budget?.exhausted) {
    return {
      created: 0, failed: [], written: [], state: 'skipped', reasons: ['budget-exhausted'],
      errors: [`${budget.label}的模型请求已达上限（${budget.used}/${budget.max}），设定整理已跳过`],
    }
  }
  budget?.consume(1)
  const entRun = await aiExtractSettingEntitiesWithStatus(body, title, {
    signal, ...(request ? { request } : {}), ...(acpText ? { acpText } : {}),
  })
  if (entRun.state !== 'completed') {
    return {
      created: 0, failed: [], written: [], state: 'failed', reasons: ['extract-failed'],
      errors: ['设定实体抽取未完整完成（' + (entRun.errorCode ?? entRun.state) + '）'],
    }
  }
  const entities = entRun.result?.data ?? []
  if (!entities.length) return { created: 0, failed: [], written: [], state: 'done', reasons: [] }
  const evidenceNote = describeEvidence(checkEntityEvidence(entities, body))

  let reg: Awaited<ReturnType<typeof loadRegistry>>
  try {
    reg = await loadRegistry()
  } catch (e) {
    return {
      created: 0, failed: [], written: [], state: 'failed', reasons: ['registry-unavailable'],
      errors: [`设定登记表读取失败，本章未做判重与补登：${e instanceof Error ? e.message : String(e)}`],
    }
  }
  const items = classify(entities, reg)
  const pid = db.getCurrentProjectId()

  const commitSafe = async (targets: LedgerItem[], label: string) => {
    try {
      return { ...(await commitEntities(targets, title, { pid })), error: '' }
    } catch (e) {
      return {
        created: 0,
        failed: targets.map(i => i.name).filter(Boolean),
        written: [] as CommitWrittenItem[],
        error: `${label}写入失败：${e instanceof Error ? e.message : String(e)}`,
      }
    }
  }

  const reportOf = (
    r: { created: number; failed: string[]; written?: CommitWrittenItem[]; error: string },
    extraReasons: SettingsCommitReason[] = [],
  ) => {
    const reasons: SettingsCommitReason[] = [...extraReasons]
    const errors: string[] = []
    if (r.error) { errors.push(r.error); reasons.push('commit-failed') }
    if (r.failed.length) {
      errors.push(`有 ${r.failed.length} 条设定没能登记：${r.failed.slice(0, 5).join('、')}${r.failed.length > 5 ? ' 等' : ''}`)
    }
    if (evidenceNote) { errors.push(evidenceNote); reasons.push('evidence-invalid') }
    return {
      created: r.created,
      failed: r.failed,
      written: r.written ?? [],
      ...(errors.length ? { errors } : {}),
      state: settingsCommitState(r.created, r.failed, reasons),
      reasons,
    } satisfies SettingsCommitResult
  }

  if (strategy === 'add-only') {
    const news = items.filter(i => i.status === 'new')
    return reportOf(await commitSafe(news, '新增设定'))
  }
  if (strategy === 'auto-update') {
    const news = items.filter(i => i.status === 'new')
    const r = await commitSafe(news, '新增设定')
    let w: { applied: number; state: StepResultState } = { applied: 0, state: 'failed' }
    let skippedByBudget = false
    if (budget?.exhausted) {
      skippedByBudget = true
    } else {
      budget?.consume(1)
      w = await applySettingUpdates(body, title, signal, request, acpText)
    }
    const out = reportOf(r, skippedByBudget ? [] : (w.state === 'failed' ? ['update-failed'] : []))
    const extra = skippedByBudget
      ? ['设定变化检测因请求预算到上限已跳过']
      : w.state === 'failed' ? ['设定变化检测失败（解析或请求异常）'] : []
    if (!extra.length) return out
    const errors = [...(out.errors ?? []), ...extra]
    const reasons: SettingsCommitReason[] = skippedByBudget
      ? [...out.reasons, 'budget-exhausted']
      : out.reasons
    return {
      ...out,
      errors,
      reasons,
      state: settingsCommitState(out.created, out.failed, reasons),
    }
  }
  const cands = items.filter(i => i.status === 'new' || i.status === 'duplicate')
  if (!cands.length) {
    return {
      created: 0, failed: [], written: [], state: 'done', reasons: [],
      ...(evidenceNote ? { errors: [evidenceNote] } : {}),
    }
  }
  if (!onConfirm) {
    return {
      created: 0, failed: [], written: [], state: 'skipped', reasons: ['confirm-unavailable'],
      ...(evidenceNote ? { errors: [evidenceNote] } : {}),
    }
  }
  const chosen = await onConfirm(cands)
  if (!chosen || !chosen.length) {
    return {
      created: 0, failed: [], written: [], state: 'cancelled', reasons: ['confirm-cancelled'],
      confirm: { candidates: cands.length, chosen: 0 },
      ...(evidenceNote ? { errors: [evidenceNote] } : {}),
    }
  }
  return {
    ...reportOf(await commitSafe(chosen, '新增设定')),
    confirm: { candidates: cands.length, chosen: chosen.length },
  }
}

async function extractSettingUpdates(body: string, title: string, signal?: AbortSignal, request?: CallRequestContext, acpText?: (prompt: string) => Promise<string>): Promise<{ updates: SettingUpdate[]; state: StepResultState }> {
  const cfg = acpText ? null : await requireProviderFor('create')
  const sys = P_setting_update_detect
  const text = await askSoft(cfg, sys, `【章节】${title || '（未命名章节）'}\n【本章正文】\n${body.trim() || '（空白）'}`, {
    signal, output: 'json-object', reasoning: 'off', ...(request ? { request } : {}),
    ...(acpText ? { acpText } : {}),
  })
  const parsed = parseObjectArrayDetailed(text)
  if (parsed.outcome === 'invalid') return { updates: [], state: 'failed' }
  const updates = parsed.data
    .filter(x => asText(x.name))
    .map(x => ({ name: asText(x.name), note: asText(x.note) }))
  return { updates, state: parsed.outcome === 'valid' ? 'completed' : 'partial' }
}

function pickNoteCol(data: Record<string, string>): string | null {
  for (const k of ['备注', '描述', '小传', '近况', '简介']) if (k in data) return k
  return null
}
function appendNote(existing: string | undefined, note: string): string {
  return (existing ? existing + '\n' : '') + note
}

function resolveNoteKey(
  ctx: DraftMappingContext | undefined, tabId: string, data: Record<string, string>, noteText: string,
): string | null {
  if (ctx) {
    const order = tabId.startsWith('char-') ? ['note'] : ['note', 'desc']
    for (const slot of order) {
      const wr = resolveSemanticWrite(ctx.template, ctx.plan, ctx.slots, { [slot]: noteText })
      const hit = wr.accepted.find(a => a.slot === slot)
      if (hit) return hit.fieldKey
    }
  }
  return pickNoteCol(data)
}

function findRegistered(reg: Awaited<ReturnType<typeof loadRegistry>>, name: string): { tabId: string; id: string } | null {
  const target = normName(name)
  if (!target) return null
  for (const list of Object.values(reg)) {
    for (const e of list) {
      if (normName(e.name) === target) return { tabId: e.tabId, id: e.id }
      if (e.aliases?.some(a => normName(a) === target)) return { tabId: e.tabId, id: e.id }
    }
  }
  return null
}

async function applySettingUpdates(
  body: string, title: string, signal?: AbortSignal, request?: CallRequestContext,
  acpText?: (prompt: string) => Promise<string>,
): Promise<{ applied: number; state: StepResultState }> {
  let run: { updates: SettingUpdate[]; state: StepResultState }
  try {
    run = await extractSettingUpdates(body, title, signal, request, acpText)
  } catch {
    return { applied: 0, state: 'failed' }
  }
  const updates = run.updates
  if (!updates.length) return { applied: 0, state: run.state }
  let reg: Awaited<ReturnType<typeof loadRegistry>>
  try {
    reg = await loadRegistry()
  } catch {
    return { applied: 0, state: 'failed' }
  }
  const ctxCache = new Map<string, DraftMappingContext | null>()
  const ctxOf = async (tabId: string): Promise<DraftMappingContext | undefined> => {
    if (ctxCache.has(tabId)) return ctxCache.get(tabId) ?? undefined
    const map = await loadDraftMappingContexts(db.getCurrentProjectId(), [tabId]).catch(() => new Map<string, DraftMappingContext>())
    const ctx = map.get(tabId) ?? null
    ctxCache.set(tabId, ctx)
    return ctx ?? undefined
  }
  for (const u of updates) {
    const hit = findRegistered(reg, u.name)
    if (!hit) continue
    try {
      if (hit.tabId.startsWith('char-')) {
        const recs = await db.getCardRecords(hit.tabId)
        const rec = recs.find(r => r.id === hit.id)
        if (rec) {
          const line = `[续写·${title}] ${u.note}`
          const col = resolveNoteKey(await ctxOf(hit.tabId), hit.tabId, rec.data, line)
          if (col) { rec.data[col] = appendNote(rec.data[col], line); await db.saveCardRecord(rec) }
        }
      } else {
        const rows = await db.getTableRows(hit.tabId)
        const row = rows.find(r => r.id === hit.id)
        if (row) {
          const line = `[续写·${title}] ${u.note}`
          const col = resolveNoteKey(await ctxOf(hit.tabId), hit.tabId, row.data, line)
          if (col) { row.data[col] = appendNote(row.data[col], line); await db.saveTableRow(row) }
        }
      }
    } catch { /* 单条失败不影响整体 */ }
  }
  return { applied: updates.length, state: run.state }
}

registerPrompt({ id: 'setting-update-detect', group: '设定与资料', name: '设定更新侦测', note: '对比本章正文与已有设定，找出状态变化。' }, () => P_setting_update_detect, t => { P_setting_update_detect = t })
