/**
 * 酒馆模式 · 动态「下一步行动 / 回应方向建议」（SillyTavern Choices! 借鉴）
 *
 * 读取最近 6 轮有效对话与在场角色，生成 3 条可一键填入输入框的回应/行动短句。
 * 只读不落库、不自动发送、不污染对话历史与导出文档。
 */
import type { ChatMessage } from '@/lib/ai'
import { parseLooseObject } from '@/lib/ai/aiParse'
import { pickTavernChat } from '@/lib/tavern/acpChat'
import { resolveTavernChatProvider, type ChatFn } from '@/lib/tavern/provider'
import { getTavernSettings, timeoutMsOf, type TavernSettings } from '@/lib/tavern/settings'
import { withIndependentAttribution } from '@/lib/tavern/attribution'
import { authorBlock, newAuthorFence } from '@/lib/ai/promptGuard'
import type { TavernMessage, TavernModelRef } from '@/lib/tavern/types'

/** 过滤系统/隐藏消息，取最近 6 轮用于生成建议 */
export function buildChoicesMessages(
  messages: readonly TavernMessage[],
  castNames: readonly string[],
  mode: 'plot' | 'free',
): ChatMessage[] {
  const usable = messages
    .filter(m => m.role !== 'system' && !m.hidden && m.content.trim())
    .slice(-6)
  const history = usable.length > 0
    ? usable.map(m => `${m.role === 'user' ? '用户' : '角色'}：${m.content.trim().slice(0, 260)}`).join('\n')
    : '（刚刚开场，暂无对话历史）'
  const castText = castNames.length > 0 ? castNames.join('、') : '在场角色'
  const sceneHint = mode === 'plot'
    ? '剧情推演（可包含简洁动作（）或对白）'
    : '自由对话（自然口语、动作神态与互动）'
  const fence = newAuthorFence()

  return [
    {
      role: 'system',
      content: [
        `你是一个${sceneHint}的互动灵感助手。`,
        '请根据当前对话走向，帮用户构思 3 条差异化的「下一步回应或行动建议」（每条 12–45 字，直接可填进输入框发送）。',
        '输出 JSON：{"choices":["建议1","建议2","建议3"]}；不要解释、不要多余前言。',
      ].join('\n'),
    },
    {
      role: 'user',
      content: `在场角色：${castText}\n\n最近对话：\n${authorBlock(fence, history)}\n\n请给出 3 条不同走向的下一步回应建议：`,
    },
  ]
}

/** 从模型输出中解析 1–3 条干净的建议短句（优先走 aiParse，按行编号兜底） */
export function parseChoices(raw: string): string[] {
  const text = String(raw ?? '').trim()
  if (!text) return []

  const candidates: string[] = []
  const obj = parseLooseObject(text)
  if (obj && Array.isArray(obj.choices)) {
    for (const item of obj.choices) {
      if (typeof item === 'string' && item.trim()) candidates.push(item.trim())
    }
  }

  if (candidates.length === 0) {
    for (const line of text.split('\n')) {
      const cleaned = line
        .replace(/^\s*(?:[-*·•]+|\d+[.、)）])\s*/, '')
        .replace(/^["'“]|["'”]$/g, '')
        .trim()
      if (!cleaned || cleaned.startsWith('{') || cleaned.startsWith('}') || cleaned.startsWith('[') || cleaned.startsWith(']')) continue
      if (cleaned.length >= 4) candidates.push(cleaned)
    }
  }

  const out: string[] = []
  const seen = new Set<string>()
  for (const c of candidates) {
    const clipped = c.slice(0, 80).trim()
    if (!clipped || seen.has(clipped)) continue
    seen.add(clipped)
    out.push(clipped)
    if (out.length >= 3) break
  }
  return out
}

export async function suggestTavernChoices(args: {
  messages: readonly TavernMessage[]
  castNames: readonly string[]
  mode: 'plot' | 'free'
  modelRef: TavernModelRef
  signal?: AbortSignal
  chatFn?: ChatFn
  settings?: TavernSettings
}): Promise<string[]> {
  const st = args.settings ?? await getTavernSettings()
  const runChat = withIndependentAttribution(
    args.chatFn ?? await pickTavernChat('tavern-reply', '最近 6 轮可见对话与在场角色', '生成 3 条下一步回应方向建议'),
  )
  const { provider } = await resolveTavernChatProvider(runChat, args.modelRef, st.common.defaultProviderId)
  const promptMsgs = buildChoicesMessages(args.messages, args.castNames, args.mode)
  const raw = await runChat(provider, promptMsgs, {
    timeoutMs: timeoutMsOf(st),
    signal: args.signal,
    think: false,
  })
  return parseChoices(raw)
}
