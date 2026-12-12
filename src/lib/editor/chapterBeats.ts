/**
 * 章节内「场景节拍（Scene Beats）」轻量清单（3.9.2 · Phase C1）。
 * 存储键：`chapterBeats392:<chapterId>`（归属 `settingsKV`）。
 */
import { uid } from '@/lib/app/id'
import type { OwnedOperation } from '@/lib/storage/ownedOperation'
import { mutateChapterSetting, readNormalizedChapterSetting } from '@/lib/editor/chapterKvStore'

export const CHAPTER_BEATS_PREFIX = 'chapterBeats392:'

export function chapterBeatsKey(chapterId: string): string {
  return `${CHAPTER_BEATS_PREFIX}${chapterId}`
}

export interface SceneBeat {
  id: string
  projectId: string
  chapterId: string
  text: string
  done: boolean
  createdAt: number
}

export interface ChapterBeatsDoc {
  schema: 1
  beats: SceneBeat[]
  updatedAt: number
}

export function normalizeChapterBeatsDoc(raw: unknown, projectId: string): ChapterBeatsDoc {
  const obj = raw && typeof raw === 'object' ? (raw as Partial<ChapterBeatsDoc>) : {}
  const beats = Array.isArray(obj.beats)
    ? obj.beats.filter((b): b is SceneBeat => {
        if (!b || typeof b !== 'object') return false
        const x = b as Partial<SceneBeat>
        return typeof x.id === 'string' && x.id.length > 0
          && x.projectId === projectId
          && typeof x.chapterId === 'string' && x.chapterId.length > 0
          && typeof x.text === 'string'
      }).map(b => ({
        ...b,
        done: Boolean(b.done),
        createdAt: typeof b.createdAt === 'number' ? b.createdAt : Date.now(),
      }))
    : []
  return {
    schema: 1,
    beats,
    updatedAt: typeof obj.updatedAt === 'number' ? obj.updatedAt : Date.now(),
  }
}

export function buildSceneBeat(projectId: string, chapterId: string, text: string): SceneBeat {
  return {
    id: uid(),
    projectId,
    chapterId,
    text: text.trim(),
    done: false,
    createdAt: Date.now(),
  }
}

/**
 * 从细纲多字段文本按换行/分点拆出初始节拍（自动去掉常见列表前缀，最多 12 条）。
 */
export function splitOutlineToBeats(
  projectId: string,
  chapterId: string,
  outlineTexts: readonly string[],
  limit = 12,
): SceneBeat[] {
  const seen = new Set<string>()
  const out: SceneBeat[] = []
  for (const block of outlineTexts) {
    for (const rawLine of block.split(/\r?\n/)) {
      const cleaned = rawLine.replace(/^\s*(?:[-*•·]|\d+[.)、]|[一二三四五六七八九十]+、)\s*/u, '').trim()
      if (cleaned.length < 2 || seen.has(cleaned)) continue
      seen.add(cleaned)
      out.push(buildSceneBeat(projectId, chapterId, cleaned))
      if (out.length >= limit) return out
    }
  }
  return out
}

export async function loadChapterBeats(
  projectId: string,
  chapterId: string,
  owner?: OwnedOperation,
): Promise<ChapterBeatsDoc> {
  return readNormalizedChapterSetting(projectId, chapterBeatsKey(chapterId), normalizeChapterBeatsDoc, owner)
}

export async function mutateChapterBeats(
  projectId: string,
  chapterId: string,
  mutator: (doc: ChapterBeatsDoc) => ChapterBeatsDoc,
  owner?: OwnedOperation,
): Promise<ChapterBeatsDoc> {
  return mutateChapterSetting(projectId, chapterBeatsKey(chapterId), normalizeChapterBeatsDoc, mutator, owner)
}
