/**
 * 酒馆引擎 · 剧情 / 自由两种模式共用的纯逻辑（3.8.4 · C5/F5 拆文件）。
 *
 * 从 `engine.ts` 抽出：导演指令插入与倒计时、重说时丢弃末尾回复、预览后处理、
 * 变量键解析、上下文预算兜底。**不依赖**剧情或自由任一方向，避免两模式模块互相 import。
 */
import { uid } from '@/lib/app/id'
import { applyPostRules, type PostApplied } from '@/lib/tavern/postRules'
import type { TavernSettings } from '@/lib/tavern/settings'
import { VAR_KEYS, type TavernDirectorNote, type TavernMessage, type VarKey } from '@/lib/tavern/types'

export type TurnCallbacks = {
  onToken?: (delta: string) => void
  onPhase?: (phase: string) => void
  signal?: AbortSignal
}

/**
 * 启用中的变量键（总开关关掉 → 空数组）。
 * 提示词块与解析白名单**必须用同一份** —— 两边不一致就会出现"让模型报 A、解析器只认 B"。
 * 导出给界面用（状态栏要按同一份清单显示）。
 */
export function varsEnabledKeys(st: TavernSettings): VarKey[] {
  if (!st.vars?.enabled) return []
  return VAR_KEYS.filter(k => !(st.vars.off ?? []).includes(k))
}

/**
 * 把「临时导演指令」按**深度**插进历史（B2）。
 *
 * 为什么插历史而不是塞进 system：ST 的实测结论是**越靠近生成点影响越大**。插进历史等于把指令
 * 放在离生成点最近的可用位置；塞 system 只能放在协议之前，隔着一整段对话历史，模型容易当耳边风。
 *
 * depth = 插在倒数第几条**之前**（1 = 紧贴生成点，默认 4）。不贴死末尾是有意的 ——
 * 紧贴末尾会盖过用户刚说的那句，模型可能去回应指令而不是回应人。
 * 注入发生在**裁剪之前**，而它落在末尾附近，所以不会被 trimHistory 裁掉。
 */
export function injectDirectorNote<T extends { role: string; content: string }>(
  msgs: T[], note?: TavernDirectorNote | null, fallbackDepth = 4,
): T[] {
  const text = String(note?.text ?? '').trim()
  if (!text) return msgs
  const depth = Math.max(1, Math.floor(note?.depth || fallbackDepth))
  const at = Math.max(0, msgs.length - depth)
  // 按协议 R4 的元指令通道包装：模型照做后继续演，不当成角色说过的话
  const line = { role: 'user', content: `「${text}」` } as T
  return [...msgs.slice(0, at), line, ...msgs.slice(at)]
}

/**
 * 临时导演指令的轮次倒计时（B2）。
 * ⚠️ **成功产出才调它** —— 取消 / 报错都不该消耗作者剩下的轮次（点两下就没了会让人不敢用）。
 * 扣到 0 返回 undefined，调用方据此把字段清掉。
 */
export function tickDirectorNote(note?: TavernDirectorNote | null): TavernDirectorNote | undefined {
  if (!note) return undefined
  const left = Math.max(0, Math.floor(note.turnsLeft) || 0) - 1
  return left > 0 ? { ...note, turnsLeft: left } : undefined
}

/**
 * 丢掉**末尾**那条 assistant 消息（重说用）。
 *
 * 只丢紧邻末尾的一条：更早的历史不动 —— 中间的消息想改请用「编辑」
 * （重说中间那条必然与后面的内容打架）。没有末尾 assistant 时**原样返回**，
 * 调用方据此判断「没有可重说的回复」。
 */
export function dropTrailingAssistant(msgs: TavernMessage[]): TavernMessage[] {
  let i = msgs.length - 1
  while (i >= 0 && msgs[i].role === 'system') i--
  if (i < 0 || msgs[i].role !== 'assistant') return msgs
  return [...msgs.slice(0, i), ...msgs.slice(i + 1)]
}

/**
 * 给「流式预览 / 取消残留」这类中途文本套一遍输出后处理规则 —— 与最终结果**同口径**。
 *
 * 审计 2026-09-17（P2-13）：此前预览与取消只做 `collapseBlankLines`（去空行），
 * 于是生成途中与最终文本不一致（字会突然跳版），作者点停止留下的文本也没修半角括号 /
 * 星号动作 / 描写与对白同行。这里复用同一套规则，保证「中途看到什么 = 最终得到什么」。
 */
export function applyPostRulesForPreview(text: string, st: TavernSettings): string {
  if (!text.trim() || !st.postRulesEnabled) return text.trim()
  return applyPostRules(text, st.postRules ?? []).text.trim()
}

/**
 * 准备本轮消息序列：userText === null 表示「重说」（先丢末尾 assistant，若无则抛错）；
 * 否则追加本轮 user 消息。剧情 / 自由两模式共用，避免契约漂移。
 */
export function prepareTurnMessages(
  messages: TavernMessage[],
  userText: string | null,
): { baseMsgs: TavernMessage[]; withUser: TavernMessage[] } {
  const baseMsgs = userText === null ? dropTrailingAssistant(messages) : messages
  if (userText === null && baseMsgs.length === messages.length) {
    throw new Error('没有可重说的回复（历史末尾不是 AI 的话）')
  }
  const withUser: TavernMessage[] = userText === null
    ? baseMsgs
    : [...baseMsgs, { id: uid(), role: 'user', content: userText, at: Date.now() }]
  return { baseMsgs, withUser }
}

/** 套用输出后处理规则：提示可按 postRuleNotice 关闭，但正则编译错误必须始终回传。 */
export function applyReplyPostRules(
  reply: string,
  st: TavernSettings,
): { text: string; postApplied: PostApplied[]; postErrors: string[] } {
  if (!reply.trim() || !st.postRulesEnabled) {
    return { text: reply, postApplied: [], postErrors: [] }
  }
  const post = applyPostRules(reply, st.postRules ?? [])
  return {
    text: post.text,
    postApplied: st.postRuleNotice ? post.applied : [],
    postErrors: post.errors,
  }
}

export function totalBudget(v: number | undefined): number {
  // 兜底值与 TAVERN_DEFAULTS 保持一致（2026-09-15 由 16000 提到 24000）——
  // 两处不一致时，「没传参数」的调用点会莫名比面板上的值小一半，很难查。
  return v && Number.isFinite(v) && v > 0 ? v : 24000
}
