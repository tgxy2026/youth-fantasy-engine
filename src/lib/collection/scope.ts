/**
 * 合集项目 · 篇目归属（唯一判据，4.1.0）。
 *
 * 规则（主人 2026-12-25 定稿）：
 *   ① 合集项目内**不设公共设定层**：每条表格行 / 卡片必须绑定到**恰好一个**篇目（Volume）；
 *   ② 归属存 `data.__workId`（内部保留键）：随 `data` 一起同步 / 备份 / 冲突比对 / 导入合并，
 *      并复用 `__` 前缀既有「不进 AI / 不进索引 / 不计已填字段」的跳过约定；
 *   ③ 读取只有一条判据：`rowInPiece(data, pieceId)`（严格相等）。缺失 / 空 / 失效 = 「未归属」，
 *      未归属数据不进入任何篇目的列表、检索、引用、召回与 AI 上下文，**绝不当作公共**；
 *   ④ 汇总入口（列表、检索、AI 装配、召回）必须调用这里的函数，禁止各处手写 `__workId` 比较。
 */

export const PIECE_SCOPE_KEY = '__workId'

/** 一行所属的篇目 id（无归属 / 非字符串 / 空串 → ''） */
export function pieceScopeOf(data: Record<string, string> | null | undefined): string {
  if (!data) return ''
  const v = data[PIECE_SCOPE_KEY]
  return typeof v === 'string' ? v.trim() : ''
}

/** 行是否属于指定篇目（严格相等；篇目 id 为空恒返回 false） */
export function rowInPiece(data: Record<string, string> | null | undefined, pieceId: string | null | undefined): boolean {
  const target = (pieceId ?? '').trim()
  if (!target) return false
  return pieceScopeOf(data) === target
}

/** 写入篇目归属（返回新对象，不改原对象）；pieceId 为空则清除归属 */
export function withPieceScope<T extends Record<string, string>>(data: T, pieceId: string): T {
  const id = (pieceId ?? '').trim()
  const next: Record<string, string> = { ...data }
  if (id) next[PIECE_SCOPE_KEY] = id
  else delete next[PIECE_SCOPE_KEY]
  return next as T
}

/** 去掉篇目归属（导出 / 展示给作者 / 复制到普通项目时用；不产生空壳键） */
export function stripPieceScope<T extends Record<string, string>>(data: T): T {
  if (!(PIECE_SCOPE_KEY in data)) return data
  const next: Record<string, string> = { ...data }
  delete next[PIECE_SCOPE_KEY]
  return next as T
}

export type RowScopeState =
  | { kind: 'piece'; pieceId: string }
  | { kind: 'orphan'; pieceId: string }
  | { kind: 'unassigned' }

/**
 * 结合当前项目有效篇目集合判定行的归属状态：
 *   · piece      —— 归属某个仍存在的篇目；
 *   · orphan     —— 归属的篇目已不存在（篇目被删 / 导入缺失）；
 *   · unassigned —— 从未写入归属（缺失 / 空串）。
 * orphan 与 unassigned 都按「未归属」处理：不进任何篇目的数据视图与 AI 上下文。
 */
export function classifyRowScope(data: Record<string, string> | null | undefined, validPieceIds: ReadonlySet<string>): RowScopeState {
  const id = pieceScopeOf(data)
  if (!id) return { kind: 'unassigned' }
  return validPieceIds.has(id) ? { kind: 'piece', pieceId: id } : { kind: 'orphan', pieceId: id }
}

/** 过滤出属于指定篇目的行（缺失/失效归属一律剔除） */
export function filterRowsInPiece<T extends { data?: Record<string, string> }>(
  rows: readonly T[],
  pieceId: string | null | undefined,
): T[] {
  const target = (pieceId ?? '').trim()
  if (!target) return []
  return rows.filter(r => rowInPiece(r.data, target))
}

/** 判断一行是否带归属标记（不论篇目是否有效） */
export function hasPieceScope(data: Record<string, string> | null | undefined): boolean {
  return pieceScopeOf(data).length > 0
}

/**
 * 合集项目内「是否应按篇过滤」的统一入口：
 *   · 普通项目或未指定合集 → false（全部现有行为不变）；
 *   · 合集项目且未指定篇目 → 调用方必须按「无数据」处理（这里返回 pieceId ''，过滤结果自然为空）。
 */
export function scopeForCollection(collectionKind: string | null | undefined, pieceId: string | null | undefined): string {
  return collectionKind === 'short-story' ? (pieceId ?? '').trim() : ''
}
