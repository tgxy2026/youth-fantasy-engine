import type { Chapter } from '@/lib/types'
import * as db from '@/lib/db'
import type { OwnedOperation } from '@/lib/storage/ownedOperation'
import { confirmDialog, showToast } from '@/components/dialogs/dialogs'
import { chapterSeqOf } from '@/lib/outline/chapterSeq'
import { syncChapterMaster } from '@/lib/outline/chapterMaster'
import { aiChapterSummary } from '@/lib/ai/aiTasks'
import { useTaskRunner } from '@/lib/ai/aiTaskCenter'
import { runRegenSummaries, regenSummaryText, type RegenOutcome } from '@/components/editor/regenSummaries'
import { createRegenAcpSend } from '@/components/editor/regenAcp'
import type { useAcpWriting } from '@/lib/agentHost/useAcpWriting'

/** 全书章节压缩摘要批量重生成（接入任务中心、支持 ACP 与中止） */
export function useEditorSummaryRegen(
  writingReady: boolean,
  acpWriting: ReturnType<typeof useAcpWriting>,
  saveChapterWithAi: (ch: Chapter) => Promise<void>,
  storageOwner: OwnedOperation,
) {
  const regenT = useTaskRunner<RegenOutcome>({
    ownerTab: 'editor', kind: 'regen-summaries', title: '批量重生成章节摘要', writes: ['chapters'],
  })
  const regenAll = regenT.running
  const regenFailures = regenT.result?.failed ?? []
  const stopRegenAll = () => regenT.stop()

  const regenAllSummaries = async () => {
    if (!writingReady || regenT.running) return
    const ok = await confirmDialog({
      title: '批量重生成章节摘要',
      message: '将对全书所有「有正文」的章节，用 AI 重新生成约 1/10 长度的压缩摘要（覆盖现有摘要）。章节较多时耗时较长、会消耗较多调用，确定继续吗？',
    })
    if (!ok) return
    regenT.run(async ctx => {
      const all = await db.getAllChapters()
      const vols = await db.getAllVolumes()
      const acpSend = acpWriting?.ready ? createRegenAcpSend(acpWriting, ctx.signal) : null
      const outcome = await runRegenSummaries(all, {
        signal: ctx.signal,
        isAborted: () => ctx.isAborted(),
        summarize: (text, opts) => acpSend
          ? aiChapterSummary(text, { ...opts, acpText: prompt => acpSend(prompt) })
          : aiChapterSummary(text, opts),
        save: async next => { await saveChapterWithAi(next) },
        syncMaster: async next => { await syncChapterMaster(next, chapterSeqOf(vols, all, next.id), undefined, storageOwner) },
        onProgress: (attempted, total) => ctx.progress({ attempted, total }),
        onBatch: (attempted, total) => showToast(`已重生成摘要 ${attempted}/${total}`, 'info'),
      })
      return outcome
    }, info => {
      if (info.status === 'done' && info.result) return regenSummaryText(info.result)
      if (info.status === 'aborted') return { text: '批量重生成已中止 —— 已完成的部分保持已更新', kind: 'info' as const }
      return { text: '批量重生成失败：' + (info.error || '未知原因'), kind: 'error' as const }
    })
  }

  return { regenAll, regenFailures, stopRegenAll, regenAllSummaries }
}
