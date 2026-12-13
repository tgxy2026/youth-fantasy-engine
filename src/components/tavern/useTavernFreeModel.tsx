/**
 * 自由对话（酒馆模式）的**状态与生命周期**（从 `TavernFree.tsx` 拆出来的，2026-09-19）。
 *
 * 【为什么这么拆】原文件 1935 行（全项目最大）：逻辑 1119 行 + 视图 700 行，
 *   JSX 直接用到 95 个组件作用域名字（全组件声明 143 个）。自由对话又是全项目交互最密的一页
 *   （流式输出、逐条改删、收尾多阶段、数值/记忆/日记），所以拆法仍是**只搬不改**：
 *   状态 / effect / 动作整体收进来，视图侧同名解构接回去 —— JSX 一个字不动。
 *
 * 🔴 搬动时逐条保住的红线：
 *   · **收尾不可取消 → 现在可取消**（本轮审计 P1-2）：`endRound` 全程下传 signal，
 *     中止 ≠ 失败（措辞按 /取消|abort/ 区分），中止时一条都不落库、水位线不推进；
 *   · 数值/设定审查失败不再被静默吞掉（`RoundEndResult.warnings[]` 由界面如实显示）；
 *   · 会话存**快照非引用**：`snapshotStorySetting` 落库后再读，别改成读活设定；
 *   · 水位线只认 `nextWatermark` 的口径（同一消息集两处过滤条件必须一致）。
 */
/**
 * 酒馆模式 · 自由对话（tavern-free）
 *
 * 定位：**陪伴**。自建角色卡的长期对话 —— 记得住事、有时间流逝感、换场景可开新会话
 * （记忆按角色共享，不随会话走）。
 *
 * 【2026-09-14 第三轮改版：页面版式对齐「剧情推演」】
 *   · 页面上的**角色列表撤掉了** —— 选角色改由「＋ 新建对话」弹窗承担（位置槽位 + 搜索选角），
 *     左栏腾给**会话列表**，一屏能看到所有对话、点一下就切，不再挂在某个角色下面；
 *   · 因此会话列表是**全局的**（跨角色）：每条副行标出在场角色，否则分不清这是和谁聊的；
 *   · 「记忆 / 日常」依然是**角色级**的，所以打开会话时取**该会话第一个角色**作为主角色
 *     （`primary`）来读记忆、跑总结、推进日常 —— 多角色会话下这是唯一自洽的口径。
 *
 * 【无服务端带来的三个 UI 义务（方案 §11 明确要求，不能吞掉）】
 *   1. 总结「不即时」—— 只能回复后判阈值、或下次打开补算。界面必须显示
 *      「记忆更新于 X」，让作者知道记忆的时效边界。
 *   2. 会话超长后早期原文会从上下文消失 —— 原文仍在记录里可翻回，
 *      但预算条要显示占用，别让作者以为模型还记得。
 *   3. 记忆是**角色级**的：换会话不会重来，所以新建对话时要写清这一点。
 *
 * 遵守项目约定：弹窗用共享 Modal，按钮用 Button，禁 window.confirm（用 confirmDialog），
 * 提示用 showToast。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { useFreeTurn } from '@/components/tavern/useFreeTurn'
import { useTavernFreeCheckpoints } from '@/components/tavern/useTavernFreeCheckpoints'
import { useTavernFreeVars } from '@/components/tavern/useTavernFreeVars'
import { useTavernFreeSessionOps } from '@/components/tavern/useTavernFreeSessionOps'
import { useTavernFreeSidebar } from '@/components/tavern/useTavernFreeSidebar'
import { useFreeRoundEnd } from '@/components/tavern/useFreeRoundEnd'
import { useFreeRevise } from '@/components/tavern/useFreeRevise'
import { primaryAiCharId } from '@/lib/tavern/primaryChar'
import { useTavernReady } from '@/components/tavern/useTavernReady'

import { showToast } from '@/components/dialogs/dialogs'
import { type FreeDraft } from '@/components/tavern/TavernFreeSetup'
import * as store from '@/lib/tavern/store'
// T2：本场索引的自动更新（永不抛、不阻塞对话）
import { autoIndexFreeSession } from '@/lib/tavern/recall'
import { varsEnabledKeys } from '@/lib/tavern/engine'
import type { PostApplied } from '@/lib/tavern/postRules'
import { advanceDaily, shouldAdvanceDaily } from '@/lib/tavern/daily'
import { uid } from '@/lib/app/id'
import { acquireSummaryLock, assertSummaryLock, releaseSummaryLock } from '@/lib/tavern/memory'
import {
  type FreeCharacter, type FreeMemory, type FreeSession, type TavernMessage,
  type FreeSessionIndexItem, type TavernCharIndexItem, type DailyState,
  type TavernStoryIndexItem,
} from '@/lib/tavern/types'
import { migrateVarScale, VAR_SCALE, emptyVars } from '@/lib/tavern/vars'
// 3.0 · W2-4b（§13 F1）：卡上没有持久数值时，按卡文「进度锁」声称的阶段给非 0 起点
import { paceLockStartValues } from '@/lib/tavern/paceLockBands'
import { readCardField } from '@/lib/tavern/types'
import { snapshotOf, openingToMessage } from '@/lib/tavern/script'
import { getScript } from '@/lib/tavern/script'
import { getTavernSettings, memoryLimitsOf, activeProfileOf, DEFAULT_TAVERN_SETTINGS, DEFAULT_TAVERN_PROFILE, type TavernSettings } from '@/lib/tavern/settings'
import { listStories, getStory, snapshotStorySetting } from '@/lib/tavern/story'
import { type SpeakerInfo } from '@/lib/tavern/exportDoc'
import { buildStatusModel } from '@/lib/tavern/status'


/**
 * 反馈 #4 配套：会话自身还没数值（新会话 / 老会话未初始化）但主角色卡上已有持久数值时，
 * 把那一份拉进会话当起点 —— 上一次处出来的好感下一场接着算，而不是从 0 起；
 * 也顺手修好了反馈 #1「数值不显示」（之前 createFreeSession 从不初始化 vars，面板只能永远停在 0）。
 */
