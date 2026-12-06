/**
 * 酒馆设置 · 出厂默认与老数据升级（从 settings.ts 拆出，纯常量/纯函数）
 *
 * 拆出的原因：settings.ts 已超行数上限。这里只放「默认值长什么样」与「旧库怎么升级」，
 * 读取/保存/档案/参数派生仍留在 settings.ts —— 调用方继续从 settings.ts 导入，导出面不变。
 */
import {
  TAVERN_DEFAULTS, MEMORY_SOFT_LIMIT, MEMORY_HARD_LIMIT, MEMORY_LONGTERM_LIMIT,
  MEMORY_DIARY_DAYS, SUMMARY_LOCK_TTL_MS,
  DAILY_ADVANCE_MS, DAILY_LOG_KEEP,
} from '@/lib/tavern/types'
import { TONE_HINT } from '@/lib/tavern/prompt'
import { PROTOCOL_CORE, LEGACY_PROTOCOLS } from '@/lib/tavern/protocol'
import { DEFAULT_POST_RULES, LEGACY_POST_RULES_VERSIONS, type PostRule } from '@/lib/tavern/postRules'
import { FIXED_OVERHEAD_CHARS } from '@/lib/tavern/budget' // budget 只依赖 types，不会成环
import { DYNAMIC_QUOTA_PCT } from '@/lib/tavern/quotas' // quotas 是纯常量/纯函数层，不会成环
import type {
  TavernFreeSettings, TavernProfile, TavernSettings, TavernVarsSettings,
} from '@/lib/tavern/settings'

/** 出厂档案：空。**空档案整段不注入**，行为与「没有这一层」完全一致 */
export const DEFAULT_TAVERN_PROFILE: TavernProfile = {
  name: '',
  address: '',
  persona: '',
  avatar: '',
}

export const DEFAULT_TAVERN_VARS: TavernVarsSettings = {
  enabled: true,
  off: [],
  maxStep: 5,
}

/**
 * 「标点适用范围」——放在**通用补充要求**的默认值里。
 *
 * 起因：角色卡的示例常是「手机消息体」风格（短句、无标点连发），模型会把这套风格
 * 泛化到整篇，连动作描写（全角括号内）都不加标点。这是两个模式共有的问题，故放通用层。
 * ★ 用户可以改、也可以清空 —— 它只是默认值。
 *
 * ⚠️ **排版纪律：一段话就是一整行，不许为了「好看」把一句话硬折成多行。**
 * 这段文本会直接显示在控制面板的多行输入框里，硬换行 + 行首缩进会让用户看到
 * 「上一行是逗号、下一行却换行，还带着莫名的空格」的乱排版（首版就踩过这个坑）。
 * 段与段之间用空行分隔即可（`\n\n`）。
 */
export const DEFAULT_COMMON_EXTRA = [
  '标点照常用：动作与神态、环境叙述、对白，一律使用正常的中文标点（，。？！、……）。',
  '唯一的例外：角色卡的示例若采用「无标点的消息体」风格（真人发微信那种），那也只是该角色发出去的消息文本可以少标点；动作描写（全角括号内）与叙述照旧要用标点，不要把整段写成没有标点的空格流。',
].join('\n\n')

/**
 * 首版（2.1.0）的默认文本 —— 句子被硬折成 4 行、行首还带两个空格缩进。
 * 存过设置的机器会把这串旧文本原样留在库里，光改默认值救不回来，故留作升级比对的锚点。
 * **只在存储里正好等于这串旧默认时才升级**；用户自己改过的文本一律不动。
 */
const LEGACY_DEFAULT_COMMON_EXTRA = [
  '标点照常用：动作与神态、环境叙述、对白一律使用正常的中文标点（，。？！、……）。',
  '★ 唯一的例外：角色卡的示例若采用「无标点的消息体」风格（真人发微信那种），',
  '  那也只是该角色**发出去的消息文本**可以少标点；动作描写（全角括号内）与叙述照旧要用标点，',
  '  不要把整段写成没有标点的空格流。',
].join('\n')

