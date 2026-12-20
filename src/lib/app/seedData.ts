// ============ 示范项目种子数据（陈渊 · 苍澜大陆 · 青岚宗） ============
import * as db from '@/lib/db'
import type { Volume, Chapter, ChapterStatus, TableRow, CardRecord, AiModeTag, AiTextSpan } from '@/lib/types'
import { AI_ORIGIN_KEY } from '@/lib/ai/aiOrigin'
import { TABS } from '@/lib/schema'
import { uid } from '@/lib/app/id'
import { countWords } from '@/lib/editor/textStats'
import { todayKey } from '@/lib/app/date'
import { settleSeedRank, withRankSuppressed } from '@/lib/community/rankLedger'

let vol3CharOverrides: Record<string, Record<string, string>> = {}

type InstitutionSeedRow = [string, string, Record<string, string>, boolean]

interface SeedBaseJson {
  OUTLINE_CARDS: Array<[string, string, number, Record<string, string>]>
  CHAR_CARDS: Array<[string, string, number, Record<string, string>, boolean]>
  BASE_CHAPTERS: Array<[number, number, string, string, ChapterStatus]>
  MASTER_EXTRA: Array<Record<string, string>>
  BASE_TABLE_ROWS: Array<[string, Record<string, string>]>
  BASE_TAVERN_SECTIONS: Array<{ title: string; body: string }>
}

interface SeedVol3Json {
  VOL3_FORM_OVERRIDES: Record<string, Record<string, string>>
  VOL3_CHAR_OVERRIDES: Record<string, Record<string, string>>
  VOL3_NEW_NPCS: Array<[string, number, Record<string, string>]>
  VOL3_CH21_OUTLINE_PATCH: Record<string, string>
  VOL3_CHAPTER_OUTLINES: Array<{ name: string; data: Record<string, string> }>
  VOL3_CHAPTER_META: Array<{ title: string; summary: string; once: string; chars: string; plantF: string; recycleF: string; note: string }>
  VOL3_CH21_META_UPDATE: { once: string; chars: string; plantF: string; note: string }
  VOL3_TABLE_ROWS: Array<[string, Record<string, string>]>
  VOL3_MISC_SEED: Array<[string, string]>
  VOL3_PROGRESS_PLAN: Array<[number, number, string, string]>
  VOL3_FEEDBACK_PLAN: Array<[number, string, string, string, string, string, string, string, string, string]>
  VOL3_TAVERN_WORLDS: { brief: string; nowTitle: string; nowBody: string }
  VOL3_TAVERN_OPENING: { title: string; anchorLabel: string; place: string; time: string; present: string[]; desc: string; firstLine: string }
}

interface SeedInstitutionsJson {
  INSTITUTION_SEED: InstitutionSeedRow[]
  GEO_MAP_SEED: Array<[string, string, string, string?, string?]>
  GEO_CELL_SEED: Array<[string, string, [number, number, number, number] | Array<[number, number, number]>]>
  CANVAS_CARD_SEED: Array<[number, 'foreshadow' | 'hook' | 'character' | 'next' | 'beat' | 'idea', string, number, number]>
  CANVAS_CONN_SEED: Array<[number, number]>
}

function fieldKey(tabId: string, fieldName: string): string {
  const tab = TABS.find(t => t.id === tabId)
  if (!tab?.modules) throw new Error(`tab not found: ${tabId}`)
  for (const m of tab.modules) {
    if (m.fields.some(f => f.name === fieldName)) return `${m.name}::${fieldName}`
  }
  throw new Error(`field not found: ${tabId} / ${fieldName}`)
}

/** 表单型页签：每个字段填入 schema 示例值（即 Excel 3.1 的黄色示例行） */
function formByExamples(tabId: string, overrides: Record<string, string> = {}): Record<string, string> {
  const tab = TABS.find(t => t.id === tabId)
  const data: Record<string, string> = {}
  if (!tab?.modules) return data
  for (const m of tab.modules) {
    for (const f of m.fields) data[`${m.name}::${f.name}`] = f.example
  }
  for (const [name, val] of Object.entries(overrides)) data[fieldKey(tabId, name)] = val
  return data
}

