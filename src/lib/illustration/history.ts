/**
 * AI 插图工坊 · 最近生成元数据（4.0 · Phase E）
 *
 * 只记非敏感元数据（时间 / 后端 / 模型 / 种子 / 提示词 / 尺寸 / 槽位），最多 20 条；
 * 不保留原始大图（除作者已应用到槽位外）；存 localStorage（本机专属，不进云同步 / 项目导出）。
 */
import type { IllustrationBackendKind, IllustrationSlot } from '@/lib/illustration/types'

export const ILLUSTRATION_HISTORY_KEY = 'yfe:illustration-history'
export const ILLUSTRATION_HISTORY_MAX = 20

export interface IllustrationHistoryItem {
  at: number
  backend: IllustrationBackendKind
  model?: string
  seed?: number
  prompt: string
  negativePrompt: string
  width: number
  height: number
  slot: IllustrationSlot
}

function sanitize(raw: unknown): IllustrationHistoryItem | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  if (typeof r.at !== 'number' || typeof r.prompt !== 'string') return null
  if (r.backend !== 'comfyui' && r.backend !== 'sdwebui' && r.backend !== 'openai') return null
  if (r.slot !== 'portrait' && r.slot !== 'avatar' && r.slot !== 'atlas' && r.slot !== 'map' && r.slot !== 'cover') return null
  return {
    at: r.at,
    backend: r.backend,
    ...(typeof r.model === 'string' && r.model ? { model: r.model } : {}),
    ...(typeof r.seed === 'number' && Number.isFinite(r.seed) ? { seed: r.seed } : {}),
    prompt: r.prompt.slice(0, 2000),
    negativePrompt: typeof r.negativePrompt === 'string' ? r.negativePrompt.slice(0, 1000) : '',
    width: typeof r.width === 'number' ? r.width : 0,
    height: typeof r.height === 'number' ? r.height : 0,
    slot: r.slot,
  }
}

export function loadIllustrationHistory(): IllustrationHistoryItem[] {
  if (typeof localStorage === 'undefined') return []
  try {
    const raw = localStorage.getItem(ILLUSTRATION_HISTORY_KEY)
    if (!raw) return []
    const arr = JSON.parse(raw) as unknown
    if (!Array.isArray(arr)) return []
    return arr.map(sanitize).filter((x): x is IllustrationHistoryItem => x !== null).slice(0, ILLUSTRATION_HISTORY_MAX)
  } catch {
    return []
  }
}

/** 纯函数：把新条目放最前并截到上限（测试与持久化共用） */
export function trimIllustrationHistory(list: readonly IllustrationHistoryItem[], item: IllustrationHistoryItem): IllustrationHistoryItem[] {
  return [item, ...list].slice(0, ILLUSTRATION_HISTORY_MAX)
}

export function pushIllustrationHistory(item: Omit<IllustrationHistoryItem, 'at'> & { at?: number }): IllustrationHistoryItem[] {
  const entry: IllustrationHistoryItem = { ...item, at: item.at ?? Date.now() }
  const next = trimIllustrationHistory(loadIllustrationHistory(), entry)
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(ILLUSTRATION_HISTORY_KEY, JSON.stringify(next))
  } catch { /* 存不下也不阻断生成 */ }
  return next
}

/** 清空本机插图生成历史元数据 */
export function clearIllustrationHistory(): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.removeItem(ILLUSTRATION_HISTORY_KEY)
  } catch { /* 忽略 */ }
}