/**
 * 库里的输出后处理规则是不是「原封未动的**某个**旧出厂版本」（只看关键字段，忽略 flags/note 的差异）。
 * 🔴 必须遍历**全部**历史版本：只比最早那一版，会漏掉「中间版本曾发出去、作者存过设置」的用户
 *    （2026-09-17 踩坑：2.1.1 已发版的四条不在锚点里 → 那批用户升不到新规则）。
 */
function isLegacyPostRules(raw: unknown): boolean {
  if (!Array.isArray(raw)) return false
  return LEGACY_POST_RULES_VERSIONS.some(ver =>
    raw.length === ver.length &&
    ver.every((old, i) => {
      const r = raw[i] as Partial<PostRule> | undefined
      return !!r && r.id === old.id && r.pattern === old.pattern && r.replacement === old.replacement
    }),
  )
}

export function upgradeLegacyDefaults(raw: Partial<TavernSettings> | null): Partial<TavernSettings> | null {
  if (!raw || typeof raw !== 'object') return raw
  let out = raw
  // ④ 输出后处理：旧版 `pr-star-action` 正则会把「*(动作)*」产出成 （（动作））双层括号。
  //    🔴 只替换「作者的的确确没动过」的库（与旧出厂**全等**）—— 改过顺序 / 开关 / 正则的一律不碰。
  if (isLegacyPostRules(out.postRules)) {
    out = { ...out, postRules: DEFAULT_POST_RULES.map(r => ({ ...r })) }
  }
  if (out.common && out.common.extraPrompt === LEGACY_DEFAULT_COMMON_EXTRA) {
    out = { ...out, common: { ...out.common, extraPrompt: DEFAULT_COMMON_EXTRA } }
  }
  // 🔴 比对前先归一化换行：协议字符串可能经版本库（autocrlf）与打包两条路进来，
  //    换行是 CRLF 还是 LF 取决于文件字节 —— **只差换行不该被当成「作者改过的协议」而放弃升级**
  //    （那种失败是完全静默的：老用户升级后协议纹丝不动）。2026-10-06 随协议实体拆文件一并加固。
  const normProtocol = (s: string) => s.replace(/\r\n/g, '\n')
  if (typeof out.protocol === 'string') {
    const curProtocol = out.protocol
    if (LEGACY_PROTOCOLS.some(p => normProtocol(p) === normProtocol(curProtocol))) {
      out = { ...out, protocol: PROTOCOL_CORE }
    }
  }
  // ⑤ 出厂参数放宽（2026-09-15）：上下文预算 / 超时 / 采样面 / 记忆三档上限整体上移。
  //    🔴 与上面各条同一条纪律：**只升级「还等于旧出厂值」的字段**，手动调过的一个都不动。
  //    不加这段的话，改默认值对存过设置的机器完全无效（mergeDeep 只会用库里的旧值）。
  {
    const cur = out.common
    if (cur) {
      const next = { ...cur }
      let dirty = false
      if (next.contextBudget === 16000) { next.contextBudget = 24000; dirty = true }
      if (next.timeoutSec === 180) { next.timeoutSec = 300; dirty = true }
      if (dirty) out = { ...out, common: next }
    }
    const p = out.plot
    if (p) {
      const next = { ...p }
      let dirty = false
      if (next.temperature === 0.85) { next.temperature = 0.9; dirty = true }
      if (next.topP === 0.9) { next.topP = 0.92; dirty = true }
      if (next.topK === 40) { next.topK = 60; dirty = true }
      if (next.presencePenalty === 0.4) { next.presencePenalty = 0.5; dirty = true }
      if (dirty) out = { ...out, plot: next }
    }
    const f = out.free
    if (f) {
      const next = { ...f }
      let dirty = false
      if (next.temperature === 0.9) { next.temperature = 0.95; dirty = true }
      if (next.topP === 0.9) { next.topP = 0.92; dirty = true }
      if (next.topK === 40) { next.topK = 60; dirty = true }
      if (next.presencePenalty === 0.45) { next.presencePenalty = 0.55; dirty = true }
      if (next.softLimit === 1200) { next.softLimit = 2000; dirty = true }
      if (next.hardLimit === 2000) { next.hardLimit = 3000; dirty = true }
      if (next.longTermLimit === 350) { next.longTermLimit = 500; dirty = true }
      if (next.diaryDays === 5) { next.diaryDays = 7; dirty = true }
      if (next.dailyLogKeep === 5) { next.dailyLogKeep = 7; dirty = true }
      if (dirty) out = { ...out, free: next }
    }
  }
  // ③ `search` —— 2026-09-15 搬去了全局键 `app.search`（联网检索是全局功能，
  //    不该挂在酒馆的设置里；界面也搬到了「工作面板 → 模型设置」，见 searchSettings.ts）。
  //    🔴 这里必须主动删：mergeDeep 会把「默认值里已经没有的键」从旧数据/旧预设里**照抄回来**，
  //    留着它就会一直躺在库里被反复写回，将来有人搜到还会以为它有用。
  if ('search' in (out as Record<string, unknown>)) {
    const rest = { ...(out as unknown as Record<string, unknown>) }
    delete rest.search
    out = rest as Partial<TavernSettings>
  }
  // ③ `free.defaultUserCharId` —— 已废弃的字段，**主动删掉**。
  //    mergeDeep 会把「默认值里已经没有的键」照抄进来，留着它就一直躺在库里被反复写回，
  //    将来有人搜到它还会以为它有用（这类「死配置」本项目已经清过好几个）。
  if (out.free && typeof out.free === 'object' &&
      ('defaultUserCharId' in out.free || 'triggerMessages' in out.free || 'summaryMinIntervalMin' in out.free)) {
    const rest = { ...(out.free as unknown as Record<string, unknown>) }
    delete rest.defaultUserCharId
    // 2026-09-16：项目不再有任何「自动整理」—— 这两个旋钮成了死键，拧了没有任何效果。
    // 不在这里删掉的话，它们会随 mergeDeep 一直留在库里被反复写回。
    delete rest.triggerMessages
    delete rest.summaryMinIntervalMin
    out = { ...out, free: rest as unknown as TavernFreeSettings }
  }
  return out
}

