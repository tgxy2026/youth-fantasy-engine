/**
 * 实体改名 → 影响面预览（纯函数，无 UI / 无 IO 依赖，供 UI 弹窗与 MCP 共用）。
 *
 * 覆盖映射严格对齐 `src/lib/schemaTabs/part1..3.ts` 与 `src/lib/schema.ts`：
 *   · 角色卡（char-main / char-secondary / char-npc）
 *   · 国家势力（nations.名称）
 *   · 地理风物（geography.名称）
 *   · 地图（geomaps.名称）
 *   · 种族生物（races.名称）
 *   · 物品资源（items.名称）
 *   · 历史事件（history.事件名称）
 *   · 名词术语（terms.名称）
 *   · 历法（项目级历法设置）
 *   · 其他设定 / 分卷大纲 / 章节细纲 / 任意自由文本（仅扫自由文本，不强改）
 *
 * 安全护栏：
 *   · 结构化引用列：单选全等匹配；多选按分隔符拆项全等匹配（绝不做子串误替换）；
 *   · 自由文本 / 正文：字面量匹配，1~2 字短词标 `isShortTerm` 提醒人工复核上下文；
 *   · 正文命中默认不勾选（`defaultChecked: false`），避免误改已完成章节语气。
 */
import { GEO_MAPS_TAB, TABS } from '@/lib/schema'
import { isInternalFieldKey } from '@/lib/world/worldSets'
import type { CardRecord, Chapter, FormData, TableRow } from '@/lib/types'

export type EntityKind =
  | 'character'
  | 'nation'
  | 'geography'
  | 'geomap'
  | 'race'
  | 'item'
  | 'history'
  | 'term'
  | 'calendar'
  | 'other-card'

export const ENTITY_KIND_LABELS: Record<EntityKind, string> = {
  character: '角色',
  nation: '国家势力',
  geography: '地理风物',
  geomap: '地图',
  race: '种族生物',
  item: '物品资源',
  history: '历史事件',
  term: '名词术语',
  calendar: '历法',
  'other-card': '设定卡片',
}

export const TAB_TO_ENTITY_KIND: Readonly<Record<string, EntityKind>> = {
  'char-main': 'character',
  'char-secondary': 'character',
  'char-npc': 'character',
  nations: 'nation',
  geography: 'geography',
  geomaps: 'geomap',
  races: 'race',
  items: 'item',
  history: 'history',
  terms: 'term',
  'misc-settings': 'other-card',
  'volume-outline': 'other-card',
  'chapter-outline': 'other-card',
}

export const CHAR_TAB_IDS = new Set(['char-main', 'char-secondary', 'char-npc'])

interface TableRefRule {
  kind: 'table'
  tabId: string
  column: string
  multi?: boolean
}

interface CardRefRule {
  kind: 'card'
  tabIds: readonly string[]
  /** 匹配存储键 `模块::字段名` 的后缀（字段名本身） */
  fieldName: string
  multi?: boolean
}

type StructuredRefRule = TableRefRule | CardRefRule

