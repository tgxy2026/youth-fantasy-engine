/**
 * 跑团互动 · KP 主持层与裁决解析（3.0 · W4-3b / 4.0 Phase C 规则包拆分）
 *
 * 【它解决什么】既有两种互动里，AI 都是「陪演」：
 *   · 剧情推演 —— 试演一场戏，看角色反应是否**合理**；
 *   · 自由对话 —— 长期陪伴，重点是**关系**。
 *   两者都不负责「推进一个可玩的过程」。跑团要的第三件事：AI 当 **KP（守秘人）**，
 *   主持、裁决、给线索、守秘密 —— 让玩家的**行动有可记录的后果**。
 *
 * 【4.0 拆分】检定的纯逻辑（DEFAULT_DIFFICULTY / judgeOutcome / rollCheck / kindOf /
 *   difficultyFor / buildKpLayer）已搬进 `rules/defaultD20.ts`（默认规则包 d20-lite），
 *   本文件**原样再导出**保持既有导入不变；裁决解析（KpVerdict / parseKpVerdict）留在本文件，
 *   并在 4.0 扩展了可选的 `clockDeltas` / `agendaDeltas`（白名单 + 限幅由本层与 clocks/agendas 双守）。
 *
 * 【边界】本文件是**纯逻辑**：提示词拼装（字符串）＋ 结构化解析（走 aiParse）。
 *   不调 AI、不碰 React、不碰 db。
 */
import { parseLooseObject, asText } from '@/lib/ai/aiParse'
import {
  DEFAULT_DIFFICULTY, judgeOutcome, rollCheck, kindOf, difficultyFor, buildKpLayer,
} from '@/lib/run/rules/defaultD20'
import type { KpLayerOpts } from '@/lib/run/rules/types'
import type { RunAction, RunActionKind, RunSession, RunClueSource } from '@/lib/run/runTypes'

// 既有导入路径兼容（3.9.5 起 `@/lib/run/kp` 的这些导出保持不变）
export { DEFAULT_DIFFICULTY, judgeOutcome, rollCheck, kindOf, difficultyFor, buildKpLayer }
export type { KpLayerOpts }

/** 难度 / 掷值钳制（与 3.9.5 的 kp.ts clamp 完全一致） */
function clamp(v: number): number {
  if (!Number.isFinite(v)) return 0
  return Math.max(1, Math.min(100, Math.round(v)))
}

// ==================== 行动流水（「可记录的后果」）====================

let actionSeq = 0
function actionId(): string { return `act_${Date.now().toString(36)}_${(actionSeq++).toString(36)}` }

/**
 * 把玩家的一次行动写进流水。**纯函数**（返回新会话，不改原对象）。
 *
 * @param text       玩家输入
 * @param opts.difficulty 难度（省略 = 这一动不检定；界面上可不给掷值）
 * @param opts.update     推进进度用的变量变化（由调用方决定怎么写，本层不判）
 */
export function appendAction(
  s: RunSession,
  text: string,
  opts: { difficulty?: number; rng?: () => number; kind?: RunActionKind } = {},
): RunSession {
  const kind = opts.kind ?? kindOf(text)
  const a: RunAction = { id: actionId(), at: Date.now(), text: String(text ?? '').trim(), kind }
  if (typeof opts.difficulty === 'number') {
    const { roll, outcome } = rollCheck(opts.difficulty, opts.rng)
    a.difficulty = clamp(opts.difficulty)
    a.roll = roll
    a.outcome = outcome
  }
  return { ...s, actions: [...s.actions, a], updatedAt: Date.now() }
}

/** 给最后一次行动补上后果文案（KP 回完话后回填） */
export function setLastConsequence(s: RunSession, consequence: string): RunSession {
  if (!s.actions.length) return s
  const actions = s.actions.slice()
  const last = actions[actions.length - 1]
  actions[actions.length - 1] = { ...last, consequence: String(consequence ?? '').trim() }
  return { ...s, actions, updatedAt: Date.now() }
}

// ==================== 裁决的结构化输出（走 aiParse，禁裸 JSON.parse）====================

/** 4.0：裁决里的时钟增量（每轮 ±1） */
export interface KpClockDelta { id: string; delta: number }
/** 4.0：裁决里的议程增量（每轮 ±1）与可选完成标记 */
export interface KpAgendaDelta { id: string; delta?: number; done?: boolean }

/** 解析裁决时的作用域（白名单）：传入则只接受这些 id；不传（旧调用 / 测试）则只做数值限幅 */
export interface KpVerdictScope {
  clockIds?: readonly string[]
  agendaIds?: readonly string[]
}

