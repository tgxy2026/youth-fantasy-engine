/** Agent 写操作（设定卡 / 世界设定 / 表单 / 表格行 / 分卷创建） */
import * as db from '@/lib/db'
import { TABS } from '@/lib/schema'
import { isInternalFieldKey, isMultiSetTab, subTabIdOf } from '@/lib/world/worldSets'
import { getActivePack, modulesFor } from '@/lib/schemaTemplates/index'
import { acquireAgentForm, tableLeaseKey } from '@/lib/agentHost/formLease'
import { guardTabWrite, isTabMigrationActive } from '@/lib/templates/migrationGuard'
import { AUTONUM_GROUPS, nextAutoCode } from '@/lib/ai/autoCode'
import { markAiFields, markAiRecord } from '@/lib/ai/aiOrigin'
import { validateImport } from '@/lib/storage/tableIO'
import { AGENT_MUTABLE_TABLES } from '@/lib/agentHost/updateTableRow'
import { validateTableFields } from '@/lib/agentHost/validateTableFields'
import type { OwnedOperation } from '@/lib/storage/ownedOperation'
import type { CardRecord, FormData, Project, TableRow, Volume } from '@/lib/types'
import {
  MAX_CARD_NAME_CHARS, MAX_CARD_TOTAL_CHARS, MAX_FIELD_CHARS, MAX_NAME_CHARS,
  fail, type AgentAction, type AgentScope, type AgentToolResult, type AgentWriteNotice,
} from '@/lib/agentHost/contract'
import type { AgentExecutorDeps } from '@/lib/agentHost/executor'
import { str } from '@/lib/agentHost/executorArgs'

export interface ExecutorWriteContext {
  deps: AgentExecutorDeps
  projectOf(projectId: string): Promise<Project | AgentToolResult>
  requireAction(scope: AgentScope, projectId: string, action: AgentAction): AgentToolResult | null
  storageBlocked(): AgentToolResult | null
  confirmWrite<T>(
    owner: OwnedOperation,
    verify: () => Promise<boolean>,
    value: T,
    describeFailure: string,
    notice: AgentWriteNotice,
  ): Promise<AgentToolResult>
}

