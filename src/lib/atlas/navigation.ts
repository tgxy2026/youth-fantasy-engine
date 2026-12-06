/** Resolve a neighbour in the current sorted grid without crossing a row boundary. */
export function atlasGridNeighbour(ids: readonly string[], current: string, columns: number, key: string): string | null {
  const index = ids.indexOf(current)
  if (index < 0 || !Number.isSafeInteger(columns) || columns < 1) return null
  const col = index % columns
  let target: number
  switch (key) {
    case 'ArrowLeft': if (col === 0) return null; target = index - 1; break
    case 'ArrowRight': if (col === columns - 1) return null; target = index + 1; break
    case 'ArrowUp': target = index - columns; break
    case 'ArrowDown': target = index + columns; break
    default: return null
  }
  return target >= 0 && target < ids.length ? ids[target] : null
}

/** Detail navigation follows display order independently of grid layout. */
export function atlasDetailNeighbour(ids: readonly string[], current: string, key: string): string | null {
  const index = ids.indexOf(current)
  if (index < 0) return null
  const step = key === 'ArrowUp' || key === 'ArrowLeft' ? -1 : key === 'ArrowDown' || key === 'ArrowRight' ? 1 : 0
  const target = index + step
  return step && target >= 0 && target < ids.length ? ids[target] : null
}

/**
 * 从 CSS `grid-template-columns` 的**已解析值**数出列数。
 *
 * 🔴 用途：图鉴键盘导航原先对每张卡调 `getBoundingClientRect()` 同步几何，
 *    几百张卡时每次方向键都触发整窗布局回流。列数只取决于网格样式，读一次
 *    computed style 即可，UI 元素的数量不再参与。
 *
 * 返回 0 表示「拿不到可靠列数」（`none` / 未解析的 `auto-fill` 等），调用方自行兜底。
 */
export function gridColumnCountFromTemplate(template: string): number {
  const text = template.trim()
  if (!text || text === 'none') return 0
  const tracks = splitTopLevelTracks(text)
  if (tracks.length === 1) {
    const repeat = /^repeat\(\s*(\d+)\s*,/.exec(tracks[0])
    if (repeat) return Number(repeat[1])
    // auto-fill / auto-fit 的 minmax 无法仅凭字符串推算实际列数
    if (/^repeat\(\s*(auto-fill|auto-fit)\b/.test(tracks[0])) return 0
  }
  return tracks.length
}

/** 按顶层空白拆分 track 列表（`minmax(150px, 1fr)` 不会被拆成两个） */
function splitTopLevelTracks(text: string): string[] {
  const out: string[] = []
  let depth = 0
  let start = 0
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (ch === '(') depth++
    else if (ch === ')') depth = Math.max(0, depth - 1)
    else if (/\s/.test(ch) && depth === 0) {
      if (i > start) out.push(text.slice(start, i))
      start = i + 1
    }
  }
  if (start < text.length) out.push(text.slice(start))
  return out
}