const ENTITY_STRUCTURED_REFS: Readonly<Record<EntityKind, readonly StructuredRefRule[]>> = {
  character: [
    { kind: 'table', tabId: 'relations', column: '人物A' },
    { kind: 'table', tabId: 'relations', column: '人物B' },
    { kind: 'table', tabId: 'items', column: '当前持有者' },
    { kind: 'table', tabId: 'secrets', column: '知情者', multi: true },
  ],
  nation: [
    { kind: 'table', tabId: 'nations', column: '上级' },
    { kind: 'table', tabId: 'faction-rels', column: '势力A' },
    { kind: 'table', tabId: 'faction-rels', column: '势力B' },
    { kind: 'table', tabId: 'geography', column: '势力归属' },
    { kind: 'card', tabIds: ['char-main', 'char-secondary', 'char-npc'], fieldName: '所属势力', multi: true },
  ],
  geography: [
    { kind: 'table', tabId: 'geography', column: '层级归属' },
    { kind: 'table', tabId: 'nations', column: '地理位置' },
    { kind: 'table', tabId: 'foreshadow', column: '地理位置' },
    { kind: 'table', tabId: 'timeline', column: '地理位置' },
    { kind: 'table', tabId: 'geomaps', column: '对应地点' },
    { kind: 'card', tabIds: ['char-main', 'char-secondary', 'char-npc'], fieldName: '地理位置' },
  ],
  geomap: [
    { kind: 'table', tabId: 'geography', column: '所属地图' },
    { kind: 'table', tabId: 'geomaps', column: '上级地图' },
  ],
  race: [
    { kind: 'table', tabId: 'races', column: '上级' },
    { kind: 'card', tabIds: ['char-main', 'char-secondary', 'char-npc'], fieldName: '种族' },
  ],
  item: [
    { kind: 'table', tabId: 'items', column: '上级' },
  ],
  history: [
    { kind: 'table', tabId: 'history', column: '上级' },
  ],
  term: [
    { kind: 'table', tabId: 'terms', column: '上级' },
  ],
  calendar: [
    { kind: 'table', tabId: 'history', column: '历法' },
    { kind: 'table', tabId: 'timeline', column: '历法' },
  ],
  'other-card': [],
}

/** 内部/非文本列，自由文本扫描一律跳过。 */
const SKIP_TABLE_COLS = new Set(['编号', '地图格子', '底图', '底图模式', '地点图钉'])

export type RenameHitGroup = 'structured' | 'text' | 'chapter'
export type RenameHitTarget = 'tableRow' | 'cardRecord' | 'formData' | 'chapter'

export interface RenameHit {
  id: string
  group: RenameHitGroup
  targetType: RenameHitTarget
  targetId: string
  tabId: string
  tabLabel: string
  recordTitle: string
  fieldKey: string
  fieldLabel: string
  matchMode: 'exact' | 'token' | 'literal'
  matchCount: number
  beforeValue: string
  afterValue: string
  beforeSnippet: string
  afterSnippet: string
  defaultChecked: boolean
  isShortTerm: boolean
}

export interface RenameSkipped {
  targetType: RenameHitTarget
  targetId: string
  tabLabel: string
  recordTitle: string
  reason: string
}

export interface EntityRenameSnapshot {
  tableRows: readonly TableRow[]
  cardRecords: readonly CardRecord[]
  formData: readonly FormData[]
  chapters: readonly Chapter[]
  /** 若调用方已知某些存在未保存草稿的 targetId，将跳过并写入 `skipped` */
  dirtyTargetIds?: ReadonlySet<string>
}

export interface EntityRenameRequest {
  entityKind: EntityKind
  oldName: string
  newName: string
  /** 被改名实体自身 ID（防止把自己主名栏也算成下游引用） */
  sourceId?: string
  /** 被改名实体所在页签 ID */
  sourceTabId?: string
}

export interface EntityRenamePlan {
  entityKind: EntityKind
  oldName: string
  newName: string
  isShortTerm: boolean
  structuredHits: RenameHit[]
  textHits: RenameHit[]
  chapterHits: RenameHit[]
  skipped: RenameSkipped[]
  totalHits: number
}

function tabLabelOf(tabId: string): string {
  if (tabId === 'geomaps') return GEO_MAPS_TAB.name
  return TABS.find(t => t.id === tabId)?.name ?? tabId
}

function tableDefOf(tabId: string) {
  if (tabId === 'geomaps') return GEO_MAPS_TAB
  return TABS.find(t => t.id === tabId && t.type === 'table')
}

function fieldDisplayName(key: string): string {
  const idx = key.indexOf('::')
  return idx >= 0 ? key.slice(idx + 2) : key
}

function rowDisplayTitle(tabId: string, row: TableRow): string {
  const def = tableDefOf(tabId)
  const col = def?.displayCol
  const title = col ? String(row.data[col] ?? '').trim() : ''
  const code = String(row.data['编号'] ?? '').trim()
  if (title && code && col !== '编号') return `${code} ${title}`
  return title || code || row.id
}

/**
 * 多选字段精确拆项替换：保留原分隔符与空白，只替换完全等于 `oldName` 的项。
 * 例：`"佐伊·雷恩，佐伊、林霜"` 把 `佐伊` → `佐伊二世` ⇒ `"佐伊·雷恩，佐伊二世、林霜"`。
 */
