import { useMemo } from 'react'
import type { CalendarDef, CalendarRule } from '@/lib/types'
import { cappedPositions, formatDurationHuman, formatStoryRange, storySpanDays } from '@/lib/app/storyDate'

/** 时间轴相邻时间点组的间距（历史事件轴 / 故事时间轴同口径） */
export const TIMELINE_SLOT_W = 240

/** 时间轴色板：Tailwind 字面量类名，JIT 可扫描，圆点 / 线条 / 卡片左缘共用 */
export const TIMELINE_COLORS = [
  { dot: 'bg-amber', ring: 'ring-amber/40', text: 'text-amber', stroke: 'stroke-amber', bar: 'border-amber' },
  { dot: 'bg-sky-400', ring: 'ring-info/40', text: 'text-info', stroke: 'stroke-sky-400', bar: 'border-sky-400' },
  { dot: 'bg-emerald-400', ring: 'ring-success/40', text: 'text-success', stroke: 'stroke-emerald-400', bar: 'border-emerald-400' },
  { dot: 'bg-rose-400', ring: 'ring-rose-400/40', text: 'text-rose-300', stroke: 'stroke-rose-400', bar: 'border-rose-400' },
  { dot: 'bg-violet-400', ring: 'ring-violet-400/40', text: 'text-violet-300', stroke: 'stroke-violet-400', bar: 'border-violet-400' },
  { dot: 'bg-orange-400', ring: 'ring-orange-400/40', text: 'text-orange-300', stroke: 'stroke-orange-400', bar: 'border-orange-400' },
  { dot: 'bg-cyan-400', ring: 'ring-cyan-400/40', text: 'text-cyan-300', stroke: 'stroke-cyan-400', bar: 'border-cyan-400' },
  { dot: 'bg-pink-400', ring: 'ring-pink-400/40', text: 'text-pink-300', stroke: 'stroke-pink-400', bar: 'border-pink-400' },
] as const

export interface TimelinePointRef {
  calName: string
  time: string
  key: number
}

export function resolveCalValue(calendars: readonly CalendarDef[], name: string): number {
  const c = calendars.find(x => x.name === name)
  return c ? c.value : 0
}

export function formatTimelineRange(e: { time: string; end: string }, cal: string): string {
  const s = formatStoryRange(e.time, e.end)
  return cal ? `${cal} ${s}` : s
}

/** 相同发生时间（同历法 + 同发生时间键）的事件共用轴上同一个点（输入需已按 key 排序） */
export function groupEventsByKey<T extends { key: number }>(items: readonly T[]): Array<{ key: number; items: T[] }> {
  const gs: Array<{ key: number; items: T[] }> = []
  for (const d of items) {
    const last = gs[gs.length - 1]
    if (last && last.key === d.key) last.items.push(d)
    else gs.push({ key: d.key, items: [d] })
  }
  return gs
}

/** 被压缩空档的悬停说明与轴上断裂符文案 */
export function timelineBreakInfo<T extends TimelinePointRef>(
  groups: readonly { items: readonly T[] }[],
  bi: number,
  calendarRule: CalendarRule,
): { tooltip: string; text: string } {
  const a = groups[bi]?.items[groups[bi].items.length - 1]
  const b = groups[bi + 1]?.items[0]
  if (!a || !b) return { tooltip: '此处空档已压缩', text: '⟋⟋' }
  const days = a.calName === b.calName ? storySpanDays(calendarRule, a.time, b.time) : null
  if (days !== null && days > 0) {
    const dur = formatDurationHuman(days, calendarRule)
    return { tooltip: `此处空档约 ${dur}（已压缩，非按比例）`, text: `⟋⟋ ${dur}` }
  }
  return {
    tooltip: `此处空档跨度较大（${a.calName ? a.calName + ' ' : ''}${a.time || '时间未定'} → ${b.calName ? b.calName + ' ' : ''}${b.time || '时间未定'}），已压缩`,
    text: '⟋⟋ 跨度较大',
  }
}

/** 插值锚 = 可解析时间点组 + 末尾虚拟锚（结束时间晚于末条时仍能向右延伸） */
export function buildTimelineDotsWithTail(
  groups: readonly { key: number }[],
  groupPositions: readonly number[],
  slot = TIMELINE_SLOT_W,
): Array<{ key: number; x: number }> {
  const pts = groups
    .map((g, gi) => ({ key: g.key, x: groupPositions[gi] ?? 0 }))
    .filter(p => Number.isFinite(p.key))
  if (pts.length === 0) return pts
  const last = pts[pts.length - 1]
  return [...pts, { key: last.key + 1e9, x: last.x + slot }]
}

/**
 * 时间轴横轴定位（等距 / 等比模式，历史事件轴与故事时间轴共用）。
 */
export function useTimelinePositions(
  groups: readonly { key: number }[],
  scale: 'even' | 'proportional',
  slot = TIMELINE_SLOT_W,
) {
  return useMemo(() => {
    const n = groups.length
    const even = () => ({ groupPositions: groups.map((_, gi) => gi * slot + slot / 2), breakIdx: [] as number[] })
    if (scale === 'even' || n === 0) return even()
    const keys: number[] = []
    const back: number[] = []
    groups.forEach((g, gi) => { if (Number.isFinite(g.key)) { keys.push(g.key); back.push(gi) } })
    if (keys.length === 0) return even()
    const { x, breaks } = cappedPositions(keys, { slot })
    const pos = new Array<number>(n).fill(0)
    back.forEach((gi, j) => { pos[gi] = x[j] })
    let cursor = x[x.length - 1]
    for (let gi = 0; gi < n; gi++) if (!Number.isFinite(groups[gi].key)) { cursor += slot; pos[gi] = cursor }
    return { groupPositions: pos, breakIdx: breaks.map(i => back[i]) }
  }, [groups, scale, slot])
}
