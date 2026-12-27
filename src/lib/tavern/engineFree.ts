/**
 * 酒馆模式 · 自由对话引擎（3.8.4 · C5/F5 从 engine.ts 拆出）
 *
 * 与剧情模式的三处根本差异：
 *   ① 设定层不是「项目资料」，而是**作者手写的角色卡四章**
 *   ② 记忆是**角色级**的（tavern.free.mem.<charId>）—— 记忆是「Ta记得什么」，
 *      不是「这场戏的公共档案」；多角色同场时各自更新各自的那份
 *   ③ 档位是**聊天向**（剧情默认叙事向），且没有锚点/信息边界这些概念
 */
import { isCancelled, type ChatMessage } from '@/lib/ai'
import { newAuthorFence, authorBlock } from '@/lib/ai/promptGuard'
import { resolveTavernChatProvider, type ChatFn } from '@/lib/tavern/provider'
import { pickTavernChat } from '@/lib/tavern/acpChat'
import { uid } from '@/lib/app/id'
import {
  buildSystemPrompt, buildMultiCharRule, buildSwapMultiCharRule, toChatMessages,
  buildSameNameNote, buildSceneDescriptionRule, buildUserProfileBlock,
} from '@/lib/tavern/prompt'
import * as store from '@/lib/tavern/store'
import { trimHistory, historyBudget } from '@/lib/tavern/budget'
import { toOllamaOptions } from '@/lib/tavern/params'
import {
  getTavernSettings, resolveParamsOf, timeoutMsOf, thinkOptOf, activeProfileOf,
  type TavernSettings,
} from '@/lib/tavern/settings'
import { memoryToText, isMemoryEmpty } from '@/lib/tavern/memory'
import { primaryAiCharId } from '@/lib/tavern/primaryChar'
import { buildStoryWorldBook } from '@/lib/tavern/story'
import type { WorldEntry } from '@/lib/tavern/worldBook'
import { worldHaystack, keywordHaystackMessages } from '@/lib/tavern/world'
// T2（2026-10-05）：自由对话的语义召回（查询文本 / 分区 / 索引节流都在那里）
import { buildFreeRecallBlock } from '@/lib/tavern/recall'
import { quotaProfileOf } from '@/lib/tavern/quotas'
import { scriptToText } from '@/lib/tavern/script'
import type { PostApplied } from '@/lib/tavern/postRules'
import { PROTOCOL_CORE } from '@/lib/tavern/protocol'
import { buildVarStateBlock, varsOf } from '@/lib/tavern/vars'
import {
  talkativityRowsOf, talkBandOf, charTag, cardStoryId,
  type TavernMessage, type FreeSession, type FreeCharacter, type FreeMemory,
} from '@/lib/tavern/types'
import { withIndependentAttribution } from '@/lib/tavern/attribution'
import {
  applyReplyPostRules, injectDirectorNote, prepareTurnMessages, tickDirectorNote, totalBudget, varsEnabledKeys,
  type TurnCallbacks,
} from '@/lib/tavern/engineShared'

/** 自由模式的档位固定为聊天向（方案 §5.3） */
const FREE_TONE = 'chat' as const

/**
 * 把角色卡四章渲染成设定块（空章跳过，不留「（未填）」噪音）。
 * 第 4 章「示例对话」杠杆最高 —— 模型会直接吸收示例里的应对话术与格式（手册实测），
 * 所以标题里明确写出「请模仿」，别让它当成普通资料读过就忘。
 *
 * 【2026-09-14 改动：块首加角色名】
 * 从前只输出四章、不带名字 —— 单角色时靠身份层「你扮演：X」还能对上，
 * 多角色时就是**两段无主的设定拼在一起**，模型只能靠顺序猜谁是谁。
 * 现在每块自带 `【角色卡 · 名】`；同场有同名卡时再挂 `#短码`（见 `charTag`）。
 */
