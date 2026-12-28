// ============ 中长篇分卷分组（卷组）状态与操作 · 4.1.6 ============
// 仅在非合集中长篇项目（enabled=true）启用；短篇/散文合集零读写、零影响。
import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import type { Chapter, Volume, VolumeGroup } from '@/lib/types'
import type { OwnedOperation } from '@/lib/storage/ownedOperation'
import * as db from '@/lib/db'
import { uid } from '@/lib/app/id'
import { readSetPref, writeSetPref } from '@/lib/settings/uiPrefs'
import { confirmDialog, showToast } from '@/components/dialogs/dialogs'
import { saveFailureMessage } from '@/lib/app/saveFailureHint'
import { resyncChapterMasterNumbers } from '@/components/editor/novelEditorHelpers'
import {
  nextVolumeGroupOrder,
  normalizeVolumeGroups,
  planDissolveVolumeGroup,
  planMoveVolumeToGroup,
  planReorderVolumeGroup,
} from '@/lib/outline/volumeGroups'

interface Opts {
  enabled: boolean
  projectId: string
  volumes: Volume[]
  chapters: Chapter[]
  setVolumes: Dispatch<SetStateAction<Volume[]>>
  storageOwner: OwnedOperation
}

export function useVolumeGroups({
  enabled, projectId, volumes, chapters, setVolumes, storageOwner,
}: Opts) {
  const [volumeGroups, setVolumeGroups] = useState<VolumeGroup[]>([])
  const collapsedKey = `editor-volgroup-collapsed:${projectId}`
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(() => new Set(readSetPref(collapsedKey) ?? []))
  const groupsRef = useRef<VolumeGroup[]>(volumeGroups)
  groupsRef.current = volumeGroups
  const volumesRef = useRef<Volume[]>(volumes)
  volumesRef.current = volumes
  const chaptersRef = useRef<Chapter[]>(chapters)
  chaptersRef.current = chapters

  // 切项目时重新读折叠偏好（默认全展开，只存已折叠 ID）
  useEffect(() => {
    setCollapsedGroups(new Set(readSetPref(collapsedKey) ?? []))
  }, [collapsedKey])

  // 加载项目级卷组定义（仅非合集中长篇）
  useEffect(() => {
    if (!enabled || !projectId) {
      setVolumeGroups([])
      return
    }
    let alive = true
    void db.getProject(projectId).then(proj => {
      if (!alive) return
      setVolumeGroups(normalizeVolumeGroups(proj?.volumeGroups))
    })
    return () => { alive = false }
  }, [enabled, projectId])

  const persistCollapsed = useCallback((next: Set<string>) => {
    writeSetPref(collapsedKey, next)
  }, [collapsedKey])

  const toggleGroupCollapsed = useCallback((groupId: string) => {
    setCollapsedGroups(prev => {
      const next = new Set(prev)
      if (next.has(groupId)) next.delete(groupId)
      else next.add(groupId)
      persistCollapsed(next)
      return next
    })
  }, [persistCollapsed])

  const expandGroup = useCallback((groupId: string) => {
    setCollapsedGroups(prev => {
      if (!prev.has(groupId)) return prev
      const next = new Set(prev)
      next.delete(groupId)
      persistCollapsed(next)
      return next
    })
  }, [persistCollapsed])

  const revealVolumeGroup = useCallback((volumeId: string) => {
    if (!enabled) return
    const vol = volumesRef.current.find(v => v.id === volumeId)
    if (!vol?.groupId) return
    expandGroup(vol.groupId)
  }, [enabled, expandGroup])

  const saveGroups = useCallback(async (nextGroups: VolumeGroup[]) => {
    storageOwner.assertCurrent()
    await db.updateProject({ id: projectId, volumeGroups: nextGroups })
    groupsRef.current = nextGroups
    setVolumeGroups(nextGroups)
  }, [projectId, storageOwner])

  const addVolumeGroup = useCallback(async (rawTitle: string): Promise<VolumeGroup | null> => {
    const title = rawTitle.trim()
    if (!enabled || !title) return null
    const cur = groupsRef.current
    const g: VolumeGroup = { id: `vg-${uid()}`, title, order: nextVolumeGroupOrder(cur) }
    const next = [...cur, g]
    await saveGroups(next)
    expandGroup(g.id)
    showToast(`已新建卷组「${title}」`, 'success')
    return g
  }, [enabled, saveGroups, expandGroup])

  const renameVolumeGroup = useCallback(async (group: VolumeGroup, rawTitle: string) => {
    const title = rawTitle.trim()
    if (!enabled || !title || title === group.title) return
    const next = groupsRef.current.map(g => (g.id === group.id ? { ...g, title } : g))
    await saveGroups(next)
    showToast(`卷组已改名为「${title}」`, 'success')
  }, [enabled, saveGroups])

  const moveVolumeToGroup = useCallback(async (volumeId: string, targetGroupId: string | null) => {
    if (!enabled) return
    const curVols = volumesRef.current
    const curGroups = groupsRef.current
    const plan = planMoveVolumeToGroup(curVols, curGroups, volumeId, targetGroupId)
    if (plan.dirtyVolumes.length === 0) return
    try {
      storageOwner.assertCurrent()
      setVolumes(plan.nextVolumes)
      await Promise.all(plan.dirtyVolumes.map(v => db.saveVolume(v, storageOwner)))
      if (plan.orderChanged) {
        await resyncChapterMasterNumbers(plan.nextVolumes, chaptersRef.current, storageOwner)
      }
      window.dispatchEvent(new Event('yfe:volumes-changed'))
      if (targetGroupId) {
        expandGroup(targetGroupId)
        const gName = curGroups.find(g => g.id === targetGroupId)?.title ?? '卷组'
        showToast(
          plan.orderChanged ? `已移入卷组「${gName}」（章节序号已同步）` : `已移入卷组「${gName}」`,
          'success',
        )
      } else {
        showToast(plan.orderChanged ? '已移出卷组（章节序号已同步）' : '已移出卷组', 'success')
      }
    } catch (e) {
      setVolumes(curVols)
      showToast(saveFailureMessage('移动卷组失败：', e), 'error')
    }
  }, [enabled, setVolumes, storageOwner, expandGroup])

  const addVolumeGroupWithVolume = useCallback(async (rawTitle: string, volumeId: string) => {
    const title = rawTitle.trim()
    if (!enabled || !title) return
    const cur = groupsRef.current
    const g: VolumeGroup = { id: `vg-${uid()}`, title, order: nextVolumeGroupOrder(cur) }
    const nextGroups = [...cur, g]
    await saveGroups(nextGroups)
    expandGroup(g.id)
    const curVols = volumesRef.current
    const plan = planMoveVolumeToGroup(curVols, nextGroups, volumeId, g.id)
    if (plan.dirtyVolumes.length > 0) {
      storageOwner.assertCurrent()
      setVolumes(plan.nextVolumes)
      await Promise.all(plan.dirtyVolumes.map(v => db.saveVolume(v, storageOwner)))
      if (plan.orderChanged) {
        await resyncChapterMasterNumbers(plan.nextVolumes, chaptersRef.current, storageOwner)
      }
      window.dispatchEvent(new Event('yfe:volumes-changed'))
    }
    const volTitle = curVols.find(v => v.id === volumeId)?.title ?? '分卷'
    showToast(
      plan.orderChanged
        ? `已新建卷组「${title}」并移入「${volTitle}」（章节序号已同步）`
        : `已新建卷组「${title}」并移入「${volTitle}」`,
      'success',
    )
  }, [enabled, saveGroups, expandGroup, setVolumes, storageOwner])

  const dissolveVolumeGroup = useCallback(async (group: VolumeGroup) => {
    if (!enabled) return
    const memberCount = volumesRef.current.filter(v => v.groupId === group.id).length
    const ok = await confirmDialog({
      title: '解散卷组',
      message: memberCount > 0
        ? `解散卷组「${group.title}」？其中的 ${memberCount} 卷及其章节都会保留在顶层，不会删除任何内容，卷序与章节序号也不变。`
        : `移除空卷组「${group.title}」？`,
      danger: false,
    })
    if (!ok) return
    try {
      const plan = planDissolveVolumeGroup(volumesRef.current, groupsRef.current, group.id)
      storageOwner.assertCurrent()
      if (plan.dirtyVolumes.length > 0) {
        const dirtyMap = new Map(plan.dirtyVolumes.map(v => [v.id, v]))
        setVolumes(prev => prev.map(v => dirtyMap.get(v.id) ?? v))
        await Promise.all(plan.dirtyVolumes.map(v => db.saveVolume(v, storageOwner)))
      }
      await saveGroups(plan.nextGroups)
      setCollapsedGroups(prev => {
        if (!prev.has(group.id)) return prev
        const next = new Set(prev)
        next.delete(group.id)
        persistCollapsed(next)
        return next
      })
      showToast(`已解散卷组「${group.title}」`, 'success')
    } catch (e) {
      showToast(saveFailureMessage('解散卷组失败：', e), 'error')
    }
  }, [enabled, setVolumes, storageOwner, saveGroups, persistCollapsed])

  const reorderGroupBlock = useCallback(async (
    dragGroupId: string,
    targetKind: 'group' | 'vol',
    targetId: string,
    pos: 'before' | 'after',
  ): Promise<boolean> => {
    if (!enabled) return false
    const curVols = volumesRef.current
    const curGroups = groupsRef.current
    const plan = planReorderVolumeGroup(curVols, curGroups, dragGroupId, targetKind, targetId, pos)
    if (!plan.groupsChanged && plan.dirtyVolumes.length === 0) return false
    storageOwner.assertCurrent()
    setVolumes(plan.nextVolumes)
    setVolumeGroups(plan.nextGroups)
    if (plan.dirtyVolumes.length > 0) {
      await Promise.all(plan.dirtyVolumes.map(v => db.saveVolume(v, storageOwner)))
    }
    if (plan.groupsChanged) {
      await db.updateProject({ id: projectId, volumeGroups: plan.nextGroups })
    }
    if (plan.orderChanged) {
      await resyncChapterMasterNumbers(plan.nextVolumes, chaptersRef.current, storageOwner)
    }
    window.dispatchEvent(new Event('yfe:volumes-changed'))
    return true
  }, [enabled, projectId, setVolumes, storageOwner])

  return {
    volumeGroups,
    collapsedGroups,
    toggleGroupCollapsed,
    expandGroup,
    revealVolumeGroup,
    addVolumeGroup,
    renameVolumeGroup,
    dissolveVolumeGroup,
    moveVolumeToGroup,
    addVolumeGroupWithVolume,
    reorderGroupBlock,
  }
}
