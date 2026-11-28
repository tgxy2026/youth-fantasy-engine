/**
 * 创意写作的运行账本（从 `creativeSession.ts` 拆出的，2026-11-28 · 3.8.0 拆分收尾）。
 *
 * 【为什么拆】建账 / 收尾是两条独立的小流程，只依赖 aiRunLedger 与装配快照，
 *   与模块级会话状态无关。3.8.0 收官后 `creativeSession.ts` 仍在软上限区间，
 *   这一块整块下沉后，会话文件只保留「状态 + 编排」。
 *
 * 🔴 记账是**旁路** —— 失败一律静默，绝不因为「记不下来」打断创作。
 * 🔴 上下文快照按 `at` 判归属：早于任务开始就是上一次留下的，宁缺勿错。
 */
import * as db from '@/lib/db'
import type { CreativeTarget, CreativeWritingResult } from '@/lib/ai/aiWorkflow'
import {
  createRun, finishRun, computeBasis, pickContextSnapshot,
} from '@/lib/ai/aiRunLedger'
import { lastContextAssembly } from '@/lib/ai/aiContext'

export interface CreativeLedgerHandle { id: string; startedAt: number }

/**
 * 3.0 · W1-1c：创意写作的运行账本。
 *
 * 创意写作产出的是**新章**（不覆盖作者已有正文），故基准章节留空；
 * 版本保护（基准失效判定）的接线落在**改写链路**（生成候选与采纳之间隔着作者操作，那才是会覆盖的路径）。
 */
export async function startCreativeLedger(target: CreativeTarget): Promise<CreativeLedgerHandle | null> {
  try {
    const run = await createRun({
      projectId: db.getCurrentProjectId() ?? '',
      kind: 'creative',
      title: target === 'outline' ? '创意写作 · 仅大纲' : '创意写作 · 大纲＋正文',
      // 3.0 · W1-1b：基准统一走 `computeBasis`（别手搓字面量 —— 口径只有一处）
      basis: computeBasis([], null),
    })
    return { id: run.id, startedAt: run.startedAt }
  } catch { return null }
}

/** 收尾账本：成功记 done + 回执 / 中止记 aborted / 异常记 failed（一律静默） */
export async function settleCreativeLedger(
  h: CreativeLedgerHandle | null,
  res: CreativeWritingResult | null,
  err?: unknown,
): Promise<void> {
  if (!h) return
  try {
    // §10.3 #2「上下文查看」：把本次装配结果记进账本。
    // 🔴 按 `at` 判归属 —— 快照早于任务开始就是上一次留下的，宁缺勿错（记错会误导作者）。
    const context = pickContextSnapshot(lastContextAssembly(), h.startedAt)
    if (err) {
      await finishRun(h.id, { status: 'failed', error: err instanceof Error ? err.message : String(err), context })
    } else if (!res) {
      await finishRun(h.id, { status: 'aborted', context })
    } else {
      await finishRun(h.id, {
        status: 'done',
        outcome: { created: res.chapters.length, updated: res.outlineCommit ? 1 : 0, skipped: 0, failed: [] },
        context,
      })
    }
  } catch { /* 静默 */ }
}
