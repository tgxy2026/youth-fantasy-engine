/**
 * 正文「定位高亮」状态与纯函数（4.1.0 体验增强）。
 *
 * 搜索跳转、校对「定位原文」、批注 / 状态栏诊断定位、提及跳转等都会把正文滚到某处并选中；
 * 但选中态在失焦后不可见、且长文页很难一眼找到。这里维护一条短暂的「定位目标」：
 *   · 高亮整段（按换行定界）作为填充底色，命中词再叠一层更明显的填充；
 *   · 由 `useLocateHighlight` 桥接进正文装饰，换成 CM6 `decorationRanges`；
 *   · 切换章节、正文改动或超时自动清除；新一次定位直接替换旧目标。
 * 🔴 本模块不读写存储、不改正文，只保存一次定位的区间与原文快照（用于内容一致性校验）。
 */
import type { TextDecorationRange } from '@/lib/editor/decorations'

/** 定位高亮保持时长（毫秒）；足够长文页一眼扫到，又不至于长期干扰写作 */
export const LOCATE_HIGHLIGHT_HOLD_MS = 8000

export interface LocateHighlightInput {
  chapterId: string
  start: number
  end: number
  content: string
}

export interface ActiveLocateHighlight {
  chapterId: string
  start: number
  end: number
  paraStart: number
  paraEnd: number
  /** 定位时的正文快照：正文变了（输入 / 切换章节）即失效，避免高亮落在错句上 */
  content: string
  nonce: number
}

let current: ActiveLocateHighlight | null = null
let sequence = 0
const listeners = new Set<() => void>()

function notify() {
  for (const listener of [...listeners]) {
    try { listener() } catch { /* 旁路通知失败不影响定位本身 */ }
  }
}

export function subscribeLocateHighlight(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function readLocateHighlight(): ActiveLocateHighlight | null {
  return current
}

/** 夹紧到合法下标；起点必须在正文内，终点不小于起点且不超过正文长度 */
export function normalizeLocateRange(content: string, start: number, end: number): { start: number; end: number } | null {
  if (!content || content.length === 0) return null
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null
  const max = content.length
  const s = Math.max(0, Math.min(max, Math.trunc(start)))
  const e = Math.max(s, Math.min(max, Math.trunc(end)))
  return { start: s, end: e }
}

/** 取包含 [start, end) 的整段（以换行分界；不把下一行卷进来） */
export function paragraphRangeAt(content: string, start: number, end: number): { start: number; end: number } {
  const len = content.length
  if (len === 0) return { start: 0, end: 0 }
  const range = normalizeLocateRange(content, start, end)
  if (!range) return { start: 0, end: len }
  const anchorStart = Math.max(0, Math.min(len - 1, range.start))
  const anchorLast = Math.max(anchorStart, Math.min(len - 1, range.end > range.start ? range.end - 1 : range.start))
  let ps = anchorStart
  while (ps > 0 && content[ps - 1] !== '\n') ps--
  let pe = anchorLast + 1
  while (pe < len && content[pe - 1] !== '\n') pe++
  if (pe > ps && content[pe - 1] === '\n') pe--
  // Windows 换行：避免把行尾 \r 也涂上底色
  if (pe > ps && content[pe - 1] === '\r') pe--
  return { start: ps, end: Math.max(ps, pe) }
}

/** 把一条定位目标转成正文装饰区间：整段底色 + 命中词强调（长度 0 时只标整段） */
export function locateDecorationRanges(active: ActiveLocateHighlight | null, chapterId: string | null, content: string): TextDecorationRange[] {
  if (!active || !chapterId || active.chapterId !== chapterId || active.content !== content) return []
  const out: TextDecorationRange[] = []
  if (active.paraEnd > active.paraStart) {
    out.push({ start: active.paraStart, end: active.paraEnd, kind: 'locate-para' })
  }
  if (active.end > active.start) {
    out.push({ start: active.start, end: active.end, kind: 'locate-match' })
  } else if (active.start < content.length) {
    // 零长度定位（只给光标偏移）仍标出落点处一个字，避免只在整段底色里找不到
    out.push({ start: active.start, end: Math.min(content.length, active.start + 1), kind: 'locate-match' })
  }
  return out
}

/** 发起一次定位高亮：替换旧目标；非法章节 / 区间忽略 */
export function showLocateHighlight(input: LocateHighlightInput): void {
  const chapterId = (input.chapterId ?? '').trim()
  if (!chapterId) return
  const range = normalizeLocateRange(input.content, input.start, input.end)
  if (!range) return
  const para = paragraphRangeAt(input.content, range.start, range.end)
  current = {
    chapterId,
    start: range.start,
    end: range.end,
    paraStart: para.start,
    paraEnd: para.end,
    content: input.content,
    nonce: ++sequence,
  }
  notify()
}

/** 清除定位高亮；传 nonce 时仅当仍是同一次定位才清除（避免定时器误清新定位） */
export function clearLocateHighlight(nonce?: number): void {
  if (!current) return
  if (nonce != null && current.nonce !== nonce) return
  current = null
  notify()
}

/** 仅测试用：重置模块状态 */
export function __resetLocateHighlightForTest(): void {
  current = null
  sequence = 0
  listeners.clear()
}
