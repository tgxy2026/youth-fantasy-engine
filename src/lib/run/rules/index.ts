/**
 * 跑团互动 · 规则包注册表（4.0 · Phase C）
 *
 * `getRulePack(id?)`：缺省 / 未知 id 一律回落默认规则包（不抛）——
 * 旧会话没有 `rulePack` 字段、或作者手改出未知 id，都不该让整局打不开。
 */
import { defaultD20Pack } from '@/lib/run/rules/defaultD20'
import type { RulePack } from '@/lib/run/rules/types'

export const DEFAULT_RULE_PACK_ID = 'd20-lite'

/** 已注册规则包（当前仅默认包；后续扩展包往这里加） */
export const RULE_PACKS: readonly RulePack[] = [defaultD20Pack]

export function getRulePack(id?: string): RulePack {
  return RULE_PACKS.find(p => p.id === id) ?? RULE_PACKS[0]
}
