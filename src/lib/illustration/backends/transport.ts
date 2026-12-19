/**
 * AI 插图工坊 · 后端网络出口（4.0 · Phase E）
 *
 * 🔴 不另造通道，按规划复用现有链路：
 *   · 本地 / 无密钥服务（ComfyUI、SD WebUI、本地 OpenAI 兼容网关）：
 *     桌面走 `desktopStreamFetch`（主进程代理，支持 FormData → multipart）；
 *     网页 / 便携没有主进程代理时退普通 `fetch`（只有目标允许 CORS 才通，失败如实提示）。
 *   · 带密钥云端：走 `aiFetch` + `vaultRequest(secretRef)`（密钥在主进程解出注入，渲染层不见明文）。
 *   · 单测注入 `fetchImpl` 优先（指向本地 mock HTTP，不触碰真实网络）。
 */
import { hasDesktopStream, desktopStreamFetch } from '@/lib/app/desktopNetStream'
import { aiFetch, vaultRequest } from '@/lib/aiCore/proxyFetch'
import type { FetchImpl } from '@/lib/illustration/types'

export interface TransportOptions {
  fetchImpl?: FetchImpl
  signal?: AbortSignal
  secretRef?: string
}

function mergedInit(init: RequestInit, signal?: AbortSignal): RequestInit {
  return signal ? { ...init, signal } : init
}

export async function localRequest(url: string, init: RequestInit, opts: TransportOptions = {}): Promise<Response> {
  const merged = mergedInit(init, opts.signal)
  if (opts.fetchImpl) return opts.fetchImpl(url, merged)
  if (hasDesktopStream()) return desktopStreamFetch(url, merged, opts.signal ? { signal: opts.signal } : {})
  return fetch(url, merged)
}

export async function cloudRequest(url: string, init: RequestInit, opts: TransportOptions = {}): Promise<Response> {
  const merged = mergedInit(init, opts.signal)
  if (opts.fetchImpl) return opts.fetchImpl(url, merged)
  if (opts.secretRef) return aiFetch(url, { ...merged, vault: vaultRequest(opts.secretRef, 'bearer') })
  if (hasDesktopStream()) return desktopStreamFetch(url, merged, opts.signal ? { signal: opts.signal } : {})
  return fetch(url, merged)
}

/** 读 JSON（失败返回 undefined，不抛） */
export async function readJsonSafe(res: Response): Promise<unknown> {
  try {
    const text = await res.text()
    if (!text) return undefined
    return JSON.parse(text) as unknown
  } catch {
    return undefined
  }
}

export function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
}

export function asArray(v: unknown): unknown[] {
  return Array.isArray(v) ? v : []
}
