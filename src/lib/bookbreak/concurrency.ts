/**
 * 一键拆书有界并发池与跨章已知专名聚合（3.9.2 · W1-1）。
 *
 * 规则：
 * 1. ACP 通道与本机（localhost / 127.0.0.1 / ::1）端点固定锁 1 并发，防本地显存争抢；
 * 2. 远端云模型按 2–3 路并发，遇限流（429 / rate limit）立即退避降至 1 并发；
 * 3. 提取已识别专名短表（≤ 80 条），供后续区块统一规范名、降低实体碎片。
 */

export function isLocalEndpoint(baseUrl?: string): boolean {
  if (!baseUrl) return false
  try {
    const u = new URL(baseUrl)
    const host = u.hostname.toLowerCase()
    return host === 'localhost' || host === '127.0.0.1' || host === '0.0.0.0' || host === '::1' || host === '[::1]'
  } catch {
    return /\b(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[?::1\]?)\b/i.test(baseUrl)
  }
}

export function resolveBookBreakConcurrency(opts: {
  acp?: boolean
  baseUrl?: string
  requested?: number
}): number {
  if (opts.acp || isLocalEndpoint(opts.baseUrl)) return 1
  const raw = Number.isFinite(opts.requested) ? Math.trunc(opts.requested as number) : 2
  return Math.max(1, Math.min(3, raw))
}

export function isRateLimitReason(reason?: string): boolean {
  return !!reason && /429|rate|limit|too\s*many|quota|busy/i.test(reason)
}

export function collectKnownEntityNames(
  batches: Iterable<{ entities: readonly { name: string; aliases?: readonly string[] }[] }>,
  limit = 80,
): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const b of batches) {
    for (const e of b.entities) {
      const name = (e.name ?? '').trim()
      if (!name || seen.has(name)) continue
      seen.add(name)
      const aliases = (e.aliases ?? [])
        .map(a => a.trim())
        .filter(a => a && a !== name && !seen.has(a))
        .slice(0, 2)
      out.push(aliases.length ? `${name}（${aliases.join('/')}）` : name)
      if (out.length >= limit) return out
    }
  }
  return out
}

export async function runBoundedPool<T>(
  items: readonly T[],
  initialConcurrency: number,
  worker: (item: T) => Promise<{ rateLimited?: boolean } | void>,
  signal?: AbortSignal,
): Promise<{ finalConcurrency: number; backedOff: boolean }> {
  let limit = Math.max(1, Math.min(3, Math.trunc(initialConcurrency || 1)))
  let backedOff = false
  if (items.length === 0) return { finalConcurrency: limit, backedOff }

  let nextIdx = 0
  let inFlight = 0
  let fatal: unknown = null

  await new Promise<void>((resolve, reject) => {
    const pump = () => {
      if (fatal !== null) {
        if (inFlight === 0) reject(fatal)
        return
      }
      if ((signal?.aborted || nextIdx >= items.length) && inFlight === 0) {
        resolve()
        return
      }
      while (!signal?.aborted && nextIdx < items.length && inFlight < limit) {
        const item = items[nextIdx++]
        inFlight += 1
        void Promise.resolve().then(() => worker(item)).then(
          res => {
            inFlight -= 1
            if (res && res.rateLimited && limit > 1) {
              limit = 1
              backedOff = true
            }
            pump()
          },
          err => {
            inFlight -= 1
            if (fatal === null) fatal = err
            pump()
          },
        )
      }
    }
    pump()
  })

  return { finalConcurrency: limit, backedOff }
}
