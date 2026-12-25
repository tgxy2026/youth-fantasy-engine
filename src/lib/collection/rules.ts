/**
 * 合集项目的页签可见性规则（4.1.0）。
 *
 * 🔴 单一真源：`schema.ts` 的 `tabVisible` 只调用这里，别在组件里再写一份集合判断。
 * 🔴 普通项目（collection 缺省）**不走这里** —— 现有 `FEATURE_TIER` / `projectType` 判定零改动。
 * 🔴 合集只保留两类页签：
 *   ① 既有基础功能页签（当前 `LOCKED_IDS` 的「正文编辑 / 写作面板 / 社区 / 模型设置 / 后台任务 / 使用指南 /
 *      灵感启发 / 素材资料 / 检查工具 / 关于打赏」）—— 两形合集都保留；
 *   ② 短篇小说合集额外开放「按篇绑定」的设定页签（角色卡 / 人物关系 / 世界构建表格 / 章节细纲 / 篇目台账）。
 *      散文·诗歌合集不显示任何设定/关系/大纲页签。
 * 🔴 表单类设定（作品信息 / 世界设定 / 力量体系 / 全书总纲 / 写作规范 / 制度四页）与重型模块
 *    （酒馆 / 跑团 / 创意写作 / 拆书 / 世界引擎 / 地图 / 情节推演 / 角色小传）合集一律不显示。
 */
import type { CollectionKind } from '@/lib/types'

/** 两种合集都保留的基础功能页签（与 `LOCKED_IDS` 一致；含 editor 与 community） */
export const COLLECTION_BASE_TABS: readonly string[] = [
  'editor', 'dashboard', 'model-settings', 'task-center', 'guide', 'about',
  'inspire-tools', 'material-library', 'check-tools', 'community',
]

/** 短篇小说合集开放、且每条数据必须绑定篇目的设定页签 */
export const COLLECTION_STORY_TABS: readonly string[] = [
  'chapter-master', 'chapter-outline',
  'char-main', 'char-secondary', 'char-npc', 'relations',
  'nations', 'faction-rels', 'geography', 'races', 'items', 'history', 'terms', 'misc-settings',
]

const BASE_SET = new Set(COLLECTION_BASE_TABS)
const STORY_SET = new Set([...COLLECTION_BASE_TABS, ...COLLECTION_STORY_TABS])

export function collectionAllowsTab(tabId: string, kind: CollectionKind): boolean {
  if (kind === 'essay') return BASE_SET.has(tabId)
  return STORY_SET.has(tabId)
}

/** 合集项目是否启用「按篇绑定」的设定数据（只有短篇小说合集有） */
export function collectionHasPieceSettings(kind?: CollectionKind | null): boolean {
  return kind === 'short-story'
}

/** 合集页签默认 features（写入 Project.features 供既有功能清单/项目卡片展示；可见性仍以本规则为准） */
export function collectionTabsFor(kind: CollectionKind): string[] {
  return kind === 'essay' ? [...COLLECTION_BASE_TABS] : [...STORY_SET]
}
