import { useEffect, useRef, useState, type RefObject } from 'react'
import { useResizable } from '@/lib/app/useResizable'
import { useShortWritingArea } from '@/components/editor/useShortWritingArea'

const MAIN_MIN_W = 560
const SEARCH_MIN_W = 280

/** 编辑器三栏宽度测量、设定检索栏可用额度与码字区保底高度 */
export function useEditorLayout(
  loaded: boolean,
  focusMode: boolean,
  showSearch: boolean,
  scrollRef: RefObject<HTMLDivElement | null>,
) {
  const chapterPane = useResizable({ key: 'yfe-chapter-w', initial: 224, initialWide: 280, min: 200, max: 560, side: 'right' })
  const searchPane = useResizable({ key: 'yfe-search-w', initial: 320, initialWide: 400, min: 280, max: 760, side: 'right' })
  const [wrapW, setWrapW] = useState(0)
  const wrapRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const el = wrapRef.current
    if (!el) return
    const read = () => setWrapW(el.clientWidth)
    read()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(read)
    ro.observe(el)
    return () => ro.disconnect()
  }, [loaded])

  const { shortBody, minHeight: BODY_MIN_H } = useShortWritingArea(scrollRef, loaded)
  const sideW = focusMode ? 0 : chapterPane.size
  const chapterCompact = wrapW > 0 && wrapW < 760
  const searchFits = wrapW === 0 || wrapW - (chapterCompact ? 0 : sideW) >= MAIN_MIN_W + SEARCH_MIN_W
  const searchPaneW = (focusMode || !showSearch)
    ? 0
    : (wrapW > 0
      ? Math.min(searchPane.size, Math.max(SEARCH_MIN_W, wrapW - sideW - MAIN_MIN_W))
      : searchPane.size)
  const mainColW = wrapW > 0 ? Math.max(0, wrapW - sideW - searchPaneW) : 0
  const showPageWide = mainColW >= 900

  return {
    chapterPane,
    searchPane,
    wrapRef,
    wrapW,
    shortBody,
    BODY_MIN_H,
    chapterCompact,
    searchFits,
    searchPaneW,
    showPageWide,
  }
}