/** KP 裁决返回的形状（模型按 `buildKpVerdictSchema()` 给的契约产出 JSON） */
export interface KpVerdict {
  /** 这一动的难度（1–100）；省略 = KP 认为不必检定 */
  difficulty?: number
  /** 后果（一句话，写进行动流水） */
  consequence: string
  /** 若这一动**新得**一条线索 */
  clue?: { text: string; source?: RunClueSource }
  /** 若这一动**揭晓**了某个秘密（填秘密 id） */
  revealsSecretId?: string
  /** 4.0：这一动推进了哪些进度时钟（id 必须存在；限幅 ±1） */
  clockDeltas?: KpClockDelta[]
  /** 4.0：这一动推进 / 完成了哪些 NPC 议程（id 必须存在；限幅 ±1） */
  agendaDeltas?: KpAgendaDelta[]
}

export interface KpVerdictSchemaOpts {
  clocks?: readonly { id: string; name: string }[]
  agendas?: readonly { id: string; actor: string; goal: string }[]
}

/**
 * 给模型的输出契约（附在裁决提示词末尾）。
 * 🔴 没有时钟 / 议程时输出与 3.9.5 **逐字一致**（旧 prompt 不变、回归基线不被扰动）；
 *    有时才追加对应字段与「可用 id」清单（防止模型编造 id）。
 */
export function buildKpVerdictSchema(opts: KpVerdictSchemaOpts = {}): string {
  const clocks = opts.clocks ?? []
  const agendas = opts.agendas ?? []
  const tailFields: string[] = [
    '  "revealsSecretId": "这一轮揭晓了哪个秘密 id（没有就省略）"',
  ]
  if (clocks.length) {
    tailFields.push('  "clockDeltas": [{ "id": "时钟 id（只能用下方清单里的）", "delta": 1 或 -1 }]（有变化才填，每轮每个时钟最多 ±1 格）')
  }
  if (agendas.length) {
    tailFields.push('  "agendaDeltas": [{ "id": "议程 id（只能用下方清单里的）", "delta": 1 或 -1, "done": true }]（有变化才填，每轮最多 ±1 步；确实达成目标才写 "done": true）')
  }
  const lines: string[] = [
    '〖输出契约〗先写这一轮的**正文**（KP 的叙述，2–3 段，按检定结果演），',
    '然后**另起一行**输出哨兵与 JSON（JSON 里不要写正文）：',
    KP_VERDICT_MARK,
    '{',
    '  "difficulty": 0-100 的整数（**下一次**行动若需要检定，给它的难度；不需要就省略）,',
    '  "consequence": "一句话说清这一轮的结果（写进行动流水，不重复玩家动作）",',
    '  "clue": { "text": "这一轮新得的线索（没得就省略）", "source": "观察|交谈|取证" },',
    ...tailFields.map((f, i) => f + (i < tailFields.length - 1 ? ',' : '')),
    '}',
  ]
  if (clocks.length) {
    lines.push(`可用时钟（id=名称）：${clocks.map(c => `${c.id}=${c.name}`).join('；')}`)
  }
  if (agendas.length) {
    lines.push(`可用议程（id=行动者→目标）：${agendas.map(a => `${a.id}=${a.actor}→${a.goal}`).join('；')}`)
  }
  return lines.join('\n')
}

/** 正文与裁决的分界哨兵（模型在正文之后另起一行输出它） */
export const KP_VERDICT_MARK = '〖裁决〗'

/**
 * 把 KP 的回复切成「正文」与「裁决 JSON 原文」两段。
 * 🔴 之所以要切：正文是给玩家看的叙述（进消息历史），裁决是给程序读的结构（不进历史）。
 *   找不到哨兵时，`verdictRaw` 为空串、整段都算正文 —— 这是**容错方向**：
 *   宁可少一条裁决，也不能把 JSON 当正文塞进玩家看得见的历史里。
 */
export function splitKpReply(raw: string): { prose: string; verdictRaw: string } {
  const text = String(raw ?? '')
  const i = text.indexOf(KP_VERDICT_MARK)
  if (i < 0) return { prose: text.trim(), verdictRaw: '' }
  return {
    prose: text.slice(0, i).trim(),
    verdictRaw: text.slice(i + KP_VERDICT_MARK.length).trim(),
  }
}

/** 难度合法区间（模型偶尔会给 0 / 1000 这种越界值，钳回 1–100） */
function normDifficulty(v: unknown): number | undefined {
  if (typeof v !== 'number' || !Number.isFinite(v)) return undefined
  return clamp(v)
}

