/**
 * 创意写作 · 规划侧（从 `aiWorkflow.ts` 拆出的，2026-11-28 · 3.8.0 拆分收尾）。
 *
 * 项目现状探针、材料装配、分卷/细纲落库与细纲读取 —— 都是「读库 → 组材料 → 写库」的
 * 规划阶段实现，与正文连写（runAutoContinue）无关。
 *
 * 🔴 章号与卷归属由系统算：模型返回的章号一律忽略；每卷章号范围走 `fillChapterRanges`。
 * 🔴 `commitOutline` 写库只发生在闸门通过之后；同名卡跳过，已有章不会被覆盖。
 */
import * as db from '@/lib/db'
import { buildProjectContext } from '@/lib/ai/aiContext'
import { readExcludeUnusedIdeas } from '@/lib/ai/ideasContextPref'
import { writerBudgetFor } from '@/lib/ai/aiWriterBudget'
import {
  VOLUME_OUTLINE_TAB_ID, chapterNoOf, isVolumeOutlineComplete, outlineCardName,
  outlineEventKey, parseChapterRange, isPlaceholderText, volumeBoundTextsOf, volumeRangeKey,
} from '@/lib/outline/outlineCard'
import { uid } from '@/lib/app/id'
import { sortChapters } from '@/lib/outline/chapterSeq'
import { nextVolumeOrder } from '@/lib/outline/freeVolume'
import type { Volume } from '@/lib/types'
import type { OutlineResult, OutlineVolume } from '@/lib/ai/aiTasks'
import { resolveSlot } from '@/lib/flow/fieldMap'

export interface CreativeProjectProbe {
  /** 库里有没有大纲（分卷大纲卡或章节细纲卡任一） */
  hasOutline: boolean
  /** 已有分卷大纲卡数（＝已排了几卷） */
  volumeCardCount: number
  /** 已有细纲卡数 */
  outlineCardCount: number
  /** 已有细纲的**最大章号**（没有则 0）—— 续排起点 ＝ 它 + 1 */
  maxOutlineNo: number
  /** 已有正文章数 */
  chapterCount: number
  /** 正文最后一章的标题 */
  lastChapterTitle: string
  /**
   * 已有卷大纲卡的**章号边界候选**（按卡的 order 排好序）—— 缺口检测用。
   *
   * 🔴 面板与编排器共用它 + `maxOutlineNo` + 「每卷章数」去算 `detectVolumeGap`：
   *    两处各算一遍必然漂移（界面说"缺 9 章"、实际排 10 章），所以口径只留一个来源。
   */
  volumeBounds: { name: string; texts: string[] }[]
}

/** 读一眼当前项目的大纲 / 正文现状（面板状态行与起点判定共用同一份口径） */
export async function probeCreativeProject(): Promise<CreativeProjectProbe> {
  const [volCards, chCards, chs, vols] = await Promise.all([
    db.getCardRecords(VOLUME_OUTLINE_TAB_ID).catch(() => []),
    db.getCardRecords('chapter-outline').catch(() => []),
    db.getAllChapters().catch(() => []),
    db.getAllVolumes().catch(() => []),
  ])
  const maxOutlineNo = chCards.reduce((mx, c) => Math.max(mx, chapterNoOf(c.name)), 0)
  const last = sortChapters(vols, chs).slice(-1)[0]
  return {
    hasOutline: volCards.length > 0 || chCards.length > 0,
    volumeCardCount: volCards.length,
    outlineCardCount: chCards.length,
    maxOutlineNo,
    chapterCount: chs.length,
    lastChapterTitle: last?.title ?? '',
    // 按 order 排序：`detectVolumeGap` 是"找到第一个没排满的卷"，卷序错了就会去补错卷
    volumeBounds: [...volCards]
      .sort((a, b) => a.order - b.order)
      .map(c => ({ name: c.name, texts: volumeBoundTextsOf(c) })),
  }
}

/** 读卷大纲卡里的某个语义字段（落点现查 schema；这张表没有该字段时返回空串） */
function volFieldOf(card: { data: Record<string, string> }, fieldName: string): string {
  const key = resolveSlot(VOLUME_OUTLINE_TAB_ID, fieldName)
  return key ? (card.data[key] ?? '') : ''
}

