/**
 * 卡片列表（CharacterSheet / OutlineSheet）共用的紧凑批量工具头（4.0.2）。
 *
 * 放在 `MasterList` 的 `header` 插槽里：平时只占一个低调的「批量」切换按钮，
 * 进入批量模式后展开紧凑 `BatchActionBar`（全选 / 迁移 / 导出 JSON / 批量删除）。
 */
import { FileUp } from 'lucide-react'
import type { TabDef } from '@/lib/types'
import { BatchActionBar, BatchDangerButton, BatchToggleButton } from '@/components/common/BatchActionBar'

interface Props {
  batchMode: boolean
  busy: boolean
  count: number
  selectedCount: number
  visibleCount: number
  allVisibleSelected: boolean
  moveTargets?: TabDef[]
  onToggleMode: () => void
  onSelectAll: () => void
  onExit: () => void
  onDelete: () => void
  onExportJson: () => void
  onMoveTo?: (tabId: string) => void
}

export function CardBatchHeader({
  batchMode, busy, count, selectedCount, visibleCount, allVisibleSelected,
  moveTargets = [], onToggleMode, onSelectAll, onExit, onDelete, onExportJson, onMoveTo,
}: Props) {
  if (count === 0 && !batchMode) return null
  return (
    <div className="space-y-1.5">
      {!batchMode ? (
        <div className="flex items-center justify-between gap-1">
          <span className="text-10 text-ink-500 tabular-nums">共 {count} 项</span>
          <BatchToggleButton active={false} onClick={onToggleMode} compact label="批量" title="开启批量勾选（删除 / 导出 / 迁移）" />
        </div>
      ) : (
        <BatchActionBar
          compact
          alwaysShow
          selectedCount={selectedCount}
          visibleCount={visibleCount}
          allVisibleSelected={allVisibleSelected}
          onSelectAll={onSelectAll}
          onClear={onExit}
        >
          {moveTargets.length > 0 && onMoveTo && (
            <select
              aria-label="批量迁移角色档位"
              defaultValue=""
              disabled={busy}
              onChange={e => {
                const v = e.target.value
                e.target.value = ''
                if (v) onMoveTo(v)
              }}
              className="h-6 rounded-lg border border-ink-700 bg-ink-800 px-1.5 text-10 text-ink-200 outline-none focus:border-amber/50"
            >
              <option value="">移至…</option>
              {moveTargets.map(t => (
                <option key={t.id} value={t.id}>{t.name}</option>
              ))}
            </select>
          )}
          <button
            type="button"
            disabled={busy}
            onClick={onExportJson}
            title="导出所选为 JSON"
            className="inline-flex items-center gap-1 h-6 px-2 rounded-lg border border-ink-700 bg-ink-800/80 text-10 text-ink-300 hover:text-ink-100 hover:border-ink-600 disabled:opacity-45 transition-colors"
          >
            <FileUp size={10} /> 导出
          </button>
          <BatchDangerButton
            compact
            label={`删除(${selectedCount})`}
            busy={busy}
            onClick={onDelete}
          />
        </BatchActionBar>
      )}
    </div>
  )
}
