/**
 * 创意写作与续写 · 滚动状态矩阵（3.9.2 · W2-2）。
 *
 * 复用既有 `settingsKV`（键 `rollingState392`），硬上限 ≤ 800 字，
 * 全链路走 `chapterKvStore`（`OwnedOperation` + 串行读-改-写），零存储迁移且防并发串档。
 * 作者可在创作设置面板随时手动编辑纠偏或清空重置，防止长篇连载状态漂移放大。
 */
import type { OwnedOperation } from '@/lib/storage/ownedOperation'
import { mutateChapterSetting, readNormalizedChapterSetting } from '@/lib/editor/chapterKvStore'

export const ROLLING_STATE_KEY = 'rollingState392'
export const ROLLING_STATE_MAX_CHARS = 800

export interface RollingStateDoc {
  schema: 1
  summary: string
  lastChapterNo: number
  lastChapterId?: string
  editedByUser: boolean
  updatedAt: number
}

export interface ChapterStateDelta {
  chapterNo: number
  chapterId?: string
  chapterTitle: string
  chapterSummary?: string
  addedSettings?: readonly string[]
}

export function clampRollingStateText(text: string, maxChars = ROLLING_STATE_MAX_CHARS): string {
  const clean = text.replace(/\r\n/g, '\n').trim()
  if (clean.length <= maxChars) return clean
  // 保留靠后的近期状态行，从较早的行起截断；末行仍超长则保留末尾窗口
  const lines = clean.split('\n').filter(Boolean)
  const kept: string[] = []
  let len = 0
  for (let i = lines.length - 1; i >= 0; i--) {
    const ln = lines[i].trim()
    if (!ln) continue
    const add = ln.length + (kept.length ? 1 : 0)
    if (len + add > maxChars) break
    kept.unshift(ln)
    len += add
  }
  if (kept.length > 0) return kept.join('\n')
  return clean.slice(-maxChars).trim()
}

export function normalizeRollingStateDoc(raw: unknown, _projectId: string): RollingStateDoc {
  const o = raw && typeof raw === 'object' ? (raw as Partial<RollingStateDoc>) : {}
  return {
    schema: 1,
    summary: typeof o.summary === 'string' ? clampRollingStateText(o.summary) : '',
    lastChapterNo: typeof o.lastChapterNo === 'number' && Number.isFinite(o.lastChapterNo) ? o.lastChapterNo : 0,
    ...(typeof o.lastChapterId === 'string' && o.lastChapterId ? { lastChapterId: o.lastChapterId } : {}),
    editedByUser: Boolean(o.editedByUser),
    updatedAt: typeof o.updatedAt === 'number' && Number.isFinite(o.updatedAt) ? o.updatedAt : Date.now(),
  }
}

export function mergeRollingStateFromChapter(prev: RollingStateDoc, update: ChapterStateDelta): RollingStateDoc {
  const parts: string[] = []
  const sum = (update.chapterSummary ?? '').trim()
  if (sum) parts.push(sum.slice(0, 140))
  const added = (update.addedSettings ?? []).map(s => s.trim()).filter(Boolean).slice(0, 6)
  if (added.length) parts.push(`新登场/变更：${added.join('、')}`)
  const entry = `第${update.chapterNo}章《${update.chapterTitle || '未命名'}》：${parts.join('；') || '推进主线剧情'}`
  const merged = prev.summary ? `${prev.summary}\n${entry}` : entry
  return {
    schema: 1,
    summary: clampRollingStateText(merged, ROLLING_STATE_MAX_CHARS),
    lastChapterNo: Math.max(prev.lastChapterNo, update.chapterNo),
    ...(update.chapterId ? { lastChapterId: update.chapterId } : prev.lastChapterId ? { lastChapterId: prev.lastChapterId } : {}),
    editedByUser: false,
    updatedAt: Date.now(),
  }
}

export function formatRollingStateBlock(doc: RollingStateDoc | null): string {
  const s = doc?.summary.trim() ?? ''
  if (!s) return ''
  return `【滚动状态矩阵（当前人物位置/境界/道具/未结冲突，严禁违背）】\n${s}`
}

export async function loadRollingState(projectId: string, owner?: OwnedOperation): Promise<RollingStateDoc> {
  return readNormalizedChapterSetting(projectId, ROLLING_STATE_KEY, normalizeRollingStateDoc, owner)
}

export async function saveRollingState(
  projectId: string,
  summary: string,
  opts: { editedByUser?: boolean; lastChapterNo?: number; lastChapterId?: string } = {},
  owner?: OwnedOperation,
): Promise<RollingStateDoc> {
  return mutateChapterSetting(
    projectId,
    ROLLING_STATE_KEY,
    normalizeRollingStateDoc,
    cur => ({
      schema: 1,
      summary: clampRollingStateText(summary),
      lastChapterNo: opts.lastChapterNo ?? cur.lastChapterNo,
      ...(opts.lastChapterId ? { lastChapterId: opts.lastChapterId } : cur.lastChapterId ? { lastChapterId: cur.lastChapterId } : {}),
      editedByUser: opts.editedByUser ?? true,
      updatedAt: Date.now(),
    }),
    owner,
  )
}

export async function resetRollingState(projectId: string, owner?: OwnedOperation): Promise<RollingStateDoc> {
  return mutateChapterSetting(
    projectId,
    ROLLING_STATE_KEY,
    normalizeRollingStateDoc,
    () => ({ schema: 1, summary: '', lastChapterNo: 0, editedByUser: false, updatedAt: Date.now() }),
    owner,
  )
}

export async function advanceRollingState(
  projectId: string,
  update: ChapterStateDelta,
  owner?: OwnedOperation,
): Promise<RollingStateDoc> {
  return mutateChapterSetting(
    projectId,
    ROLLING_STATE_KEY,
    normalizeRollingStateDoc,
    cur => mergeRollingStateFromChapter(cur, update),
    owner,
  )
}

export async function mergeRollingStateIntoReference(
  projectId: string | null,
  referenceBlock?: string,
): Promise<string | undefined> {
  const base = referenceBlock?.trim() ?? ''
  if (!projectId) return base || undefined
  const doc = await loadRollingState(projectId).catch(() => null)
  const block = formatRollingStateBlock(doc)
  if (!block) return base || undefined
  return base ? `${block}\n\n${base}` : block
}

export async function recordChapterRollingStateSafe(
  projectId: string | null,
  update: ChapterStateDelta,
): Promise<void> {
  if (!projectId) return
  await advanceRollingState(projectId, update).catch(() => {})
}
