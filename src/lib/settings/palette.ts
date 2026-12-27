/**
 * 调色板单一真源（2.8.0 · 台账 #045/#046）：图谱 / 地图 / 情节画布 / 节拍 / 写作目标的全部裸色值均收口于此。
 * 纯常量零依赖；除 CustomThemeDialog.tsx / lib/theme.ts / lib/tavern/exportDoc.ts 外严禁再写裸色值。
 */

/** 关系类型 · 自定义类型扩展色板（20 色，人物/势力关系图共用） */
export const REL_EXTRA_PALETTE = [
  '#e8918f', '#8fc8a9', '#8fb4e8', '#e8b36a', '#c894e8',
  '#e894c0', '#8fd0d6', '#a9c48f', '#e8a48f', '#9fb0e8',
  '#d6a06a', '#a89fe8', '#7fc9c0', '#c9b48f', '#e88fb4',
  '#8fd0a9', '#b4a3e8', '#e8c98f', '#8fb8a3', '#d68fa8',
]

/** 人物关系图 · 内置 8 类语义色 */
export const REL_PRESET_COLORS: Record<string, string> = {
  '亲属': '#f0a4a4', '师徒': '#8fd0c4', '盟友': '#8fb4e8', '敌对': '#e57070',
  '竞争': '#e8b36a', 'CP感情线': '#e894c0', '主仆': '#a9a4f0', '恩怨': '#e57070',
}

/** 势力关系图 · 内置 5 类语义色 */
export const FACTION_PRESET_COLORS: Record<string, string> = {
  '同盟': '#34d399', '敌对': '#fb7185', '贸易': '#fbbf24', '从属': '#818cf8', '中立': '#94a3b8',
}

/** 分组类别色板（节点色 = 阵营 / 类别） */
export const GROUP_PALETTE = [
  '#4f8ff7', '#e06c9f', '#3fb98f', '#e8a33d', '#9b7ff0', '#e07a5f',
  '#3fa9c9', '#8fb04a', '#d46a8a', '#6f86e0', '#c9913f', '#5fae9b',
]

/** 无分组时的中性节点色 */
export const GROUP_NEUTRAL = '#8b8680'

/** 地图叠加图层色（伏笔 / 角色 / 时间线） */
export const MAP_LAYER_COLORS: { foreshadow: string; character: string; timeline: string } = {
  foreshadow: '#f0a4a4', character: '#8fd0c4', timeline: '#e8b36a',
}

/** 地图空间 / 区域取色失败时的兜底色 */
export const MAP_SPACE_FALLBACK = '#8fb4e8'

/** 地图制图风格标识：古籍舆图 / 极简地形 / 水墨山河 / 战术沙盘 / 星海秘图 / 鲜明政区 */
export const MAP_CARTO_STYLE_IDS = ['parchment', 'topo', 'inkwash', 'tactical', 'starchart', 'atlas'] as const
export type MapCartoStyleId = typeof MAP_CARTO_STYLE_IDS[number]

export interface MapCartoStyle {
  label: string
  desc: string
  palette: readonly string[]
  coastRipple: string
  graticule: string
  borderInk: string
  paperTint: string
  canvasBg: string
  canvasEdge: string
  frameInk: string
  labelInk: string
  labelHalo: string
  serif?: boolean
  gridStyle: 'dash' | 'solid' | 'cross' | 'orbit' | 'dot'
  fillOpacity: number
  borderWidthScale: number
}

