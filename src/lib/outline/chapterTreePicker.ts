import type { CardRecord, Chapter, TableRow, Volume } from '@/lib/types'

export interface TreeItem {
  id: string
  label: string
  subLabel?: string
  searchText: string
}

export interface TreeGroup {
  id: string
  label: string
  items: TreeItem[]
}

export type FlatTreeRow =
  | { kind: 'group'; groupId: string; label: string; count: number; itemIds: string[] }
  | { kind: 'item'; groupId: string; item: TreeItem }

const CN_DIGIT: Record<string, number> = {
  零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9,
}

function parseChineseInt(raw: string): number | null {
  const s = raw.trim()
  if (!s) return null
  if (/^\d+$/.test(s)) return Number(s)
  let total = 0
  let section = 0
  let num = 0
  for (const ch of s) {
    if (ch in CN_DIGIT) {
      num = CN_DIGIT[ch]
    } else if (ch === '十') {
      section += (num || 1) * 10
      num = 0
    } else if (ch === '百') {
      section += (num || 1) * 100
      num = 0
    } else if (ch === '千') {
      section += (num || 1) * 1000
      num = 0
    } else if (ch === '万') {
      section = (section + num) * 10000
      total += section
      section = 0
      num = 0
    } else {
      return null
    }
  }
  const res = total + section + num
  return res > 0 ? res : null
}

/** 从「第12章」「第十二章」「12」等字符串中提取章号；提不到返回 null。 */
export function extractChapterNumber(text: string): number | null {
  const s = String(text || '').trim()
  if (!s) return null
  const m = s.match(/第\s*([0-9零〇一二两三四五六七八九十百千万]+)\s*[章回节话]/i)
  if (m) return parseChineseInt(m[1])
  const lead = s.match(/^(\d{1,5})(?:\s|$|\.|、|：|:)/)
  if (lead) return Number(lead[1])
  return null
}

/** 排序后的全局章节序号列表（1-based），用于推导章号与卷的对应关系 */
export function buildChapterNoLookup(volumes: readonly Volume[], chapters: readonly Chapter[]) {
  const volOrder = new Map(volumes.map((v, i) => [v.id, v.order ?? i]))
  const sorted = [...chapters].sort((a, b) => {
    const va = volOrder.get(a.volumeId ?? '') ?? Number.MAX_SAFE_INTEGER
    const vb = volOrder.get(b.volumeId ?? '') ?? Number.MAX_SAFE_INTEGER
    if (va !== vb) return va - vb
    return a.order - b.order
  })
  const chapterById = new Map<string, Chapter>()
  const chapterByNo = new Map<number, Chapter[]>()
  sorted.forEach((ch, idx) => {
    const no = idx + 1
    chapterById.set(ch.id, ch)
    const arr = chapterByNo.get(no) ?? []
    arr.push(ch)
    chapterByNo.set(no, arr)
  })
  return { sorted, chapterById, chapterByNo }
}

/** #15 情节推演用：将章节总表台账行按所属卷分组（`tabId = chapter-vol-<volumeId>`）。 */
export function buildLedgerTreeGroups(rows: readonly TableRow[], volumes: readonly Volume[]): TreeGroup[] {
  const sortedVols = [...volumes].sort((a, b) => a.order - b.order)
  const byVol = new Map<string, TreeItem[]>()
  for (const v of sortedVols) byVol.set(v.id, [])
  const ungrouped: TreeItem[] = []

  for (const row of rows) {
    const tabId = String(row.tabId || '')
    const volId = tabId.startsWith('chapter-vol-') ? tabId.slice('chapter-vol-'.length) : ''
    const chNo = String(row.data['章节号'] || '').trim()
    const chTitle = String(row.data['章节标题'] || '').trim() || '（未命名）'
    const item: TreeItem = {
      id: row.id,
      label: chNo ? `${chNo} ${chTitle}` : chTitle,
      subLabel: String(row.data['一句话事件'] || '').trim() || undefined,
      searchText: `${chNo} ${chTitle} ${row.data['一句话事件'] || ''}`.toLocaleLowerCase(),
    }
    const bucket = volId ? byVol.get(volId) : undefined
    if (bucket) bucket.push(item)
    else ungrouped.push(item)
  }

  const out: TreeGroup[] = []
  for (const v of sortedVols) {
    const items = byVol.get(v.id) ?? []
    if (items.length > 0) out.push({ id: v.id, label: v.title || '未命名卷', items })
  }
  if (ungrouped.length > 0) out.push({ id: '__ungrouped__', label: '未归卷', items: ungrouped })
  return out
}

/**
 * #4 细纲选择器用：细纲卡本身无 `volumeId`，优先按已绑定章所属卷归类，
 * 其次按提取的章号归入对应卷；无法归卷统一入「未归卷」。
 */
