/**
 * 多语言字数统计（全局统一口径）。
 * - 「文字」= 所有语言文字的字母与数字字符（Unicode \p{L}\p{N}），逐码点计 1：
 *   汉字逐字、英文字母逐字（hello=5）、假名/谚文/西里尔/带音标拉丁等一律逐字。
 * - 「文字＋标点」= 文字 + 所有标点符号（Unicode \p{P}，含中英文标点），仅供展示。
 * - 空白与符号（emoji、+、= 等 \p{S}/\p{Z}）两口径都不计。
 *
 * 编辑器实时统计、全文搜索替换重算字数、种子数据估算、章节快照判定、导入预览、
 * 修订字数差、排行含标点净增量均复用此函数，避免各处口径漂移导致字数对不上。
 *
 * 🔴 两种口径（3.6.4 起由「汉字/汉字+标点」改为「文字/文字+标点」）：
 *   `'text'`       —— 文字，**不含标点**。默认值，也是**所有逻辑判断必须用的口径**。
 *   `'text-punct'` —— 文字＋标点。**含所有标点符号**，仅供「展示」用。
 * ⚠️ 逻辑层（`enforceWordRange` 的 ±300 判定、AI 输出异常阈值、拆书字数等）
 *    一律走默认口径，**绝不随用户的显示偏好变** —— 否则「写够 3000 字」这类硬约束
 *    会随着开关漂移，属于行为退化。
 * 🔴 3.6.4 前的老口径只数汉字＋ASCII 英文词，假名/谚文/西里尔/带音标字母完全不计、
 *    英文按词计；历史落库 `wordCount` 与排行账本保留老口径数值，不回填重算。
 */
export type WordCountMode = 'text' | 'text-punct'

/** 单码点兜底正则：仅对非常见 BMP 字符与代理对执行（u 标志按完整码点判断） */
const SINGLE_LETTER_RE = /^[\p{L}\p{N}]$/u
const SINGLE_PUNCT_RE = /^\p{P}$/u

/** ASCII 标点查表（精确对照 Unicode \p{P}，不含 + < = > ^ ` | ~ $ 等 \p{S} 符号） */
const ASCII_PUNCT = new Uint8Array(128)
for (const ch of '!"#%&\'()*,-./:;?@[\\]_{}') {
  ASCII_PUNCT[ch.charCodeAt(0)] = 1
}

/**
 * 零分配字数统计快路径 —— 常见 BMP 字符 O(1) 判定，生僻字/代理对回落 Unicode 正则。
 * 与原 `/[\p{L}\p{N}]/gu` + `/\p{P}/gu` 逐码点 100% 等价，且避免 exec 状态与正则引擎开销。
 */
function isCommonCjkPunct(c: number): boolean {
  return c === 0x3001 || c === 0x3002 // 、 。
    || (c >= 0x3008 && c <= 0x3011)   // 〈 〉 《 》 「 」 『 』 【 】
    || (c >= 0x3014 && c <= 0x3017)   // 〔 〕 〖 〗
    || c === 0x2014 || c === 0x2015   // — ―
    || c === 0x2018 || c === 0x2019   // ‘ ’
    || c === 0x201c || c === 0x201d   // “ ”
    || c === 0x2026 || c === 0x00b7   // … ·
    || c === 0xff01 || c === 0xff02   // ！ ＂
    || c === 0xff08 || c === 0xff09   // （ ）
    || c === 0xff0c || c === 0xff0d   // ， －
    || c === 0xff0e || c === 0xff0f   // ． ／
    || c === 0xff1a || c === 0xff1b   // ： ；
    || c === 0xff1f                   // ？
}

export function countWords(text: string, mode: WordCountMode = 'text'): number {
  if (!text) return 0
  const withPunct = mode === 'text-punct'
  let letters = 0
  let punct = 0
  const len = text.length
  for (let i = 0; i < len; i++) {
    const c = text.charCodeAt(i)
    if (c >= 0x4e00 && c <= 0x9fff) {
      letters++
      continue
    }
    if (c < 0x80) {
      if ((c >= 0x30 && c <= 0x39) || (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a)) {
        letters++
      } else if (withPunct && ASCII_PUNCT[c]) {
        punct++
      }
      continue
    }
    if (c === 0x3000) continue // 全角空格（\p{Z}）
    if (isCommonCjkPunct(c)) {
      if (withPunct) punct++
      continue
    }
    const cp = text.codePointAt(i)!
    if (cp > 0xffff) i++
    const ch = String.fromCodePoint(cp)
    if (SINGLE_LETTER_RE.test(ch)) letters++
    else if (withPunct && SINGLE_PUNCT_RE.test(ch)) punct++
  }
  return withPunct ? letters + punct : letters
}