export function replaceMultiToken(raw: string, oldName: string, newName: string): { changed: boolean; next: string; count: number } {
  if (!raw || !oldName) return { changed: false, next: raw, count: 0 }
  const parts = raw.split(/([,，、;；])/)
  let count = 0
  const out = parts.map((part, idx) => {
    if (idx % 2 === 1) return part
    const leading = part.match(/^\s*/)?.[0] ?? ''
    const trailing = part.match(/\s*$/)?.[0] ?? ''
    const core = part.trim()
    if (core === oldName) {
      count++
      return `${leading}${newName}${trailing}`
    }
    return part
  })
  const next = out.join('')
  return { changed: count > 0 && next !== raw, next, count }
}

/** 字面量统计与替换（避免 RegExp 转义坑）。 */
export function replaceLiteralAll(raw: string, oldName: string, newName: string): { changed: boolean; next: string; count: number } {
  if (!raw || !oldName || oldName === newName) return { changed: false, next: raw, count: 0 }
  const pieces = raw.split(oldName)
  const count = pieces.length - 1
  if (count <= 0) return { changed: false, next: raw, count: 0 }
  return { changed: true, next: pieces.join(newName), count }
}

/** 围绕首个命中截取上下文预览片段。 */
export function buildRenameSnippet(text: string, needle: string, radius = 20): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  if (flat.length <= radius * 2 + needle.length) return flat
  const idx = flat.indexOf(needle)
  if (idx < 0) return flat.slice(0, radius * 2) + '…'
  const start = Math.max(0, idx - radius)
  const end = Math.min(flat.length, idx + needle.length + radius)
  return `${start > 0 ? '…' : ''}${flat.slice(start, end)}${end < flat.length ? '…' : ''}`
}

