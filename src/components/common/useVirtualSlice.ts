import { useCallback, useEffect, useMemo, useState, type RefObject } from 'react'

export interface VirtualSliceInput {
  count: number
  heightAt: (index: number) => number
  viewportTop: number
  viewportHeight: number
  overscan?: number
}

export interface VirtualSliceRange {
  start: number
  end: number
  topPad: number
  bottomPad: number
  totalHeight: number
  offsets: number[]
}

/**
 * 纯计算变高虚拟列表可见区间（不依赖 DOM / 浏览器接口）。
 * 保证 `topPad + visible + bottomPad === totalHeight`，二分查找 $O(\log N)$。
 */
export function computeVirtualSlice({
  count,
  heightAt,
  viewportTop,
  viewportHeight,
  overscan = 6,
}: VirtualSliceInput): VirtualSliceRange {
  if (!Number.isInteger(count) || count <= 0) {
    return { start: 0, end: 0, topPad: 0, bottomPad: 0, totalHeight: 0, offsets: [] }
  }
  const offsets: number[] = new Array(count)
  let totalHeight = 0
  for (let i = 0; i < count; i++) {
    offsets[i] = totalHeight
    totalHeight += Math.max(1, heightAt(i))
  }
  let lo = 0
  let hi = count - 1
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (offsets[mid] + Math.max(1, heightAt(mid)) <= viewportTop) lo = mid + 1
    else hi = mid
  }
  const start = Math.max(0, lo - overscan)
  const limit = viewportTop + Math.max(viewportHeight, 1)
  let end = lo
  while (end < count && offsets[end] < limit) end++
  end = Math.min(count, end + overscan)
  const topPad = offsets[start] ?? 0
  const endOffset = end < count ? offsets[end] : totalHeight
  const bottomPad = Math.max(0, totalHeight - endOffset)
  return { start, end, topPad, bottomPad, totalHeight, offsets }
}

export interface VirtualSliceOptions {
  count: number
  heightAt: (index: number) => number
  scrollRef: RefObject<HTMLElement | null>
  overscan?: number
  fallbackVisible?: number
}

/**
 * 零依赖轻量虚拟滚动 slice hook：支持变高条目估算、ResizeObserver 视口同步与键盘聚焦滚动。
 */
export function useVirtualSlice({
  count,
  heightAt,
  scrollRef,
  overscan = 6,
  fallbackVisible = 40,
}: VirtualSliceOptions) {
  const [viewport, setViewport] = useState({ top: 0, height: 0 })

  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const sync = () => setViewport(prev => (
      prev.top === el.scrollTop && prev.height === el.clientHeight
        ? prev
        : { top: el.scrollTop, height: el.clientHeight }
    ))
    sync()
    el.addEventListener('scroll', sync, { passive: true })
    let ro: ResizeObserver | null = null
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(sync)
      ro.observe(el)
    }
    return () => {
      el.removeEventListener('scroll', sync)
      ro?.disconnect()
    }
  }, [scrollRef, count])

  const slice = useMemo(() => {
    if (viewport.height <= 0) {
      const end = Math.min(count, fallbackVisible)
      let total = 0
      let visibleH = 0
      const offsets: number[] = new Array(count)
      for (let i = 0; i < count; i++) {
        offsets[i] = total
        const h = Math.max(1, heightAt(i))
        total += h
        if (i < end) visibleH += h
      }
      return { start: 0, end, topPad: 0, bottomPad: Math.max(0, total - visibleH), totalHeight: total, offsets }
    }
    return computeVirtualSlice({ count, heightAt, viewportTop: viewport.top, viewportHeight: viewport.height, overscan })
  }, [count, heightAt, viewport.top, viewport.height, overscan, fallbackVisible])

  const ensureVisible = useCallback((index: number) => {
    const el = scrollRef.current
    if (!el || index < 0 || index >= count) return
    const itemTop = slice.offsets[index] ?? 0
    const itemBottom = itemTop + Math.max(1, heightAt(index))
    const viewTop = el.scrollTop
    const viewH = el.clientHeight || 360
    if (itemTop < viewTop) {
      el.scrollTop = itemTop
    } else if (itemBottom > viewTop + viewH) {
      el.scrollTop = Math.max(0, itemBottom - viewH)
    }
  }, [scrollRef, count, slice.offsets, heightAt])

  return { ...slice, ensureVisible }
}
