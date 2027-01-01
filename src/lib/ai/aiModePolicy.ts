/**
 * 全局 AI 功能使用模式策略（4.1.8）。
 *
 * 区分「全部 AI 功能可用」与「仅辅助创作（禁用直接生成）」，
 * 让作者在模型设置里一键切换创作主体归属（AI 可直接写正文 vs 作者自己写正文、AI 仅辅助）。
 *
 * 设计要点：
 * - 单一真源：所有 UI 禁用、运行时拦截、MCP 工具拦截都读这里。
 * - 默认 `'all'`：升级后零行为变化。
 * - 纯 Node / SSR 安全：无 `window` / `localStorage` 时安全回退 `'all'`（兼容 Node 22+ stub）。
 * - 实时响应：同页签走订阅集合，跨页签走 `storage` 事件，外部脚本改写可派发 `AI_MODE_POLICY_EVENT`。
 */
import { useSyncExternalStore } from 'react'

export type AiModePolicy = 'all' | 'assist-only'

export const AI_MODE_POLICY_STORAGE_KEY = 'yfe-ui:ai-mode-policy'
export const AI_MODE_POLICY_EVENT = 'yfe:ai-mode-policy-changed'

export const AI_ASSIST_ONLY_HINT =
  '当前处于「仅辅助创作」模式，已禁用直接生成文本功能。如需使用，请前往「模型设置 → AI 功能模式」切换为「全部 AI 功能」。'

export const AI_ASSIST_ONLY_MCP_HINT =
  '当前引擎处于「仅辅助创作」模式，已禁用 MCP 写正文工具（创建/追加/替换章节）。如需允许外部 Agent 写入正文，请在「模型设置 → AI 功能模式」切换为「全部 AI 功能」。'

/** 10 项在「仅辅助创作」模式下被禁用的直接生成类功能（与用户确认的分类一致） */
export const DIRECT_GEN_FEATURE_LABELS: readonly string[] = [
  '创意写作 · 逐章连写',
  '创意写作 · 设定奠基 / 全书大纲生成',
  '整章改写（润色 / 扩写 / 精简 / 续写 / 改写）',
  '优化工单 · 自动修订',
  '颉文姬 · 续写',
  '颉文姬 · 选区改稿',
  '编辑器 · AI 伴写（幽灵续写）',
  '编辑器 · 场景节拍 AI 扩写',
  '角色小传 · AI 起草 / 续写正文',
  'MCP 外部 Agent 写正文工具（创建 / 追加 / 替换章节）',
]

/** 「仅辅助创作」模式下被禁用的 MCP 工具名（仅限直接写正文的三项） */
export const MCP_DIRECT_GEN_TOOLS: readonly string[] = [
  'yfe_create_chapter',
  'yfe_append_chapter',
  'yfe_replace_chapter',
]

const MCP_DIRECT_GEN_SET = new Set<string>(MCP_DIRECT_GEN_TOOLS)

const listeners = new Set<() => void>()
let storageBound = false

function safeStorage(): Storage | null {
  if (typeof window === 'undefined' || typeof window.localStorage === 'undefined') return null
  try {
    const ls = window.localStorage
    if (typeof ls.getItem !== 'function' || typeof ls.setItem !== 'function') return null
    return ls
  } catch {
    return null
  }
}

export function normalizeAiModePolicy(raw: unknown): AiModePolicy {
  return raw === 'assist-only' ? 'assist-only' : 'all'
}

export function readAiModePolicy(): AiModePolicy {
  const ls = safeStorage()
  if (!ls) return 'all'
  try {
    return normalizeAiModePolicy(ls.getItem(AI_MODE_POLICY_STORAGE_KEY))
  } catch {
    return 'all'
  }
}

export function isAiAssistOnly(): boolean {
  return readAiModePolicy() === 'assist-only'
}

export function isMcpToolBlockedByPolicy(toolName: string, mode: AiModePolicy = readAiModePolicy()): boolean {
  return mode === 'assist-only' && MCP_DIRECT_GEN_SET.has(toolName)
}

function emitChange() {
  for (const fn of listeners) fn()
}

function bindWindowListeners() {
  if (storageBound || typeof window === 'undefined' || typeof window.addEventListener !== 'function') return
  storageBound = true
  window.addEventListener('storage', (e: StorageEvent) => {
    if (e.key === null || e.key === AI_MODE_POLICY_STORAGE_KEY) emitChange()
  })
  window.addEventListener(AI_MODE_POLICY_EVENT, emitChange)
}

export function setAiModePolicy(mode: AiModePolicy): AiModePolicy {
  const next = normalizeAiModePolicy(mode)
  const ls = safeStorage()
  if (ls) {
    try {
      ls.setItem(AI_MODE_POLICY_STORAGE_KEY, next)
    } catch {
      /* 存储受限时仍通知当前会话内存订阅者 */
    }
  }
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    try {
      window.dispatchEvent(new CustomEvent(AI_MODE_POLICY_EVENT, { detail: next }))
    } catch {
      emitChange()
    }
  } else {
    emitChange()
  }
  return next
}

export function subscribeAiModePolicy(fn: () => void): () => void {
  bindWindowListeners()
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}

/** 订阅全局 AI 功能模式：在模型设置里切换后，所有打开的面板立即同步。 */
export function useAiModePolicy(): AiModePolicy {
  return useSyncExternalStore(subscribeAiModePolicy, readAiModePolicy, () => 'all')
}