const MAX_DELTA_ITEMS = 8

function clampStep(v: unknown): number {
  const n = typeof v === 'number' ? v : Number(v)
  if (!Number.isFinite(n)) return 0
  return Math.max(-1, Math.min(1, Math.round(n)))
}

function parseClockDeltas(raw: unknown, scopeIds?: readonly string[]): KpClockDelta[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const allowed = scopeIds ? new Set(scopeIds) : null
  const sums = new Map<string, number>()
  for (const item of raw.slice(0, MAX_DELTA_ITEMS * 2)) {
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    const id = asText(rec.id ?? rec.时钟).trim()
    if (!id) continue
    if (allowed && !allowed.has(id)) continue
    const delta = clampStep(rec.delta ?? rec.变化)
    if (!delta) continue
    if (!sums.has(id) && sums.size >= MAX_DELTA_ITEMS) continue
    sums.set(id, (sums.get(id) ?? 0) + delta)
  }
  const out: KpClockDelta[] = []
  for (const [id, sum] of sums) {
    const delta = clampStep(sum)
    if (delta) out.push({ id, delta })
  }
  return out.length ? out : undefined
}

function parseAgendaDeltas(raw: unknown, scopeIds?: readonly string[]): KpAgendaDelta[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const allowed = scopeIds ? new Set(scopeIds) : null
  const map = new Map<string, KpAgendaDelta>()
  for (const item of raw.slice(0, MAX_DELTA_ITEMS * 2)) {
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    const id = asText(rec.id ?? rec.议程).trim()
    if (!id) continue
    if (allowed && !allowed.has(id)) continue
    if (!map.has(id) && map.size >= MAX_DELTA_ITEMS) continue
    const delta = clampStep(rec.delta ?? rec.进度)
    const rawDone = rec.done ?? rec.完成
    const done = typeof rawDone === 'boolean' ? rawDone : undefined
    if (!delta && done === undefined) continue
    const cur: KpAgendaDelta = map.get(id) ?? { id }
    if (delta) cur.delta = clampStep((cur.delta ?? 0) + delta)
    if (cur.delta === 0) delete cur.delta
    if (done !== undefined) cur.done = done
    if (cur.delta === undefined && cur.done === undefined) { map.delete(id); continue }
    map.set(id, cur)
  }
  return map.size ? [...map.values()] : undefined
}

/**
 * 解析 KP 的裁决（AI 文本 → 结构化）。🔴 走 `aiParse` 的 `parseLooseObject`，**禁裸 `JSON.parse`**。
 * 解析不出对象返回 null（调用方据此走兜底：当作「KP 没给结构、只有正文」）。
 *
 * @param scope 4.0：传 `{ clockIds, agendaIds }` 时按本局已有 id 做白名单过滤（未知 id 直接丢弃）；
 *              不传则只做数值限幅（兼容旧调用与单测）。
 */
export function parseKpVerdict(raw: string, scope: KpVerdictScope = {}): KpVerdict | null {
  const obj = parseLooseObject(String(raw ?? ''))
  if (!obj) return null

  const consequence = asText(obj.consequence ?? obj.result ?? obj.后果).trim()
  const rawClue = obj.clue
  const secretId = asText(obj.revealsSecretId ?? obj.揭晓秘密).trim()
  const clockDeltas = parseClockDeltas(obj.clockDeltas ?? obj.时钟变化 ?? obj.时钟, scope.clockIds)
  const agendaDeltas = parseAgendaDeltas(obj.agendaDeltas ?? obj.议程变化 ?? obj.议程, scope.agendaIds)

  if (!consequence && !rawClue && !secretId && !clockDeltas && !agendaDeltas) return null

  const out: KpVerdict = { consequence }

  const d = normDifficulty(obj.difficulty ?? obj.难度)
  if (typeof d === 'number') out.difficulty = d

  if (rawClue && typeof rawClue === 'object') {
    const c = rawClue as Record<string, unknown>
    const text = asText(c.text ?? c.线索).trim()
    if (text) {
      const src = asText(c.source ?? c.来源).trim()
      const source: RunClueSource | undefined =
        src === '观察' || src === '交谈' || src === '取证' || src === '其他' ? src : undefined
      out.clue = source ? { text, source } : { text }
    }
  }

  if (secretId) out.revealsSecretId = secretId
  if (clockDeltas) out.clockDeltas = clockDeltas
  if (agendaDeltas) out.agendaDeltas = agendaDeltas

  return out
}
