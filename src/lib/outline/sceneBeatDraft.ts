/**
 * 创意写作 · 场景节拍分段生成（3.9.2 · W2-1）。
 *
 * 长章（目标 ≥ 2400 字或显式开启精写）先拆为 2–3 个场景节拍依次生成：
 * - 第 1 拍接【上一章结尾】；第 2..N 拍只带【上一拍末尾 600 字】维持衔接；
 * - 单拍不做独立 enforceWordRange 补字循环，拼合整章后再统一校准一次，守住 CHAPTER_ATTEMPT_BUDGET。
 */
import type { CallRequestContext } from '@/lib/ai/callTracking'
import type { ProjectContextResult } from '@/lib/ai/aiContext'
import type { AttemptBudget } from '@/lib/ai/requestLedger'
import { splitOutlineToBeats } from '@/lib/editor/chapterBeats'
import { countWords } from '@/lib/editor/textStats'
import { authorBlock, newAuthorFence } from '@/lib/ai/promptGuard'
import { ask, askSoft, type Cfg } from '@/lib/editor/wordRange'

export interface PlannedSceneBeat {
  index: number
  total: number
  goal: string
  targetWords: number
}

const DEFAULT_WEIGHTS = [0.3, 0.4, 0.3] as const

export function planSceneBeats(intent: string, targetWords: number): PlannedSceneBeat[] {
  const safeTarget = Math.max(800, Math.round(targetWords))
  const parsed = splitOutlineToBeats('_plan', '_plan', [intent], 3)

  if (parsed.length >= 2) {
    const n = parsed.length
    const base = Math.floor(safeTarget / n)
    const rem = safeTarget - base * n
    return parsed.map((b, idx) => ({
      index: idx + 1,
      total: n,
      goal: b.text,
      targetWords: base + (idx === n - 1 ? rem : 0),
    }))
  }

  const hint = parsed[0]?.text ? `围绕「${parsed[0].text.slice(0, 60)}」：` : ''
  const goals = [
    `${hint}铺垫入戏与目标：承接上一章结尾处境，迅速交代本拍人物行动目标与即时摩擦`,
    `${hint}核心冲突与受阻：推进正面交锋、试探或危机升级，制造反击或反转张力`,
    `${hint}爆发转折与章末钩子：完成本拍冲突兑现，并将全章收在留有悬念的动作或对白处`,
  ]
  const w0 = Math.round(safeTarget * DEFAULT_WEIGHTS[0])
  const w1 = Math.round(safeTarget * DEFAULT_WEIGHTS[1])
  const w2 = Math.max(100, safeTarget - w0 - w1)
  const words = [w0, w1, w2]
  return goals.map((goal, idx) => ({
    index: idx + 1,
    total: 3,
    goal,
    targetWords: words[idx],
  }))
}

function tailFromParts(parts: readonly string[], maxChars = 600): string {
  const out: string[] = []
  let len = 0
  for (let i = parts.length - 1; i >= 0 && len < maxChars; i--) {
    const seg = parts[i]
    const need = maxChars - len
    const slice = seg.length > need ? seg.slice(-need) : seg
    out.unshift(slice)
    len += slice.length + 2
  }
  return out.join('\n\n')
}

export async function generateChapterByBeats(opts: {
  cfg: Cfg | null
  sys: string
  ctx: ProjectContextResult
  prevTail: string
  intent?: string
  recentSummaries?: string
  referenceBlock?: string
  targetWords: number
  chapterNo?: number
  signal?: AbortSignal
  request?: CallRequestContext
  budget?: AttemptBudget
  onToken?: (d: string) => void
  onPhase?: (p: string) => void
  onBodyReplace?: (s: string) => void
  acpText?: (prompt: string) => Promise<string>
}): Promise<{ body: string; beatTexts: string[] }> {
  const beats = planSceneBeats(opts.intent ?? '', opts.targetWords)
  const parts: string[] = []
  const fence = newAuthorFence()

  for (const beat of beats) {
    if (opts.signal?.aborted) break
    opts.onPhase?.(`场景节拍 ${beat.index}/${beat.total}（约 ${beat.targetWords} 字）`)
    const tailText = beat.index === 1
      ? (opts.prevTail || '（本项目还没有正文，这是开篇第一章）')
      : tailFromParts(parts, 600)
    const isLast = beat.index === beat.total
    const scopeLine = isLast
      ? `写完本章第 ${beat.index}/${beat.total} 拍并收在章末钩子，严禁写出下一章内容。`
      : `只写本章第 ${beat.index}/${beat.total} 拍，紧接末尾张力停下，不要强行完结本章。`

    const user = [
      '【作品设定资料】',
      opts.ctx.text ? authorBlock(fence, opts.ctx.text) : '（暂无设定资料，按通用网文逻辑续写）',
      '',
      beat.index === 1 ? '【上一章结尾】（紧接其后开笔）' : '【上一拍末尾】（紧接此处动作与情绪往下写，不复述前文）',
      authorBlock(fence, tailText),
      '',
      '【近期章节概要】',
      opts.recentSummaries || '（暂无）',
      '',
      ...(opts.referenceBlock ? [opts.referenceBlock, ''] : []),
      ...(opts.intent?.trim() ? ['【本章细纲与总体意图】', opts.intent.trim(), ''] : []),
      `【本拍写作任务（${beat.index}/${beat.total}）】`,
      `${beat.goal}。篇幅控制在约 ${beat.targetWords} 字左右；${scopeLine}`,
    ].join('\n')

    const callBase = {
      ...(opts.signal ? { signal: opts.signal } : {}),
      ...(opts.request ? { request: opts.request } : {}),
      ...(opts.acpText ? { acpText: opts.acpText } : {}),
    }
    let seg = await ask(opts.cfg, opts.sys, user, {
      ...callBase,
      ...(opts.onToken && !parts.length ? { onToken: opts.onToken } : {}),
    })
    opts.budget?.consume(1)
    if (countWords(seg) < 30 && !opts.signal?.aborted) {
      seg = await askSoft(opts.cfg, opts.sys, user, callBase)
      opts.budget?.consume(1)
    }
    const cleanSeg = seg.trim()
    if (cleanSeg) {
      parts.push(cleanSeg)
      opts.onBodyReplace?.(parts.join('\n\n'))
    }
  }

  return { body: parts.join('\n\n'), beatTexts: beats.map(b => b.goal) }
}
