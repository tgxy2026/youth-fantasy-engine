/**
 * 创意写作 · 初稿呈审双档预检（3.9.2 · W2-3）。
 *
 * ① 默认零成本本地快检（<5ms）：复用 `proseTelemetry` 与 `deAiStyle` 词表，
 *    客观汇总对话占比、句长标准差（单调警示）、超长段落、AI 套话命中数与高频重复词；
 * ② 可选 `review` 角色 OOC / 设定冲突预检（默认关）：与 `create` 写手异构分流，
 *    消耗 1 次 `AttemptBudget`，若预算耗尽/未配模型/中止则安全返回 `skipped`。
 */
import { requireProviderFor } from '@/lib/ai'
import { parseObjectArrayDetailed } from '@/lib/ai/aiParse'
import { DEAI_TELL_HARD, DEAI_TELL_SOFT } from '@/lib/ai/deAiStyle'
import { authorBlock, newAuthorFence } from '@/lib/ai/promptGuard'
import type { AttemptBudget } from '@/lib/ai/requestLedger'
import { computeProseTelemetry } from '@/lib/editor/proseTelemetry'
import { ask } from '@/lib/editor/wordRange'

export interface DraftFastCheckResult {
  dialogueRatio: number
  longParagraphCount: number
  sentenceStdDev: number
  deAiTellHits: number
  repeatedPhrases: string[]
  warnings: string[]
}

export interface DraftOocPrecheck {
  status: 'ok' | 'warn' | 'skipped'
  issues: string[]
}

export interface DraftPrecheckBundle {
  fastCheck: DraftFastCheckResult
  oocCheck?: DraftOocPrecheck
}

let cachedDeAiTerms: string[] | null = null
function getDeAiTerms(): string[] {
  if (!cachedDeAiTerms) {
    cachedDeAiTerms = [...new Set([...Object.values(DEAI_TELL_HARD).flat(), ...DEAI_TELL_SOFT])]
  }
  return cachedDeAiTerms
}

function computeSentenceStdDev(body: string): { count: number; stdDev: number } {
  let count = 0
  let sum = 0
  let sumSq = 0
  let curLen = 0
  for (let i = 0; i < body.length; i++) {
    const ch = body.charCodeAt(i)
    // `。` (0x3002), `！` (0xff01), `？` (0xff1f), `\n` (10)
    if (ch === 0x3002 || ch === 0xff01 || ch === 0xff1f || ch === 10) {
      if (curLen > 0) {
        count++
        sum += curLen
        sumSq += curLen * curLen
        curLen = 0
      }
    } else if (ch !== 32 && ch !== 9 && ch !== 13 && ch !== 0x3000) {
      curLen++
    }
  }
  if (curLen > 0) {
    count++
    sum += curLen
    sumSq += curLen * curLen
  }
  if (count === 0) return { count: 0, stdDev: 0 }
  const mean = sum / count
  const variance = Math.max(0, sumSq / count - mean * mean)
  return { count, stdDev: Number(Math.sqrt(variance).toFixed(1)) }
}

export function runLocalDraftFastCheck(body: string): DraftFastCheckResult {
  const telemetry = computeProseTelemetry(body, { badHabits: getDeAiTerms() })
  const { count: sentenceCount, stdDev: sentenceStdDev } = computeSentenceStdDev(body)
  const deAiTellHits = telemetry.habitHits
    .filter(h => h.word !== '...')
    .reduce((acc, h) => acc + h.count, 0)
  const repeatedPhrases = telemetry.repeatedPhrases
    .filter(p => p.count >= 4)
    .slice(0, 3)
    .map(p => `${p.phrase}×${p.count}`)

  const warnings: string[] = []
  if (deAiTellHits >= 3) warnings.push(`命中常见 AI 套话/陈词 ${deAiTellHits} 处`)
  if (sentenceCount >= 6 && sentenceStdDev < 4) warnings.push(`句长变化偏平（标准差 ${sentenceStdDev} 字）`)
  if (telemetry.longParagraphs.length >= 2) warnings.push(`有 ${telemetry.longParagraphs.length} 个超长段落（>180 字）`)
  if (repeatedPhrases.length) warnings.push(`局部高频复现：${repeatedPhrases.join('、')}`)

  return {
    dialogueRatio: telemetry.dialogueRatio,
    longParagraphCount: telemetry.longParagraphs.length,
    sentenceStdDev,
    deAiTellHits,
    repeatedPhrases,
    warnings,
  }
}