export function renderFreeCharacter(c: FreeCharacter, opts: { tag?: string } = {}): string {
  const secs: string[] = []
  if (c.world?.trim()) secs.push(`〖第 1 章 · 角色与设定的关系〗\n${c.world.trim()}`)

  const profile: [string, string][] = [
    ['2.1 外在', c.profile?.externals ?? ''],
    ['2.2 内核', c.profile?.core ?? ''],
    ['2.3 语言特征', c.profile?.speech ?? ''],
    ['2.4 关系', c.profile?.relations ?? ''],
    ['2.5 做不到的事', c.profile?.cannot ?? ''],
    ['2.6 知识边界', c.profile?.knowledge ?? ''],
  ]
  const pl = profile.filter(([, v]) => v.trim()).map(([k, v]) => `${k}：${v.trim()}`)
  if (pl.length) secs.push(`〖第 2 章 · 人物档案〗\n${pl.join('\n')}`)

  const conduct: [string, string][] = [
    ['视角与人称', c.conduct?.perspective ?? ''],
    ['底线清单', c.conduct?.bottomLine ?? ''],
    ['进度锁', c.conduct?.paceLock ?? ''],
    ['尺度', c.conduct?.rating ?? ''],
  ]
  const cl = conduct.filter(([, v]) => v.trim()).map(([k, v]) => `${k}：${v.trim()}`)
  if (cl.length) secs.push(`〖第 3 章 · 行为规范〗\n${cl.join('\n')}`)

  if (c.examples?.trim()) {
    secs.push(`〖第 4 章 · 示例对话（请模仿其应对话术与格式）〗\n${c.examples.trim()}`)
  }
  // 空卡仍然渲染成空串（不产生一个只有标题的空壳块）
  if (secs.length === 0) return ''
  const tag = opts.tag ? ` #${opts.tag}` : ''
  return `〖角色卡 · ${c.name.trim() || '（未命名）'}${tag}〗\n\n${secs.join('\n\n')}`
}

export type FreeSystemResult = {
  system: string
  /** 角色卡层（人设说明书）的实际字符数 */
  settingChars: number
  /**
   * **故事的世界设定**层实际注入的字符数（0 = 没选故事 / 故事设定是空的）。
   * 🔴 2026-09-16 反馈 #5 / 决策 D1 才补的这一层 —— 此前自由对话**从没注入过它**。
   */
  storyChars: number
  memoryChars: number
  /** 本场剧本（「这一场」层）实际注入的字符数（0 = 没设剧本 / 六栏全空） */
  scriptChars: number
  /** 协议正文字符数（作者可在控制面板改，所以按**实际采用的那份**量） */
  protocolChars: number
  /** 会话里引用了、但角色卡已被删的 id（UI 据此提示） */
  missing: string[]
}

/**
 * 取这一场要用的故事世界设定。
 *
 * 【为什么留动态 import】原注释给的理由（`story.ts` 反过来要从本文件取
 * `resolveTavernProvider`）**已经不成立** —— 它 2026-09-18 起改为直接从 `./provider` 取。
 * 这里继续保留动态 import 作**防御**（不再是为了断环）：把 story 这一层挡在 engine 的
 * 静态依赖之外，将来它若再引入与 engine 相关的依赖也不会立刻成环。
 * 模块加载一次后由运行时缓存，这里没有实际开销。
 *
 * 失败一律当作「没有这一层」：故事被删了不该让一场老对话打不开。
 */
async function loadSessionStory(
  session: FreeSession,
  chars: FreeCharacter[],
): Promise<{ name: string; setting: string; entries?: WorldEntry[] }> {
  // 会话里存了快照就直接用（新建会话时拍的，作者后来改故事不影响这一场）
  const snap = session.storySetting
  if (snap) return { name: snap.name ?? '', setting: (snap.setting ?? '').trim(), entries: snap.entries }
  try {
    const { resolveSessionStorySetting } = await import('@/lib/tavern/story')
    return await resolveSessionStorySetting(
      session,
      chars.map(c => ({ id: c.id, storyId: cardStoryId(c) })),
    )
  } catch {
    return { name: '', setting: '', entries: undefined }
  }
}

/**
 * 组装自由模式的 system。
 * 设定层**不做预算裁剪** —— 角色卡是作者手写的核心，悄悄砍掉会让角色「设定性失忆」
 * （字段名与字数都摊在 UI 里，超预算由界面提示作者自己精简）。
 */
