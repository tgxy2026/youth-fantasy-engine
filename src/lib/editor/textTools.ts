/**
 * 一键排版（参考橙瓜码字「快捷排版」：段落首行缩进、空行规范）
 *
 * 【2.4.0 · A5 起的两处变化】
 * ① 🔴 **默认不再抹平缩进**：旧实现给每行强制加两个全角空格，把作者手写的多级缩进
 *    （缩进一级的对白、缩进两级的补充说明）一律压平成段首 —— 那正是「自由缩进排版」要解决的痛点。
 *    现在默认**保留每行既有缩进深度**，只做它本来该做的事：去行尾空白、折叠连续空行、去首尾空行。
 * ② **旧的「强制统一」没有删**：作为 `mode: 'uniform'` 保留，供确实想让整篇版面严格对齐的作者使用；
 *    缩进单位跟随编辑器设置项（`lib/indent.ts` 的 `IndentUnit`）。
 */
import { type IndentUnit, DEFAULT_INDENT_UNIT, indentTextOf, splitIndent } from '@/lib/editor/indent'

export type FormatMode = 'preserve' | 'uniform'

export interface FormatOptions {
  /** `preserve`（默认）＝保留既有缩进深度；`uniform` ＝全篇统一成段首一个缩进单位 */
  mode?: FormatMode
  /** 缩进单位：`uniform` 模式的段首前缀用它；两档下的"整行只有空白"判定共用 */
  unit?: IndentUnit
  /** 4.1.6 (M6)：仅清理汉字 / 中文标点之间的多余空格与 Tab（不伤段首缩进与英文词间空格） */
  collapseCjkSpaces?: boolean
}

const CJK_INNER_SPACES_RE = /(?<=[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef])[ \t\u3000]+(?=[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef])/g

/**
 * 规范排版：去行尾空白 → 连续空行折叠成一个 → 去首尾空行；
 * 缩进按 `mode` 决定「保留深度」还是「统一成段首一个单位」。
 * 可选 `collapseCjkSpaces` 清理中文字符之间多余空格。
 */
export function formatNovelText(text: string, opts: FormatOptions = {}): string {
  const mode: FormatMode = opts.mode ?? 'preserve'
  const unit = indentTextOf(opts.unit ?? DEFAULT_INDENT_UNIT)
  const collapseCjk = opts.collapseCjkSpaces === true
  const lines = text.split(/\r?\n/).map(l => l.replace(/[\s　]+$/, ''))
  const out: string[] = []
  let blankRun = 0
  for (const line of lines) {
    // ⚠️ 用 splitIndent 判空行：它把「整行只有空白」也视作空行（缩进归零），
    //    否则一串只有全角空格的行会被当成正文行保留下来，导出后是一堆看不见的空白。
    const { indent, rest } = splitIndent(line)
    if (rest === '') {
      blankRun++
      if (blankRun <= 1 && out.length > 0) out.push('')
      continue
    }
    blankRun = 0
    const body = collapseCjk ? rest.replace(CJK_INNER_SPACES_RE, '') : rest
    out.push(mode === 'uniform' ? unit + body : indent + body)
  }
  // 去掉首尾空行
  while (out.length > 0 && out[0] === '') out.shift()
  while (out.length > 0 && out[out.length - 1] === '') out.pop()
  return out.join('\n')
}

/** 4.1.6 (M6)：场景分隔符默认文本与整行判定（仅匹配独立成行的 *** 或 ---） */
export const SCENE_BREAK_TEXT = '\u3000\u3000*\u3000\u3000*\u3000\u3000*'

export function planSceneBreakReplace(
  value: string,
  caret: number,
): { start: number; end: number; text: string } | null {
  if (caret < 3 || caret > value.length) return null
  const lineStart = value.lastIndexOf('\n', caret - 1) + 1
  const lineEndRaw = value.indexOf('\n', caret)
  const lineEnd = lineEndRaw === -1 ? value.length : lineEndRaw
  if (caret !== lineEnd) return null
  const line = value.slice(lineStart, lineEnd)
  const trimmed = line.trim()
  if (trimmed !== '***' && trimmed !== '---') return null
  return { start: lineStart, end: lineEnd, text: SCENE_BREAK_TEXT }
}
