/**
 * Agent 实体改名预览与级联替换（4.0.2）。
 *
 * 与 UI `EntityRenameModal` 共享同一套纯规划器 `planEntityRename` 与写入器 `applyEntityRenameHits`：
 *   · `previewEntityRename`：只读返回结构化引用 / 自由文本 / 正文三组命中与跳过项；
 *   · `renameEntity`：解除「MCP 无法重命名角色卡」限制，同时禁止在有结构化引用时静默孤儿改名。
 */
import type { AgentExecutorDeps } from '@/lib/agentHost/executor'
import {
  agentActionAllowed, fail, MAX_NAME_CHARS,
  type AgentAction, type AgentScope, type AgentToolResult,
} from '@/lib/agentHost/contract'
import { GEO_MAPS_TAB, TABS } from '@/lib/schema'
import { touchProject } from '@/lib/db'
import type { CalendarDef, CardRecord, TableRow } from '@/lib/types'
import {
  ENTITY_KIND_LABELS, planEntityRename, type EntityKind, type RenameHit,
} from '@/lib/world/entityRename'
import { applyEntityRenameHits, loadProjectRenameSnapshot } from '@/lib/world/entityRenameApply'
import { readString, requireOpenProject, rowUpdatedAt } from '@/lib/agentHost/mapOps'

const VALID_KINDS = new Set<EntityKind>([
  'character', 'nation', 'geography', 'geomap', 'race', 'item', 'history', 'term', 'calendar', 'other-card',
])

const KIND_TO_TAB: Partial<Record<EntityKind, string>> = {
  nation: 'nations',
  geography: 'geography',
  geomap: 'geomaps',
  race: 'races',
  item: 'items',
  history: 'history',
  term: 'terms',
}

function requiredActionForKind(kind: EntityKind): AgentAction {
  if (kind === 'character' || kind === 'other-card') return 'setting:write'
  if (kind === 'geomap') return 'map:write'
  return 'table:write'
}

function primaryColOfTab(tabId: string): string {
  if (tabId === 'geomaps') return GEO_MAPS_TAB.displayCol ?? '名称'
  return TABS.find(t => t.id === tabId)?.displayCol ?? '名称'
}

function parseKind(raw: unknown): EntityKind | null {
  if (typeof raw !== 'string') return null
  const k = raw.trim() as EntityKind
  return VALID_KINDS.has(k) ? k : null
}

/** 只读：预览改名影响面。 */
export async function previewEntityRename(
  args: Record<string, unknown>,
  deps: AgentExecutorDeps,
): Promise<AgentToolResult> {
  const projectId = readString(args, 'projectId', 200)
  const entityKind = parseKind(args.entityKind)
  if (!entityKind) return fail('BAD_REQUEST', `不支持的 entityKind：${String(args.entityKind)}`)
  const oldName = readString(args, 'oldName', MAX_NAME_CHARS).trim()
  const newName = readString(args, 'newName', MAX_NAME_CHARS).trim()
  if (oldName === newName) return fail('BAD_REQUEST', 'newName 必须与 oldName 不同。')
  const sourceId = readString(args, 'sourceId', 200, false).trim() || undefined
  const sourceTabId = readString(args, 'sourceTabId', 120, false).trim() || undefined
  const projectError = await requireOpenProject(projectId, deps)
  if (projectError) return projectError
  const owner = deps.captureOwner(projectId)
  const snapshot = await loadProjectRenameSnapshot(projectId, owner.store)
  const plan = planEntityRename(snapshot, { entityKind, oldName, newName, sourceId, sourceTabId })
  const compact = (h: RenameHit) => ({
    id: h.id,
    targetType: h.targetType,
    targetId: h.targetId,
    tabId: h.tabId,
    tabLabel: h.tabLabel,
    recordTitle: h.recordTitle,
    fieldKey: h.fieldKey,
    fieldLabel: h.fieldLabel,
    matchMode: h.matchMode,
    matchCount: h.matchCount,
    beforeSnippet: h.beforeSnippet,
    afterSnippet: h.afterSnippet,
    defaultChecked: h.defaultChecked,
  })
  return {
    ok: true,
    value: {
      projectId,
      entityKind,
      entityKindLabel: ENTITY_KIND_LABELS[entityKind],
      oldName,
      newName,
      isShortTerm: plan.isShortTerm,
      totalHits: plan.totalHits,
      structuredHits: plan.structuredHits.map(compact),
      textHits: plan.textHits.map(compact),
      chapterHits: plan.chapterHits.map(compact),
      skipped: plan.skipped,
    },
  }
}

