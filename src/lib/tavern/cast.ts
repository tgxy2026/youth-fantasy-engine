/**
 * 酒馆 · 在场调度（从 `types.ts` 拆出的，2026-11-28 · 3.8.0 拆分收尾）。
 *
 * 静音与健谈度只影响提示词怎么写，不改变数据归属、也不删记忆。
 * 🔴 名额上限是**单一真源**：界面槽位、store 截断共用，别各写一个数字。
 */
/**
 * 在场调度（2026-09-14，路线图第 4 批 A6）：**两种模式共用**的一套字段与语义。
 *
 * 健谈度与静音只影响**提示词怎么写**，不改变数据归属、也不删记忆 ——
 * 静音的角色依然在场：别人可以提到 Ta，六栏记忆里发生过的照旧算数，只是这一场不开口。
 */
export type CastDirection = {
  /** 在场但**不发言**的角色 id（临时开关，随时可取消） */
  muted?: string[]
  /** 0–100 健谈度，越大越常开口；缺省 = DEFAULT_TALKATIVITY（均衡） */
  talkativity?: Record<string, number>
}

/** 健谈度默认值：均衡。缺省即此值，不写进会话记录 */
export const DEFAULT_TALKATIVITY = 50

/**
 * 一个会话里**同时存在**的角色数量上限（2026-10-05 由 3 提到 6）。
 *
 * 【为什么是这个数】本项目的多人同场是「**AI 一个人分饰全部**、一次只让一个说话」
 *   （见 `buildMultiCharRule`），不是 SillyTavern 的 `SWAP`（每轮只把**当前说话者**的卡
 *   放进上下文）⇒ 人数是**线性**吃上下文的：N 个 AI 角色的扮演设定每轮都要注入。
 *   3 → 6 是「明显放宽、又不至于让分饰难度与等待失控」的折中。
 *   再往上，建议作者用「在场不出声 / 静音」把这一场不需要开口的角色摘出去，
 *   而不是无限加位置 —— 摘出去的人依然在场（可被提到、记忆照算），只是不占发言。
 *
 * 🔴 **单一真源**：界面槽位上限、`store.planFreeSessionCast` 的截断**共用这一个数**。
 *   三处各写一个数字时，改一处漏一处会**静默丢角色**（界面显示选了 5 个、实际只存 3 个）。
 */
export const MAX_AI_CAST = 6

/**
 * 位置槽位总数上限（含「我演」与「在场不出声」）。
 * `MAX_AI_CAST` 管的是 **AI 名额**；这里多出来的位置留给「我演」（至多 1 个）与「不出声」。
 */
export const MAX_CAST_SLOTS = 8

/**
 * 健谈度分档 —— 提示词与界面**共用同一份**。
 * 两处各写一份文案必然漂移，而「说明与实现不一致」比没有说明更坏（与 paramGuide 同一条纪律）。
 */
export const TALK_BANDS = [
  { min: 0, max: 19, name: '很安静', line: '基本不主动开口，只在被点名时才应声' },
  { min: 20, max: 39, name: '偏静', line: '偶尔插一句，多数时候在听' },
  { min: 40, max: 59, name: '均衡', line: '跟其他人差不多，轮到就说' },
  { min: 60, max: 79, name: '健谈', line: '明显更常开口，会主动起话头' },
  { min: 80, max: 100, name: '话很多', line: '几乎每回合都想接，会抢着说' },
] as const

/** 取健谈度所在档（越界与非法值一律按默认档处理） */
export function talkBandOf(v: number) {
  const n = Number.isFinite(v) ? v : DEFAULT_TALKATIVITY
  return TALK_BANDS.find(b => n >= b.min && n <= b.max) ?? TALK_BANDS[2]
}

/** 这个角色是否被静音（在场但不发言） */
export function isMuted(dir: CastDirection | null | undefined, id: string): boolean {
  return !!dir?.muted?.includes(id)
}

/** 取健谈度（缺省即默认值） */
export function talkativityOf(dir: CastDirection | null | undefined, id: string): number {
  const v = dir?.talkativity?.[id]
  return typeof v === 'number' && Number.isFinite(v) ? v : DEFAULT_TALKATIVITY
}

/**
 * 挑出**偏离默认**的健谈度行 —— 全默认时返回空数组。
 * 调用方据此整段不注入：满场都是「均衡」时写进提示词只是白占上下文。
 */
export function talkativityRowsOf(
  list: { id: string; name: string }[],
  dir: CastDirection | null | undefined,
): { name: string; value: number }[] {
  return list
    .map(c => ({ name: c.name, value: talkativityOf(dir, c.id) }))
    .filter(r => r.value !== DEFAULT_TALKATIVITY)
}
