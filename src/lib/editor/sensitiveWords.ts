/**
 * 敏感词检测（参考橙瓜码字 / 作家助手「违禁词检测」）
 * 内置一份基础演示词库（毒品/暴恐/色情低俗/赌博/其他高危），
 * 主要靠用户在「检查工具」页导入平台官方词库或手动补充自定义词。
 */

import { contextSnippet } from '@/lib/ai/contextSnippet'
import { scanPatternCounts } from '@/lib/editor/ahoCorasick'

/** 内置基础词库（按类别）。覆盖常见高危违法违规短语；各平台细则词表请在「检查工具」页自行导入。 */
export const BUILTIN_WORDS: Record<string, string[]> = {
  涉毒: [
    '冰毒', '海洛因', '可卡因', '大麻', '摇头丸', '制毒', '贩毒', '吸毒', '罂粟', '鸦片',
    '合成毒品', '新型毒品', '冰毒制作', '吸食毒品', '毒品交易', '麻古', '氯胺酮', '笑气', '大麻种植', '制毒配方',
  ],
  涉暴涉恐: [
    '炸弹', '炸药', '雷管', '自制枪', '枪支买卖', '买凶', '杀人方法', '制式武器', '军火',
    '炸药配方', '自制炸弹', '自制炸药', '枪支交易', '买卖枪支', '制枪教程', '恐怖袭击', '极端组织', '暴力恐怖', '暗杀教程', '虐杀教程',
  ],
  赌博: [
    '赌球', '赌场', '地下六合彩', '开盘坐庄', '高利贷', '放贷收数',
    '网络赌博', '地下赌场', '博彩网站', '外围赌球', '网络博彩', '红包赌博', '私彩', '时时彩', '六合彩', '跨境赌博', '赌博平台', '赌博代理',
  ],
  色情低俗: [
    '一夜情', '约炮', '嫖娼', '卖淫', '援交', '乱伦', '嫖资',
    '招嫖', '裸聊', '色情直播', '色情网站', '黄色网站', '涉黄', '迷药', '春药', '偷拍视频', '强奸视频', '轮奸',
  ],
  违法行为: [
    '洗钱', '行贿', '受贿', '走私', '人口买卖', '绑架勒索', '电信诈骗',
    '洗黑钱', '非法集资', '套路贷', '校园贷', '杀猪盘', '刷单返利', '冒充公检法', '裸聊敲诈', '敲诈勒索', '拐卖儿童', '拐卖妇女', '代开发票', '买卖银行卡', '跑分洗钱', '伪造证件', '盗刷银行卡', '地下钱庄',
  ],
  未成年人保护: [
    '未成年人饮酒', '教唆自杀', '自残教程',
    '诱导自残', '诱导自杀', '自杀方法', '自杀教程', '未成年人吸烟', '未成年人纹身', '校园欺凌教程', '虐待儿童', '儿童色情',
  ],
}

export interface SensitiveHit {
  word: string
  count: number
  /** 首次出现的上下文（前后各 12 字） */
  context: string
  /** 4.1.6 (M7)：来源词库名（仅 scanTextWithPacks 返回） */
  sources?: string[]
}

/** 4.1.6 (M7)：分站点/自定义敏感词库 */
export interface SensitiveWordPack {
  id: string
  name: string
  words: string[]
  enabled: boolean
  readonly?: boolean
}

export const BUILTIN_PACK_ID = 'builtin'
export const DEFAULT_CUSTOM_PACK_ID = 'custom-default'

