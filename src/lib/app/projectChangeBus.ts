// ============ 项目切换轻事件总线 ============
// 让 App 层无需静态 import creativeSession（及其背后的 ai-tasks / ai-context 重型依赖），
// 仅在相关会话模块已加载后接收「项目已切换」通知。

type Listener = (nextProjectId: string) => void

const listeners = new Set<Listener>()

export function onProjectChanged(fn: Listener): () => void {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}

export function emitProjectChanged(nextProjectId: string): void {
  for (const fn of [...listeners]) {
    try { fn(nextProjectId) } catch { /* 单个订阅者异常不影响切换项目 */ }
  }
}
