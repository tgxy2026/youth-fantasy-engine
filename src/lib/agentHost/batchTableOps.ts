/**
 * Agent 批量创建设定表条目（4.0.2）。
 *
 * 单次最多 50 行；全量预检通过后一次落盘、一次回读确认、一次账本记录，
 * 避免上百条设定录入时串行调上百次 `yfe_create_table_row`。
 */
import type { AgentExecutorDeps } from '@/lib/agentHost/executor'
import { acquireAgentForm, tableLeaseKey } from '@/lib/agentHost/formLease'
import {
  fail, MAX_CARD_TOTAL_CHARS, MAX_FIELD_CHARS,
  type AgentScope, type AgentToolResult,
} from '@/lib/agentHost/contract'
import { checkWritableProject, flushAndVerifyWrite } from '@/lib/agentHost/writeGuard'
import { AGENT_MUTABLE_TABLES } from '@/lib/agentHost/updateTableRow'
import { validateTableFields } from '@/lib/agentHost/validateTableFields'
import { TABS } from '@/lib/schema'
import { guardTabWrite, isTabMigrationActive } from '@/lib/templates/migrationGuard'
import { AUTONUM_GROUPS, findSelfParentCol, nextAutoCodeForTab } from '@/lib/ai/autoCode'
import { validateImport } from '@/lib/storage/tableIO'
import { touchProject } from '@/lib/db'
import { markAiRecord } from '@/lib/ai/aiOrigin'
import type { TableRow } from '@/lib/types'

const MAX_BATCH_ROWS = 50

