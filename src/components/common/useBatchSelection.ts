/**
 * 全站通用批量勾选 hook（4.0.2）。
 *
 * 复用范围：表格页签、图鉴卡片墙、角色/设定卡列表、大纲卡列表、章节树、回收站、地图范围列表。
 * 特性：
 *   · 单选切换 / Shift+点击区间连选 / 分组切换 / 全选当前可见项；
 *   · `ownerKey` 变化（切换项目 / 页签 / 地图）时自动清空，防跨上下文误操作；
 *   · 源集合 `allIds` 变化时自动剔除已删除或不存在的陈旧 ID。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

interface Options {
  /** 用于自动清空勾选的归属键（如 `projectId::tabId` 或 `mapId`） */
  ownerKey: string
  /** 当前仍存在的所有条目 ID（用于清理陈旧勾选） */
  allIds: readonly string[]
  /** 当前可见 / 筛选后的条目 ID（用于全选与 Shift 连选） */
  visibleIds: readonly string[]
  /** 是否启用（关闭时忽略勾选并清空） */
  enabled?: boolean
}

export function useBatchSelection({ ownerKey, allIds, visibleIds, enabled = true }: Options) {
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set())
  const lastAnchorRef = useRef<string | null>(null)

  // 切换归属上下文时清空勾选
  useEffect(() => {
    setSelectedIds(new Set())
    lastAnchorRef.current = null
  }, [ownerKey, enabled])

  // 自动剔除已不存在的陈旧 ID
  useEffect(() => {
    if (selectedIds.size === 0) return
    const alive = new Set(allIds)
    let changed = false
    const next = new Set<string>()
    for (const id of selectedIds) {
      if (alive.has(id)) next.add(id)
      else changed = true
    }
    if (changed) setSelectedIds(next)
  }, [allIds, selectedIds])

  const selectedVisibleCount = useMemo(() => {
    let n = 0
    for (const id of visibleIds) if (selectedIds.has(id)) n++
    return n
  }, [visibleIds, selectedIds])

  const allVisibleSelected = visibleIds.length > 0 && selectedVisibleCount === visibleIds.length
  const someVisibleSelected = selectedVisibleCount > 0 && selectedVisibleCount < visibleIds.length

  const toggle = useCallback((id: string, shiftKey = false) => {
    if (!enabled) return
    setSelectedIds(prev => {
      const next = new Set(prev)
      if (shiftKey && lastAnchorRef.current && lastAnchorRef.current !== id) {
        const a = visibleIds.indexOf(lastAnchorRef.current)
        const b = visibleIds.indexOf(id)
        if (a >= 0 && b >= 0) {
          const [start, end] = a < b ? [a, b] : [b, a]
          const shouldSelect = !prev.has(id)
          for (let i = start; i <= end; i++) {
            if (shouldSelect) next.add(visibleIds[i])
            else next.delete(visibleIds[i])
          }
          lastAnchorRef.current = id
          return next
        }
      }
      if (next.has(id)) next.delete(id)
      else next.add(id)
      lastAnchorRef.current = id
      return next
    })
  }, [enabled, visibleIds])

  const toggleMany = useCallback((ids: readonly string[], forceSelect?: boolean) => {
    if (!enabled || !ids.length) return
    setSelectedIds(prev => {
      const next = new Set(prev)
      const allIn = ids.every(id => prev.has(id))
      const shouldSelect = forceSelect ?? !allIn
      for (const id of ids) {
        if (shouldSelect) next.add(id)
        else next.delete(id)
      }
      return next
    })
  }, [enabled])

  const toggleAllVisible = useCallback(() => {
    toggleMany(visibleIds)
  }, [toggleMany, visibleIds])

  const selectAllVisible = useCallback(() => {
    toggleMany(visibleIds, true)
  }, [toggleMany, visibleIds])

  const clear = useCallback(() => {
    setSelectedIds(new Set())
    lastAnchorRef.current = null
  }, [])

  const removeIds = useCallback((ids: Iterable<string>) => {
    setSelectedIds(prev => {
      const next = new Set(prev)
      let changed = false
      for (const id of ids) {
        if (next.delete(id)) changed = true
      }
      return changed ? next : prev
    })
  }, [])

  return {
    selectedIds,
    selectedCount: selectedIds.size,
    selectedVisibleCount,
    visibleCount: visibleIds.length,
    allVisibleSelected,
    someVisibleSelected,
    toggle,
    toggleMany,
    toggleAllVisible,
    selectAllVisible,
    clear,
    removeIds,
  }
}
