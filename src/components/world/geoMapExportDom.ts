/**
 * 地图导出 · 浏览器层（4.0 · Phase B）
 *
 * 只负责：从当前主题 CSS 变量解析导出配色 → SVG 光栅化为 PNG → 触发下载；
 * PNG 失败（Canvas 污染 / toBlob 返回空 / 环境不支持）时**明确回报原因并回退下载 SVG**，不假装成功。
 */
import { downloadBlob } from '@/lib/storage/zip'
import { buildExportFileName } from '@/components/world/geoMapExport'
import { FALLBACK_THEME_EXPORT_THEME, type MapExportTheme } from '@/lib/settings/palette'

function cssRgbFrom(style: CSSStyleDeclaration | null, name: string, fallback: string): string {
  if (!style) return fallback
  const raw = style.getPropertyValue(name).trim()
  if (!raw) return fallback
  if (raw.startsWith('#') || raw.startsWith('rgb') || raw.startsWith('oklch') || raw.startsWith('oklab')) return raw
  return `rgb(${raw})`
}

/** 当前页面主题色（供独立 SVG 导出使用；不依赖 class） */
export function resolveExportTheme(): MapExportTheme {
  const style = typeof document !== 'undefined' ? getComputedStyle(document.documentElement) : null
  const c = (name: string, fallback: string) => cssRgbFrom(style, name, fallback)
  return {
    bg: c('--ink-900', FALLBACK_THEME_EXPORT_THEME.bg),
    ink: c('--ink-100', FALLBACK_THEME_EXPORT_THEME.ink),
    inkSoft: c('--ink-400', FALLBACK_THEME_EXPORT_THEME.inkSoft),
    halo: c('--graph-halo', FALLBACK_THEME_EXPORT_THEME.halo),
    grid: c('--graph-grid', FALLBACK_THEME_EXPORT_THEME.grid),
    border: c('--ink-700', FALLBACK_THEME_EXPORT_THEME.border),
    accent: c('--amber', FALLBACK_THEME_EXPORT_THEME.accent),
    panel: c('--ink-850', FALLBACK_THEME_EXPORT_THEME.panel),
    monoFill: c('--graph-node', FALLBACK_THEME_EXPORT_THEME.monoFill),
    barA: c('--amber', FALLBACK_THEME_EXPORT_THEME.accent),
    barB: c('--ink-900', FALLBACK_THEME_EXPORT_THEME.bg),
    pinFill: c('--amber', FALLBACK_THEME_EXPORT_THEME.accent),
    pinInk: c('--ink-900', FALLBACK_THEME_EXPORT_THEME.bg),
  }
}

/** 把 SVG 字符串光栅化为 PNG Blob（失败抛错，由调用方决定回退） */
export async function rasterizeSvgToPng(svg: string, width: number, height: number): Promise<Blob> {
  if (typeof document === 'undefined' || typeof Image === 'undefined' || typeof URL === 'undefined') {
    throw new Error('当前环境不支持 SVG 转 PNG')
  }
  const svgBlob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' })
  const url = URL.createObjectURL(svgBlob)
  let canvas: HTMLCanvasElement | null = null
  try {
    const img = new Image()
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve()
      img.onerror = () => reject(new Error('SVG 图像加载失败'))
      img.src = url
    })
    canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(width))
    canvas.height = Math.max(1, Math.round(height))
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('无法创建画布上下文')
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
    return await new Promise<Blob>((resolve, reject) => {
      try {
        canvas!.toBlob(blob => {
          if (blob) resolve(blob)
          else reject(new Error('canvas.toBlob 未返回 PNG 数据'))
        }, 'image/png')
      } catch (e) {
        // SecurityError（Canvas 被污染）等同步异常统一转为可读原因
        reject(e instanceof Error ? e : new Error(String(e)))
      }
    })
  } finally {
    if (canvas) { canvas.width = 0; canvas.height = 0 }
    URL.revokeObjectURL(url)
  }
}

export interface MapExportOutcome {
  ok: boolean
  /** PNG 失败后是否已回退下载 SVG */
  fellBack: boolean
  reason?: string
}

/** 下载导出图：PNG 优先；失败时回退下载 SVG 并如实报告原因 */
export async function exportMapImage(
  svg: string,
  width: number,
  height: number,
  mapName: string,
): Promise<MapExportOutcome> {
  try {
    const png = await rasterizeSvgToPng(svg, width, height)
    downloadBlob(buildExportFileName(mapName, 'png'), png)
    return { ok: true, fellBack: false }
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e)
    try {
      downloadBlob(buildExportFileName(mapName, 'svg'), new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }))
      return { ok: true, fellBack: true, reason }
    } catch {
      return { ok: false, fellBack: false, reason }
    }
  }
}
