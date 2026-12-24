/**
 * 本章附属数据（批注 / 废稿暂存匣 / 场景节拍）的状态与读失败写锁控制器（3.9.2 · B4 / C1）。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import * as db from '@/lib/db'
import { getTab } from '@/lib/schema'
import { captureOwnedOperation } from '@/lib/storage/ownedOperation'
import { chapterContextSettingKey, normalizeChapterContextBinding } from '@/lib/revision/chapterContext'
import {
  buildChapterNote, loadChapterNotes, mutateChapterNotes,
  type ChapterNote, type ChapterNoteCategory,
} from '@/lib/editor/chapterNotes'
import {
  buildScratchpadClip, loadChapterScratchpad, mutateChapterScratchpad,
  type ScratchpadClip,
} from '@/lib/editor/chapterScratchpad'
import {
  buildSceneBeat, loadChapterBeats, mutateChapterBeats, splitOutlineToBeats,
  type SceneBeat,
} from '@/lib/editor/chapterBeats'
import { showToast } from '@/components/dialogs/dialogs'
import type { NotesController, ScratchpadController } from '@/components/editor/ChapterContextPanel'
import type { BeatsController } from '@/components/editor/ChapterBeatsBar'

type LoadStatus = 'loading' | 'ready' | 'failed'

async function safeMutate<T>(task: () => Promise<T>): Promise<T | null> {
  try {
    return await task()
  } catch (err) {
    console.warn('[useChapterAuxStores] save failed', err)
    showToast('保存失败，请检查存储状态后重试', 'error')
    return null
  }
}

export function useChapterAuxStores(projectId: string, chapterId: string | null, draftContent: string) {
  const draftRef = useRef(draftContent)
  draftRef.current = draftContent

  // ---- 批注 ----
  const [notesState, setNotesState] = useState<{ status: LoadStatus; error: string; list: ChapterNote[] }>({
    status: 'loading', error: '', list: [],
  })
  const notesReq = useRef(0)
  const loadNotes = useCallback(() => {
    if (!chapterId) { setNotesState({ status: 'ready', error: '', list: [] }); return }
    const req = ++notesReq.current
    const owner = captureOwnedOperation(projectId)
    setNotesState(prev => ({ ...prev, status: 'loading', error: '' }))
    void loadChapterNotes(projectId, chapterId, owner).then(doc => {
      if (req !== notesReq.current) return
      setNotesState({ status: 'ready', error: '', list: doc.notes })
    }).catch(() => {
      if (req !== notesReq.current) return
      setNotesState({ status: 'failed', error: '读取本章批注失败；为避免覆盖原记录，写入已停用', list: [] })
    })
  }, [projectId, chapterId])

  // ---- 废稿 ----
  const [scratchState, setScratchState] = useState<{ status: LoadStatus; error: string; list: ScratchpadClip[] }>({
    status: 'loading', error: '', list: [],
  })
  const scratchReq = useRef(0)
  const loadScratch = useCallback(() => {
    if (!chapterId) { setScratchState({ status: 'ready', error: '', list: [] }); return }
    const req = ++scratchReq.current
    const owner = captureOwnedOperation(projectId)
    setScratchState(prev => ({ ...prev, status: 'loading', error: '' }))
    void loadChapterScratchpad(projectId, chapterId, owner).then(doc => {
      if (req !== scratchReq.current) return
      setScratchState({ status: 'ready', error: '', list: doc.clips })
    }).catch(() => {
      if (req !== scratchReq.current) return
      setScratchState({ status: 'failed', error: '读取本章废稿箱失败；已停用修改', list: [] })
    })
  }, [projectId, chapterId])

  // ---- 节拍 ----
  const [beatsState, setBeatsState] = useState<{ status: LoadStatus; error: string; list: SceneBeat[] }>({
    status: 'loading', error: '', list: [],
  })
  const beatsReq = useRef(0)
  const loadBeats = useCallback(() => {
    if (!chapterId) { setBeatsState({ status: 'ready', error: '', list: [] }); return }
    const req = ++beatsReq.current
    const owner = captureOwnedOperation(projectId)
    setBeatsState(prev => ({ ...prev, status: 'loading', error: '' }))
    void loadChapterBeats(projectId, chapterId, owner).then(doc => {
      if (req !== beatsReq.current) return
      setBeatsState({ status: 'ready', error: '', list: doc.beats })
    }).catch(() => {
      if (req !== beatsReq.current) return
      setBeatsState({ status: 'failed', error: '读取场景节拍失败；已停用修改', list: [] })
    })
  }, [projectId, chapterId])

  useEffect(() => {
    loadNotes()
    loadScratch()
    loadBeats()
  }, [loadNotes, loadScratch, loadBeats])

  const notesCtrl: NotesController = useMemo(() => ({
    status: notesState.status,
    error: notesState.error,
    notes: notesState.list,
    retry: loadNotes,
    addNote: async (category: ChapterNoteCategory, body: string, range: { start: number; end: number }) => {
      if (!chapterId || notesState.status !== 'ready') return false
      const note = buildChapterNote({
        projectId, chapterId, text: draftRef.current,
        start: range.start, end: range.end, category, body,
      })
      const saved = await safeMutate(() => mutateChapterNotes(projectId, chapterId, doc => ({
        ...doc, notes: [note, ...doc.notes], updatedAt: Date.now(),
      }), captureOwnedOperation(projectId)))
      if (saved) {
        setNotesState({ status: 'ready', error: '', list: saved.notes })
        return true
      }
      return false
    },
    toggleResolved: async (id: string) => {
      if (!chapterId || notesState.status !== 'ready') return
      const saved = await safeMutate(() => mutateChapterNotes(projectId, chapterId, doc => ({
        ...doc,
        notes: doc.notes.map(n => (n.id === id ? { ...n, resolved: !n.resolved } : n)),
        updatedAt: Date.now(),
      }), captureOwnedOperation(projectId)))
      if (saved) setNotesState({ status: 'ready', error: '', list: saved.notes })
    },
    reanchor: async (id: string, start: number, end: number) => {
      if (!chapterId || notesState.status !== 'ready') return
      const anchor = buildChapterNote({
        projectId, chapterId, text: draftRef.current,
        start, end, category: 'memo', body: '',
      })
      const saved = await safeMutate(() => mutateChapterNotes(projectId, chapterId, doc => ({
        ...doc,
        notes: doc.notes.map(n => (n.id === id
          ? { ...n, quote: anchor.quote, prefix: anchor.prefix, suffix: anchor.suffix, offset: anchor.offset }
          : n)),
        updatedAt: Date.now(),
      }), captureOwnedOperation(projectId)))
      if (!saved) return
      setNotesState({ status: 'ready', error: '', list: saved.notes })
      showToast('已重新锚定批注位置', 'success')
    },
    remove: async (id: string) => {
      if (!chapterId || notesState.status !== 'ready') return
      const saved = await safeMutate(() => mutateChapterNotes(projectId, chapterId, doc => ({
        ...doc,
        notes: doc.notes.filter(n => n.id !== id),
        updatedAt: Date.now(),
      }), captureOwnedOperation(projectId)))
      if (saved) setNotesState({ status: 'ready', error: '', list: saved.notes })
    },
  }), [projectId, chapterId, notesState.status, notesState.error, notesState.list, loadNotes])

  const scratchpadCtrl: ScratchpadController = useMemo(() => ({
    status: scratchState.status,
    error: scratchState.error,
    clips: scratchState.list,
    retry: loadScratch,
    addClip: async (text: string) => {
      if (!chapterId || scratchState.status !== 'ready' || !text.trim()) return false
      const clip = buildScratchpadClip(projectId, chapterId, text)
      const saved = await safeMutate(() => mutateChapterScratchpad(projectId, chapterId, doc => ({
        ...doc, clips: [clip, ...doc.clips], updatedAt: Date.now(),
      }), captureOwnedOperation(projectId)))
      if (saved) {
        setScratchState({ status: 'ready', error: '', list: saved.clips })
        return true
      }
      return false
    },
    removeClip: async (id: string) => {
      if (!chapterId || scratchState.status !== 'ready') return
      const saved = await safeMutate(() => mutateChapterScratchpad(projectId, chapterId, doc => ({
        ...doc, clips: doc.clips.filter(c => c.id !== id), updatedAt: Date.now(),
      }), captureOwnedOperation(projectId)))
      if (saved) setScratchState({ status: 'ready', error: '', list: saved.clips })
    },
  }), [projectId, chapterId, scratchState.status, scratchState.error, scratchState.list, loadScratch])

  const beatsCtrl: BeatsController = useMemo(() => ({
    status: beatsState.status,
    error: beatsState.error,
    beats: beatsState.list,
    retry: loadBeats,
    addBeat: async (text: string) => {
      if (!chapterId || beatsState.status !== 'ready' || !text.trim()) return false
      const beat = buildSceneBeat(projectId, chapterId, text)
      const saved = await safeMutate(() => mutateChapterBeats(projectId, chapterId, doc => ({
        ...doc, beats: [...doc.beats, beat], updatedAt: Date.now(),
      }), captureOwnedOperation(projectId)))
      if (saved) {
        setBeatsState({ status: 'ready', error: '', list: saved.beats })
        return true
      }
      return false
    },
    toggleBeat: async (id: string) => {
      if (!chapterId || beatsState.status !== 'ready') return
      const saved = await safeMutate(() => mutateChapterBeats(projectId, chapterId, doc => ({
        ...doc,
        beats: doc.beats.map(b => (b.id === id ? { ...b, done: !b.done } : b)),
        updatedAt: Date.now(),
      }), captureOwnedOperation(projectId)))
      if (saved) setBeatsState({ status: 'ready', error: '', list: saved.beats })
    },
    moveBeat: async (id: string, dir: -1 | 1) => {
      if (!chapterId || beatsState.status !== 'ready') return
      const saved = await safeMutate(() => mutateChapterBeats(projectId, chapterId, doc => {
        const idx = doc.beats.findIndex(b => b.id === id)
        const target = idx + dir
        if (idx < 0 || target < 0 || target >= doc.beats.length) return doc
        const copy = [...doc.beats]
        const [item] = copy.splice(idx, 1)
        copy.splice(target, 0, item)
        return { ...doc, beats: copy, updatedAt: Date.now() }
      }, captureOwnedOperation(projectId)))
      if (saved) setBeatsState({ status: 'ready', error: '', list: saved.beats })
    },
    removeBeat: async (id: string) => {
      if (!chapterId || beatsState.status !== 'ready') return
      const saved = await safeMutate(() => mutateChapterBeats(projectId, chapterId, doc => ({
        ...doc, beats: doc.beats.filter(b => b.id !== id), updatedAt: Date.now(),
      }), captureOwnedOperation(projectId)))
      if (saved) setBeatsState({ status: 'ready', error: '', list: saved.beats })
    },
    importFromOutline: async () => {
      if (!chapterId || beatsState.status !== 'ready') return 0
      const parsed = await safeMutate(async () => {
        const raw = await db.getSettingFor<unknown>(projectId, chapterContextSettingKey(chapterId), null)
        const binding = normalizeChapterContextBinding(raw, projectId)
        const outlineTab = getTab('chapter-outline')
        if (!outlineTab || !binding.outlineId) {
          showToast('请先在「本章资料」绑定一张章节细纲卡', 'info')
          return null
        }
        const cards = await db.getCardRecordsFor(projectId, outlineTab.id)
        const card = cards.find(c => c.id === binding.outlineId)
        if (!card) {
          showToast('绑定的细纲卡已不存在', 'info')
          return null
        }
        const blocks = Object.entries(card.data ?? {})
          .filter(([k, v]) => !k.startsWith('__') && typeof v === 'string' && v.trim().length > 0)
          .map(([, v]) => v.trim())
        const next = splitOutlineToBeats(projectId, chapterId, blocks)
        if (next.length === 0) {
          showToast('细纲里还没有可拆入的段落或条目', 'info')
          return null
        }
        const saved = await mutateChapterBeats(projectId, chapterId, doc => {
          const existing = new Set(doc.beats.map(b => b.text))
          const add = next.filter(p => !existing.has(p.text))
          return { ...doc, beats: [...doc.beats, ...add], updatedAt: Date.now() }
        }, captureOwnedOperation(projectId))
        return { saved, count: next.length }
      })
      if (!parsed) return 0
      setBeatsState({ status: 'ready', error: '', list: parsed.saved.beats })
      showToast(`已从细纲导入 ${parsed.count} 条场景节拍`, 'success')
      return parsed.count
    },
  }), [projectId, chapterId, beatsState.status, beatsState.error, beatsState.list, loadBeats])

  return { notesCtrl, scratchpadCtrl, beatsCtrl }
}
