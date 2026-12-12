/**
 * 批量重生成章节摘要 —— **逐章计账**的执行体（UX09 · 生成部分失败不再静默 + 3.9.2 内容指纹增量跳过与受限并发）。
 */
import type { Chapter } from '@/lib/types'

export interface RegenFailure {
  id: string
  title: string
  /** 一句人话原因（已截断，不含正文） */
  reason: string
  /** 摘要是否已写进章节：false ＝ 这一章还是旧摘要；true ＝ 只有总表没同步 */
  summarySaved: boolean
}

export interface RegenOutcome {
  /** 本批纳入重生成的章节数 */
  total: number
  /** 真正处理过的章节数（含失败；中止后不再增长） */
  attempted: number
  /** 摘要确实写入成功的章节数 */
  succeeded: number
  /** 内容未变且已有摘要而跳过的章节数（增量模式） */
  skipped: number
  failed: RegenFailure[]
  aborted: boolean
}

export interface RegenDeps {
  signal: AbortSignal
  isAborted: () => boolean
  /** 生成摘要（可中止） */
  summarize: (text: string, opts: { signal: AbortSignal }) => Promise<string>
  /** 写入章节摘要（整章写回，沿用既有 saveChapterWithAi） */
  save: (chapter: Chapter) => Promise<void>
  /** 同步章节总表的一句话事件 */
  syncMaster: (chapter: Chapter) => Promise<void>
  /** 每处理完一章回调一次（进度用） */
  onProgress?: (attempted: number, total: number) => void
  /** 每 N 章回调一次（批量提示用，缺省 8） */
  onBatch?: (attempted: number, total: number) => void
  batchEvery?: number
  /** 已保存摘要对应正文指纹表（章 id → 指纹）；传了即默认仅重算变更或无摘要章 */
  fingerprints?: Record<string, string>
  /** true 时强制全量重算（忽略指纹表） */
  forceAll?: boolean
  /** 受限并发数（ACP 串行传 1，API 可传 3）；缺省 1 */
  concurrency?: number
  /** 单章摘要写回成功后回调记录正文指纹 */
  onFingerprintSaved?: (chapterId: string, fingerprint: string) => void | Promise<void>
}

const REASON_MAX = 120

/** 快速确定性正文指纹（长度 + FNV-1a 32 位哈希），用于增量判断章正文是否已变化 */
export function chapterContentFingerprint(text: string): string {
  const s = text.trim()
  let h = 2166136261
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return `${s.length}:${(h >>> 0).toString(16)}`
}

/** 把任意抛值压成一句可读原因（截断、去换行、不带正文） */
export function regenFailureReason(error: unknown): string {
  const raw = error instanceof Error
    ? error.message
    : typeof error === 'string' ? error : String(error ?? '')
  const oneLine = raw.replace(/\s+/g, ' ').trim()
  if (!oneLine) return '未知原因'
  return oneLine.length > REASON_MAX ? oneLine.slice(0, REASON_MAX) + '…' : oneLine
}

/** 有正文才纳入本批；提供指纹且非 forceAll 时跳过未变更且已有非空摘要的章节 */
export function regenTargets(
  chapters: readonly Chapter[],
  opts?: { fingerprints?: Record<string, string>; forceAll?: boolean },
): Chapter[] {
  const nonEmpty = chapters.filter(chapter => (chapter.content ?? '').trim().length > 0)
  if (!opts?.fingerprints || opts.forceAll) return nonEmpty
  const fps = opts.fingerprints
  return nonEmpty.filter(chapter => {
    if (!(chapter.summary ?? '').trim()) return true
    return fps[chapter.id] !== chapterContentFingerprint(chapter.content ?? '')
  })
}

export async function runRegenSummaries(chapters: readonly Chapter[], deps: RegenDeps): Promise<RegenOutcome> {
  const nonEmpty = chapters.filter(chapter => (chapter.content ?? '').trim().length > 0)
  const targets = regenTargets(nonEmpty, { fingerprints: deps.fingerprints, forceAll: deps.forceAll })
  const skipped = Math.max(0, nonEmpty.length - targets.length)
  const total = targets.length
  const failed: RegenFailure[] = []
  const every = deps.batchEvery && deps.batchEvery > 0 ? deps.batchEvery : 8
  const workers = Math.max(1, Math.min(4, Math.floor(deps.concurrency ?? 1)))
  let attempted = 0
  let succeeded = 0
  let aborted = false
  let nextIdx = 0

  const processChapter = async (chapter: Chapter): Promise<void> => {
    if (deps.isAborted()) { aborted = true; return }
    attempted += 1
    try {
      const summary = (await deps.summarize(chapter.content ?? '', { signal: deps.signal })).trim()
      if (!summary) {
        failed.push({ id: chapter.id, title: chapter.title, reason: '模型没有返回摘要内容', summarySaved: false })
      } else {
        const next: Chapter = { ...chapter, summary }
        try {
          await deps.save(next)
          succeeded += 1
          if (deps.onFingerprintSaved) {
            await deps.onFingerprintSaved(chapter.id, chapterContentFingerprint(chapter.content ?? ''))
          }
          try {
            await deps.syncMaster(next)
          } catch (error) {
            failed.push({ id: chapter.id, title: chapter.title, reason: '摘要已更新，但章节总表未同步：' + regenFailureReason(error), summarySaved: true })
          }
        } catch (error) {
          failed.push({ id: chapter.id, title: chapter.title, reason: '摘要写入章节失败：' + regenFailureReason(error), summarySaved: false })
        }
      }
    } catch (error) {
      if (deps.isAborted()) { aborted = true; return }
      failed.push({ id: chapter.id, title: chapter.title, reason: '生成失败：' + regenFailureReason(error), summarySaved: false })
    }
    deps.onProgress?.(attempted, total)
    if (deps.onBatch && attempted % every === 0) deps.onBatch(attempted, total)
  }

  if (workers === 1) {
    for (const chapter of targets) {
      if (deps.isAborted()) { aborted = true; break }
      await processChapter(chapter)
      if (aborted) break
    }
  } else {
    await Promise.all(
      Array.from({ length: Math.min(workers, targets.length) }, async () => {
        while (!aborted && !deps.isAborted()) {
          const i = nextIdx++
          if (i >= targets.length) break
          await processChapter(targets[i])
        }
        if (deps.isAborted()) aborted = true
      }),
    )
  }

  return { total, attempted, succeeded, skipped, failed, aborted }
}

/**
 * 完成提示的**唯一口径**：有失败就绝不写「全部完成」。
 */
export function regenSummaryText(outcome: RegenOutcome): { text: string; kind: 'success' | 'info' } {
  const { total, succeeded, skipped, failed, aborted } = outcome
  const skipNote = skipped > 0 ? `（跳过 ${skipped} 章未改动）` : ''
  if (aborted) {
    return {
      text: `批量重生成已中止 —— 已更新 ${succeeded}/${total} 章${failed.length ? `，${failed.length} 章有问题` : ''}；未处理的章节保持原摘要`,
      kind: 'info',
    }
  }
  if (!failed.length) return { text: `全书摘要重生成完成（共 ${succeeded} 章）${skipNote}`, kind: 'success' }
  const missing = failed.filter(item => !item.summarySaved).length
  const unsynced = failed.length - missing
  const parts = [
    missing ? `${missing} 章没生成成功（仍是旧摘要）` : '',
    unsynced ? `${unsynced} 章摘要已更新但总表未同步` : '',
  ].filter(Boolean)
  return { text: `摘要重生成结束：${succeeded}/${total} 章已更新，${parts.join('，')}；详情见正文页提示`, kind: 'info' }
}
