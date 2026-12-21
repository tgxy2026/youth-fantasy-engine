/**
 * Agent 写操作公共前置守卫与落盘核验（4.0.2 收拢去重）。
 *
 * 消除 `deleteTableRow` / `batchTableOps` / `updateTableRow` / `updateSettingCard`
 * 中重复的授权、存储可用性、项目打开状态、迁移窗口与 flush 回读校验样板。
 */
import type { AgentExecutorDeps } from '@/lib/agentHost/executor'
import {
  agentActionAllowed, fail, type AgentAction, type AgentScope, type AgentToolResult,
} from '@/lib/agentHost/contract'
import type { OwnedOperation } from '@/lib/storage/ownedOperation'

/** 校验写授权 + 存储可用 + 项目存在 + 项目已打开；通过返回 null，否则返回对应失败信封 */
export async function checkWritableProject(
  scope: AgentScope,
  deps: AgentExecutorDeps,
  projectId: string,
  action: AgentAction,
  deniedMessage: string,
): Promise<AgentToolResult | null> {
  if (!agentActionAllowed(scope, projectId, action)) return fail('SCOPE_DENIED', deniedMessage)
  const reason = deps.storageBlockReason()
  if (reason) return fail('STORAGE_BLOCKED', `引擎存储当前不可写入：${reason}`)
  const project = (await deps.getProjects()).find(item => item.id === projectId)
  if (!project) return fail('PROJECT_NOT_FOUND', `项目不存在：${projectId}`)
  if (deps.currentProjectId() !== projectId) return fail('PROJECT_NOT_OPEN', '请先在引擎中打开该项目。')
  return null
}

/** 统一执行 flush + 归属断言 + 落盘回读核验 */
export async function flushAndVerifyWrite(
  owner: OwnedOperation,
  deps: AgentExecutorDeps,
  verify: () => Promise<boolean>,
  messages: { changed: string; saveFailed: string; unverified: string },
): Promise<AgentToolResult | null> {
  let flushed = false
  try {
    flushed = await deps.flush()
    owner.assertCurrent()
  } catch {
    return fail('OUTCOME_UNKNOWN', messages.changed)
  }
  if (!flushed) return fail('SAVE_FAILED', messages.saveFailed)
  if (!await verify()) return fail('OUTCOME_UNKNOWN', messages.unverified)
  return null
}
