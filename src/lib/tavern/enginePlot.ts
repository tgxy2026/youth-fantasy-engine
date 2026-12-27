/**
 * 酒馆模式 · 剧情推演引擎（3.8.4 · C5/F5 从 engine.ts 拆出）
 *
 * 一条完整的推演回合：
 *   组装上下文（按信息边界档位裁剪）→ 五层 system → 历史消息（按预算裁剪）→ 调模型 → 落库
 *
 * 🔴 本模块全程 `think: false`（显式传，见 §9.1 的说明）：
 *    角色扮演要的是「像人说话」，不是「想得深」。思考链会让正文带上分析腔，轮次越多越明显。
 *    这是对 ai.ts 全局政策（正文生成保持默认思考）的**有意例外**，不影响其他功能。
 */
import { isCancelled, type ChatMessage } from '@/lib/ai'
import { resolveTavernChatProvider, type ChatFn } from '@/lib/tavern/provider'
import { pickTavernChat } from '@/lib/tavern/acpChat'
import { uid } from '@/lib/app/id'
import { buildProjectContext } from '@/lib/ai/aiContext'
import {
  buildSystemPrompt, buildMultiCharRule, buildSwapMultiCharRule, toChatMessages, renderCastSetting,
} from '@/lib/tavern/prompt'
import * as store from '@/lib/tavern/store'
import { trimHistory, historyBudget } from '@/lib/tavern/budget'
import { toOllamaOptions } from '@/lib/tavern/params'
import {
  getTavernSettings, resolveParamsOf, timeoutMsOf, thinkOptOf,
  type TavernSettings,
} from '@/lib/tavern/settings'
import {
  getWorldSetting, buildPlotWorldBook, worldHaystack, keywordHaystackMessages,
} from '@/lib/tavern/world'
import { quotaProfileOf } from '@/lib/tavern/quotas'
import type { PostApplied } from '@/lib/tavern/postRules'
import {
  talkativityRowsOf, talkBandOf, hasCastSetting,
  type TavernSession, type TavernMessage, type TavernCast,
} from '@/lib/tavern/types'
import { withIndependentAttribution } from '@/lib/tavern/attribution'
import {
  applyReplyPostRules, injectDirectorNote, prepareTurnMessages, tickDirectorNote, totalBudget, type TurnCallbacks,
} from '@/lib/tavern/engineShared'

/** 剧情模式的档位固定为叙事向（方案 §5.3：剧情默认叙事向、自由默认聊天向） */
const PLOT_TONE = 'narrative' as const

/** 把角色分配表拆成三类 */
export function splitCast(cast: TavernCast[]) {
  return {
    user: cast.filter(c => c.role === 'user'),
    ai: cast.filter(c => c.role === 'ai'),
    silent: cast.filter(c => c.role === 'silent'),
  }
}

export type PlotSystemResult = {
  system: string
  /** 上下文（②层设定）实际占用的字符数，供 UI 显示 */
  settingChars: number
  /**
   * 本场背景设定**实际注入**的字符数（0 = 没填 / 关键词没命中 / 档位是 raw）。
   * 回传给界面是为了让「用量明细」用**同一份判定** —— 界面自己再算一遍必然漂移。
   */
  worldChars: number
  /** 被预算丢弃的段落名 */
  dropped: string[]
  /** ⑤ 世界书本轮命中的词条（仅元数据，供用量明细预览） */
  worldHits?: Array<{ id: string; title: string; chars: number }>
  /** ⑤ 世界书因动态额度被取舍的词条名 */
  worldDropped?: string[]
}

/**
 * 组装剧情模式的 system 消息（五层）。
 * 关键在 viewMode：沉浸档 → character-view（排除作者侧资料，防剧透）；
 * 导演档 → director-view（作者侧照带，但锚点仍然生效）。
 */