/** 4.0.2 示范：为表单页签指定字段写入 AI 来源标识（字段显示名 → 调用模式），只取数据里实际存在的键 */
function withDemoAiOrigin(data: Record<string, string>, marks: Record<string, AiModeTag>): Record<string, string> {
  const map: Record<string, AiModeTag> = {}
  for (const [label, mode] of Object.entries(marks)) {
    const key = Object.keys(data).find(k => k === label || k.endsWith(`::${label}`))
    if (key && !key.startsWith('__')) map[key] = mode
  }
  if (Object.keys(map).length === 0) return data
  return { ...data, [AI_ORIGIN_KEY]: JSON.stringify(map) }
}

/** 4.0.2 示范：按片段定位所在整段，生成正文 AI 片段区间（找不到片段时跳过） */
function spanParagraph(content: string, snippet: string, mode: AiModeTag): AiTextSpan | null {
  const hit = content.indexOf(snippet)
  if (hit < 0) return null
  const start = content.lastIndexOf('\n', hit) + 1
  const next = content.indexOf('\n', hit)
  const end = next < 0 ? content.length : next
  return end > start ? { start, end, mode } : null
}

/**
 * 4.0.2 示范：更多页签的 AI 来源示例（只覆盖一部分行 / 卡片 / 制度条目，便于直观看到标识效果）。
 * 键为「字段显示名」，由 withDemoAiOrigin 按同名或 `模块名::字段名` 后缀匹配实际数据键。
 */
const DEMO_CARD_AI_MARKS: Record<string, Record<string, AiModeTag>> = {
  'volume-outline::第一卷 风起云州': { 本卷一句话定位: 'api', 主角境界区间: 'acp', 卷中转折: 'mcp' },
  'chapter-outline::第1章 废脉': { 本章一句话事件: 'api', 本章功能: 'acp' },
  'chapter-outline::第22章 暗城无灯': { 本章一句话事件: 'api', 本章功能: 'wcp', 场景1: 'acp' },
  'char-main::陈渊': { 外貌特征: 'api', 身份定位: 'acp', 人物状态: 'mcp' },
  'char-secondary::洛清欢': { 外貌特征: 'api', 身份定位: 'wcp' },
  'char-npc::老瞎子': { 身份定位: 'mcp' },
}

const DEMO_TABLE_AI_MARKS: Record<string, Array<Record<string, AiModeTag>>> = {
  foreshadow: [
    { 伏笔内容: 'api', 埋设位置: 'api', 回收前置条件: 'mcp' },
    { 伏笔内容: 'acp', 备注: 'wcp' },
  ],
  geography: [{ 地貌与气候: 'api', 势力归属: 'mcp' }],
  nations: [{ 内部派系与权力斗争: 'acp', 历史沿革: 'wcp' }],
  items: [{ '能力/效果': 'api', 限制与代价: 'acp' }],
  history: [{ '事件经过（真相）': 'mcp', '民间流传版本（vs真相）': 'acp' }],
  terms: [{ '定义（一句话）': 'wcp', 命名备注: 'api' }],
  timeline: [{ 本章关键事件: 'api', 备注: 'acp' }],
  hookpoints: [{ 爽点内容: 'wcp', 章末钩子: 'mcp' }],
  ideas: [{ 内容: 'api' }],
  secrets: [{ 秘密内容: 'acp', 备注: 'wcp' }],
  subplots: [{ 支线目标: 'api', 当前进度: 'mcp' }],
  changelog: [{ 变更内容: 'mcp' }],
}

const DEMO_INSTITUTION_AI_MARKS: Record<string, Record<string, AiModeTag>> = {
  politics: { 政体形式: 'api', 权力结构: 'acp', 决策机制: 'mcp' },
  economy: { 货币体系: 'api', 赋税制度: 'wcp', 经济政策: 'mcp' },
  belief: { 信仰对象: 'api', 核心教义: 'acp', 经典与仪轨: 'wcp' },
  justice: { 法律体系: 'api', 刑罚种类: 'mcp', 量刑原则: 'acp' },
}

function card(tabId: string, name: string, order: number, overrides: Record<string, string> = {}): CardRecord {
  const base = formByExamples(tabId, overrides)
  const vol3 = tabId.startsWith('char-') ? vol3CharOverrides[name] : undefined
  return { id: uid(), projectId: '', tabId, name, data: vol3 ? { ...base, ...vol3 } : base, order }
}

