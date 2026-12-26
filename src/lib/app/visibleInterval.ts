// ============ 可见性感知定时器 ============
// 窗口最小化或标签页切至后台（document.hidden === true）时自动跳过轮询回调，
// 切回前台时立即补刷一次，降低桌面端常驻/挂机时的 CPU 与 IPC 唤醒开销。

export interface VisibleIntervalOptions {
  /** 启动时若处于前台是否立即执行一次（默认 true） */
  immediate?: boolean
}

export function startVisibleInterval(
  fn: () => void,
  ms: number,
  opts?: VisibleIntervalOptions,
): () => void {
  const isHidden = () => typeof document !== 'undefined' && document.hidden === true
  if (opts?.immediate !== false && !isHidden()) fn()
  const timer = setInterval(() => {
    if (!isHidden()) fn()
  }, ms)
  const onVisible = () => {
    if (!isHidden()) fn()
  }
  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('visibilitychange', onVisible)
  }
  return () => {
    clearInterval(timer)
    if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
      document.removeEventListener('visibilitychange', onVisible)
    }
  }
}