/** 预设空站点词库槽位（不在仓库内编造各平台未公开审核词表，由用户自行导入维护） */
export function defaultSensitiveWordPacks(legacyCustomWords: string[] = []): SensitiveWordPack[] {
  const builtinWords = [...new Set(Object.values(BUILTIN_WORDS).flat())]
  return [
    { id: BUILTIN_PACK_ID, name: '通用基础', words: builtinWords, enabled: true, readonly: true },
    { id: DEFAULT_CUSTOM_PACK_ID, name: '个人补充', words: [...new Set(legacyCustomWords.map(w => w.trim()).filter(Boolean))], enabled: true },
    { id: 'site-qidian', name: '起点参考（自导入）', words: [], enabled: false },
    { id: 'site-fanqie', name: '番茄参考（自导入）', words: [], enabled: false },
    { id: 'site-jinjiang', name: '晋江参考（自导入）', words: [], enabled: false },
  ]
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

/** 4.1.6 (M7)：按多套启用词库扫描并标注命中来源词库名 */
export function scanTextWithPacks(text: string, packs: readonly SensitiveWordPack[]): SensitiveHit[] {
  if (!text) return []
  const sourcesByWord = new Map<string, string[]>()
  for (const p of packs) {
    if (!p.enabled) continue
    for (const raw of p.words) {
      const w = raw.trim()
      if (!w) continue
      const arr = sourcesByWord.get(w)
      if (arr) {
        if (!arr.includes(p.name)) arr.push(p.name)
      } else {
        sourcesByWord.set(w, [p.name])
      }
    }
  }
  if (sourcesByWord.size === 0) return []
  const rawHits = scanPatternCounts(text, [...sourcesByWord.keys()])
  const hits: SensitiveHit[] = new Array(rawHits.length)
  for (let i = 0; i < rawHits.length; i++) {
    const h = rawHits[i]
    hits[i] = {
      word: h.pattern,
      count: h.count,
      context: contextSnippet(text, h.firstIndex, h.pattern.length),
      sources: sourcesByWord.get(h.pattern) ?? [],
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

// ============ 项目级敏感词库（settingsKV：`${projectId}::customSensitiveWords` / `sensitiveWordPacks`） ============
// 🔴 db.getSetting / db.setSetting 实际按 currentProjectId 加前缀（见 src/lib/db/meta.ts:61），属项目级存储。
import * as db from '@/lib/db'

export function effectiveCustomWordsOfPacks(packs: readonly SensitiveWordPack[]): string[] {
  const out = new Set<string>()
  for (const p of packs) {
    if (!p.enabled || p.readonly) continue
    for (const raw of p.words) {
      const w = raw.trim()
      if (w) out.add(w)
    }
  }
  return [...out]
}

export async function getSensitiveWordPacks(): Promise<SensitiveWordPack[]> {
  const saved = await db.getSetting<SensitiveWordPack[] | null>('sensitiveWordPacks', null)
  if (Array.isArray(saved) && saved.length > 0) {
    // 保证只读内置词库始终取源码最新词表，防止版本更新后旧缓存缺失
    const builtinWords = [...new Set(Object.values(BUILTIN_WORDS).flat())]
    const hasBuiltin = saved.some(p => p?.id === BUILTIN_PACK_ID)
    const normalized = saved
      .filter((p): p is SensitiveWordPack => !!p && typeof p.id === 'string' && typeof p.name === 'string' && Array.isArray(p.words))
      .map(p => (p.id === BUILTIN_PACK_ID ? { ...p, words: builtinWords, readonly: true } : p))
    return hasBuiltin ? normalized : [{ id: BUILTIN_PACK_ID, name: '通用基础', words: builtinWords, enabled: true, readonly: true }, ...normalized]
  }
  const legacy = await db.getSetting<string[]>('customSensitiveWords', [])
  return defaultSensitiveWordPacks(Array.isArray(legacy) ? legacy : [])
}

/** 保存多词库，并双写镜像到旧键 `customSensitiveWords`（确保 MCP/单章体检/候选稿初检零改动即同步口径） */
export async function saveSensitiveWordPacks(packs: readonly SensitiveWordPack[]): Promise<void> {
  await db.setSetting('sensitiveWordPacks', packs)
  await db.setSetting('customSensitiveWords', effectiveCustomWordsOfPacks(packs))
}

export async function getCustomSensitiveWords(): Promise<string[]> {
  return db.getSetting<string[]>('customSensitiveWords', [])
}
