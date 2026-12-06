/**
 * 桌面流式代发（Phase S1-3）
 *
 * 把主进程逐块推来的数据包成标准 `Response`，让 `readSSE` / 转写 / 嵌入代码**零改动**。
 * 🔴 只有桌面版有这条通道；拿不到桥时抛错，调用方回落到普通 fetch（并在文案上如实说明）。
 */
import type { NetStreamEvent } from '@/lib/app/desktopBridges'

function bridge() {
  return typeof window !== 'undefined' ? window.electronNet : undefined
}

export function hasDesktopStream(): boolean {
  const b = bridge()
  return !!b && typeof b.streamStart === 'function' && typeof b.onStreamEvent === 'function'
}

function newId(): string {
  const rnd = Math.random().toString(36).slice(2, 10)
  return `ns-${Date.now().toString(36)}-${rnd}`
}

function headerObject(h: HeadersInit | undefined): Record<string, string> {
  if (!h) return {}
  if (typeof Headers !== 'undefined' && h instanceof Headers) {
    const out: Record<string, string> = {}
    h.forEach((v, k) => { out[k] = v })
    return out
  }
  if (Array.isArray(h)) return Object.fromEntries(h)
  return { ...(h as Record<string, string>) }
}

async function serializeBody(body: BodyInit | null | undefined): Promise<{
  body?: string | ArrayBuffer
  multipart?: { fields?: Record<string, string>; file?: { field?: string; name?: string; mime?: string; bytes: ArrayBuffer }; size?: number }
}> {
  if (body == null) return {}
  if (typeof body === 'string') return { body }
  if (body instanceof ArrayBuffer) return { body }
  if (ArrayBuffer.isView(body)) {
    const view = body as ArrayBufferView
    return { body: view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength) as ArrayBuffer }
  }
  if (typeof FormData !== 'undefined' && body instanceof FormData) {
    const fields: Record<string, string> = {}
    let file: { field?: string; name?: string; mime?: string; bytes: ArrayBuffer } | undefined
    let size = 0
    for (const [k, v] of body.entries()) {
      if (typeof v === 'string') { fields[k] = v; size += v.length; continue }
      const blob = v as File
      file = { field: k, name: blob.name || 'upload.bin', mime: blob.type || 'application/octet-stream', bytes: await blob.arrayBuffer() }
      size += file.bytes.byteLength
    }
    return { multipart: { fields, ...(file ? { file } : {}), size } }
  }
  if (typeof URLSearchParams !== 'undefined' && body instanceof URLSearchParams) {
    return { body: body.toString() }
  }
  throw new Error('流式代发不支持这种请求体')
}

export interface DesktopStreamOptions {
  /** 不透明引用：真实密钥在主进程解出并注入 */
  secretRef?: string
  auth?: 'bearer' | 'x-api-key' | 'x-goog-api-key'
  timeoutMs?: number
  signal?: AbortSignal
}

export async function desktopStreamFetch(
  url: string,
  init: RequestInit = {},
  opts: DesktopStreamOptions = {},
): Promise<Response> {
  const b = bridge()
  if (!b || !b.streamStart || !b.onStreamEvent) throw new Error('当前环境没有流式代理通道')
  const id = newId()
  const encoded = await serializeBody(init.body)
  let controller!: ReadableStreamDefaultController<Uint8Array>
  const stream = new ReadableStream<Uint8Array>({
    start(c) { controller = c },
    cancel() { void b.streamCancel?.(id) },
  })

  let settled = false
  const cleanup = () => {
    off?.()
    if (opts.signal) opts.signal.removeEventListener('abort', onAbort)
  }
  const off = b.onStreamEvent((e: NetStreamEvent) => {
    if (!e || e.id !== id) return
    if (e.type === 'chunk' && e.chunk) {
      try { controller.enqueue(e.chunk instanceof Uint8Array ? e.chunk : new Uint8Array(e.chunk)) } catch { /* 已关闭 */ }
      return
    }
    if (e.type === 'end') { if (!settled) { settled = true; try { controller.close() } catch { /* 忽略 */ } cleanup() } return }
    settled = true
    try { controller.error(new Error(e.error || '流式请求失败')) } catch { /* 忽略 */ }
    cleanup()
  })

  const onAbort = () => {
    if (settled) return
    settled = true
    void b.streamCancel?.(id)
    try { controller.error(new DOMException('Aborted', 'AbortError')) } catch { /* 忽略 */ }
    cleanup()
  }
  opts.signal?.addEventListener('abort', onAbort, { once: true })

  try {
    const meta = await b.streamStart({
      id,
      url,
      method: String(init.method || 'GET').toUpperCase(),
      headers: headerObject(init.headers),
      ...(encoded.body !== undefined ? { body: encoded.body } : {}),
      ...(encoded.multipart ? { multipart: encoded.multipart } : {}),
      ...(opts.secretRef ? { secretRef: opts.secretRef } : {}),
      ...(opts.auth ? { auth: opts.auth } : {}),
      ...(opts.timeoutMs ? { timeoutMs: opts.timeoutMs } : {}),
    })
    if (!meta.ok) {
      settled = true
      cleanup()
      try { controller.error(new Error(meta.error || '流式请求启动失败')) } catch { /* 忽略 */ }
      throw new Error(meta.error || '流式请求启动失败')
    }
    const status = meta.status ?? 200
    const nullBody = status === 204 || status === 205 || status === 304
    if (nullBody) {
      settled = true
      cleanup()
      try { void stream.cancel() } catch { /* 忽略 */ }
    }
    return new Response(nullBody ? null : stream, {
      status,
      statusText: meta.statusText ?? '',
      headers: meta.headers ?? {},
    })
  } catch (e) {
    cleanup()
    throw e
  }
}
