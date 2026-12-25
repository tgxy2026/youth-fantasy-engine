/**
 * 正文定位高亮的 React 桥接（4.1.0）。
 *
 * 读取 `locateHighlight` 模块状态，输出可直接并入 `decorationRanges` 的区间；
 * 负责生命周期：切章 / 正文变化自动清除，超时后自动收起。
 */
import { useEffect, useSyncExternalStore } from 'react'
import type { TextDecorationRange } from '@/lib/editor/decorations'
import {
  LOCATE_HIGHLIGHT_HOLD_MS, clearLocateHighlight, locateDecorationRanges,
  readLocateHighlight, subscribeLocateHighlight,
} from '@/lib/editor/locateHighlight'

export function useLocateHighlight(chapterId: string | null, content: string): TextDecorationRange[] {
  const active = useSyncExternalStore(subscribeLocateHighlight, readLocateHighlight, readLocateHighlight)

  // 切到别的章节（或还没打开章节）时，上一条定位不再属于当前视图
  useEffect(() => {
    if (active && active.chapterId !== chapterId) clearLocateHighlight(active.nonce)
  }, [active, chapterId])

  // 正文内容变了（用户开始输入、加载了另一章等）：偏移可能已失效，旧高亮立即收敛
  useEffect(() => {
    if (active && active.chapterId === chapterId && active.content !== content) clearLocateHighlight(active.nonce)
  }, [active, chapterId, content])

  // 定时收起：一次性定位标记，正常保持数秒后自动消失
  useEffect(() => {
    if (!active || active.chapterId !== chapterId) return
    const timer = window.setTimeout(() => clearLocateHighlight(active.nonce), LOCATE_HIGHLIGHT_HOLD_MS)
    return () => window.clearTimeout(timer)
  }, [active, chapterId])

  return locateDecorationRanges(active, chapterId, content)
}
