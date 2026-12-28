/**
 * 正文编辑器统一装饰区间模型与引用名扫描（3.9.2 / CM6 单核升级）。
 *
 * 产出轻量 `TextDecorationRange[]` 结构，零 React/DOM 依赖，可在 Worker 与单测中直接执行；
 * 视口装饰由 `cm6Decorations.ts` 直接映射为 CodeMirror 6 `DecorationSet`，不再拼接 HTML 字符串，
 * 亦彻底解除旧 12 万字正文截断限制。
 */
import type { RecordRef } from '@/lib/revision/revisionTypes'
import { scanLeftmostLongest } from '@/lib/editor/ahoCorasick'

/** 工作区可用的引用名（角色卡 + 世界构建设定表条目），用于内联高亮、实体速览与本章引用侧栏 */
export interface RefName {
  name: string
  type: 'character' | 'setting'
  tabId: string
  ref: RecordRef
  aliasOf?: string
}

export type TextDecorationKind =
  | 'focus-active'
  | 'tts-active'
  | 'ref-mark'
  | 'style-warn'
  | 'note-anchor'
  | 'ai-generated'
  | 'locate-para'
  | 'locate-match'

export interface TextDecorationRange {
  start: number
  end: number
  kind: TextDecorationKind
  meta?: string
}

export interface RefRangeScanOptions {
  /** 4.1.6 (M2)：排除词（忽略高亮与引用列表命中） */
  ignore?: readonly string[]
  /** 4.1.6 (M2)：是否对 ASCII 字母区分大小写（默认 false，兼容旧行为） */
  caseSensitive?: boolean
  /** 4.1.6 (M3)：启用分类/自定义色标时，给命中的区间附加 tone 或 color id（基础类名 ref-mark 恒保留） */
  toneByName?: Record<string, string>
}

export interface RefRangeScanResult {
  ranges: TextDecorationRange[]
  hits: string[]
}

/** 仅折叠 ASCII A-Z → a-z，保证 UTF-16 长度 1:1 不变（防止特殊 Unicode 如 İ 小写变长错位） */
export function foldAsciiLower(s: string): string {
  return s.replace(/[A-Z]/g, ch => String.fromCharCode(ch.charCodeAt(0) + 32))
}

/** 4.1.6 (M3)：引用高亮低饱和安全预设色板 ID（c1..c8） */
export const REF_COLOR_PALETTE = [
  { id: 'c1', label: '琥珀' },
  { id: 'c2', label: '碧青' },
  { id: 'c3', label: '靛蓝' },
  { id: 'c4', label: '梅紫' },
  { id: 'c5', label: '珊瑚' },
  { id: 'c6', label: '苔绿' },
  { id: 'c7', label: '岩灰' },
  { id: 'c8', label: '赤陶' },
] as const

export function refToneForTab(type: 'character' | 'setting', tabId: string): string {
  if (type === 'character') return 'tone-char'
  if (/geo|map|place|region|city|location/.test(tabId)) return 'tone-place'
  if (/faction|org|sect|institution|nation|power/.test(tabId)) return 'tone-faction'
  if (/item|weapon|artefact|treasure|equip|skill|magic/.test(tabId)) return 'tone-item'
  return 'tone-setting'
}

/**
 * 扫描正文中命中的角色/设定引用名区间（Aho-Corasick 线性最左最长匹配，避免大正则回溯）。
 */
export function scanRefRanges(
  text: string,
  names: readonly string[],
  opts?: RefRangeScanOptions,
): RefRangeScanResult {
  if (!text) return { ranges: [], hits: [] }
  const caseSensitive = opts?.caseSensitive === true
  const norm = (s: string) => (caseSensitive ? s : foldAsciiLower(s))
  const ignoreSet = new Set((opts?.ignore ?? []).map(s => norm(s.trim())).filter(Boolean))

  // key(归一化后) -> 原始词条名列表（保留原始 hits 输出）
  const origByKey = new Map<string, string[]>()
  const dict: string[] = []
  for (const raw of names) {
    const t = raw.trim()
    if (t.length < 2) continue
    const key = norm(t)
    if (ignoreSet.has(key)) continue
    const arr = origByKey.get(key)
    if (arr) {
      if (!arr.includes(t)) arr.push(t)
    } else {
      origByKey.set(key, [t])
      dict.push(key)
    }
  }
  if (dict.length === 0) return { ranges: [], hits: [] }

  const scanText = caseSensitive ? text : foldAsciiLower(text)
  const matches = scanLeftmostLongest(scanText, dict)
  const ranges: TextDecorationRange[] = new Array(matches.length)
  const hits = new Set<string>()
  const toneMap = opts?.toneByName
  for (let i = 0; i < matches.length; i++) {
    const m = matches[i]
    const origNames = origByKey.get(m.pattern)
    const display = origNames?.[0] ?? text.slice(m.start, m.end)
    const tone = toneMap ? (toneMap[display] ?? toneMap[m.pattern]) : undefined
    const meta = tone ? `${text.slice(m.start, m.end)}\u0000${tone}` : text.slice(m.start, m.end)
    ranges[i] = { start: m.start, end: m.end, kind: 'ref-mark', meta }
    if (origNames) for (const o of origNames) hits.add(o)
    else hits.add(display)
  }
  return { ranges, hits: [...hits] }
}
