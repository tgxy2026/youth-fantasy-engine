/**
 * 地图导出 · 独立 SVG 渲染器（4.0 · Phase B）
 *
 * 【为什么不直接序列化页面里的 <svg>】页面画布大量样式来自 CSS 变量 / class，脱离页面会丢色、丢字体，
 * 且画布只画当前视口（全图导出会缺背景/纹理）；所以这里按与画布同源的纯函数（有机轮廓、层次配色、
 * 视觉重心、标签防堆叠、比例尺）独立拼装一份**全部内联样式**的 SVG，再由 DOM 层转成 PNG。
 *
 * 产出约定：
 *  · 不含 class 属性 / CSS 变量 / foreignObject（Canvas 不支持）；
 *  · 中文字体显式写字体族；背景按「当前主题 / 白底打印」二选一；
 *  · 支持格子模式（范围 + 纹理 + 标注 + 图钉 + 比例尺 + 指北针 + 标题）与纯图片模式（底图 + 标题）；
 *  · 纯函数、不碰 DOM，可在 node 单测里直接验证。
 */
import type { TableRow } from '@/lib/types'
import {
  MAP_CARTO_STYLES, PRINT_EXPORT_THEME, FALLBACK_THEME_EXPORT_THEME,
  type MapCartoStyleId, type MapExportTheme,
} from '@/lib/settings/palette'
import {
  G, computeOrganicFillPath, computeScaleBar, formatDistance, hashNum,
  type Marker, type SpaceShape,
} from '@/components/world/geoMapGeometry'
import {
  buildMapLabelLayouts, categoryTextureId,
} from '@/components/world/geoMapLayout'
import type { GeoMapPin } from '@/components/world/geoMapPins'
import type { ViewState } from '@/components/world/geoMapModelTypes'

export const EXPORT_FONT_FAMILY = "'Noto Serif SC','Source Han Serif SC','Microsoft YaHei','PingFang SC',sans-serif"
export const MAX_EXPORT_SIDE = 4096

export type MapExportScope = 'view' | 'full'
export type MapExportBackground = 'theme' | 'print'

export interface MapExportOptions {
  scope: MapExportScope
  scale: 1 | 2
  background: MapExportBackground
  includeScaleBar: boolean
  includeCompass: boolean
  includeTitle: boolean
}

export const DEFAULT_MAP_EXPORT_OPTIONS: MapExportOptions = {
  scope: 'full',
  scale: 2,
  background: 'theme',
  includeScaleBar: true,
  includeCompass: true,
  includeTitle: true,
}

export { PRINT_EXPORT_THEME, FALLBACK_THEME_EXPORT_THEME } from '@/lib/settings/palette'
export type { MapExportTheme } from '@/lib/settings/palette'

export interface MapExportInput {
  mapName: string
  mapMode: '格子' | '图片'
  kmPerCell: number
  mapStyle: MapCartoStyleId
  mapSeed: number
  markers: Marker[]
  spaceShapes: Map<string, SpaceShape>
  spaceColors: Map<string, string>
  depthMap: Map<string, number>
  drawnIds: Set<string>
  visualCenters: Map<string, { x: number; y: number }>
  childMapByMarkerId?: Map<string, TableRow>
  pins: GeoMapPin[]
  vp: { w: number; h: number }
  view: ViewState
  mapImage: string
  mapImageSize: { w: number; h: number } | null
  mono: boolean
}

export interface ExportRect {
  x: number
  y: number
  w: number
  h: number
}

export interface MapExportRenderResult {
  svg: string
  width: number
  height: number
  /** 导出覆盖的世界坐标范围 */
  rect: ExportRect
}

