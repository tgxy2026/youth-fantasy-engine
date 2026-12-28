// ============ 项目中心书架自定义分组（工作区全局偏好） · 4.1.6 (M9) ============
// 存储作用域：仅存本机工作区全局 `yfe-ui:project-hub-groups`（空组与排序），
// 各项目自身携带可选 `Project.hubGroup?: string`（绝不使用项目级 `db.getSetting`）。
import { readSetPref, writeSetPref } from '@/lib/settings/uiPrefs'
import type { Project } from '@/lib/types'

export const PROJECT_HUB_GROUPS_PREF_KEY = 'project-hub-groups'

export function readHubGroupNames(): string[] {
  return (readSetPref(PROJECT_HUB_GROUPS_PREF_KEY) ?? []).map(s => s.trim()).filter(Boolean)
}

export function writeHubGroupNames(groups: readonly string[]): void {
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of groups) {
    const t = raw.trim()
    if (!t || seen.has(t)) continue
    seen.add(t)
    out.push(t)
  }
  writeSetPref(PROJECT_HUB_GROUPS_PREF_KEY, out)
}

/** 汇总所有可见分组名：保留全局已建顺序，并合并项目上携带但未在全局列表的分组 */
export function collectHubGroups(saved: readonly string[], projects: readonly Project[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of saved) {
    const t = raw.trim()
    if (!t || seen.has(t)) continue
    seen.add(t)
    out.push(t)
  }
  for (const p of projects) {
    const t = (p.hubGroup ?? '').trim()
    if (!t || seen.has(t)) continue
    seen.add(t)
    out.push(t)
  }
  return out
}

export function matchesHubGroupFilter(p: Project, activeGroup: string): boolean {
  if (activeGroup === 'all') return true
  const g = (p.hubGroup ?? '').trim()
  if (activeGroup === '__ungrouped__') return !g
  return g === activeGroup
}
