/**
 * 调色板单一真源（2.8.0 · 台账 #045/#046 · 2026-10-04）
 *
 * 🔴 为什么要有这一个文件：颜色此前散在 9 个模块里各写各的 ——
 *   · 改一个语义色要翻 N 个文件，漏一处就出现「同一含义两处不同色」；
 *   · `relationColors.ts` 的注释里已经记着一次真实事故：人物关系图 / 势力关系图**各自**维护
 *     内置色板，导致同一「敌对」在两张图里颜色不同（视觉语言不统一）。
 *
 * 现在图谱（节点 / 边）/ 地图图层 / 情节画布 / 结构节拍 / 写作目标的**全部调色板收口到这里**。
 * 其它模块一律 `import` 取值，不得再写裸色值 —— 由 `tests/structureGates.test.ts` 规则⑨ 守住。
 *
 * ⚠️ 三处**允许**保留裸色值（它们不是在"用色"，而是在"描述一套主题/文档"，详见规则⑨注释）：
 *   · `components/CustomThemeDialog.tsx`（自定义主题预设）
 *   · `lib/theme.ts`（内置主题注册表 + 预览色块）
 *   · `lib/tavern/exportDoc.ts`（导出文档自带的内联 CSS，必须自洽、不随 App 主题）
 *
 * ⚠️ 本模块是**纯常量**：不 import 任何东西（尤其不 import db / React / DOM），
 *    故可被 lib 与 components 任意引用，也能在 Node 单测里直接读。
 * ⚠️ 所有值均为 2.8.0 迁移前的**原值逐字搬运**（观感零变化）——调整色值请先确认是"改设计"而非"搬家"。
 */

/** 关系类型 · 自定义类型扩展色板（20 色，色相均匀分布；与 ink/amber 主题协调）。两张关系图共用 */
export const REL_EXTRA_PALETTE = [
  '#e8918f', '#8fc8a9', '#8fb4e8', '#e8b36a', '#c894e8',
  '#e894c0', '#8fd0d6', '#a9c48f', '#e8a48f', '#9fb0e8',
  '#d6a06a', '#a89fe8', '#7fc9c0', '#c9b48f', '#e88fb4',
  '#8fd0a9', '#b4a3e8', '#e8c98f', '#8fb8a3', '#d68fa8',
]

/** 人物关系图 · 内置 8 类语义色（自定义类型走 `REL_EXTRA_PALETTE` 哈希 + 撞色兜底） */
export const REL_PRESET_COLORS: Record<string, string> = {
  '亲属': '#f0a4a4',
  '师徒': '#8fd0c4',
  '盟友': '#8fb4e8',
  '敌对': '#e57070',
  '竞争': '#e8b36a',
  'CP感情线': '#e894c0',
  '主仆': '#a9a4f0',
  '恩怨': '#e57070',
}

/** 势力关系图 · 内置 5 类语义色 */
export const FACTION_PRESET_COLORS: Record<string, string> = {
  '同盟': '#34d399',
  '敌对': '#fb7185',
  '贸易': '#fbbf24',
  '从属': '#818cf8',
  '中立': '#94a3b8',
}

/**
 * 分组类别色板（节点色 = 阵营 / 类别）。
 * 🔴 与「关系类型」的边色板是两套语义：节点色说「你属于谁」，边色说「你们什么关系」。
 */
export const GROUP_PALETTE = [
  '#4f8ff7', '#e06c9f', '#3fb98f', '#e8a33d', '#9b7ff0', '#e07a5f',
  '#3fa9c9', '#8fb04a', '#d46a8a', '#6f86e0', '#c9913f', '#5fae9b',
]

/** 无分组（不属于任何阵营）时的中性节点色 */
export const GROUP_NEUTRAL = '#8b8680'

/** 地图叠加图层色（伏笔 / 角色 / 时间线） */
export const MAP_LAYER_COLORS: { foreshadow: string; character: string; timeline: string } = {
  foreshadow: '#f0a4a4',
  character: '#8fd0c4',
  timeline: '#e8b36a',
}

/** 地图空间 / 区域取色失败时的兜底色 */
export const MAP_SPACE_FALLBACK = '#8fb4e8'

/** 地图制图风格标识：古籍舆图 / 极简地形 / 水墨山河 / 战术沙盘 / 星海秘图 / 鲜明政区 */
export const MAP_CARTO_STYLE_IDS = ['parchment', 'topo', 'inkwash', 'tactical', 'starchart', 'atlas'] as const
export type MapCartoStyleId = typeof MAP_CARTO_STYLE_IDS[number]