/**
 * 该卷的卷大纲是不是"只有骨架" —— 决定缺口补齐时要不要**顺带把它补全**。
 *
 * 老大 2026-09-20 口径：卷大纲完整就只按它排细纲；不完整就在补细纲的同时把卷大纲补上。
 * ⚠️ 找不到同名卡时返回 `true`（当成需要补）：卡片缺失说明这一卷确实没规划好。
 */
export async function volumeOutlineNeedsFill(title: string): Promise<boolean> {
  const cards = await db.getCardRecords(VOLUME_OUTLINE_TAB_ID).catch(() => [])
  const card = cards.find(c => c.name.trim() === title.trim())
  return card ? !isVolumeOutlineComplete(card) : true
}

/**
 * 把一条卷大纲摊成 `语义槽位名 → 值` —— 供 `commitOutline` 按槽位现查真实键后落库。
 *
 * 🔴 刻意**不含「卷名」**（改它等于改卡名，会把卡与卷记录的联系切断）
 *    与「本卷章数预估」（那是作者手写的自由文本，不属于"骨架补齐"的范围）。
 */
export function volumeFieldsOf(v: OutlineVolume): Record<string, string> {
  return {
    '本卷一句话定位': v.positioning, '主角境界区间': v.stage, '舞台范围': v.scope,
    '本卷开头（卷首状态）': v.opening, '第一大高潮': v.climax1, '卷中转折': v.turn,
    '卷末高潮': v.climax2, '本卷结尾（卷末状态）': v.ending,
    '事件链（起→承→转→合）': v.events, '支线事件': v.subplots,
  }
}

/** 「已有细纲」里一章的第一行事件（做全书脉络用；取不到由调用方兜底） */
function eventLineOf(text: string): string {
  const line = (text || '').split('\n').find(l => l.startsWith('事件：'))
  return line ? line.slice(3).trim() : ''
}

/**
 * 组装「大纲规划」的资料。
 *
 * 🔴 **接续时必须让模型看见全貌，而不只是尾巴**：排第 3 卷要接住前两卷的卷末钩子、
 *    前 40 章埋下的伏笔。原先只递"最后 6 章细纲"，模型只能顺着最近的语气往下编，
 *    更早的线一律接不上（2026-09-20 修）。现在分三层给：
 *      ① 已有分卷大纲（全部，含章号范围）—— 看卷级走向与卷末钩子；
 *      ② 已有细纲的**全书脉络**（每章一行：章号 + 一句话事件）＋ **尾部 10 章完整字段**
 *         —— 前者回答"故事讲到哪了"，后者回答"接着要模仿的写法与最近状态"；
 *      ③ 正文进度 ＋ 设定资料与全书总纲。
 *
 * @param task 末段的任务陈述（从零 / 接续两种措辞由调用方给）
 */
