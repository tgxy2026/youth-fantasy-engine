/**
 * 跑团工作台 · 共享小工具（4.0 · Phase C）
 * 纯展示辅助：错误文案 / 时间格式 / 结局档位样式 / 面板公共 props。
 */
import type { RunSessionWithUndo } from '@/lib/run/store'

export const errText = (e: unknown) => (e instanceof Error ? e.message : String(e))

export function fmt(ts: number): string {
  if (!ts) return '—'
  const d = new Date(ts)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

export const tierCls = (t: string) =>
  t === '达成' ? 'text-success' : t === '接近' ? 'text-amber' : 'text-ink-500'

export type RunPersist = (next: RunSessionWithUndo) => Promise<void>

export interface RunToolPanelProps {
  session: RunSessionWithUndo
  onPersist: RunPersist
}