async function seedSessionVarsFromCard(s: FreeSession): Promise<FreeSession> {
  if (s.vars) return s
  const id = primaryAiCharId(s)
  if (!id) return s
  const card = await store.getFreeChar(id).catch(() => null)
  if (!card) return s
  // ① 卡上有持久数值 ⇒ 以那份为准（那是上一场处出来的真进度，不能被静态卡文盖掉）
  if (card.vars) return { ...s, vars: { values: card.vars.values, turnSeq: 0, log: [], scale: VAR_SCALE } }
  // ② 🔴 W2-4b（§13 F1）：卡上没有持久数值 ⇒ 按卡文「进度锁」**声称的阶段**给非 0 起点。
  //    否则会出现「卡文写着『已完全信任』、数值却是 0（中立）」—— 模型看到裸 0 就把角色
  //    演成刚认识的陌生人（主人报障「对士道像陌生人」的成因之一）。
  //    档位锚点复用 VAR_BANDS 的区间中点；推不出（卡文空 / 无阶段措辞）⇒ 保持原行为。
  const seed = paceLockStartValues(readCardField(card, 'conduct.paceLock'))
  if (!seed) return s
  return { ...s, vars: { values: { ...emptyVars().values, ...seed }, turnSeq: 0, log: [], scale: VAR_SCALE } }
}

