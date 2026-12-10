// ============ 焦点章 · 轻量实体关系子图（GraphRAG-Lite · 3.9.0 · Phase A2）============
//
// 目标是给"这一章要写的人"配一张**极小的高价值切片**：只取与出场实体强关联的
//   · 关系边（relations）
//   · 未回收伏笔（foreshadow）
//   · 物品持有 / 状态（items）
// 而不是把整张关系表 / 伏笔表倾倒进上下文（那是旧口径，长篇会吃光预算且噪声大）。
//
// 🔴 依赖方向：`ai/entitySubgraph → {db, schema, ai/secrecy, ai/segBudget, settings/aliases,
//    audit/audit, outline/chapterSeq}`。**绝不 import `ai/aiContext`** —— 后者 import 本模块，
//    反过来就成了环。也不做任何模型调用，纯本地确定性扫描。
//
// 🔴 权限（见 3.9.0 规划红线）：
//   · D 级（终结 / 弃用）任何视角都不进；`__` 前缀内部草稿不进；
//   · 角色视角：S 级实体与作者侧未来向资料（伏笔）整段剔除；
//   · `secrets`（知情权限）：角色视角且给了 `knowerName` 时，**该角色不知情的秘密**所涉及的实体
//     一律从子图剔除（宁可不给，也不越权泄露）；
//   · 叙事锚点（`allowChapterIds`）：锚点之后章节的内容 / 状态演变（如引用未来章标题的伏笔）不进。
//
// 🔴 确定性：所有来源按库内 `order` / id 稳定排序，输出逐字可复现（续写快照要能逐字比对）。

import * as db from '@/lib/db'
import { isPrunedForAI, isSecretRow } from '@/lib/ai/secrecy'
import { splitNames } from '@/lib/audit/audit'
import { readAliases } from '@/lib/settings/aliases'
import { segCapOf } from '@/lib/ai/segBudget'
import type { CardRecord, Chapter, TableRow } from '@/lib/types'

const CHAR_TABS = ['char-main', 'char-secondary', 'char-npc'] as const
/** 子图预算占比（不超过总预算 14%，且不少于 1200 字、再受单段上限约束） */
const SUBGRAPH_RATIO = 0.14
const SUBGRAPH_MIN = 1200

export interface EntitySubgraphDeps {
  loadFocusChapter?: (id: string) => Promise<Chapter | undefined>
  loadChapters?: (pid: string) => Promise<Chapter[]>
  loadCards?: (pid: string, tabId: string) => Promise<CardRecord[]>
  loadTableRows?: (pid: string, tabId: string) => Promise<TableRow[]>
  loadLedgerRows?: (pid: string) => Promise<TableRow[]>
}

export interface EntitySubgraphOptions {
  projectId: string
  focusChapterId: string
  /** 上下文总预算（子图按比例 + 单段上限独立封顶） */
  budget: number
  viewMode?: 'character-view' | 'director-view'
  /** 角色视角下的知情者（`secrets` 过滤用） */
  knowerName?: string
  /** 叙事锚点白名单（锚点及之前章节的 id；null = 不裁剪） */
  allowChapterIds?: Set<string> | null
  deps?: EntitySubgraphDeps
}

interface CharInfo {
  name: string
  aliases: string[]
  secret: boolean
}

function clip(s: unknown, n: number): string {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim()
  const arr = Array.from(t)
  return arr.length > n ? arr.slice(0, n).join('') + '…' : t
}

function fieldOf(data: Record<string, string>, key: string): string {
  const v = data?.[key]
  return typeof v === 'string' ? v.trim() : ''
}

/** 加载角色卡并划出「可用实体」与「硬屏蔽实体名」（D 恒屏蔽；S 仅角色视角屏蔽） */
async function loadCharacters(
  pid: string,
  characterView: boolean,
  loadCards: (pid: string, tabId: string) => Promise<CardRecord[]>,
): Promise<{ chars: CharInfo[]; blocked: Set<string> }> {
  const chars: CharInfo[] = []
  const blocked = new Set<string>()
  for (const tabId of CHAR_TABS) {
    let rows: CardRecord[] = []
    try { rows = await loadCards(pid, tabId) } catch { rows = [] }
    for (const row of rows) {
      const name = (row.name ?? '').trim()
      const aliases = readAliases(tabId, row.data).filter(a => a.trim().length >= 2)
      const names = [name, ...aliases].filter(Boolean)
      // D 级（终结 / 弃用）：任何视角都不进
      if (isPrunedForAI(row.data)) { for (const n of names) blocked.add(n); continue }
      // S 级（绝密）：角色视角整条剔除；作者 / 导演视角照常
      if (characterView && isSecretRow(row.data)) { for (const n of names) blocked.add(n); continue }
      const canonical = name || aliases[0]
      if (!canonical) continue
      chars.push({ name: canonical, aliases, secret: isSecretRow(row.data) })
    }
  }
  return { chars, blocked }
}

