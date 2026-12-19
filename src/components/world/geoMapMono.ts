/**
 * 地图编辑 · 黑白（mono）主题下的 6 套风格映射（4.0 · Phase B）
 *
 * 纯黑白主题禁止任何彩色与非二值透明度（mono.rendered 契约），因此 6 套制图风格
 * 不靠色相区分，而由「填充纹理 + 层级轮廓线型 + 轮廓粗细」三件事承载差异；
 * 全部图案只用纯黑实色（无 alpha），在黑白主题下仍能直观看出风格切换。
 */
import type { MapCartoStyleId } from '@/lib/settings/palette'

export type MonoHatch = 'lines' | 'contour' | 'dots' | 'grid' | 'stardash' | 'diag'

export interface MapMonoStyle {
  /** 区域填充纹理（纯黑实色图案，透明底） */
  hatch: MonoHatch
  /** 各层级轮廓虚线（屏幕像素串；空串/undefined = 实线） */
  depthDash: readonly (string | undefined)[]
  /** 轮廓线宽系数 */
  strokeScale: number
  /** 顶栏风格选单里的黑白说明 */
  note: string
}

export const MAP_MONO_STYLES: Record<MapCartoStyleId, MapMonoStyle> = {
  parchment: {
    hatch: 'lines',
    depthDash: ['', '7 5', '2 4'],
    strokeScale: 1,
    note: '横线疏纹 · 单线留白',
  },
  topo: {
    hatch: 'contour',
    depthDash: ['', '10 4', '4 2 1 2'],
    strokeScale: 1.15,
    note: '等高线纹 · 层级点划',
  },
  inkwash: {
    hatch: 'dots',
    depthDash: ['', '2 4', '1 3'],
    strokeScale: 1.45,
    note: '墨点密纹 · 粗墨轮廓',
  },
  tactical: {
    hatch: 'grid',
    depthDash: ['', '6 3', '3 3'],
    strokeScale: 0.95,
    note: '方格网纹 · 细实线',
  },
  starchart: {
    hatch: 'stardash',
    depthDash: ['', '12 4 2 4', '2 3'],
    strokeScale: 0.9,
    note: '星点划线 · 细虚轮廓',
  },
  atlas: {
    hatch: 'diag',
    depthDash: ['', '8 4', '2 3 5 3'],
    strokeScale: 1.2,
    note: '斜线排纹 · 粗界政区',
  },
}

/** 纹理平铺尺寸（世界坐标） */
export const MONO_HATCH_TILE: Record<MonoHatch, { w: number; h: number }> = {
  lines: { w: 28, h: 20 },
  contour: { w: 28, h: 22 },
  dots: { w: 26, h: 18 },
  grid: { w: 12, h: 12 },
  stardash: { w: 24, h: 18 },
  diag: { w: 12, h: 12 },
}

/** 顶栏风格按钮/选单里 22×14 小预览的纹理路径（只用于展示图标） */
export const MONO_HATCH_GLYPH: Record<MonoHatch, string> = {
  lines: 'M 2 4 H 20 M 2 9 H 20',
  contour: 'M 2 9 Q 6 4 10 8 T 20 7',
  dots: 'M 4 4 h 1.5 v 1.5 h -1.5 Z M 12 8 h 1.5 v 1.5 h -1.5 Z M 18 4 h 1.5 v 1.5 h -1.5 Z',
  grid: 'M 2 4 H 20 M 2 10 H 20 M 6 2 V 12 M 15 2 V 12',
  stardash: 'M 3 5 L 7 3 M 13 9 L 17 7 M 18 3 L 20 6',
  diag: 'M 3 11 L 11 3 M 12 12 L 20 4',
}
