/**
 * 跑团工作台 · 总览条与存档（4.0 · Phase C 从 RunPanel 拆出）
 * 保留：标题 / 世界引用 / 线索秘密统计 / 复制战报 / 存档 / 检查点回滚 / 删除检查点 / 撤销回滚；
 * 新增：规则包标识（未知 id 回落默认并显示默认包名，不抛）。
 */
import { Copy } from 'lucide-react'
import { Button } from '@/components/common/Button'
import { getRulePack } from '@/lib/run/rules'
import { clockFillText } from '@/lib/run/clocks'
import type { RunSessionWithUndo } from '@/lib/run/store'
import { fmt } from '@/components/tavern/run/runUi'

export interface RunOverviewBarProps {
  session: RunSessionWithUndo
  stats: { acquired: number; total: number }
  busy?: boolean
  onCopyReport: () => void
  onCheckpoint: () => void
  onRollback: (cpId: string) => void
  onDropCheckpoint: (cpId: string) => void
  onUndoRollback: () => void
}

export default function RunOverviewBar({
  session, stats, busy = false, onCopyReport, onCheckpoint, onRollback, onDropCheckpoint, onUndoRollback,
}: RunOverviewBarProps) {
  const busyHint = busy ? '本轮 KP 仍在结算，请稍后再操作' : undefined
  const pack = getRulePack(session.rulePack)
  const clocks = session.clocks ?? []
  const agendas = session.agendas ?? []
  return (
    <div data-guide="run-overview" className="rounded-lg border border-ink-700 bg-ink-850/40 px-3 py-2">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-13 font-semibold text-ink-100">{session.title}</span>
        {session.worldRef && (
          <span className="rounded border border-ink-700 px-1.5 py-0.5 text-10 text-ink-400">
            引用世界「{session.worldRef.worldName ?? '世界'}」v{session.worldRef.version}
          </span>
        )}
        <span className="rounded border border-ink-700 px-1.5 py-0.5 text-10 text-ink-500" title={pack.description}>
          {pack.label}
        </span>
        <span className="text-10 text-ink-500">
          线索 {stats.acquired}/{stats.total} · 秘密已揭 {session.secrets.filter(x => x.unlocked).length}/{session.secrets.length}
          {clocks.length > 0 && <> · 时钟 {clocks.length}</>}
          {agendas.length > 0 && <> · 议程 {agendas.length}</>}
        </span>
        <div className="ml-auto flex items-center gap-1.5">
          <Button variant="secondary" size="sm" onClick={onCopyReport} title="复制本局行动、线索与结局战报"><Copy size={12} /> 复制战报</Button>
          <Button variant="secondary" size="sm" disabled={busy} title={busyHint ?? '保存当前进度为一个存档'} onClick={onCheckpoint}>存档</Button>
          {session.undoSnapshot && <Button variant="secondary" size="sm" disabled={busy} title={busyHint ?? '撤销上一次回滚'} onClick={onUndoRollback}>撤销回滚</Button>}
        </div>
      </div>
      {clocks.length > 0 && (
        <div className="mt-1 flex flex-wrap gap-1.5 text-10 text-ink-500">
          {clocks.map(c => {
            const full = c.filled >= c.segments
            return (
              <span key={c.id} className={`rounded border px-1.5 py-0.5 tabular-nums ${full ? 'border-amber/50 bg-amber/10 text-amber' : 'border-ink-700'}`}>
                {c.name} {clockFillText(c)}{full ? '（已满）' : ''}
              </span>
            )
          })}
        </div>
      )}
      {(session.checkpoints ?? []).length > 0 && (
        <div className="mt-1.5 flex flex-wrap gap-1.5">
          {(session.checkpoints ?? []).map(cp => (
            <span key={cp.id} className="inline-flex items-center gap-1 rounded border border-ink-700 px-1.5 py-0.5 text-10 text-ink-400">
              {cp.label || '档'} · {fmt(cp.at)}
              <Button variant="bare" type="button" disabled={busy} title={busyHint ?? '回到这个存档'} className="text-10 text-amber hover:underline disabled:opacity-45" onClick={() => onRollback(cp.id)}>回滚</Button>
              <Button variant="bare" type="button" disabled={busy} title={busyHint ?? '删除这个存档'} className="text-10 text-ink-500 hover:text-danger disabled:opacity-45" onClick={() => onDropCheckpoint(cp.id)}>✕</Button>
            </span>
          ))}
        </div>
      )}
    </div>
  )
}
