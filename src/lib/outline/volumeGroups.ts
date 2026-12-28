// ============ 中长篇分卷分组（卷组）纯函数 · 4.1.6 ============
//
// 设计原则：
//   · 单层虚拟容器：仅在正文编辑章节树增加一层可折叠「卷组」节点，底层仍保持 项目 → 卷 → 章 扁平结构；
//   · 零重映射：组内局部 ID 存于 Project.volumeGroups[]，卷通过 Volume.groupId 引用；
//     导入导出 / 备份恢复透传对象字段即可完整往返，不依赖 volumeId 映射；
//   · 方案 A（连续块不变量）+ 容错渲染：
//     - 经 UI 移入/移出/新建/重排时，保持同组真卷在 Volume.order 上物理连续，确保「所见即叙事序」，
//       导出、章号、阅读器、AI 前文零改动即保持一致；
//     - 若云同步/旧数据导致同组卷交错，buildVolumeTreeEntries 仍安全收拢到首次出现位置，不丢卷不重头；
//   · 自由卷（isFree）恒排最前，永不进入任何卷组；解散卷组只清 groupId，绝不删除卷或章节。

import type { Volume, VolumeGroup } from '@/lib/types'
import { isFreeVolume, realVolumes } from '@/lib/outline/freeVolume'

export type VolumeTreeEntry =
  | { kind: 'vol'; key: string; volume: Volume }
  | { kind: 'group'; key: string; group: VolumeGroup; volumes: Volume[] }

/** 规范化卷组列表：过滤非法项、按 order 排序并重编 0..n-1 */
export function normalizeVolumeGroups(groups: readonly VolumeGroup[] | undefined): VolumeGroup[] {
  if (!Array.isArray(groups) || groups.length === 0) return []
  const seen = new Set<string>()
  const valid: VolumeGroup[] = []
  for (const g of groups) {
    if (!g || typeof g.id !== 'string' || !g.id.trim() || typeof g.title !== 'string') continue
    if (seen.has(g.id)) continue
    seen.add(g.id)
    valid.push({ id: g.id, title: g.title.trim() || '未命名卷组', order: Number.isFinite(g.order) ? g.order : 0 })
  }
  valid.sort((a, b) => a.order - b.order)
  return valid.map((g, i) => ({ ...g, order: i }))
}

export function nextVolumeGroupOrder(groups: readonly VolumeGroup[]): number {
  return groups.reduce((max, g) => (g.order > max ? g.order : max), -1) + 1
}

export function nextVolumeGroupTitle(groups: readonly VolumeGroup[]): string {
  const used = new Set(groups.map(g => g.title))
  let n = groups.length + 1
  while (used.has(`卷组 ${n}`)) n++
  return `卷组 ${n}`
}

/** 校验某卷的 groupId 是否指向现存卷组（自由卷与悬空 groupId 一律返回 null） */
export function validGroupIdOfVolume(vol: Volume, groups: readonly VolumeGroup[]): string | null {
  if (isFreeVolume(vol) || !vol.groupId) return null
  return groups.some(g => g.id === vol.groupId) ? vol.groupId : null
}

/** 构造章节树渲染条目：自由卷恒最前，其余按叙事序收拢；空卷组排在最后以便拖入/新建 */
export function buildVolumeTreeEntries(
  volumes: readonly Volume[],
  rawGroups: readonly VolumeGroup[] | undefined,
): VolumeTreeEntry[] {
  const groups = normalizeVolumeGroups(rawGroups)
  const groupById = new Map(groups.map(g => [g.id, g]))
  const frees = volumes.filter(v => isFreeVolume(v)).sort((a, b) => a.order - b.order)
  const reals = realVolumes([...volumes])

  const membersByGroup = new Map<string, Volume[]>()
  for (const v of reals) {
    if (v.groupId && groupById.has(v.groupId)) {
      const list = membersByGroup.get(v.groupId)
      if (list) list.push(v)
      else membersByGroup.set(v.groupId, [v])
    }
  }

  const entries: VolumeTreeEntry[] = []
  for (const v of frees) entries.push({ kind: 'vol', key: `vol:${v.id}`, volume: v })

  const emittedGroups = new Set<string>()
  for (const v of reals) {
    if (v.groupId && groupById.has(v.groupId)) {
      if (emittedGroups.has(v.groupId)) continue
      emittedGroups.add(v.groupId)
      const g = groupById.get(v.groupId)!
      entries.push({ kind: 'group', key: `group:${g.id}`, group: g, volumes: membersByGroup.get(g.id) ?? [] })
    } else {
      entries.push({ kind: 'vol', key: `vol:${v.id}`, volume: v })
    }
  }

  for (const g of groups) {
    if (!emittedGroups.has(g.id)) {
      entries.push({ kind: 'group', key: `group:${g.id}`, group: g, volumes: [] })
    }
  }
  return entries
}

