/**
 * 敏感词检测（参考橙瓜码字 / 作家助手「违禁词检测」）
 * 内置一份基础演示词库（毒品/暴恐/色情低俗/赌博/其他高危），
 * 主要靠用户在「检查工具」页导入平台官方词库或手动补充自定义词。
 */

import { contextSnippet } from '@/lib/ai/contextSnippet'
import { scanPatternCounts } from '@/lib/editor/ahoCorasick'

/** 内置基础词库（按类别）。刻意从简：真实平台词库请自行导入。 */
export const BUILTIN_WORDS: Record<string, string[]> = {
  涉毒: ['冰毒', '海洛因', '可卡因', '大麻', '摇头丸', '制毒', '贩毒', '吸毒', '罂粟', '鸦片'],
  涉暴涉恐: ['炸弹', '炸药', '雷管', '自制枪', '枪支买卖', '买凶', '杀人方法', '制式武器', '军火'],
  赌博: ['赌球', '赌场', '地下六合彩', '开盘坐庄', '高利贷', '放贷收数'],
  色情低俗: ['一夜情', '约炮', '嫖娼', '卖淫', '援交', '乱伦', '嫖资'],
  违法行为: ['洗钱', '行贿', '受贿', '走私', '人口买卖', '绑架勒索', '电信诈骗'],
  未成年人保护: ['未成年人饮酒', '教唆自杀', '自残教程'],
}

export interface SensitiveHit {
  word: string
  count: number
  /** 首次出现的上下文（前后各 12 字） */
  context: string
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** 扫描文本，返回命中列表（按出现次数降序；Aho-Corasick 单趟扫描） */
export function scanText(text: string, customWords: string[] = []): SensitiveHit[] {
  if (!text) return []
  const words = new Set<string>()
  for (const list of Object.values(BUILTIN_WORDS)) for (const w of list) words.add(w)
  for (const w of customWords) {
    const t = w.trim()
    if (t) words.add(t)
  }
  if (words.size === 0) return []
  const rawHits = scanPatternCounts(text, [...words])
  const hits: SensitiveHit[] = new Array(rawHits.length)
  for (let i = 0; i < rawHits.length; i++) {
    const h = rawHits[i]
    hits[i] = {
      word: h.pattern,
      count: h.count,
      context: contextSnippet(text, h.firstIndex, h.pattern.length),
    }
  }
  return hits.sort((a, b) => b.count - a.count)
}

/** 一键替换命中词（默认替换为 ■■）。
 * 按词长降序替换：先处理较长的词，避免「短词包含于长词」时短词先被替换、
 * 导致长词残留（如先替换「赌博」→■■，再找不到「网络赌博」）。 */
export function replaceHits(text: string, hits: SensitiveHit[], token = '■■'): string {
  if (!text || hits.length === 0) return text
  const unique = [...new Set(hits.map(h => h.word).filter(Boolean))]
  if (unique.length === 0) return text
  if (unique.length === 1) return text.split(unique[0]).join(token)
  unique.sort((a, b) => b.length - a.length)
  const re = new RegExp(unique.map(escapeRegExp).join('|'), 'g')
  return text.replace(re, () => token)
}

// ============ 自定义敏感词（settingsKV::customSensitiveWords 跨项目共享） ============
import * as db from '@/lib/db'

export async function getCustomSensitiveWords(): Promise<string[]> {
  return db.getSetting<string[]>('customSensitiveWords', [])
}

export async function setCustomSensitiveWords(list: string[]): Promise<void> {
  await db.setSetting('customSensitiveWords', list)
}
