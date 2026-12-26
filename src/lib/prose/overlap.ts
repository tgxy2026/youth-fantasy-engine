// ============ 语料库 · 输出重合告警（4.1.1 · Phase 4）============
//
// 连写 12 个以上汉字与本次带入的素材卡正文完全相同 → 结果面板给一条黄色提示。
// 🔴 只提醒、不拦截：作者自己判断是「正常撞词」还是「模型照抄了素材」。
import { LIMITS } from '../../../shared/proseLibrary.mjs'

export interface ProseOverlap {
  /** 连续相同的汉字个数 */
  length: number
  /** 相同的片段（仅汉字） */
  snippet: string
  /** 命中的是第几张卡（0 起） */
  cardIndex: number
}

const HAN_RE = /\p{Script=Han}/u

function cjkOnly(s: string): string {
  const str = String(s || '')
  let out = ''
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i)
    if (code >= 0x4e00 && code <= 0x9fff) {
      out += str[i]
      continue
    }
    if (code < 0x2e80) continue
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
      const pair = str.slice(i, i + 2)
      i++
      if (HAN_RE.test(pair)) out += pair
      continue
    }
    const ch = str[i]
    if (HAN_RE.test(ch)) out += ch
  }
  return out
}

/** 返回最长的一段连续重合（≥ threshold 才报）；没有命中返回 null */
export function findProseOverlap(output: string, cardBodies: string[], threshold = LIMITS.overlapThreshold): ProseOverlap | null {
  const A = cjkOnly(output)
  if (A.length < threshold || !Array.isArray(cardBodies) || !cardBodies.length) return null
  const aLen = A.length
  let best: ProseOverlap | null = null
  let prev: Uint16Array | Int32Array = new Uint16Array(0)
  let cur: Uint16Array | Int32Array = new Uint16Array(0)
  for (let ci = 0; ci < cardBodies.length; ci++) {
    const B = cjkOnly(cardBodies[ci])
    const bLen = B.length
    if (bLen < threshold || (best !== null && bLen <= best.length)) continue
    const needLen = bLen + 1
    const needWide = needLen > 65535 && prev instanceof Uint16Array
    if (needLen > prev.length || needWide) {
      prev = needLen > 65535 ? new Int32Array(needLen) : new Uint16Array(needLen)
      cur = needLen > 65535 ? new Int32Array(needLen) : new Uint16Array(needLen)
    } else {
      prev.fill(0, 0, needLen)
    }
    cur[0] = 0
    for (let i = 1; i <= aLen; i++) {
      const codeA = A.charCodeAt(i - 1)
      let rowMax = 0
      for (let j = 1; j <= bLen; j++) {
        if (codeA === B.charCodeAt(j - 1)) {
          const v = prev[j - 1] + 1
          cur[j] = v
          if (v > rowMax) rowMax = v
        } else cur[j] = 0
      }
      if (rowMax >= threshold && (!best || rowMax > best.length)) {
        best = { length: rowMax, snippet: A.slice(i - rowMax, i), cardIndex: ci }
      }
      const t = prev; prev = cur; cur = t
    }
  }
  return best
}

/** 结果面板的一行告警文案；无重合返回空串 */
export function proseOverlapNotice(o: ProseOverlap | null): string {
  if (!o) return ''
  return `与素材卡有 ${o.length} 个连续汉字重合：「${o.snippet.slice(0, 24)}${o.snippet.length > 24 ? '…' : ''}」—— 请确认是正常撞词还是照抄了素材`
}