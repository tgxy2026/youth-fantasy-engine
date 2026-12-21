/**
 * 表格页签 · 批量勾选与批量操作 hook（4.0.2）。
 *
 * 覆盖：
 *   · 多选 / 全选当前筛选 / Shift+点击区间连选 / 切表切项目自动清空；
 *   · 批量删除（串行 await、汇总编号引用提醒、清理 AI 补全草稿、诚实回报部分失败）；
 *   · 批量修改字段（复用 `setCellDraft`，保留脏标记 / 校验 / Ctrl+S 统一落盘）；
 *   · 批量导出 CSV（仅导选中行，与全表 CSV 同口径）；
 *   · 复制所选清单（编号 + 主列，便于贴进大纲 / 对话）。
 */
import { useCallback, useMemo, useState } from 'react'
import type { TabDef, TableRow } from '@/lib/types'
import { deleteTableRow } from '@/lib/db'
import { countCodeRefs, codeRefWarning } from '@/lib/app/codeRefs'
import { clearFreeDraft } from '@/lib/editor/freeDraft'
import { exportRowsCsv } from '@/lib/storage/tableIO'
import { downloadBlob } from '@/lib/storage/zip'
import { atlasDisplayValue } from '@/lib/atlas/schema'
import type { AtlasColumn } from '@/lib/atlas/columns'
import { confirmDialog, copyText, showToast } from '@/components/dialogs/dialogs'
import { useBatchSelection } from '@/components/common/useBatchSelection'
import { AI_ORIGIN_KEY, clearAiField, hasAiField } from '@/lib/ai/aiOrigin'

interface Args {
  tab: TabDef
  ownerKey: string
  isMaster: boolean
  rows: TableRow[]
  visibleRows: TableRow[]
  drafts: Record<string, Record<string, string>>
  codeCol?: string
  effectiveColumns: AtlasColumn[]
  colLabelOf: (col: AtlasColumn) => string
  cellVal: (row: TableRow, col: string) => string
  setCellDraft: (rowId: string, col: string, value: string, opts?: { skipAiGuard?: boolean }) => void
  onSaveNow?: () => Promise<boolean>
  setRows: (action: TableRow[] | ((prev: TableRow[]) => TableRow[])) => void
  setDrafts: (action: Record<string, Record<string, string>> | ((prev: Record<string, Record<string, string>>) => Record<string, Record<string, string>>)) => void
}

