// ============ 描写素材库 · 召回调用核心（4.1.1 · Phase 3 · 零传输层依赖）============
//
// 写作链路调用它拿「本次注入块」：
//   · 总开关关 / 未选目录 / 动作不启用 → 不调用主进程，立即返回空；
//   · localOnly 开（默认）且本次不是本地模型（ACP / 非本地 provider）→ 跳过（卡片不出本机）；
//   · 主进程召回 250ms 超时；连续失败（含超时）2 次 → 熔断 30s，期内直接跳过调用；
//   · 任何失败一律返回空块，绝不抛错、绝不拖慢写作；
//   · 成功后记一笔使用（跨章防重复），fire-and-forget。
// 🔴 本文件不 import db / bridge / 任何传输层 —— 单测直接 import 它，不把网络层拉进 Node。
import { formatProseBlock, formatProseReceipt, resolveProseBudget, type ProseAction } from '@/lib/ai/proseLibrary'
import { CONTRACT, type ProseRecallCard, type ProseSettings } from '../../../shared/proseLibrary.mjs'

export interface ProseRefReceipt {
  ok: boolean
  count: number
  words: number
  titles: string[]
  /** 完整注入块（带边界）；空串 = 本次不注入 */
  block: string
  /** 结果面板一行回执；空串 = 未使用 */
  text: string
  /** 本次带入的卡片正文（只给重合告警比对用，不展示） */
  bodies: string[]
  /** 跳过原因（供回执/诊断；不展示给用户也不写日志） */
  skipped?: string
}

export const EMPTY_PROSE_RECEIPT: ProseRefReceipt = { ok: false, count: 0, words: 0, titles: [], block: '', text: '', bodies: [] }

export interface ProseRecallCardLite {
  id: string
  title: string
  type: string
  techniques: string[]
  scene: string[]
  mood: string[]
  strength: string
  words: number
  body: string
  score: number
}
export interface ProseRecallResponse {
  ok: boolean
  cards?: ProseRecallCardLite[]
  totalWords?: number
  considered?: number
  error?: string
  skipped?: string
  unsupported?: boolean
}

export interface ProseRefDeps {
  getSettings: () => Promise<ProseSettings>
  recall: (p: {
    dir: string; action: string; query: string; requirement?: string
    maxCards: number; maxChars: number; local: boolean; projectHash: string
  }) => Promise<ProseRecallResponse>
  markUsed: (dir: string, projectHash: string, cardIds: string[]) => Promise<unknown>
  getProjectId: () => string
  now: () => number
}

function hashProjectId(id: string): string {
  let h = 5381
  for (let i = 0; i < id.length; i++) h = ((h << 5) + h + id.charCodeAt(i)) >>> 0
  return `p-${h.toString(36)}`
}

export function createProseRef(deps: ProseRefDeps, opts: { timeoutMs?: number; cooldownMs?: number; failureThreshold?: number } = {}) {
  const timeoutMs = opts.timeoutMs ?? CONTRACT.limits.recallTimeoutMs
  const cooldownMs = opts.cooldownMs ?? CONTRACT.limits.recallCooldownMs
  const threshold = opts.failureThreshold ?? 2
  let failures = 0
  let openUntil = 0

  async function raceTimeout<T>(p: Promise<T>): Promise<{ timedOut: boolean; value?: T }> {
    let timer: ReturnType<typeof setTimeout> | null = null
    const timeout = new Promise<{ timedOut: boolean }>(resolve => {
      timer = setTimeout(() => resolve({ timedOut: true }), timeoutMs)
    })
    try {
      return await Promise.race([
        p.then(value => ({ timedOut: false, value }), () => ({ timedOut: true, value: undefined })),
        timeout,
      ])
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  function markFailure() {
    failures++
    if (failures >= threshold) { openUntil = deps.now() + cooldownMs; failures = 0 }
  }

  return {
    reset() { failures = 0; openUntil = 0 },
    async recall(input: { action: ProseAction; query: string; requirement?: string; local: boolean }): Promise<ProseRefReceipt> {
      try {
        const now = deps.now()
        if (openUntil && now < openUntil) return { ...EMPTY_PROSE_RECEIPT, skipped: 'circuit-open' }
        const settings = await deps.getSettings()
        const budget = resolveProseBudget(settings, input.action)
        if (!budget.enabled) return { ...EMPTY_PROSE_RECEIPT, skipped: 'disabled' }
        if (settings.localOnly && !input.local) return { ...EMPTY_PROSE_RECEIPT, skipped: 'local-only' }
        const query = String(input.query || '').slice(0, CONTRACT.limits.normalizeQueryMaxChars)
        if (!query.trim()) return { ...EMPTY_PROSE_RECEIPT, skipped: 'empty-query' }
        const projectHash = hashProjectId(deps.getProjectId() || '')
        const r = await raceTimeout(deps.recall({
          dir: settings.dir, action: input.action, query, requirement: input.requirement || '',
          maxCards: budget.maxCards, maxChars: budget.maxChars, local: input.local === true, projectHash,
        }))
        if (r.timedOut || !r.value || r.value.ok !== true) {
          markFailure()
          return { ...EMPTY_PROSE_RECEIPT, skipped: r.timedOut ? 'timeout' : 'error' }
        }
        failures = 0
        const cards: ProseRecallCard[] = Array.isArray(r.value.cards) ? (r.value.cards as ProseRecallCard[]) : []
        if (!cards.length) return { ...EMPTY_PROSE_RECEIPT, ok: true, skipped: r.value.skipped || 'no-hit' }
        const block = formatProseBlock(cards)
        if (!block) return { ...EMPTY_PROSE_RECEIPT, ok: true, skipped: 'no-hit' }
        void Promise.resolve(deps.markUsed(settings.dir, projectHash, cards.map(c => c.id))).catch(() => {})
        return {
          ok: true,
          count: cards.length,
          words: cards.reduce((s, c) => s + (Number(c.words) || 0), 0),
          titles: cards.map(c => c.title),
          block,
          text: formatProseReceipt(cards),
          bodies: cards.map(c => String(c.body || '')),
        }
      } catch {
        markFailure()
        return { ...EMPTY_PROSE_RECEIPT, skipped: 'error' }
      }
    },
  }
}