/**
 * Agent 删除设定表条目（4.0.2）。
 *
 * 与 UI `useTableSheetModel.removeRow` 口径一致：
 *   · 仅开放给 `AGENT_MUTABLE_TABLES`；
 *   · 需 `table:delete` 授权、`confirm: true` 与 `expectedUpdatedAt` 冲突检测；
 *   · 《地理风物》等存在子级归属时返回 `DEPENDENCY_BLOCKED`；
 *   · 其余表对 `编号` 引用做提示（不误拦正常清理）。
 */
import type { AgentExecutorDeps } from '@/lib/agentHost/executor'
import { acquireAgentForm, tableLeaseKey } from '@/lib/agentHost/formLease'
import { agentActionAllowed, fail, type AgentScope, type AgentToolResult } from '@/lib/agentHost/contract'
import { AGENT_MUTABLE_TABLES } from '@/lib/agentHost/updateTableRow'
import { TABS } from '@/lib/schema'
import { guardTabWrite, isTabMigrationActive } from '@/lib/templates/migrationGuard'
import { touchProject } from '@/lib/db'
import { countCodeRefs, codeRefWarning } from '@/lib/app/codeRefs'
import type { TableRow } from '@/lib/types'
import { descendantIds, mapNameOf, rowUpdatedAt } from '@/lib/agentHost/mapOps'

export async function deleteTableRowTool(
  args: Record<string, unknown>,
  scope: AgentScope,
  deps: AgentExecutorDeps,
): Promise<AgentToolResult> {
  const projectId = typeof args.projectId === 'string' ? args.projectId : ''
  const tabId = typeof args.tabId === 'string' ? args.tabId : ''
  const rowId = typeof args.rowId === 'string' ? args.rowId : ''
  const expectedUpdatedAt = typeof args.expectedUpdatedAt === 'number' && Number.isInteger(args.expectedUpdatedAt) ? args.expectedUpdatedAt : -1
  if (!projectId || !tabId || !rowId || [projectId, tabId, rowId].some(v => v.length > 200)) {
    return fail('BAD_REQUEST', 'projectId、tabId 和 rowId 必须是非空字符串。')
  }
  if (expectedUpdatedAt < 0) return fail('BAD_REQUEST', 'expectedUpdatedAt 必须是非负整数。')
  if (args.confirm !== true) return fail('BAD_REQUEST', '删除设定表条目必须传 confirm: true。')
  if (!agentActionAllowed(scope, projectId, 'table:delete')) return fail('SCOPE_DENIED', '该项目未授权删除设定表条目。')
  const reason = deps.storageBlockReason()
  if (reason) return fail('STORAGE_BLOCKED', `引擎存储当前不可写入：${reason}`)
  const project = (await deps.getProjects()).find(item => item.id === projectId)
  if (!project) return fail('PROJECT_NOT_FOUND', `项目不存在：${projectId}`)
  if (deps.currentProjectId() !== projectId) return fail('PROJECT_NOT_OPEN', '请先在引擎中打开该项目。')
  const tab = TABS.find(item => item.id === tabId && item.type === 'table' && AGENT_MUTABLE_TABLES.has(item.id))
  if (!tab) return fail('BAD_REQUEST', `该表格暂不支持删除条目：${tabId}`)
  if (deps.unsavedDraft()) return fail('DRAFT_DIRTY', '引擎中有未保存的编辑草稿，请先保存。')
  const release = acquireAgentForm(projectId, tableLeaseKey(tabId))
  if (!release) return fail('DRAFT_DIRTY', '该表格正在编辑或保存，请先保存并离开后重试。')
  try {
    const owner = deps.captureOwner(projectId)
    const migration = await guardTabWrite(projectId, tabId, 'import')
    if (migration) return fail('STORAGE_BLOCKED', `${migration.message} ${migration.hint}`)
    if (isTabMigrationActive(projectId, tabId)) return fail('STORAGE_BLOCKED', '表格正在迁移模板，请稍后重试。')
    const old = await owner.store.get<TableRow>('tableRows', rowId)
    if (!old || old.projectId !== projectId || old.tabId !== tabId) return fail('NOT_FOUND', `表格条目不存在：${rowId}`)
    const currentUpdatedAt = rowUpdatedAt(old)
    if (currentUpdatedAt !== expectedUpdatedAt) {
      return fail('CONFLICT', '条目已在引擎中更新，请重新读取。', { rowId, updatedAt: currentUpdatedAt })
    }
    if (tabId === 'geography') {
      const all = (await owner.store.getAllByIndex<TableRow>('tableRows', 'tabId', 'geography')).filter(item => item.projectId === projectId)
      const descendants = descendantIds(all, rowId)
      if (descendants.size) {
        const children = all.filter(item => descendants.has(item.id)).slice(0, 20).map(item => ({ id: item.id, name: mapNameOf(item) }))
        return fail('DEPENDENCY_BLOCKED', `地点「${mapNameOf(old)}」下仍有 ${descendants.size} 个子级地点，未删除。请先修改其「层级归属」或删除子级。`, {
          rowId, children, total: descendants.size,
        })
      }
    }
    const warnings: string[] = []
    const code = (old.data['编号'] ?? '').trim()
    if (code) {
      try {
        const refs = await countCodeRefs(code, { tabId, rowId })
        const warn = codeRefWarning(code, refs).trim()
        if (warn) warnings.push(warn)
      } catch { /* 引用统计失败不阻断删除 */ }
    }
    await owner.store.del('tableRows', rowId)
    void touchProject(projectId, owner.store)
    let flushed = false
    try { flushed = await deps.flush(); owner.assertCurrent() }
    catch { return fail('OUTCOME_UNKNOWN', '删除期间项目或存储状态改变，请先核对。') }
    if (!flushed) return fail('SAVE_FAILED', '删除可能已在内存生效但未确认落盘，请先核对。')
    if (await owner.store.get<TableRow>('tableRows', rowId)) {
      return fail('OUTCOME_UNKNOWN', '删除后未能确认结果，请先在引擎中核对。')
    }
    deps.notify({ projectId, kind: 'table', tabId })
    return {
      ok: true,
      value: {
        projectId, tabId, rowId, code: code || undefined, deleted: true,
        ...(warnings.length ? { warnings } : {}),
      },
    }
  } finally { release() }
}
