/**
 * 跑团互动 · 一轮（3.0 · W4-3e）
 *
 * 【一条回合的顺序】🔴 与「让模型自己说成败」相反 ——
 *   系统**先掷检定**（`rollCheck`）→ 把结果写进 system 的本轮提示 → KP **照它演** →
 *   解析裁决（正文 ＋ `〖裁决〗` 后的 JSON）→ 落线索 / 揭秘密 → 结算结局。
 *   这样「不同玩家 / 不同分支」才**可复现**：同一掷值下，模型的成败判定被钉住了，
 *   不会同一句话这次算成功、下次算失败。
 *
 * 【为什么不新造 AI 通道】走既有的 `chat()`（`aiCore`）、`pickTavernChat` + `resolveTavernChatProvider`、分层装配
 *   `buildSystemPrompt` 与预算 `trimHistory` —— 与剧情 / 自由两条线同一套底盘，
 *   协议 / 提示词覆盖 / 思考策略 / 超时 / ACP 通道全部自动继承，不产生「酒馆有三种行为」的分叉。
 */
import { isCancelled, type ChatMessage, type AIProvider } from '@/lib/ai'
import { resolveTavernChatProvider, type ChatFn } from '@/lib/tavern/provider'
import { pickTavernChat } from '@/lib/tavern/acpChat'
import { withIndependentAttribution } from '@/lib/tavern/attribution'
import { uid } from '@/lib/app/id'
import { buildSystemPrompt, toChatMessages } from '@/lib/tavern/prompt'
import { toOllamaOptions } from '@/lib/tavern/params'
import { historyBudget, trimHistory } from '@/lib/tavern/budget'
import { getTavernSettings, resolveParamsOf, timeoutMsOf, thinkOptOf } from '@/lib/tavern/settings'
import {
  buildKpVerdictSchema, splitKpReply, parseKpVerdict,
  type KpVerdict,
} from '@/lib/run/kp'
import { getRulePack } from '@/lib/run/rules'
import { buildScenarioLayer } from '@/lib/run/scenario'
import { applyClockDeltas, buildClocksLayer } from '@/lib/run/clocks'
import { applyAgendaDeltas, buildAgendasLayer } from '@/lib/run/agendas'
import { buildFactsLayer } from '@/lib/run/facts'
import { acquireClue } from '@/lib/run/clues'
import { checkSecretUnlock, unlockSecretById, applyEndings } from '@/lib/run/endings'
import { resolveRunWorldText } from '@/lib/run/worldContext'
import type { RunSession, RunAction, RunOutcome, RunActionKind } from '@/lib/run/runTypes'

export interface KpTurnCallbacks {
  onPhase?: (phase: string) => void
  onToken?: (t: string) => void
  signal?: AbortSignal
}

export interface KpCheck {
  kind: RunActionKind
  difficulty: number
  roll: number
  outcome: RunOutcome
  /** 规则包给出的可展示结论（如「成功（掷 51 / 难度 45）」） */
  label: string
}

export interface KpTurnResult {
  session: RunSession
  /** KP 的正文（进消息历史；`〖裁决〗` 之后的内容已被切走） */
  reply: string
  verdict: KpVerdict | null
  /** 本轮检定（无难度时仍会掷 —— 默认按归类给难度） */
  check: KpCheck
  cancelled: boolean
  modelName: string
  fellBack: boolean
}

/** 预算兜底值与 `TAVERN_DEFAULTS` 一致（engine.ts 的同名私有函数，此处照抄一份避免反向依赖） */
function totalBudget(v: number | undefined): number {
  return v && Number.isFinite(v) && v > 0 ? v : 24000
}

/** 把这一场（地点 / 时间 / 在场 / 描述）渲染成一行行文本；空则整层不出现 */
function sceneText(s: RunSession): string {
  const sc = s.scene
  if (!sc) return ''
  const parts: string[] = []
  if (sc.place?.trim()) parts.push(`地点：${sc.place.trim()}`)
  if (sc.time?.trim()) parts.push(`时间：${sc.time.trim()}`)
  if (sc.present?.length) parts.push(`在场：${sc.present.filter(Boolean).join('、')}`)
  if (sc.description?.trim()) parts.push(sc.description.trim())
  return parts.join('\n')
}