/** 给卷设置或清除 groupId，保持对象干净（不残留 groupId: undefined） */
function withGroupId(vol: Volume, groupId: string | null): Volume {
  if (!groupId) {
    if (vol.groupId === undefined) return vol
    const next: Volume = { ...vol }
    delete next.groupId
    return next
  }
  if (vol.groupId === groupId) return vol
  return { ...vol, groupId }
}

/** 按「真卷新顺序」重编 order 并收集变更卷（自由卷原样保留在最前） */
function finalizeVolumes(
  allVolumes: readonly Volume[],
  orderedReals: readonly Volume[],
): { nextVolumes: Volume[]; dirtyVolumes: Volume[]; orderChanged: boolean } {
  const frees = allVolumes.filter(v => isFreeVolume(v))
  const prevById = new Map(allVolumes.map(v => [v.id, v]))
  const renumbered = orderedReals.map((v, i) => (v.order === i ? v : { ...v, order: i }))
  const dirtyVolumes: Volume[] = []
  let orderChanged = false
  for (const v of renumbered) {
    const prev = prevById.get(v.id)
    if (!prev) { dirtyVolumes.push(v); orderChanged = true; continue }
    const oChanged = prev.order !== v.order
    const gChanged = (prev.groupId ?? null) !== (v.groupId ?? null)
    if (oChanged) orderChanged = true
    if (oChanged || gChanged) dirtyVolumes.push(v)
  }
  return { nextVolumes: [...frees, ...renumbered], dirtyVolumes, orderChanged }
}

/**
 * 方案 A：将某真卷移入指定卷组（targetGroupId != null）或移出卷组（null）。
 * · 移入非空卷组：插到该组最后一个成员之后，保持同组物理连续；
 * · 移出卷组：放到原组剩余成员之后，避免把原组劈成两半；
 * · 自由卷与无效 targetGroupId 直接返回无改动。
 */
export function planMoveVolumeToGroup(
  volumes: readonly Volume[],
  groups: readonly VolumeGroup[],
  volumeId: string,
  targetGroupId: string | null,
): { nextVolumes: Volume[]; dirtyVolumes: Volume[]; orderChanged: boolean } {
  const normGroups = normalizeVolumeGroups(groups)
  const reals = realVolumes([...volumes])
  const idx = reals.findIndex(v => v.id === volumeId)
  if (idx < 0) return { nextVolumes: [...volumes], dirtyVolumes: [], orderChanged: false }
  if (targetGroupId !== null && !normGroups.some(g => g.id === targetGroupId)) {
    return { nextVolumes: [...volumes], dirtyVolumes: [], orderChanged: false }
  }

  const target = reals[idx]
  const curGroupId = validGroupIdOfVolume(target, normGroups)
  if (curGroupId === targetGroupId) {
    return { nextVolumes: [...volumes], dirtyVolumes: [], orderChanged: false }
  }

  const updated = withGroupId(target, targetGroupId)
  const rest = reals.filter(v => v.id !== volumeId)
  let insertAt = idx

  if (targetGroupId !== null) {
    let lastInTarget = -1
    for (let i = 0; i < rest.length; i++) {
      if (rest[i].groupId === targetGroupId) lastInTarget = i
    }
    if (lastInTarget >= 0) insertAt = lastInTarget + 1
  } else if (curGroupId !== null) {
    let lastInOld = -1
    for (let i = 0; i < rest.length; i++) {
      if (rest[i].groupId === curGroupId) lastInOld = i
    }
    if (lastInOld >= 0) insertAt = lastInOld + 1
  }

  const ordered = [...rest]
  ordered.splice(Math.max(0, Math.min(insertAt, ordered.length)), 0, updated)
  return finalizeVolumes(volumes, ordered)
}

/** 在指定卷组内「新增一卷」时，算出其连续插入位置及受影响的既有卷 */
export function planInsertVolumeInGroup(
  volumes: readonly Volume[],
  groups: readonly VolumeGroup[],
  targetGroupId: string,
): { insertOrder: number; shiftedVolumes: Volume[] } {
  const normGroups = normalizeVolumeGroups(groups)
  const reals = realVolumes([...volumes])
  if (!normGroups.some(g => g.id === targetGroupId)) {
    const maxOrder = reals.reduce((m, v) => (v.order > m ? v.order : m), -1)
    return { insertOrder: maxOrder + 1, shiftedVolumes: [] }
  }
  let lastInGroup = -1
  for (let i = 0; i < reals.length; i++) {
    if (reals[i].groupId === targetGroupId) lastInGroup = i
  }
  if (lastInGroup < 0 || lastInGroup === reals.length - 1) {
    const maxOrder = reals.reduce((m, v) => (v.order > m ? v.order : m), -1)
    return { insertOrder: maxOrder + 1, shiftedVolumes: [] }
  }
  // 统一重编前/后段真卷 order，避免既有卷 order 存在空洞时发生撞号
  const shiftedVolumes: Volume[] = []
  for (let i = 0; i < reals.length; i++) {
    const nextOrder = i <= lastInGroup ? i : i + 1
    if (reals[i].order !== nextOrder) shiftedVolumes.push({ ...reals[i], order: nextOrder })
  }
  return { insertOrder: lastInGroup + 1, shiftedVolumes }
}

