/**
 * 用途路由标记（3.8.0 · M1）—— 叶子模块，零运行时依赖。
 *
 * 【为什么需要】是否启用「备用模型链」取决于这次调用来自哪个用途（创作 / 审校 / 整理），
 *   而 `chat()` 只拿到一个 provider 对象、不知道用途。`resolveProviderFor()` 在解析结果上
 *   打一个**不可枚举 Symbol** 标记，`chat()` 读取后即可按该用途的备用链做故障转移。
 *
 * 🔴 用 Symbol + 不可枚举：`JSON.stringify` / 对象展开都不会把它带进落库配置或请求载荷；
 *    provider 被保存时不会凭空多出字段（模型配置的存储形状保持不变）。
 */
import type { TaskRole } from '@/lib/ai/aiRouting'

const TASK_ROLE = Symbol('yfe.ai.taskRole')

/** 给解析出的 provider 打上用途标记（返回同一对象，便于链式书写） */
export function tagTaskRole<T extends object>(provider: T, role: TaskRole): T {
  Object.defineProperty(provider, TASK_ROLE, { value: role, enumerable: false, configurable: true })
  return provider
}

/** 读取用途标记；不是路由解析出来的 provider 返回 undefined（不启用备用链） */
export function taskRoleOf(provider: unknown): TaskRole | undefined {
  if (!provider || typeof provider !== 'object') return undefined
  const v = (provider as { [k: symbol]: unknown })[TASK_ROLE]
  return v === 'create' || v === 'review' || v === 'utility' ? v : undefined
}
