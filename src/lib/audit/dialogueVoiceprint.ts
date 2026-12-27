/**
 * M3｜纯本地「角色对白声纹对比」（4.1.4 · 零 token、纯分布事实呈现）
 *
 * 🔴 红线：
 *   · 不做 0–100 综合打分，不使用任何评判或对抗性词汇；
 *   · 只归属唯一命中的角色台词，无主语或同段多人行如实计入「未归属句数」。
 */

export interface VoiceprintSpeakerInput {
  id: string
  name: string
  aliases?: string[]
}

export interface VoiceprintPhrase {
  phrase: string
  count: number
}

export interface VoiceprintOverlap {
  otherId: string
  otherName: string
  sharedPhrases: string[]
}

export interface VoiceprintCharacterRow {
  id: string
  name: string
  quoteCount: number
  totalChars: number
  avgChars: number
  punctPerK: {
    question: number
    exclamation: number
    ellipsis: number
  }
  topPhrases: VoiceprintPhrase[]
  overlaps: VoiceprintOverlap[]
}

export interface VoiceprintReport {
  totalQuotes: number
  assignedQuotes: number
  unassignedQuotes: number
  minQuotes: number
  rows: VoiceprintCharacterRow[]
}

const QUOTE_RE = /[“「『\u0022]([^”」』\u0022\n]{2,400})[”」』\u0022]/g
const STOP_PHRASES = new Set([
  '什么', '怎么', '不是', '没有', '已经', '可以', '这个', '那个', '我们', '你们', '他们',
  '知道', '现在', '这里', '那里', '事情', '时候', '一个', '这样', '那样', '不过', '只是',
  '但是', '因为', '所以', '如果', '还是', '就是', '可是', '虽然', '然后', '或者', '自己',
  '不会', '不能', '不要', '不想', '不知', '一下', '一点', '一些', '这么', '那么', '的话',
  '的话语', '是不是', '有没有', '不知道', '没什么', '不可能', '没关系',
])

function round1(n: number): number {
  return Math.round(n * 10) / 10
}

/** 剥离段落中的引号台词，仅留叙述部分用于角色名归属识别 */
function narrativeOf(paragraph: string): string {
  return paragraph.replace(QUOTE_RE, ' ')
}

/** 在给定叙述文本中查找命中的角色 ID 集合：唯一命中返回 unique，多人返回 ambiguous，零命中返回 none */
function matchSpeakerInText(
  text: string,
  terms: Array<{ speakerId: string; term: string }>,
): { kind: 'unique'; id: string } | { kind: 'ambiguous' } | { kind: 'none' } {
  if (!text.trim() || terms.length === 0) return { kind: 'none' }
  const hitIds = new Set<string>()
  for (const item of terms) {
    if (text.includes(item.term)) {
      hitIds.add(item.speakerId)
      if (hitIds.size > 1) return { kind: 'ambiguous' }
    }
  }
  return hitIds.size === 1 ? { kind: 'unique', id: [...hitIds][0] } : { kind: 'none' }
}

/** 提取单角色全部台词中的高频 2–3 字中文词组 */
function extractTopPhrases(quotes: readonly string[], limit: number): VoiceprintPhrase[] {
  const freq = new Map<string, number>()
  for (const q of quotes) {
    const runs = q.match(/[\u4e00-\u9fff]{2,}/g) ?? []
    for (const run of runs) {
      const maxN = Math.min(3, run.length)
      for (let n = 2; n <= maxN; n++) {
        for (let i = 0; i <= run.length - n; i++) {
          const gram = run.slice(i, i + n)
          if (STOP_PHRASES.has(gram)) continue
          freq.set(gram, (freq.get(gram) ?? 0) + 1)
        }
      }
    }
  }
  // 至少出现 2 次才算口头高频词组；同频次优先 2 字核心词，避免被任意滑窗 3 字截断
  const list = [...freq.entries()]
    .filter(([, c]) => c >= 2)
    .sort((a, b) => b[1] - a[1] || a[0].length - b[0].length || a[0].localeCompare(b[0]))

  const picked: VoiceprintPhrase[] = []
  for (const [phrase, count] of list) {
    if (phrase.length === 3 && picked.some(p => p.phrase.length === 2 && phrase.includes(p.phrase) && p.count >= count)) {
      continue
    }
    picked.push({ phrase, count })
    if (picked.length >= limit) break
  }
  return picked
}