function row(tabId: string, order: number, data: Record<string, string>): TableRow {
  return { id: uid(), projectId: '', tabId, data, order }
}

function rectCells(gx: number, gy: number, w: number, h: number): string {
  const out: string[] = []
  for (let x = gx; x < gx + w; x++) for (let y = gy; y < gy + h; y++) out.push(`${x},${y}`)
  return out.join(';')
}

/** 展开行跨度 `[gy, gxStart, gxEnd]` 为六边形格坐标串 `"gx,gy;..."` */
function rowSpanCells(spans: Array<[number, number, number]>): string {
  const out: string[] = []
  for (const [gy, x0, x1] of spans) {
    for (let gx = x0; gx <= x1; gx++) out.push(`${gx},${gy}`)
  }
  return out.join(';')
}

/** 并发去重（single-flight）：同一时刻只允许有一次示范项目创建在跑（防 StrictMode 双触发 / 连点重复建项）。 */
let demoInflight: Promise<string> | null = null

/** 校验示范正文种子完整性（CH1..CH30），缺失或为空时报错中止，避免重建留下空壳。 */
export function validateDemoSeedContent(contentMap: Record<string, string>, expectedCount = 30): void {
  const missing: string[] = []
  for (let i = 1; i <= expectedCount; i++) {
    const key = `CH${i}`
    const val = contentMap[key]
    if (typeof val !== 'string' || val.trim().length === 0) missing.push(key)
  }
  if (missing.length > 0) {
    throw new Error(`示范项目种子数据不完整（缺失：${missing.slice(0, 6).join('、')}${missing.length > 6 ? ' 等' : ''}），已中止重建，原项目未动。`)
  }
}

export function createDemoProject(): Promise<string> {
  if (!demoInflight) {
    demoInflight = doCreateDemoProject().finally(() => { demoInflight = null })
  }
  return demoInflight
}