export function useTavernFreeModel() {
  // ---------- 数据 ----------
  /** 角色卡索引：只用来显示名字（页面不再用它做选择） */
  const [chars, setChars] = useState<TavernCharIndexItem[]>([])
  /** 当前会话的**主角色**（AI 扮演的第一个角色，见 primaryAiCharId）：本场状态挂它身上 */
  const [charCard, setCharCard] = useState<FreeCharacter | null>(null)
  const [sessions, setSessions] = useState<FreeSessionIndexItem[]>([])
  /** 故事列表（左栏把对话挂在故事下面；老大 2026-09-16 定） */
  const [stories, setStories] = useState<TavernStoryIndexItem[]>([])
  /** 左栏树里被**收起**的故事（默认全展开 —— 对话不多时先让作者看见全貌） */
  const [closedStoryIds, setClosedStoryIds] = useState<string[]>([])
  const [session, setSession] = useState<FreeSession | null>(null)
  /**
   * 记忆是**角色级**的：一场对话里有几个角色就有几份档案。
   * 所以存成 map。注意右侧面板已改为显示「本场状态」而非记忆（老大 2026-09-16 定），
   * 记忆只在点「结束本轮对话」时整理，阅读入口在角色卡片页。
   */
  const [mems, setMems] = useState<Record<string, FreeMemory | null>>({})
  /** 右栏「Ta这几天的生活 / 心情」看的是谁 —— 默认取第一个 **AI 扮演** 的角色（用户演的那位不是观察对象） */
  const [statusCharId, setStatusCharId] = useState('')
  /** 右栏「本场状态」当前看哪位角色的数值（默认 AI 扮演的主角色）；多角色时才需切换（反馈 #4） */
  const [varsCharId, setVarsCharId] = useState('')
  const [summaryProviderId, setSummaryProviderId] = useState('')

  // ---------- UI ----------
  const [loading, setLoading] = useState(true)
  const [setupOpen, setSetupOpen] = useState(false)
  /** 左栏会话筛选词 */
  const [q, setQ] = useState('')
  const [input, setInput] = useState('')
  /** B3：上一轮后处理实际改了什么 */
  const [postNotice, setPostNotice] = useState<{ applied: PostApplied[]; errors: string[] }>({ applied: [], errors: [] })
  /** Ta这几天的生活与心情（方案 §4.7：靠时间差推进，没有常驻进程） */
  const [daily, setDaily] = useState<DailyState | null>(null)
  const [showDaily, setShowDaily] = useState(false)
  /**
   * 右栏当前看哪一页（2026-09-16 老大定：原先「对话上方那条角色状态」并进右栏，两页切换）。
   *
   * 默认停在「本场状态」：好感 / 信任 / 精神这些**每轮都在变**，是聊的时候盯得最多的一块。
   * 「角色状态」是整理完才长出来的（关系与计数），看一眼就切回去，没必要抢默认位。
   * 用了会话级 state（不落库）：它跟「作者此刻想看什么」有关，不是项目的持久设置。
   */
  const [statusTab, setStatusTab] = useState<'status' | 'vars' | 'cp'>('vars')
  /** 用量明细弹窗（额度怎么分的） */
  const [usageOpen, setUsageOpen] = useState(false)
  /** 很久没来时Ta留着的一句话（§7.5），展示后清除 */
  const [greeting, setGreeting] = useState('')
  /** 本会话在场角色的完整卡（多角色渲染需要） */
  const [castCards, setCastCards] = useState<FreeCharacter[]>([])
  /** 手动指定下一位接话的角色（空 = 按轮转） */
  const [speakNext, setSpeakNext] = useState('')
  /** 「在场调度」弹窗（静音 / 健谈度，A6） */
  const [directorOpen, setDirectorOpen] = useState(false)
  /** 导出文档弹窗（B5） */
  const [exportOpen, setExportOpen] = useState(false)
  /** 设定更新：AI 读对话 → 列出「设定可能该改了」，由作者逐条裁决 */
  /** 控制面板设置（记忆与日常阈值都从这儿来）—— 读不到时用出厂默认，不含糊 */
  const [tavernSettings, setTavernSettings] = useState<TavernSettings | null>(null)
  // ---------- AI 就绪（2026-09-22 六维审计 F1）----------
  // 酒馆自由对话原先整条链路都没有就绪守卫，未配模型时点发送会一路走到 provider 抛错。
  // 🔴 判据必须走酒馆自己的 provider 链（会话 model → 面板 defaultProviderId → 全局活动模型）：
  //    直接套全局那个会禁掉「全局留空 + 面板指定模型」这一有效配置（tests/uiUxGuards 钉着）。
  //    依赖两项 id 而非整个对象：id 变了才需要重算，免得每次渲染都触发一次异步解析。
  //    ⚠️ 必须放在 `session` / `tavernSettings` 声明**之后**（JS 的 let/const 有 TDZ）。
  const tavernReady = useTavernReady(session?.model?.providerId, tavernSettings?.common.defaultProviderId)

  /** 当前会话 id 的 ref：判断「是不是真的换了会话」用 —— 点左栏里当前这一场不该把在途生成杀掉 */
  const sessionIdRef = useRef<string | null>(null)
  useEffect(() => { sessionIdRef.current = session?.id ?? null }, [session])
  const scrollRef = useRef<HTMLDivElement>(null)

  /** 记忆与日常阈值（控制面板）。读到设置前先用出厂默认，免得界面闪一个错的数字。 */
  const lim = useMemo(
    () => memoryLimitsOf(tavernSettings ?? DEFAULT_TAVERN_SETTINGS),
    [tavernSettings],
  )
  /**
   * 本场数值启用哪几项。空数组 = 整块不显示、提示词里也没有（与引擎同一判定函数，
   * 别在界面里再写一份 —— 两处只要有一处不同，就会出现「界面显示着、模型却不知道」）。
   */
  const varKeys = useMemo(
    () => varsEnabledKeys(tavernSettings ?? DEFAULT_TAVERN_SETTINGS),
    [tavernSettings],
  )

  const nameOf = useCallback((id: string) => chars.find(c => c.id === id)?.name ?? '', [chars])

  /**
   * 导出文档时「这句是谁说的」（B5）：按**角色名**署名。
   * 用「角色」这种占位名在导出稿里等于没署 —— 多角色同场时整篇就认不出谁在说。
   */
  const exportSpeakerOf = useCallback((m: TavernMessage): SpeakerInfo => {
    if (m.role === 'user') {
      return { label: (session?.userCharId && nameOf(session.userCharId)) || '你', side: 'user' }
    }
    return { label: nameOf(m.speakerId ?? '') || '角色', side: 'ai' }
  }, [session?.userCharId, nameOf])

  const refreshSessions = useCallback(async () => {
    try {
      setSessions(await store.listFreeSessions())
    } catch {
      showToast('读取会话列表失败', 'error')
    }
  }, [])

  /** 故事列表（左栏把对话挂在故事下面；老大 2026-09-16 定） */
  const refreshStories = useCallback(async () => {
    try { setStories(await listStories()) } catch { setStories([]) }
  }, [])
  // 生成链路（流式状态机 + 发送 / 重说 / 润色 / 自动回复）—— 见 useFreeTurn.ts
  const turn = useFreeTurn({
    session, setSession, input, setInput, charCard, castCards, speakNext, setSpeakNext,
    setCharCard, setCastCards, setPostNotice, setGreeting,
    varKeys, tavernSettings, summaryProviderId, nameOf, refreshSessions,
  })
  const {
    streaming, streamText, setStreamText, phase, assistBusy, choices, choicesBusy, clearChoices,
    send, stop, reroll, quickActions, fillInput, inputRef, lastAiId, selectVariant,
    cancelInFlight, persistCharVars,
  } = turn

  // ---------- 加载 ----------
  useEffect(() => {
    // 🔴 卸载守卫：加载途中切页签/关面板很常见（数据慢时尤其），无守卫会往已卸载组件 setState
    let alive = true
    void (async () => {
      try {
        // 模型与总结模型统一由控制面板管（原先那个「模型设置」面板已下线）
        const [cs, st] = await Promise.all([
          store.listFreeChars(),
          getTavernSettings().catch(() => DEFAULT_TAVERN_SETTINGS),
        ])
        if (!alive) return
        setChars(cs)
        setTavernSettings(st)
        setSummaryProviderId(st.free.summaryProviderId)
        setSessions(await store.listFreeSessions())
        if (!alive) return
        await refreshStories()
      } catch (e) {
        if (alive) showToast(`读取失败：${e instanceof Error ? e.message : String(e)}`, 'error')
      } finally {
        if (alive) setLoading(false)
      }
    })()
    return () => { alive = false }
  }, [refreshStories])

  // ---------- 日常推进与主动留言（§4.7 / §7.5） ----------
  /**
   * 距上次活跃够久就补写「这几天的生活」，并拿到Ta留的一句话。
   * 静默执行：失败不打扰（下次打开还会再试），也不阻塞对话。
   */
  const advanceIfNeeded = useCallback(async (card: FreeCharacter, cur?: DailyState | null) => {
    const d = cur ?? (await store.getDaily(card.id).catch(() => null))
    if (!shouldAdvanceDaily(d, Date.now(), lim.dailyAdvanceMs)) return
    const lockToken = acquireSummaryLock(Date.now(), lim.lockTtlMs)
    if (!lockToken) return // 与总结共用一把锁，避免两个窗口同时写
    try {
      const mem = await store.getMemory(card.id).catch(() => null)
      const res = await advanceDaily({
        char: card,
        prev: d,
        memory: mem,
        providerId: summaryProviderId || undefined,
        logKeep: lim.dailyLogKeep,
      })
      assertSummaryLock(lockToken)
      await store.saveDaily(res.state)
      setDaily(res.state)
      if (res.greeting) {
        assertSummaryLock(lockToken)
        await store.setGreeting(card.id, res.greeting)
        assertSummaryLock(lockToken)
        const g = await store.takeGreeting(card.id)
        if (g) setGreeting(g)
      }
    } catch {
      /* 静默：下次打开再试，不弹错打断作者 */
    } finally {
      releaseSummaryLock(lockToken)
    }
  }, [summaryProviderId, lim])

  /**
   * 载入当前会话的上下文：在场角色卡 + **每位角色各自的记忆** + Ta留的话。
   * 记忆是角色级的，所以一次读全部参演角色；页签默认停在第一个角色。
   */
  const loadSessionContext = useCallback(async (s: FreeSession) => {
    try {
      const cards = (await Promise.all(s.charIds.map(cid => store.getFreeChar(cid)))).filter((c): c is FreeCharacter => !!c)
      setCastCards(cards)
      const primary = cards.find(c => c.id === primaryAiCharId(s)) ?? cards[0] ?? null
      setCharCard(primary)
      if (cards.length) {
        const rows = await Promise.all(cards.map(async c =>
          [c.id, await store.getMemory(c.id).catch(() => null)] as const))
        setMems(Object.fromEntries(rows))
        const aiFirst = cards.find(c => c.id !== s.userCharId)
        setStatusCharId(prev => (cards.some(c => c.id === prev) ? prev : (aiFirst?.id ?? primary?.id ?? '')))
        // 「这几天的生活」的补算移到**右栏那个 effect** 里（审计 P1-6）：
        // 旧实现只在这里对 cards[0] 推一次 —— 多角色同场时切到别的角色只是只读，
        // 那几位永远停在旧状态；而且 setDaily 设的是 cards[0]，与右栏默认看的 aiFirst 还可能不是同一个人。
        // 现在改成「谁被打开看，就补算谁」，一个入口、一处状态。
      } else {
        setMems({})
        setStatusCharId('')
        setDaily(null)
      }
      // Ta留着的话：展示后即清除，不留着反复弹
      for (const c of cards) {
        const g = await store.takeGreeting(c.id)
        if (g) { setGreeting(g); break }
      }
    } catch {
      // 审计 P2：读失败≠角色不存在 —— 必须把上一会话的 charCard/mems 一并清掉，
      // 否则 send() 的兜底 castCards.length ? castCards : [charCard] 会拿错卡当上下文
      setCastCards([]); setCharCard(null); setMems({})
    }
    // 不再依赖 advanceIfNeeded —— 日常推进已移到右栏那个 effect（审计 P1-6）
  }, [])
  // 设定更新（AI 读对话 → 列出「设定该改了」→ 作者逐条裁决）—— 见 useFreeRevise.ts
  const revise = useFreeRevise({ session, loadSessionContext, summaryProviderId })
  const {
    reviseOpen, setReviseOpen, revising, applyingRev, reviseError,
    proposals, setProposals, picked, setPicked, setReviseError,
    openRevise, applyPicked,
  } = revise

  const openSession = useCallback(async (id: string) => {
    /**
     * 🔴 审计 2026-09-18（P1-2）：切走会话要中止在途生成 + 复位流式（见 cancelInFlight）。
     *    只在**真的换了会话**时做 —— 点左栏里当前这一场不该把正在生成的一轮杀掉
     *    （那会把用户这句话连同回复一起丢掉：原实现只是清流式文字，那一轮仍会落库）。
     */
    if (sessionIdRef.current !== id) cancelInFlight()
    const raw = await store.getFreeSession(id)
    /**
     * 🔴 旧刻度的会话在这里**一次性迁移**并落库（2026-09-16 老大定 D2）：
     * 三项数值从 0–100 制（好感/信任默认 50）改为 −100~+100 制（默认 0），旧值一律归零。
     *
     * 为什么不放在读取侧「顺手改」：只在内存里归零的话库里还是旧值，
     * 下次打开又会再归零一遍 —— 作者手改的数值会被**反复抹掉**。
     * `migrateVarScale` 对已经在新刻度上的会话原样返回，所以这次判断没有额外代价。
     */
    const s: FreeSession | null = raw ? migrateVarScale(raw) : null
    if (s && s !== raw) {
      await store.saveFreeSession(s).catch(() => undefined)
      // 给了提示才不会被当成「我的好感怎么突然清零了」
      showToast('本场数值的刻度已改为 −100~+100，这一场按新刻度从 0 重新计', 'info')
    }
    setSession(s)
    setStreamText('')
    setSpeakNext('')
    if (!s) return
    await loadSessionContext(s)
    // 反馈 #4：主角色卡上若有持久数值，拉进会话当起点（跨会话累积，也修好 #1 不显示）
    const seeded = await seedSessionVarsFromCard(s)
    if (seeded !== s) {
      setSession(seeded)
      await store.saveFreeSession(seeded).catch(() => undefined)
    }
  }, [loadSessionContext, cancelInFlight, setStreamText])

  // ---------- 新建对话（版式对齐新建推演） ----------
  const createFromDraft = useCallback(async (d: FreeDraft) => {
    if (d.charIds.length === 0) return
    try {
      // 默认标题沿用 store 里的规则（「和X的对话」/「与X、Y的对话」），作者填了就以作者为准
      const { title } = store.planFreeSessionCast(d.charIds, d.charIds[0], nameOf)
      /**
       * 剧本 → **快照**。
       * 🔴 存快照而不是只存 id：剧本是可编辑的，只存引用的话作者改一次剧本，
       *    所有引用过它的历史会话都会被悄悄改写 —— 那种问题几乎反推不到原因。
       * 开场白走**消息通道**（对话的第一条），不进 system：塞进 system 会让模型以为
       * 用户已经说过这句，也会白占每轮的常驻额度。
       */
      const script = d.scriptId ? await getScript(d.scriptId).catch(() => null) : null
      const snap = script ? snapshotOf(script) : null
      const opening = snap ? openingToMessage(snap) : ''
      /**
       * 故事世界设定 → **快照**（#5 / D1，2026-09-16）。
       * 同剧本的道理：设定可编辑，只存 storyId 的话作者改一次故事，
       * 所有引用它的历史会话都会被悄悄改写。**读不到就当没有**，不让新会话失败。
       */
      const story = d.storyId ? await getStory(d.storyId).catch(() => null) : null
      const storySnap = story ? snapshotStorySetting(story) : null
      const created = await store.createFreeSession(
        d.charIds, d.title || title, { providerId: '' }, {}, d.userCharId || undefined, d.storyId || undefined)
      const withOpening: FreeSession = {
        ...created,
        ...(snap ? { scriptId: snap.scriptId, script: snap } : {}),
        ...(storySnap && storySnap.setting ? { storySetting: storySnap } : {}),
        // `opening: true` 是**仅供界面**的标记（请求只取 role/content）⇒ TavernFree 把它渲染成
        // 「场景引入」块而不是你的气泡；同时它仍是 role:'user'，模型照旧顺着它往下演。
        ...(opening ? { messages: [{ id: uid(), role: 'user' as const, content: opening, at: Date.now(), opening: true }] } : {}),
      }
      await store.saveFreeSession(withOpening)
      setSetupOpen(false)
      await refreshSessions()
      await refreshStories()
      // 🔴 审计 2026-09-18（P1-2）：新建会话也是「切走」—— 不中止的话，
      //    在途的旧回复返回后会 setSession(res.session) 把这个新会话顶掉。
      cancelInFlight()
      setSession(withOpening)
      await loadSessionContext(withOpening)
      // 反馈 #4：若主角色卡已有持久数值，新会话接着算（跨会话累积）
      const seeded = await seedSessionVarsFromCard(withOpening)
      if (seeded !== withOpening) {
        setSession(seeded)
        await store.saveFreeSession(seeded).catch(() => undefined)
      }
      const aiNames = d.charIds.filter(id => id !== d.userCharId).map(nameOf).filter(Boolean).join('、')
      const who = d.userCharId
        ? `你演 ${nameOf(d.userCharId)}，AI 演 ${aiNames}`
        : d.charIds.length > 1
          ? '多角色会话（发言顺序由语境决定，也可点顶部头像指定下一位）'
          : `与 ${aiNames} 的对话`
      showToast(snap
        ? `已新建对话（剧本「${snap.name}」）—— ${who}`
        : `已新建对话 —— ${who}（记忆按角色共享，换会话不会重来）`)
    } catch (e) {
      showToast(`新建失败：${e instanceof Error ? e.message : String(e)}`, 'error')
    }
  }, [nameOf, refreshSessions, refreshStories, loadSessionContext, cancelInFlight])
  // 收尾（记忆 + 日记 + 数值 + 设定审查，跑完归档为只读）—— 见 useFreeRoundEnd.ts
  const roundEnd = useFreeRoundEnd({
    session, setSession, setMems, castCards, summaryProviderId, lim, varKeys, tavernSettings, nameOf, refreshSessions,
    setReviseOpen, setProposals, setPicked, setReviseError,
  })
  const { ending, endStage, endResult, setEndResult, endRound, stopEndRound } = roundEnd



  // ---------- 消息级操作（与剧情推演同一套；自由模式多一条：重说时**保持原来的说话人**） ----------

  const commit = async (next: FreeSession) => {
    setSession(next)
    await store.saveFreeSession(next).then(refreshSessions).catch(() => undefined)
    // T2：会话落库后**不 await** 地更新本场索引（与 `saveChapterWithAi` 的既有做法一致）。
    // 默认关（`st.free.semanticRecall`）；内部有节流与全量守卫，失败只留一行 warn、绝不影响对话。
    void autoIndexFreeSession(next)
  }

  const clearSessionContext = useCallback(() => {
    setCastCards([]); setCharCard(null); setMems({}); setStatusCharId(''); setDaily(null)
  }, [])

  const {
    editingTitle, setEditingTitle, titleDraft, setTitleDraft, saveTitle,
    saveEdited, toggleHidden, removeMsg, applyDirectorNote, removeSession, applyDirection,
  } = useTavernFreeSessionOps({ session, setSession, commit, refreshSessions, clearSessionContext })

  const {
    cpNaming, setCpNaming, saveCheckpoint, commitCheckpoint, rollbackToCp, undoRollbackCp, dropCp,
  } = useTavernFreeCheckpoints({ session, streaming, commit })

  const {
    setVar, setPrimaryNote, setOtherVar, setOtherNote, resetOtherVars, resetVars,
  } = useTavernFreeVars({ session, varKeys, charCard, castCards, commit, persistCharVars })

  const { tree, renderSessionRow } = useTavernFreeSidebar({ sessions, stories, chars, q, nameOf, session, openSession })
  const toggleStory = (id: string) =>
    setClosedStoryIds(prev => (prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]))

  // ---------- 自动滚到底 + 「回到底部」按钮状态 ----------
  const [atBottom, setAtBottom] = useState(true)
  const updateAtBottom = useCallback(() => {
    const el = scrollRef.current
    if (!el) return
    const dist = el.scrollHeight - el.scrollTop - el.clientHeight
    setAtBottom(dist < 48)
  }, [])
  const scrollToBottom = useCallback((smooth = true) => {
    const el = scrollRef.current
    if (!el) return
    el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' })
    setAtBottom(true)
  }, [])
  // 已在底部时才自动跟随（反馈 #13）：用户往回滚看历史时不再被新内容硬拽回底部
  useEffect(() => {
    const el = scrollRef.current
    if (el && atBottom) el.scrollTop = el.scrollHeight
  }, [session?.messages.length, streamText, atBottom])

  const usedChars = useMemo(() => {
    if (!session) return 0
    return session.messages.reduce((n, m) => n + m.content.length, 0)
  }, [session])

  /** AI 演的角色（用户扮演的那个不算 AI 的位子：头像行、气泡归属都要摘掉他） */
  const aiCards = useMemo(
    () => castCards.filter(c => c.id !== session?.userCharId),
    [castCards, session],
  )
  const directorRows = useMemo(
    () => aiCards.map(c => ({ id: c.id, name: c.name || '（未命名）', tag: 'AI 演', speakable: true })),
    [aiCards],
  )
  /**
   * 状态一览（批次 8，C2 第一步：只读）。
   * 只吃**已经加载好**的两样东西（在场角色卡 + 每位角色的记忆），不额外读库 ——
   * 否则同一份数据就有两个来源，哪天两边不同步会很难查。
   */
  const statusModel = useMemo(() => buildStatusModel({
    chars: castCards.map(c => ({ id: c.id, name: c.name, avatar: c.avatar })),
    direction: session,
    userCharId: session?.userCharId,
    memories: mems,
  }), [castCards, session, mems])

  /** 我的档案（全局）：目前只用来给「你」这一侧挂头像。🔴 走 activeProfileOf（多套档案时取选中的那份） */
  const myProfile = tavernSettings ? activeProfileOf(tavernSettings) : DEFAULT_TAVERN_PROFILE
  /**
   * 右栏「Ta这几天的生活 / 心情」跟着 statusCharId 走（角色级数据，换人换一份）。
   *
   * 补算也在这里做（审计 P1-6）：**谁被打开看，就补算谁**。
   * 旧实现只在载入会话时对第一位角色推一次，其余角色切过去只读不推进 —— 永远停在旧状态。
   * `advanceIfNeeded` 内部有 `shouldAdvanceDaily` 节流，重复进入不会反复调模型。
   */
  useEffect(() => {
    if (!statusCharId) { setDaily(null); return }
    let alive = true
    void (async () => {
      const cur = await store.getDaily(statusCharId).catch(() => null)
      if (!alive) return
      setDaily(cur)
      const card = castCards.find(c => c.id === statusCharId)
      if (card) void advanceIfNeeded(card, cur)
    })()
    return () => { alive = false }
  }, [statusCharId, session?.id, castCards, advanceIfNeeded])

  return {
    // 会话 / 故事 / 角色数据
    sessions, session, stories, closedStoryIds, chars, charCard, aiCards, myProfile, castCards, tree, toggleStory, renderSessionRow, refreshStories, nameOf, exportSpeakerOf,
    // 左栏检索与新建
    q, setQ, input, setSetupOpen, setupOpen,
    // 消息与输入
    inputRef, setInput, fillInput, send, stop, streaming, phase, streamText, assistBusy, choices, choicesBusy, clearChoices, quickActions, applyDirectorNote, directorRows,
    // 消息操作（编辑 / 重生成 / 隐藏 / 删除）
    saveEdited, toggleHidden, removeMsg, reroll, lastAiId, selectVariant, saveTitle, editingTitle, setEditingTitle, titleDraft, setTitleDraft, removeSession, updateAtBottom,
    // 检查点 / 回滚（F1）
    cpNaming, setCpNaming, saveCheckpoint, commitCheckpoint, rollbackToCp, undoRollbackCp, dropCp,
    // 滚动
    scrollRef, scrollToBottom, atBottom, usedChars,
    // 数值与状态
    varKeys, varsCharId, setVarsCharId, statusCharId, setStatusCharId, statusModel, statusTab, setStatusTab, setVar, setPrimaryNote, setOtherVar, setOtherNote, resetOtherVars, resetVars,
    // 收尾 / 待发留言 / 日常
    ending, endStage, endResult, setEndResult, endRound, stopEndRound, daily, showDaily, setShowDaily, greeting, setGreeting, postNotice, applyDirection,
    // AI 设定更新（建议 / 采纳）
    reviseOpen, setReviseOpen, openRevise, revising, applyingRev, reviseError, proposals, picked, setPicked, applyPicked,
    // 多角色接话
    speakNext, setSpeakNext,
    // 🔴 AI 就绪（2026-09-22 六维审计 F1）：未配模型时发送键要禁用并说明原因。
    //    判据走**酒馆自己的 provider 链**（会话 → 面板默认 → 全局），绝不能用全局那个（见 useTavernReady 文件头）。
    //    否则「全局留空、只在面板指定模型」这一有效配置会被误禁（见 useTavernReady 的文件头）。
    aiReady: tavernReady.ready, aiReadyLabel: tavernReady.label,
    // 弹窗与抽屉
    usageOpen, setUsageOpen, directorOpen, setDirectorOpen, exportOpen, setExportOpen,
    // 其他
    loading, createFromDraft,
  }
}

export { primaryAiCharId }

export type TavernFreeModel = ReturnType<typeof useTavernFreeModel>