export function useTableBatchSelection({
  tab, ownerKey, isMaster, rows, visibleRows, drafts, codeCol,
  effectiveColumns, colLabelOf, cellVal, setCellDraft, onSaveNow, setRows, setDrafts,
}: Args) {
  const [deleting, setDeleting] = useState(false)
  const allIds = useMemo(() => rows.map(r => r.id), [rows])
  const visibleIds = useMemo(() => visibleRows.map(r => r.id), [visibleRows])

  const sel = useBatchSelection({
    ownerKey: `${ownerKey}::${tab.id}`,
    allIds,
    visibleIds,
    enabled: !isMaster,
  })
  const { selectedIds, removeIds } = sel

  const selectedRows = useMemo(
    () => rows.filter(r => selectedIds.has(r.id)),
    [rows, selectedIds],
  )

  const batchDelete = useCallback(async () => {
    if (isMaster || deleting || selectedIds.size === 0) return
    const targets = rows.filter(r => selectedIds.has(r.id))
    if (!targets.length) return

    // 若本表含编号列，汇总检查前 5 条有引用的编号，只弹窗提示一次。
    const refNotes: string[] = []
    if (codeCol) {
      let extraRefCount = 0
      for (const target of targets) {
        const code = ((drafts[target.id]?.[codeCol] ?? target.data[codeCol] ?? '') as string).trim()
        if (!code) continue
        try {
          const refs = await countCodeRefs(code, { tabId: tab.id, rowId: target.id })
          const warn = codeRefWarning(code, refs).trim()
          if (warn) {
            if (refNotes.length < 5) refNotes.push(warn)
            else extraRefCount++
          }
        } catch { /* 引用检查失败不阻断用户删除 */ }
      }
      if (extraRefCount > 0) refNotes.push(`……另有 ${extraRefCount} 条带引用`)
    }

    const refHint = refNotes.length > 0 ? `\n\n引用提示：\n${refNotes.join('\n')}` : ''
    const ok = await confirmDialog({
      title: `批量删除「${tab.name}」`,
      message: `确定删除已选中的 ${targets.length} 条记录？此操作不可撤销。${refHint}`,
      confirmText: `删除 ${targets.length} 条`,
      danger: true,
    })
    if (!ok) return

    setDeleting(true)
    const deletedIds = new Set<string>()
    let failedCount = 0
    try {
      for (const row of targets) {
        void clearFreeDraft(`row::${tab.id}::${row.id}`)
        try {
          await deleteTableRow(row.id)
          deletedIds.add(row.id)
        } catch {
          failedCount++
        }
      }
      if (deletedIds.size > 0) {
        setRows(prev => prev.filter(r => !deletedIds.has(r.id)))
        setDrafts(prev => {
          const next = { ...prev }
          for (const id of deletedIds) delete next[id]
          return next
        })
        removeIds(deletedIds)
      }
      if (failedCount > 0) {
        showToast(`已删除 ${deletedIds.size} 条，有 ${failedCount} 条没能删掉（已保留勾选），请重试`, 'error')
      } else {
        showToast(`已批量删除 ${deletedIds.size} 条记录`, 'success')
      }
    } finally {
      setDeleting(false)
    }
  }, [isMaster, deleting, selectedIds, rows, codeCol, drafts, tab.id, tab.name, setRows, setDrafts, removeIds])

  const batchUpdateField = useCallback((colName: string, mode: 'set' | 'clear', value: string, saveNow = false) => {
    if (isMaster || selectedRows.length === 0) return
    const nextVal = mode === 'clear' ? '' : value
    const aiRows = selectedRows.filter(row => {
      const merged = { ...row.data, ...(drafts[row.id] ?? {}) }
      return hasAiField(merged, colName) !== null && String(merged[colName] ?? '') !== nextVal
    })
    const apply = async (clearOrigin: boolean) => {
      for (const row of selectedRows) {
        setCellDraft(row.id, colName, nextVal, { skipAiGuard: true })
        if (clearOrigin) {
          const merged = { ...row.data, ...(drafts[row.id] ?? {}) }
          if (hasAiField(merged, colName)) {
            const cleaned = clearAiField(merged, colName)
            setCellDraft(row.id, AI_ORIGIN_KEY, cleaned[AI_ORIGIN_KEY] ?? '', { skipAiGuard: true })
          }
        }
      }
      const col = effectiveColumns.find(c => c.name === colName)
      const label = col ? colLabelOf(col) : colName
      if (saveNow && onSaveNow) {
        const saved = await onSaveNow()
        if (saved) {
          showToast(
            mode === 'clear'
              ? `已清空并保存 ${selectedRows.length} 行的「${label}」`
              : `已修改并保存 ${selectedRows.length} 行的「${label}」`,
            'success',
          )
        }
        return
      }
      showToast(
        mode === 'clear'
          ? `已清空 ${selectedRows.length} 行的「${label}」（请点「保存」或 Ctrl+S 生效）`
          : `已修改 ${selectedRows.length} 行的「${label}」（请点「保存」或 Ctrl+S 生效）`,
        'info',
        4500,
      )
    }
    if (aiRows.length === 0) {
      void apply(false)
      return
    }
    const col = effectiveColumns.find(c => c.name === colName)
    const label = col ? colLabelOf(col) : colName
    void confirmDialog({
      title: '是否移除批量修改字段的 AI 标识？',
      message: `所选 ${selectedRows.length} 行中有 ${aiRows.length} 行的「${label}」带有 AI 生成标识。\n\n批量修改后是否一并移除这些行的「${label}」AI 标识？`,
      confirmText: '移除 AI 标识',
      cancelText: '保留标识',
    }).then(remove => void apply(remove))
  }, [isMaster, selectedRows, drafts, setCellDraft, onSaveNow, effectiveColumns, colLabelOf])

  const batchExportCsv = useCallback(() => {
    if (!selectedRows.length) return
    const columns = effectiveColumns.map(col => ({ name: col.name, label: colLabelOf(col) }))
    const textOf = (name: string, raw: string) => {
      const col = effectiveColumns.find(c => c.name === name)
      return col?.atlasField ? atlasDisplayValue(col.atlasField, raw) : raw
    }
    const mergedRows = selectedRows.map(row => ({
      ...row,
      data: { ...row.data, ...(drafts[row.id] ?? {}) },
    }))
    const csv = exportRowsCsv(tab, mergedRows, { columns, textOf })
    downloadBlob(`${tab.name}-已选${mergedRows.length}条.csv`, new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8' }))
    showToast(`已导出所选 ${mergedRows.length} 条记录（CSV）`, 'success')
  }, [selectedRows, effectiveColumns, colLabelOf, drafts, tab])

  const batchCopyList = useCallback(() => {
    if (!selectedRows.length) return
    const mainCol = tab.displayCol || effectiveColumns.find(c => c.name !== codeCol)?.name
    const lines = selectedRows.map(row => {
      const code = codeCol ? cellVal(row, codeCol).trim() : ''
      const main = mainCol ? cellVal(row, mainCol).trim() : row.id
      return code && mainCol !== codeCol ? `${code}\t${main}` : (main || code || row.id)
    })
    void copyText(lines.join('\n'), `已复制 ${lines.length} 条记录清单`)
  }, [selectedRows, tab.displayCol, effectiveColumns, codeCol, cellVal])

  return {
    selectedIds: sel.selectedIds,
    selectedRows,
    selectedCount: selectedRows.length,
    selectedVisibleCount: sel.selectedVisibleCount,
    visibleCount: sel.visibleCount,
    allVisibleSelected: sel.allVisibleSelected,
    someVisibleSelected: sel.someVisibleSelected,
    deleting,
    toggleRow: sel.toggle,
    toggleMany: sel.toggleMany,
    toggleAllVisible: sel.toggleAllVisible,
    selectAllVisible: sel.selectAllVisible,
    clearSelection: sel.clear,
    batchDelete,
    batchUpdateField,
    batchExportCsv,
    batchCopyList,
  }
}