export function analyzeDialogueVoiceprint(
  chapters: ReadonlyArray<{ title: string; content: string }>,
  speakers: ReadonlyArray<VoiceprintSpeakerInput>,
  opts: { minQuotes?: number } = {},
): VoiceprintReport {
  const minQuotes = Math.max(1, Math.floor(opts.minQuotes ?? 10))
  // 构建按词长降序排列的角色名称/别称检索表
  const terms: Array<{ speakerId: string; term: string }> = []
  const speakerMap = new Map<string, VoiceprintSpeakerInput>()
  for (const s of speakers) {
    const cleanName = s.name.trim()
    if (!s.id || !cleanName) continue
    speakerMap.set(s.id, { ...s, name: cleanName })
    const uniq = new Set<string>([cleanName, ...(s.aliases ?? []).map(a => a.trim()).filter(a => a.length >= 2)])
    for (const t of uniq) {
      if (t.length >= 2) terms.push({ speakerId: s.id, term: t })
    }
  }
  terms.sort((a, b) => b.term.length - a.term.length)

  const quotesBySpeaker = new Map<string, string[]>()
  let totalQuotes = 0
  let assignedQuotes = 0
  let unassignedQuotes = 0

  for (const ch of chapters) {
    const paragraphs = (ch.content || '').split(/\r?\n/).map(p => p.trim()).filter(Boolean)
    let prevNarrative = ''
    for (const para of paragraphs) {
      const matches = [...para.matchAll(QUOTE_RE)]
      const curNarrative = narrativeOf(para)
      if (matches.length > 0) {
        const curHit = matchSpeakerInText(curNarrative, terms)
        let ownerId: string | null = null
        if (curHit.kind === 'unique') {
          ownerId = curHit.id
        } else if (curHit.kind === 'none') {
          const prevHit = matchSpeakerInText(prevNarrative, terms)
          if (prevHit.kind === 'unique') ownerId = prevHit.id
        }
        for (const m of matches) {
          const quote = (m[1] ?? '').trim()
          if (!quote) continue
          totalQuotes++
          if (ownerId) {
            assignedQuotes++
            const arr = quotesBySpeaker.get(ownerId)
            if (arr) arr.push(quote)
            else quotesBySpeaker.set(ownerId, [quote])
          } else {
            unassignedQuotes++
          }
        }
      }
      prevNarrative = curNarrative
    }
  }

  // 仅对发言句数 >= minQuotes 的角色生成分布指标
  const qualified: Array<{
    id: string
    name: string
    quotes: string[]
    top12: VoiceprintPhrase[]
    row: Omit<VoiceprintCharacterRow, 'overlaps'>
  }> = []

  for (const [id, quotes] of quotesBySpeaker.entries()) {
    if (quotes.length < minQuotes) continue
    const sp = speakerMap.get(id)
    if (!sp) continue
    let totalChars = 0
    let qMarks = 0
    let eMarks = 0
    let ellipses = 0
    for (const q of quotes) {
      totalChars += q.replace(/\s+/g, '').length
      qMarks += (q.match(/[？?]/g) ?? []).length
      eMarks += (q.match(/[！!]/g) ?? []).length
      ellipses += (q.match(/……|\.{3,}|…/g) ?? []).length
    }
    const safeChars = Math.max(1, totalChars)
    const top12 = extractTopPhrases(quotes, 12)
    qualified.push({
      id,
      name: sp.name,
      quotes,
      top12,
      row: {
        id,
        name: sp.name,
        quoteCount: quotes.length,
        totalChars,
        avgChars: round1(totalChars / quotes.length),
        punctPerK: {
          question: round1((qMarks / safeChars) * 1000),
          exclamation: round1((eMarks / safeChars) * 1000),
          ellipsis: round1((ellipses / safeChars) * 1000),
        },
        topPhrases: top12.slice(0, 5),
      },
    })
  }

  qualified.sort((a, b) => b.row.quoteCount - a.row.quoteCount || a.name.localeCompare(b.name))

  const rows: VoiceprintCharacterRow[] = qualified.map(cur => {
    const mySet = new Set(cur.top12.map(p => p.phrase))
    const overlaps: VoiceprintOverlap[] = []
    for (const other of qualified) {
      if (other.id === cur.id) continue
      const shared = other.top12.map(p => p.phrase).filter(p => mySet.has(p))
      if (shared.length > 0) {
        overlaps.push({ otherId: other.id, otherName: other.name, sharedPhrases: shared })
      }
    }
    overlaps.sort((a, b) => b.sharedPhrases.length - a.sharedPhrases.length)
    return { ...cur.row, overlaps }
  })

  return {
    totalQuotes,
    assignedQuotes,
    unassignedQuotes,
    minQuotes,
    rows,
  }
}
