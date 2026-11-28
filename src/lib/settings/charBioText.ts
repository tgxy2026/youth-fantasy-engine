/**
 * 角色小传的展示用小工具（从 `CharacterBioPage.tsx` 拆出的，2026-11-28 · 3.8.0 拆分收尾）。
 *
 * 这些是纯函数 / 常量：节点来源文案、角色层级名、角色卡摘要。页面、节点卡片与
 * AI 整理链路共用同一份口径，避免三处各写一套。
 */
import type { CardRecord } from '@/lib/types'
import type { BioNodeSource } from '@/lib/settings/charBiography'

export const SOURCE_LABEL: Record<BioNodeSource, string> = {
  manual: '手写',
  'post-process': '章后整理',
  'batch-scan': '正文整理',
  'state-promote': '状态演变引入',
}

export function tierLabelOf(tabId: string): string {
  if (tabId === 'char-main') return '主要角色'
  if (tabId === 'char-secondary') return '次要角色'
  return 'NPC 角色'
}

export function summarizeCardData(rec: CardRecord): string {
  const skip = new Set(['姓名', '别称', '保密等级'])
  const lines: string[] = []
  for (const [k, v] of Object.entries(rec.data)) {
    const val = String(v ?? '').trim()
    if (!val) continue
    const label = k.includes('::') ? k.split('::').pop()! : k
    if (skip.has(label)) continue
    lines.push(`${label}：${val}`)
    if (lines.length >= 16) break
  }
  return lines.join('\n')
}
