/**
 * 本章废稿暂存匣（3.9.2 · Phase B4）。
 * 存储键：`chapterScratchpad392:<chapterId>`（归属 `settingsKV`，不计入正文 `wordCount` 与导出）。
 */
import { uid } from '@/lib/app/id'
import type { OwnedOperation } from '@/lib/storage/ownedOperation'
import { mutateChapterSetting, readNormalizedChapterSetting } from '@/lib/editor/chapterKvStore'

export const CHAPTER_SCRATCHPAD_PREFIX = 'chapterScratchpad392:'

export function chapterScratchpadKey(chapterId: string): string {
  return `${CHAPTER_SCRATCHPAD_PREFIX}${chapterId}`
}

export interface ScratchpadClip {
  id: string
  projectId: string
  chapterId: string
  text: string
  createdAt: number
}

export interface ChapterScratchpadDoc {
  schema: 1
  clips: ScratchpadClip[]
  updatedAt: number
}

export function normalizeScratchpadDoc(raw: unknown, projectId: string): ChapterScratchpadDoc {
  const obj = raw && typeof raw === 'object' ? (raw as Partial<ChapterScratchpadDoc>) : {}
  const clips = Array.isArray(obj.clips)
    ? obj.clips.filter((c): c is ScratchpadClip => {
        if (!c || typeof c !== 'object') return false
        const x = c as Partial<ScratchpadClip>
        return typeof x.id === 'string' && x.id.length > 0
          && x.projectId === projectId
          && typeof x.chapterId === 'string' && x.chapterId.length > 0
          && typeof x.text === 'string' && x.text.trim().length > 0
      }).map(c => ({
        ...c,
        createdAt: typeof c.createdAt === 'number' ? c.createdAt : Date.now(),
      }))
    : []
  return {
    schema: 1,
    clips,
    updatedAt: typeof obj.updatedAt === 'number' ? obj.updatedAt : Date.now(),
  }
}

export function buildScratchpadClip(projectId: string, chapterId: string, text: string): ScratchpadClip {
  return {
    id: uid(),
    projectId,
    chapterId,
    text,
    createdAt: Date.now(),
  }
}

export async function loadChapterScratchpad(
  projectId: string,
  chapterId: string,
  owner?: OwnedOperation,
): Promise<ChapterScratchpadDoc> {
  return readNormalizedChapterSetting(projectId, chapterScratchpadKey(chapterId), normalizeScratchpadDoc, owner)
}

export async function mutateChapterScratchpad(
  projectId: string,
  chapterId: string,
  mutator: (doc: ChapterScratchpadDoc) => ChapterScratchpadDoc,
  owner?: OwnedOperation,
): Promise<ChapterScratchpadDoc> {
  return mutateChapterSetting(projectId, chapterScratchpadKey(chapterId), normalizeScratchpadDoc, mutator, owner)
}