export function createExecutorWriteOps({ deps, projectOf, requireAction, storageBlocked, confirmWrite }: ExecutorWriteContext) {
  async function createSettingCard(args: Record<string, unknown>, scope: AgentScope): Promise<AgentToolResult> {
    const projectId = str(args, 'projectId', 200)
    const denied = requireAction(scope, projectId, 'setting:create')
    if (denied) return denied
    const blocked = storageBlocked()
    if (blocked) return blocked
    const project = await projectOf(projectId)
    if ('ok' in project) return project
    const tabId = str(args, 'tabId', 120)
    const name = str(args, 'name', MAX_CARD_NAME_CHARS).trim()
    const tab = deps.getTab(tabId)
    if (!tab || tab.type !== 'card') return fail('BAD_REQUEST', `栏目不是可写设定卡栏目：${tabId}`)
    const fields = args.fields
    if (!fields || typeof fields !== 'object' || Array.isArray(fields)) {
      return fail('BAD_REQUEST', '参数 fields 必填（对象：字段路径 / 字段名 → 字符串值）')
    }
    const schemaFields = deps.cardFieldsOf(tab)
    const byName = new Map(schemaFields.map(f => [f.name, f.path]))
    const byPath = new Set(schemaFields.map(f => f.path))
    const data: Record<string, string> = {}
    let total = 0
    for (const [key, raw] of Object.entries(fields as Record<string, unknown>)) {
      if (typeof raw !== 'string') return fail('BAD_REQUEST', `字段 ${key} 的值必须是字符串`)
      if (raw.length > MAX_FIELD_CHARS) return fail('BAD_REQUEST', `字段 ${key} 超过单字段上限（${MAX_FIELD_CHARS} 字符）`)
      const path = byPath.has(key) ? key : byName.get(key)
      if (!path) {
        const hint = schemaFields.slice(0, 12).map(f => f.path).join('、')
        return fail('BAD_REQUEST', `未知字段：${key}。该栏目可用字段示例：${hint}`)
      }
      total += raw.length
      if (total > MAX_CARD_TOTAL_CHARS) return fail('BAD_REQUEST', `字段内容总量超过上限（${MAX_CARD_TOTAL_CHARS} 字符）`)
      data[path] = raw
    }
    if (!Object.keys(data).length) return fail('BAD_REQUEST', '至少需要一个设定字段')
    const owner = deps.captureOwner(projectId)
    owner.assertCurrent()
    const all = await owner.store.getAll<CardRecord>('cardRecords')
    owner.assertCurrent()
    const sameTab = all.filter(r => r.projectId === projectId && r.tabId === tabId)
    const order = sameTab.reduce((max, r) => (Number.isFinite(r.order) && r.order > max ? r.order : max), -1) + 1
    const rec: CardRecord = {
      id: deps.uid(), projectId, tabId, name, data, order, createdAt: deps.now(),
    }
    if (await owner.store.get<CardRecord>('cardRecords', rec.id)) return fail('INTERNAL', '设定卡 ID 已存在，未创建。')
    await deps.saveCardRecord(rec, owner)
    return confirmWrite(owner, async () => {
      const saved = await owner.store.get<CardRecord>('cardRecords', rec.id)
      return !!saved && saved.projectId === projectId && saved.tabId === tabId && saved.name === name
        && Object.entries(data).every(([key, value]) => saved.data[key] === value)
    }, { cardId: rec.id, tabId, name, order, saved: true }, '创建设定卡后未能确认保存',
      { projectId, kind: 'setting', cardId: rec.id, tabId })
  }

  async function createWorldSet(args: Record<string, unknown>, scope: AgentScope): Promise<AgentToolResult> {
    const projectId = str(args, 'projectId', 200)
    const denied = requireAction(scope, projectId, 'setting:create')
    if (denied) return denied
    const blocked = storageBlocked()
    if (blocked) return blocked
    const project = await projectOf(projectId)
    if ('ok' in project) return project
    const tabId = str(args, 'tabId', 120)
    if (!isMultiSetTab(tabId)) return fail('BAD_REQUEST', `不是多套世界设定栏目：${tabId}`)
    const name = str(args, 'name', MAX_CARD_NAME_CHARS).trim()
    const fields = args.fields
    if (!fields || typeof fields !== 'object' || Array.isArray(fields)) return fail('BAD_REQUEST', 'fields 必须是对象。')
    const modules = modulesFor(tabId, getActivePack()) ?? []
    const schema = modules.flatMap(module => module.fields.map(field => ({ name: field.name, path: `${module.name}::${field.name}` })))
    const nameCounts = new Map<string, number>()
    for (const field of schema) nameCounts.set(field.name, (nameCounts.get(field.name) ?? 0) + 1)
    const paths = new Set(schema.map(field => field.path))
    const byName = new Map(schema.filter(field => nameCounts.get(field.name) === 1).map(field => [field.name, field.path]))
    const data: Record<string, string> = {}
    let total = 0
    for (const [key, value] of Object.entries(fields as Record<string, unknown>)) {
      if (typeof value !== 'string' || value.length > MAX_FIELD_CHARS) return fail('BAD_REQUEST', `字段 ${key} 必须是长度合规的字符串。`)
      const path = paths.has(key) ? key : byName.get(key)
      if (!path) return fail('BAD_REQUEST', `未知或重名字段：${key}，请使用完整字段路径。`)
      total += value.length
      if (total > MAX_CARD_TOTAL_CHARS) return fail('BAD_REQUEST', '字段内容总量超过上限。')
      data[path] = value
    }
    if (!Object.keys(data).length) return fail('BAD_REQUEST', '至少需要一个设定字段。')
    const owner = deps.captureOwner(projectId)
    const all = await owner.store.getAll<CardRecord>('cardRecords')
    const subTab = subTabIdOf(tabId)
    const order = all.filter(card => card.projectId === projectId && card.tabId === subTab)
      .reduce((max, card) => Math.max(max, card.order || 0), -1) + 1
    const record: CardRecord = { id: deps.uid(), projectId, tabId: subTab, name, data, order, createdAt: deps.now() }
    if (await owner.store.get<CardRecord>('cardRecords', record.id)) return fail('INTERNAL', '设定 ID 已存在，未创建。')
    await deps.saveCardRecord(record, owner)
    return confirmWrite(owner, async () => {
      const saved = await owner.store.get<CardRecord>('cardRecords', record.id)
      return !!saved && saved.projectId === projectId && saved.tabId === subTab && saved.name === name
        && Object.entries(data).every(([key, value]) => saved.data[key] === value)
    }, { cardId: record.id, tabId, name, order, active: false, saved: true }, '创建世界设定后未能确认保存',
    { projectId, kind: 'world-set', cardId: record.id, tabId })
  }

  async function updateForm(args: Record<string, unknown>, scope: AgentScope): Promise<AgentToolResult> {
    const projectId = str(args, 'projectId', 200)
    const denied = requireAction(scope, projectId, 'form:write')
    if (denied) return denied
    const blocked = storageBlocked()
    if (blocked) return blocked
    const project = await projectOf(projectId)
    if ('ok' in project) return project
    const tabId = str(args, 'tabId', 120)
    const tab = TABS.find(item => item.id === tabId && item.type === 'form')
    if (!tab) return fail('BAD_REQUEST', `不是可修改的表单：${tabId}`)
    const changes = args.fields, expected = args.expectedFields
    if (!changes || typeof changes !== 'object' || Array.isArray(changes)
      || !expected || typeof expected !== 'object' || Array.isArray(expected)) {
      return fail('BAD_REQUEST', 'fields 和 expectedFields 都必须是字段路径到字符串的对象。')
    }
    const paths = new Set((tab.modules ?? []).flatMap(module => module.fields.map(field => `${module.name}::${field.name}`)))
    const entries = Object.entries(changes as Record<string, unknown>)
    if (!entries.length || entries.length > 200) return fail('BAD_REQUEST', '必须提供 1 到 200 个字段。')
    const expectedValues = expected as Record<string, unknown>
    let total = 0
    for (const [path, value] of entries) {
      if (!paths.has(path) || isInternalFieldKey(path)) return fail('BAD_REQUEST', `未知或内部字段：${path}`)
      if (typeof value !== 'string' || value.length > MAX_FIELD_CHARS
        || typeof expectedValues[path] !== 'string' || (expectedValues[path] as string).length > MAX_FIELD_CHARS) {
        return fail('BAD_REQUEST', `字段 ${path} 和预期旧值必须为长度合规的字符串。`)
      }
      total += value.length
      if (total > MAX_CARD_TOTAL_CHARS) return fail('BAD_REQUEST', '字段内容总量超过上限。')
    }
    if (Object.keys(expectedValues).some(path => !Object.prototype.hasOwnProperty.call(changes, path))) {
      return fail('BAD_REQUEST', 'expectedFields 只能包含本次修改的字段。')
    }
    if (deps.unsavedDraft()) return fail('DRAFT_DIRTY', '引擎中有未保存的编辑草稿，请先保存后再修改表单。')
    const release = acquireAgentForm(projectId, tabId)
    if (!release) return fail('DRAFT_DIRTY', '该表单正在引擎中编辑或保存，请先离开并保存后重试。')
    try {
      const owner = deps.captureOwner(projectId)
      const migration = await guardTabWrite(projectId, tabId, 'import')
      if (migration) return fail('STORAGE_BLOCKED', `${migration.message} ${migration.hint}`)
      const key = `${projectId}::${tabId}`
      const old = await owner.store.get<FormData>('formData', key)
      const data = old?.data ?? {}
      for (const [path] of entries) {
        if ((data[path] ?? '') !== expectedValues[path]) return fail('CONFLICT', `字段已变化：${path}。请重新读取表单。`)
      }
      const next = markAiFields(
        { ...data, ...Object.fromEntries(entries) } as Record<string, string>,
        entries.map(([path]) => path),
        'mcp',
      )
      if (deps.unsavedDraft()) return fail('DRAFT_DIRTY', '读取期间出现未保存的编辑草稿，请先保存。')
      if (isTabMigrationActive(projectId, tabId)) return fail('STORAGE_BLOCKED', '该表单正在迁移模板，请稍后重新读取。')
      await owner.store.put('formData', { tabId: key, data: next } as FormData)
      void db.touchProject(projectId, owner.store)
      return await confirmWrite(owner, async () => {
        const saved = await owner.store.get<FormData>('formData', key)
        return !!saved && entries.every(([path, value]) => saved.data[path] === value)
      }, { projectId, tabId, fields: entries.map(([path]) => path), saved: true }, '修改表单后未能确认保存',
      { projectId, kind: 'form', tabId })
    } finally { release() }
  }

  async function createTableRow(args: Record<string, unknown>, scope: AgentScope): Promise<AgentToolResult> {
    const projectId = str(args, 'projectId', 200)
    const denied = requireAction(scope, projectId, 'table:create')
    if (denied) return denied
    const blocked = storageBlocked()
    if (blocked) return blocked
    const project = await projectOf(projectId)
    if ('ok' in project) return project
    const tabId = str(args, 'tabId', 120)
    const tab = TABS.find(item => item.id === tabId && item.type === 'table' && AGENT_MUTABLE_TABLES.has(item.id))
    if (!tab) return fail('BAD_REQUEST', `该表格暂不支持创建条目：${tabId}`)
    if (!args.fields || typeof args.fields !== 'object' || Array.isArray(args.fields)) return fail('BAD_REQUEST', 'fields 必须是对象。')
    const columns = tab.columns ?? []
    const data: Record<string, string> = Object.fromEntries(columns.map(column => [column.name, '']))
    let total = 0
    for (const [key, value] of Object.entries(args.fields as Record<string, unknown>)) {
      const column = columns.find(item => item.name === key)
      if (!column) return fail('BAD_REQUEST', `未知的字段：${key}`)
      if (column.hidden || key === '编号') return fail('READ_ONLY_FIELD', `字段 ${key} 由引擎维护，不可写入${key === '编号' ? '（编号在创建时自动分配）' : ''}。`)
      if (typeof value !== 'string' || value.length > MAX_FIELD_CHARS) return fail('BAD_REQUEST', `字段 ${key} 必须是长度合规的字符串。`)
      total += value.length
      if (total > MAX_CARD_TOTAL_CHARS) return fail('BAD_REQUEST', '字段内容总量超过上限。')
      data[key] = value
    }
    if (deps.unsavedDraft()) return fail('DRAFT_DIRTY', '引擎中有未保存的编辑草稿，请先保存。')
    const release = acquireAgentForm(projectId, tableLeaseKey(tabId))
    if (!release) return fail('DRAFT_DIRTY', '该表格正在引擎中编辑或保存，请先保存并离开后重试。')
    try {
      const owner = deps.captureOwner(projectId)
      const migration = await guardTabWrite(projectId, tabId, 'import')
      if (migration) return fail('STORAGE_BLOCKED', `${migration.message} ${migration.hint}`)
      const existing = (await owner.store.getAllByIndex<TableRow>('tableRows', 'tabId', tabId)).filter(row => row.projectId === projectId)
      if (columns.some(column => column.name === '编号') && AUTONUM_GROUPS.has(tab.group)) data['编号'] = nextAutoCode(tabId, existing)
      const fieldError = await validateTableFields(owner, tab, args.fields as Record<string, string>)
      if (fieldError) return fail(fieldError.code, fieldError.message)
      if ((tabId === 'timeline' || tabId === 'history') && data['发生时间'] && !data['结束时间']) data['结束时间'] = data['发生时间']
      const check = validateImport([data], tab, { existing, refValues: new Map() })[0]
      if (check.missing.length || check.dupExisting || check.codeConflict || check.dangling.length) {
        return fail('BAD_REQUEST', '条目缺少主字段、重复、编号冲突或存在无效引用。')
      }
      const producedKeys = Object.keys(data).filter(k => k !== '编号' && String(data[k] ?? '').trim().length > 0)
      const taggedData = producedKeys.length ? markAiRecord(data, 'mcp', producedKeys) : data
      const now = deps.now()
      const row: TableRow = { id: deps.uid(), projectId, tabId, data: taggedData, order: existing.reduce((max, item) => Math.max(max, item.order || 0), -1) + 1, createdAt: now, updatedAt: now }
      if (await owner.store.get<TableRow>('tableRows', row.id)) return fail('INTERNAL', '表格条目 ID 已存在，未创建。')
      if (deps.unsavedDraft()) return fail('DRAFT_DIRTY', '读取期间出现未保存的编辑草稿，请先保存。')
      if (isTabMigrationActive(projectId, tabId)) return fail('STORAGE_BLOCKED', '该表格正在迁移模板，请稍后重新读取。')
      await owner.store.put('tableRows', row)
      void db.touchProject(projectId, owner.store)
      return await confirmWrite(owner, async () => {
        const saved = await owner.store.get<TableRow>('tableRows', row.id)
        return !!saved && saved.projectId === projectId && saved.tabId === tabId
          && Object.entries(data).every(([key, value]) => saved.data[key] === value)
      }, { projectId, tabId, rowId: row.id, code: data['编号'] || undefined, saved: true }, '创建表格条目后未能确认保存',
      { projectId, kind: 'table', tabId })
    } finally { release() }
  }

  async function createVolume(args: Record<string, unknown>, scope: AgentScope): Promise<AgentToolResult> {
    const projectId = str(args, 'projectId', 200)
    const denied = requireAction(scope, projectId, 'volume:create')
    if (denied) return denied
    const blocked = storageBlocked()
    if (blocked) return blocked
    const project = await projectOf(projectId)
    if ('ok' in project) return project
    const title = str(args, 'title', MAX_NAME_CHARS).trim()
    const description = str(args, 'description', MAX_FIELD_CHARS, false)
    const owner = deps.captureOwner(projectId)
    const volumes = await deps.getVolumes(owner)
    const order = volumes.filter(volume => volume.projectId === projectId && !volume.isFree)
      .reduce((max, volume) => Math.max(max, volume.order), -1) + 1
    const volume: Volume = { id: deps.uid(), projectId, title, description, order, createdAt: deps.now() }
    if (await owner.store.get<Volume>('volumes', volume.id)) return fail('INTERNAL', '分卷 ID 已存在，未创建分卷。')
    await owner.store.put('volumes', volume)
    void db.touchProject(projectId, owner.store)
    return confirmWrite(owner, async () => {
      const saved = await owner.store.get<Volume>('volumes', volume.id)
      return !!saved && saved.projectId === projectId && saved.title === title
    }, { volumeId: volume.id, title, order, saved: true }, '创建分卷后未能确认保存',
    { projectId, kind: 'volume', volumeId: volume.id })
  }

  return { createSettingCard, createWorldSet, updateForm, createTableRow, createVolume }
}
