import type { AIProvider } from '@/lib/aiCore/core'
import { isProviderUsable } from '@/lib/aiCore/session'
import { isLocalModelBlocked, WEB_LOCAL_MODEL_NOTICE } from '@/lib/aiCore/localModelAccess'

export type AssistModelChoice = '' | 'acp' | string

export type ResolvedAssistModel =
  | { kind: 'api'; provider: AIProvider }
  | { kind: 'acp' }
  | { kind: 'error'; message: string }

/** 按项目隔离的「AI 辅助规划」窗口级模型选择键（仅存本机 yfe-ui:，不随项目数据导出） */
export function assistModelPrefKey(projectId: string): string {
  return `ai-assist-model::${projectId || 'default'}`
}

/**
 * 解析「AI 辅助规划」本次发送应使用的模型：
 * - 若窗口内显式指定（`choice !== ''`），严格按指定执行，不可用时明确报错、不静默回退全局；
 * - 若 `choice === ''`（跟随全局），沿用「当前启用 API 模型 → 就绪的 ACP」逻辑。
 */
export function resolveAssistModel(args: {
  choice: AssistModelChoice
  providers: readonly AIProvider[]
  activeId: string | null
  acpReady: boolean
}): ResolvedAssistModel {
  const { choice, providers, activeId, acpReady } = args
  if (choice === 'acp') {
    if (acpReady) return { kind: 'acp' }
    return { kind: 'error', message: '本窗口指定的 ACP Agent 当前未连接或不可用，请在下方切换其他模型或重新连接 ACP。' }
  }
  if (choice) {
    const picked = providers.find(p => p.id === choice)
    if (!picked) {
      return { kind: 'error', message: '本窗口指定的模型已从配置中移除，请在下拉框中重新选择或切回「跟随全局」。' }
    }
    if (isLocalModelBlocked(picked)) {
      return { kind: 'error', message: WEB_LOCAL_MODEL_NOTICE }
    }
    if (!isProviderUsable(picked)) {
      return { kind: 'error', message: `本窗口指定的模型「${picked.name}」配置不完整（缺少模型名、地址或密钥），请补全或切回「跟随全局」。` }
    }
    return { kind: 'api', provider: picked }
  }
  if (acpReady) return { kind: 'acp' }
  const usable = providers.filter(p => !isLocalModelBlocked(p))
  const byId = activeId ? usable.find(p => p.id === activeId) : undefined
  const active = (byId && isProviderUsable(byId) ? byId : usable.find(isProviderUsable)) ?? null
  if (active) return { kind: 'api', provider: active }
  return { kind: 'error', message: '尚未配置可用模型，请先到「工作面板 → 模型设置」里添加，或连接 ACP Agent。' }
}
