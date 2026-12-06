/**
 * Agent 写入 · 轻量回滚凭证（3.8.4 · M2 扩展）
 *
 * 章节追加 / 覆盖沿用既有 `snapshots`（正文 + 字数），这里只补三类高频写：
 *   · 设定卡字段修改：只记本次改动字段的旧值与写入值；
 *   · 表格行字段修改：同上；
 *   · 章节删除：记回收站条目与删除时刻（恢复仍走 `restoreFromTrash`）。
 *
 * 🔴 不把旧值塞进宿主审计或工具返回值：审计只带一个 `undoKey`，旧值留在渲染进程内存。
 *    宿主审计本来就是内存环形，重启即清；凭证同样只在本进程会话内可用。
 * 🔴 回滚前必须确认目标仍是**这次写入后的值**；作者后来改过的内容不能被悄悄覆盖。
 */
import type { CardRecord, TableRow } from '@/lib/types'

export interface SettingCardUndo {
  kind: 'setting-card'
  projectId: string
  /** 实际落库的栏目 id（多套世界设定是子栏目 id） */
  tabId: string
  cardId: string
  oldFields: Record<string, string>
  newFields: Record<string, string>
  at: number
}

export interface TableRowUndo {
  kind: 'table-row'
  projectId: string
  tabId: string
  rowId: string
  oldFields: Record<string, string>
  newFields: Record<string, string>
  at: number
}

export interface ChapterDeleteUndo {
  kind: 'chapter-delete'
  projectId: string
  chapterId: string
  deletedAt: number
  at: number
}

export type AgentUndo = SettingCardUndo | TableRowUndo | ChapterDeleteUndo

const MAX_UNDO_ENTRIES = 100
const undoByKey = new Map<string, AgentUndo>()

/** 记一条写前凭证；超过上限时淘汰最早的一条（与宿主审计环形同口径）。 */
export function rememberAgentUndo(key: string, undo: AgentUndo): void {
  if (!key) return
  undoByKey.delete(key)
  undoByKey.set(key, undo)
  while (undoByKey.size > MAX_UNDO_ENTRIES) {
    const oldest = undoByKey.keys().next().value
    if (typeof oldest !== 'string') break
    undoByKey.delete(oldest)
  }
}

export function getAgentUndo(key: string): AgentUndo | null {
  return key ? undoByKey.get(key) ?? null : null
}

/** 仅测试用：清空登记，避免用例之间互相污染。 */
export function clearAgentUndo(): void {
  undoByKey.clear()
}

export type UndoPlan<T> = { ok: true; value: T } | { ok: false; error: string }

function projectMismatch(undoProjectId: string, entryProjectId: string, currentProjectId: string): string {
  if (undoProjectId !== entryProjectId) return '回滚凭证与这次调用不属于同一项目'
  if (currentProjectId !== undoProjectId) return '请先切回该内容所属项目，再执行回滚'
  return ''
}

function fieldsStillMatch(data: Record<string, string>, expected: Record<string, string>): string {
  for (const [path, value] of Object.entries(expected)) {
    if ((data[path] ?? '') !== value) return `字段「${path}」在这之后又被修改，已拒绝覆盖`
  }
  return ''
}

/** 计算设定卡回滚后的完整记录；不写库，便于单测与界面先确认。 */
export function planSettingCardRollback(
  undo: SettingCardUndo,
  entryProjectId: string,
  currentProjectId: string,
  current: CardRecord | undefined,
): UndoPlan<CardRecord> {
  const mismatch = projectMismatch(undo.projectId, entryProjectId, currentProjectId)
  if (mismatch) return { ok: false, error: mismatch }
  if (!current || current.id !== undo.cardId || current.projectId !== undo.projectId || current.tabId !== undo.tabId) {
    return { ok: false, error: '设定卡已不存在或不属于该项目，无法回滚' }
  }
  const changed = fieldsStillMatch(current.data, undo.newFields)
  if (changed) return { ok: false, error: changed }
  return { ok: true, value: { ...current, data: { ...current.data, ...undo.oldFields } } }
}

/** 计算表格行回滚后的完整记录。 */
export function planTableRowRollback(
  undo: TableRowUndo,
  entryProjectId: string,
  currentProjectId: string,
  current: TableRow | undefined,
): UndoPlan<TableRow> {
  const mismatch = projectMismatch(undo.projectId, entryProjectId, currentProjectId)
  if (mismatch) return { ok: false, error: mismatch }
  if (!current || current.id !== undo.rowId || current.projectId !== undo.projectId || current.tabId !== undo.tabId) {
    return { ok: false, error: '表格条目已不存在或不属于该项目，无法回滚' }
  }
  const changed = fieldsStillMatch(current.data, undo.newFields)
  if (changed) return { ok: false, error: changed }
  return { ok: true, value: { ...current, data: { ...current.data, ...undo.oldFields } } }
}

/** 删章回滚只认同一项目、同一删除时刻的回收站条目；同 ID 章节已存在时拒绝。 */
export function planChapterRestore(
  undo: ChapterDeleteUndo,
  entryProjectId: string,
  currentProjectId: string,
  trash: { projectId: string; deletedAt: number } | undefined,
  existing: { id: string } | undefined,
): UndoPlan<null> {
  const mismatch = projectMismatch(undo.projectId, entryProjectId, currentProjectId)
  if (mismatch) return { ok: false, error: mismatch }
  if (!trash || trash.projectId !== undo.projectId || trash.deletedAt !== undo.deletedAt) {
    return { ok: false, error: '回收站条目已不存在或已变化，无法回滚' }
  }
  if (existing) return { ok: false, error: '同 ID 的章节已经存在，请先核对，未自动覆盖' }
  return { ok: true, value: null }
}
