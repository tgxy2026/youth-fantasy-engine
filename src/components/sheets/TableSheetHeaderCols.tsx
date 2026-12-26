import type { Dispatch, MouseEvent, SetStateAction } from 'react'
import { SABC_LABELS } from '@/lib/schema'
import type { AtlasColumn } from '@/lib/atlas/columns'
import { columnIsLive, type ColumnWindow } from '@/lib/sheets/columnWindow'

interface HeaderColsProps {
  effectiveColumns: AtlasColumn[]
  columnWindow: ColumnWindow
  widthOf: (name: string) => number | undefined
  colLabelOf: (col: AtlasColumn) => string
  colTitleOf: (col: AtlasColumn) => string | undefined
  colFilters: Record<string, string>
  setColFilters: Dispatch<SetStateAction<Record<string, string>>>
  filterOptionsOf: (col: AtlasColumn) => string[]
  onResizeStart: (e: MouseEvent, name: string) => void
}

/** 表格页签的表头数据列（支持横向窗口占位、筛选输入框/下拉与列宽拖拽） */
export default function TableSheetHeaderCols({
  effectiveColumns,
  columnWindow,
  widthOf,
  colLabelOf,
  colTitleOf,
  colFilters,
  setColFilters,
  filterOptionsOf,
  onResizeStart,
}: HeaderColsProps) {
  return (
    <>
      {effectiveColumns.map((col, colIndex) => !columnIsLive(colIndex, columnWindow) ? (
        <th key={col.name} data-workspace-column={col.name} aria-hidden className="bg-ink-800 border-r border-ink-700/35 last:border-r-0 px-2.5 py-2 align-middle text-left text-ink-200 text-12 font-semibold whitespace-nowrap relative" style={{ width: widthOf(col.name) }}>
          <div className="truncate opacity-60" title={colTitleOf(col)}>{colLabelOf(col)}</div>
          <div className="mt-1.5 h-7" />
        </th>
      ) : (
        <th key={col.name} data-workspace-column={col.name} className="bg-ink-800 border-r border-ink-700/35 last:border-r-0 px-2.5 py-2 align-middle text-left text-ink-200 text-12 font-semibold whitespace-nowrap relative" style={{ width: widthOf(col.name) }}>
          <div className="truncate" title={colTitleOf(col)}>{colLabelOf(col)}</div>
          {col.type === 'select' && col.options ? (
            <select
              value={colFilters[col.name] ?? ''}
              onChange={e => setColFilters(prev => ({ ...prev, [col.name]: e.target.value }))}
              className="mt-1.5 w-full h-7 !py-0 text-11 px-1.5 rounded-md bg-ink-900/75 border border-ink-700/80 text-ink-100 outline-none focus:border-amber/50 transition-colors"
            >
              <option value="">全部</option>
              {filterOptionsOf(col).map(opt => (
                <option key={opt} value={opt}>{SABC_LABELS[opt] ?? opt}</option>
              ))}
            </select>
          ) : (
            <input
              value={colFilters[col.name] ?? ''}
              onChange={e => setColFilters(prev => ({ ...prev, [col.name]: e.target.value }))}
              placeholder="筛选"
              className="mt-1.5 w-full h-7 !py-0 text-11 px-2 rounded-md bg-ink-900/75 border border-ink-700/80 text-ink-100 placeholder:text-ink-500 outline-none focus:border-amber/50 transition-colors"
            />
          )}
          <div
            onMouseDown={e => onResizeStart(e, col.name)}
            data-nodrag
            className="absolute top-0 right-0 h-full w-1.5 cursor-col-resize hover:bg-amber/30 transition-colors"
            title="拖拽调整列宽"
          />
        </th>
      ))}
    </>
  )
}
