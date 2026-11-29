/**
 * 「这个端点 + 这个模型不接受自定义采样参数」的**会话内记忆**（2026-11-23 · 3.6.2 网页版热修之二）。
 *
 * 【为什么需要它】只按模型名识别（`FIXED_SAMPLING_RE`）永远有漏网：中转站把模型改名、
 *   用户手填 `kimi-latest`、私有部署换了名字 —— 一律认不出。真正的兜底只能是
 *   **撞一次 400 就记住**，之后本次会话不再发采样参数，并在设置页提醒作者去勾选开关。
 *
 * 【为什么只存内存、不写用户配置】
 *   · 写 provider 要经过 `saveProviders()`（带存储上下文校验），在 AI 调用链里改用户配置
 *     既可能撞上"存储已切换"的守卫，也会让作者莫名其妙发现配置被改了；
 *   · 这只是"少浪费一次请求"的优化，刷新后重试一次 400 的代价可以接受；
 *   · 真正的持久化是**作者在设置页勾选「不发送采样参数」**——那才是他知情的选择。
 *   所以：内存 Set 负责"这一次别再试"，provider 上的 `disableSampling` 负责"以后都别发"。
 *
 * 🔴 键里带 **model**：同一个端点条目换了模型（`kimi-k2.6` → `deepseek-chat`）就该重新判断，
 *    否则换到支持温度的模型上会白白不发温度。
 * 🔴 空 id 不记录：`config.id` 缺失时宁可每次都试，也不要污染一个空键把所有人都禁掉。
 */
const SEP = '\u0000'
const rejected = new Set<string>()
const listeners = new Set<() => void>()
let version = 0

function keyOf(providerId: string, model: string): string {
  const id = String(providerId || '').trim()
  if (!id) return ''
  return id + SEP + String(model || '').trim()
}

function notify(): void {
  version += 1
  for (const fn of listeners) {
    try { fn() } catch { /* 订阅者异常不得打断调用链 */ }
  }
}

/** 记录「该端点 + 模型」的采样参数被服务端拒绝过（本会话内不再发采样参数） */
export function markSamplingRejected(providerId: string, model: string): void {
  const k = keyOf(providerId, model)
  if (!k || rejected.has(k)) return
  rejected.add(k)
  // 3.8.0 · M1：撞到 400 时向设置页发信号，作者确认后落 `disableSampling = true`
  notify()
}

/** 一条待作者确认的采样拒绝记录 */
export interface SamplingRejection {
  providerId: string
  model: string
}

/** 当前会话里被拒绝过的「端点 + 模型」清单（设置页据此提示作者勾开关） */
export function listSamplingRejected(): SamplingRejection[] {
  const out: SamplingRejection[] = []
  for (const k of rejected) {
    const i = k.indexOf(SEP)
    if (i <= 0) continue
    out.push({ providerId: k.slice(0, i), model: k.slice(i + SEP.length) })
  }
  return out
}

/**
 * 订阅采样拒绝记忆的变化（UI 用）。
 * 🔴 只做会话内提醒；真正的持久化是作者在设置页勾选后写进 provider 的 `disableSampling`。
 */
export function subscribeSamplingGuard(fn: () => void): () => void {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}

/** 变化计数（useSyncExternalStore 的快照，引用稳定的数字） */
export function samplingGuardVersion(): number {
  return version
}

/** 该端点 + 模型是否已在本会话里因采样参数被拒 */
export function isSamplingRejected(providerId: string, model: string): boolean {
  const k = keyOf(providerId, model)
  return !!k && rejected.has(k)
}

/** 作者在设置页取消勾选后清掉记忆（下次会重新真实试一次，避免"永远不敢发"） */
export function clearSamplingRejected(providerId: string, model: string): void {
  const k = keyOf(providerId, model)
  if (!k || !rejected.has(k)) return
  rejected.delete(k)
  notify()
}
