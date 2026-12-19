/**
 * AI 插图工坊 · SD WebUI / Forge 本地后端适配器（4.0 · Phase E）
 *
 * `POST {base}/sdapi/v1/txt2img`：prompt / negative_prompt / width / height / seed / steps / cfg_scale /
 * sampler_name，以及可选 `alwayson_scripts`（作者已配置的 ControlNet / ADetailer 等扩展参数，原样透传）。
 * 返回 `images`（base64，可能带 dataURL 前缀）→ 解码 → 魔数 / 体积校验。
 */
import { hasDesktopStream } from '@/lib/app/desktopNetStream'
import {
  httpErrorText, isAbortError, networkErrorText, decodeBase64Image, acceptImageBytes, normalizeBaseUrl, isHttpUrl,
} from '@/lib/illustration/net'
import { localRequest, readJsonSafe, asRecord, asArray } from '@/lib/illustration/backends/transport'
import type { BackendDeps, BackendRequest, BackendResult, GeneratedImage, SdWebuiConfig } from '@/lib/illustration/types'

export function buildSdPayload(cfg: SdWebuiConfig, req: BackendRequest): { ok: true; payload: Record<string, unknown> } | { ok: false; error: string } {
  let scripts: Record<string, unknown> | undefined
  const rawScripts = cfg.alwaysonScriptsJson.trim()
  if (rawScripts) {
    try {
      const parsed = JSON.parse(rawScripts) as unknown
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { ok: false, error: 'alwayson_scripts 参数应是 JSON 对象（如 { "ControlNet": {...} }）' }
      }
      scripts = parsed as Record<string, unknown>
    } catch {
      return { ok: false, error: 'alwayson_scripts 参数 JSON 解析失败：请检查格式' }
    }
  }
  const width = cfg.width > 0 ? cfg.width : req.width
  const height = cfg.height > 0 ? cfg.height : req.height
  const negative = [cfg.negativePrompt.trim(), req.negativePrompt.trim()].filter(Boolean).join(', ')
  const payload: Record<string, unknown> = {
    prompt: req.prompt,
    negative_prompt: negative,
    width,
    height,
    seed: req.seed ?? -1,
    steps: cfg.steps,
    cfg_scale: cfg.cfgScale,
    ...(cfg.sampler ? { sampler_name: cfg.sampler } : {}),
    ...(scripts ? { alwayson_scripts: scripts } : {}),
  }
  return { ok: true, payload }
}

export async function runSdWebui(cfg: SdWebuiConfig, req: BackendRequest, deps: BackendDeps = {}): Promise<BackendResult> {
  const base = normalizeBaseUrl(cfg.baseUrl)
  if (!isHttpUrl(base)) return { ok: false, error: 'SD WebUI 服务地址不是有效的 http(s) URL' }
  if (deps.signal?.aborted) return { ok: false, error: '已取消', cancelled: true }
  const built = buildSdPayload(cfg, req)
  if (!built.ok) return { ok: false, error: built.error }
  try {
    deps.onProgress?.('提交 SD WebUI 生成…')
    const res = await localRequest(`${base}/sdapi/v1/txt2img`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(built.payload),
    }, { fetchImpl: deps.fetchImpl, signal: deps.signal })
    if (!res.ok) return { ok: false, error: `SD WebUI 请求失败：${httpErrorText(res.status)}` }
    const json = asRecord(await readJsonSafe(res))
    const list = asArray(json.images).slice(0, 4)
    const images: GeneratedImage[] = []
    let firstError = ''
    for (const item of list) {
      if (typeof item !== 'string') continue
      const accepted = acceptImageBytes(decodeBase64Image(item))
      if (!accepted.ok) { firstError ||= accepted.error; continue }
      images.push(accepted.image)
    }
    if (!images.length) {
      return { ok: false, error: firstError || 'SD WebUI 没有返回可用图片（请检查模型与 alwayson_scripts）' }
    }
    return { ok: true, images }
  } catch (e) {
    if (isAbortError(e)) return { ok: false, error: '已取消', cancelled: true }
    return { ok: false, error: networkErrorText(e, { local: true, hasDesktopBridge: hasDesktopStream() }) }
  }
}

/** 中断当前生成（best-effort，不抛） */
export async function interruptSdWebui(cfg: SdWebuiConfig, opts: { fetchImpl?: BackendDeps['fetchImpl'] } = {}): Promise<void> {
  const base = normalizeBaseUrl(cfg.baseUrl)
  if (!isHttpUrl(base)) return
  try {
    await localRequest(`${base}/sdapi/v1/interrupt`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
    }, { fetchImpl: opts.fetchImpl })
  } catch { /* 中断是旁路 */ }
}