async function doCreateDemoProject(): Promise<string> {
  // 纯数据全部拆入 src/data/*.json 按需动态载入，不进主包且让本文件只保留装配逻辑
  const [seedContentMod, seedBaseMod, seedVol3Mod, seedInstMod] = await Promise.all([
    import('@/data/seedContent.json'),
    import('@/data/seedBase.json'),
    import('@/data/seedVol3.json'),
    import('@/data/seedInstitutions.json'),
  ])
  const contentMap = seedContentMod as unknown as Record<string, string>
  const {
    OUTLINE_CARDS, CHAR_CARDS, BASE_CHAPTERS, MASTER_EXTRA, BASE_TABLE_ROWS, BASE_TAVERN_SECTIONS,
  } = seedBaseMod as unknown as SeedBaseJson
  const {
    VOL3_FORM_OVERRIDES, VOL3_CHAR_OVERRIDES, VOL3_NEW_NPCS,
    VOL3_CH21_OUTLINE_PATCH, VOL3_CHAPTER_OUTLINES, VOL3_CHAPTER_META,
    VOL3_CH21_META_UPDATE, VOL3_TABLE_ROWS, VOL3_MISC_SEED,
    VOL3_PROGRESS_PLAN, VOL3_FEEDBACK_PLAN, VOL3_TAVERN_WORLDS, VOL3_TAVERN_OPENING,
  } = seedVol3Mod as unknown as SeedVol3Json
  const {
    INSTITUTION_SEED, GEO_MAP_SEED, GEO_CELL_SEED, CANVAS_CARD_SEED, CANVAS_CONN_SEED,
  } = seedInstMod as unknown as SeedInstitutionsJson

  vol3CharOverrides = VOL3_CHAR_OVERRIDES
  validateDemoSeedContent(contentMap, 30)
  const old = (await db.getAllProjects()).find(x => x.name === '吞天神脉（示范）')
  const prevPid = db.getCurrentProjectId()
  let createdProjectId = ''
  try {
    const p = await db.createProject('吞天神脉（示范）', '东方修真', '废脉？我吞的就是天！', './demo-cover.webp', 'full')
    createdProjectId = p.id
    db.setCurrentProject(p.id)

    // 1) 表单型页签（3.7.5：正式简介留空，首页简介才显示招牌句）
    //    4.0.2 示范：部分字段带 AI 生成来源标识（字段旁徽章 / 页头汇总胶囊 / 手动修改弹确认）
    await db.saveFormData('positioning', withDemoAiOrigin(
      { ...formByExamples('positioning', { 正式简介: '' }), ...VOL3_FORM_OVERRIDES.positioning },
      { 核心卖点: 'api', 差异化亮点: 'api', 目标读者画像: 'acp', 一句话简介: 'wcp' },
    ))
    await db.saveFormData('worldbase', withDemoAiOrigin(formByExamples('worldbase'), {
      世界核心规则: 'api', 当前时代背景: 'acp', 世界终极真相: 'mcp',
    }))
    await db.saveFormData('power', withDemoAiOrigin(
      { ...formByExamples('power'), ...VOL3_FORM_OVERRIDES.power },
      { 力量来源与路线: 'api', 突破条件: 'acp', 体系等级总表: 'mcp' },
    ))
    await db.saveFormData('master', withDemoAiOrigin(
      { ...formByExamples('master'), ...VOL3_FORM_OVERRIDES.master },
      { 主角弧光: 'api', 大结局: 'acp', 主线一句话: 'wcp' },
    ))
    await db.saveFormData('style', withDemoAiOrigin(
      { ...formByExamples('style'), ...VOL3_FORM_OVERRIDES.style },
      { 叙事人称: 'api', 对话风格: 'acp', 禁忌清单: 'mcp' },
    ))

    // 1b) 大纲卡片（分卷大纲 / 章节细纲）
    for (const [tabId, name, order, data] of OUTLINE_CARDS) {
      const merged = tabId === 'chapter-outline' && name === '第21章 剑应碑醒'
        ? { ...data, ...VOL3_CH21_OUTLINE_PATCH }
        : data
      const marks = DEMO_CARD_AI_MARKS[`${tabId}::${name}`]
      await db.saveCardRecord({ id: uid(), projectId: '', tabId, name, order, data: marks ? withDemoAiOrigin(merged, marks) : merged })
    }
    for (let i = 0; i < VOL3_CHAPTER_OUTLINES.length; i++) {
      const co = VOL3_CHAPTER_OUTLINES[i]
      const marks = DEMO_CARD_AI_MARKS[`chapter-outline::${co.name}`]
      await db.saveCardRecord({ id: uid(), projectId: '', tabId: 'chapter-outline', name: co.name, order: 21 + i, data: marks ? withDemoAiOrigin(co.data, marks) : co.data })
    }

    // 2) 角色卡
    const bioCardIds: Record<string, string> = {}
    const charByName: Record<string, CardRecord> = {}
    for (const [tabId, name, order, overrides, recordBio] of CHAR_CARDS) {
      const rec = card(tabId, name, order, overrides)
      const marks = DEMO_CARD_AI_MARKS[`${tabId}::${name}`]
      if (marks) rec.data = withDemoAiOrigin(rec.data, marks)
      charByName[rec.name] = rec
      if (recordBio) bioCardIds[rec.name] = rec.id
      await db.saveCardRecord(rec)
    }
    for (const [nm, ord, ov] of VOL3_NEW_NPCS) {
      await db.saveCardRecord(card('char-npc', nm, ord, ov))
    }

    // 3) 卷章结构与正文
    const now = Date.now()
    const volumes: Volume[] = [
      { id: uid(), projectId: p.id, order: 0, title: '第一卷 风起云州', description: '废脉少年觉醒神体，从杂役到外门第一人（第1–10章）', createdAt: now },
      { id: uid(), projectId: p.id, order: 1, title: '第二卷 剑鸣中州', description: '南荒秘境两番生死，归宗对质受命北上立碑剑冢（第11–20章）', createdAt: now },
      { id: uid(), projectId: p.id, order: 2, title: '第三卷 剑锁中州', description: '黑台刻符醒断碑，望剑城熄灯对峙：闻血反杀枯血、剑破三台入凝罡三重，燃魂焊门后南赴中州（第21–30章）', createdAt: now },
    ]
    for (const v of volumes) await db.saveVolume(v)

    const mkChapter = (volumeId: string, order: number, title: string, content: string, summary: string, status: ChapterStatus): Chapter => ({
      id: uid(), projectId: p.id, volumeId, order, title, content, summary, status,
      wordCount: countWords(content), createdAt: now, updatedAt: now,
    })
    const chs: Chapter[] = [
      ...BASE_CHAPTERS.map(([volIdx, ord, title, summary, status], idx) =>
        mkChapter(volumes[volIdx].id, ord, title, contentMap[`CH${idx + 1}`], summary, status),
      ),
      ...VOL3_CHAPTER_META.map((m, idx) =>
        mkChapter(volumes[2].id, idx + 1, m.title, contentMap[`CH${22 + idx}`], m.summary, '完稿'),
      ),
    ]
    // 4.0.2 示范：部分章节写入正文 AI 片段（编辑器行内 .deco-ai-span，手动改到自动去除）
    const demoChapterAiSpans: Record<number, Array<[string, AiModeTag]>> = {
      0: [['三月初一，青岚山的雾', 'api'], ['高台上每隔片刻就响起执事拉长调子的唱名', 'acp']],
      1: [['陈渊在脑海里发问', 'mcp'], ['不远处悬着那座巴掌高的青铜小塔', 'wcp']],
      2: [['碗口粗的青冈硬柴应声对半裂开', 'wcp']],
      20: [['洛青坐在三十步外的锈地上', 'api']],
    }
    for (const [idx, specs] of Object.entries(demoChapterAiSpans)) {
      const ch = chs[Number(idx)]
      if (!ch) continue
      const spans = specs
        .map(([snippet, mode]) => spanParagraph(ch.content, snippet, mode))
        .filter((s): s is AiTextSpan => s !== null)
      if (spans.length > 0) ch.aiSpans = spans
    }
    await withRankSuppressed(async () => { for (const ch of chs) await db.saveChapter(ch) })
    await settleSeedRank(p.id, chs.map(ch => ch.content))

    // 4) 章节总表联动行（id 用 ch- 前缀）
    const masterRows: Array<[Chapter, Record<string, string>]> = [
      ...MASTER_EXTRA.map((extra, idx): [Chapter, Record<string, string>] => [chs[idx], extra]),
      [chs[20], {
        '章节号': '第21章', '章节标题': '剑应碑醒', '一句话事件': VOL3_CH21_META_UPDATE.once,
        '出场人物': VOL3_CH21_META_UPDATE.chars, '埋设伏笔编号': VOL3_CH21_META_UPDATE.plantF,
        '回收伏笔编号': '', '细纲状态': '已核对', '发布日期': '2026-09-17', '备注': VOL3_CH21_META_UPDATE.note,
      }],
      ...VOL3_CHAPTER_META.map((m, idx): [Chapter, Record<string, string>] => [chs[21 + idx], {
        '章节号': `第${22 + idx}章`, '章节标题': m.title.replace(/^第\d+章\s+/, ''), '一句话事件': m.once,
        '出场人物': m.chars, '埋设伏笔编号': m.plantF, '回收伏笔编号': m.recycleF,
        '细纲状态': '已核对', '发布日期': `2026-09-${18 + idx}`, '备注': m.note,
      }]),
    ]
    let mo = 0
    for (const [ch, extra] of masterRows) {
      await db.saveTableRow({ id: `ch-${ch.id}`, projectId: p.id, tabId: `chapter-vol-${ch.volumeId}`, data: { '字数': String(ch.wordCount), ...extra }, order: mo++ })
    }

    // 5) 各表格型页签示例行
    let order = 0
    const tableRowIdx: Record<string, number> = {}
    for (const [tabId, rawData] of [...BASE_TABLE_ROWS, ...VOL3_TABLE_ROWS]) {
      const idx = tableRowIdx[tabId] ?? 0
      tableRowIdx[tabId] = idx + 1
      const marks = DEMO_TABLE_AI_MARKS[tabId]?.[idx]
      await db.saveTableRow(row(tabId, order++, marks ? withDemoAiOrigin(rawData, marks) : rawData))
    }

    // 5b) 制度四页签（并列结构：saveSubSet + setSubActive）
    const instOrder: Record<string, number> = {}
    for (const [tabId, name, data, active] of INSTITUTION_SEED) {
      const o = instOrder[tabId] ?? 0
      instOrder[tabId] = o + 1
      const marks = o === 0 ? DEMO_INSTITUTION_AI_MARKS[tabId] : undefined
      const rec: CardRecord = { id: uid(), projectId: '', tabId: '', name, data: marks ? withDemoAiOrigin(data, marks) : data, order: o }
      await db.saveSubSet(tabId, rec)
      if (active) await db.setSubActive(tabId, rec.id, true)
    }

    // 5c) 地图与地点格坐标
    for (let idx = 0; idx < GEO_MAP_SEED.length; idx++) {
      const [mapName, kmPerCell, note, linkedPlace = '', parentMap = ''] = GEO_MAP_SEED[idx]
      await db.saveTableRow({
        id: uid(), projectId: p.id, tabId: 'geomaps', order: idx,
        data: {
          '编号': `MAP${String(idx + 1).padStart(4, '0')}`,
          '名称': mapName,
          '每格公里': kmPerCell,
          '说明': note,
          ...(linkedPlace ? { '对应地点': linkedPlace } : {}),
          ...(parentMap ? { '上级地图': parentMap } : {}),
        },
      })
    }
    const geoRows = await db.getTableRows('geography')
    const geoByName = new Map(geoRows.map(r => [r.data['名称'] ?? '', r]))
    for (const [name, mapName, shapeSpec] of GEO_CELL_SEED) {
      const r = geoByName.get(name)
      if (!r) { console.warn(`[seed] 地图涂格：地理风物里没有「${name}」，跳过`); continue }
      const cellsStr = Array.isArray(shapeSpec[0])
        ? rowSpanCells(shapeSpec as Array<[number, number, number]>)
        : rectCells(...(shapeSpec as [number, number, number, number]))
      await db.saveTableRow({ ...r, data: { ...r.data, '所属地图': mapName, '地图格子': cellsStr } })
    }

    // 5d) 情节推演画布快照
    const canvasIdOf = (i: number) => `cv-${i}`
    await db.setSetting('plotCanvas', {
      selected: chs.slice(0, 30).map(c => `ch-${c.id}`),
      cards: CANVAS_CARD_SEED.map(([ch, type, text, x, y], i) => ({
        id: canvasIdOf(i), chapter: `第${ch + 1}章`, type, text, x, y,
      })),
      conns: CANVAS_CONN_SEED.map(([a, b]) => [canvasIdOf(a), canvasIdOf(b)]) as Array<[string, string]>,
    })

    for (const [i, [nm, ct]] of VOL3_MISC_SEED.entries()) {
      const rec = card('misc-settings', nm, i, { '内容': ct })
      if (i === 0) rec.data = withDemoAiOrigin(rec.data, { 内容: 'api' })
      await db.saveCardRecord(rec)
    }

    // 6) 写作进度与码字热力图 + 读者反馈
    let order2 = 0
    for (const [back, words, ch, state] of VOL3_PROGRESS_PLAN) {
      const rowOrder = order2++
      const d = new Date()
      d.setDate(d.getDate() - back)
      const date = todayKey(d)
      const baseData = {
        '日期': date, '章节': ch, '实际字数': String(words), '计划字数': '4000',
        '完成状态': state, '存稿缓冲（章）': '5', '备注': '',
      }
      const data = rowOrder === 0
        ? withDemoAiOrigin(baseData, { 实际字数: 'api', 完成状态: 'mcp' })
        : rowOrder === 1
          ? withDemoAiOrigin(baseData, { 实际字数: 'acp', 计划字数: 'acp' })
          : baseData
      await db.saveTableRow(row('progress', rowOrder, data))
      await db.putDailyStat(date, words)
    }
    order = 0
    for (const [back, period, chase, sub, keep, gripes, dropCh, why, action, follow] of VOL3_FEEDBACK_PLAN) {
      const rowOrder = order++
      const d = new Date()
      d.setDate(d.getDate() - back)
      const baseData = {
        '日期': todayKey(d), '数据周期': period, '追读': chase, '均订': sub, '留存': keep,
        '高频吐槽': gripes, '流失点章节': dropCh, '流失原因分析': why,
        '应对动作': action, '效果跟踪': follow, '备注': '',
      }
      const data = rowOrder === 0
        ? withDemoAiOrigin(baseData, { 高频吐槽: 'api', 流失原因分析: 'acp', 应对动作: 'wcp' })
        : rowOrder === 1
          ? withDemoAiOrigin(baseData, { 应对动作: 'mcp' })
          : baseData
      await db.saveTableRow(row('feedback', rowOrder, data))
    }

    // 7) 历法配置
    await db.setSetting('calendars', [{ name: '灵历', value: 0 }])

    // 8) 酒馆背景设定
    try {
      const { saveWorldSetting } = await import('@/lib/tavern/world')
      await saveWorldSetting({
        brief: VOL3_TAVERN_WORLDS.brief,
        sections: [
          ...BASE_TAVERN_SECTIONS.map(s => ({ id: uid(), title: s.title, body: s.body })),
          { id: uid(), title: VOL3_TAVERN_WORLDS.nowTitle, body: VOL3_TAVERN_WORLDS.nowBody },
        ],
        keywords: [], seed: '', draftedAt: 0, updatedAt: Date.now(),
      })
    } catch (e) { console.warn('[seed] 示范背景设定播种失败：', e) }

    // 9) 酒馆示范推演会话
    let plotSession: import('@/lib/tavern/types').TavernSession | null = null
    try {
      const store = await import('@/lib/tavern/store')
      plotSession = await store.createSession({
        title: VOL3_TAVERN_OPENING.title,
        mode: 'immersive',
        anchorChapterId: chs[29].id,
        anchorChapterLabel: VOL3_TAVERN_OPENING.anchorLabel,
        cast: [
          { cardId: charByName['陈渊'].id, role: 'user', tabId: 'char-main', name: '陈渊' },
          { cardId: charByName['洛清欢'].id, role: 'ai', tabId: 'char-secondary', name: '洛清欢' },
          { cardId: charByName['老瞎子'].id, role: 'ai', tabId: 'char-npc', name: '老瞎子' },
        ],
        scene: {
          place: VOL3_TAVERN_OPENING.place,
          time: VOL3_TAVERN_OPENING.time,
          present: [...VOL3_TAVERN_OPENING.present],
          description: VOL3_TAVERN_OPENING.desc,
        },
        messages: [{
          id: uid(), role: 'user', at: now,
          content: [
            `地点：${VOL3_TAVERN_OPENING.place} · 时间：${VOL3_TAVERN_OPENING.time} · 在场：${VOL3_TAVERN_OPENING.present.join('、')}`,
            '', VOL3_TAVERN_OPENING.desc, '', VOL3_TAVERN_OPENING.firstLine,
          ].join('\n'),
        }],
        model: { providerId: '' },
        params: {},
      })
    } catch (e) { console.warn('[seed] 示范推演会话创建失败：', e) }

    // 10) 示范人物小传
    try {
      const { seedDemoBiographies } = await import('@/lib/settings/charBiographySeed')
      await seedDemoBiographies(bioCardIds, chs.map(c => c.id))
    } catch (e) { console.warn('[seed] 示范人物小传播种失败：', e) }

    // 11) 4.0 示范项目全功能补全（图钉 / 轨迹快照 / 批注 / 节拍 / 参考资料 / 世界包 / 推演报告 / 故事剧本角色卡自由对话 / 跑团局）
    try {
      const { seedDemoExtras } = await import('@/lib/app/seedExtras')
      await seedDemoExtras({ projectId: p.id, chapters: chs, charByName, plotSession, now })
    } catch (e) { console.warn('[seed] 示范项目补全数据播种失败：', e) }

    // 事务化收口：校验新项目章节已完整落盘后才删除旧示范项目；失败则回滚清理半成品并保留原项目
    const writtenChs = await db.getChaptersFor(p.id)
    if (writtenChs.length !== chs.length || writtenChs.some(c => !c.content.trim())) {
      throw new Error('示范项目章节校验未通过，已回滚重建并保留原项目。')
    }
    if (old && old.id !== p.id) await db.deleteProject(old.id)
    db.setCurrentProject(p.id)

    return p.id
  } catch (err) {
    if (createdProjectId) {
      await db.deleteProject(createdProjectId).catch(() => undefined)
    }
    if (old) db.setCurrentProject(old.id)
    else if (prevPid) db.setCurrentProject(prevPid)
    throw new Error(`示范项目重建失败，原项目未动：${err instanceof Error ? err.message : String(err)}`)
  } finally {
    vol3CharOverrides = {}
  }
}
