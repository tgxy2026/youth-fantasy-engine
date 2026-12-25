/**
 * 合集项目 · AI 篇目范围解析（4.1.0）。
 *
 * 规则（主人 2026-12-25 定稿）：
 *   · 短篇小说合集：AI 只读「当前篇目」自己的设定与正文，无公共层；
 *   · 有焦点章 → 以该章所在卷（篇目）为准（忽略调用方传入的冲突 pieceId）；
 *   · 无焦点章 → 使用调用方**显式**传入的 pieceId（界面当前篇目）；
 *   · 解析不到有效篇目 → `pieceId=''`，调用方必须**不带任何设定/章节素材**，
 *     不得退化为全项目，也不得读取其他篇目的数据；
 *   · 散文·诗歌合集 / 普通项目 → `pieceScoped=false`（散文无设定可带；普通项目维持现状）。
 *
 * 🔴 这里绝不读取界面态（`uiPrefs` 当前篇目）：无焦点章的调用方必须把用户当前篇目
 *    作为 `pieceId` 显式传进来，后台任务则从焦点章派生 —— 防止任务跑着跑着串篇。
 */
import * as db from '@/lib/db'
import type { CollectionKind, Project } from '@/lib/types'

export interface AiPieceScope {
  collectionKind: CollectionKind | null
  /** 是否走「严格按篇」逻辑（仅 short-story 为 true） */
  pieceScoped: boolean
  /** 生效篇目 id；空串 = 未指定（不得带任何设定） */
  pieceId: string
}

export interface PieceScopeDeps {
  loadChapters?: (projectId: string) => Promise<{ id: string; volumeId: string }[]>
  loadVolumes?: (projectId: string) => Promise<{ id: string; isFree?: boolean }[]>
  loadProject?: (projectId: string) => Promise<Project | undefined>
}

export async function resolveAiPieceScope(
  projectId: string,
  opts: { focusChapterId?: string; pieceId?: string },
  deps: PieceScopeDeps = {},
  known?: { project?: Project | null },
): Promise<AiPieceScope> {
  let project: Project | undefined | null = known?.project
  if (project === undefined) {
    project = await (deps.loadProject ?? db.getProject)(projectId).catch(() => undefined)
  }
  const kind = project?.collection?.kind ?? null
  if (kind !== 'short-story' && kind !== 'essay') return { collectionKind: kind, pieceScoped: false, pieceId: '' }
  const isShortStory = kind === 'short-story'
  const requested = (opts.pieceId ?? '').trim()
  const focusId = (opts.focusChapterId ?? '').trim()
  if (!focusId && !requested) return { collectionKind: kind, pieceScoped: isShortStory, pieceId: '' }
  try {
    const [volumes, chapters] = await Promise.all([
      (deps.loadVolumes ?? db.getVolumesFor)(projectId),
      focusId ? (deps.loadChapters ?? db.getChaptersFor)(projectId) : Promise.resolve([]),
    ])
    const valid = new Set(volumes.filter(v => !v.isFree).map(v => v.id))
    if (focusId) {
      const ch = chapters.find(c => c.id === focusId)
      const vid = ch?.volumeId ?? ''
      return { collectionKind: kind, pieceScoped: isShortStory, pieceId: valid.has(vid) ? vid : '' }
    }
    return { collectionKind: kind, pieceScoped: isShortStory, pieceId: valid.has(requested) ? requested : '' }
  } catch {
    return { collectionKind: kind, pieceScoped: isShortStory, pieceId: '' }
  }
}
