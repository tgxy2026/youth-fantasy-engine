/**
 * 3.0 · W1-4 AI 消耗统计 —— 汇总（**纯函数**，好测）
 *
 * §10.3 #6：每次调用记模型 / token / 耗时，**按日 · 按项目**汇总。
 * 🔴 数据来源 ＝ 运行账本 `AiRun.calls`（与 §14 拒答感知**共用同一份调用结果账本**，一处记录多处消费）。
 * 「按项目」由调用方传入某项目的 runs 实现（`db.listProjectAiRuns`）；本函数只管「按日 / 按模型」聚合。
 */
import type { AiRun } from '@/lib/ai/aiRunTypes'

export interface UsageModelRow {
  model: string
  calls: number
  ms: number
  /** 平均首字耗时（毫秒；只有流式调用才有值） */
  ttftMs?: number
  /** 平均输出速度（tokens/秒；按「首字后到结束」的时长算，无数据则缺省） */
  tokensPerSec?: number
  /** 该模型的调用中，由备用链切换而来的次数（3.8.0 · M1） */
  fallbackCalls?: number
  /** 该模型的失败调用数（端点报错 / 超时 / 被拒；老账本未记录失败标志的不计） */
  failedCalls?: number
  /** 该模型的错误率（failedCalls / calls；无失败时不写，避免面板噪音） */
  errorRate?: number
}

export interface UsageDayRow {
  day: string
  calls: number
  ms: number
}

/** 一条备用链切换记录（统计页展示最近几次「为什么换了模型」） */
export interface UsageFallbackRow {
  model: string
  from: string
  reason: string
  at: number
}

export interface UsageSummary {
  /** 调用总数 */
  calls: number
  /** 累计耗时（毫秒） */
  totalMs: number
  /** 被内容政策拒绝的调用数（`finishReason === 'content_filter'`） */
  refusalCalls: number
  /** 由备用链切换而来的调用数（3.8.0 · M1） */
  fallbackCalls: number
  /** 失败调用数（端点报错 / 超时 / 被拒；用户主动取消不算） */
  failedCalls: number
  /** 总体错误率（failedCalls / calls；无调用时为 0） */
  errorRate: number
  /** 最近若干次调用中的错误率（按调用时间取最近 `RECENT_WINDOW` 次；无调用时 null） */
  recentErrorRate: number | null
  /** 最近 20 次切换（按时间倒序；空数组＝没有发生过切换） */
  recentFallbacks: UsageFallbackRow[]
  /** 按模型聚合（调用数降序） */
  byModel: UsageModelRow[]
  /** 按自然日聚合（日期升序） */
  byDay: UsageDayRow[]
  /** 有调用记录的运行条数（用于判断「有没有数据」） */
  runsWithCalls: number
}

const RECENT_FALLBACK_LIMIT = 20
/** 「近期错误率」的观察窗口（最近 N 次调用） */
const RECENT_WINDOW = 20

/** 本地时区的 `YYYY-MM-DD`（按自然日聚合用） */
export function localDayOf(ts: number): string {
  const d = new Date(ts)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

export function summarizeUsage(runs: readonly AiRun[]): UsageSummary {
  const modelMap = new Map<string, UsageModelRow>()
  const dayMap = new Map<string, UsageDayRow>()
  // 按模型的附加累加器：TTFT 均值 + 首字后 token 速率
  const extra = new Map<string, { ttftSum: number; ttftN: number; tokSum: number; streamMs: number }>()
  const recent: UsageFallbackRow[] = []
  /** 全部调用的「时刻 + 是否失败」（最后只保留最近 RECENT_WINDOW 条用于近期错误率） */
  const callTimes: { at: number; failed: boolean }[] = []
  let calls = 0
  let totalMs = 0
  let refusalCalls = 0
  let fallbackCalls = 0
  let failedCalls = 0
  let runsWithCalls = 0

  for (const run of runs) {
    // 老数据可能没有 calls 字段（3.0 之前无账本）
    const list = run.calls ?? []
    if (!list.length) continue
    runsWithCalls++
    for (const c of list) {
      const ms = Number.isFinite(c.ms) && c.ms > 0 ? c.ms : 0
      calls++
      totalMs += ms
      if (c.finishReason === 'content_filter') refusalCalls++
      const failed = c.failed === true
      if (failed) failedCalls++
      callTimes.push({ at: c.at, failed })

      const model = c.model || '（未记录模型）'
      const m = modelMap.get(model) ?? { model, calls: 0, ms: 0 }
      m.calls++
      m.ms += ms
      if (failed) m.failedCalls = (m.failedCalls ?? 0) + 1
      modelMap.set(model, m)

      const acc = extra.get(model) ?? { ttftSum: 0, ttftN: 0, tokSum: 0, streamMs: 0 }
      const ttft = Number.isFinite(c.firstByteMs) && (c.firstByteMs as number) >= 0 ? (c.firstByteMs as number) : undefined
      if (ttft !== undefined) {
        acc.ttftSum += ttft
        acc.ttftN++
        // 「首字后到结束」才有速度意义；非流式（无首字）不参与
        const streamed = ms - ttft
        if (streamed > 0 && Number.isFinite(c.completionTokens) && (c.completionTokens as number) > 0) {
          acc.tokSum += c.completionTokens as number
          acc.streamMs += streamed
        }
      }
      extra.set(model, acc)

      if (c.fallback) {
        fallbackCalls++
        m.fallbackCalls = (m.fallbackCalls ?? 0) + 1
        recent.push({ model, from: c.fallback.from, reason: c.fallback.reason, at: c.at })
      }

      const day = localDayOf(c.at)
      const d = dayMap.get(day) ?? { day, calls: 0, ms: 0 }
      d.calls++
      d.ms += ms
      dayMap.set(day, d)
    }
  }

  for (const [model, acc] of extra) {
    const row = modelMap.get(model)
    if (!row) continue
    if (acc.ttftN > 0) row.ttftMs = Math.round(acc.ttftSum / acc.ttftN)
    if (acc.streamMs > 0) row.tokensPerSec = Math.round((acc.tokSum / (acc.streamMs / 1000)) * 10) / 10
  }
  for (const row of modelMap.values()) {
    const failed = row.failedCalls ?? 0
    if (failed > 0) row.errorRate = failed / row.calls
  }

  recent.sort((a, b) => b.at - a.at)
  const recentWindow = callTimes.sort((a, b) => b.at - a.at).slice(0, RECENT_WINDOW)
  const recentFailed = recentWindow.filter(c => c.failed).length

  return {
    calls,
    totalMs,
    refusalCalls,
    fallbackCalls,
    failedCalls,
    errorRate: calls > 0 ? failedCalls / calls : 0,
    recentErrorRate: recentWindow.length > 0 ? recentFailed / recentWindow.length : null,
    recentFallbacks: recent.slice(0, RECENT_FALLBACK_LIMIT),
    runsWithCalls,
    byModel: [...modelMap.values()].sort((a, b) => b.calls - a.calls || a.model.localeCompare(b.model)),
    byDay: [...dayMap.values()].sort((a, b) => a.day.localeCompare(b.day)),
  }
}
