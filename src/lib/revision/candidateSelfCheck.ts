/**
 * 候选稿「零额度初检」（3.9.0 · Stage 3B / C2）。
 *
 * 候选一落进审阅区，就先在本机把它扫一遍：套话词、敏感词、常见错别字。
 * 纯函数、零网络、零 AI 调用，毫秒级返回；只做**只读提示**，不修改、不丢弃候选正文，
 * 也不改变 `RevisionCandidate` 的任何落盘字段。
 *
 * 🔴 立场：这里统计的是「文风模板词 / 平台风险词 / 错别字」，不是任何检测或降率承诺。
 */
import { DEAI_TELL_HARD, DEAI_TELL_SOFT } from '@/lib/ai/deAiStyle'
import { scanText, type SensitiveHit } from '@/lib/editor/sensitiveWords'
import { scanTypos, type TypoHit } from '@/lib/editor/typoWords'

/** 超长候选只查前 6 万字：足以覆盖单章，又不会因为异常长文本拖慢面板。 */
export const CANDIDATE_CHECK_LIMIT = 60_000

export interface DeaiWordHit {
  word: string
  group: string
  count: number
}

export interface CandidateSelfCheckResult {
  chars: number
  truncated: boolean
  hardHits: DeaiWordHit[]
  hardCount: number
  softCount: number
  /** 套话高频词 Top3（硬词 + 软词合并计数） */
  topWords: { word: string; count: number }[]
  sensitive: SensitiveHit[]
  sensitiveCount: number
  typos: TypoHit[]
  typoCount: number
  clean: boolean
}

function countOf(text: string, word: string): number {
  if (!word) return 0
  let count = 0
  let index = text.indexOf(word)
  while (index !== -1) {
    count++
    index = text.indexOf(word, index + word.length)
  }
  return count
}

export function inspectCandidateText(text: string, customSensitiveWords: string[] = []): CandidateSelfCheckResult {
  const sample = text.length > CANDIDATE_CHECK_LIMIT ? text.slice(0, CANDIDATE_CHECK_LIMIT) : text
  const hardHits: DeaiWordHit[] = []
  const counts = new Map<string, number>()
  let hardCount = 0
  for (const [group, words] of Object.entries(DEAI_TELL_HARD)) {
    for (const word of words) {
      const count = countOf(sample, word)
      if (!count) continue
      hardHits.push({ word, group, count })
      hardCount += count
      counts.set(word, (counts.get(word) ?? 0) + count)
    }
  }
  let softCount = 0
  for (const word of DEAI_TELL_SOFT) {
    const count = countOf(sample, word)
    if (!count) continue
    softCount += count
    counts.set(word, (counts.get(word) ?? 0) + count)
  }
  const topWords = [...counts.entries()]
    .map(([word, count]) => ({ word, count }))
    .sort((a, b) => b.count - a.count || a.word.localeCompare(b.word, 'zh'))
    .slice(0, 3)
  const sensitive = scanText(sample, customSensitiveWords)
  const typos = scanTypos(sample)
  const sensitiveCount = sensitive.reduce((sum, hit) => sum + hit.count, 0)
  const typoCount = typos.reduce((sum, hit) => sum + hit.count, 0)
  return {
    chars: text.length,
    truncated: text.length > CANDIDATE_CHECK_LIMIT,
    hardHits,
    hardCount,
    softCount,
    topWords,
    sensitive,
    sensitiveCount,
    typos,
    typoCount,
    clean: hardCount === 0 && softCount === 0 && sensitiveCount === 0 && typoCount === 0,
  }
}