function esc(s: string): string {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

/** 文件名清洗（与项目其它导出同一规则：去掉 Windows 非法字符，截长，空名回退「地图」） */
export function sanitizeExportStem(name: string): string {
  const cleaned = String(name || '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[.\s]+/, '')
    .replace(/[.\s]+$/, '')
    .slice(0, 80)
    .trim()
  return cleaned || '地图'
}

/** 导出文件名：清洗 + 扩展名（png / svg） */
export function buildExportFileName(mapName: string, ext: 'png' | 'svg' = 'png'): string {
  return `${sanitizeExportStem(mapName)}.${ext}`
}

function visibleWorldRect(input: MapExportInput): ExportRect {
  const k = Number.isFinite(input.view.k) && input.view.k > 0 ? input.view.k : 1
  return {
    x: -input.view.x / k,
    y: -input.view.y / k,
    w: Math.max(1, input.vp.w / k),
    h: Math.max(1, input.vp.h / k),
  }
}

export function computeExportWorldRect(input: MapExportInput, options: MapExportOptions): ExportRect {
  const visible = visibleWorldRect(input)
  if (options.scope === 'view') return visible

  if (input.mapMode === '图片') {
    const sz = input.mapImageSize
    if (sz && sz.w > 0 && sz.h > 0) return { x: 0, y: 0, w: sz.w, h: sz.h }
    return visible
  }

  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
  for (const mk of input.markers) {
    if (!input.drawnIds.has(mk.id)) continue
    const shape = input.spaceShapes.get(mk.id)
    if (!shape || shape.cells.size === 0) continue
    minX = Math.min(minX, shape.bbox.x)
    minY = Math.min(minY, shape.bbox.y)
    maxX = Math.max(maxX, shape.bbox.x + shape.bbox.w)
    maxY = Math.max(maxY, shape.bbox.y + shape.bbox.h)
  }
  for (const p of input.pins) {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue
    minX = Math.min(minX, p.x)
    minY = Math.min(minY, p.y)
    maxX = Math.max(maxX, p.x)
    maxY = Math.max(maxY, p.y)
  }
  if (!Number.isFinite(minX)) return visible
  const pad = Math.max(40, Math.min(maxX - minX, maxY - minY) * 0.06)
  return {
    x: minX - pad,
    y: minY - pad,
    w: Math.max(1, maxX - minX + pad * 2),
    h: Math.max(1, maxY - minY + pad * 2),
  }
}

/** 计算输出像素尺寸（受 MAX_EXPORT_SIDE 限制，避免超出 Canvas 尺寸上限） */
export function computeExportPixels(
  rect: ExportRect,
  scale: 1 | 2,
  maxSide = MAX_EXPORT_SIDE,
): { width: number; height: number } {
  let w = Math.max(1, rect.w * scale)
  let h = Math.max(1, rect.h * scale)
  const longest = Math.max(w, h)
  if (longest > maxSide) {
    const f = maxSide / longest
    w *= f
    h *= f
  }
  return { width: Math.max(1, Math.round(w)), height: Math.max(1, Math.round(h)) }
}

/**
 * 独立生成 SVG 字符串（全部内联属性，无 class / CSS 变量 / foreignObject）。
 * 调用方负责把返回的 svg 转成 PNG 或直接作为 SVG 回退下载。
 */
export function buildMapExportSvg(
  input: MapExportInput,
  options: MapExportOptions = DEFAULT_MAP_EXPORT_OPTIONS,
  theme: MapExportTheme = FALLBACK_THEME_EXPORT_THEME,
): MapExportRenderResult {
  const th = options.background === 'print' ? PRINT_EXPORT_THEME : theme
  const rect = computeExportWorldRect(input, options)
  const { width, height } = computeExportPixels(rect, options.scale)
  const pxPerWorld = width / rect.w
  // 名义像素/世界单位：1x 下的排版基准；2x 输出时所有尺寸随输出像素同比放大
  const unit = pxPerWorld / options.scale
  const wlen = (px: number) => px / unit
  const carto = MAP_CARTO_STYLES[input.mapStyle] ?? MAP_CARTO_STYLES.parchment
  const mono = input.mono
  const fontFamily = esc(EXPORT_FONT_FAMILY)
  const out: string[] = []
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="${rect.x} ${rect.y} ${rect.w} ${rect.h}" font-family="${fontFamily}">`)
  out.push(`<rect x="${rect.x}" y="${rect.y}" width="${rect.w}" height="${rect.h}" fill="${esc(th.bg)}"/>`)

  if (input.mapMode === '图片') {
    if (input.mapImage) {
      const sz = input.mapImageSize
      const iw = sz && sz.w > 0 ? sz.w : rect.w
      const ih = sz && sz.h > 0 ? sz.h : rect.h
      out.push(`<image href="${esc(input.mapImage)}" x="0" y="0" width="${iw}" height="${ih}" preserveAspectRatio="none"/>`)
    }
    if (options.includeTitle && input.mapName.trim()) {
      out.push(renderTitle(input.mapName, rect, th, wlen, mono))
    }
    out.push('</svg>')
    return { svg: out.join(''), width, height, rect }
  }

  // ---- defs：类别纹理（与画布同源 pattern，纯色内联）----
  const texStroke = mono ? th.ink : carto.borderInk
  out.push('<defs>')
  out.push(`<pattern id="gm-pat-mountain" width="26" height="20" patternUnits="userSpaceOnUse"><path d="M 3 15 L 9 6 L 15 15 M 13 15 L 18 8 L 23 15" fill="none" stroke="${esc(texStroke)}" stroke-width="1.1" stroke-linecap="round" stroke-linejoin="round" opacity="${mono ? 1 : 0.42}"/></pattern>`)
  out.push(`<pattern id="gm-pat-secret" width="16" height="16" patternUnits="userSpaceOnUse"><circle cx="4" cy="4" r="1.1" fill="${esc(texStroke)}" opacity="${mono ? 1 : 0.32}"/><circle cx="12" cy="11" r="0.9" fill="${esc(texStroke)}" opacity="${mono ? 1 : 0.28}"/></pattern>`)
  out.push(`<pattern id="gm-pat-ruin" width="12" height="12" patternUnits="userSpaceOnUse" patternTransform="rotate(35)"><path d="M 0 0 V 12" fill="none" stroke="${esc(texStroke)}" stroke-width="1.2" opacity="${mono ? 1 : 0.3}"/></pattern>`)
  out.push('</defs>')

  // ---- 区域层（按层级浅→深）----
  const drawn = input.markers
    .filter(m => input.drawnIds.has(m.id))
    .sort((a, b) => (input.depthMap.get(a.id) ?? 0) - (input.depthMap.get(b.id) ?? 0))
  out.push('<g data-layer="map-regions">')
  for (const mk of drawn) {
    const shape = input.spaceShapes.get(mk.id)
    if (!shape || shape.cells.size === 0) continue
    const d = computeOrganicFillPath(shape.cells, G, input.mapSeed)
    if (!d) continue
    const depth = input.depthMap.get(mk.id) ?? 0
    const col = mono ? th.ink : (input.spaceColors.get(mk.id) || carto.palette[hashNum(mk.id) % carto.palette.length] || carto.palette[0])
    const fill = mono ? th.monoFill : col
    const fillOp = mono ? 1 : (depth === 0 ? 0.2 : depth === 1 ? 0.32 : depth === 2 ? 0.44 : 0.56)
    const stroke = mono ? th.ink : (depth === 0 || depth >= 2 ? col : carto.borderInk)
    const sw = wlen(mono ? (depth === 0 ? 2.2 : 1.5) : (depth === 0 ? 1.8 : depth === 1 ? 1.35 : 1.15))
    const dash = mono
      ? (depth === 1 ? `${wlen(6)} ${wlen(3.5)}` : depth >= 2 ? `${wlen(2.5)} ${wlen(2)}` : undefined)
      : (depth === 1 ? `${wlen(6)} ${wlen(3.5)}` : undefined)
    out.push(`<path d="${esc(d)}" fill-rule="evenodd" fill="${esc(fill)}" fill-opacity="${fillOp}" stroke="${esc(stroke)}" stroke-width="${sw.toFixed(3)}" stroke-linejoin="round"${dash ? ` stroke-dasharray="${dash}"` : ''}/>`)
    const patId = categoryTextureId(mk.category)
    if (patId && shape.cells.size > 4) {
      out.push(`<path d="${esc(d)}" fill-rule="evenodd" fill="url(#${patId})" opacity="${mono ? 1 : 0.85}"/>`)
    }
  }
  out.push('</g>')

  // ---- 标注层（与画布同源的 2D 屏幕防堆叠排布，按导出名义像素计算）----
  const layout = buildMapLabelLayouts({
    markers: input.markers,
    drawnIds: input.drawnIds,
    hover: null,
    selected: null,
    depthMap: input.depthMap,
    childMapByMarkerId: input.childMapByMarkerId ?? new Map(),
    spaceShapes: input.spaceShapes,
    visualCenters: input.visualCenters,
    hasDrawnChildrenById: new Set(),
    tool: 'select',
    kSafe: unit,
    view: { x: -rect.x * unit, y: -rect.y * unit, k: unit },
  })
  out.push('<g data-layer="map-labels">')
  for (const mk of drawn) {
    const lay = layout.get(mk.id)
    if (!lay || !lay.showLabel) continue
    const depth = input.depthMap.get(mk.id) ?? 0
    const col = mono ? th.ink : (depth <= 1 ? th.ink : (input.spaceColors.get(mk.id) || carto.palette[0]))
    const fs = lay.fsView
    out.push(`<text x="${lay.x.toFixed(2)}" y="${lay.y.toFixed(2)}" text-anchor="middle" dominant-baseline="central" font-size="${fs.toFixed(3)}" font-weight="${depth === 0 ? 700 : depth === 1 ? 600 : 500}" fill="${esc(col)}" paint-order="stroke" stroke="${esc(th.halo)}" stroke-width="${wlen(depth <= 1 ? 4.2 : 3.4).toFixed(3)}">${esc(mk.name)}</text>`)
  }
  out.push('</g>')

  // ---- 图钉层 ----
  if (input.pins.length > 0) {
    out.push('<g data-layer="map-pins">')
    for (const pin of input.pins) {
      if (!Number.isFinite(pin.x) || !Number.isFinite(pin.y)) continue
      const s = 1 / unit
      const col = mono ? th.ink : th.pinFill
      const pinInk = mono ? th.monoFill : th.pinInk
      out.push(`<g transform="translate(${pin.x.toFixed(2)} ${pin.y.toFixed(2)})">`)
      out.push(`<path d="M 0 0 L ${-4.4 * s} ${-8.6 * s} A ${6 * s} ${6 * s} 0 1 1 ${4.4 * s} ${-8.6 * s} Z" fill="${esc(col)}" stroke="${esc(mono ? th.ink : th.bg)}" stroke-width="${(1.2 * s).toFixed(3)}"/>`)
      out.push(`<circle cx="0" cy="${(-10.5 * s).toFixed(2)}" r="${(2.1 * s).toFixed(2)}" fill="${esc(pinInk)}"/>`)
      out.push(`<text x="0" y="${(5 * s).toFixed(2)}" text-anchor="middle" dominant-baseline="hanging" font-size="${(11 * s).toFixed(3)}" font-weight="600" fill="${esc(mono ? th.ink : th.ink)}" paint-order="stroke" stroke="${esc(th.halo)}" stroke-width="${(3 * s).toFixed(3)}">${esc(pin.name)}</text>`)
      out.push('</g>')
    }
    out.push('</g>')
  }

  // ---- 比例尺（格子模式；纯图片模式不伪造格网比例尺）----
  if (options.includeScaleBar) {
    const bar = computeScaleBar(pxPerWorld, input.kmPerCell, 140 * options.scale)
    const worldW = bar.widthPx / pxPerWorld
    const hgt = wlen(7)
    const x0 = rect.x + wlen(24)
    const y0 = rect.y + rect.h - wlen(24) - hgt - wlen(30)
    out.push('<g data-layer="map-scalebar">')
    out.push(`<rect x="${x0.toFixed(2)}" y="${(y0 + wlen(18)).toFixed(2)}" width="${worldW.toFixed(2)}" height="${hgt.toFixed(2)}" fill="${esc(th.bg)}" stroke="${esc(th.border)}" stroke-width="${wlen(1).toFixed(3)}"/>`)
    out.push(`<rect x="${x0.toFixed(2)}" y="${(y0 + wlen(18)).toFixed(2)}" width="${(worldW / 2).toFixed(2)}" height="${hgt.toFixed(2)}" fill="${esc(th.barA)}"/>`)
    out.push(`<rect x="${(x0 + worldW / 2).toFixed(2)}" y="${(y0 + wlen(18)).toFixed(2)}" width="${(worldW / 2).toFixed(2)}" height="${hgt.toFixed(2)}" fill="${esc(th.barB)}"/>`)
    const fs = wlen(11)
    out.push(`<text x="${x0.toFixed(2)}" y="${(y0 + wlen(13)).toFixed(2)}" font-size="${fs.toFixed(3)}" fill="${esc(th.inkSoft)}">0</text>`)
    out.push(`<text x="${(x0 + worldW / 2).toFixed(2)}" y="${(y0 + wlen(13)).toFixed(2)}" text-anchor="middle" font-size="${fs.toFixed(3)}" fill="${esc(th.inkSoft)}">${esc(bar.halfLabel)}</text>`)
    out.push(`<text x="${(x0 + worldW).toFixed(2)}" y="${(y0 + wlen(13)).toFixed(2)}" text-anchor="end" font-size="${fs.toFixed(3)}" fill="${esc(th.ink)}">${esc(bar.label)}</text>`)
    out.push(`<text x="${x0.toFixed(2)}" y="${(y0 + wlen(18) + hgt + wlen(15)).toFixed(2)}" font-size="${fs.toFixed(3)}" fill="${esc(th.inkSoft)}">1 格 = ${esc(formatDistance(input.kmPerCell))}</text>`)
    out.push('</g>')
  }

  // ---- 指北针 ----
  if (options.includeCompass) {
    const cx = rect.x + rect.w - wlen(34)
    const cy = rect.y + rect.h - wlen(44)
    const r = wlen(16)
    out.push('<g data-layer="map-compass">')
    out.push(`<circle cx="${cx.toFixed(2)}" cy="${cy.toFixed(2)}" r="${(r * 1.1).toFixed(2)}" fill="none" stroke="${esc(th.border)}" stroke-width="${wlen(1).toFixed(3)}" stroke-dasharray="${wlen(2).toFixed(3)} ${wlen(2).toFixed(3)}"/>`)
    out.push(`<path d="M ${cx.toFixed(2)} ${(cy - r).toFixed(2)} L ${(cx + r * 0.28).toFixed(2)} ${cy.toFixed(2)} L ${cx.toFixed(2)} ${cy.toFixed(2)} Z" fill="${esc(th.ink)}"/>`)
    out.push(`<path d="M ${cx.toFixed(2)} ${(cy - r).toFixed(2)} L ${(cx - r * 0.28).toFixed(2)} ${cy.toFixed(2)} L ${cx.toFixed(2)} ${cy.toFixed(2)} Z" fill="${esc(th.bg)}" stroke="${esc(th.ink)}" stroke-width="${wlen(0.8).toFixed(3)}"/>`)
    out.push(`<path d="M ${cx.toFixed(2)} ${(cy + r).toFixed(2)} L ${(cx + r * 0.28).toFixed(2)} ${cy.toFixed(2)} L ${cx.toFixed(2)} ${cy.toFixed(2)} Z" fill="${esc(th.inkSoft)}"/>`)
    out.push(`<path d="M ${cx.toFixed(2)} ${(cy + r).toFixed(2)} L ${(cx - r * 0.28).toFixed(2)} ${cy.toFixed(2)} L ${cx.toFixed(2)} ${cy.toFixed(2)} Z" fill="${esc(th.bg)}" stroke="${esc(th.inkSoft)}" stroke-width="${wlen(0.8).toFixed(3)}"/>`)
    out.push(`<text x="${cx.toFixed(2)}" y="${(cy - r - wlen(9)).toFixed(2)}" text-anchor="middle" font-size="${wlen(11).toFixed(3)}" font-weight="700" fill="${esc(th.ink)}">N</text>`)
    out.push('</g>')
  }

  // ---- 标题 ----
  if (options.includeTitle && input.mapName.trim()) {
    out.push(renderTitle(input.mapName, rect, th, wlen, mono))
  }

  out.push('</svg>')
  return { svg: out.join(''), width, height, rect }
}

function renderTitle(
  mapName: string,
  rect: ExportRect,
  th: MapExportTheme,
  wlen: (px: number) => number,
  mono: boolean,
): string {
  const title = mapName.trim()
  const fs = wlen(18)
  const padX = wlen(10)
  const h = wlen(34)
  const w = Math.max(wlen(80), wlen(title.length * 18 * 0.92) + padX * 2)
  const x = rect.x + wlen(18)
  const y = rect.y + wlen(18)
  const fill = mono ? th.bg : th.panel
  return `<g data-layer="map-title">`
    + `<rect x="${x.toFixed(2)}" y="${y.toFixed(2)}" width="${w.toFixed(2)}" height="${h.toFixed(2)}" rx="${wlen(6).toFixed(2)}" fill="${esc(fill)}" fill-opacity="${mono ? 1 : 0.88}" stroke="${esc(th.border)}" stroke-width="${wlen(1).toFixed(3)}"/>`
    + `<text x="${(x + padX).toFixed(2)}" y="${(y + h / 2).toFixed(2)}" dominant-baseline="central" font-size="${fs.toFixed(3)}" font-weight="700" fill="${esc(th.ink)}">${esc(title)}</text>`
    + '</g>'
}
