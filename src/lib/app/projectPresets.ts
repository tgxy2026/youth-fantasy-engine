/**
 * 三档开书预设与渐进解锁（3.9.0 · Phase C / C1）。
 *
 * 🔴 纯映射：预设只选出「作者想要的功能 id」，最终 features 一律交给 `schema.resolveFeatures()`
 *    解析（自动补必选模块与 STRONG_DEPS / ANY_DEPS），**不新增数据库字段、不改 storeSchema**。
 * 🔴 「完整世界引擎」映射为 `projectType: 'full'`，与既有默认行为逐字一致（全部页签可见）。
 */
import { LOCKED_IDS, resolveFeatures, type VisCtx } from '@/lib/schema'

import { collectionTabsFor } from '@/lib/collection/rules'
import type { CollectionKind, CollectionMeta } from '@/lib/types'

export type PresetId = 'lightweight' | 'standard' | 'full'

export interface ProjectPreset {
  id: PresetId
  name: string
  tagline: string
  description: string
  projectType: 'full' | 'custom'
  /** 预设直接选中的模块（不含 resolveFeatures 自动补入的必选 / 依赖项） */
  selected: string[]
  /** 解析后的完整 features；`full` 恒为空数组（由 projectType 决定全部可见） */
  features: string[]
}

const LIGHTWEIGHT_SELECTED = ['positioning', 'char-main', 'chapter-outline'] as const

const STANDARD_SELECTED = [
  ...LIGHTWEIGHT_SELECTED,
  'worldbase', 'power', 'char-secondary', 'char-bio', 'relations',
  'master', 'volume-outline', 'foreshadow', 'timeline', 'chapter-master',
] as const

function buildPreset(input: Omit<ProjectPreset, 'features'>): ProjectPreset {
  return {
    ...input,
    features: input.projectType === 'custom' ? resolveFeatures(new Set(input.selected)) : [],
  }
}

export const PROJECT_PRESETS: readonly ProjectPreset[] = [
  buildPreset({
    id: 'lightweight',
    name: '轻量码字',
    tagline: '约 12 个核心入口',
    description: '只开作品信息、主要角色与章节细纲，先把正文写起来；需要时再按提示逐步开启。',
    projectType: 'custom',
    selected: [...LIGHTWEIGHT_SELECTED],
  }),
  buildPreset({
    id: 'standard',
    name: '标准网文连载',
    tagline: '推荐 · 设定与大纲够用',
    description: '在轻量基础上补齐世界设定、力量体系、角色关系、全书总纲、分卷大纲、伏笔与时间脉络。',
    projectType: 'custom',
    selected: [...STANDARD_SELECTED],
  }),
  buildPreset({
    id: 'full',
    name: '完整世界引擎',
    tagline: '全部页签',
    description: '与既有完整项目一致：全部 58 个页签可见，适合中长篇与多线世界观。',
    projectType: 'full',
    selected: [],
  }),
] as const

export function presetOf(id: PresetId): ProjectPreset {
  return PROJECT_PRESETS.find(preset => preset.id === id) ?? PROJECT_PRESETS[1]
}

/** 新建项目时传给 `db.createProject` 的形态；`full` 不传 features（与旧行为一致）。 */
export function presetProjectSpec(id: PresetId): { projectType: 'full' | 'custom'; features?: string[] } {
  const preset = presetOf(id)
  return preset.projectType === 'custom'
    ? { projectType: 'custom', features: [...preset.features] }
    : { projectType: 'full' }
}

/** 4.1.0 · 项目形态三选一：普通单部长篇 / 短篇小说合集 / 散文·诗歌合集 */
export type ProjectShape = 'novel' | CollectionKind

export function collectionMetaOf(kind: CollectionKind): CollectionMeta {
  return { version: 1, kind }
}

/**
 * 合集项目传给 `db.createProject` 的形态：
 *   · `projectType` 记 `'custom'`（沿用既有项目中心分组与自定义字段，不引入第三态）；
 *   · `features` 写入合集默认可用的页签清单（可见性仍以 `tabVisible` 的合集规则为准）；
 *   · `collection` 标识合集形态与子类型。
 * 🔴 不进入 `PROJECT_PRESETS`（三档开书预设的口径与测试保持原样）。
 */
export function collectionProjectSpec(kind: CollectionKind): { projectType: 'custom'; features: string[]; collection: CollectionMeta } {
  return { projectType: 'custom', features: collectionTabsFor(kind), collection: collectionMetaOf(kind) }
}