export async function buildPlanMaterial(probe: CreativeProjectProbe, task: string): Promise<string> {
  const parts: string[] = []

  // ① 已有分卷大纲（全部：卷数本来就不多，而"上一卷留了什么钩子"必须看见）
  const volCards = await db.getCardRecords(VOLUME_OUTLINE_TAB_ID).catch(() => [])
  if (volCards.length) {
    const rangeKey = volumeRangeKey()
    const lines = volCards.map((c, i) => {
      const range = rangeKey ? (c.data[rangeKey] ?? '').trim() : ''
      const bits = [
        volFieldOf(c, '本卷一句话定位'),
        volFieldOf(c, '本卷结尾（卷末状态）'),
        volFieldOf(c, '事件链（起→承→转→合）'),
      ].filter(Boolean)
      return `第${i + 1}卷《${c.name}》${range ? `（${range}）` : ''}：${bits.join(' ｜ ')}`
    })
    parts.push(`【已有分卷大纲（${volCards.length} 卷）】\n${lines.join('\n')}`)
  }

  // ② 已有细纲：全书脉络（每章一行）+ 尾部 10 章完整字段
  const outlines = await loadChapterOutlines()
  const nos = [...outlines.keys()].sort((a, b) => a - b)
  const TAIL = 10
  const tailNos = new Set(nos.slice(-TAIL))
  const headNos = nos.filter(n => !tailNos.has(n))
  if (headNos.length) {
    const brief = headNos
      .map(no => `第${no}章：${eventLineOf(outlines.get(no) ?? '') || '（无事件摘要）'}`)
      .join('\n')
    parts.push(`【已有细纲 · 前 ${headNos.length} 章脉络（每章一行，把握全书走向）】\n${brief}`)
  }
  if (tailNos.size) {
    const tail = [...tailNos]
      .sort((a, b) => a - b)
      .map(no => `第${no}章\n${outlines.get(no)}`)
      .join('\n\n')
    parts.push(`【已有细纲 · 最近 ${tailNos.size} 章（完整字段，供接续与模仿写法）】\n${tail}`)
  }

  // ③ 正文进度（只报"写到哪"，不贴正文 —— 正文内容属于正文生成阶段的事）
  parts.push(
    `【正文进度】已写 ${probe.chapterCount} 章` +
    (probe.lastChapterTitle ? `，最新一章是《${probe.lastChapterTitle}》` : '（还没有正文）'),
  )

  // ④ 设定资料与全书总纲
  const digest = await buildProjectContext({
    budget: await writerBudgetFor('outline-generate'),
    // 4.0 · D-3：作者在入口显式勾选「本次不带未用灵感素材」时，仅过滤 ideas 表里 状态=未用 的行
    ...(readExcludeUnusedIdeas() ? { excludeUnusedIdeas: true } : {}),
  })
    .then(r => r.text)
    .catch(() => '')
  parts.push(`【设定资料与全书总纲】\n${digest || '（无）'}`)

  // ⑤ 本次任务
  parts.push(`【本次任务】${task}`)
  return parts.join('\n\n')
}

/**
 * 建「章号 → 卷记录 id」的查询 —— 长篇正文按大纲**切卷**用。
 *
 * 🔴 为什么必须查这一层：`createChapterAfter` 默认把新章塞进**锚点所在的卷**，
 *    于是大纲排了卷一（第1-20章）与卷二（第21-40章），写到第 21 章时它仍留在卷一，
 *    卷归属与大纲对不上（2026-09-20 修）。
 *
 * 依据是分卷大纲卡的**「本卷章号范围」**（排纲时由系统写入）。读不到那一列、
 * 或某卷没填范围的老项目，返回的查询对任何章号都答 `undefined` ——
 * 此时静默退回旧行为，**不做任何猜测**（猜错就是整卷正文错位）。
 */
export async function buildChapterVolumeIndex(): Promise<(no: number) => string | undefined> {
  const key = volumeRangeKey()
  if (!key) return () => undefined
  const [cards, vols] = await Promise.all([
    db.getCardRecords(VOLUME_OUTLINE_TAB_ID).catch(() => []),
    db.getAllVolumes().catch(() => []),
  ])
  const ranges = cards
    .map(c => {
      const r = parseChapterRange(c.data[key] ?? '')
      // 卡名 ＝ 卷名（`commitOutline` 就是这么写的）→ 按同名去卷记录里找它对应的 id
      const vol = r ? vols.find(v => v.title.trim() === c.name.trim()) : undefined
      return r && vol ? { volId: vol.id, from: r.from, to: r.to } : null
    })
    .filter((x): x is { volId: string; from: number; to: number } => !!x)
    .sort((a, b) => a.from - b.from)
  if (!ranges.length) return () => undefined
  return (no: number) => ranges.find(r => no >= r.from && no <= r.to)?.volId
}

/** 按「语义字段名 → 值」构造卡片数据（落点由 schema 现查，schema 改了字段归属也不会失配） */
function cardDataOf(tabId: string, pairs: [string, string][]): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [field, value] of pairs) {
    if (!value) continue
    const key = resolveSlot(tabId, field)
    if (key) out[key] = value
  }
  return out
}

