/**
 * 跑团互动 · 进度时钟（4.0 · Phase C）
 *
 * 【借鉴】Ironsworn / Blades in the Dark 的「时钟」：把「威胁逼近 / 任务推进 / 反派阴谋」
 *   画成 4 / 6 / 8 格的表，每轮由系统按裁决推进（每轮最多 ±1 格）。
 *   🔴 系统先校验：只认本局已有的时钟 id、只认 ±1 的增量、钳在 0..segments；
 *      满格**不自动改结局**（只提示作者，结局仍由 `endings` 条件判定）。
 *
 * 【纯逻辑】不碰 React / db / AI。
 */
import type { RunClock, RunClockKind, RunClockSegments, RunSession } from '@/lib/run/runTypes'

export const CLOCK_KINDS: readonly RunClockKind[] = ['danger', 'progress', 'villain']
export const CLOCK_SEGMENTS: readonly RunClockSegments[] = [4, 6, 8]
export const CLOCK_KIND_LABELS: Record<RunClockKind, string> = {
  danger: '威胁推进',
  progress: '任务推进',
  villain: '反派阴谋',
}

let clockSeq = 0
function clockId(): string { return `clk_${Date.now().toString(36)}_${(clockSeq++).toString(36)}` }

/** 把任意数值钳到合法格数档位（4 / 6 / 8；就近取，非法回落 4） */
export function normalizeClockSegments(v: unknown): RunClockSegments {
  const n = typeof v === 'number' ? v : Number(v)
  if (!Number.isFinite(n)) return 4
  return CLOCK_SEGMENTS.reduce((best, cur) => (Math.abs(cur - n) < Math.abs(best - n) ? cur : best), 4)
}

function normalizeClockKind(v: unknown): RunClockKind {
  return v === 'progress' || v === 'villain' || v === 'danger' ? v : 'danger'
}

/** 创建一个新时钟（名称为空返回 null） */
export function createClock(input: { name: string; segments?: number; kind?: RunClockKind; note?: string }): RunClock | null {
  const name = String(input.name ?? '').trim()
  if (!name) return null
  const clock: RunClock = {
    id: clockId(),
    name: name.slice(0, 40),
    segments: normalizeClockSegments(input.segments ?? 4),
    filled: 0,
    kind: normalizeClockKind(input.kind),
  }
  const note = String(input.note ?? '').trim()
  if (note) clock.note = note.slice(0, 120)
  return clock
}

/** 单轮增量限幅：只允许 -1 / 0 / +1 的整数（非数 → 0） */
export function clampClockDelta(delta: unknown): number {
  const n = typeof delta === 'number' ? delta : Number(delta)
  if (!Number.isFinite(n)) return 0
  return Math.max(-1, Math.min(1, Math.round(n)))
}

function clampFilled(clock: RunClock, filled: unknown): number {
  const n = typeof filled === 'number' ? filled : Number(filled)
  if (!Number.isFinite(n)) return clock.filled
  return Math.max(0, Math.min(clock.segments, Math.round(n)))
}

export function addClock(list: RunClock[] | undefined, clock: RunClock): RunClock[] {
  return [...(list ?? []), clock]
}

/** 更新时钟（改格子数时把已填格一并钳回新上限；改名 / 备注 / 类型） */
export function updateClock(
  list: RunClock[] | undefined,
  id: string,
  patch: Partial<Pick<RunClock, 'name' | 'segments' | 'filled' | 'kind' | 'note'>>,
): RunClock[] {
  return (list ?? []).map(c => {
    if (c.id !== id) return c
    const segments = patch.segments !== undefined ? normalizeClockSegments(patch.segments) : c.segments
    const name = patch.name !== undefined ? String(patch.name).trim().slice(0, 40) || c.name : c.name
    const kind = patch.kind !== undefined ? normalizeClockKind(patch.kind) : c.kind
    const next: RunClock = { ...c, name, segments, kind }
    if (patch.note !== undefined) {
      const note = String(patch.note).trim().slice(0, 120)
      if (note) next.note = note
      else delete next.note
    }
    next.filled = clampFilled(next, patch.filled !== undefined ? patch.filled : c.filled)
    return next
  })
}

