// ============ 描写素材库 · 输出重合告警（4.1.1 · Phase 4）============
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

function cjkOnly(s: string): string {
  let out = ''
  for (const ch of String(s || '')) if (/\p{Script=Han}/u.test(ch)) out += ch
  return out
}

/** 返回最长的一段连续重合（≥ threshold 才报）；没有命中返回 null */
export function findProseOverlap(output: string, cardBodies: string[], threshold = LIMITS.overlapThreshold): ProseOverlap | null {
  const A = cjkOnly(output)
  if (!A || !Array.isArray(cardBodies) || !cardBodies.length) return null
  let best: ProseOverlap | null = null
  for (let ci = 0; ci < cardBodies.length; ci++) {
    const B = cjkOnly(cardBodies[ci])
    if (!B) continue
    let prev = new Int32Array(B.length + 1)
    let cur = new Int32Array(B.length + 1)
    for (let i = 1; i <= A.length; i++) {
      let rowMax = 0
      for (let j = 1; j <= B.length; j++) {
        if (A.charCodeAt(i - 1) === B.charCodeAt(j - 1)) {
          const v = prev[j - 1] + 1
          cur[j] = v
          if (v > rowMax) rowMax = v
        } else cur[j] = 0
      }
      if (rowMax >= threshold && (!best || rowMax > best.length)) {
        best = { length: rowMax, snippet: A.slice(i - rowMax, i), cardIndex: ci }
      }
      const t = prev; prev = cur; cur = t
      cur.fill(0)
    }
  }
  return best
}

/** 结果面板的一行告警文案；无重合返回空串 */
export function proseOverlapNotice(o: ProseOverlap | null): string {
  if (!o) return ''
  return `与素材卡有 ${o.length} 个连续汉字重合：「${o.snippet.slice(0, 24)}${o.snippet.length > 24 ? '…' : ''}」—— 请确认是正常撞词还是照抄了素材`
}