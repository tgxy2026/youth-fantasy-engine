// ============ 情节推演画布 · 会话内撤销 / 顺序取消 ============
//
// 3.8.4 · 第 14 批 C2：纯逻辑从 PlotCanvas 抽出，便于单测。
// 🔴 撤销栈只存在组件会话内：不写 DB、不写 localStorage；卸载时随组件一起丢弃，
//    已落库的推演快照仍由组件原有的防抖 / 卸载冲刷负责。

const PLOT_UNDO_LIMIT = 20

/**
 * 内联编辑卡片标题/要点（纯函数）：只改指定 id，内容没变则**原样返回同一数组**，
 * 调用方据此跳过撤销快照 —— 双击后直接失焦不该白占一步撤销。
 */
export function withCardEdit<T extends { id: string; chapter: string; text: string }>(
  cards: readonly T[],
  id: string,
  title: string,
  text: string,
): { cards: T[]; changed: boolean } {
  const cur = cards.find(c => c.id === id)
  if (!cur || (cur.chapter === title && cur.text === text)) return { cards: cards as T[], changed: false }
  return { cards: cards.map(c => (c.id === id ? { ...c, chapter: title, text } : c)), changed: true }
}

/** 入栈（保留最近 limit 步）。返回新数组，不修改入参。 */
export function pushPlotUndo<T>(stack: readonly T[], snapshot: T, limit = PLOT_UNDO_LIMIT): T[] {
  const room = Math.max(0, limit - 1)
  return [...stack.slice(-room), snapshot]
}

/** 出栈；空栈返回 null。返回的 snapshot 与剩余栈分开，调用方自行恢复状态。 */
export function popPlotUndo<T>(stack: readonly T[]): { snapshot: T; rest: T[] } | null {
  if (stack.length === 0) return null
  return { snapshot: stack[stack.length - 1], rest: stack.slice(0, -1) }
}

/**
 * 顺序执行任务；每次开始前检查 signal，一旦中止就不再发起后续任务。
 *
 * 🔴 中止发生在**当前任务进行中**时，要等它 settle 后由下一次循环检查截断 —— 调用方的 worker
 *    应把 signal 继续传给底层请求（aiBriefing 支持），这样在途请求也能尽快结束。
 *    本函数不吞 worker 的异常；调用方按自己的语义处理（例如取消视为正常结束）。
 */
export async function runSequentialWithAbort<T, R>(
  items: readonly T[],
  signal: AbortSignal,
  worker: (item: T, index: number) => Promise<R>,
): Promise<{ results: R[]; aborted: boolean }> {
  const results: R[] = []
  for (let i = 0; i < items.length; i++) {
    if (signal.aborted) return { results, aborted: true }
    results.push(await worker(items[i], i))
  }
  return { results, aborted: signal.aborted }
}