export async function buildPlotSystem(
  session: TavernSession,
  settings?: TavernSettings,
  /** 当前模型的上下文窗口（tokens）。给了就按 `quotas.fixedQuotaOf/dynamicQuotaOf` 算注入额度；
   *  不给 ⇒ 兜底 32K 档（老调用点 / 单测不必改）。 */
  windowTokens?: number | null,
  opts?: { speakNextId?: string },
): Promise<PlotSystemResult> {
  const st = settings ?? await getTavernSettings()
  // 参数优先级：会话参数 → 控制面板（通用层 + 模式层）→ TAVERN_DEFAULTS 兜底
  const p = resolveParamsOf('plot', st, session.params)
  const total = p.contextBudget
  const casts = splitCast(session.cast)
  // 在场调度（A6）：被静音的 AI 角色移到「在场不出声」名单。
  // 两者本来就是同一件事，不合并会出现「既在发言名单里、又被标为静音」的自相矛盾提示词。
  const mutedSet = new Set(session.muted ?? [])
  const speakingAi = casts.ai.filter(c => !mutedSet.has(c.cardId))
  const aiNames = speakingAi.map(c => c.name)
  const userNames = casts.user.map(c => c.name)
  const silentNames = [
    ...casts.silent.map(c => c.name),
    ...casts.ai.filter(c => mutedSet.has(c.cardId)).map(c => c.name),
  ]

  // ② 设定层：给上下文留出约 60% 的额度，其余留给对话历史与记忆。
  //    🔴 设定来源（A 档，老大 2026-09-14 选）：
  //      · 'both'   —— 项目原始资料 + 本场背景设定（默认，= 加开关之前的行为）
  //      · 'digest' —— 设定层只留骨架（作品概览 + 章节清单），世界交给背景设定。
  //        项目资料实测 4662 字/只进 5 段（丢 11 段，含章节清单与相关召回），换成骨架后
  //        设定层降到约 2200 字，省下的全还给对话历史。
  //      · 'raw'    —— 只用项目原始资料，背景设定那一层整层不出现
  const contextSource = st.plot.contextSource ?? 'both'
  const ctx = await buildProjectContext({
    budget: Math.round(total * st.plot.settingRatio),
    skeletonOnly: contextSource === 'digest',
    viewMode: session.mode === 'immersive' ? 'character-view' : 'director-view',
    // 未带入声明由 buildSystemPrompt 的 〖未带入的资料〗 层统一出，别在正文尾部再说一遍
    inlineDropNote: false,
    anchorChapterId: session.anchorChapterId,
    // 知情者过滤：多个 AI 角色时传入全部名字（aiContext 侧按「任一命中」匹配）
    knowerName: aiNames.join('、') || undefined,
    // 用锚点章做焦点召回：优先级高于通用章节清单
    focusChapterId: session.anchorChapterId,
  })

  // 多角色时才追加发言规则；SWAP 模式下聚焦当前发言者，其余在场者仅带轻量名片
  const swapMode = session.castContextMode === 'swap' && speakingAi.length > 1
  const swapSpeaker = swapMode
    ? (speakingAi.find(c => c.cardId === opts?.speakNextId) ?? speakingAi[0])
    : null
  const talkRows = talkativityRowsOf(
    speakingAi.map(c => ({ id: c.cardId, name: c.name })),
    session,
  )
  const talkMap = new Map(talkRows.map(t => [t.name, t.value]))
  const setting = swapMode && swapSpeaker
    ? `${ctx.text}\n\n${buildSwapMultiCharRule(
        swapSpeaker.name,
        speakingAi
          .filter(c => c.cardId !== swapSpeaker.cardId)
          .map(c => ({
            name: c.name,
            talkBand: talkMap.has(c.name) ? talkBandOf(talkMap.get(c.name)!).name : undefined,
          })),
        {
          hasUser: userNames.length > 0,
          silentNames,
        },
      )}`
    : aiNames.length > 1
      ? `${ctx.text}\n\n${buildMultiCharRule(aiNames, {
          hasUser: userNames.length > 0,
          silentNames,
          talkativity: talkRows,
        })}`
      : ctx.text

  // ④ 身份与知识边界
  const selfLines = [
    `你扮演：${aiNames.length ? aiNames.join('、') : '（未指定，按设定中最主要的角色演）'}`,
    userNames.length ? `用户扮演：${userNames.join('、')}（其言行归用户自己掌控，你不要代写）` : '',
    silentNames.length ? `在场但这一场不出声：${silentNames.join('、')}` : '',
  ].filter(Boolean)
  if (casts.ai.length > 1) {
    selfLines.push('⚠️ 你负责多个角色：一次只让其中一个说话，轮到谁由语境决定，不要替没开口的角色发言。')
  }

  // 扮演设定（方案 §6.4）：按 cardId 逐个读。AI 角色的是「你要怎么演」，
  // 作者角色的仅供 AI 理解对方口吻 —— 都填过才成块，全空则整层不出现。
  const castBlock = await buildCastBlock(casts)

  // ⑤ 本场背景设定（第 5 批）：作者**提炼**过的那份世界资料，**命中关键词才注入**。
  //    这是「不每次喂一大堆」的落点：与上面的设定层（项目原始资料）是两件事。
  // 'raw' 档 = 作者明确只要项目原始资料 → 背景设定整层不出现
  //
  // W3（2026-10-05）：注入判据升级为**世界书**（词条级）—— 见 world.ts 的 buildPlotWorldBook。
  //   它内部仍是「整份闸 ① → 词条闸 ②」两道，老数据（sections 无 keys、整份 keywords 为空）
  //   走出来的文本与升级前**逐字一致**。
  const worldSetting = await getWorldSetting()
  const worldHay = worldHaystack(
    [session.title, session.anchorChapterLabel, session.scene?.place, session.scene?.time, session.scene?.description],
    // 取材口径收在 world.ts（滤 system / hidden + 取最近若干条）—— 调用方不必记着过滤
    keywordHaystackMessages(session.messages),
  )
  // 两层额度一次算清（见 quotas.ts）：固定层给一句话总纲，动态层给各节词条。
  const wQuota = quotaProfileOf(windowTokens, st.dynamicQuotaPct)
  const worldBookRes = contextSource !== 'raw'
    ? buildPlotWorldBook(worldSetting, worldHay, {
      maxChars: wQuota.dynamic, fixedMaxChars: wQuota.fixed,
    })
    : { text: '', hits: [], skippedByProb: [], dropped: [] }
  const worldText = worldBookRes.text

  const pickedSpeaker = opts?.speakNextId
    ? speakingAi.find(c => c.cardId === opts.speakNextId)
    : undefined
  const speakNextHint = pickedSpeaker
    ? `\n\n【本轮点名】请优先由「${pickedSpeaker.name}」回应这一轮，其他在场角色自然配合即可，不要抢戏。`
    : ''

  const system = buildSystemPrompt({
    tone: PLOT_TONE,
    setting,
    world: worldText,
    memory: session.memory,
    self: selfLines.join('\n'),
    cast: castBlock,
    dropped: ctx.dropped,
    styleHint: st.plot.styleHint,
    commonExtra: st.common.extraPrompt,
    modeExtra: st.plot.extraPrompt.trim() ? `〖本场补充要求〗\n${st.plot.extraPrompt.trim()}` : '',
    protocol: st.protocol,
  }) + speakNextHint

  return {
    system,
    settingChars: ctx.chars,
    worldChars: worldText.length,
    dropped: ctx.dropped,
    worldHits: worldBookRes.hits.map(e => ({
      id: e.id,
      title: e.title || (e.id === 'world-brief' ? '一句话总纲' : '未命名词条'),
      chars: e.body.length,
    })),
    worldDropped: worldBookRes.dropped.map(e => e.title || '未命名词条'),
  }
}

