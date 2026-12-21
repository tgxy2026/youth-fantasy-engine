/**
 * 表格页签 · 批量操作条与「批量修改字段」弹窗（4.0.2）。
 *
 * 仅在有勾选行时出现；支持：
 *   · 批量修改字段（排除隐藏列与自动编号列，按列类型自动切下拉 / 引用 / 历法 / 文本）；
 *   · 导出所选 CSV；
 *   · 复制所选清单；
 *   · 批量删除（常态中性、悬停变红，避免危险色常驻）。
 */
import { useEffect, useMemo, useState } from 'react'
import { Copy, Edit3, FileUp } from 'lucide-react'
import type { TabDef } from '@/lib/types'
import { SABC_LABELS } from '@/lib/schema'
import { Button } from '@/components/common/Button'
import { BatchActionBar, BatchDangerButton } from '@/components/common/BatchActionBar'
import { Modal } from '@/components/dialogs/Modal'
import type { AtlasColumn } from '@/lib/atlas/columns'

interface Props {
  tab: TabDef
  selectedCount: number
  visibleCount: number
  allVisibleSelected: boolean
  deleting: boolean
  /** 表头「批量处理」开关是否开启：开启后即使尚未勾选也展示操作栏（可全选 / 退出） */
  batchMode?: boolean
  /** 退出批量模式（清空勾选 + 收起勾选框） */
  onExitBatch?: () => void
  editableColumns: AtlasColumn[]
  colLabelOf: (col: AtlasColumn) => string
  filterOptionsOf: (col: AtlasColumn) => string[]
  refOptions: Record<string, string[]>
  calendars: string[]
  onSelectAllVisible: () => void
  onClearSelection: () => void
  onBatchDelete: () => void
  onBatchUpdateField: (colName: string, mode: 'set' | 'clear', value: string, saveNow?: boolean) => void
  onBatchExportCsv: () => void
  onBatchCopyList: () => void
}

export default function TableBatchBar({
  tab, selectedCount, visibleCount, allVisibleSelected, deleting,
  batchMode = false, onExitBatch,
  editableColumns, colLabelOf, filterOptionsOf, refOptions, calendars,
  onSelectAllVisible, onClearSelection, onBatchDelete, onBatchUpdateField,
  onBatchExportCsv, onBatchCopyList,
}: Props) {
  const [editOpen, setEditOpen] = useState(false)

  if (selectedCount <= 0 && !batchMode) return null
  const hasSelection = selectedCount > 0

  return (
    <>
      <BatchActionBar
        selectedCount={selectedCount}
        visibleCount={visibleCount}
        allVisibleSelected={allVisibleSelected}
        onSelectAll={onSelectAllVisible}
        onClear={batchMode && onExitBatch ? onExitBatch : onClearSelection}
        alwaysShow={batchMode}
        className="mb-3"
      >
        {hasSelection && editableColumns.length > 0 && (
          <Button
            variant="secondary"
            size="sm"
            onClick={() => setEditOpen(true)}
            title="批量修改选中行的字段（默认写入草稿，弹窗内也可直接「应用并保存」）"
            className="flex items-center gap-1"
          >
            <Edit3 size={12} /> 批量改字段（草稿）
          </Button>
        )}
        {hasSelection && (
          <Button variant="secondary" size="sm" onClick={onBatchExportCsv} className="flex items-center gap-1">
            <FileUp size={12} /> 导出所选
          </Button>
        )}
        {hasSelection && (
          <Button variant="secondary" size="sm" onClick={onBatchCopyList} className="flex items-center gap-1">
            <Copy size={12} /> 复制清单
          </Button>
        )}
        {hasSelection && (
          <BatchDangerButton
            label={`批量删除 (${selectedCount})`}
            busy={deleting}
            onClick={onBatchDelete}
          />
        )}
      </BatchActionBar>

      {hasSelection && editOpen && (
        <BatchEditFieldModal
          tab={tab}
          selectedCount={selectedCount}
          columns={editableColumns}
          colLabelOf={colLabelOf}
          filterOptionsOf={filterOptionsOf}
          refOptions={refOptions}
          calendars={calendars}
          onClose={() => setEditOpen(false)}
          onSubmit={(colName, mode, value, saveNow) => {
            onBatchUpdateField(colName, mode, value, saveNow)
            setEditOpen(false)
          }}
        />
      )}
    </>
  )
}