/** 建立「名字 / 别称 → 规范名」映射（同名以先出现者为准，保证确定） */
function buildAliasMap(chars: CharInfo[]): Map<string, string> {
  const map = new Map<string, string>()
  for (const c of chars) {
    for (const n of [c.name, ...c.aliases]) {
      if (n && !map.has(n)) map.set(n, c.name)
    }
  }
  return map
}

/**
 * 角色视角下「该角色不知情的秘密」所涉及的实体。
 *
 * 🔴 判据：`secrets` 行里知情者**不含** `knowerName` ⇒ 这条秘密该角色不知道；
 *    再把秘密内容里出现的已知实体名收集起来。它们的相关情报一律从子图剔除（保守不泄露）。
 *    自由文本无法精确映射到某条关系边，这里取"实体会话级"的保守口径，宁可不给。
 */
async function collectUnknownEntities(
  pid: string,
  knowerName: string,
  chars: CharInfo[],
  loadTableRows: (pid: string, tabId: string) => Promise<TableRow[]>,
): Promise<Set<string>> {
  const unknown = new Set<string>()
  const knowers = splitNames(knowerName)
  if (knowers.length === 0) return unknown
  let rows: TableRow[] = []
  try { rows = await loadTableRows(pid, 'secrets') } catch { return unknown }
  const allNames = chars.flatMap(c => [c.name, ...c.aliases]).filter(n => n.length >= 2)
  for (const row of rows) {
    if (isPrunedForAI(row.data)) continue
    const knowerField = fieldOf(row.data, '知情者')
    const known = knowers.some(k => knowerField.includes(k))
    if (known) continue
    const secretText = fieldOf(row.data, '秘密内容')
    for (const n of allNames) if (secretText.includes(n)) unknown.add(n)
  }
  return unknown
}

function involvesAny(names: string[], blocked: Set<string>, aliasMap: Map<string, string>): boolean {
  for (const raw of names) {
    if (!raw) continue
    if (blocked.has(raw)) return true
    const canon = aliasMap.get(raw)
    if (canon && blocked.has(canon)) return true
  }
  return false
}

/** 自由文本里是否出现了被屏蔽实体名（伏笔内容是整段文本，只能按子串判） */
function textMentionsAny(text: string, names: Set<string>): boolean {
  for (const n of names) if (n.length >= 2 && text.includes(n)) return true
  return false
}

/**
 * 构造「关联实体图谱」段。**永不抛**，没有可用子图时返回空串。
 * 返回文本已含「出场实体」表头与按预算裁剪的省略说明（真实计入 MaterialManifest）。
 */
export async function buildEntitySubgraphBlock(opts: EntitySubgraphOptions): Promise<string> {
  try {
    return await buildInner(opts)
  } catch {
    return ''
  }
}

