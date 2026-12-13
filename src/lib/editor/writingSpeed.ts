/**
 * 正文编辑器状态栏遥测辅助：单章目标字数、阅读时长与 10 分钟滑动码字时速（3.9.2 · Phase A1）。
 * 纯函数实现，零 React/DOM 依赖，供状态栏与单测共用。
 */

export const CHAPTER_GOAL_PRESETS = [0, 2000, 3000, 4000] as const
export const DEFAULT_CHAPTER_GOAL = 3000
export const MAX_CHAPTER_GOAL = 20000
export const CHAPTER_GOAL_EVENT = 'yfe:chapter-goal-changed'

/** 规范化单章目标字数：钳制在 0..20000 整数，非法值回退默认值 3000。 */
export function normalizeChapterGoal(v: unknown, fallback = DEFAULT_CHAPTER_GOAL): number {
  const n = typeof v === 'number' ? v : Number(v)
  if (!Number.isFinite(n) || n < 0) return fallback
  return Math.min(MAX_CHAPTER_GOAL, Math.round(n))
}

/** 阅读速度估算基准：中文网文平均约 450 字/分钟 */
export const READING_WORDS_PER_MIN = 450

/** 超过 90 秒无有效输入变化即判定停笔，避免挂机拉低实时时速 */
export const SPEED_IDLE_PAUSE_MS = 90_000

/** 滑动窗口时长：10 分钟 */
export const SPEED_WINDOW_MS = 10 * 60_000

export interface SpeedSample {
  at: number
  words: number
}

export interface SpeedTrackerState {
  samples: SpeedSample[]
  lastWords: number | null
  lastActiveAt: number
  /** 活跃写作累计净增字数与累计活跃毫秒数（只在窗口内采样） */
  sessionNetWords: number
}

export function createSpeedTracker(): SpeedTrackerState {
  return { samples: [], lastWords: null, lastActiveAt: 0, sessionNetWords: 0 }
}

/**
 * 记录一次字数采样并裁剪超过 10 分钟窗口的旧样本。
 * 若两次活跃输入间隔超过 `SPEED_IDLE_PAUSE_MS`，重置滑动窗口起点，保留 `sessionNetWords`。
 */
export function recordWordSample(
  prev: SpeedTrackerState,
  words: number,
  now = Date.now(),
): SpeedTrackerState {
  if (prev.lastWords === null) {
    return {
      samples: [{ at: now, words }],
      lastWords: words,
      lastActiveAt: now,
      sessionNetWords: 0,
    }
  }
  const delta = words - prev.lastWords
  if (delta === 0) return prev

  const idleReset = prev.lastActiveAt > 0 && now - prev.lastActiveAt > SPEED_IDLE_PAUSE_MS
  const cutoff = now - SPEED_WINDOW_MS
  const baseSamples = idleReset
    ? [{ at: now - 1000, words: prev.lastWords }]
    : prev.samples.filter(s => s.at >= cutoff)

  return {
    samples: [...baseSamples, { at: now, words }],
    lastWords: words,
    lastActiveAt: now,
    sessionNetWords: prev.sessionNetWords + delta,
  }
}

/** 计算当前滑动窗口码字时速（字/小时）；样本不足 5 秒时返回 null（避免瞬时飙到几万字/小时） */
export function computeWordsPerHour(state: SpeedTrackerState, now = Date.now()): number | null {
  const cutoff = now - SPEED_WINDOW_MS
  const active = state.samples.filter(s => s.at >= cutoff)
  if (active.length < 2) return null
  const first = active[0]
  const last = active[active.length - 1]
  const elapsedMs = last.at - first.at
  if (elapsedMs < 5_000) return null
  const net = last.words - first.words
  if (net <= 0) return 0
  return Math.round((net / elapsedMs) * 3_600_000)
}

export function estimateReadingMinutes(words: number): number {
  if (words <= 0) return 0
  return Math.max(1, Math.round(words / READING_WORDS_PER_MIN))
}

export function computeGoalProgress(words: number, goal: number): {
  pct: number
  reached: boolean
} {
  if (goal <= 0) return { pct: 0, reached: false }
  const pct = Math.min(100, Math.round((words / goal) * 100))
  return { pct, reached: words >= goal }
}
