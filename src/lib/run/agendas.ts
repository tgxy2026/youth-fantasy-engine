/**
 * 跑团互动 · NPC / 势力议程（4.0 · Phase C）
 *
 * 【借鉴】Narrative Engine 的「NPC 有目标，在背景里推进」—— 这里裁剪成显式台账：
 *   KP 可以在裁决里推进（每轮最多 ±1 步），**不自动偷写结局**（结局只认 endings 条件）。
 *
 * 【纯逻辑】不碰 React / db / AI。
 */
import type { RunAgenda, RunSession } from '@/lib/run/runTypes'

export const AGENDA_MAX_PROGRESS = 10

let agendaSeq = 0
function agendaId(): string { return `agd_${Date.now().toString(36)}_${(agendaSeq++).toString(36)}` }

function clampProgress(v: unknown, fallback = 0): number {
  const n = typeof v === 'number' ? v : Number(v)
  if (!Number.isFinite(n)) return fallback
  return Math.max(0, Math.min(AGENDA_MAX_PROGRESS, Math.round(n)))
}

function clampStep(delta: unknown): number {
  const n = typeof delta === 'number' ? delta : Number(delta)
  if (!Number.isFinite(n)) return 0
  return Math.max(-1, Math.min(1, Math.round(n)))
}

/** 创建一条议程（行动者或目标为空返回 null） */
export function createAgenda(input: { actor: string; goal: string }): RunAgenda | null {
  const actor = String(input.actor ?? '').trim().slice(0, 40)
  const goal = String(input.goal ?? '').trim().slice(0, 120)
  if (!actor || !goal) return null
  return { id: agendaId(), actor, goal, progress: 0, done: false }
}

export function addAgenda(list: RunAgenda[] | undefined, agenda: RunAgenda): RunAgenda[] {
  return [...(list ?? []), agenda]
}

export function updateAgenda(
  list: RunAgenda[] | undefined,
  id: string,
  patch: Partial<Pick<RunAgenda, 'actor' | 'goal' | 'progress' | 'done'>>,
): RunAgenda[] {
  return (list ?? []).map(a => {
    if (a.id !== id) return a
    return {
      ...a,
      actor: patch.actor !== undefined ? String(patch.actor).trim().slice(0, 40) || a.actor : a.actor,
      goal: patch.goal !== undefined ? String(patch.goal).trim().slice(0, 120) || a.goal : a.goal,
      progress: patch.progress !== undefined ? clampProgress(patch.progress, a.progress) : a.progress,
      done: patch.done !== undefined ? !!patch.done : a.done,
    }
  })
}

export function dropAgenda(list: RunAgenda[] | undefined, id: string): RunAgenda[] {
  return (list ?? []).filter(a => a.id !== id)
}

export interface AgendaDeltaInput { id: string; delta?: number; done?: boolean }
export interface AppliedAgendaDelta {
  id: string
  actor: string
  delta: number
  progress: number
  done: boolean
}

/**
 * 把 KP 裁决里的 `agendaDeltas` 应用到会话（纯函数）。
 * - 白名单：只认 `session.agendas` 里已有的 id；
 * - 限幅：每轮每个议程合并后最多 ±1 步，progress 钳在 0..10；
 * - `done` 只能显式写（不因满 10 自动完成，也不自动改结局）；
 * - 无变化 ⇒ 原样返回同一对象。
 */
export function applyAgendaDeltas(
  session: RunSession,
  deltas: readonly AgendaDeltaInput[] | undefined,
): { session: RunSession; applied: AppliedAgendaDelta[]; unknownIds: string[] } {
  const unknownIds: string[] = []
  const list = session.agendas
  if (!list?.length || !deltas?.length) {
    return { session, applied: [], unknownIds: (deltas ?? []).map(d => String(d.id)) }
  }
  const sums = new Map<string, number>()
  const dones = new Map<string, boolean>()
  for (const d of deltas) {
    const id = String(d?.id ?? '')
    if (!id || !list.some(a => a.id === id)) { if (id) unknownIds.push(id); continue }
    sums.set(id, (sums.get(id) ?? 0) + clampStep(d.delta))
    if (typeof d.done === 'boolean') dones.set(id, d.done)
  }
  const applied: AppliedAgendaDelta[] = []
  let changed = false
  const nextList = list.map(a => {
    const delta = clampStep(sums.get(a.id) ?? 0)
    const wantDone = dones.get(a.id)
    if (!delta && wantDone === undefined) return a
    const progress = clampProgress(a.progress + delta, a.progress)
    const done = wantDone !== undefined ? wantDone : a.done
    if (progress === a.progress && done === a.done) return a
    changed = true
    applied.push({ id: a.id, actor: a.actor, delta: progress - a.progress, progress, done })
    return { ...a, progress, done }
  })
  if (!changed) return { session, applied, unknownIds }
  return { session: { ...session, agendas: nextList, updatedAt: Date.now() }, applied, unknownIds }
}

/** 渲染议程提示词层；无议程 ⇒ 空串 */
export function buildAgendasLayer(agendas?: RunAgenda[]): string {
  if (!agendas?.length) return ''
  const lines = agendas.map(a =>
    `· ${a.actor} —— 目标：${a.goal}｜进度 ${a.progress}/${AGENDA_MAX_PROGRESS}｜${a.done ? '已完成' : '进行中'}`)
  return [
    '〖NPC / 势力议程（幕间可显式推进，不替作者结案）〗',
    ...lines,
    '议程是「别人在打什么算盘」：可据此埋伏笔或制造压力，但**只能**在裁决 JSON 的 `agendaDeltas` 里推进'
      + '（`{ "id": "议程 id", "delta": 1 }`，每轮 ±1；确实达成目标才加 `"done": true`），不许顺手把结局写死。',
  ].join('\n')
}
