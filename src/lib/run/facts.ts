/**
 * 跑团互动 · 事实知情台账（4.0 · Phase C · P1 轻量）
 *
 * 【它解决什么】与 `companions.knows` 互补：同伴的知晓边界按人记；事实台账按「事」记 ——
 *   这条事实谁知道（玩家 / 仅 KP / 所有人），防 KP 把「仅 KP 知道」的事当成玩家已知。
 *
 * 【纯逻辑】不碰 React / db / AI；缺省（无 facts）时整层不注入，旧 prompt 不变。
 */
import type { RunFact, RunFactKnownBy } from '@/lib/run/runTypes'

export const FACT_KNOWN_BY_LABELS: Record<RunFactKnownBy, string> = {
  player: '玩家已知',
  kp: '仅 KP 知道',
  all: '所有人知道',
}

let factSeq = 0
function factId(): string { return `fact_${Date.now().toString(36)}_${(factSeq++).toString(36)}` }

function normalizeKnownBy(v: unknown): RunFactKnownBy {
  return v === 'player' || v === 'all' || v === 'kp' ? v : 'kp'
}

/** 创建一条事实（文本为空返回 null） */
export function createFact(input: { text: string; knownBy?: RunFactKnownBy; sourceActionId?: string }): RunFact | null {
  const text = String(input.text ?? '').trim().slice(0, 200)
  if (!text) return null
  const fact: RunFact = { id: factId(), text, knownBy: normalizeKnownBy(input.knownBy) }
  if (input.sourceActionId) fact.sourceActionId = input.sourceActionId
  return fact
}

export function addFact(list: RunFact[] | undefined, fact: RunFact): RunFact[] {
  return [...(list ?? []), fact]
}

export function dropFact(list: RunFact[] | undefined, id: string): RunFact[] {
  return (list ?? []).filter(f => f.id !== id)
}

/** 渲染事实台账提示词层；无事实 ⇒ 空串 */
export function buildFactsLayer(facts?: RunFact[]): string {
  if (!facts?.length) return ''
  const lines = facts.map(f => `· [${FACT_KNOWN_BY_LABELS[f.knownBy] ?? '仅 KP 知道'}] ${f.text}`)
  return [
    '〖事实知情台账（谁知道什么）〗',
    ...lines,
    '标「仅 KP 知道」的事实是暗牌：不许让玩家或不知情的同伴说破；标「玩家已知」的才是玩家掌握的信息。',
  ].join('\n')
}
