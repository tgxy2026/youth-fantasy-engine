/**
 * 顶栏「连接模式」状态胶囊（3.8.0 · M1-D 从 `AIConfigPanel` 抽出）。
 * 纯展示：稳定 / 切换中 / 不可用 三态与配色口径保持不变。
 */
import type { ConnectionModeStatus } from '@/lib/agentHost/modeBridge'

export default function ConnectionModeCapsule({ status }: { status: ConnectionModeStatus | null }) {
  if (!status) return null
  const phase = status.phase
  return (
    <span className={`ml-auto inline-flex items-center gap-1.5 text-11 ${phase === 'stable' ? 'text-ink-500' : 'text-amber'}`}
      data-connection-mode-capsule={phase}>
      <span className={`h-1.5 w-1.5 rounded-full ${phase === 'switching' ? 'bg-amber animate-pulse' : phase === 'blocked' ? 'bg-amber' : 'bg-emerald-400'}`} />
      {phase === 'switching' ? '切换中' : phase === 'blocked' ? '不可用' : '已生效'}
    </span>
  )
}
