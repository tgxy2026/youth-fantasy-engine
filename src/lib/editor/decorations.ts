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

export interface RefRangeScanResult {
  ranges: TextDecorationRange[]
  hits: string[]
}

/**
 * 扫描正文中命中的角色/设定引用名区间（Aho-Corasick 线性最左最长匹配，避免大正则回溯）。
 */
export function scanRefRanges(text: string, names: readonly string[]): RefRangeScanResult {
  if (!text) return { ranges: [], hits: [] }
  const dict = [...new Set(names.map(n => n.trim()).filter(n => n.length >= 2))]
  if (dict.length === 0) return { ranges: [], hits: [] }

  const matches = scanLeftmostLongest(text, dict)
  const ranges: TextDecorationRange[] = new Array(matches.length)
  const hits = new Set<string>()
  for (let i = 0; i < matches.length; i++) {
    const m = matches[i]
    ranges[i] = { start: m.start, end: m.end, kind: 'ref-mark', meta: m.pattern }
    hits.add(m.pattern)
  }
  return { ranges, hits: [...hits] }
}