/** 出厂协议（= 内置常量）。面板上的「恢复出厂协议」还原到这里 */
export const DEFAULT_PROTOCOL = PROTOCOL_CORE

/** 出厂默认：**与原硬编码值逐一对应**（不存在"顺手改过"的数） */
export const DEFAULT_TAVERN_SETTINGS: TavernSettings = {
  profile: DEFAULT_TAVERN_PROFILE,
  vars: DEFAULT_TAVERN_VARS,
  common: {
    defaultProviderId: '',
    contextBudget: TAVERN_DEFAULTS.free.contextBudget,
    fixedOverheadChars: FIXED_OVERHEAD_CHARS,
    timeoutSec: 300, // 本地模型首字慢 + 生成长，2026-09-15 由 180 提到 300（guide 推荐段上限）
    numCtx: TAVERN_DEFAULTS.free.numCtx,
    disableThink: true, // engine 原本恒传 think:false
    injectSystemPrompt: false, // 酒馆默认不接「模型配置 → 自定义系统提示词」，需要的作者自己开
    extraPrompt: DEFAULT_COMMON_EXTRA,
    autoTuneByModel: true, // 换模型后自动套用推荐额度；同模型下不动用户手调的值（见 tunedFor）
  },
  plot: {
    temperature: TAVERN_DEFAULTS.plot.temperature,
    topP: TAVERN_DEFAULTS.plot.topP,
    topK: TAVERN_DEFAULTS.plot.topK,
    repeatPenalty: TAVERN_DEFAULTS.plot.repeatPenalty,
    frequencyPenalty: TAVERN_DEFAULTS.plot.frequencyPenalty,
    repeatLastN: TAVERN_DEFAULTS.plot.repeatLastN,
    presencePenalty: TAVERN_DEFAULTS.plot.presencePenalty,
    contextSource: 'both', // = 加开关之前的行为，老用户升级后一个字都不会变
    settingRatio: 0.6, // engine 原本写死 Math.round(total * 0.6)
    styleHint: TONE_HINT.narrative,
    extraPrompt: '',
  },
  free: {
    temperature: TAVERN_DEFAULTS.free.temperature,
    topP: TAVERN_DEFAULTS.free.topP,
    topK: TAVERN_DEFAULTS.free.topK,
    repeatPenalty: TAVERN_DEFAULTS.free.repeatPenalty,
    frequencyPenalty: TAVERN_DEFAULTS.free.frequencyPenalty,
    repeatLastN: TAVERN_DEFAULTS.free.repeatLastN,
    presencePenalty: TAVERN_DEFAULTS.free.presencePenalty,
    summaryProviderId: '',
    styleHint: TONE_HINT.chat,
    // 默认 standard：这是本轮**刻意新增**的行为（不是照抄旧硬编码值）——
    // 老大要的沉浸感：出场写穿着/姿态、转场补环境、情绪落到外在细节上。
    // 嫌吵或嫌占字数就在面板上降到 light / 关掉。
    sceneDescription: 'standard',
    // T2：语义召回默认**关**（要发嵌入请求；与全书语义检索同一口径）
    semanticRecall: false,
    extraPrompt: '',
    softLimit: MEMORY_SOFT_LIMIT,
    hardLimit: MEMORY_HARD_LIMIT,
    longTermLimit: MEMORY_LONGTERM_LIMIT,
    diaryDays: MEMORY_DIARY_DAYS,
    summaryLockTtlMin: Math.round(SUMMARY_LOCK_TTL_MS / 60000),
    dailyAdvanceHours: Math.round(DAILY_ADVANCE_MS / 3600000),
    dailyLogKeep: DAILY_LOG_KEEP,
    // #11：默认**关**（老大 D4 拍板）。默认开等于让所有人下次开场都多等一次模型加载，
    // 而这个开关的价值只有「在意模型残留上下文」的作者才用得上。
    unloadAfterRoundEnd: false,
  },
  protocol: DEFAULT_PROTOCOL,
  // 出厂规则（条数见 postRules.ts 的 DEFAULT_POST_RULES，当前 6 条）：绝大多数是「把违规写法掰回协议」，
  // 不误伤正常输出；只有「去掉行首说话人标签」默认关 —— 它是唯一会删字的规则（见 postRules.ts 的说明）。
  postRules: DEFAULT_POST_RULES.map(r => ({ ...r })),
  postRulesEnabled: true,
  postRuleNotice: true,
  // T3 多候选：默认**关** —— 关掉时的行为与 2.8.1 完全一致（等价性红线），
  // 想用 swipe 的作者自己去控制面板打开。
  multiVariant: false,
  // 世界书动态层额度：占窗口 15%（ST 出厂 25%，我方留更多给对话历史）。可调 5%–35%。
  dynamicQuotaPct: DYNAMIC_QUOTA_PCT.default,
}

/** 深合并（只对普通对象递归，数组与标量直接覆盖） */
export function mergeDeep<T>(base: T, patch: unknown): T {
  if (patch === null || patch === undefined) return base
  if (typeof base !== 'object' || base === null || Array.isArray(base)) return patch as T
  if (typeof patch !== 'object' || Array.isArray(patch)) return patch as T
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) }
  for (const [k, v] of Object.entries(patch as Record<string, unknown>)) {
    out[k] = k in out ? mergeDeep(out[k], v) : v
  }
  return out as T
}
