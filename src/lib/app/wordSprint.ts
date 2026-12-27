/**
 * M4｜番茄冲刺计时（Word Sprint · 4.1.4）
 * 存 localStorage，切页签不中断；结束时温和提示，绝不强弹窗打断。
 */

export const SPRINT_PRESETS = [15, 25, 45] as const
export type SprintPresetMin = (typeof SPRINT_PRESETS)[number]

export interface WordSprintState {
  status: 'idle' | 'running' | 'paused'
  durationMin: SprintPresetMin
  targetWords: number
  startWords: number
  startedAt: number
  remainingMs: number
}

function storageKeyFor(projectId?: string): string {
  const pid = (projectId || '').trim()
  return pid ? `yfe-ui:word-sprint:${pid}` : 'yfe-ui:word-sprint:global'
}

const DEFAULT_STATE: WordSprintState = {
  status: 'idle',
  durationMin: 25,
  targetWords: 0,
  startWords: 0,
  startedAt: 0,
  remainingMs: 25 * 60_000,
}

export function createSprintStartState(
  durationMin: SprintPresetMin,
  currentWords: number,
  targetWords = 0,
  now = Date.now(),
): WordSprintState {
  const safeWords = Math.max(0, Math.floor(Number.isFinite(currentWords) ? currentWords : 0))
  const safeTarget = Math.max(0, Math.floor(Number.isFinite(targetWords) ? targetWords : 0))
  return {
    status: 'running',
    durationMin,
    targetWords: safeTarget,
    startWords: safeWords,
    startedAt: now,
    remainingMs: durationMin * 60_000,
  }
}

export function computeSprintRemainingMs(state: WordSprintState, now = Date.now()): number {
  if (state.status !== 'running') return Math.max(0, state.remainingMs)
  const elapsed = Math.max(0, now - state.startedAt)
  return Math.max(0, state.remainingMs - elapsed)
}

export function pauseSprintState(state: WordSprintState, now = Date.now()): WordSprintState {
  if (state.status !== 'running') return state
  return {
    ...state,
    status: 'paused',
    remainingMs: computeSprintRemainingMs(state, now),
    startedAt: now,
  }
}

export function resumeSprintState(state: WordSprintState, now = Date.now()): WordSprintState {
  if (state.status !== 'paused') return state
  return {
    ...state,
    status: 'running',
    startedAt: now,
  }
}

export function computeSprintDelta(state: WordSprintState, currentWords: number): number {
  if (state.status === 'idle') return 0
  return Math.max(0, Math.floor(currentWords) - state.startWords)
}

export function formatSprintClock(ms: number): string {
  const totalSec = Math.max(0, Math.ceil(ms / 1000))
  const mm = String(Math.floor(totalSec / 60)).padStart(2, '0')
  const ss = String(totalSec % 60).padStart(2, '0')
  return `${mm}:${ss}`
}

export function formatSprintFinishToast(minutes: number, delta: number, targetWords: number): string {
  const safeDelta = Math.max(0, Math.floor(delta))
  const reached = targetWords > 0 && safeDelta >= targetWords
  return `本轮冲刺完成！${minutes} 分钟净增 ${safeDelta} 字。${reached ? '达成目标啦！' : ''}`
}

export function loadWordSprintState(projectId?: string): WordSprintState {
  try {
    if (typeof localStorage === 'undefined') return { ...DEFAULT_STATE }
    const raw = localStorage.getItem(storageKeyFor(projectId))
    if (!raw) return { ...DEFAULT_STATE }
    const obj = JSON.parse(raw) as Partial<WordSprintState>
    if (!obj || (obj.status !== 'idle' && obj.status !== 'running' && obj.status !== 'paused')) {
      return { ...DEFAULT_STATE }
    }
    const durationMin: SprintPresetMin = obj.durationMin === 15 || obj.durationMin === 45 ? obj.durationMin : 25
    return {
      status: obj.status,
      durationMin,
      targetWords: typeof obj.targetWords === 'number' && obj.targetWords > 0 ? Math.floor(obj.targetWords) : 0,
      startWords: typeof obj.startWords === 'number' && obj.startWords >= 0 ? Math.floor(obj.startWords) : 0,
      startedAt: typeof obj.startedAt === 'number' && obj.startedAt > 0 ? obj.startedAt : Date.now(),
      remainingMs: typeof obj.remainingMs === 'number' && obj.remainingMs >= 0 ? obj.remainingMs : durationMin * 60_000,
    }
  } catch {
    return { ...DEFAULT_STATE }
  }
}

export function saveWordSprintState(state: WordSprintState, projectId?: string): void {
  try {
    if (typeof localStorage === 'undefined') return
    localStorage.setItem(storageKeyFor(projectId), JSON.stringify(state))
  } catch { /* ignore */ }
}
