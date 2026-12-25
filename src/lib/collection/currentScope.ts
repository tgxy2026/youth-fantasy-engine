/**
 * 界面侧「当前项目 + 当前篇目」读取助手（4.1.0）。
 *
 * 🔴 只给界面筛选 / 选项读取用（比如跨表引用下拉、编辑器提及候选）；
 *    **AI 上下文与后台任务不得调用这里** —— 它们必须显式接收 pieceId（见 aiContext）。
 * · 普通项目 / 散文合集：`pieceScoped=false`，返回原始数据（行为不变）；
 * · 短篇小说合集：按 `readActivePieceId`（本机界面态）严格过滤到当前篇目。
 */
import * as db from '@/lib/db'
import type { CardRecord, CollectionKind, TableRow } from '@/lib/types'
import { readActivePieceId } from '@/lib/collection/activePiece'
import { filterRowsInPiece } from '@/lib/collection/scope'

export interface UiCollectionScope {
  kind: CollectionKind | null
  pieceScoped: boolean
  pieceId: string
}

export async function readUiCollectionScope(projectId?: string): Promise<UiCollectionScope> {
  const pid = projectId ?? db.getCurrentProjectId()
  if (!pid) return { kind: null, pieceScoped: false, pieceId: '' }
  try {
    const project = await db.getProject(pid)
    const kind = project?.collection?.kind ?? null
    return { kind, pieceScoped: kind === 'short-story', pieceId: readActivePieceId(pid) }
  } catch {
    return { kind: null, pieceScoped: false, pieceId: '' }
  }
}

/** 读来源表的行：短篇小说合集下只返回当前篇目的行；普通/散文形态原样返回 */
export async function loadScopedTableRows(tabId: string, projectId?: string): Promise<TableRow[]> {
  const rows = await db.getTableRows(tabId)
  const scope = await readUiCollectionScope(projectId)
  return scope.pieceScoped ? filterRowsInPiece(rows, scope.pieceId) : rows
}

/** 读卡片：短篇小说合集下只返回当前篇目的卡；普通/散文形态原样返回 */
export async function loadScopedCardRecords(tabId: string, projectId?: string): Promise<CardRecord[]> {
  const cards = await db.getCardRecords(tabId)
  const scope = await readUiCollectionScope(projectId)
  return scope.pieceScoped ? filterRowsInPiece(cards, scope.pieceId) : cards
}