/** 逐个读取扮演设定并渲染（无任何填写时返回空串 → 整层跳过） */
async function buildCastBlock(casts: ReturnType<typeof splitCast>): Promise<string> {
  const load = async (list: typeof casts.ai, kind: 'ai' | 'user') => {
    const rows = await Promise.all(list.map(async c => ({
      name: c.name,
      // 🔴 2.4.4 六维审计 P2：读失败折叠成 null = 该角色的扮演块整层静默消失，至少留痕
      cs: await store.getCastSetting(c.cardId).catch(e => { console.warn(`[tavern] 读取 ${c.name || '角色'} 扮演设定失败（本轮按未填写处理）：`, e); return null }),
    })))
    return rows.filter(r => r.cs && hasCastSetting(r.cs))
      .map(r => renderCastSetting(r.name, r.cs!, kind))
      .filter(Boolean)
  }
  const [aiBlocks, userBlocks] = await Promise.all([
    load(casts.ai, 'ai'),
    load(casts.user, 'user'),
  ])
  return [...aiBlocks, ...userBlocks].join('\n\n')
}

export function buildPlotMessages(session: TavernSession, budgetChars: number): { messages: ChatMessage[]; dropped: number } {
  const casts = splitCast(session.cast)
  const nameById = new Map(casts.ai.map(c => [c.cardId, c.name]))
  const all = toChatMessages(session.messages, {
    // 多角色同场：输入侧标注这句是谁说的（协议禁止的是**输出**写名字前缀，输入标注不冲突）
    withSpeaker: casts.ai.length > 1
      ? (id?: string) => (id && nameById.get(id) ? `〈${nameById.get(id)}〉` : '')
      : undefined,
  })
  const trimmed = trimHistory(injectDirectorNote(all, session.directorNote), budgetChars)
  return { messages: trimmed.kept.map(m => ({ role: m.role, content: m.content })), dropped: trimmed.dropped }
}