/** 固定种子下本轮种子 = seed + 已行动条数（同一局同一步可复算）；未开启返回 undefined */
function turnSeedOf(s: RunSession): number | undefined {
  if (typeof s.seed !== 'number' || !Number.isFinite(s.seed)) return undefined
  return (Math.floor(s.seed) + s.actions.length) >>> 0
}

/** 确定性伪随机（mulberry32）：同一 seed 产出同一序列，跨平台一致 */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** 模型解析的接缝（测试注入假 provider；省略走真实 `resolveTavernChatProvider` + 酒馆通道） */
export type ProviderResolver = (
  ref?: { providerId?: string },
  fallbackProviderId?: string,
) => Promise<{ provider: AIProvider; fellBack: boolean }>

/**
 * 跑一轮跑团。**命令式副作用集中在末尾**：先组装 → 调模型 → 再一次性落库（线索 / 秘密 / 结局 / 流水）。
 *
 * @param userText 玩家这一轮的行动（如「我搜查抽屉」）
 * @param deps.difficulty 指定难度（省略 = 按 `kindOf` 归类取默认难度）
 * @param deps.chatFn 注入 AI 通道（测试用；省略走 `pickTavernChat` 选通道，ACP 就绪时自动走 Agent）
 * @param deps.resolveProvider 注入模型解析（测试用；省略走 `resolveTavernChatProvider`）
 */
