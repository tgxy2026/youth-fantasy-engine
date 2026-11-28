/**
 * 表格的方向键导航（从 `TableSheet.tsx` 拆出的，2026-11-28 · 3.8.0 拆分收尾）。
 *
 * 【为什么拆】`TableSheet.tsx` 在 3.8.0 收官后仍有 1070 行。方向键这一段是纯 DOM 判定 +
 *   焦点搬运（~50 行），与表格状态无关，独立后视图文件只剩结构。
 *
 * 🔴 搬动时保住的红线：
 *   · 只接管「控件自己不会用掉上下箭头」的情形（单行输入框 / 没折行的文本域 / 按钮）；
 *     数字框、原生下拉、折了行的长文本一律让给原生行为（判据见 `lib/table/gridNav`）；
 *   · 表格是窗口化渲染的，「到头」就交回浏览器 —— 不硬翻页、不猜未渲染的行长什么样；
 *   · 目标行可能在可视区外：按容器实滚高度换算后滚过去（界面缩放时 rect 是屏幕像素，offset 是布局单位）。
 */
import type { KeyboardEvent as ReactKeyboardEvent } from 'react'
import { neighborRowIndex, nativeConsumesVerticalArrow } from '@/lib/table/gridNav'

/**
 * 设定表的方向键（3.3.1 · §8）：在**同一列的上下行**之间移动焦点。
 */
export function useTableGridNav() {
  const onGridKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
    if (event.nativeEvent.isComposing) return
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
    const target = event.target
    if (!(target instanceof HTMLElement)) return
    const isTextarea = target instanceof HTMLTextAreaElement
    const style = isTextarea ? getComputedStyle(target) : null
    const lineHeightRaw = style ? Number.parseFloat(style.lineHeight) : Number.NaN
    const fontSize = style ? Number.parseFloat(style.fontSize) : 0
    if (nativeConsumesVerticalArrow({
      tagName: target.tagName,
      type: target instanceof HTMLInputElement ? target.type : null,
      scrollHeight: isTextarea ? target.scrollHeight : undefined,
      clientHeight: isTextarea ? target.clientHeight : undefined,
      // `line-height: normal` 解析不出像素：按 1.4 倍字号估一个，够判「一行还是两行」
      lineHeight: Number.isFinite(lineHeightRaw) ? lineHeightRaw : (fontSize > 0 ? fontSize * 1.4 : 0),
      paddingY: style
        ? (Number.parseFloat(style.paddingTop) || 0) + (Number.parseFloat(style.paddingBottom) || 0)
        : 0,
    })) return
    const cell = target.closest('td')
    const row = cell?.parentElement
    if (!cell || !row || !(row instanceof HTMLTableRowElement) || !row.dataset.workspaceRecord) return
    const rendered = [...(row.parentElement?.querySelectorAll<HTMLTableRowElement>('tr[data-workspace-record]') ?? [])]
    const nextAt = neighborRowIndex(rendered.indexOf(row), rendered.length, event.key)
    if (nextAt === null) return
    const nextCell = rendered[nextAt]?.cells[cell.cellIndex]
    const focusable = nextCell?.querySelector<HTMLElement>(
      'textarea, input:not([type="hidden"]), select, button, [tabindex]:not([tabindex="-1"])',
    )
    if (!focusable) return
    event.preventDefault()
    focusable.focus({ preventScroll: true })
    // 目标行可能在可视区外：按容器实滚高度换算后滚过去（界面缩放时 rect 是屏幕像素，offset 是布局单位）
    const list = event.currentTarget
    const bounds = list.getBoundingClientRect()
    const headHeight = list.querySelector('thead')?.getBoundingClientRect().height ?? 0
    const rect = focusable.getBoundingClientRect()
    const scale = list.offsetHeight > 0 ? bounds.height / list.offsetHeight : 1
    const topEdge = bounds.top + headHeight
    if (rect.top < topEdge) list.scrollTop -= (topEdge - rect.top) / (scale || 1)
    else if (rect.bottom > bounds.bottom) list.scrollTop += (rect.bottom - bounds.bottom) / (scale || 1)
  }

  return onGridKeyDown
}
