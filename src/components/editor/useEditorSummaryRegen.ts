import type { Chapter } from '@/lib/types'
import * as db from '@/lib/db'
import type { OwnedOperation } from '@/lib/storage/ownedOperation'
import { confirmDialog, showToast } from '@/components/dialogs/dialogs'
import { chapterSeqOf } from '@/lib/outline/chapterSeq'
import { syncChapterMaster } from '@/lib/outline/chapterMaster'
import { aiChapterSummary } from '@/lib/ai/aiTasks'
import { useTaskRunner } from '@/lib/ai/aiTaskCenter'
import { runRegenSummaries, regenSummaryText, regenTargets, type RegenOutcome } from '@/components/editor/regenSummaries'
import { createRegenAcpSend } from '@/components/editor/regenAcp'
import type { useAcpWriting } from '@/lib/agentHost/useAcpWriting'

const SUMMARY_FP_KEY = 'summaryContentFp'

/** 全书章节压缩摘要批量重生成（接入任务中心、内容指纹增量跳过 + 受限并发、支持 ACP 与中止） */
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
      message: '将对全书「有正文」且正文有改动或缺少摘要的章节，生成约 1/10 长度的压缩摘要（若全部章节均已最新，则改为强制全量重算）。确定继续吗？',
    })
    if (!ok) return
    regenT.run(async ctx => {
      const [all, vols, fpMap] = await Promise.all([
        db.getAllChapters(),
        db.getAllVolumes(),
        db.getSetting<Record<string, string>>(SUMMARY_FP_KEY, {}).catch(() => ({} as Record<string, string>)),
      ])
      const fingerprints = fpMap && typeof fpMap === 'object' ? { ...fpMap } : {}
      const staleCount = regenTargets(all, { fingerprints }).length
      const forceAll = staleCount === 0
      const acpSend = acpWriting?.ready ? createRegenAcpSend(acpWriting, ctx.signal) : null
      let fpDirty = false
      try {
        const outcome = await runRegenSummaries(all, {
          signal: ctx.signal,
          isAborted: () => ctx.isAborted(),
          fingerprints,
          forceAll,
          concurrency: acpSend ? 1 : 3,
          summarize: (text, opts) => acpSend
            ? aiChapterSummary(text, { ...opts, acpText: prompt => acpSend(prompt) })
            : aiChapterSummary(text, opts),
          save: async next => { await saveChapterWithAi(next) },
          syncMaster: async next => { await syncChapterMaster(next, chapterSeqOf(vols, all, next.id), undefined, storageOwner) },
          onFingerprintSaved: (chapterId, fp) => { fingerprints[chapterId] = fp; fpDirty = true },
          onProgress: (attempted, total) => ctx.progress({ attempted, total }),
          onBatch: (attempted, total) => showToast(`已重生成摘要 ${attempted}/${total}`, 'info'),
        })
        return outcome
      } finally {
        if (fpDirty) {
          try {
            storageOwner.assertCurrent()
            await db.setSettingFor(storageOwner.projectId, SUMMARY_FP_KEY, fingerprints)
          } catch {
            /* 项目已切换 */
          }
        }
      }
    }, info => {
      if (info.status === 'done' && info.result) return regenSummaryText(info.result)
      if (info.status === 'aborted') return { text: '批量重生成已中止 —— 已完成的部分保持已更新', kind: 'info' as const }
      return { text: '批量重生成失败：' + (info.error || '未知原因'), kind: 'error' as const }
    })
  }

  return { regenAll, regenFailures, stopRegenAll, regenAllSummaries }
}
