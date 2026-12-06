// 宽表横向列窗口（3.8.4 · 批 17）
//
// 目标：自定义字段多、总宽远超屏幕时，只给视口附近（含 overscan）的列挂真实编辑控件，
// 其余列仍保留同宽的 td/th 占位（表格结构、列宽、键盘上下行导航都不变）。
//
// 🔴 不做左右箭头导航：这里只影响「单元格里挂什么」，不改变行/列数量与 cellIndex。
// 🔴 首列永远保持真实挂载（行标识），操作列属于前置固定列，不参与窗口。

export interface ColumnWindow {
  /** 起始列（含） */
  start: number
  /** 结束列（不含） */
  end: number
  /** false = 未超过阈值/总宽未超屏，全部按真实控件挂载 */
  enabled: boolean
}

export interface ColumnWindowOptions {
  /** 列数不超过它时不做横向窗口（小表零行为变化） */
  minColumns?: number
  /** 视口左右额外保留的像素（防止临界列半露时还是占位） */
  overscanPx?: number
}

export const COLUMN_WINDOW_MIN_COLUMNS = 16
const COLUMN_WINDOW_OVERSCAN_PX = 480

const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0

/**
 * 计算当前需要真实挂载的数据列区间 `[start, end)`。
 * @param widths 数据列宽度（不含序号列 / 操作列）
 * @param leadingWidth 前置固定列（序号 + 操作）总宽
 * @param viewportWidth 横向滚动容器可视宽
 * @param scrollLeft 当前横向滚动位置
 */
export function columnWindowOf(
  widths: readonly number[],
  leadingWidth: number,
  viewportWidth: number,
  scrollLeft: number,
  opts: ColumnWindowOptions = {},
): ColumnWindow {
  const n = widths.length
  if (n === 0) return { start: 0, end: 0, enabled: false }
  const minColumns = opts.minColumns ?? COLUMN_WINDOW_MIN_COLUMNS
  const overscan = opts.overscanPx ?? COLUMN_WINDOW_OVERSCAN_PX
  const lead = finite(leadingWidth) ? leadingWidth : 0
  const view = finite(viewportWidth) ? viewportWidth : 0
  const left = finite(scrollLeft) ? scrollLeft : 0
  const total = lead + widths.reduce((sum, w) => sum + (finite(w) ? w : 0), 0)
  // 小表 / 总宽没超出视口：全量真实挂载（保留旧行为）
  if (n <= minColumns || view <= 0 || total <= view + overscan) return { start: 0, end: n, enabled: false }

  const leftLimit = Math.max(0, left - overscan)
  const rightLimit = left + view + overscan
  let acc = lead
  let start = 0
  while (start < n && acc + (finite(widths[start]) ? widths[start] : 0) <= leftLimit) {
    acc += finite(widths[start]) ? widths[start] : 0
    start++
  }
  let end = start
  let right = acc
  while (end < n && right < rightLimit) {
    right += finite(widths[end]) ? widths[end] : 0
    end++
  }
  return { start, end: Math.max(end, Math.min(n, start + 1)), enabled: true }
}

/** 第 index 列是否应挂真实编辑控件（首列是行标识，窗口启用时也始终保持真实挂载） */
export function columnIsLive(index: number, win: ColumnWindow): boolean {
  if (!win.enabled) return true
  return index === 0 || (index >= win.start && index < win.end)
}
