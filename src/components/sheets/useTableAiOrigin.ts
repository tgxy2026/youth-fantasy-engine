/**
 * 表格页签 · AI 来源标识交互（4.0.2）
 *
 * - `guardManualEdit`：手动编辑带 AI 标识的单元格时，防抖确认「是否移除该字段的 AI 标识」；
 *   确认后只清掉这一格的来源并随草稿落库，其余仍带 AI 标识的字段保持不变。
 * - `markDraftFields`：AI 补全本行 / 整理写回草稿后，把本次产出的字段来源写进同一行的草稿补丁
 *   （`__aiOrigin__` 内部键），保存时随行数据一起落库，不另建队列。
 */
import { useCallback } from 'react'
import type { Dispatch, MutableRefObject, SetStateAction } from 'react'
import type { AiModeTag, TableRow } from '@/lib/types'
import { useAiOriginGuard } from '@/components/common/AiOriginBadge'
import { AI_ORIGIN_KEY, clearAiField, hasAiField, markAiFields } from '@/lib/ai/aiOrigin'

type DraftMap = Record<string, Record<string, string>>

export function useTableAiOrigin({
  tabId, rowsRef, draftsRef, setDrafts,
}: {
  tabId: string
  rowsRef: MutableRefObject<TableRow[]>
  draftsRef: MutableRefObject<DraftMap>
  setDrafts: Dispatch<SetStateAction<DraftMap>>
}) {
  const { schedulePrompt } = useAiOriginGuard()

  const putOriginIntoDrafts = useCallback((rowId: string, nextData: Record<string, string>) => {
    setDrafts(prev => ({
      ...prev,
      [rowId]: { ...(prev[rowId] ?? {}), [AI_ORIGIN_KEY]: nextData[AI_ORIGIN_KEY] ?? '' },
    }))
  }, [setDrafts])

  /** 手动编辑单元格前的守卫：有 AI 标识且值确实变化才询问 */
  const guardManualEdit = useCallback((rowId: string, colName: string, nextValue: string) => {
    if (colName === AI_ORIGIN_KEY) return
    const row = rowsRef.current.find(r => r.id === rowId)
    if (!row) return
    const patch = draftsRef.current[rowId] ?? {}
    const effective: Record<string, string> = { ...row.data, ...patch }
    const origin = hasAiField(effective, colName)
    if (!origin) return
    if (String(effective[colName] ?? '') === String(nextValue ?? '')) return
    schedulePrompt({
      sessionKey: `table:${tabId}:${rowId}:${colName}`,
      fieldLabel: colName,
      mode: origin,
      onConfirmRemove: () => {
        const latest = rowsRef.current.find(r => r.id === rowId)
        const current: Record<string, string> = { ...(latest?.data ?? {}), ...(draftsRef.current[rowId] ?? {}) }
        putOriginIntoDrafts(rowId, clearAiField(current, colName))
      },
    })
  }, [tabId, rowsRef, draftsRef, schedulePrompt, putOriginIntoDrafts])

  /** AI 补全写入草稿的字段：把来源记入草稿补丁（保存时随行落库） */
  const markDraftFields = useCallback((rowId: string, keys: readonly string[], mode: AiModeTag) => {
    if (!keys.length) return
    const row = rowsRef.current.find(r => r.id === rowId)
    const current: Record<string, string> = { ...(row?.data ?? {}), ...(draftsRef.current[rowId] ?? {}) }
    putOriginIntoDrafts(rowId, markAiFields(current, keys, mode))
  }, [rowsRef, draftsRef, putOriginIntoDrafts])

  return { guardManualEdit, markDraftFields }
}