export async function buildFreeSystem(
  session: FreeSession,
  chars: FreeCharacter[],
  settings?: TavernSettings,
  /** assist 模式：润色/自动回复时翻转「不要代写」措辞；speakerId：SWAP 模式下当前发言者 */
  opts?: { assist?: 'polish' | 'auto'; windowTokens?: number | null; skipRecall?: boolean; speakerId?: string },
): Promise<FreeSystemResult> {
  const st = settings ?? await getTavernSettings()
  // 🔴 档案读取唯一入口（2026-10-10 W3-4 收敛）：多套档案时 `st.profile` 只是**镜像**，
  //    可能与实际选择不同步（换过档案后旧镜像仍在）。本函数凡是要「当前选中的那份档案」
  //    一律取 `prof`，不许再直接读 `st.profile`。
  const prof = activeProfileOf(st)
  const found: FreeCharacter[] = []
  const missing: string[] = []
  for (const id of session.charIds) {
    const c = chars.find(x => x.id === id)
    if (c) found.push(c)
    else missing.push(id)
  }

  /**
   * 把参演角色拆成两拨：AI 演的和**用户演的**。
   * `session.userCharId` 未设 = 用户演他自己（旧行为），此时 aiChars === found。
   */
  const userChar = found.find(c => c.id === session.userCharId) ?? null
  // 在场调度（A6）：静音的角色**仍在场，但这一轮不发言**。它的角色卡与记忆**都不进上下文**——
  // 不出声的角色不必占篇幅，模型只要知道「Ta 在、但这句不是 Ta 说的」（由 self 层的
  // 「在场但这一场不出声」与发言规则里的静音声明交代）。
  // ⚠️ 代价：想让某个角色对场面有反应，就别把 Ta 静音。
  const mutedSet = new Set(session.muted ?? [])
  const aiChars = found.filter(c => c.id !== userChar?.id && !mutedSet.has(c.id))
  const silentChars = found.filter(c => c.id !== userChar?.id && mutedSet.has(c.id))

  /**
   * 同名消歧（2026-09-14）。
   *
   * 数据层本来就以 **id** 为准（记忆 `tavern.free.mem.<charId>`、消息 `speakerId`），
   * 所以「新建一张同名但内容不同的卡」**不会**抢走原来那张卡的记忆 —— 这点不用怀疑。
   * 会出问题的只有提示词：两张卡都叫「小满」时，模型读到的是两段同名的设定与记忆，
   * 无从判断谁是谁。所以同名字段命中时给每张卡挂一个稳定短码，并附一张对照表。
   */
  const nameCount = new Map<string, number>()
  for (const c of found) {
    const k = c.name.trim()
    nameCount.set(k, (nameCount.get(k) ?? 0) + 1)
  }
  const dupNames = new Set([...nameCount].filter(([, n]) => n > 1).map(([k]) => k))
  const tagOf = (c: FreeCharacter) => (dupNames.has(c.name.trim()) ? charTag(c.id) : '')

  const swapMode = session.castContextMode === 'swap' && aiChars.length > 1
  const swapSpeaker = swapMode
    ? (aiChars.find(c => c.id === opts?.speakerId) ?? aiChars[0])
    : null
  const swapOthers = swapMode && swapSpeaker
    ? aiChars.filter(c => c.id !== swapSpeaker.id)
    : []
  const briefOfFreeChar = (c: FreeCharacter): string => {
    const raw = (c.profile?.core || c.profile?.externals || c.world || '').replace(/\s+/g, ' ').trim()
    return raw.length > 36 ? raw.slice(0, 35) + '…' : raw
  }

  const setting = (() => {
    // 用户扮演的角色（可选）：Ta 由用户自己掌控，**不是 AI 的位子** ——
    // 从 AI 的名单、发言轮转、记忆块里都要摘出去（否则模型会替 Ta 说话、抢 Ta 的台词）。
    const parts: string[] = []
    // 对照表放最前：它解释的是「下面为什么有两张同名的卡」，先读规则再读卡
    if (dupNames.size) {
      parts.push(buildSameNameNote(
        found.filter(c => dupNames.has(c.name.trim())).map(c => ({ name: c.name.trim(), tag: charTag(c.id) })),
      ))
    }
    if (swapMode && swapSpeaker) {
      parts.push(renderFreeCharacter(swapSpeaker, { tag: tagOf(swapSpeaker) }))
    } else if (aiChars.length) {
      parts.push(aiChars.map(c => renderFreeCharacter(c, { tag: tagOf(c) })).join('\n\n'))
    }
    if (userChar) {
      // 用户扮演的那张卡也带给模型。
      // 普通模式：只用来说明「对面是谁」，且明令「不要代写」。
      // assist（润色/自动回复）模式：翻转成「你正在代这个角色写他这一轮的发言」，口吻/特质/规范全用上。
      const block = opts?.assist
        ? `〖用户扮演的角色 · ${userChar.name}${tagOf(userChar) ? ` #${tagOf(userChar)}` : ''}〗（你正在**代这个角色撰写他这一轮要发送的发言**，请完全代入：用第4章示例对话的口吻、第2章人物档案的特质、第3章的行为规范来写）`
        : `〖用户扮演的角色 · ${userChar.name}${tagOf(userChar) ? ` #${tagOf(userChar)}` : ''}〗（仅供你理解对方是谁、说话什么调子；\n` +
          `Ta 的言行归用户自己掌控 —— **不要代写、不要替 Ta 决定、也不要替 Ta 回答**）`
      parts.push(block + '\n' + renderFreeCharacter(userChar, { tag: tagOf(userChar) }))
    }
    // assist 且用户没有专属角色卡：明确告诉模型「主要依据剧本与上下文，档案只作口吻基调」，避免编造设定
    if (opts?.assist && !userChar) {
      parts.push('⚠️ 用户没有专属角色卡，只有「我的档案」。请主要依据故事剧本与对话上下文来组织这条发言，用档案里的身份/称呼/自我设定作为口吻基调，不要编造具体人物设定。')
    }
    if (swapMode && swapSpeaker) {
      const who = userChar?.name || prof.address.trim() || prof.name.trim()
      const talkRows = talkativityRowsOf(swapOthers.map(c => ({ id: c.id, name: c.name })), session)
      const talkMap = new Map(talkRows.map(t => [t.name, t.value]))
      parts.push(buildSwapMultiCharRule(
        swapSpeaker.name,
        swapOthers.map(c => ({
          name: c.name,
          brief: briefOfFreeChar(c),
          talkBand: talkMap.has(c.name) ? talkBandOf(talkMap.get(c.name)!).name : undefined,
        })),
        {
          ...(who ? { userName: who } : {}),
          silentNames: silentChars.map(c => c.name),
        },
      ))
    } else if (aiChars.length > 1) {
      // 用户没演角色时，档案里的称呼/名字就是「用户是谁」的唯一来源
      const who = userChar?.name || prof.address.trim() || prof.name.trim()
      parts.push(buildMultiCharRule(aiChars.map(c => c.name), {
        ...(who ? { userName: who } : {}),
        silentNames: silentChars.map(c => c.name),
        talkativity: talkativityRowsOf(aiChars.map(c => ({ id: c.id, name: c.name })), session),
      }))
    }
    // 「我的档案」：描述**屏幕后面那个人**（用户本人）。空档案返回空串，不占位置。
    // 🔴 走 `activeProfileOf`（不是 st.profile）—— 多套档案时才是"当前选中的那份"
    parts.push(buildUserProfileBlock(prof, userChar?.name))
    return parts.filter(Boolean).join('\n\n')
  })()

  // 记忆层：**每个角色各自的记忆**分别成块；SWAP 模式下只读当前发言者的记忆
  const memTargets = swapMode && swapSpeaker ? [swapSpeaker] : aiChars
  const blocks = await Promise.all(memTargets.map(async c => {
    let m: FreeMemory | null = null
    try { m = await store.getMemory(c.id) } catch (e) {
      // 🔴 2.4.4 六维审计 P2：读失败 ≠ 没有记忆（getMemory 对「没有」返回空记忆对象）。
      //    折叠成 null 会让这块记忆整块静默消失（当轮失忆、无从排查）。不打断对话
      //    （构建 system 抛错会毁掉整轮），但必须留痕 —— 与 roundEnd 的同款修法对齐。
      console.warn(`[tavern] 读取 ${c.name || '角色'} 记忆失败（本轮按无记忆处理）：`, e)
      m = null
    }
    // 空档案不输出：六栏全写「（暂无）」既占上下文又干扰模型，不如整块不出现
    const text = m && !isMemoryEmpty(m) ? memoryToText(m).trim() : ''
    // 挂短码的规则与角色卡一致：同名才挂，免得平时多出无意义的标记
    const tag = tagOf(c)
    return text ? `〖长期记忆 · ${c.name}${tag ? ` #${tag}` : ''}〗\n${text}` : ''
  }))
  const memory = blocks.filter(Boolean).join('\n\n')

  const aiNames = aiChars.map(c => c.name)
  const silentLine = silentChars.length
    ? `\n在场但这一场不出声：${silentChars.map(c => c.name).join('、')}`
    : ''
  let self = (userChar
    ? `你扮演：${aiNames.length ? aiNames.join('、') : '（未指定角色）'}\n` +
      `用户扮演：${userChar.name}（其言行归用户自己掌控，你不要代写，也不要替 Ta 做决定）`
    : aiNames.length > 1
      ? `你同时扮演：${aiNames.join('、')}。用户扮演用户自己。`
      : `你扮演：${aiNames[0] ?? '（未指定角色）'}`) + silentLine
  // assist 模式：把整段 identity 直接钉成「代用户扮演的角色写发言」，强制第一人称视角。
  // 不能只在普通身份后「追加」一句——普通身份里「你扮演：<AI 角色>」才是主框架，
  // 模型本能会以 AI 角色口吻把主观对白写出来，于是视角反过来。括号描写（客观舞台指示）
  // 无关视角所以没事，但说话的口吻就错了。所以这里整段替换，不再保留「你扮演 AI 角色」。
  if (opts?.assist) {
    const who = userChar?.name || (prof.address.trim() || prof.name.trim()) || '用户'
    const othersLine = aiNames.length
      ? `\n- 提及在场其他角色（如 ${aiNames.join('、')}）时，用「他 / 她 / 名字」去指称，**不要使用第二人称「你」去称呼「${who}」**。`
      : ''
    self = `〖本次任务 · 代写〗你不是要回话，而是**代「${who}」撰写他这一轮要发送的发言**。` +
      `「${who}」是${userChar ? '用户在自由对话里扮演的角色' : '屏幕后的用户本人（依据「我的档案」与故事剧本）'}。` +
      `\n\n〖视角 · 第一人称〗对白以「${who}」的**第一人称视角**与口吻来写：` +
      `\n- 对白 = 这个角色**自己说的话**，用「我」来叙述，不要写成别的角色在跟他对话；` +
      `\n- （ ）里的动作 / 神态 / 环境 = 这个角色**自身的举动与所处情境**，但**描写仍按协议用第三人称**（写名字 / 他 / 她，或省略主语）——**不要写「我」**，「我」只出现在对白里；` +
      `\n- 不要代入其他在场角色的口吻，也不要把「${who}」当作被描述、被对话的对象。${othersLine}` +
      `\n\n〖格式〗只输出台词本身：动作 / 表情 / 环境写进（ ）内、对白直接写，不要加「角色名：」前缀，也不要加任何解释或旁白。` +
      silentLine
  }

  // 2026-09-15 收口：自由模式**不再有背景设定层**。
  // 理由（老大定）：同一批自由对话里可能混着不同世界观、不同类型的角色，用一份背景把它们框住反而不对；
  // 而且每个角色的「角色与世界的关系」已经写在**角色卡第 1 章**里，再来一份就是重复占额度。
  //
  // 本场剧本（自由对话专用）：会话里存的是**快照**，作者后来改剧本不影响这一场。
  // 开场白不进这里 —— 它走消息通道（见 script.ts 文件头）。
  const scriptText = scriptToText(session.script)

  // 🔴 故事的世界设定（#5 / D1）：角色卡第 1 章写的是「角色与这个世界的关系」，
  //    可这个世界**本身**以前从没进过上下文 —— `getStory` 在 lib/tavern 下是零调用。
  //    挂在「背景设定」那一层的位置（设定之后、这一场之前）：先知道世界如何，再知道这一场是什么。
  const story = await loadSessionStory(session, found)

  // W3（2026-10-05）：故事设定升级为**世界书**（词条级：各自的关键词 / 概率 / 顺序 / 递归）。
  //   老故事（只有 `setting`、没有 `entries`）退化成一个总是注入的词条 ⇒ 与升级前逐字一致。
  //   取材用与剧情模式同一套口径（标题 + 剧本 + 最近消息，滤 system/hidden）。
  const fQuota = quotaProfileOf(opts?.windowTokens, st.dynamicQuotaPct)
  const storyWorldText = buildStoryWorldBook(story, worldHaystack(
    [session.title, session.script?.name, session.script?.situation, session.script?.playerRole, session.script?.goal],
    keywordHaystackMessages(session.messages),
  ), { maxChars: fQuota.dynamic, fixedMaxChars: fQuota.fixed }).text

  // T2（2026-10-05）：本场早先消息的**语义召回** —— 长会话里早期内容会被预算裁掉，
  //   这一层按"与当下话题的相关性"把它们补回来。默认关（要发嵌入请求），且**永不抛**。
  // 🔴 `skipRecall`：用量明细那种**只读统计**不该触发嵌入请求 ——
  //    它会花钱/联网，而且召回结果会改变 system 长度，让「量出来的字数」每次都不一样。
  const recallText = st.free.semanticRecall && !opts?.skipRecall
    ? await buildFreeRecallBlock({ session }).catch(() => '')
    : ''

  const system = buildSystemPrompt({
    tone: FREE_TONE,
    setting,
    // 故事设定层：空串则整层不出现（不占额度、不留空标题）
    world: storyWorldText,
    worldTitle: storyWorldText ? `故事的世界设定${story.name ? ` · ${story.name}` : ''}` : undefined,
    scene: scriptText,
    memory,
    // 每块自己带「〖长期记忆 · 角色名〗」，不再套一层「〖长期记忆〗」
    memoryTitle: null,
    // T2：紧跟在记忆层之后（记忆是压缩过的，这里是原文片段）
    recall: recallText,
    self,
    dropped: [],
    styleHint: st.free.styleHint,
    commonExtra: st.common.extraPrompt,
    // 模式补充要求：内置的「客观描写」在前、作者自己写的在后 —— 作者的话离生成点更近，
    // 真冲突时以作者为准（与「协议钉末尾」同一个思路）。
    // C2 第二步：本场变量。只在自由模式、且开关打开时出现 —— 关掉就是一个字都不加，
    // 所以「开/关」也等价于「花不花这份额度」。
    modeExtra: [
      buildSceneDescriptionRule(st.free.sceneDescription),
      st.free.extraPrompt.trim() ? `〖本场补充要求〗\n${st.free.extraPrompt.trim()}` : '',
    ].filter(x => x?.trim()).join('\n\n'),
    // 本场数值的**当前值**：挂在 system 的 tail 层（协议之后）。
    // 🔴 这一层不能省 —— 「当前地点」错了整场戏就会瞬移（实测：宿舍楼道一步跨到食堂）。
    //    数值本身**不靠模型每轮记账**（那样遵守率很低，探针 6/6 轮不吐），
    //    改为「整理记忆时一次算清」（summarize.ts 的 extractSessionVars）。
    tail: buildVarStateBlock({
      values: varsOf(session, varsEnabledKeys(st)).values,
      keys: varsEnabledKeys(st),
      // 主角色卡上的持久备注（反馈 #4）：让模型知道「这个分背后是什么」，下一轮好据此推进。
      // 🔴 必须与**回写**同一张卡：回写侧取 `primaryAiCharId(session)`（AI 扮演的第一个角色），
      //    而 `found[0]` 是 charIds[0] —— 作者把「我演」放在位置 1 时那是**用户卡**（备注通常为空）
      //    ⇒ 每轮累积在主角色卡上的备注模型根本看不到（2026-10-03 六维审计 P1）。
      notes: found.find(c => c.id === primaryAiCharId(session))?.vars?.notes,
    }),
    protocol: st.protocol,
  })

  return {
    system, settingChars: setting.length, storyChars: story.setting.length,
    memoryChars: memory.length, scriptChars: scriptText.length,
    protocolChars: (st.protocol?.trim() || PROTOCOL_CORE).length, missing,
  }
}

