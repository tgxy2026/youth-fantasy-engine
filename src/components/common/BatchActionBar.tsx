/**
 * 全站通用批量操作栏与辅助控件（4.0.2）。
 *
 * 视觉风格统一：
 *   · 琥珀微光描边 + 半透明磨砂底色（适配 9 套深浅主题）；
 *   · 危险按钮遵循「常态中性、悬停才红」红线，避免危险色常驻压住页面重点；
 *   · `compact` 模式专为窄侧栏（角色/大纲列表、章节树、地图范围）优化，不溢出、不乱折行。
 */
import type { ReactNode } from 'react'
import { CheckSquare, ListChecks, Trash2, X } from 'lucide-react'
import { Button } from '@/components/common/Button'

interface BarProps {
  selectedCount: number
  visibleCount: number
  allVisibleSelected: boolean
  onSelectAll: () => void
  onClear: () => void
  compact?: boolean
  /** 即使 selectedCount === 0 也保持显示（适用于侧栏显式开启批量模式时展示「全选 / 退出」） */
  alwaysShow?: boolean
  unit?: string
  className?: string
  children?: ReactNode
}

export function BatchActionBar({
  selectedCount, visibleCount, allVisibleSelected, onSelectAll, onClear,
  compact = false, alwaysShow = false, unit = '条', className = '', children,
}: BarProps) {
  if (selectedCount <= 0 && !alwaysShow) return null

  if (compact) {
    return (
      <div
        role="region"
        aria-label="批量操作栏"
        className={`rounded-lg border border-amber/35 bg-ink-850/95 backdrop-blur-sm px-2 py-1.5 text-11 shadow-sm space-y-1.5 ${className}`}
      >
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="inline-flex items-center gap-1 font-medium text-amber tabular-nums shrink-0">
            <CheckSquare size={12} />
            已选 {selectedCount}
          </span>
          {visibleCount > 0 && (
            <button
              type="button"
              onClick={allVisibleSelected ? onClear : onSelectAll}
              className="text-10 text-ink-300 hover:text-amber transition-colors px-1 py-0.5 rounded hover:bg-ink-800 shrink-0"
            >
              {allVisibleSelected ? '清空' : `全选(${visibleCount})`}
            </button>
          )}
          <button
            type="button"
            onClick={onClear}
            title="退出批量 / 取消选择"
            aria-label="取消选择"
            className="ml-auto text-ink-500 hover:text-ink-200 p-0.5 rounded hover:bg-ink-800 transition-colors shrink-0"
          >
            <X size={12} />
          </button>
        </div>
        {selectedCount > 0 && children && (
          <div className="flex flex-wrap items-center gap-1">
            {children}
          </div>
        )}
      </div>
    )
  }

  return (
    <div
      role="region"
      aria-label="批量操作栏"
      className={`flex flex-wrap items-center gap-2 rounded-xl border border-amber/35 bg-ink-850/95 backdrop-blur-sm px-3 py-2 text-12 shadow-sm ${className}`}
    >
      <span className="inline-flex items-center gap-1.5 font-medium text-amber tabular-nums">
        <CheckSquare size={14} />
        已选 {selectedCount} {unit}
      </span>
      {!allVisibleSelected && visibleCount > selectedCount && (
        <Button
          variant="bare"
          size="sm"
          onClick={onSelectAll}
          className="text-11 text-ink-300 hover:text-amber px-2 py-1 rounded hover:bg-ink-800 transition-colors"
        >
          全选当前筛选（{visibleCount}）
        </Button>
      )}
      <div className="ml-auto flex flex-wrap items-center gap-1.5">
        {children}
        <Button
          variant="bare"
          iconOnly
          size="xs"
          onClick={onClear}
          title="取消选择"
          aria-label="取消选择"
          className="text-ink-500 hover:text-ink-200 ml-0.5"
        >
          <X size={14} />
        </Button>
      </div>
    </div>
  )
}

/** 批量删除按钮：常态中性、悬停变红（红线：危险色不常驻）。 */
export function BatchDangerButton({
  label, busy = false, disabled = false, compact = false, onClick, title,
}: {
  label: string
  busy?: boolean
  disabled?: boolean
  compact?: boolean
  onClick: () => void
  title?: string
}) {
  return (
    <button
      type="button"
      disabled={disabled || busy}
      onClick={onClick}
      title={title ?? label}
      className={`inline-flex items-center gap-1 rounded-lg border border-ink-700 bg-ink-800/80 text-ink-300 hover:text-danger hover:border-danger/40 hover:bg-danger/10 disabled:opacity-45 disabled:cursor-not-allowed transition-colors ${
        compact ? 'px-2 h-6 text-10' : 'px-2.5 h-8 text-12'
      }`}
    >
      <Trash2 size={compact ? 11 : 12} />
      <span>{busy ? '处理中…' : label}</span>
    </button>
  )
}

/** 窄侧栏「批量」模式开关按钮。 */
export function BatchToggleButton({
  active, onClick, disabled = false, title = '切换批量选择模式', label, compact = false,
}: {
  active: boolean
  onClick: () => void
  disabled?: boolean
  title?: string
  label?: string
  compact?: boolean
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      title={title}
      aria-label={label ?? title}
      aria-pressed={active}
      className={`inline-flex items-center gap-1 rounded-lg border transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${
        compact ? 'h-6 px-1.5 text-10' : 'h-7 px-2 text-11'
      } ${
        active
          ? 'border-amber/45 bg-amber/15 text-amber font-medium'
          : 'border-ink-700 bg-ink-800/70 text-ink-400 hover:text-ink-100 hover:border-ink-600'
      }`}
    >
      <ListChecks size={compact ? 11 : 12} />
      {label && <span>{label}</span>}
    </button>
  )
}

/** 统一风格的紧凑勾选框（阻止冒泡并支持 Shift+Click 连选）。 */
export function BatchCheckbox({
  checked, indeterminate = false, onToggle, label, className = '',
}: {
  checked: boolean
  indeterminate?: boolean
  onToggle: (shiftKey: boolean) => void
  label: string
  className?: string
}) {
  return (
    <input
      type="checkbox"
      checked={checked}
      ref={el => { if (el) el.indeterminate = indeterminate }}
      aria-label={label}
      onChange={() => { /* 统一在 onClick 读取 shiftKey */ }}
      onClick={e => {
        e.stopPropagation()
        onToggle(e.shiftKey)
      }}
      className={`h-3.5 w-3.5 rounded border-ink-600 bg-ink-900 accent-amber cursor-pointer shrink-0 ${className}`}
    />
  )
}
