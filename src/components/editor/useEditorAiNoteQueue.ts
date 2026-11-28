import { useCallback, useRef } from 'react'
import type { Chapter } from '@/lib/types'
import * as db from '@/lib/db'
import type { OwnedOperation } from '@/lib/storage/ownedOperation'
import { foldPendingAi, type AiSourceKind, type PendingAiNote } from '@/lib/ai/aiAssist'
import { autoIndexChapter, chapterFingerprint } from '@/lib/semantic/indexer'

/** 编辑器章节保存串行队列、AI 产出字数记账与自动向量索引触发 */
export function useEditorAiNoteQueue(
  activeRef: { current: Chapter | null },
  storageOwner: OwnedOperation,
) {
  const aiPendingRef = useRef<PendingAiNote[]>([])
  const indexedFpRef = useRef(new Map<string, string>())
  const saveChain = useRef(new Map<string, Promise<unknown>>())

  const noteAiAssist = (kind: AiSourceKind, chars: number) => {
    const id = activeRef.current?.id
    if (!id || chars <= 0) return
    aiPendingRef.current.push({ chapterId: id, kind, chars })
  }

  const saveChapterWithAi = useCallback((ch: Chapter): Promise<void> => {
    const { chapter, rest } = foldPendingAi(aiPendingRef.current, ch)
    if (rest.length !== aiPendingRef.current.length) aiPendingRef.current = rest
    const p = db.saveChapter(chapter, storageOwner)

    const fp = chapterFingerprint(chapter)
    if (indexedFpRef.current.get(chapter.id) !== fp) {
      indexedFpRef.current.set(chapter.id, fp)
      void p.then(() => autoIndexChapter(chapter.id)).catch(() => { /* 存稿失败由调用方提示，这里不重复报 */ })
    }
    return p
  }, [storageOwner])

  const enqueueSave = useCallback(<T,>(id: string, fn: () => Promise<T>): Promise<T> => {
    const prev = saveChain.current.get(id) ?? Promise.resolve()
    const run = prev.then(fn, fn)
    saveChain.current.set(id, run.then(() => undefined, () => undefined))
    return run
  }, [])

  return { noteAiAssist, saveChapterWithAi, enqueueSave }
}