export interface MapCartoStyle {
  label: string
  /** 简短风格描述（用于下拉选单） */
  desc: string
  /** 10 个和谐制图色（顶层取色 + 子级跳色共用） */
  palette: readonly string[]
  /** 海岸浅水波纹色 */
  coastRipple: string
  /** 经纬底纹线色 */
  graticule: string
  /** 国界 / 区域细线色 */
  borderInk: string
  /** 氛围微晕染基色 */
  paperTint: string
}

/** 地图制图调色板单一真源（禁止在组件内写裸 hex） */
export const MAP_CARTO_STYLES: Record<MapCartoStyleId, MapCartoStyle> = {
  parchment: {
    label: '古籍舆图',
    desc: '暖羊皮纸与矿物颜料，适合奇幻 / 仙侠志怪',
    palette: [
      '#c28b5b', '#6d908b', '#78966f', '#b86b64', '#6b7fa3',
      '#b3915a', '#7d8b99', '#9d7588', '#6f9e8e', '#9c7d63',
    ],
    coastRipple: '#7896a8', graticule: '#b89f78', borderInk: '#6b533b', paperTint: '#d6ba8a',
  },
  topo: {
    label: '极简地形',
    desc: '清爽莫兰迪地形色，适合架空 / 轻小说',
    palette: [
      '#6b93b8', '#6ea894', '#8ea672', '#c79a6b', '#8c82b8',
      '#c27e88', '#6aa6b5', '#a89d6b', '#7a8ca8', '#b58872',
    ],
    coastRipple: '#5fa3c7', graticule: '#7a94ab', borderInk: '#4c6278', paperTint: '#7ca2bd',
  },
  inkwash: {
    label: '水墨山河',
    desc: '松烟淡墨配石青朱印，适合东方玄幻 / 武侠',
    palette: [
      '#6f8596', '#7a9186', '#9e8b76', '#b5635c', '#5f7282',
      '#8a8299', '#7e8f75', '#a68a6a', '#6d7880', '#917278',
    ],
    coastRipple: '#788996', graticule: '#8e8a82', borderInk: '#524f4a', paperTint: '#b8b0a2',
  },
  tactical: {
    label: '战术沙盘',
    desc: '冷钢军绿与精密网格，适合战争推演 / 末世',
    palette: [
      '#658c6e', '#6b88a8', '#b38c52', '#a8625b', '#7e8c99',
      '#849963', '#9c7858', '#5b8c8a', '#8e7ca3', '#9e9468',
    ],
    coastRipple: '#5e889e', graticule: '#6fa388', borderInk: '#4a6658', paperTint: '#628575',
  },
  starchart: {
    label: '星海秘图',
    desc: '深空靛蓝与星云鎏金，适合星际 / 秘境异界',
    palette: [
      '#668cff', '#4fb3b8', '#d4a857', '#9b7fe6', '#d46a8e',
      '#5ca8d6', '#78b88e', '#c7856b', '#7b80b8', '#b89ad4',
    ],
    coastRipple: '#5c84d6', graticule: '#7a8fd4', borderInk: '#6a79b5', paperTint: '#596eb8',
  },
  atlas: {
    label: '鲜明政区',
    desc: '高区分度政区色块，适合多国并立 / 势力版图',
    palette: [
      '#4f8ff7', '#e06c9f', '#3fb98f', '#e8a33d', '#9b7ff0',
      '#e07a5f', '#3fa9c9', '#8fb04a', '#d46a8a', '#6f86e0',
    ],
    coastRipple: '#5496d4', graticule: '#7d8fa6', borderInk: '#475569', paperTint: '#6082a8',
  },
}

/** 情节画布 · 卡片类型语义色 */
export const PLOT_TYPE_COLORS: { foreshadow: string; hook: string; character: string; next: string; beat: string; idea: string } = {
  foreshadow: '#f0a4a4',
  hook: '#e8b36a',
  character: '#8fd0c4',
  next: '#8fb4e8',
  beat: '#b9a7e8',
  idea: '#7fd18b',
}

/** 情节画布 · 连线逻辑关系语义色（因果走主题 --graph-edge-label，分支/回环沿用画布柔色系） */
export const PLOT_EDGE_COLORS = {
  branch: '#e8b36a',
  loop: '#8fd0c4',
} as const

/** 结构节奏面板 · 节拍色板（半透明叠在暗底上；与情节画布 beat 卡同族的柔和色） */
export const BEAT_COLORS = ['#b9a7e8', '#8fb8e8', '#8fd0b0', '#e0c987', '#e0a5a5', '#a5d5e0', '#c9b0d8', '#b8d0a0']

/** 写作目标 · 「实际累计」曲线色 */
export const GOAL_ACTUAL_COLOR = '#34d399'