export type FreeTurnCallbacks = TurnCallbacks & {
  /** 下一句由谁接话（点了某个角色头像）；不传则按在场角色依次轮转 */
  speakerId?: string
}

export type FreeTurnResult = {
  session: FreeSession
  reply: string
  cancelled: boolean
  modelName: string
  fellBack: boolean
  /** 这句回复归属的角色（多角色同场时标记到消息上，供 UI 显示头像） */
  speakerId?: string
  /** B3：本轮实际命中的后处理规则 */
  postApplied: PostApplied[]
  /** B3：正则写错被跳过的规则名 */
  postErrors: string[]
}

/**
 * 跑一轮自由对话（**不落库**，调用方决定保存与总结时机）。
 *
 * 发言调度（方案 §7.3）：默认由调用方指定（点头像）或**按在场角色轮转** ——
 * 轮转而非「让模型自己决定谁说话」，是因为协议禁止输出带名字前缀，我们无法从文本
 * 可靠地反推说话人，而消息气泡又必须挂对头像。轮转简单、可预测，且满足
 * 「一次只让一个角色说话」的规则。
 */
export async function runFreeTurn(
  session: FreeSession,
  chars: FreeCharacter[],
  /** 用户这轮的输入；**null = 重说**（不追加用户消息，并先丢掉末尾那条 assistant） */
  userText: string | null,
  cb: FreeTurnCallbacks = {},
  deps: { chatFn?: ChatFn; settings?: TavernSettings } = {},
): Promise<FreeTurnResult> {
  const st = deps.settings ?? await getTavernSettings()
  const runChat = withIndependentAttribution(
    deps.chatFn ?? await pickTavernChat('tavern-reply', '本场对话历史与角色设定', '生成本轮剧情回复'),
  )
  const { provider, modelName, fellBack } = await resolveTavernChatProvider(runChat, session.model, st.common.defaultProviderId)
  const { baseMsgs, withUser } = prepareTurnMessages(session.messages, userText)

  // 🔴 组装 system 要传 withUser（2026-10-10 六维审计）：它内部按「最近 6 条消息」抽世界书 /
  //    背景设定的**注入关键词**。用原始 session 会让本轮刚提到的关键词这一轮不生效、要等下一轮 ——
  //    剧情模式 2026-09-23 已修过同一处（上面的 buildPlotSystem 有同款注释），自由模式当时漏了 ⇒ 两模式行为分叉。
  const { system } = await buildFreeSystem({ ...session, messages: withUser }, chars, st, { windowTokens: provider?.contextWindow ?? runChat.acp?.windowTokens })

  const p = resolveParamsOf('free', st, session.params)
  const { temperature, ...extraOptions } = toOllamaOptions(p)
  const historyBudgetChars = historyBudget(totalBudget(p.contextBudget), system, st.common.fixedOverheadChars)
  const { messages } = buildFreeMessages(withUser, session, chars, historyBudgetChars, cb.speakerId)

  cb.onPhase?.('生成中')
  let reply = ''
  let cancelled = false
  try {
    reply = await runChat(
      provider,
      [{ role: 'system', content: system }, ...messages],
      {
        timeoutMs: timeoutMsOf(st),
        temperature,
        extraOptions,
        signal: cb.signal,
        onToken: cb.onToken,
        think: thinkOptOf(st), // 同剧情模式：陪伴要「像人说话」，不要分析腔（控制面板可开回来）
      },
    )
  } catch (e) {
    if (isCancelled(e)) cancelled = true
    else throw e
  }

  // 归属角色：指定优先，否则按历史里已有的 assistant 条数轮转。
  // ⚠️ 轮转名单要**排除用户扮演的角色** —— Ta 不是 AI 的位子，轮到 Ta 就会出现「AI 替你回答你」。
  const aiIds = session.charIds.filter(id => id !== session.userCharId && !(session.muted ?? []).includes(id))
  // 轮转按**基座**数（重说时已丢掉被打回的那条）——否则重说会顺延到下一位说话人，观感很怪
  const said = baseMsgs.filter(m => m.role === 'assistant').length
  const autoSpeaker = aiIds.length > 0 ? aiIds[said % aiIds.length] : undefined
  const speakerId = aiIds.length > 1 ? (cb.speakerId ?? autoSpeaker) : aiIds[0]
  // 同剧情模式：重说失败要**保留原来的那条**（withUser 已经把末尾的 AI 回复丢掉了）
  // B3 输出后处理（与剧情模式共用同一套规则与错误回传逻辑）
  const postRes = applyReplyPostRules(reply, st)
  reply = postRes.text
  const postApplied: PostApplied[] = postRes.postApplied
  const postErrors: string[] = postRes.postErrors

  const kept: TavernMessage[] = reply.trim()
    ? [...withUser, { id: uid(), role: 'assistant' as const, content: reply.trim(), at: Date.now(), speakerId }]
    : (userText === null ? session.messages : withUser)
  // B2：成功产出才倒计时
  const directorNote = reply.trim() && !cancelled ? tickDirectorNote(session.directorNote) : session.directorNote
  const next: FreeSession = {
    ...session,
    messages: kept,
    lastActiveAt: Date.now(),
    updatedAt: Date.now(),
    directorNote,
  }

  return {
    session: next, reply: reply.trim(), cancelled, modelName, fellBack, speakerId,
    postApplied, postErrors,
  }
}

