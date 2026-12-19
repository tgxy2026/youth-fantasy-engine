/**
 * AI 插图工坊 · 项目封面强制压缩件（4.0 · Phase E）
 *
 * 项目封面是既有入口里**唯一不做压缩**的槽位（2MB 原图原样进库）。
 * 插图工坊「应用到封面」前必须在这里居中裁成 2:3 → 800×1200 → 逐档降质 ≤300KB，
 * 并借 Canvas 重编码剥离 PNG 文本元数据；最低档仍超限就**拒绝写入**（不生成坏图占位）。
 */
import { COVER_SPEC } from '@/lib/illustration/specs'
import { imageBytesOf } from '@/lib/illustration/net'

export interface CoverCropRect {
  sx: number
  sy: number
  sw: number
  sh: number
}

/** 居中裁成 2:3（不拉伸）：横图裁两侧，竖图裁上下 */
export function coverCropRect(srcW: number, srcH: number): CoverCropRect {
  const w = Math.max(1, Math.floor(srcW || 0))
  const h = Math.max(1, Math.floor(srcH || 0))
  const targetRatio = COVER_SPEC.w / COVER_SPEC.h
  const curRatio = w / h
  if (curRatio > targetRatio) {
    const sw = Math.max(1, Math.round(h * targetRatio))
    return { sx: Math.floor((w - sw) / 2), sy: 0, sw, sh: h }
  }
  const sh = Math.max(1, Math.round(w / targetRatio))
  return { sx: 0, sy: Math.floor((h - sh) / 2), sw: w, sh }
}

/**
 * 纯函数：按质量阶梯选出第一个体积达标的档；全都不达标返回 -1。
 * @param sizes 各质量档编码后的字节数（与 steps 一一对应）
 */
export function pickCoverQuality(sizes: readonly number[], maxBytes: number = COVER_SPEC.maxBytes): number {
  for (let i = 0; i < sizes.length; i++) {
    if (sizes[i] > 0 && sizes[i] <= maxBytes) return i
  }
  return -1
}

export interface CoverCompressResult {
  ok: boolean
  dataUrl?: string
  bytes?: number
  quality?: number
  reason?: string
}

function loadImage(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('图片解码失败，可能不是常见的图片格式'))
    img.src = dataUrl
  })
}

let cachedCanWebp: boolean | null = null

function supportsWebpEncode(): boolean {
  if (cachedCanWebp !== null) return cachedCanWebp
  try {
    const probe = document.createElement('canvas')
    probe.width = 1
    probe.height = 1
    cachedCanWebp = probe.toDataURL('image/webp', 0.8).startsWith('data:image/webp')
    probe.width = 0
    probe.height = 0
  } catch {
    cachedCanWebp = false
  }
  return cachedCanWebp
}

/** 把一张 dataURL 压成 800×1200 · ≤300KB 的封面件（失败返回原因，不抛） */
export async function compressCoverDataUrl(dataUrl: string): Promise<CoverCompressResult> {
  if (!/^data:image\//i.test(String(dataUrl ?? ''))) return { ok: false, reason: '不是有效的图片数据' }
  if (typeof document === 'undefined' || typeof Image === 'undefined') {
    return { ok: false, reason: '当前环境无法压缩封面（需要画布）' }
  }
  let canvas: HTMLCanvasElement | null = null
  try {
    const img = await loadImage(dataUrl)
    const srcW = img.naturalWidth || img.width
    const srcH = img.naturalHeight || img.height
    if (!srcW || !srcH) return { ok: false, reason: '图片尺寸无效' }
    const crop = coverCropRect(srcW, srcH)
    canvas = document.createElement('canvas')
    canvas.width = COVER_SPEC.w
    canvas.height = COVER_SPEC.h
    const ctx = canvas.getContext('2d')
    if (!ctx) return { ok: false, reason: '画布不可用，无法压缩封面' }
    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(img, crop.sx, crop.sy, crop.sw, crop.sh, 0, 0, COVER_SPEC.w, COVER_SPEC.h)

    const mime = supportsWebpEncode() ? 'image/webp' : 'image/jpeg'
    let lastBytes = 0
    for (const q of COVER_SPEC.qualitySteps) {
      const out = canvas.toDataURL(mime, q)
      const bytes = imageBytesOf(out)
      lastBytes = bytes
      if (bytes > 0 && bytes <= COVER_SPEC.maxBytes) {
        return { ok: true, dataUrl: out, bytes, quality: q }
      }
    }
    return {
      ok: false,
      reason: `封面压到最低档仍有 ${Math.round(lastBytes / 1024)}KB（上限 ${Math.round(COVER_SPEC.maxBytes / 1024)}KB），请换一张细节更简单的图`,
    }
  } catch (e) {
    return { ok: false, reason: e instanceof Error ? e.message : String(e) }
  } finally {
    if (canvas) { canvas.width = 0; canvas.height = 0 }
  }
}
