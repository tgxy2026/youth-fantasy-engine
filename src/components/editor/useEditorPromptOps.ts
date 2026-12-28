import type { Dispatch, MutableRefObject, SetStateAction } from 'react'
import type { Chapter, Volume, VolumeGroup } from '@/lib/types'
import { normalizeAiSpans, updateAiSpansOnEdit } from '@/lib/ai/aiOrigin'
import * as db from '@/lib/db'
import type { OwnedOperation } from '@/lib/storage/ownedOperation'
import { countWords } from '@/lib/editor/textStats'
import { isFreeVolume } from '@/lib/outline/freeVolume'
import { syncChapterMaster } from '@/lib/outline/chapterMaster'
import { confirmDialog, showToast } from '@/components/dialogs/dialogs'
import { saveFailureMessage } from '@/lib/app/saveFailureHint'
import { useChapterCrud } from '@/components/editor/useChapterCrud'

interface Opts {
  volumes: Volume[]
  chapters: Chapter[]
  active: Chapter | null
  activeId: string | null
  chaptersRef: MutableRefObject<Chapter[]>
  draftRef: MutableRefObject<string>
  skipFlushRef: MutableRefObject<string | null>
  saveChapterWithAi: (ch: Chapter) => Promise<void>
  storageOwner: OwnedOperation
  setExpandedPersist: (action: SetStateAction<Set<string>>) => void
  setChapters: Dispatch<SetStateAction<Chapter[]>>
  setActiveId: Dispatch<SetStateAction<string | null>>
  setDraftContent: (v: string) => void
  setDeferredContent: (v: string) => void
  load: () => Promise<void>
  locate: (ch: Chapter) => { volTitle: string; no: number }
  namePrompt: { kind: string; title: string; def: string; payload?: unknown } | null
  setNamePrompt: (v: null) => void
  onStatsChange?: () => void
  /** 4.1.0 合集文案：删除篇目（而非分卷）；专属设定保留为未归属、不转公共 */
  collectionKind?: import('@/lib/types').CollectionKind
  /** 外部整段替换当前章正文（如全局搜索替换）时同步正文 AI 片段标识 */
  onExternalReplace?: (chapterId: string, oldText: string, nextText: string) => void
  /** 4.1.6：中长篇卷组操作（仅非合集长篇传递） */
  volumeGroups?: VolumeGroup[]
  addVolumeGroup?: (title: string) => Promise<VolumeGroup | null>
  renameVolumeGroup?: (group: VolumeGroup, title: string) => Promise<void>
  addVolumeGroupWithVolume?: (title: string, volumeId: string) => Promise<void>
}

/** 编辑器卷章命名提交、删除与全文替换回写 */
export function useEditorPromptOps({
  volumes, chapters, active, activeId, chaptersRef, draftRef, skipFlushRef,
  saveChapterWithAi, storageOwner, setExpandedPersist, setChapters, setActiveId,
  setDraftContent, setDeferredContent, load, locate, namePrompt, setNamePrompt, onStatsChange, collectionKind, onExternalReplace,
  volumeGroups, addVolumeGroup, renameVolumeGroup, addVolumeGroupWithVolume,
}: Opts) {
  const {
    doAddVolume, doAddChapter, doAddFreeChapter, doAddLatestChapter, doAddPiece, doRenameVolume, doRenameChapter,
  } = useChapterCrud({
    volumes, chapters, saveChapterWithAi, owner: storageOwner, setExpandedPersist, setChapters, setActiveId, load, locate,
    collectionKind, volumeGroups,
  })

  const submitNamePrompt = async (v: string) => {
    const p = namePrompt
    setNamePrompt(null)
    if (!v || !p) return
    try {
      if (p.kind === 'addVol') await doAddVolume(v)
      else if (p.kind === 'addVolInGroup') await doAddVolume(v, p.payload as string)
      else if (p.kind === 'addVolGroup') await addVolumeGroup?.(v)
      else if (p.kind === 'renVolGroup') await renameVolumeGroup?.(p.payload as VolumeGroup, v)
      else if (p.kind === 'addVolGroupWithVol') await addVolumeGroupWithVolume?.(v, p.payload as string)
      else if (p.kind === 'addCh') await doAddChapter(p.payload as string, v)
      else if (p.kind === 'addFreeCh') await doAddFreeChapter(v)
      else if (p.kind === 'addLastCh') await doAddLatestChapter(v)
      else if (p.kind === 'addPiece') await doAddPiece(v)
      else if (p.kind === 'renVol') await doRenameVolume(p.payload as Volume, v)
      else if (p.kind === 'renCh') await doRenameChapter(p.payload as Chapter, v)
    } catch (e) {
      showToast(saveFailureMessage('保存失败：', e), 'error')
    }
  }

  const removeVolume = async (vol: Volume) => {
    if (isFreeVolume(vol)) { showToast(collectionKind ? '「自由章节」是托管未归类小节的系统保留项，不能删除' : '「自由章节」是托管未归类章节的系统保留卷，不能删除', 'error'); return }
    const count = chapters.filter(c => c.volumeId === vol.id).length
    const isCollection = !!collectionKind
    const ok = isCollection
      ? await confirmDialog({
        title: '删除篇目',
        message: collectionKind === 'short-story'
          ? `删除篇目「${vol.title}」及其全部 ${count} 个小节？正文与章节台账将移入回收站（可恢复）。该篇目的专属设定不会删除、也不会变成公共设定，而是保留为「未归属」（不在任何篇目与 AI 资料中出现）。`
          : `删除篇目「${vol.title}」及其全部 ${count} 个小节？正文将移入回收站（可恢复）。`,
        danger: true,
      })
      : await confirmDialog({ title: '删除分卷', message: `此操作会同时删除【正文编辑 · 章节目录】与【章节总表】两处的分卷「${vol.title}」及其全部 ${count} 章，数据将移入回收站（可恢复）。确定要删除吗？`, danger: true })
    if (!ok) return
    await db.deleteVolume(vol.id)
    if (active && active.volumeId === vol.id) setActiveId(null)
    await load()
    window.dispatchEvent(new Event('yfe:volumes-changed'))
    onStatsChange?.()
  }

  const removeChapter = async (ch: Chapter) => {
    if (!await confirmDialog({ title: '删除章节', message: `删除「${ch.title}」？会移入回收站，可随时恢复。`, danger: true })) return
    skipFlushRef.current = ch.id
    await db.deleteChapter(ch.id)
    if (activeId === ch.id) setActiveId(null)
    await load()
    skipFlushRef.current = null
    onStatsChange?.()
  }

  const applyChapterContent = (id: string, content: string) => {
    const ch = chaptersRef.current.find(c => c.id === id)
    if (!ch) return
    const wc = countWords(content)
    const oldText = ch.content ?? ''
    const shifted = updateAiSpansOnEdit(normalizeAiSpans(ch.aiSpans ?? [], oldText.length), oldText, content)
    const next: Chapter = { ...ch, content, wordCount: wc, updatedAt: Date.now() }
    if (shifted.length) next.aiSpans = shifted
    else delete next.aiSpans
    setChapters(prev => prev.map(c => (c.id === id ? next : c)))
    if (activeId === id) {
      onExternalReplace?.(id, draftRef.current, content)
      draftRef.current = content
      setDraftContent(content)
      setDeferredContent(content)
    }
    const { no } = locate(next)
    syncChapterMaster(next, no, undefined, storageOwner)
    onStatsChange?.()
  }

  return { submitNamePrompt, removeVolume, removeChapter, applyChapterContent }
}