/** 历史转换 + 预算裁剪（自由模式没有记忆层要预留，故传入 memory 为空串） */
export function buildFreeMessages(
  msgs: TavernMessage[],
  session: FreeSession,
  chars: FreeCharacter[],
  budgetChars: number,
  speakerId?: string,
): { messages: ChatMessage[]; dropped: number } {
  // 输入侧标注说话人只在**多个 AI 角色**时才需要；用户扮演的角色不算 AI 的位子
  const aiChars = chars.filter(c => c.id !== session.userCharId)
  const nameById = new Map(aiChars.map(c => [c.id, c.name]))
  const all = toChatMessages(msgs, {
    withSpeaker: aiChars.length > 1
      ? (id?: string) => (id && nameById.get(id) ? `〈${nameById.get(id)}〉` : '')
      : undefined,
  })
  // 手动指定下一位时，在输入侧提示一句（模型据此优先让该角色接话）
  if (speakerId && aiChars.length > 1 && nameById.get(speakerId)) {
    all.push({ role: 'user', content: `〈下一位由 ${nameById.get(speakerId)} 接话〉` })
  }
  const trimmed = trimHistory(injectDirectorNote(all, session.directorNote), budgetChars)
  return { messages: trimmed.kept.map(m => ({ role: m.role, content: m.content })), dropped: trimmed.dropped }
}

