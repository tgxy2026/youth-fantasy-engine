/**
 * 段落级外置批注与三段退避锚点重定位（3.9.2 · Phase B4）。
 * 存储键：`chapterNotes392:<chapterId>`（归属 `settingsKV`，绝不污染正文纯文本）。
 */
import { uid } from '@/lib/app/id'
import type { OwnedOperation } from '@/lib/storage/ownedOperation'
import { mutateChapterSetting, readNormalizedChapterSetting } from '@/lib/editor/chapterKvStore'

export const CHAPTER_NOTES_PREFIX = 'chapterNotes392:'

export function chapterNotesKey(chapterId: string): string {
  return `${CHAPTER_NOTES_PREFIX}${chapterId}`
}

export type ChapterNoteCategory = 'foreshadow' | 'revise' | 'memo'

export interface ChapterNote {
  id: string
  projectId: string
  chapterId: string
  category: ChapterNoteCategory
  body: string
  quote: string
  prefix: string
  suffix: string
  offset: number
  createdAt: number
  resolved: boolean
}

export interface ChapterNotesDoc {
  schema: 1
  notes: ChapterNote[]
  updatedAt: number
}

export interface LocatedNote {
  note: ChapterNote
  status: 'exact' | 'reanchored' | 'orphaned'
  offset: number
  length: number
}

const VALID_CATEGORIES: readonly ChapterNoteCategory[] = ['foreshadow', 'revise', 'memo']

export function normalizeChapterNotesDoc(raw: unknown, projectId: string): ChapterNotesDoc {
  const obj = raw && typeof raw === 'object' ? (raw as Partial<ChapterNotesDoc>) : {}
  const list = Array.isArray(obj.notes)
    ? obj.notes.filter((n): n is ChapterNote => {
        if (!n || typeof n !== 'object') return false
        const c = n as Partial<ChapterNote>
        return typeof c.id === 'string' && c.id.length > 0
          && c.projectId === projectId
          && typeof c.chapterId === 'string' && c.chapterId.length > 0
          && typeof c.body === 'string'
          && VALID_CATEGORIES.includes(c.category as ChapterNoteCategory)
      }).map(n => ({
        ...n,
        quote: typeof n.quote === 'string' ? n.quote : '',
        prefix: typeof n.prefix === 'string' ? n.prefix : '',
        suffix: typeof n.suffix === 'string' ? n.suffix : '',
        offset: typeof n.offset === 'number' && Number.isFinite(n.offset) ? Math.max(0, n.offset) : 0,
        createdAt: typeof n.createdAt === 'number' ? n.createdAt : Date.now(),
        resolved: Boolean(n.resolved),
      }))
    : []
  return {
    schema: 1,
    notes: list,
    updatedAt: typeof obj.updatedAt === 'number' ? obj.updatedAt : Date.now(),
  }
}

export function buildChapterNote(args: {
  projectId: string
  chapterId: string
  text: string
  start: number
  end: number
  category: ChapterNoteCategory
  body: string
}): ChapterNote {
  const a = Math.max(0, Math.min(args.text.length, Math.min(args.start, args.end)))
  const b = Math.max(a, Math.min(args.text.length, Math.max(args.start, args.end)))
  const quote = args.text.slice(a, b).slice(0, 120)
  const quoteEnd = a + quote.length
  const prefix = args.text.slice(Math.max(0, a - 24), a)
  const suffix = args.text.slice(quoteEnd, Math.min(args.text.length, quoteEnd + 24))
  return {
    id: uid(),
    projectId: args.projectId,
    chapterId: args.chapterId,
    category: args.category,
    body: args.body.trim(),
    quote,
    prefix,
    suffix,
    offset: a,
    createdAt: Date.now(),
    resolved: false,
  }
}

/**
 * 三段退避锚点重定位：
 *   ① 精确校验 `offset` 处是否仍等于 `quote`；
 *   ② 在全文中优先搜 `prefix + quote + suffix`，再退而搜就近 `quote`；
 *   ③ 全文均找不到时标为 `orphaned`（原句已改），绝不静默误挂他处或丢弃。
 */
export function locateChapterNote(note: ChapterNote, text: string): LocatedNote {
  const quote = note.quote
  if (!quote) {
    return { note, status: 'orphaned', offset: -1, length: 0 }
  }

  // ① 原位精确命中
  if (note.offset >= 0 && text.slice(note.offset, note.offset + quote.length) === quote) {
    return { note, status: 'exact', offset: note.offset, length: quote.length }
  }

  // ② 带上下文章节匹配（优先 12 字前后文，再 6 字，再裸 quote 就近）
  const candidates: number[] = []
  const preShort = note.prefix.slice(-12)
  const sufShort = note.suffix.slice(0, 12)
  if (preShort || sufShort) {
    const pattern = `${preShort}${quote}${sufShort}`
    let at = text.indexOf(pattern)
    while (at >= 0) {
      candidates.push(at + preShort.length)
      at = text.indexOf(pattern, at + 1)
    }
  }
  if (candidates.length === 0) {
    let at = text.indexOf(quote)
    while (at >= 0) {
      candidates.push(at)
      at = text.indexOf(quote, at + 1)
    }
  }
  if (candidates.length > 0) {
    let best = candidates[0]
    let bestDist = Math.abs(best - note.offset)
    for (const c of candidates) {
      const dist = Math.abs(c - note.offset)
      if (dist < bestDist) {
        best = c
        bestDist = dist
      }
    }
    return { note, status: 'reanchored', offset: best, length: quote.length }
  }

  // ③ 原句已改
  return { note, status: 'orphaned', offset: -1, length: 0 }
}

export async function loadChapterNotes(
  projectId: string,
  chapterId: string,
  owner?: OwnedOperation,
): Promise<ChapterNotesDoc> {
  return readNormalizedChapterSetting(projectId, chapterNotesKey(chapterId), normalizeChapterNotesDoc, owner)
}

export async function mutateChapterNotes(
  projectId: string,
  chapterId: string,
  mutator: (doc: ChapterNotesDoc) => ChapterNotesDoc,
  owner?: OwnedOperation,
): Promise<ChapterNotesDoc> {
  return mutateChapterSetting(projectId, chapterNotesKey(chapterId), normalizeChapterNotesDoc, mutator, owner)
}
