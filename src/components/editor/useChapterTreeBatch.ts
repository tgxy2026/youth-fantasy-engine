/**
 * 正文编辑左侧章节树 · 批量操作 hook（4.0.2）。
 *
 * 复用 `useBatchSelection`：
 *   · 批量修改章节状态（构思 / 细纲 / 草稿 / 修改 / 完稿 / 已发布）；
 *   · 批量移动至指定分卷（含自由章节卷）；
 *   · 批量移入回收站（可恢复）。
 */
import { useCallback, useMemo, useState } from 'react'
import * as db from '@/lib/db'
import type { Chapter, ChapterStatus, Volume } from '@/lib/types'
import { confirmDialog, showToast } from '@/components/dialogs/dialogs'
import { useBatchSelection } from '@/components/common/useBatchSelection'
import { syncChapterMaster } from '@/lib/outline/chapterMaster'
import { resyncChapterMasterNumbers } from '@/components/editor/novelEditorHelpers'
import { chapterSeqMap } from '@/lib/outline/chapterSeq'

export const CHAPTER_STATUS_OPTIONS: readonly ChapterStatus[] = ['构思', '细纲', '草稿', '修改', '完稿', '已发布']

interface Args {
  projectId: string
  volumes: Volume[]
  chapters: Chapter[]
  visibleChapterIds: string[]
  onReload?: () => Promise<void> | void
}

export function useChapterTreeBatch({ projectId, volumes, chapters, visibleChapterIds, onReload }: Args) {
  const [batchMode, setBatchMode] = useState(false)
  const [busy, setBusy] = useState(false)

  const allIds = useMemo(() => chapters.map(c => c.id), [chapters])
  const sel = useBatchSelection({
    ownerKey: projectId,
    allIds,
    visibleIds: visibleChapterIds,
    enabled: batchMode,
  })

  const toggleBatchMode = useCallback(() => {
    setBatchMode(prev => {
      if (prev) sel.clear()
      return !prev
    })
  }, [sel])

  const exitBatch = useCallback(() => {
    sel.clear()
    setBatchMode(false)
  }, [sel])

  const notifyChanged = useCallback(async () => {
    if (onReload) await onReload()
    window.dispatchEvent(new Event('yfe:volumes-changed'))
  }, [onReload])

  const batchSetStatus = useCallback(async (status: ChapterStatus) => {
    if (busy || sel.selectedCount === 0) return
    const targets = chapters.filter(c => sel.selectedIds.has(c.id))
    if (!targets.length) return
    setBusy(true)
    let okCount = 0
    let failCount = 0
    try {
      const seqs = chapterSeqMap(volumes, chapters)
      for (const ch of targets) {
        try {
          const updatedAt = Date.now()
          await db.patchChapter(ch.id, { status, updatedAt })
          await syncChapterMaster({ ...ch, status, updatedAt }, seqs.get(ch.id) ?? 0)
          okCount++
        } catch { failCount++ }
      }
      await notifyChanged()
      if (failCount > 0) showToast(`已更新 ${okCount} 章状态，${failCount} 章失败`, 'error')
      else showToast(`已将 ${okCount} 章设为「${status}」`, 'success')
    } finally {
      setBusy(false)
    }
  }, [busy, sel, volumes, chapters, notifyChanged])

  const batchMoveToVolume = useCallback(async (targetVolumeId: string) => {
    const vol = volumes.find(v => v.id === targetVolumeId)
    if (!vol || busy || sel.selectedCount === 0) return
    const targets = chapters.filter(c => sel.selectedIds.has(c.id) && c.volumeId !== targetVolumeId)
    if (!targets.length) {
      showToast('所选章节已在该卷中', 'info')
      return
    }
    setBusy(true)
    let okCount = 0
    let failCount = 0
    let nextOrder = chapters.filter(c => c.volumeId === targetVolumeId).reduce((m, c) => Math.max(m, c.order), -1) + 1
    try {
      const movedPatches = new Map<string, { volumeId: string; order: number; updatedAt: number }>()
      for (const ch of targets) {
        try {
          const order = nextOrder++
          const updatedAt = Date.now()
          await db.patchChapter(ch.id, { volumeId: targetVolumeId, order, updatedAt })
          movedPatches.set(ch.id, { volumeId: targetVolumeId, order, updatedAt })
          okCount++
        } catch { failCount++ }
      }
      if (movedPatches.size > 0) {
        const nextChapters = chapters.map(ch => {
          const p = movedPatches.get(ch.id)
          return p ? { ...ch, ...p } : ch
        })
        await resyncChapterMasterNumbers(volumes, nextChapters)
      }
      await notifyChanged()
      if (failCount > 0) showToast(`已移动 ${okCount} 章至「${vol.title}」，${failCount} 章失败`, 'error')
      else {
        showToast(`已将 ${okCount} 章移至「${vol.title}」`, 'success')
        exitBatch()
      }
    } finally {
      setBusy(false)
    }
  }, [volumes, busy, sel, chapters, notifyChanged, exitBatch])

  const batchDelete = useCallback(async () => {
    if (busy || sel.selectedCount === 0) return
    const targets = chapters.filter(c => sel.selectedIds.has(c.id))
    if (!targets.length) return
    const ok = await confirmDialog({
      title: '批量删除章节',
      message: `确定将已选中的 ${targets.length} 章移入回收站？删除后可在「工具 → 回收站」中恢复。`,
      confirmText: `移入回收站 (${targets.length})`,
      danger: true,
    })
    if (!ok) return
    setBusy(true)
    const deleted = new Set<string>()
    let failCount = 0
    try {
      for (const ch of targets) {
        try {
          await db.deleteChapter(ch.id)
          deleted.add(ch.id)
        } catch { failCount++ }
      }
      if (deleted.size > 0) {
        sel.removeIds(deleted)
        await notifyChanged()
      }
      if (failCount > 0) showToast(`已移入回收站 ${deleted.size} 章，${failCount} 章失败（已保留勾选）`, 'error')
      else {
        showToast(`已将 ${deleted.size} 章移入回收站`, 'success')
        exitBatch()
      }
    } finally {
      setBusy(false)
    }
  }, [busy, sel, chapters, notifyChanged, exitBatch])

  return {
    batchMode,
    busy,
    selectedIds: sel.selectedIds,
    selectedCount: sel.selectedCount,
    visibleCount: sel.visibleCount,
    allVisibleSelected: sel.allVisibleSelected,
    toggleBatchMode,
    exitBatch,
    toggle: sel.toggle,
    toggleMany: sel.toggleMany,
    selectAllVisible: sel.selectAllVisible,
    batchSetStatus,
    batchMoveToVolume,
    batchDelete,
  }
}