/** 计算实体改名完整影响面（纯函数，无副作用）。 */
export function planEntityRename(snapshot: EntityRenameSnapshot, req: EntityRenameRequest): EntityRenamePlan {
  const oldName = req.oldName.trim()
  const newName = req.newName.trim()
  const isShortTerm = oldName.length > 0 && oldName.length <= 2
  const structuredHits: RenameHit[] = []
  const textHits: RenameHit[] = []
  const chapterHits: RenameHit[] = []
  const skipped: RenameSkipped[] = []

  if (!oldName || !newName || oldName === newName) {
    return { entityKind: req.entityKind, oldName, newName, isShortTerm, structuredHits, textHits, chapterHits, skipped, totalHits: 0 }
  }

  const rules = ENTITY_STRUCTURED_REFS[req.entityKind] ?? []
  const handledKeys = new Set<string>()
  const dirtySet = snapshot.dirtyTargetIds
  const skippedIds = new Set<string>()
  let seq = 0
  const nextId = (prefix: string) => `${prefix}:${++seq}`

  const markSkipped = (entry: RenameSkipped) => {
    const key = `${entry.targetType}:${entry.targetId}`
    if (skippedIds.has(key)) return
    skippedIds.add(key)
    skipped.push(entry)
  }

  // ① 结构化引用列
  for (const rule of rules) {
    if (rule.kind === 'table') {
      const label = tabLabelOf(rule.tabId)
      for (const row of snapshot.tableRows) {
        if (row.tabId !== rule.tabId) continue
        if (req.sourceId && row.id === req.sourceId) continue
        const raw = typeof row.data[rule.column] === 'string' ? row.data[rule.column] : ''
        if (!raw) continue
        const res = rule.multi
          ? replaceMultiToken(raw, oldName, newName)
          : (raw.trim() === oldName
            ? { changed: true, next: raw.replace(oldName, newName), count: 1 }
            : { changed: false, next: raw, count: 0 })
        if (!res.changed) continue
        handledKeys.add(`table:${row.id}:${rule.column}`)
        if (dirtySet?.has(row.id)) {
          markSkipped({ targetType: 'tableRow', targetId: row.id, tabLabel: label, recordTitle: rowDisplayTitle(row.tabId, row), reason: '存在未保存草稿' })
          continue
        }
        structuredHits.push({
          id: nextId('str'),
          group: 'structured',
          targetType: 'tableRow',
          targetId: row.id,
          tabId: row.tabId,
          tabLabel: label,
          recordTitle: rowDisplayTitle(row.tabId, row),
          fieldKey: rule.column,
          fieldLabel: rule.column,
          matchMode: rule.multi ? 'token' : 'exact',
          matchCount: res.count,
          beforeValue: raw,
          afterValue: res.next,
          beforeSnippet: raw,
          afterSnippet: res.next,
          defaultChecked: true,
          isShortTerm: false,
        })
      }
    } else {
      for (const card of snapshot.cardRecords) {
        if (!rule.tabIds.includes(card.tabId)) continue
        if (req.sourceId && card.id === req.sourceId) continue
        const label = tabLabelOf(card.tabId)
        for (const [key, raw] of Object.entries(card.data)) {
          if (typeof raw !== 'string' || !raw || isInternalFieldKey(key)) continue
          if (fieldDisplayName(key) !== rule.fieldName) continue
          const res = rule.multi
            ? replaceMultiToken(raw, oldName, newName)
            : (raw.trim() === oldName
              ? { changed: true, next: raw.replace(oldName, newName), count: 1 }
              : { changed: false, next: raw, count: 0 })
          if (!res.changed) continue
          handledKeys.add(`card:${card.id}:${key}`)
          if (dirtySet?.has(card.id)) {
            markSkipped({ targetType: 'cardRecord', targetId: card.id, tabLabel: label, recordTitle: card.name, reason: '存在未保存草稿' })
            continue
          }
          structuredHits.push({
            id: nextId('str'),
            group: 'structured',
            targetType: 'cardRecord',
            targetId: card.id,
            tabId: card.tabId,
            tabLabel: label,
            recordTitle: card.name,
            fieldKey: key,
            fieldLabel: rule.fieldName,
            matchMode: rule.multi ? 'token' : 'exact',
            matchCount: res.count,
            beforeValue: raw,
            afterValue: res.next,
            beforeSnippet: raw,
            afterSnippet: res.next,
            defaultChecked: true,
            isShortTerm: false,
          })
        }
      }
    }
  }

  // ② 自由文本：表格可见非引用列
  for (const row of snapshot.tableRows) {
    const def = tableDefOf(row.tabId)
    if (!def) continue
    const label = tabLabelOf(row.tabId)
    const hiddenCols = new Set((def.columns ?? []).filter(c => c.hidden).map(c => c.name))
    const isSourceRow = !!req.sourceId && row.id === req.sourceId
    for (const [col, raw] of Object.entries(row.data)) {
      if (typeof raw !== 'string' || !raw) continue
      if (SKIP_TABLE_COLS.has(col) || hiddenCols.has(col)) continue
      if (isSourceRow && col === def.displayCol) continue
      if (handledKeys.has(`table:${row.id}:${col}`)) continue
      const res = replaceLiteralAll(raw, oldName, newName)
      if (!res.changed) continue
      if (dirtySet?.has(row.id)) {
        markSkipped({ targetType: 'tableRow', targetId: row.id, tabLabel: label, recordTitle: rowDisplayTitle(row.tabId, row), reason: '存在未保存草稿' })
        continue
      }
      textHits.push({
        id: nextId('txt'),
        group: 'text',
        targetType: 'tableRow',
        targetId: row.id,
        tabId: row.tabId,
        tabLabel: label,
        recordTitle: rowDisplayTitle(row.tabId, row),
        fieldKey: col,
        fieldLabel: col,
        matchMode: 'literal',
        matchCount: res.count,
        beforeValue: raw,
        afterValue: res.next,
        beforeSnippet: buildRenameSnippet(raw, oldName),
        afterSnippet: buildRenameSnippet(res.next, newName),
        defaultChecked: !isShortTerm,
        isShortTerm,
      })
    }
  }

  // ② 自由文本：设定卡 / 大纲卡字段
  for (const card of snapshot.cardRecords) {
    const label = tabLabelOf(card.tabId)
    for (const [key, raw] of Object.entries(card.data)) {
      if (typeof raw !== 'string' || !raw || isInternalFieldKey(key)) continue
      if (handledKeys.has(`card:${card.id}:${key}`)) continue
      // 跳过源角色卡刚被改名同步过的姓名栏
      if (req.sourceId && card.id === req.sourceId && fieldDisplayName(key) === '姓名' && raw.trim() === newName) continue
      const res = replaceLiteralAll(raw, oldName, newName)
      if (!res.changed) continue
      if (dirtySet?.has(card.id)) {
        markSkipped({ targetType: 'cardRecord', targetId: card.id, tabLabel: label, recordTitle: card.name, reason: '存在未保存草稿' })
        continue
      }
      textHits.push({
        id: nextId('txt'),
        group: 'text',
        targetType: 'cardRecord',
        targetId: card.id,
        tabId: card.tabId,
        tabLabel: label,
        recordTitle: card.name,
        fieldKey: key,
        fieldLabel: fieldDisplayName(key),
        matchMode: 'literal',
        matchCount: res.count,
        beforeValue: raw,
        afterValue: res.next,
        beforeSnippet: buildRenameSnippet(raw, oldName),
        afterSnippet: buildRenameSnippet(res.next, newName),
        defaultChecked: !isShortTerm,
        isShortTerm,
      })
    }
  }

  // ② 自由文本：项目表单
  for (const form of snapshot.formData) {
    const sepIdx = form.tabId.indexOf('::')
    const pureTabId = sepIdx >= 0 ? form.tabId.slice(sepIdx + 2) : form.tabId
    const label = tabLabelOf(pureTabId)
    for (const [key, raw] of Object.entries(form.data ?? {})) {
      if (typeof raw !== 'string' || !raw || isInternalFieldKey(key)) continue
      const res = replaceLiteralAll(raw, oldName, newName)
      if (!res.changed) continue
      if (dirtySet?.has(form.tabId)) {
        markSkipped({ targetType: 'formData', targetId: form.tabId, tabLabel: label, recordTitle: label, reason: '存在未保存草稿' })
        continue
      }
      textHits.push({
        id: nextId('txt'),
        group: 'text',
        targetType: 'formData',
        targetId: form.tabId,
        tabId: pureTabId,
        tabLabel: label,
        recordTitle: label,
        fieldKey: key,
        fieldLabel: fieldDisplayName(key),
        matchMode: 'literal',
        matchCount: res.count,
        beforeValue: raw,
        afterValue: res.next,
        beforeSnippet: buildRenameSnippet(raw, oldName),
        afterSnippet: buildRenameSnippet(res.next, newName),
        defaultChecked: !isShortTerm,
        isShortTerm,
      })
    }
  }

  // ③ 正文草稿 / 已写章节（默认不勾选，提示按需同步）
  for (const ch of snapshot.chapters) {
    const content = ch.content ?? ''
    if (!content) continue
    const res = replaceLiteralAll(content, oldName, newName)
    if (!res.changed) continue
    if (dirtySet?.has(ch.id)) {
      markSkipped({ targetType: 'chapter', targetId: ch.id, tabLabel: '正文写作', recordTitle: ch.title, reason: '存在未保存正文草稿' })
      continue
    }
    chapterHits.push({
      id: nextId('ch'),
      group: 'chapter',
      targetType: 'chapter',
      targetId: ch.id,
      tabId: 'editor',
      tabLabel: '正文写作',
      recordTitle: ch.title,
      fieldKey: 'content',
      fieldLabel: '正文内容',
      matchMode: 'literal',
      matchCount: res.count,
      beforeValue: content,
      afterValue: res.next,
      beforeSnippet: buildRenameSnippet(content, oldName),
      afterSnippet: buildRenameSnippet(res.next, newName),
      defaultChecked: false,
      isShortTerm,
    })
  }

  const totalHits = structuredHits.length + textHits.length + chapterHits.length
  return { entityKind: req.entityKind, oldName, newName, isShortTerm, structuredHits, textHits, chapterHits, skipped, totalHits }
}
