/**
 * 3.5.6 · 检查类任务的 ACP 发送器注册表
 *
 * 为什么需要它：连续性 / 伏笔 / 健康诊断 / 术语去重 / 文风体检 / 读者审问分散在多个组件里，
 * 逐个组件传 `acpText` 既重复又容易漏接。这里由 App 在 ACP 就绪时注册一次，
 * 任务函数按自己的任务标识取发送器；未注册（API 模式 / 未连接）就返回 null，走原路径。
 *
 * 🔴 只放发送器，不放任何确认弹窗实现：确认由 `acpGatedText` 的 ask 完成，
 *    注册表本身不认识 UI，避免 lib → components 的反向依赖。
 */
import type { AcpTask } from './acpBridge'

/**
 * 3.8.0 · M3：长任务会话复用。
 *
 * 这些任务在一次运行里会对同一个 ACP Agent 连续发多段（整章改写的补字 / 压缩校准、
 * 逐块校对、整批摘要、拆书逐章、创意续写）。复用同一会话可省掉每段 4 秒的 session/new，
 * 并让后续段落继承本章上下文。键必须**按运行**唯一：重跑时不能捡到上一次的上下文。
 * 运行层的 POOL_MAX_USES 仍会兜底轮换，避免历史无限累积。
 */
const LONG_TASK_REUSE: ReadonlySet<AcpTask> = new Set([
  'chapter-rewrite', 'autocontinue', 'proofread', 'bookbreak', 'batch-summary',
])

export function longTaskReuseKey(task: AcpTask): string | undefined {
  if (!LONG_TASK_REUSE.has(task)) return undefined
  const random = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : Math.random().toString(36).slice(2) + Date.now().toString(36)
  return `${task}:${random}`
}

export type AcpTextFn = (prompt: string, opts?: { signal?: AbortSignal }) => Promise<string>
export type AcpTextFactory = (task: AcpTask, signal?: AbortSignal) => AcpTextFn | null

let factory: AcpTextFactory | null = null

export function setAcpTextFactory(fn: AcpTextFactory | null): void {
  factory = fn
}

/** 取某任务标识的发送器；未注册 / 工厂异常一律返回 null（调用方回退 API）。 */
export function acpTextFor(task: AcpTask, signal?: AbortSignal): AcpTextFn | null {
  try {
    return factory?.(task, signal) ?? null
  } catch {
    return null
  }
}

/** 仅测试用：清掉注册。 */
export function __resetAcpTextFactory(): void {
  factory = null
}