export interface OutlineCommitOutcome {
  volumesCreated: number
  volumeCardsCreated: number
  chapterCardsCreated: number
  /**
   * 回填了「本卷章号范围」的卷数（缺口补齐专用，2026-09-20）。
   *
   * 🔴 只在那一卷原本**没有范围**时才写：正文按大纲切卷的唯一依据就是这一列，
   *    而老数据（如示范项目）的范围只写在「本卷章数预估」的自由文本里 —— 不回填就切不了卷。
   */
  volumeRangesFilled: number
  /**
   * 补全了卷级字段的**处数**（缺口补齐 + 该卷大纲原本只有骨架时）。
   * 🔴 只写「空 / 占位（（待写）之类）」的字段 —— 作者已写实的内容一个字不动。
   */
  volumeFieldsFilled: number
  failed: string[]
}

/**
 * 大纲落库：建卷（同名不重建）+ 分卷大纲卡（一卡一卷）+ 章节细纲卡（一卡一章）。
 * 全是"新增"，**不覆盖已有**（同名则跳过，由作者自己决定要不要改）。
 */
export async function commitOutline(
  result: OutlineResult,
  opts: {
    signal?: AbortSignal
    /**
     * 回填 / 补全卷大纲卡（缺口补齐用，2026-09-20）—— **只写空或占位字段**。
     * 卷名必须与已有卡**完全一致**，找不到同名卡就跳过（绝不新建）。
     */
    volumeFills?: { title: string; range?: string; fields?: Record<string, string> }[]
  } = {},
): Promise<OutlineCommitOutcome> {
  const out: OutlineCommitOutcome = {
    volumesCreated: 0, volumeCardsCreated: 0, chapterCardsCreated: 0,
    volumeRangesFilled: 0, volumeFieldsFilled: 0, failed: [],
  }
  const pid = db.getCurrentProjectId()

  // ① 建卷
  const existingVols = await db.getAllVolumes().catch(() => [] as Volume[])
  // 🔴 起始 order 只数真卷：自由卷 order 是哨兵值（恒排最前），拿 existingVols.length 当基准会盖过它
  let volOrder = nextVolumeOrder(existingVols)
  for (const v of result.volumes) {
    if (opts.signal?.aborted) break
    if (existingVols.some(x => x.title.trim() === v.title.trim())) continue
    const vol: Volume = {
      id: uid(), projectId: pid, order: volOrder++,
      title: v.title, description: v.positioning || '', createdAt: Date.now(),
    }
    try { await db.saveVolume(vol); out.volumesCreated++ }
    catch { out.failed.push(`卷：${v.title}`) }
  }

  // ② 分卷大纲卡
  const volCards = await db.getCardRecords('volume-outline').catch(() => [])
  const hasVolCard = new Set(volCards.map(c => c.name.trim()))
  for (const v of result.volumes) {
    if (opts.signal?.aborted) break
    if (hasVolCard.has(v.title.trim())) continue
    const data = cardDataOf('volume-outline', [
      ['卷名', v.title], ['本卷一句话定位', v.positioning], ['主角境界区间', v.stage],
      ['舞台范围', v.scope], ['本卷开头（卷首状态）', v.opening], ['第一大高潮', v.climax1],
      ['卷中转折', v.turn], ['卷末高潮', v.climax2], ['本卷结尾（卷末状态）', v.ending],
      ['事件链（起→承→转→合）', v.events], ['支线事件', v.subplots],
      // 🔴 章号范围由系统算好填进来（见 `fillChapterRanges`）——
      //    它是「正文按大纲切卷」的唯一依据，不要让它空着落库。
      ['本卷章号范围', v.chapterRange],
    ])
    try {
      await db.saveCardRecord({
        id: uid(), projectId: pid, tabId: 'volume-outline', name: v.title, data,
        order: volCards.length + out.volumeCardsCreated,
      })
      out.volumeCardsCreated++
    } catch { out.failed.push(`大纲：${v.title}`) }
  }

  // ②.5 回填 / 补全卷大纲卡（缺口补齐专用，2026-09-20）
  //   🔴 两条铁律：
  //     ① 「本卷章号范围」只在原本**为空 / 占位**时写 —— 作者手填过的范围是他的判断，
  //        覆盖它等于篡改他的规划。而这一列是正文按大纲切卷的**唯一依据**：
  //        老数据（如示范项目）的卷卡没有它（范围只写在「本卷章数预估」的自由文本里），
  //        不回填这一批正文就切不了卷。
  //     ② 卷级字段**只填空 / 占位**（「（待写）」之类）—— 骨架补齐不等于重写，
  //        作者已写实的内容一个字不动（老大 2026-09-20 口径）。
  //   ⚠️ 卷名必须精确匹配已有卡：模型写错卷名时宁可跳过，也绝不能凭空建出一张新卡。
  const rangeKey = volumeRangeKey()
  if (opts.volumeFills?.length) {
    for (const vf of opts.volumeFills) {
      if (opts.signal?.aborted) break
      const card = volCards.find(c => c.name.trim() === vf.title.trim())
      if (!card) continue
      const patch: Record<string, string> = {}
      if (rangeKey && vf.range && isPlaceholderText(card.data[rangeKey] ?? '')) patch[rangeKey] = vf.range
      for (const [slot, value] of Object.entries(vf.fields ?? {})) {
        if (!value.trim()) continue
        const key = resolveSlot('volume-outline', slot)
        if (!key || !isPlaceholderText(card.data[key] ?? '')) continue
        patch[key] = value
      }
      if (!Object.keys(patch).length) continue
      try {
        await db.saveCardRecord({ ...card, data: { ...card.data, ...patch } })
        if (rangeKey && patch[rangeKey]) out.volumeRangesFilled++
        out.volumeFieldsFilled += Object.keys(patch).length - (rangeKey && patch[rangeKey] ? 1 : 0)
      } catch { out.failed.push(`卷大纲：${vf.title}`) }
    }
  }

  // ③ 章节细纲卡
  const chCards = await db.getCardRecords('chapter-outline').catch(() => [])
  const hasChName = new Set(chCards.map(c => c.name.trim()))
  for (const c of result.chapters) {
    if (opts.signal?.aborted) break
    const fullName = outlineCardName(c.no, c.title)
    if (hasChName.has(fullName)) continue
    const data = cardDataOf('chapter-outline', [
      ['章节号/标题', fullName], ['本章一句话事件', c.event], ['本章功能', c.fn],
      ['出场人物', c.cast], ['章末钩子', c.hook],
      ['场景1', c.scenes[0] ?? ''], ['场景2', c.scenes[1] ?? ''], ['场景3', c.scenes[2] ?? ''],
    ])
    try {
      await db.saveCardRecord({
        id: uid(), projectId: pid, tabId: 'chapter-outline', name: fullName, data, order: c.no - 1,
      })
      out.chapterCardsCreated++
    } catch { out.failed.push(`细纲：${fullName}`) }
  }

  return out
}

