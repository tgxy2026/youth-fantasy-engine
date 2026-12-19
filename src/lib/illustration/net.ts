/**
 * AI 插图工坊 · URL / 回环校验 / 图片字节工具（4.0 · Phase E）
 *
 * 纯函数、不碰 DOM 顶层（Node 单测可直接跑）。所有生成的图片落库前都必须过魔数与体积校验，
 * 不把"服务说它是图片"当成图片 —— 非图片 / 超限一律判失败，不生成坏图占位。
 */
import { dataUrlBytes } from '@/lib/media/imageShrink'

/** 单张生成图字节上限（与主进程代理 25MB 请求体上限对齐） */
export const MAX_GENERATED_BYTES = 25 * 1024 * 1024

export function normalizeBaseUrl(raw: string): string {
  return String(raw ?? '').trim().replace(/\/+$/, '')
}

export function isHttpUrl(raw: string): boolean {
  try {
    const u = new URL(String(raw ?? '').trim())
    return (u.protocol === 'http:' || u.protocol === 'https:') && !!u.hostname
  } catch {
    return false
  }
}

/**
 * 是否回环地址：只认 127.0.0.1 / localhost / ::1。
 * 局域网 IP（192.168.* / 10.*）、内网域名、外网一律不算 —— 本地模式硬校验。
 */
export function isLoopbackUrl(raw: string): boolean {
  try {
    const u = new URL(String(raw ?? '').trim())
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false
    const h = u.hostname.toLowerCase()
    return h === '127.0.0.1' || h === 'localhost' || h === '[::1]' || h === '::1'
  } catch {
    return false
  }
}

/** 本地模式只放行回环；云端模式放行任意 http(s) */
export function urlAllowedForMode(raw: string, mode: 'local' | 'cloud'): boolean {
  if (!isHttpUrl(raw)) return false
  return mode === 'cloud' ? true : isLoopbackUrl(raw)
}

/** 纯函数：把（可能带 dataURL 前缀的）base64 拆成字节；失败返回 null */
export function decodeBase64Image(raw: string): Uint8Array | null {
  try {
    const s = String(raw ?? '').trim()
    if (!s) return null
    const b64 = s.startsWith('data:') ? s.slice(s.indexOf(',') + 1) : s
    if (!b64) return null
    if (typeof atob === 'function') {
      const bin = atob(b64)
      const out = new Uint8Array(bin.length)
      for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
      return out
    }
    const buf = Buffer.from(b64, 'base64')
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
  } catch {
    return null
  }
}

export function encodeBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') return Buffer.from(bytes).toString('base64')
  let bin = ''
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i])
  return btoa(bin)
}

/** 按魔数判图片类型；不是 PNG / JPEG / WebP / GIF 返回 null */
export function mimeFromMagic(bytes: Uint8Array | null | undefined): string | null {
  if (!bytes || bytes.length < 12) return null
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png'
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg'
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) return 'image/gif'
  if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
    && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return 'image/webp'
  return null
}

export function bytesToDataUrl(bytes: Uint8Array, mime: string): string {
  return `data:${mime};base64,${encodeBase64(bytes)}`
}

/**
 * 把服务返回的字节收成合法的 GeneratedImage；非图片 / 超限返回错误原因。
 * 🔴 错误原因不带任何密钥或响应体原文。
 */
export function acceptImageBytes(bytes: Uint8Array | null | undefined): { ok: true; image: { dataUrl: string; mime: string; bytes: number } } | { ok: false; error: string } {
  if (!bytes || bytes.length === 0) return { ok: false, error: '后端返回了空内容' }
  if (bytes.length > MAX_GENERATED_BYTES) {
    return { ok: false, error: `生成的图片超过 ${MAX_GENERATED_BYTES / 1024 / 1024}MB 上限，已拒绝写入` }
  }
  const mime = mimeFromMagic(bytes)
  if (!mime) return { ok: false, error: '后端返回的内容不是支持的图片（PNG / JPG / WebP / GIF）' }
  return { ok: true, image: { dataUrl: bytesToDataUrl(bytes, mime), mime, bytes: bytes.length } }
}

/** dataURL → File（应用候选到槽位、上传参考图时用）；Node 20+ 也有 File/Blob */
export function dataUrlToFile(dataUrl: string, name: string): File {
  const bytes = decodeBase64Image(dataUrl)
  if (!bytes) throw new Error('图片数据无法解码')
  const mime = (String(dataUrl).match(/^data:([^;,]+)[;,]/) ?? [])[1] || mimeFromMagic(bytes) || 'image/png'
  const cleanName = name || 'illustration.png'
  try {
    return new File([bytes as BlobPart], cleanName, { type: mime })
  } catch {
    // 极老环境没有 File 构造器：退回带 name/type 的 Blob
    const blob = new Blob([bytes as BlobPart], { type: mime })
    Object.defineProperty(blob, 'name', { value: cleanName })
    return blob as File
  }
}

/** dataURL 近似字节数（转调既有口径，避免两套算法） */
export function imageBytesOf(dataUrl: string): number {
  return dataUrlBytes(dataUrl)
}

/** HTTP 状态码 → 作者可读原因（不回显响应体，避免带出内部细节或密钥） */
export function httpErrorText(status: number): string {
  if (status === 401 || status === 403) return `鉴权失败（HTTP ${status}）：请检查 API Key 是否正确`
  if (status === 404) return `接口不存在（HTTP 404）：请检查服务地址与路径是否正确`
  if (status === 429) return '请求过于频繁或额度不足（HTTP 429）：稍后再试或检查账户额度'
  if (status === 500 || status === 502 || status === 503 || status === 504) return `后端服务暂时不可用（HTTP ${status}）`
  return `请求失败（HTTP ${status}）`
}

/** 网络异常 → 可读提示（本地无桌面代理时补一句跨域说明） */
export function networkErrorText(error: unknown, hint: { local?: boolean; hasDesktopBridge?: boolean } = {}): string {
  const raw = error instanceof Error ? error.message : String(error ?? '')
  if (/abort/i.test(raw)) return '已取消'
  const base = `连不上后端服务：${raw || '网络错误'}`
  if (hint.local && hint.hasDesktopBridge === false) {
    return `${base}（网页 / 便携版没有桌面代理，需要目标服务允许跨域 CORS；也可改用桌面版）`
  }
  return base
}

export function isAbortError(error: unknown): boolean {
  if (!error) return false
  if (error instanceof Error && (error.name === 'AbortError' || /aborted|cancelled/i.test(error.message))) return true
  return /aborted|cancelled/i.test(String(error))
}
