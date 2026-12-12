// ============ 一键拆书 · 运行控制条（3.8.4 · F5 从 BookBreakPanel 拆出）============
//
// 只做「开始 / 继续 / 重试 / 从头 / 丢弃 / 中止」与三种页头级告警的展示；
// 任务调度与台账仍在 BookBreakPanel（参数快照、断点判定都在那里）。
// 🔴 保留 data-guide="bookbreak-run" 锚点（页内引导按它定位）。
import { Loader2, Play } from 'lucide-react'
import { Button } from '@/components/common/Button'
import { abortTask } from '@/lib/ai/aiTaskCenter'
import { blockedHintFor } from '@/lib/ai/aiScope'
import type { BookBreakResume } from '@/lib/bookbreak/run'
import type { BookBreakTaskPreview } from '@/lib/bookbreak/taskStore'

interface BookBreakRunBarProps {
  ownerChanged: boolean
  running: boolean
  raw: string
  writingReady: boolean
  acpReady: boolean
  ledgerCounts: { pending: number; interrupted: number; cancelled: number; failed: number; succeeded: number } | null
  ledgerRemaining: number
  ledgerFailed: number
  ledgerHasProgress: boolean
  ledger: BookBreakTaskPreview | null
  resume: BookBreakResume | null
  task: { id: string; status: string; error?: string | null } | null
  progress: { message?: string } | null
  startError: string
  previewCount?: number
  start: (mode?: 'normal' | 'retry' | 'fresh' | 'dry-run') => void
  onDiscardLedger: () => void | Promise<void>
}

export default function BookBreakRunBar({
  ownerChanged, running, raw, writingReady, acpReady, ledgerCounts, ledgerRemaining,
  ledgerFailed, ledgerHasProgress, ledger, resume, task, progress, startError, previewCount = 0, start, onDiscardLedger,
}: BookBreakRunBarProps) {
  return (
    <>
      <div data-guide="bookbreak-run" className="mt-3 flex flex-wrap items-center gap-2">
        <Button size="sm" variant="primary" solid disabled={ownerChanged || running || !raw.trim() || !writingReady || (!!ledgerCounts && ledgerRemaining === 0)} title={!writingReady ? blockedHintFor(acpReady) : undefined} onClick={() => start()}>
          {running ? <Loader2 size={13} className="animate-spin" /> : <Play size={13} />}
          {running ? '抽取中…' : ledgerHasProgress ? (ledgerRemaining > 0 ? `继续抽取（只补剩余 ${ledgerRemaining}）` : ledgerFailed > 0 ? '没有待补单元' : '已完成（可从头重跑）') : resume ? '继续抽取' : '开始抽取'}
        </Button>
        {!running && !ledgerHasProgress && !resume && previewCount > 3 && (
          <Button size="sm" variant="secondary" disabled={ownerChanged || !raw.trim() || !writingReady} title="只试抽前 3 个单元，不写入正文与全书汇总，后续点继续抽取可直接复用" onClick={() => start('dry-run')}>
            试抽前 3 章
          </Button>
        )}
        {!running && ledgerFailed > 0 && (
          <Button size="sm" variant="secondary" onClick={() => start('retry')}>
            只重试失败单元（{ledgerFailed}）
          </Button>
        )}
        {!running && (resume || ledgerHasProgress) && (
          <Button size="sm" variant="secondary" onClick={() => start('fresh')}>
            从头重跑（丢弃断点）
          </Button>
        )}
        {!running && ledger && (
          <Button size="sm" variant="secondary" onClick={() => void onDiscardLedger()}>丢弃本机记录</Button>
        )}
        {running && task && (
          <Button size="sm" variant="danger" onClick={() => abortTask(task.id)}>中止</Button>
        )}
        {running && <span className="text-11 text-ink-400">{progress?.message ?? ''}</span>}
      </div>
      {ownerChanged && <div role="alert" className="mt-2 rounded border border-amber/30 bg-amber/5 px-3 py-2 text-11 text-amber">已有拆书任务属于另一项目或存储空间，不能在当前空间查看或继续。请回到原项目核对。</div>}
      {startError && <div role="alert" className="mt-2 rounded border border-amber/30 bg-amber/5 px-3 py-2 text-11 text-amber">{startError}</div>}
      {task?.status === 'failed' && <div role="alert" className="mt-2 rounded border border-danger/30 bg-danger/5 px-3 py-2 text-11 text-danger">上次拆书未完成：{task.error ? task.error.slice(0, 160) : '请检查网络和模型配置，并核对断点'}；已写入正文以实际内容为准。</div>}
    </>
  )
}