/** 读《章节细纲》卡 → `章号 → 细纲文本`，供 `runAutoContinue` 的 `outlineFor` 注入 */
export async function loadChapterOutlines(): Promise<Map<number, string>> {
  const map = new Map<number, string>()
  const cards = await db.getCardRecords('chapter-outline').catch(() => [])
  const evKey = outlineEventKey()
  const hookKey = resolveSlot('chapter-outline', '章末钩子')
  const fnKey = resolveSlot('chapter-outline', '本章功能')
  const sceneKeys = [1, 2, 3]
    .map(i => resolveSlot('chapter-outline', `场景${i}`))
    .filter((k): k is string => !!k)
  for (const c of cards) {
    const no = chapterNoOf(c.name)
    if (!no) continue
    const lines = [
      evKey && c.data[evKey] ? `事件：${c.data[evKey]}` : '',
      fnKey && c.data[fnKey] ? `功能：${c.data[fnKey]}` : '',
      ...sceneKeys.map((k, i) => (c.data[k] ? `场景${i + 1}：${c.data[k]}` : '')),
      hookKey && c.data[hookKey] ? `章末钩子：${c.data[hookKey]}` : '',
    ].filter(Boolean)
    if (lines.length) map.set(no, lines.join('\n'))
  }
  return map
}

/**
 * 续跑信息 —— 中止时交回界面，界面原样存住；下次点「继续」把它传回 `resume` 即可接着写。
 *
 * 🔴 创意写作的断点粒度是**章**：连写 10 章写到第 4 章中止，续跑就只补剩下的 6 章，
 *    已写好的 4 章一个字都不动（它们已经落库，重跑不但白花钱还会重复建章）。
 */