function BatchEditFieldModal({
  tab, selectedCount, columns, colLabelOf, filterOptionsOf, refOptions, calendars, onClose, onSubmit,
}: {
  tab: TabDef
  selectedCount: number
  columns: AtlasColumn[]
  colLabelOf: (col: AtlasColumn) => string
  filterOptionsOf: (col: AtlasColumn) => string[]
  refOptions: Record<string, string[]>
  calendars: string[]
  onClose: () => void
  onSubmit: (colName: string, mode: 'set' | 'clear', value: string, saveNow?: boolean) => void
}) {
  const defaultCol = columns.find(c => c.type === 'select' || c.type === 'tableRef')?.name ?? columns[0]?.name ?? ''
  const [colName, setColName] = useState(defaultCol)
  const [mode, setMode] = useState<'set' | 'clear'>('set')
  const [value, setValue] = useState('')

  const activeCol = useMemo(() => columns.find(c => c.name === colName), [columns, colName])
  useEffect(() => { setValue('') }, [colName])

  const options = useMemo(() => {
    if (!activeCol) return []
    if (activeCol.type === 'select' && activeCol.options) return filterOptionsOf(activeCol)
    if (activeCol.type === 'tableRef' && activeCol.refTab) return refOptions[activeCol.refTab] ?? []
    if (activeCol.calendar) return calendars
    return []
  }, [activeCol, filterOptionsOf, refOptions, calendars])

  const isSelectInput = !!activeCol && (activeCol.type === 'select' || activeCol.type === 'tableRef' || activeCol.calendar) && options.length > 0

  return (
    <Modal open onClose={onClose} title={`批量修改字段 · ${tab.name}`} icon={<Edit3 size={16} />} width={460}>
      <div className="space-y-3.5 text-12">
        <p className="text-11 text-ink-400 leading-relaxed">
          将同时修改已选中的 <b className="text-amber">{selectedCount}</b> 行。改动会先进入编辑草稿，可核对后点「保存」（或 <kbd className="font-mono text-10">Ctrl+S</kbd>）生效。
        </p>
        <label className="block">
          <span className="text-11 text-ink-400">目标列</span>
          <select
            value={colName}
            onChange={e => setColName(e.target.value)}
            className="mt-1 w-full rounded-lg border border-ink-700 bg-ink-900 px-2.5 py-1.5 text-12 text-ink-100 outline-none focus:border-amber/50"
          >
            {columns.map(col => (
              <option key={col.name} value={col.name}>{colLabelOf(col)}</option>
            ))}
          </select>
        </label>
        <div className="flex items-center gap-3">
          <label className="inline-flex items-center gap-1.5 text-ink-200 cursor-pointer">
            <input type="radio" name="batch-mode" checked={mode === 'set'} onChange={() => setMode('set')} />
            设为新值
          </label>
          <label className="inline-flex items-center gap-1.5 text-ink-200 cursor-pointer">
            <input type="radio" name="batch-mode" checked={mode === 'clear'} onChange={() => setMode('clear')} />
            清空该列
          </label>
        </div>
        {mode === 'set' && (
          <label className="block">
            <span className="text-11 text-ink-400">新值</span>
            {isSelectInput ? (
              <select
                value={value}
                onChange={e => setValue(e.target.value)}
                className="mt-1 w-full rounded-lg border border-ink-700 bg-ink-900 px-2.5 py-1.5 text-12 text-ink-100 outline-none focus:border-amber/50"
              >
                <option value="">（请选择）</option>
                {options.map(opt => (
                  <option key={opt} value={opt}>{SABC_LABELS[opt] ?? opt}</option>
                ))}
              </select>
            ) : (
              <input
                value={value}
                onChange={e => setValue(e.target.value)}
                placeholder="输入要批量写入的内容"
                className="mt-1 w-full rounded-lg border border-ink-700 bg-ink-900 px-2.5 py-1.5 text-12 text-ink-100 outline-none focus:border-amber/50"
              />
            )}
          </label>
        )}
        <div className="flex justify-end gap-2 pt-1">
          <Button variant="secondary" size="md" onClick={onClose}>取消</Button>
          <Button
            variant="secondary"
            size="md"
            disabled={!colName || (mode === 'set' && !value)}
            onClick={() => onSubmit(colName, mode, value, false)}
          >
            仅写入草稿
          </Button>
          <Button
            variant="primary"
            size="md"
            disabled={!colName || (mode === 'set' && !value)}
            onClick={() => onSubmit(colName, mode, value, true)}
          >
            应用并保存 ({selectedCount} 行)
          </Button>
        </div>
      </div>
    </Modal>
  )
}
