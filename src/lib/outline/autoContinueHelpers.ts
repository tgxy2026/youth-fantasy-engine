/** 逐章连写辅助纯函数与标题建议/回执拼装 */
import { countWords } from '@/lib/editor/textStats'
import { requireProviderFor } from '@/lib/ai'
import type { CallRequestContext } from '@/lib/ai/callTracking'
import { askSoft } from '@/lib/editor/wordRange'
import type { ChapterWriteReceipt } from '@/lib/outline/chapterWriteLog'
import type { Chapter } from '@/lib/types'
import type { SettingsCommitResult } from '@/lib/outline/autoContinueSettings'

/** 落库硬闸门：低于此字数视为模型异常返回，丢弃重生成 */
export function minValidWords(target: number): number {
  return Math.min(600, Math.max(200, Math.round(target * 0.2)))
}

export async function suggestTitle(
  body: string,
  signal?: AbortSignal,
  request?: CallRequestContext,
  acpText?: (prompt: string) => Promise<string>,
): Promise<string> {
  const cfg = acpText ? null : await requireProviderFor('create').catch(() => null)
  if (!cfg && !acpText) return '未命名章节'
  const snippet = body.slice(0, 1500)
  const sys = '你是网文编辑。请给这一章起一个简洁、有吸引力、不剧透的章节标题。要求：不含"第N章"前缀，不超过 15 个字，只输出标题本身，不要标点、不要引号、不要解释。'
  const t = await askSoft(cfg, sys, `【本章正文（节选）】\n${snippet}`, {
    signal, ...(request ? { request } : {}),
    ...(acpText ? { acpText } : {}),
  })
  const clean = t.replace(/[「」"'》>、。！？\s]/g, '').slice(0, 15)
  return clean || '未命名章节'
}

/**
 * 「作者灵感」注入段（2.5.2 · A2）——**纯函数**，单测直接喂字符串。
 */
export function inspirationBlock(inspirations: string[]): string {
  const items = inspirations.map(s => (s ?? '').trim()).filter(Boolean)
  if (items.length === 0) return ''
  return `\n【作者灵感（供参考，不要求全部体现；与本章细纲冲突时以细纲为准）】\n${items.map((t, i) => `${i + 1}. ${t}`).join('\n')}`
}

export function buildRecentSummaries(ordered: Chapter[]): string {
  if (!ordered.length) return ''
  return ordered.slice(-3).map(c => {
    const w = c.wordCount || countWords(c.content || '')
    const s = (c.summary || '').trim().slice(0, 400)
    return `· 《${c.title || '未命名章节'}》(${w}字)${s ? '：' + s : ''}`
  }).join('\n')
}

export function buildChapterWriteReceipt(
  r: SettingsCommitResult,
  summaryState: ChapterWriteReceipt['summary'],
  masterState: 'ok' | 'failed',
): ChapterWriteReceipt {
  const settingsState: ChapterWriteReceipt['settings'] =
    r.state === 'done' ? 'done'
      : r.state === 'partial' ? 'partial'
        : r.state === 'skipped' || r.state === 'cancelled' ? 'skipped' : 'failed'
  return {
    chapter: 'committed',
    summary: summaryState,
    settings: settingsState,
    master: masterState,
    ...(r.written.length ? { settingsWritten: r.written.slice(0, 20).map(w => ({ ...w })) } : {}),
    ...(r.confirm ? { confirm: r.confirm } : {}),
    at: Date.now(),
  }
}
