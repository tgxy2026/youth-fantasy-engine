/**
 * AI 插图工坊 · OpenAI 兼容 Images API 后端适配器（4.0 · Phase E）
 *
 * 文生图：`POST {base}/images/generations`（JSON；不传 `response_format` —— gpt-image-1 不接受该参数，
 *   dall-e 默认返 URL 也会被下方「远程 url 拉取校验」兼容）。
 * 带参考图：`POST {base}/images/edits`（multipart：image / prompt / model / size）。
 * 尺寸留空（`cfg.size` 空）时按槽位比例映射到 Images API 受支持档（1024×1024 / 1024×1536 / 1536×1024）。
 * 鉴权：保存后密钥在 SecretVault，走 `aiFetch + vaultRequest(secretRef)` 由主进程注入；
 *       明文 apiKey 只在尚未保存的会话里出现，紧随请求头发送。
 * 兼容返回：`b64_json`（解码校验）或远程 `url`（经同一出口拉取，过回环策略 + 魔数 + 25MB 上限）。
 */
import {
  decodeBase64Image, acceptImageBytes, dataUrlToFile, httpErrorText,
  isAbortError, networkErrorText, normalizeBaseUrl, isHttpUrl, isLoopbackUrl,
} from '@/lib/illustration/net'
import { cloudRequest, readJsonSafe, asRecord, asArray } from '@/lib/illustration/backends/transport'
import type { BackendDeps, BackendRequest, BackendResult, GeneratedImage, OpenAiImagesConfig } from '@/lib/illustration/types'

/** 尺寸留空时的默认档（Images API 只接受固定尺寸；按槽位宽高比择近） */
export function defaultOpenaiImageSize(width: number, height: number): string {
  const w = Number.isFinite(width) && width > 0 ? width : 1
  const h = Number.isFinite(height) && height > 0 ? height : 1
  if (Math.abs(w - h) <= Math.max(w, h) * 0.05) return '1024x1024'
  return h > w ? '1024x1536' : '1536x1024'
}

/** 兼容 base 填 `…/v1` 或直接填 `…/v1/images/generations` / `…/images/edits` */
export function imagesEndpoint(baseUrl: string, edit: boolean): string {
  const base = normalizeBaseUrl(baseUrl)
  const root = base.replace(/\/images\/(generations|edits)$/i, '')
  return `${root}/images/${edit ? 'edits' : 'generations'}`
}

async function fetchRemoteImage(url: string, deps: BackendDeps): Promise<{ ok: true; image: GeneratedImage } | { ok: false; error: string }> {
  if ((deps.mode ?? 'local') === 'local' && !isLoopbackUrl(url)) {
    return { ok: false, error: '本地模式下后端返回了外部图片地址，已拒绝拉取' }
  }
  if (!isHttpUrl(url)) return { ok: false, error: '后端返回的图片地址不是 http(s) URL' }
  try {
    const res = await cloudRequest(url, { method: 'GET' }, { fetchImpl: deps.fetchImpl, signal: deps.signal })
    if (!res.ok) return { ok: false, error: `拉取结果图失败：${httpErrorText(res.status)}` }
    const bytes = new Uint8Array(await res.arrayBuffer())
    return acceptImageBytes(bytes)
  } catch (e) {
    if (isAbortError(e)) return { ok: false, error: '已取消' }
    return { ok: false, error: networkErrorText(e) }
  }
}

export async function runOpenAiImages(
  cfg: OpenAiImagesConfig, req: BackendRequest, deps: BackendDeps = {},
): Promise<BackendResult> {
  const base = normalizeBaseUrl(cfg.baseUrl)
  if (!isHttpUrl(base)) return { ok: false, error: 'OpenAI 兼容服务地址不是有效的 http(s) URL' }
  if (deps.signal?.aborted) return { ok: false, error: '已取消', cancelled: true }
  const hasRef = !!req.referenceImage
  const url = imagesEndpoint(base, hasRef)
  const size = cfg.size || defaultOpenaiImageSize(req.width, req.height)
  const authHeaders: Record<string, string> = cfg.apiKey && !cfg.secretRef
    ? { Authorization: `Bearer ${cfg.apiKey}` }
    : {}

  let init: RequestInit
  if (hasRef) {
    let file: File
    try { file = dataUrlToFile(req.referenceImage!.dataUrl, req.referenceImage!.name || 'reference.png') }
    catch (e) { return { ok: false, error: e instanceof Error ? e.message : '参考图无法读取' } }
    const form = new FormData()
    form.append('image', file)
    form.append('prompt', req.prompt)
    form.append('model', cfg.model)
    form.append('n', '1')
    form.append('size', size)
    if (cfg.quality) form.append('quality', cfg.quality)
    init = { method: 'POST', headers: authHeaders, body: form }
  } else {
    const body: Record<string, unknown> = {
      model: cfg.model, prompt: req.prompt, n: 1, size,
      ...(cfg.quality ? { quality: cfg.quality } : {}),
    }
    init = { method: 'POST', headers: { ...authHeaders, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
  }

  try {
    deps.onProgress?.('请求 OpenAI 兼容出图接口…')
    const res = await cloudRequest(url, init, { fetchImpl: deps.fetchImpl, signal: deps.signal, secretRef: cfg.secretRef })
    if (!res.ok) return { ok: false, error: httpErrorText(res.status) }
    const json = await readJsonSafe(res)
    if (json === undefined) return { ok: false, error: '后端返回了无法解析的响应（不是 JSON）' }
    const items = asArray(asRecord(json).data).slice(0, 4)
    const images: GeneratedImage[] = []
    let firstError = ''
    for (const item of items) {
      const it = asRecord(item)
      if (typeof it.b64_json === 'string' && it.b64_json) {
        const accepted = acceptImageBytes(decodeBase64Image(it.b64_json))
        if (!accepted.ok) { firstError ||= accepted.error; continue }
        images.push(accepted.image)
        continue
      }
      if (typeof it.url === 'string' && it.url) {
        const got = await fetchRemoteImage(it.url, deps)
        if (!got.ok) {
          if (got.error === '已取消') return { ok: false, error: '已取消', cancelled: true }
          firstError ||= got.error; continue
        }
        images.push(got.image)
      }
    }
    if (!images.length) return { ok: false, error: firstError || '后端没有返回可用图片（响应缺少 b64_json / url）' }
    return { ok: true, images }
  } catch (e) {
    if (isAbortError(e)) return { ok: false, error: '已取消', cancelled: true }
    return { ok: false, error: networkErrorText(e) }
  }
}