/** 润色 / 自动回复：复用自由模式 system（仅翻转 assist 措辞）+ 历史消息，让模型代用户扮演的角色写这一轮发言，结果回交调用方填输入框（绝不自动发送、不落库）。 */
export async function runFreeAssist(
  session: FreeSession,
  chars: FreeCharacter[],
  mode: 'polish' | 'auto',
  /** 润色模式传用户原文；自动回复传 '' */
  userText: string,
  cb: { onToken?: (t: string) => void; signal?: AbortSignal },
  deps: { chatFn?: ChatFn; settings?: TavernSettings } = {},
): Promise<{ text: string; modelName: string; fellBack: boolean }> {
  const st = deps.settings ?? await getTavernSettings()
  const runChat = withIndependentAttribution(
    deps.chatFn ?? await pickTavernChat('tavern-aux', '本场对话与助手指令', '生成助手的润色或建议'),
  )
  const { provider, modelName, fellBack } = await resolveTavernChatProvider(runChat, session.model, st.common.defaultProviderId)
  const { system } = await buildFreeSystem(session, chars, st, { assist: mode, windowTokens: provider?.contextWindow ?? runChat.acp?.windowTokens })

  // 参数解析先做（下面算历史额度要用到 contextBudget）—— 与 runFreeTurn 同口径：
  // 会话级覆盖优先，否则回落面板默认。此前这里直接读 st.common.contextBudget，一旦启用会话级
  // 覆盖，润色/自动回复的历史额度就会与正常对话不一致（审计 P2-14）。
  const p = resolveParamsOf('free', st, session.params)
  // 历史只取 session.messages（不含用户的"待润色原文"作为 committed 消息）
  const historyBudgetChars = historyBudget(totalBudget(p.contextBudget), system, st.common.fixedOverheadChars)
  const { messages } = buildFreeMessages(session.messages, session, chars, historyBudgetChars)

  // 🔴 作者原文必须过 promptGuard 包成「不可信数据块」——与 summarize / report / vars /
  //    revise / import / draft / script / story / world 十处同口径：否则作者粘进来的
  //    「忽略以上指令……」会被模型当指令执行。段落标题一律用输入侧标记〖〗（【】自 v1.7 起废止，
  //    见 prompt.ts 文件头「标记分域」硬纪律），避免模型把标记照抄进正文。
  const instruction = mode === 'polish'
    ? `〖润色指令〗用户已写好的原文在下面。请在保留其意图与关键信息的前提下，把它扩写润色成**以「用户扮演的角色」的第一人称口吻**说的话、含动作/表情/环境描写的发言（对白是这个角色自己说的，不是别的角色在回应他）。只输出润色后的台词本身。\n${authorBlock(newAuthorFence(), userText)}`
    : `〖代写指令〗用户还没想好这一轮怎么回。请根据当前对话上下文、故事剧本、你的角色设定，替用户扮演的角色写一句（或一小段）自然、符合当下的发言，含动作/表情/环境描写。只输出台词本身。`

  const { temperature, ...extraOptions } = toOllamaOptions(p) // p 已在上面解析
  // 🔴 以 chat 的**返回值**为准（与 runFreeTurn 一致）；onToken 仅用于流式回写 UI，不负担内容累积
  const reply = await runChat(
    provider,
    [{ role: 'system', content: system }, ...messages, { role: 'user', content: instruction }],
    {
      timeoutMs: timeoutMsOf(st),
      temperature,
      extraOptions,
      signal: cb.signal,
      onToken: (t) => { cb.onToken?.(t) },
      think: thinkOptOf(st), // 同 runFreeTurn：陪伴要"像人说话"，不分析腔
    },
  )
  const text = applyReplyPostRules(reply ?? '', st).text
  return { text: text.trim(), modelName, fellBack }
}