export type PlotTurnCallbacks = TurnCallbacks

export type PlotTurnResult = {
  /** 追加了两条消息（user + assistant）后的会话（调用方负责落库） */
  session: TavernSession
  reply: string
  cancelled: boolean
  /** 本轮实际使用的模型名（UI 可显示） */
  modelName: string
  /** 是否因没配酒馆模型而回退到了全局活动模型 */
  fellBack: boolean
  /** B3：本轮实际命中的后处理规则（界面据此提示，空数组 = 一个字没改） */
  postApplied: PostApplied[]
  /** B3：正则写错被跳过的规则名（有它就该去面板上改，否则规则是静默失效的） */
  postErrors: string[]
}

/**
 * 跑一轮：把用户输入送进模型，把回复追进会话。
 * **不落库**（调用方决定何时保存，便于「先预览再采纳」的交互）。
 */
export async function runPlotTurn(
  session: TavernSession,
  /** 用户这轮的输入；**null = 重说**（不追加用户消息，并先丢掉末尾那条 assistant） */
  userText: string | null,
  cb: PlotTurnCallbacks = {},
  deps: { chatFn?: ChatFn; settings?: TavernSettings; speakNextId?: string } = {},
): Promise<PlotTurnResult> {
  const runChat = withIndependentAttribution(
    deps.chatFn ?? await pickTavernChat('tavern-reply', '本场剧情对话与角色设定', '生成剧情回复'),
  )
  const st = deps.settings ?? await getTavernSettings()
  const { provider, modelName, fellBack } = await resolveTavernChatProvider(runChat, session.model, st.common.defaultProviderId)
  const p = resolveParamsOf('plot', st, session.params)
  /** temperature 单独拎出来（chat 的唯一真源），其余整体透传 */
  const { temperature, ...extraOptions } = toOllamaOptions(p)

  cb.onPhase?.('组装上下文')

  const { withUser } = prepareTurnMessages(session.messages, userText)

  // 🔴 组装 system 放在这里（2026-09-23 六维审计）：它内部按「最近 6 条消息」抽背景设定的**注入关键词**，
  //    原先在本轮输入并进历史**之前**调用 ⇒ 关键词漏掉本轮 user 输入，一个新关键词要等下一轮才生效。
  //    把 withUser 交给它即可，无需改签名（内部仍是 session.messages.slice(-6)）。
  const mutedSet = new Set(session.muted ?? [])
  const pickedSpeaker = deps.speakNextId
    ? splitCast(session.cast).ai.find(c => c.cardId === deps.speakNextId && !mutedSet.has(c.cardId))
    : undefined
  const { system } = await buildPlotSystem(
    { ...session, messages: withUser },
    st,
    provider?.contextWindow ?? runChat.acp?.windowTokens,
    pickedSpeaker ? { speakNextId: pickedSpeaker.cardId } : undefined,
  )

  // 🔴 记忆**已经拼在 system 里**了（buildSystemPrompt 干的）—— 所以这里**没有也不该有**
  //    「记忆长度」参数：historyBudget 早把那形参删了（2026-10-02 六维审计待办），
  //    签名上就不给「重复扣两遍」留口子（2026-09-14 修 C 档的加强版）。
  const historyBudgetChars = historyBudget(
    totalBudget(p.contextBudget), system, st.common.fixedOverheadChars)
  const { messages } = buildPlotMessages({ ...session, messages: withUser }, historyBudgetChars)

  cb.onPhase?.('生成中')
  let reply = ''
  let cancelled = false
  try {
    reply = await runChat(
      provider,
      [{ role: 'system', content: system }, ...messages],
      {
        timeoutMs: timeoutMsOf(st),
        // 采样参数：temperature 走 chat 的唯一真源，其余（top_p / top_k /
        // repeat_penalty / presence_penalty / num_ctx）走 extraOptions 透传。
        // 此前这些参数压根没下发过，控制面板上的旋钮会是死的。
        temperature,
        extraOptions,
        signal: cb.signal,
        onToken: cb.onToken,
        // 见文件头：角色扮演默认关闭思考（对 ai.ts 全局政策的有意例外）—— 控制面板可开回来
        think: thinkOptOf(st),
      },
    )
  } catch (e) {
    if (isCancelled(e)) cancelled = true
    else throw e
  }

  // 取消 / 空回复时**不追加**占位消息（原先写成 `|| cancelled` 会留下一个空气泡，让「取消」看起来像真聊了一轮）。
  // 重说失败时更要小心：那时 withUser 已经把原回复丢掉了 —— 必须**保留原来的 messages**，
  // 否则一次失败就把那条回复删没了。
  // B3 输出后处理（与自由模式共用同一套规则与错误回传逻辑）
  const postRes = applyReplyPostRules(reply, st)
  reply = postRes.text
  const postApplied: PostApplied[] = postRes.postApplied
  const postErrors: string[] = postRes.postErrors

  const kept: TavernMessage[] = reply.trim()
    ? [...withUser, {
        id: uid(),
        role: 'assistant' as const,
        content: reply.trim(),
        at: Date.now(),
        ...(pickedSpeaker ? { speakerId: pickedSpeaker.cardId } : {}),
      }]
    : (userText === null ? session.messages : withUser)
  // B2：成功产出才倒计时（取消/报错不扣轮次）
  const directorNote = reply.trim() && !cancelled ? tickDirectorNote(session.directorNote) : session.directorNote
  // 🔴 审计 2026-09-17（P1）：重说**成功替换**了末尾那条回复时，若水位线正指着被替换的那条，
  //    说明已总结进本场记忆的内容里含这次作废的回复 → 清记忆 + 水位线退到新末尾。
  //    只在 reply 非空时处理：取消 / 空回复时原回复被保留、记忆仍然有效，不能误清。
  const replacedId = userText === null && reply.trim()
    ? session.messages[session.messages.length - 1]?.id
    : undefined
  const next: TavernSession = store.rewindAfterReroll({
    ...session, messages: kept, updatedAt: Date.now(),
    directorNote,
  }, replacedId)

  return { session: next, reply: reply.trim(), cancelled, modelName, fellBack, postApplied, postErrors }
}