export async function runReviewOocPrecheck(opts: {
  body: string
  ctxText: string
  referenceBlock?: string
  signal?: AbortSignal
  acpText?: (prompt: string, call?: { signal?: AbortSignal }) => Promise<string>
  budget?: AttemptBudget
}): Promise<DraftOocPrecheck> {
  if (opts.signal?.aborted || opts.budget?.exhausted || !opts.body.trim()) {
    return { status: 'skipped', issues: [] }
  }
  const cfg = opts.acpText ? null : await requireProviderFor('review').catch(() => null)
  if (!cfg && !opts.acpText) return { status: 'skipped', issues: [] }

  const fence = newAuthorFence()
  const sys = '你是资深连载审校编辑（只查 OOC 与设定矛盾）。只依据给定设定和正文给出简明条目，不扩写正文，不编造规则。输出 JSON 数组：[{"issue":"具体问题描述（≤60字）"}]；无问题输出 []。'
  const user = [
    opts.ctxText.trim() ? `【作品核心设定】\n${authorBlock(fence, opts.ctxText.slice(0, 2600))}` : '',
    opts.referenceBlock?.trim() ? `【状态矩阵与参考】\n${authorBlock(fence, opts.referenceBlock.slice(0, 1200))}` : '',
    `【待预检初稿】\n${authorBlock(fence, opts.body.slice(0, 5000))}`,
    '请仅核查两项：① 人物性格/境界/道具是否违背前文状态（OOC）；② 是否有硬设定事实冲突。严格输出 JSON 数组，最多 4 条。',
  ].filter(Boolean).join('\n\n')

  try {
    const raw = await ask(cfg, sys, user, {
      ...(opts.signal ? { signal: opts.signal } : {}),
      ...(opts.acpText ? { acpText: opts.acpText } : {}),
    })
    opts.budget?.consume(1)
    if (typeof raw !== 'string' || !raw.trim()) return { status: 'skipped', issues: [] }
    const parsed = parseObjectArrayDetailed(raw)
    if (parsed.outcome !== 'invalid') {
      const issues = parsed.data
        .map(item => (item && typeof item === 'object' ? (item as Record<string, unknown>).issue : ''))
        .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
        .map(v => v.trim().slice(0, 80))
        .slice(0, 4)
      return { status: issues.length ? 'warn' : 'ok', issues }
    }
    const fallback = raw
      .split(/\r?\n/)
      .map(s => s.replace(/^\s*(?:[-*•]|\d+[.)、])\s*/, '').trim())
      .filter(s => s.length >= 4 && !/^(?:无|没有|未发现|\[\])$/.test(s))
      .slice(0, 4)
    return { status: fallback.length ? 'warn' : 'ok', issues: fallback }
  } catch {
    return { status: 'skipped', issues: [] }
  }
}

export async function runDraftPrechecks(
  body: string,
  oocOpts?: {
    enabled?: boolean
    ctxText: string
    referenceBlock?: string
    signal?: AbortSignal
    acpText?: (prompt: string, call?: { signal?: AbortSignal }) => Promise<string>
    budget?: AttemptBudget
  },
): Promise<DraftPrecheckBundle> {
  const fastCheck = runLocalDraftFastCheck(body)
  if (!oocOpts?.enabled) return { fastCheck }
  const oocCheck = await runReviewOocPrecheck({
    body,
    ctxText: oocOpts.ctxText,
    ...(oocOpts.referenceBlock ? { referenceBlock: oocOpts.referenceBlock } : {}),
    ...(oocOpts.signal ? { signal: oocOpts.signal } : {}),
    ...(oocOpts.acpText ? { acpText: oocOpts.acpText } : {}),
    ...(oocOpts.budget ? { budget: oocOpts.budget } : {}),
  })
  return { fastCheck, oocCheck }
}