/** 地图制图调色板单一真源（6 套强区分风格，禁止在组件内写裸 hex） */
export const MAP_CARTO_STYLES: Record<MapCartoStyleId, MapCartoStyle> = {
  parchment: {
    label: '古籍舆图', desc: '暖羊皮纸与矿物颜料，适合奇幻 / 仙侠志怪',
    palette: ['#b86f3c', '#3d7a6f', '#5d7f46', '#9e4742', '#445e87', '#a87b33', '#5c6b78', '#864e6c', '#3d8272', '#7d5b3e'],
    coastRipple: '#6b8c9c', graticule: '#96794e', borderInk: '#4d3621', paperTint: '#c9a66b',
    canvasBg: '#f0e3c6', canvasEdge: '#d9c298', frameInk: '#5c4125',
    labelInk: '#352414', labelHalo: '#f5ebd6', serif: true, gridStyle: 'dash', fillOpacity: 0.42, borderWidthScale: 1.15,
  },
  topo: {
    label: '极简地形', desc: '清爽海蓝等高线，适合架空 / 轻小说',
    palette: ['#3f7ea6', '#3d9981', '#69944c', '#c98842', '#6f65a8', '#b85c6e', '#3c96a8', '#8f8b42', '#4e6c94', '#a86b4c'],
    coastRipple: '#4c99bd', graticule: '#5b8299', borderInk: '#2f4d61', paperTint: '#a3c9de',
    canvasBg: '#e4f0f5', canvasEdge: '#c5dce8', frameInk: '#3d637a',
    labelInk: '#1b3545', labelHalo: '#f2f8fb', gridStyle: 'solid', fillOpacity: 0.36, borderWidthScale: 1.0,
  },
  inkwash: {
    label: '水墨山河', desc: '宣纸淡墨配石青朱印，适合东方玄幻 / 武侠',
    palette: ['#466378', '#527366', '#7d6b56', '#a83c36', '#3c4f5c', '#69607a', '#5b7054', '#8c6d4d', '#49565e', '#754e56'],
    coastRipple: '#687985', graticule: '#78746c', borderInk: '#2e2b27', paperTint: '#c2bbb0',
    canvasBg: '#efece5', canvasEdge: '#d7d1c5', frameInk: '#3d3932',
    labelInk: '#1f1d1a', labelHalo: '#f6f4ef', serif: true, gridStyle: 'dot', fillOpacity: 0.34, borderWidthScale: 1.25,
  },
  tactical: {
    label: '战术沙盘', desc: '冷钢雷达与精密十字网，适合战争推演 / 末世',
    palette: ['#45ad72', '#4f90d1', '#db9e3d', '#d9574e', '#6f899c', '#7cb342', '#c97e42', '#3aa8a4', '#9575cd', '#b8ad51'],
    coastRipple: '#3b9c87', graticule: '#3eb88a', borderInk: '#5ad1a0', paperTint: '#1f4d3d',
    canvasBg: '#12211d', canvasEdge: '#0b1512', frameInk: '#49b88a',
    labelInk: '#d8f7ea', labelHalo: '#0d1a16', gridStyle: 'cross', fillOpacity: 0.28, borderWidthScale: 1.15,
  },
  starchart: {
    label: '星海秘图', desc: '深空靛蓝与星轨鎏金，适合星际 / 秘境异界',
    palette: ['#5c8cff', '#3ac7cc', '#e3b859', '#9d7dff', '#e36495', '#4db3f0', '#63c987', '#d98862', '#8288d9', '#c299eb'],
    coastRipple: '#4f7de0', graticule: '#d9b566', borderInk: '#8ea4e8', paperTint: '#23356b',
    canvasBg: '#0d152b', canvasEdge: '#070c1a', frameInk: '#d4ae5c',
    labelInk: '#f5e8c6', labelHalo: '#090f20', serif: true, gridStyle: 'orbit', fillOpacity: 0.32, borderWidthScale: 1.1,
  },
  atlas: {
    label: '鲜明政区', desc: '高饱和清晰政区色块，适合多国并立 / 势力版图',
    palette: ['#2d7ef7', '#e04f8d', '#24a87b', '#e69419', '#8257e6', '#e05d3f', '#209ab8', '#73a62e', '#cc4978', '#4c67d9'],
    coastRipple: '#3b82c4', graticule: '#6485a6', borderInk: '#1e354d', paperTint: '#8cb8de',
    canvasBg: '#d9ecfa', canvasEdge: '#b5d6f0', frameInk: '#1e3a5f',
    labelInk: '#142538', labelHalo: '#f4f9fd', gridStyle: 'solid', fillOpacity: 0.5, borderWidthScale: 1.35,
  },
}

/** 情节画布 · 卡片类型语义色 */
export const PLOT_TYPE_COLORS: { foreshadow: string; hook: string; character: string; next: string; beat: string; idea: string } = {
  foreshadow: '#f0a4a4', hook: '#e8b36a', character: '#8fd0c4', next: '#8fb4e8', beat: '#b9a7e8', idea: '#7fd18b',
}

/** 情节画布 · 连线逻辑关系语义色 */
export const PLOT_EDGE_COLORS = { branch: '#e8b36a', loop: '#8fd0c4' } as const

/** 结构节奏面板 · 节拍色板 */
export const BEAT_COLORS = ['#b9a7e8', '#8fb8e8', '#8fd0b0', '#e0c987', '#e0a5a5', '#a5d5e0', '#c9b0d8', '#b8d0a0']

/** 写作目标 · 「实际累计」曲线色 */
export const GOAL_ACTUAL_COLOR = '#34d399'

/** 地图导出主题色 */
export interface MapExportTheme { bg: string; ink: string; inkSoft: string; halo: string; grid: string; border: string; accent: string; panel: string; monoFill: string; barA: string; barB: string; pinFill: string; pinInk: string }

/** 白底打印固定主题 */
export const PRINT_EXPORT_THEME: MapExportTheme = {
  bg: '#ffffff', ink: '#1f2937', inkSoft: '#6b7280', halo: '#ffffff', grid: '#cbd5e1',
  border: '#475569', accent: '#92400e', panel: '#f8fafc', monoFill: '#ffffff',
  barA: '#374151', barB: '#ffffff', pinFill: '#92400e', pinInk: '#ffffff',
}

/** 无法解析当前主题时的回退深色主题 */
export const FALLBACK_THEME_EXPORT_THEME: MapExportTheme = {
  bg: '#101116', ink: '#e4e7ee', inkSoft: '#80889c', halo: '#15120e', grid: '#57534e',
  border: '#948d79', accent: '#e5a93c', panel: '#1b1e26', monoFill: '#ffffff',
  barA: '#e5a93c', barB: '#101116', pinFill: '#e5a93c', pinInk: '#101116',
}

/** 进度打卡分享卡（4.1.4 M4）标志性护眼抹茶绿色板 */
export const SHARE_CARD_MATCHA_PALETTE = {
  bgStart: '#ddebd5',
  bgEnd: '#c9dec0',
  cardBg: 'rgba(252, 254, 250, 0.94)',
  cardBorder: 'rgba(43, 111, 71, 0.18)',
  brand: '#2b6f47',
  date: '#5c7564',
  title: '#182b1e',
  tagBg: 'rgba(43, 111, 71, 0.12)',
  statBg: '#f2f7ef',
  statBorder: 'rgba(43, 111, 71, 0.15)',
  statLabel: '#536d5b',
  statValue: '#1f5b38',
  statUnit: '#4f6d59',
  heat: ['#e4eee0', '#b8dbb0', '#73b87a', '#2b6f47'] as const,
  mottoBg: 'rgba(43, 111, 71, 0.06)',
  mottoText: '#2d4d38',
  mottoFoot: '#6c8574',
} as const