/** 4.1.0 · 项目中心筛选与形态展示：普通长篇按 完整 / 自定义；合集单列一档 */
export type ProjectCatalogFilter = 'all' | 'full' | 'custom' | 'collection'
export type ProjectShapeKey = 'full' | 'custom' | 'short-story' | 'essay'

/** 项目形态展示名（详情页徽标 / 列表分组用） */
export const PROJECT_SHAPE_LABELS: Record<ProjectShapeKey, string> = {
  full: '完整项目',
  custom: '自定义项目',
  'short-story': '短篇小说合集',
  essay: '散文·诗歌合集',
}

/** 合集简称（项目头小徽标 / 列表行角标用） */
export const COLLECTION_SHORT_LABELS: Record<CollectionKind, string> = {
  'short-story': '短篇合集',
  essay: '散文合集',
}

export interface ProjectShapeLike {
  projectType?: 'full' | 'custom'
  collection?: { kind: CollectionKind } | null
}

/** 形态键：合集优先于 projectType；无 collection 走完整 / 自定义 */
export function projectShapeKeyOf(p: ProjectShapeLike): ProjectShapeKey {
  if (p.collection) return p.collection.kind
  return (p.projectType ?? 'full') === 'custom' ? 'custom' : 'full'
}

/** 项目中心「全部 / 完整 / 自定义 / 合集」四档筛选（合集从自定义里独立出来） */
export function matchesProjectCatalogFilter(p: ProjectShapeLike, filter: ProjectCatalogFilter): boolean {
  if (filter === 'all') return true
  if (filter === 'collection') return !!p.collection
  return !p.collection && (p.projectType ?? 'full') === filter
}

export function projectShapeLabelOf(p: ProjectShapeLike): string {
  return PROJECT_SHAPE_LABELS[projectShapeKeyOf(p)]
}

export function collectionShortLabelOf(kind: CollectionKind | null | undefined): string {
  return kind ? COLLECTION_SHORT_LABELS[kind] : ''
}

/** 仅用于测试 / 诊断：合集预设解析结果必须覆盖全部必选模块 */
export function missingLockedOf(preset: ProjectPreset): string[] {
  if (preset.projectType !== 'custom') return []
  return LOCKED_IDS.filter(id => !preset.features.includes(id))
}

// ============ 渐进解锁 ============

export const UPGRADE_MILESTONE_WORDS = 10_000
export const UPGRADE_MILESTONE_CHAPTERS = 3

export interface UpgradeModule {
  id: 'foreshadow' | 'timeline' | 'relations'
  name: string
  reason: string
}

const UPGRADE_MODULES: readonly UpgradeModule[] = [
  { id: 'foreshadow', name: '伏笔追踪', reason: '开始埋线后，集中登记未回收伏笔，避免写到后面忘记收。' },
  { id: 'timeline', name: '时间脉络', reason: '章节变多后，用时间脉络核对事件先后与因果。' },
  { id: 'relations', name: '角色关系', reason: '人物登场变多后，登记两两关系与演变，防止关系失忆。' },
] as const

/**
 * 达到里程碑（≥1 万字或 ≥3 章）且尚未启用的高阶模块。
 * 🔴 只**建议**，不自动改库；调用方需用户点「一键启用」才写回。
 */
export function recommendUpgrades(features: string[], stats: { words: number; chapters: number }): UpgradeModule[] {
  if (stats.words < UPGRADE_MILESTONE_WORDS && stats.chapters < UPGRADE_MILESTONE_CHAPTERS) return []
  return UPGRADE_MODULES.filter(module => !features.includes(module.id))
}

/** 增量合并：只增不减，仍走 resolveFeatures 拉齐依赖。 */
export function mergeFeaturesForUpgrade(current: string[], add: readonly string[]): string[] {
  return resolveFeatures(new Set([...current, ...add]))
}

/** 持久化「暂不提示」的键（本机 uiPrefs，不随项目数据同步）。 */
export function upgradeDismissKey(projectId: string): string {
  return `writing-upgrade-dismissed:${projectId}`
}

/** 当前是否处于「轻量 / 自定义」形态（完整项目无需渐进提示）。 */
export function needsProgressiveUnlock(ctx: VisCtx): boolean {
  return ctx.type === 'custom'
}