export async function batchCreateTableRows(
  args: Record<string, unknown>,
  scope: AgentScope,
  deps: AgentExecutorDeps,
): Promise<AgentToolResult> {
  const projectId = typeof args.projectId === 'string' ? args.projectId : ''
  const tabId = typeof args.tabId === 'string' ? args.tabId : ''
  if (!projectId || !tabId || projectId.length > 200 || tabId.length > 120) {
    return fail('BAD_REQUEST', 'projectId 和 tabId 必须是非空字符串。')
  }
  const rawRows = args.rows
  if (!Array.isArray(rawRows) || rawRows.length < 1 || rawRows.length > MAX_BATCH_ROWS) {
    return fail('BAD_REQUEST', `参数 rows 必须是包含 1 到 ${MAX_BATCH_ROWS} 项的数组。`)
  }
  const guardErr = await checkWritableProject(scope, deps, projectId, 'table:create', '该项目未授权创建设定表条目。')
  if (guardErr) return guardErr
  const tab = TABS.find(item => item.id === tabId && item.type === 'table' && AGENT_MUTABLE_TABLES.has(item.id))
  if (!tab) return fail('BAD_REQUEST', `该表格暂不支持批量创建条目：${tabId}`)

  const columns = tab.columns ?? []
  const preparedInputs: Record<string, string>[] = []
  for (let i = 0; i < rawRows.length; i++) {
    const raw = rawRows[i]
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return fail('BAD_REQUEST', `第 ${i + 1} 行必须是字段对象。`)
    }
    const input = raw as Record<string, unknown>
    let total = 0
    const clean: Record<string, string> = {}
    for (const [key, value] of Object.entries(input)) {
      const column = columns.find(item => item.name === key)
      if (!column) return fail('BAD_REQUEST', `第 ${i + 1} 行含未知字段：${key}`)
      if (column.hidden || key === '编号') {
        return fail('READ_ONLY_FIELD', `第 ${i + 1} 行字段 ${key} 由引擎维护，不可写入${key === '编号' ? '（编号在创建时自动分配）' : ''}。`)
      }
      if (typeof value !== 'string' || value.length > MAX_FIELD_CHARS) {
        return fail('BAD_REQUEST', `第 ${i + 1} 行字段 ${key} 必须是长度合规的字符串。`)
      }
      total += value.length
      if (total > MAX_CARD_TOTAL_CHARS) return fail('BAD_REQUEST', `第 ${i + 1} 行字段内容总量超过上限。`)
      clean[key] = value
    }
    preparedInputs.push(clean)
  }

  if (deps.unsavedDraft()) return fail('DRAFT_DIRTY', '引擎中有未保存的编辑草稿，请先保存。')
  const release = acquireAgentForm(projectId, tableLeaseKey(tabId))
  if (!release) return fail('DRAFT_DIRTY', '该表格正在引擎中编辑或保存，请先保存并离开后重试。')
  try {
    const owner = deps.captureOwner(projectId)
    const migration = await guardTabWrite(projectId, tabId, 'import')
    if (migration) return fail('STORAGE_BLOCKED', `${migration.message} ${migration.hint}`)
    if (isTabMigrationActive(projectId, tabId)) return fail('STORAGE_BLOCKED', '该表格正在迁移模板，请稍后重试。')
    const existing = (await owner.store.getAllByIndex<TableRow>('tableRows', 'tabId', tabId)).filter(row => row.projectId === projectId)
    const workingExisting = [...existing]
    const parentCol = findSelfParentCol(tab)
    const displayCol = tab.displayCol ?? '名称'
    const created: TableRow[] = []
    let nextOrder = existing.reduce((max, item) => Math.max(max, item.order || 0), -1) + 1
    const baseNow = deps.now()

    for (let i = 0; i < preparedInputs.length; i++) {
      const clean = preparedInputs[i]
      const data: Record<string, string> = Object.fromEntries(columns.map(column => [column.name, '']))
      Object.assign(data, clean)
      const fieldsToValidate = { ...clean }
      if (parentCol && clean[parentCol]?.trim()) {
        const parentName = clean[parentCol].trim()
        const selfName = (clean[displayCol] ?? '').trim()
        if (selfName && parentName === selfName) {
          return fail('BAD_REQUEST', `第 ${i + 1} 行：字段 ${parentCol} 不能指向条目自身。`)
        }
        if (workingExisting.some(row => String(row.data[displayCol] ?? '').trim() === parentName)) {
          delete fieldsToValidate[parentCol]
        }
      }
      if (columns.some(column => column.name === '编号') && AUTONUM_GROUPS.has(tab.group)) {
        data['编号'] = nextAutoCodeForTab(tab, workingExisting, data)
      }
      const fieldError = await validateTableFields(owner, tab, fieldsToValidate)
      if (fieldError) return fail(fieldError.code, `第 ${i + 1} 行：${fieldError.message}`)
      if ((tabId === 'timeline' || tabId === 'history') && data['发生时间'] && !data['结束时间']) data['结束时间'] = data['发生时间']
      const check = validateImport([data], tab, { existing: workingExisting, refValues: new Map() })[0]
      if (check.missing.length || check.dupExisting || check.codeConflict || check.dangling.length) {
        return fail('BAD_REQUEST', `第 ${i + 1} 行缺少主字段、重复、编号冲突或存在无效引用。`)
      }
      const producedKeys = Object.keys(data).filter(k => k !== '编号' && String(data[k] ?? '').trim().length > 0)
      const taggedData = producedKeys.length ? markAiRecord(data, 'mcp', producedKeys) : data
      const now = baseNow + i
      const row: TableRow = { id: deps.uid(), projectId, tabId, data: taggedData, order: nextOrder++, createdAt: now, updatedAt: now }
      created.push(row)
      workingExisting.push(row)
    }

    if (deps.unsavedDraft()) return fail('DRAFT_DIRTY', '读取期间出现未保存的编辑草稿，请先保存。')
    if (isTabMigrationActive(projectId, tabId)) return fail('STORAGE_BLOCKED', '该表格正在迁移模板，请稍后重新读取。')
    for (const row of created) await owner.store.put('tableRows', row)
    void touchProject(projectId, owner.store)
    const last = created[created.length - 1]
    const flushErr = await flushAndVerifyWrite(owner, deps, async () => {
      const saved = await owner.store.get<TableRow>('tableRows', last.id)
      return !!saved && saved.projectId === projectId && saved.tabId === tabId
    }, {
      changed: '批量创建期间项目或存储状态改变，请先核对。',
      saveFailed: '批量创建可能已进入内存但未确认落盘，请先核对。',
      unverified: '批量创建后未能确认内容，请先核对。',
    })
    if (flushErr) return flushErr
    deps.notify({ projectId, kind: 'table', tabId })
    return {
      ok: true,
      value: {
        projectId, tabId, count: created.length, saved: true,
        rows: created.map(row => ({ rowId: row.id, code: row.data['编号'] || undefined, updatedAt: row.updatedAt })),
      },
    }
  } finally { release() }
}