async function buildInner(opts: EntitySubgraphOptions): Promise<string> {
  const deps = opts.deps ?? {}
  const loadFocusChapter = deps.loadFocusChapter ?? ((id: string) => db.getChapter(id))
  const loadChapters = deps.loadChapters ?? ((pid: string) => db.getChaptersFor(pid))
  const loadCards = deps.loadCards ?? ((pid: string, tab: string) => db.getCardRecordsFor(pid, tab))
  const loadTableRows = deps.loadTableRows ?? ((pid: string, tab: string) => db.getTableRowsFor(pid, tab))
  const loadLedgerRows = deps.loadLedgerRows ?? ((pid: string) => db.getAllChapterLedgerRowsFor(pid))

  const pid = opts.projectId
  if (!pid || !opts.focusChapterId) return ''
  const focus = await loadFocusChapter(opts.focusChapterId)
  if (!focus) return ''

  const characterView = opts.viewMode === 'character-view'
  const { chars, blocked } = await loadCharacters(pid, characterView, loadCards)
  if (chars.length === 0) return ''
  const aliasMap = buildAliasMap(chars)

  // 角色视角 + 知情者：把「该角色不知情的秘密」涉及实体一并屏蔽
  if (characterView && opts.knowerName) {
    for (const n of await collectUnknownEntities(pid, opts.knowerName, chars, loadTableRows)) blocked.add(n)
  }

  // 出场人物：本章台账「出场人物」列 + 焦点正文里出现的角色
  const focusText = `${focus.title ?? ''}\n${focus.summary ?? ''}\n${focus.content ?? ''}`
  const ledgerNames = new Set<string>()
  try {
    const ledger = await loadLedgerRows(pid)
    const row = ledger.find(r => r.id === `ch-${opts.focusChapterId}`)
    if (row) for (const n of splitNames(row.data?.['出场人物'])) ledgerNames.add(n)
  } catch { /* 台账读失败 → 仅按正文识别 */ }

  const anchors: string[] = []
  for (const c of chars) {
    if (blocked.has(c.name)) continue
    const hit = [c.name, ...c.aliases].some(n =>
      ledgerNames.has(n) || (n.length >= 2 && focusText.includes(n)))
    if (hit) anchors.push(c.name)
  }
  if (anchors.length === 0) return ''
  const anchorSet = new Set(anchors)

  // 锚点白名单：锚点之后章节的标题（用于剔除引用未来章的伏笔）
  let blockedTitles: string[] = []
  if (opts.allowChapterIds) {
    try {
      const all = await loadChapters(pid)
      blockedTitles = all
        .filter(c => !opts.allowChapterIds!.has(c.id))
        .map(c => (c.title ?? '').trim())
        .filter(t => t.length >= 2)
    } catch { blockedTitles = [] }
  }

  // ---- 关系边：直接关联（1 跳）+ 近邻之间（2 跳）----
  const relations = await safeRows(() => loadTableRows(pid, 'relations'))
  const directLines: string[] = []
  const nearLines: string[] = []
  const neighborOf = new Map<string, string>() // 邻接实体的规范名 → 其代表的原始名（用于展示）
  const directKeys = new Set<string>()
  const nearKeys = new Set<string>()
  const canonicalOf = (raw: string) => aliasMap.get(raw) ?? raw

  for (const row of relations) {
    if (isPrunedForAI(row.data)) continue
    const rawA = fieldOf(row.data, '人物A')
    const rawB = fieldOf(row.data, '人物B')
    if (!rawA && !rawB) continue
    if (involvesAny([rawA, rawB], blocked, aliasMap)) continue
    const a = canonicalOf(rawA)
    const b = canonicalOf(rawB)
    const line = relationLine(rawA, rawB, row.data)
    if (!line) continue
    const key = `${a}→${b}:${fieldOf(row.data, '关系类型')}`
    if (anchorSet.has(a) || anchorSet.has(b)) {
      if (!directKeys.has(key)) { directKeys.add(key); directLines.push(line) }
      const other = anchorSet.has(a) ? b : a
      if (other && !anchorSet.has(other) && !blocked.has(other)) neighborOf.set(other, other)
    }
  }
  // 2 跳：两端都在「锚点 ∪ 邻接」集合里、且至少一端是邻接实体（近邻之间的关系）
  const closure = new Set<string>([...anchorSet, ...neighborOf.keys()])
  for (const row of relations) {
    if (isPrunedForAI(row.data)) continue
    const rawA = fieldOf(row.data, '人物A')
    const rawB = fieldOf(row.data, '人物B')
    if (!rawA || !rawB) continue
    if (involvesAny([rawA, rawB], blocked, aliasMap)) continue
    const a = canonicalOf(rawA)
    const b = canonicalOf(rawB)
    const direct = anchorSet.has(a) || anchorSet.has(b)
    if (direct) continue
    if (!closure.has(a) || !closure.has(b)) continue
    if (!neighborOf.has(a) && !neighborOf.has(b)) continue
    const key = `${a}→${b}:${fieldOf(row.data, '关系类型')}`
    if (nearKeys.has(key)) continue
    nearKeys.add(key)
    const line = relationLine(rawA, rawB, row.data)
    if (line) nearLines.push(line)
  }

  // ---- 未回收伏笔（角色视角整段剔除：作者侧未来向资料 = 剧透）----
  const foreshadowLines: string[] = []
  if (!characterView) {
    const foreshadows = await safeRows(() => loadTableRows(pid, 'foreshadow'))
    for (const row of foreshadows) {
      if (isPrunedForAI(row.data)) continue
      if (fieldOf(row.data, '状态') !== '未回收') continue
      const rowText = Object.values(row.data).join('\n')
      if (textMentionsAny(rowText, blocked)) continue
      const mentionsAnchor = anchors.some(a => rowText.includes(a))
      const referencesFocus = (focus.title ?? '').length >= 2 && rowText.includes(focus.title)
      if (!mentionsAnchor && !referencesFocus) continue
      // 锚点白名单：埋设 / 计划回收位置引用了「锚点之后」的章节 ⇒ 剔除（未发生）
      if (blockedTitles.length) {
        const pos = `${fieldOf(row.data, '埋设位置')}\n${fieldOf(row.data, '计划回收位置')}`
        if (blockedTitles.some(t => pos.includes(t))) continue
      }
      const no = fieldOf(row.data, '编号')
      const content = clip(fieldOf(row.data, '伏笔内容'), 80)
      if (!content) continue
      const where = clip(fieldOf(row.data, '计划回收位置'), 40)
      foreshadowLines.push(`${no ? `[${no}] ` : ''}${content}${where ? `（计划回收：${where}）` : ''}`)
    }
  }

  // ---- 物品持有（当前持有者是出场实体）----
  const itemLines: string[] = []
  const items = await safeRows(() => loadTableRows(pid, 'items'))
  for (const row of items) {
    if (isPrunedForAI(row.data)) continue
    if (characterView && isSecretRow(row.data)) continue
    const holderRaw = fieldOf(row.data, '当前持有者')
    if (!holderRaw) continue
    if (involvesAny([holderRaw], blocked, aliasMap)) continue
    const holder = canonicalOf(holderRaw)
    if (!anchorSet.has(holder)) continue
    const name = fieldOf(row.data, '名称')
    if (!name) continue
    const grade = fieldOf(row.data, '品级')
    itemLines.push(`${holder} 持有 ${name}${grade ? `（${clip(grade, 24)}）` : ''}`)
  }

  // ---- 按优先级装入 + 预算封顶（直接关系边 > 未回收伏笔 > 物品/状态）----
  const limit = Math.min(segCapOf(opts.budget), Math.max(SUBGRAPH_MIN, Math.floor(opts.budget * SUBGRAPH_RATIO)))
  const lines: string[] = [`出场实体：${anchors.join('、')}`]
  let used = Array.from(lines[0]).length
  let omitted = 0
  const emit = (title: string, itemsIn: string[]) => {
    if (itemsIn.length === 0) return
    const header = `◆ ${title}`
    if (used + Array.from(header).length + 1 > limit) { omitted += itemsIn.length + 1; return }
    lines.push(header)
    used += Array.from(header).length + 1
    for (const ln of itemsIn) {
      const len = Array.from(ln).length
      if (used + len + 1 > limit) { omitted++; continue }
      lines.push(ln)
      used += len + 1
    }
  }
  emit('关系边（直接）', directLines)
  emit('关系边（近邻）', nearLines)
  emit('未回收伏笔', foreshadowLines)
  emit('物品 / 状态', itemLines)

  if (lines.length <= 1) return ''
  if (omitted > 0) {
    lines.push(`（子图按预算省略 ${omitted} 条；优先级：直接关系边 > 未回收伏笔 > 物品/状态）`)
  }
  return lines.join('\n')
}

async function safeRows(fn: () => Promise<TableRow[]>): Promise<TableRow[]> {
  try { return await fn() } catch { return [] }
}

function relationLine(rawA: string, rawB: string, data: Record<string, string>): string {
  const a = rawA || '？'
  const b = rawB || '？'
  const type = fieldOf(data, '关系类型') || '关系'
  const status = clip(fieldOf(data, '关系现状'), 60)
  const know = clip(fieldOf(data, '知情度（互相知道什么）'), 60)
  if (!a || !b) return ''
  return `${a} —${type}→ ${b}${status ? `｜现状：${status}` : ''}${know ? `｜知情：${know}` : ''}`
}
