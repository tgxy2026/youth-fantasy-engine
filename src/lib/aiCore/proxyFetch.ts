/**
 * AI 网络请求统一入口（Phase S1-3）
 *
 * 规则：
 *   · 桌面 + secretRef ⇒ 走主进程流式代理（密钥不出主进程，SSE/上传都支持）；
 *   · 便携 / 网页 + secretRef ⇒ 先向本端凭证仓取密，再以普通 fetch 发出（已披露边界）；
 *   · 没有 secretRef（未迁移 / 本地免密钥服务）⇒ 原样 fetch，行为与 3.8.0 一致。
 *
 * 🔴 不要在协议层自己拼 Authorization —— 统一走 `vaultRequest()` 生成的 `vault` 字段，
 *    否则迁移后 apiKey 为空、请求会静默丢鉴权头。
 */
import { desktopStreamFetch, hasDesktopStream } from '@/lib/app/desktopNetStream'
import { resolveSecretForRequest } from '@/lib/vault/resolve'

export type VaultAuth = 'bearer' | 'x-api-key' | 'x-goog-api-key'

export interface VaultRequest {
  secretRef?: string
  auth?: VaultAuth
}

export type VaultInit = RequestInit & { vault?: VaultRequest }

/** 给 init 附加凭证意图（不写任何明文） */
export function vaultRequest(secretRef: string | undefined, auth: VaultAuth = 'bearer'): VaultRequest | undefined {
  if (!secretRef) return undefined
  return { secretRef, auth }
}

const AUTH_HEADER: Record<VaultAuth, string> = {
  bearer: 'Authorization',
  'x-api-key': 'x-api-key',
  'x-goog-api-key': 'x-goog-api-key',
}

function headersToObject(h: HeadersInit | undefined): Record<string, string> {
  if (!h) return {}
  if (typeof Headers !== 'undefined' && h instanceof Headers) {
    const out: Record<string, string> = {}
    h.forEach((v, k) => { out[k] = v })
    return out
  }
  return Array.isArray(h) ? Object.fromEntries(h) : { ...(h as Record<string, string>) }
}

function injectAuth(headers: Record<string, string>, auth: VaultAuth, secret: string): Record<string, string> {
  const name = AUTH_HEADER[auth]
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === name.toLowerCase()) continue
    out[k] = v
  }
  out[name] = auth === 'bearer' ? `Bearer ${secret}` : secret
  return out
}

export async function aiFetch(url: string, init: VaultInit = {}): Promise<Response> {
  const { vault: intent, ...rest } = init
  const signal = rest.signal ?? undefined
  if (!intent?.secretRef) return fetch(url, rest)

  if (hasDesktopStream()) {
    return desktopStreamFetch(url, rest, {
      secretRef: intent.secretRef,
      auth: intent.auth ?? 'bearer',
      ...(signal ? { signal } : {}),
    })
  }

  const secret = await resolveSecretForRequest(intent.secretRef)
  const headers = injectAuth(headersToObject(rest.headers), intent.auth ?? 'bearer', secret)
  return fetch(url, { ...rest, headers })
}
