import { useState, type Dispatch, type SetStateAction } from 'react'
import type { Chapter, Volume } from '@/lib/types'
import * as db from '@/lib/db'
import type { OwnedOperation } from '@/lib/storage/ownedOperation'
import { showToast } from '@/components/dialogs/dialogs'
import { isFreeVolume, realVolumes } from '@/lib/outline/freeVolume'
import {
  reorderVolumes, reorderChapters, moveChapterToVolume, resyncChapterMasterNumbers,
} from '@/components/editor/novelEditorHelpers'
import { createEditorKeyboardReorder } from '@/components/editor/editorKeyboardReorder'

export type DragKind = 'vol' | 'ch' | null
export type DragOverKey = { kind: 'vol' | 'ch'; id: string; pos: 'before' | 'after' } | null

interface Opts {
  volumes: Volume[]
  chapters: Chapter[]
  setVolumes: Dispatch<SetStateAction<Volume[]>>
  setChapters: Dispatch<SetStateAction<Chapter[]>>
  saveChapterWithAi: (ch: Chapter) => Promise<void>
  storageOwner: OwnedOperation
}

/** 卷/章拖拽重排与 Alt+↑/↓ 键盘排序 */
export function useEditorDragDrop({
  volumes, chapters, setVolumes, setChapters, saveChapterWithAi, storageOwner,
}: Opts) {
  const [dragKind, setDragKind] = useState<DragKind>(null)
  const [dragId, setDragId] = useState<string | null>(null)
  const [overKey, setOverKey] = useState<DragOverKey>(null)

  const resetDrag = () => { setDragKind(null); setDragId(null); setOverKey(null) }

  const handleDrop = async () => {
    if (!dragKind || !dragId || !overKey) { resetDrag(); return }
    let dirty = false
    try {
      if (dragKind === 'vol' && overKey.kind === 'vol') {
        const next = [
          ...volumes.filter(v => isFreeVolume(v)),
          ...reorderVolumes(realVolumes(volumes), dragId, overKey.id, overKey.pos),
        ]
        dirty = next.some(v => v.order !== (volumes.find(x => x.id === v.id)?.order ?? -1))
        setVolumes(next)
        if (dirty) {
          await Promise.all(next.map(v => db.saveVolume(v, storageOwner)))
          await resyncChapterMasterNumbers(next, chapters, storageOwner)
        }
      } else if (dragKind === 'ch') {
        const ch = chapters.find(c => c.id === dragId)
        if (!ch) { resetDrag(); return }
        let nextChapters: Chapter[] = chapters
        if (overKey.kind === 'ch') {
          const overCh = chapters.find(c => c.id === overKey.id)
          if (!overCh) { resetDrag(); return }
          if (overCh.volumeId === ch.volumeId) {
            const reordered = reorderChapters(chapters.filter(c => c.volumeId === ch.volumeId), dragId, overKey.id, overKey.pos)
            nextChapters = chapters.map(c => { const r = reordered.find(x => x.id === c.id); return r ? r : c })
          } else {
            const moved = moveChapterToVolume(ch, overCh.volumeId, chapters.filter(c => c.volumeId === overCh.volumeId), overKey.id, overKey.pos)
            const srcChs = chapters.filter(c => c.volumeId === ch.volumeId && c.id !== ch.id).sort((a, b) => a.order - b.order).map((c, i) => ({ ...c, order: i }))
            nextChapters = chapters.map(c => { const m = moved.find(x => x.id === c.id); if (m) return m; const s = srcChs.find(x => x.id === c.id); if (s) return s; return c })
          }
        } else {
          const moved = moveChapterToVolume(ch, overKey.id, chapters.filter(c => c.volumeId === overKey.id), null, 'after')
          if (ch.volumeId === overKey.id) {
            nextChapters = chapters.map(c => { const m = moved.find(x => x.id === c.id); return m ? m : c })
          } else {
            const srcChs = chapters.filter(c => c.volumeId === ch.volumeId && c.id !== ch.id).sort((a, b) => a.order - b.order).map((c, i) => ({ ...c, order: i }))
            nextChapters = chapters.map(c => { const m = moved.find(x => x.id === c.id); if (m) return m; const s = srcChs.find(x => x.id === c.id); if (s) return s; return c })
          }
        }
        setChapters(nextChapters)
        const changed = nextChapters.filter((c, i) => c.order !== chapters[i].order || c.volumeId !== chapters[i].volumeId)
        dirty = changed.length > 0
        if (dirty) {
          await Promise.all(changed.map(c => saveChapterWithAi(c)))
          await resyncChapterMasterNumbers(volumes, nextChapters, storageOwner)
        }
      }
      if (dirty) showToast('排序已保存', 'success')
    } catch (err) {
      console.error('拖拽排序失败', err)
      showToast('排序失败：' + (err instanceof Error ? err.message : String(err)), 'error')
    }
    resetDrag()
  }

  const { moveByKeyboard } = createEditorKeyboardReorder({ volumes, chapters, setVolumes, setChapters, saveChapter: saveChapterWithAi, owner: storageOwner })

  return {
    dragKind, setDragKind,
    dragId, setDragId,
    overKey, setOverKey,
    resetDrag, handleDrop, moveByKeyboard,
  }
}