/** 拖拽真卷落到另一真卷时：自动继承目标卷的 groupId（实现「拖进组内/拖出到未分组」所见即所得） */
export function syncDraggedVolumeGroup(
  orderedReals: readonly Volume[],
  groups: readonly VolumeGroup[],
  dragId: string,
  targetId: string,
): Volume[] {
  const target = orderedReals.find(v => v.id === targetId)
  if (!target || dragId === targetId) return [...orderedReals]
  const targetGroupId = validGroupIdOfVolume(target, groups)
  return orderedReals.map(v => (v.id === dragId ? withGroupId(v, targetGroupId) : v))
}

/**
 * 整组重排：将一个卷组块（及其全部成员卷）移动到另一块（卷组或未分组真卷）之前/之后。
 * 同步重编 Volume.order 与 VolumeGroup.order。
 */
export function planReorderVolumeGroup(
  volumes: readonly Volume[],
  groups: readonly VolumeGroup[],
  dragGroupId: string,
  targetKind: 'group' | 'vol',
  targetId: string,
  pos: 'before' | 'after',
): { nextVolumes: Volume[]; nextGroups: VolumeGroup[]; dirtyVolumes: Volume[]; groupsChanged: boolean; orderChanged: boolean } {
  const normGroups = normalizeVolumeGroups(groups)
  if (!normGroups.some(g => g.id === dragGroupId)) {
    return { nextVolumes: [...volumes], nextGroups: normGroups, dirtyVolumes: [], groupsChanged: false, orderChanged: false }
  }
  if (targetKind === 'group' && targetId === dragGroupId) {
    return { nextVolumes: [...volumes], nextGroups: normGroups, dirtyVolumes: [], groupsChanged: false, orderChanged: false }
  }

  const entries = buildVolumeTreeEntries(volumes, normGroups).filter(e => !(e.kind === 'vol' && isFreeVolume(e.volume)))
  const fromIdx = entries.findIndex(e => e.kind === 'group' && e.group.id === dragGroupId)
  if (fromIdx < 0) {
    return { nextVolumes: [...volumes], nextGroups: normGroups, dirtyVolumes: [], groupsChanged: false, orderChanged: false }
  }
  const [moved] = entries.splice(fromIdx, 1)
  let toIdx = entries.findIndex(e => (targetKind === 'group' ? e.kind === 'group' && e.group.id === targetId : e.kind === 'vol' && e.volume.id === targetId))
  if (toIdx < 0) {
    return { nextVolumes: [...volumes], nextGroups: normGroups, dirtyVolumes: [], groupsChanged: false, orderChanged: false }
  }
  if (pos === 'after') toIdx++
  entries.splice(toIdx, 0, moved)

  const orderedReals: Volume[] = []
  const nextGroupIds: string[] = []
  for (const e of entries) {
    if (e.kind === 'vol') orderedReals.push(e.volume)
    else {
      nextGroupIds.push(e.group.id)
      for (const v of e.volumes) orderedReals.push(v)
    }
  }
  const groupById = new Map(normGroups.map(g => [g.id, g]))
  const nextGroups = nextGroupIds.map((id, i) => ({ ...groupById.get(id)!, order: i }))
  const groupsChanged = nextGroups.some((g, i) => normGroups[i]?.id !== g.id || normGroups[i]?.order !== g.order)
  const fin = finalizeVolumes(volumes, orderedReals)
  return { ...fin, nextGroups, groupsChanged }
}

/** 解散卷组：只移除组定义并清除成员卷的 groupId，绝不动 Volume.order、绝不删卷删章 */
export function planDissolveVolumeGroup(
  volumes: readonly Volume[],
  groups: readonly VolumeGroup[],
  groupId: string,
): { nextGroups: VolumeGroup[]; dirtyVolumes: Volume[] } {
  const nextGroups = normalizeVolumeGroups(groups)
    .filter(g => g.id !== groupId)
    .map((g, i) => ({ ...g, order: i }))
  const dirtyVolumes = volumes
    .filter(v => !isFreeVolume(v) && v.groupId === groupId)
    .map(v => withGroupId(v, null))
  return { nextGroups, dirtyVolumes }
}
