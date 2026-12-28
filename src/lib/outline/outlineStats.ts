// ============ 大纲页字数汇总纯函数 · 4.1.6 (M4) ============
// 仅统计当前传入的可见记录，并跳过以 `__` 开头的内部保留键（如 `__workId`、`__ai` 等）。
import type { CardRecord } from '@/lib/types'
import { countWords } from '@/lib/editor/textStats'

export interface OutlineWordStats {
  recordCount: number
  totalWords: number
  activeWords: number
}

function isInternalFieldKey(key: string): boolean {
  return key.startsWith('__')
}

export function countCardRecordWords(rec: CardRecord | null | undefined): number {
  if (!rec?.data) return 0
  let sum = 0
  for (const [k, v] of Object.entries(rec.data)) {
    if (isInternalFieldKey(k) || typeof v !== 'string') continue
    const t = v.trim()
    if (!t) continue
    sum += countWords(t)
  }
  return sum
}

/** 计算大纲列表总字数；若存在未保存的 draft，则用 draft 替换同 id 的已存记录 */
export function computeOutlineWordStats(
  records: readonly CardRecord[],
  draft: CardRecord | null,
): OutlineWordStats {
  let totalWords = 0
  let matchedDraft = false
  for (const r of records) {
    if (draft && r.id === draft.id) {
      totalWords += countCardRecordWords(draft)
      matchedDraft = true
    } else {
      totalWords += countCardRecordWords(r)
    }
  }
  const activeWords = draft ? countCardRecordWords(draft) : 0
  if (draft && !matchedDraft) totalWords += activeWords
  return {
    recordCount: records.length,
    totalWords,
    activeWords,
  }
}
