/**
 * 备用模型链 · 故障判定与冷却熔断（3.8.0 · M1）—— 叶子模块。
 *
 * 【哪些失败才切换】
 *   · 网络超时（AbortError，不含作者主动取消）/ 连不上端点；
 *   · `AIStreamStalledError`（首字后长时间无新数据）；
 *   · HTTP 429（限流 / 配额）/ 502 / 503 / 504（服务商端异常）。
 * 🔴 401 / 403 / 400 / 404 一律**不切换、不冷却**，原样抛给作者 ——
 *    密钥错、模型名错换一个模型也白搭，掩盖错误只会让作者查错方向。
 * 🔴 内容拒答（AIRefusalError）/ 上下文超预算（AIContextOverflowError）/ 作者取消也不切换。
 *
 * 【冷却】按「providerId + 模型」记 60 秒：同一端点换了模型就该重新真实试一次。
 *    冷却只影响「下一次调用先跳过它」，不改变任何持久化配置。
 */
import {
  AICancelled, AIStreamStalledError, httpStatusOf, isAbortError, isCancelled,
} from '@/lib/aiCore/transport'
import { AIContextOverflowError } from '@/lib/ai/requestBudget'
import type { AIProvider } from '@/lib/aiCore/core'

const COOLDOWN_MS = 60_000

export type FailoverReason = 'timeout' | 'stalled' | 'rate-limit' | 'server' | 'network'

export const FAILOVER_REASON_LABEL: Record<FailoverReason, string> = {
  timeout: '网络超时',
  stalled: '输出停滞',
  'rate-limit': '限流 429',
  server: '服务端异常 5xx',
  network: '网络错误',
}

const SEP = '\u0000'

function keyOf(p: Pick<AIProvider, 'id' | 'model'>): string {
  const id = String(p?.id ?? '').trim()
  if (!id) return ''
  return id + SEP + String(p?.model ?? '').trim()
}

const cooldowns = new Map<string, { until: number; reason: FailoverReason }>()

/** 该配置当前是否在冷却期内（无 id 的配置一律不算冷却，宁可试一次） */
export function coolingReasonOf(p: Pick<AIProvider, 'id' | 'model'>, now = Date.now()): FailoverReason | null {
  const k = keyOf(p)
  if (!k) return null
  const hit = cooldowns.get(k)
  if (!hit) return null
  if (hit.until <= now) { cooldowns.delete(k); return null }
  return hit.reason
}

export function isProviderCoolingDown(p: Pick<AIProvider, 'id' | 'model'>, now = Date.now()): boolean {
  return coolingReasonOf(p, now) !== null
}

/** 记一次冷却（可重入：重复失败只刷新截止时间） */
export function markProviderCooldown(p: Pick<AIProvider, 'id' | 'model'>, reason: FailoverReason, now = Date.now()): void {
  const k = keyOf(p)
  if (!k) return
  cooldowns.set(k, { until: now + COOLDOWN_MS, reason })
}

/**
 * 判定一次失败是否值得切换备用模型。
 * 返回 null ＝ 不切换（配置错误 / 被拒 / 取消 / 已输出后失败由调用方另行把握）。
 */
export function classifyFailover(e: unknown): FailoverReason | null {
  if (isCancelled(e) || e instanceof AICancelled) return null
  if (e instanceof AIContextOverflowError) return null
  if (e instanceof AIStreamStalledError || (e instanceof Error && e.name === 'AIStreamStalledError')) return 'stalled'
  const status = httpStatusOf(e)
  if (status !== undefined) {
    if (status === 429) return 'rate-limit'
    if (status === 502 || status === 503 || status === 504) return 'server'
    return null
  }
  if (isAbortError(e)) return 'timeout'
  const msg = e instanceof Error ? e.message : String(e ?? '')
  // 协议层把超时转成了中文文案（Ollama 等），不带 AbortError 名称，按文案兜底
  if (/超时|timed?\s*out/i.test(msg)) return 'timeout'
  if (/fetch|network|econn|enotfound|econnrefused|failed to fetch|socket|断网|无法连接|连接.*(失败|被拒)/i.test(msg)) return 'network'
  return null
}