export function buildOutlineTreeGroups(
  outlineCards: readonly CardRecord[],
  volumes: readonly Volume[],
  chapters: readonly Chapter[],
  boundByOutlineId: Record<string, string> = {},
): TreeGroup[] {
  const sortedVols = [...volumes].sort((a, b) => a.order - b.order)
  const { chapterById, chapterByNo } = buildChapterNoLookup(sortedVols, chapters)
  const byVol = new Map<string, TreeItem[]>()
  for (const v of sortedVols) byVol.set(v.id, [])
  const ungrouped: TreeItem[] = []

  const sortedCards = [...outlineCards].sort((a, b) => a.order - b.order)
  for (const card of sortedCards) {
    let volId = ''
    const boundChId = boundByOutlineId[card.id]
    if (boundChId) volId = chapterById.get(boundChId)?.volumeId ?? ''
    if (!volId) {
      const no = extractChapterNumber(card.name) ?? extractChapterNumber(Object.values(card.data).find(Boolean) ?? '')
      if (no !== null) {
        const matches = chapterByNo.get(no) ?? []
        if (matches.length === 1) volId = matches[0].volumeId ?? ''
      }
    }
    const eventSummary = Object.entries(card.data)
      .find(([k, v]) => /事件|概要/.test(k) && v.trim())?.[1]?.trim()
    const item: TreeItem = {
      id: card.id,
      label: card.name || '（未命名细纲）',
      subLabel: eventSummary,
      searchText: `${card.name} ${eventSummary ?? ''}`.toLocaleLowerCase(),
    }
    const bucket = volId ? byVol.get(volId) : undefined
    if (bucket) bucket.push(item)
    else ungrouped.push(item)
  }

  const out: TreeGroup[] = []
  for (const v of sortedVols) {
    const items = byVol.get(v.id) ?? []
    if (items.length > 0) out.push({ id: v.id, label: v.title || '未命名卷', items })
  }
  if (ungrouped.length > 0) out.push({ id: '__ungrouped__', label: '未归卷 / 待匹配', items: ungrouped })
  return out
}

/** 关键词筛选：命中卷名保留整卷，否则仅保留匹配条目。 */
export function filterTreeGroups(groups: readonly TreeGroup[], query: string): TreeGroup[] {
  const needle = query.trim().toLocaleLowerCase()
  if (!needle) return [...groups]
  const out: TreeGroup[] = []
  for (const g of groups) {
    if (g.label.toLocaleLowerCase().includes(needle)) {
      out.push(g)
      continue
    }
    const matched = g.items.filter(it => it.searchText.includes(needle) || it.label.toLocaleLowerCase().includes(needle))
    if (matched.length > 0) out.push({ ...g, items: matched })
  }
  return out
}

/** 拍平分组为虚拟滚动行（搜索时强制全部展开以便直接看到命中结果）。 */
export function flattenTreeGroups(
  groups: readonly TreeGroup[],
  collapsed: ReadonlySet<string>,
  forceExpand = false,
): FlatTreeRow[] {
  const rows: FlatTreeRow[] = []
  for (const g of groups) {
    rows.push({
      kind: 'group',
      groupId: g.id,
      label: g.label,
      count: g.items.length,
      itemIds: g.items.map(x => x.id),
    })
    if (forceExpand || !collapsed.has(g.id)) {
      for (const item of g.items) rows.push({ kind: 'item', groupId: g.id, item })
    }
  }
  return rows
}

/** #3 零风险预选：仅当 chapterNo > 0 且恰好唯一一张细纲卡匹配该章号时返回；绝不按同名猜。 */
export function suggestOutlineForChapter(
  chapterNo: number,
  outlineCards: readonly CardRecord[],
): CardRecord | null {
  if (!Number.isInteger(chapterNo) || chapterNo <= 0) return null
  const matches = outlineCards.filter(c => extractChapterNumber(c.name) === chapterNo)
  return matches.length === 1 ? matches[0] : null
}

export interface BatchOutlinePlanRow {
  chapterId: string
  chapterNo: number
  chapterTitle: string
  status: 'ready' | 'already-bound' | 'ambiguous' | 'unmatched'
  outlineId?: string
  outlineName?: string
  candidateNames?: string[]
}

/** #3 按章号批量补绑预览：仅唯一章号匹配标为 ready；已绑定、重号冲突、无匹配均明确标出。 */
export function planBatchOutlineBindings(
  chapters: readonly Chapter[],
  volumes: readonly Volume[],
  outlineCards: readonly CardRecord[],
  existingByChapter: Record<string, string | undefined>,
): BatchOutlinePlanRow[] {
  const { sorted } = buildChapterNoLookup(volumes, chapters)
  const byNo = new Map<number, CardRecord[]>()
  for (const c of outlineCards) {
    const no = extractChapterNumber(c.name)
    if (no === null) continue
    const arr = byNo.get(no) ?? []
    arr.push(c)
    byNo.set(no, arr)
  }

  return sorted.map((ch, idx) => {
    const no = idx + 1
    const existingId = existingByChapter[ch.id]
    if (existingId) {
      const bound = outlineCards.find(c => c.id === existingId)
      return {
        chapterId: ch.id, chapterNo: no, chapterTitle: ch.title,
        status: 'already-bound', outlineId: existingId, outlineName: bound?.name ?? existingId,
      }
    }
    const candidates = byNo.get(no) ?? []
    if (candidates.length === 1) {
      return {
        chapterId: ch.id, chapterNo: no, chapterTitle: ch.title,
        status: 'ready', outlineId: candidates[0].id, outlineName: candidates[0].name,
      }
    }
    if (candidates.length > 1) {
      return {
        chapterId: ch.id, chapterNo: no, chapterTitle: ch.title,
        status: 'ambiguous', candidateNames: candidates.map(c => c.name),
      }
    }
    return { chapterId: ch.id, chapterNo: no, chapterTitle: ch.title, status: 'unmatched' }
  })
}
