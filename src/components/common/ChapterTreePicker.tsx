import { useEffect, useMemo, useRef, useState } from 'react'
import { Check, ChevronDown, ChevronRight, Search, X } from 'lucide-react'
import { useVirtualSlice } from '@/components/common/useVirtualSlice'
import { filterTreeGroups, flattenTreeGroups, type FlatTreeRow, type TreeGroup } from '@/lib/outline/chapterTreePicker'

interface Props {
  mode: 'single' | 'multi'
  groups: readonly TreeGroup[]
  selectedIds: ReadonlySet<string>
  onSelectSingle?: (id: string) => void
  onToggleMulti?: (id: string) => void
  onToggleGroupMulti?: (ids: string[], selectAll: boolean) => void
  defaultExpandedGroupId?: string
  emptyText?: string
  placeholder?: string
  maxHeightClass?: string
  disabled?: boolean
}

const ROW_GROUP_H = 30
const ROW_ITEM_H = 34

/**
 * 卷章树状选择器（#4 细纲绑定与 #15 情节推演共用）：
 * 支持关键词防抖筛选、按卷折叠、键盘上下/回车选择，以及 `useVirtualSlice` 虚拟列表。
 */
export function ChapterTreePicker({
  mode,
  groups,
  selectedIds,
  onSelectSingle,
  onToggleMulti,
  onToggleGroupMulti,
  defaultExpandedGroupId,
  emptyText = '暂无可选章节',
  placeholder = '搜索卷名或章节名…',
  maxHeightClass = 'flex-1 min-h-0',
  disabled = false,
}: Props) {
  const [rawQuery, setRawQuery] = useState('')
  const [query, setQuery] = useState('')
  const [collapsed, setCollapsed] = useState<Set<string>>(() => {
    if (!defaultExpandedGroupId || groups.length <= 1) return new Set()
    return new Set(groups.map(g => g.id).filter(id => id !== defaultExpandedGroupId))
  })
  const [activeIndex, setActiveIndex] = useState(-1)
  const scrollRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const t = setTimeout(() => setQuery(rawQuery), 150)
    return () => clearTimeout(t)
  }, [rawQuery])

  // 初次拿到 defaultExpandedGroupId 且当前未手动折叠过时，聚焦默认展开卷（其余卷收起）
  const initExpandedRef = useRef(false)
  useEffect(() => {
    if (initExpandedRef.current || !defaultExpandedGroupId || groups.length <= 1) return
    if (!groups.some(g => g.id === defaultExpandedGroupId)) return
    initExpandedRef.current = true
    setCollapsed(new Set(groups.map(g => g.id).filter(id => id !== defaultExpandedGroupId)))
  }, [defaultExpandedGroupId, groups])

  const filtered = useMemo(() => filterTreeGroups(groups, query), [groups, query])
  const rows: FlatTreeRow[] = useMemo(
    () => flattenTreeGroups(filtered, collapsed, query.trim().length > 0),
    [filtered, collapsed, query],
  )

  const heightAt = (i: number) => (rows[i]?.kind === 'group' ? ROW_GROUP_H : ROW_ITEM_H)
  const slice = useVirtualSlice({
    count: rows.length,
    heightAt,
    scrollRef,
    overscan: 8,
    fallbackVisible: 40,
  })

  const toggleCollapse = (gid: string) => {
    setCollapsed(prev => {
      const next = new Set(prev)
      if (next.has(gid)) next.delete(gid)
      else next.add(gid)
      return next
    })
  }

  const handleRowActivate = (row: FlatTreeRow) => {
    if (disabled) return
    if (row.kind === 'group') {
      toggleCollapse(row.groupId)
      return
    }
    if (mode === 'single') onSelectSingle?.(row.item.id)
    else onToggleMulti?.(row.item.id)
  }

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (rows.length === 0) return
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      const next = Math.min(rows.length - 1, activeIndex + 1)
      setActiveIndex(next)
      slice.ensureVisible(next)
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      const next = Math.max(0, activeIndex - 1)
      setActiveIndex(next)
      slice.ensureVisible(next)
    } else if (e.key === 'Enter' && !e.nativeEvent.isComposing && activeIndex >= 0 && activeIndex < rows.length) {
      e.preventDefault()
      handleRowActivate(rows[activeIndex])
    }
  }

  const selectedVolCount = useMemo(() => {
    if (mode !== 'multi') return 0
    let n = 0
    for (const g of groups) {
      if (g.items.some(it => selectedIds.has(it.id))) n++
    }
    return n
  }, [mode, groups, selectedIds])

  const visibleSlice = rows.slice(slice.start, slice.end)

  return (
    <div className={`flex flex-col min-h-0 ${maxHeightClass}`} onKeyDown={onKeyDown}>
      <div className="p-2 border-b border-ink-700/60 shrink-0 space-y-1.5">
        <div className="relative">
          <Search size={12} className="absolute left-2 top-2 text-ink-500 pointer-events-none" />
          <input
            value={rawQuery}
            onChange={e => { setRawQuery(e.target.value); setActiveIndex(-1) }}
            placeholder={placeholder}
            aria-label={placeholder}
            disabled={disabled}
            className="w-full rounded border border-ink-700 bg-ink-900 pl-7 pr-6 py-1 text-11 text-ink-100 outline-none focus:border-amber/50"
          />
          {rawQuery && (
            <button
              type="button"
              onClick={() => { setRawQuery(''); setQuery('') }}
              aria-label="清空搜索"
              className="absolute right-1.5 top-1.5 text-ink-500 hover:text-ink-200"
            >
              <X size={12} />
            </button>
          )}
        </div>
        {mode === 'multi' && (
          <div className="flex items-center justify-between text-10 text-ink-500 px-0.5">
            <span>已选 <b className="text-amber">{selectedIds.size}</b> 章（{selectedVolCount} 卷）</span>
            {groups.length > 1 && (
              <button
                type="button"
                onClick={() => setCollapsed(prev => prev.size === groups.length ? new Set() : new Set(groups.map(g => g.id)))}
                className="text-ink-400 hover:text-ink-200"
              >
                {collapsed.size === groups.length ? '全部展开' : '全部折叠'}
              </button>
            )}
          </div>
        )}
      </div>

      <div ref={scrollRef} className="flex-1 min-h-0 overflow-y-auto p-1.5" role="listbox" aria-multiselectable={mode === 'multi'}>
        {rows.length === 0 ? (
          <div className="text-11 text-ink-500 px-2 py-3 text-center">
            {query.trim() ? '没有匹配的卷或章节' : emptyText}
          </div>
        ) : (
          <div style={{ paddingTop: slice.topPad, paddingBottom: slice.bottomPad }}>
            {visibleSlice.map((row, offset) => {
              const idx = slice.start + offset
              const isFocused = idx === activeIndex
              if (row.kind === 'group') {
                const isCollapsed = query.trim().length === 0 && collapsed.has(row.groupId)
                const allSelected = mode === 'multi' && row.itemIds.length > 0 && row.itemIds.every(id => selectedIds.has(id))
                return (
                  <div
                    key={`g-${row.groupId}`}
                    style={{ height: ROW_GROUP_H }}
                    className={`flex items-center gap-1 px-1.5 rounded text-11 font-medium text-ink-300 hover:bg-ink-800/70 ${isFocused ? 'ring-1 ring-amber/50' : ''}`}
                  >
                    <button
                      type="button"
                      onClick={() => toggleCollapse(row.groupId)}
                      className="flex-1 min-w-0 flex items-center gap-1 text-left py-1"
                    >
                      {isCollapsed ? <ChevronRight size={12} className="shrink-0 text-ink-500" /> : <ChevronDown size={12} className="shrink-0 text-ink-500" />}
                      <span className="truncate">{row.label}</span>
                      <span className="text-10 text-ink-500 shrink-0">({row.count})</span>
                    </button>
                    {mode === 'multi' && onToggleGroupMulti && (
                      <button
                        type="button"
                        onClick={e => { e.stopPropagation(); onToggleGroupMulti(row.itemIds, !allSelected) }}
                        className="text-10 px-1.5 py-0.5 rounded text-ink-400 hover:text-amber hover:bg-ink-800 shrink-0"
                      >
                        {allSelected ? '清空' : '全选'}
                      </button>
                    )}
                  </div>
                )
              }

              const on = selectedIds.has(row.item.id)
              return (
                <button
                  key={`i-${row.item.id}`}
                  type="button"
                  disabled={disabled}
                  role="option"
                  aria-selected={on}
                  style={{ height: ROW_ITEM_H }}
                  onClick={() => handleRowActivate(row)}
                  className={`w-full text-left px-2 rounded-md flex items-center gap-2 text-12 transition-colors ${
                    on
                      ? 'bg-amber/15 text-amber'
                      : 'text-ink-300 hover:text-ink-100 hover:bg-ink-800'
                  } ${isFocused ? 'ring-1 ring-amber/60' : ''}`}
                >
                  {mode === 'multi' && (
                    <span className={`w-3.5 h-3.5 rounded border flex items-center justify-center shrink-0 ${on ? 'bg-amber border-amber text-ink-900' : 'border-ink-600'}`}>
                      {on && <Check size={10} />}
                    </span>
                  )}
                  <span className="min-w-0 flex-1 truncate">
                    {row.item.label}
                    {row.item.subLabel && <span className="ml-1.5 text-10 text-ink-500">{row.item.subLabel}</span>}
                  </span>
                  {mode === 'single' && on && <Check size={12} className="shrink-0 text-amber" />}
                </button>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}