export function dropClock(list: RunClock[] | undefined, id: string): RunClock[] {
  return (list ?? []).filter(c => c.id !== id)
}

/** 已满格的时钟 id（界面高亮提示「考虑触发后果」；不改任何结局状态） */
export function fullClockIds(clocks?: RunClock[]): string[] {
  return (clocks ?? []).filter(c => c.filled >= c.segments).map(c => c.id)
}

export interface ClockDeltaInput { id: string; delta: number }
export interface AppliedClockDelta {
  id: string
  name: string
  /** 实际生效的增量（-1 / +1；被钳或未变化时为 0 不列出） */
  delta: number
  filled: number
  segments: number
  full: boolean
}

/**
 * 把 KP 裁决里的 `clockDeltas` 应用到会话（纯函数）。
 * - 白名单：只认 `session.clocks` 里存在的 id（未知 id 进 `unknownIds`，不改状态）；
 * - 限幅：每个 id 本轮合并后最多 ±1 格；已填数钳在 0..segments；
 * - 无时钟 / 无变化 ⇒ 原样返回同一对象（不刷新 updatedAt）。
 * 🔴 不碰 `endings`：满格只是数值到顶，是否触发结局由作者决定。
 */
export function applyClockDeltas(
  session: RunSession,
  deltas: readonly ClockDeltaInput[] | undefined,
): { session: RunSession; applied: AppliedClockDelta[]; unknownIds: string[] } {
  const unknownIds: string[] = []
  const list = session.clocks
  if (!list?.length || !deltas?.length) {
    return { session, applied: [], unknownIds: (deltas ?? []).map(d => String(d.id)) }
  }
  const sums = new Map<string, number>()
  for (const d of deltas) {
    const id = String(d?.id ?? '')
    if (!id || !list.some(c => c.id === id)) { if (id) unknownIds.push(id); continue }
    sums.set(id, (sums.get(id) ?? 0) + clampClockDelta(d.delta))
  }
  const applied: AppliedClockDelta[] = []
  let changed = false
  const nextList = list.map(c => {
    if (!sums.has(c.id)) return c
    const delta = clampClockDelta(sums.get(c.id))
    if (!delta) return c
    const filled = clampFilled(c, c.filled + delta)
    if (filled === c.filled) {
      // 到顶 / 到底：数值没变，不计入 applied（避免界面误报推进）
      return c
    }
    changed = true
    applied.push({
      id: c.id, name: c.name, delta: filled - c.filled, filled, segments: c.segments,
      full: filled >= c.segments,
    })
    return { ...c, filled }
  })
  if (!changed) return { session, applied, unknownIds }
  return { session: { ...session, clocks: nextList, updatedAt: Date.now() }, applied, unknownIds }
}

/** 渲染进度时钟提示词层；无时钟 ⇒ 空串（整层不出现） */
export function buildClocksLayer(clocks?: RunClock[]): string {
  if (!clocks?.length) return ''
  const lines = clocks.map(c => {
    const kind = CLOCK_KIND_LABELS[c.kind] ?? CLOCK_KIND_LABELS.danger
    const full = c.filled >= c.segments ? '｜已满' : ''
    return `· ${c.name}（${kind}｜${c.filled}/${c.segments}${full}）${c.note ? ` —— ${c.note}` : ''}`
  })
  return [
    '〖进度时钟（由系统按你的裁决推进，每轮每个时钟最多 ±1 格）〗',
    ...lines,
    '时钟满了不等于结局自动达成：只在叙述里让压力显形，别替作者改写结局清单。'
      + ' 需要推进时在裁决 JSON 的 `clockDeltas` 里写 `{ "id": "时钟 id", "delta": 1 }`（只能 ±1，且只能用上面已有的 id）。',
  ].join('\n')
}

/** 把时钟状态格式化给界面（不依赖颜色：数字 + 文字同时给出） */
export function clockFillText(c: Pick<RunClock, 'filled' | 'segments'>): string {
  return `${c.filled}/${c.segments}`
}
