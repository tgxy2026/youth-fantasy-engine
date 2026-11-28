/**
 * 桌面网络桥（从 `desktop.ts` 拆出的，2026-11-28 · 3.8.0 拆分收尾）。
 *
 * 主进程代发 HTTP（绕开跨域）、系统浏览器打开外链、推送代理配置。
 * 🔴 全部**永不抛**：不可用就返回 ok:false，让调用方把原因如实报给作者，
 *    而不是静默降级成「模型瞎编」（那种失败最难排查）。
 */
import type { ElectronNetAPI, NetFetchResult } from './desktopBridges'

/**
 * 能否由主进程代发 HTTP 请求（联网检索绕开跨域靠它）。
 * 桌面版（含 dev 下用 electron 启动）为 true；便携版 / 纯浏览器 dev 为 false。
 */
export const HAS_NET_BRIDGE: boolean =
  typeof window !== 'undefined' && typeof window.electronNet === 'object' && window.electronNet !== null

let netRequestSequence = 0

/**
 * 由主进程代发一次请求。**永不抛** —— 不可用时返回 ok:false。
 */
export async function netFetch(
  url: string,
  init?: { method?: string; headers?: Record<string, string>; body?: string },
  signal?: AbortSignal,
): Promise<NetFetchResult> {
  if (!HAS_NET_BRIDGE) {
    return { ok: false, error: '当前版本没有「主进程代发请求」能力（便携版跑在浏览器里，只能用自带跨域许可的接口）' }
  }
  if (signal?.aborted) return { ok: false, error: '已取消' }
  const api = window.electronNet as ElectronNetAPI
  const requestId = signal && typeof api.cancel === 'function'
    ? `net-${Date.now().toString(36)}-${(++netRequestSequence).toString(36)}-${Math.random().toString(36).slice(2)}`
    : undefined
  const cancel = () => { if (requestId) void api.cancel?.(requestId).catch(() => undefined) }
  try {
    // 先发送请求再发送取消，保证同一 renderer 的 IPC 入队顺序。
    const pending = api.fetch(url, requestId ? { ...init, requestId } : init)
    signal?.addEventListener('abort', cancel, { once: true })
    if (signal?.aborted) cancel()
    const result = await pending
    return signal?.aborted ? { ok: false, error: '已取消' } : result
  } catch (e) {
    return { ok: false, error: signal?.aborted ? '已取消' : e instanceof Error ? e.message : String(e) }
  } finally {
    signal?.removeEventListener('abort', cancel)
  }
}

/**
 * 用系统默认浏览器打开外部链接（2026-09-30 · 检查更新的「去下载」）。
 * 🔴 只接受 **http/https** —— 主进程侧还有一道校验，这里再挡一次，防止将来被拿去打开
 *    `file://` 或自定义协议。**永不抛**：不可用返回 ok:false，调用方降级 window.open。
 */
export async function openExternalUrl(url: string): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!HAS_NET_BRIDGE) {
    return { ok: false, error: '当前版本没有「打开外部链接」能力（浏览器里请手动复制地址）' }
  }
  if (!/^https?:\/\//i.test(url)) {
    return { ok: false, error: '只允许打开 http / https 链接' }
  }
  try {
    return await (window.electronNet as ElectronNetAPI).openExternal(url)
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
}

/**
 * 推送网络代理配置（2026-09-28 · 网络代理设置）。**永不抛** —— 与 netFetch 同口径：
 * 不可用（便携版 / 浏览器 dev）返回 ok:false，由调用方把原因如实告诉作者。
 */
export async function setNetProxy(cfg: {
  enabled: boolean
  rules?: string
  bypass?: string
}): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!HAS_NET_BRIDGE) {
    return { ok: false, error: '当前版本没有「设置代理」能力（便携版跑在浏览器里，配置仅在桌面版生效）' }
  }
  try {
    return await (window.electronNet as ElectronNetAPI).setProxy(cfg)
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
}