/** 写入：执行实体改名与可选级联同步。 */
export async function renameEntity(
  args: Record<string, unknown>,
  scope: AgentScope,
  deps: AgentExecutorDeps,
): Promise<AgentToolResult> {
  const projectId = readString(args, 'projectId', 200)
  const entityKind = parseKind(args.entityKind)
  if (!entityKind) return fail('BAD_REQUEST', `不支持的 entityKind：${String(args.entityKind)}`)
  const newName = readString(args, 'newName', MAX_NAME_CHARS).trim()
  const sourceId = readString(args, 'sourceId', 200, false).trim()
  const oldNameArg = readString(args, 'oldName', MAX_NAME_CHARS, false).trim()
  const expectedOldName = readString(args, 'expectedOldName', MAX_NAME_CHARS, false).trim()
  const syncStructured = args.syncStructured !== false
  const syncText = args.syncText === true
  const syncChapters = args.syncChapters === true
  const allowOrphan = args.allowOrphan === true
  const writeChangelog = args.writeChangelog !== false
  const selectedIdsArg = Array.isArray(args.selectedHitIds)
    ? new Set(args.selectedHitIds.filter((v): v is string => typeof v === 'string'))
    : null
  if (args.confirm !== true) return fail('BAD_REQUEST', '执行实体改名必须传 confirm: true（建议先调用 yfe_preview_entity_rename）。')

  const neededAction = requiredActionForKind(entityKind)
  if (!agentActionAllowed(scope, projectId, neededAction)) {
    return fail('SCOPE_DENIED', `该项目未授权执行「${neededAction}」动作。`)
  }
  const blocked = deps.storageBlockReason()
  if (blocked) return fail('STORAGE_BLOCKED', `引擎存储当前不可写入：${blocked}`)
  if (deps.unsavedDraft()) return fail('DRAFT_DIRTY', '引擎中有未保存的编辑草稿，请先保存。')
  const projectError = await requireOpenProject(projectId, deps)
  if (projectError) return projectError

  const owner = deps.captureOwner(projectId)
  owner.assertCurrent()

  // ① 读取源实体并确定 oldName
  let oldName = oldNameArg
  let sourceTabId = ''
  let sourceCard: CardRecord | undefined
  let sourceRow: TableRow | undefined
  let calendarList: CalendarDef[] | undefined

  if (entityKind === 'character' || entityKind === 'other-card') {
    if (!sourceId) return fail('BAD_REQUEST', '改名角色卡或设定卡必须传入 sourceId。')
    sourceCard = await owner.store.get<CardRecord>('cardRecords', sourceId)
    if (!sourceCard || sourceCard.projectId !== projectId) return fail('NOT_FOUND', `设定卡不存在：${sourceId}`)
    oldName = sourceCard.name.trim()
    sourceTabId = sourceCard.tabId
  } else if (entityKind === 'calendar') {
    if (!oldName) return fail('BAD_REQUEST', '改名历法必须传入 oldName。')
    const kv = await owner.store.get<{ value?: CalendarDef[] }>('settingsKV', `${projectId}::calendars`)
    calendarList = Array.isArray(kv?.value) ? kv.value : []
    if (!calendarList.some(c => c.name === oldName)) return fail('NOT_FOUND', `历法不存在：${oldName}`)
  } else {
    const tabId = KIND_TO_TAB[entityKind]!
    if (!sourceId) return fail('BAD_REQUEST', `改名「${ENTITY_KIND_LABELS[entityKind]}」必须传入 sourceId。`)
    sourceRow = await owner.store.get<TableRow>('tableRows', sourceId)
    if (!sourceRow || sourceRow.projectId !== projectId || sourceRow.tabId !== tabId) {
      return fail('NOT_FOUND', `目标条目不存在：${sourceId}`)
    }
    const pCol = primaryColOfTab(tabId)
    oldName = String(sourceRow.data[pCol] ?? '').trim()
    sourceTabId = tabId
  }

  if (expectedOldName && oldName !== expectedOldName) {
    return fail('CONFLICT', `实体当前名称已是「${oldName}」，与 expectedOldName「${expectedOldName}」不符。`, { oldName })
  }
  if (!oldName || oldName === newName) return fail('BAD_REQUEST', '新名称不能与当前名称相同。')

  // 名称唯一性校验（表格类与历法）
  if (sourceRow && sourceTabId) {
    const pCol = primaryColOfTab(sourceTabId)
    const peers = (await owner.store.getAllByIndex<TableRow>('tableRows', 'tabId', sourceTabId))
      .filter(r => r.projectId === projectId && r.id !== sourceRow!.id)
    if (peers.some(r => String(r.data[pCol] ?? '').trim() === newName)) {
      return fail('BAD_REQUEST', `名称「${newName}」已存在于「${ENTITY_KIND_LABELS[entityKind]}」中。`)
    }
  } else if (calendarList && calendarList.some(c => c.name === newName)) {
    return fail('BAD_REQUEST', `历法名称「${newName}」已存在。`)
  }

  // ② 计算影响面与本次选中的命中
  const snapshot = await loadProjectRenameSnapshot(projectId, owner.store)
  const plan = planEntityRename(snapshot, {
    entityKind,
    oldName,
    newName,
    sourceId: sourceId || undefined,
    sourceTabId: sourceTabId || undefined,
  })
  const pickedStructured = plan.structuredHits.filter(h => (selectedIdsArg ? selectedIdsArg.has(h.id) : syncStructured))
  const pickedText = plan.textHits.filter(h => (selectedIdsArg ? selectedIdsArg.has(h.id) : syncText))
  const pickedChapter = plan.chapterHits.filter(h => (selectedIdsArg ? selectedIdsArg.has(h.id) : syncChapters))

  // 禁止在有结构化引用时静默孤儿改名（需显式 allowOrphan: true）
  if (plan.structuredHits.length > 0 && pickedStructured.length < plan.structuredHits.length && !allowOrphan) {
    return fail(
      'DEPENDENCY_BLOCKED',
      `仍有 ${plan.structuredHits.length - pickedStructured.length} 处结构化引用未同步，已拒绝孤儿改名。请传 syncStructured: true 同步，或显式传 allowOrphan: true 仅改当前名。`,
      {
        oldName, newName,
        structuredCount: plan.structuredHits.length,
        sample: plan.structuredHits.slice(0, 10).map(h => ({ id: h.id, tabLabel: h.tabLabel, recordTitle: h.recordTitle, fieldLabel: h.fieldLabel })),
      },
    )
  }

  // ③ 先提交源实体自身改名
  const now = deps.now()
  if (sourceCard) {
    const nextData = { ...sourceCard.data }
    for (const k of Object.keys(nextData)) {
      if (k.endsWith('::姓名') && !nextData[k]?.trim()) nextData[k] = newName
    }
    const updatedCard: CardRecord = { ...sourceCard, name: newName, data: nextData }
    await owner.store.put('cardRecords', updatedCard)
    deps.notify({ projectId, kind: 'setting', cardId: sourceCard.id, tabId: sourceCard.tabId })
  } else if (sourceRow) {
    const pCol = primaryColOfTab(sourceTabId)
    const updatedRow: TableRow = {
      ...sourceRow,
      data: { ...sourceRow.data, [pCol]: newName },
      updatedAt: Math.max(now, rowUpdatedAt(sourceRow) + 1),
    }
    await owner.store.put('tableRows', updatedRow)
    deps.notify({ projectId, kind: 'table', tabId: sourceTabId })
  } else if (calendarList) {
    const nextList = calendarList.map(c => (c.name === oldName ? { ...c, name: newName } : c))
    await owner.store.put('settingsKV', { key: `${projectId}::calendars`, value: nextList })
  }

  // ④ 事务级联替换命中项 + 可选写入设定变更台账
  const selectedHits = [...pickedStructured, ...pickedText, ...pickedChapter]
  const applied = await applyEntityRenameHits({
    projectId,
    entityKind,
    oldName,
    newName,
    hits: selectedHits,
    writeChangelog: writeChangelog && (selectedHits.length > 0 || !!sourceCard || !!sourceRow || !!calendarList),
    store: owner.store,
    now: deps.now,
  })
  if (applied.error) {
    return fail('SAVE_FAILED', `级联替换失败${applied.rolledBack ? '（已尝试回滚）' : ''}：${applied.error}`)
  }

  void touchProject(projectId, owner.store)
  let flushed = false
  try {
    flushed = await deps.flush()
    owner.assertCurrent()
  } catch {
    return fail('OUTCOME_UNKNOWN', '改名期间项目或存储状态变化，请先在引擎中核对。')
  }
  if (!flushed) return fail('SAVE_FAILED', '改名可能已进入内存但未确认落盘，请先核对。')

  return {
    ok: true,
    value: {
      projectId,
      entityKind,
      sourceId: sourceId || undefined,
      oldName,
      newName,
      appliedHits: applied.appliedHits,
      appliedRecords: applied.appliedRecords,
      structuredApplied: pickedStructured.length,
      textApplied: pickedText.length,
      chaptersUpdated: applied.chaptersUpdated,
      touchedTabIds: applied.touchedTabIds,
      changelogCode: applied.changelogCode,
      saved: true,
    },
  }
}