export async function runKpTurn(
  session: RunSession,
  userText: string,
  cb: KpTurnCallbacks = {},
  deps: { chatFn?: ChatFn; difficulty?: number; resolveProvider?: ProviderResolver } = {},
): Promise<KpTurnResult> {
  const st = await getTavernSettings()
  const runChat = withIndependentAttribution(
    deps.chatFn ?? await pickTavernChat('tavern-reply', '本场跑团场景、规则层与检定结果', '生成 KP 裁决与叙述'),
  )
  let provider: AIProvider | null
  let modelName: string
  let fellBack: boolean
  if (deps.resolveProvider) {
    const r = await deps.resolveProvider(session.model, st.common.defaultProviderId)
    provider = r.provider
    modelName = r.provider.model
    fellBack = r.fellBack
  } else {
    const r = await resolveTavernChatProvider(runChat, session.model, st.common.defaultProviderId)
    provider = r.provider
    modelName = r.modelName
    fellBack = r.fellBack
  }

  // ① 系统先掷检定（按本局规则包；缺省 / 未知 ⇒ 默认 d20-lite，与 3.9.5 逐字等价）
  const pack = getRulePack(session.rulePack)
  const turnSeed = turnSeedOf(session)
  const rng = turnSeed !== undefined ? mulberry32(turnSeed) : undefined
  const rolled = pack.checkAction({ text: userText, difficulty: deps.difficulty, rng })
  const { kind, difficulty, roll, outcome } = rolled
  const check: KpCheck = { kind, difficulty, roll, outcome, label: rolled.label }

  // ② 组装 system：KP 层（含同伴知晓边界 / 暗牌）+ 4.0 场景卡 / 时钟 / 议程 / 事实（有才出现）
  //    → 这一场 → 记忆 → 协议 → 本轮检定 + 输出契约
  const pendingSecrets = session.secrets.filter(x => !x.unlocked).map(x => x.text)
  const setting = [
    pack.promptLayer({
      companions: session.companions,
      pendingSecrets,
      clueCount: session.clues.filter(c => c.acquired).length,
    }),
    buildScenarioLayer(session.scenario),
    buildClocksLayer(session.clocks),
    buildAgendasLayer(session.agendas),
    buildFactsLayer(session.facts),
  ].filter(Boolean).join('\n\n')
  // 引用的冻结世界版本（D4=A）：读那份**封存版**渲染成文本；取不到就整层不出现（不报错）
  const worldText = await resolveRunWorldText(session.worldRef)
  const system = buildSystemPrompt({
    tone: 'narrative',
    setting,
    world: worldText,
    worldTitle: session.worldRef
      ? `引用的世界版本（${session.worldRef.worldName ?? '世界'} v${session.worldRef.version}）`
      : undefined,
    scene: sceneText(session),
    memory: session.memory,
    protocol: st.protocol,
    tail: [
      `〖本轮检定〗行动归类：${kind}；难度 ${difficulty}；掷值 ${roll}；结果「${outcome}」。`,
      '请**照此结果**演这一幕（失败别写成成功），并**推进**剧情 —— 失败也要让事情发生。',
      '',
      buildKpVerdictSchema({
        clocks: (session.clocks ?? []).map(c => ({ id: c.id, name: c.name })),
        agendas: (session.agendas ?? []).map(a => ({ id: a.id, actor: a.actor, goal: a.goal })),
      }),
    ].join('\n'),
  })

  // ③ 历史 → 消息（按预算裁；与新回合的用户输入一起送）
  const p = resolveParamsOf('plot', st, session.params)
  const { temperature, ...extraOptions } = toOllamaOptions(p)
  const budget = historyBudget(totalBudget(p.contextBudget), system, st.common.fixedOverheadChars)
  const { kept } = trimHistory(toChatMessages(session.messages), budget)
  const messages: ChatMessage[] = [...kept, { role: 'user', content: userText }]

  cb.onPhase?.('KP 主持中')
  let raw = ''
  let cancelled = false
  try {
    raw = await runChat(provider, [{ role: 'system', content: system }, ...messages], {
      timeoutMs: timeoutMsOf(st),
      temperature,
      extraOptions,
      signal: cb.signal,
      onToken: cb.onToken,
      think: thinkOptOf(st),   // 与剧情/自由一致：角色扮演要「像人说话」，不要分析腔
    })
  } catch (e) {
    if (isCancelled(e)) cancelled = true
    else throw e
  }

  // ④ 切正文 / 裁决，并落一条行动流水
  const { prose, verdictRaw } = splitKpReply(raw)
  const verdict = verdictRaw
    ? parseKpVerdict(verdictRaw, {
        clockIds: (session.clocks ?? []).map(c => c.id),
        agendaIds: (session.agendas ?? []).map(a => a.id),
      })
    : null

  const action: RunAction = {
    id: uid(), at: Date.now(), text: userText.trim(), kind,
    difficulty, roll, outcome,
    consequence: verdict?.consequence?.trim() || undefined,
    ...(turnSeed !== undefined ? { seed: turnSeed } : {}),
  }

  let next: RunSession = {
    ...session,
    actions: [...session.actions, action],
    messages: prose
      ? [...session.messages, { id: uid(), role: 'user' as const, content: userText, at: Date.now() },
        { id: uid(), role: 'assistant' as const, content: prose, at: Date.now() }]
      : session.messages,
    updatedAt: Date.now(),
  }

  // ⑤ 线索 → 秘密 → 时钟 / 议程（仅非取消且有裁决）→ 结局（一次性走完，界面只读最终状态）
  if (verdict?.clue?.text) {
    const r = acquireClue(next, { text: verdict.clue.text, source: verdict.clue.source })
    next = r.session
  }
  if (verdict?.revealsSecretId) next = unlockSecretById(next, verdict.revealsSecretId)
  next = checkSecretUnlock(next).session
  // 4.0：时钟 / 议程由系统统一应用（白名单 + 每轮 ±1）；取消或没有裁决时绝不推进
  if (!cancelled && verdict?.clockDeltas?.length) next = applyClockDeltas(next, verdict.clockDeltas).session
  if (!cancelled && verdict?.agendaDeltas?.length) next = applyAgendaDeltas(next, verdict.agendaDeltas).session
  next = applyEndings(next)

  return { session: next, reply: prose, verdict, check, cancelled, modelName, fellBack }
}
