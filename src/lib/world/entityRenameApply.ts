/**
 * 实体改名 · 快照加载、事务级联应用与《设定变更》台账记录（4.0.2）。
 *
 * 与 UI 和 MCP 共享同一份实现：
 *   · 写入前保留旧记录副本，任一笔落盘失败即按逆序尝试回滚；
 *   · 支持可选自动写入一条 `changelog`（运营维护 / 设定变更）台账；
 *   · 成功后派发 `yfe:agent-write` 事件通知其他页签刷新内存态。
 */
import * as db from '@/lib/db'
import { TABS } from '@/lib/schema'
import { uid } from '@/lib/app/id'
import { nextAutoCode } from '@/lib/ai/autoCode'
import { countWords } from '@/lib/editor/textStats'
import { normalizeAiSpans, updateAiSpansOnEdit } from '@/lib/ai/aiOrigin'
import type { CardRecord, Chapter, FormData, TableRow } from '@/lib/types'
import {
  ENTITY_KIND_LABELS, type EntityKind, type EntityRenameSnapshot, type RenameHit,
} from '@/lib/world/entityRename'

interface StoreLike {
  get<T>(storeName: string, key: string): Promise<T | undefined>
  getAll<T>(storeName: string): Promise<T[]>
  put(storeName: string, value: unknown): Promise<unknown>
}

export async function loadProjectRenameSnapshot(
  projectId: string,
  store?: StoreLike,
  dirtyTargetIds?: ReadonlySet<string>,
): Promise<EntityRenameSnapshot> {
  if (store) {
    const [allRows, allCards, allForms, allChapters] = await Promise.all([
      store.getAll<TableRow>('tableRows'),
      store.getAll<CardRecord>('cardRecords'),
      store.getAll<FormData>('formData'),
      store.getAll<Chapter>('chapters'),
    ])
    const prefix = `${projectId}::`
    return {
      tableRows: allRows.filter(r => r.projectId === projectId),
      cardRecords: allCards.filter(c => c.projectId === projectId),
      formData: allForms.filter(f => f.tabId.startsWith(prefix)),
      chapters: allChapters.filter(c => c.projectId === projectId),
      dirtyTargetIds,
    }
  }
  const formTabs = TABS.filter(t => t.type === 'form')
  const [allRows, allCards, formEntries, allChapters] = await Promise.all([
    db.getAllProjectTableRows(),
    db.getAllProjectCards(),
    Promise.all(formTabs.map(async t => ({ tabId: `${projectId}::${t.id}`, data: await db.getFormDataFor(projectId, t.id) }))),
    db.getAllChapters(),
  ])
  return {
    tableRows: allRows.filter(r => r.projectId === projectId),
    cardRecords: allCards.filter(c => c.projectId === projectId),
    formData: formEntries.filter(f => Object.keys(f.data).length > 0),
    chapters: allChapters.filter(c => c.projectId === projectId),
    dirtyTargetIds,
  }
}

export interface ApplyRenameResult {
  appliedHits: number
  appliedRecords: number
  touchedTabIds: string[]
  chaptersUpdated: number
  changelogCode?: string
  rolledBack?: boolean
  error?: string
}

interface RollbackEntry {
  store: 'tableRows' | 'cardRecords' | 'formData' | 'chapters'
  record: unknown
}

function nowDateText(): string {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function applyHitToData(data: Record<string, string>, hit: RenameHit): Record<string, string> {
  return { ...data, [hit.fieldKey]: hit.afterValue }
}

/** 按选中的命中列表批量写库（失败逆序回滚），并可选追加 `changelog` 台账。 */
export async function applyEntityRenameHits(opts: {
  projectId: string
  entityKind: EntityKind
  oldName: string
  newName: string
  hits: readonly RenameHit[]
  writeChangelog?: boolean
  store?: StoreLike
  now?: () => number
}): Promise<ApplyRenameResult> {
  const { projectId, entityKind, oldName, newName, hits, writeChangelog = false, store } = opts
  const now = opts.now ?? (() => Date.now())
  if (!hits.length) {
    return { appliedHits: 0, appliedRecords: 0, touchedTabIds: [], chaptersUpdated: 0 }
  }

  const byTableRow = new Map<string, RenameHit[]>()
  const byCard = new Map<string, RenameHit[]>()
  const byForm = new Map<string, RenameHit[]>()
  const byChapter = new Map<string, RenameHit[]>()
  for (const hit of hits) {
    const map = hit.targetType === 'tableRow'
      ? byTableRow
      : hit.targetType === 'cardRecord'
        ? byCard
        : hit.targetType === 'formData'
          ? byForm
          : byChapter
    const arr = map.get(hit.targetId) ?? []
    arr.push(hit)
    map.set(hit.targetId, arr)
  }

  const rollback: RollbackEntry[] = []
  const touchedNotices = new Map<string, 'table' | 'setting' | 'form' | 'chapter'>()
  const affectedScopes = new Set<string>()
  let chaptersUpdated = 0
  let appliedRecords = 0

  // 无 store（UI 路径）时按需各预加载一次到 Map，避免命中数十条记录时反复全表扫描
  const tableCache = !store && byTableRow.size > 0
    ? new Map((await db.getAllProjectTableRows()).map(r => [r.id, r]))
    : null
  const cardCache = !store && byCard.size > 0
    ? new Map((await db.getAllProjectCards()).map(c => [c.id, c]))
    : null
  const chapterCache = !store && byChapter.size > 0
    ? new Map((await db.getAllChapters()).map(c => [c.id, c]))
    : null

  const putRecord = async (storeName: 'tableRows' | 'cardRecords' | 'formData' | 'chapters', next: unknown) => {
    if (store) {
      await store.put(storeName, next)
    } else if (storeName === 'tableRows') {
      await db.saveTableRow(next as TableRow)
    } else if (storeName === 'cardRecords') {
      await db.saveCardRecord(next as CardRecord)
    } else if (storeName === 'formData') {
      const f = next as FormData
      const idx = f.tabId.indexOf('::')
      const tabId = idx >= 0 ? f.tabId.slice(idx + 2) : f.tabId
      await db.saveFormData(tabId, f.data)
    } else {
      const ch = next as Chapter
      await db.patchChapter(ch.id, {
        content: ch.content,
        wordCount: ch.wordCount,
        updatedAt: ch.updatedAt,
        aiSpans: ch.aiSpans ?? [],
      })
    }
  }

  const readRecord = async <T,>(storeName: 'tableRows' | 'cardRecords' | 'formData' | 'chapters', id: string): Promise<T | undefined> => {
    if (store) return store.get<T>(storeName, id)
    if (storeName === 'tableRows') return tableCache?.get(id) as T | undefined
    if (storeName === 'cardRecords') return cardCache?.get(id) as T | undefined
    if (storeName === 'formData') {
      const idx = id.indexOf('::')
      const tabId = idx >= 0 ? id.slice(idx + 2) : id
      const data = await db.getFormDataFor(projectId, tabId)
      return { tabId: id, data } as T
    }
    return chapterCache?.get(id) as T | undefined
  }

  try {
    // ① 表格行
    for (const [rowId, rowHits] of byTableRow) {
      const cur = await readRecord<TableRow>('tableRows', rowId)
      if (!cur || cur.projectId !== projectId) continue
      rollback.push({ store: 'tableRows', record: cur })
      let nextData = { ...cur.data }
      for (const h of rowHits) nextData = applyHitToData(nextData, h)
      const updatedAt = Math.max(now(), (cur.updatedAt ?? 0) + 1)
      await putRecord('tableRows', { ...cur, data: nextData, updatedAt })
      touchedNotices.set(cur.tabId, 'table')
      affectedScopes.add(rowHits[0].tabLabel)
      appliedRecords++
    }

    // ② 设定卡 / 大纲卡
    for (const [cardId, cardHits] of byCard) {
      const cur = await readRecord<CardRecord>('cardRecords', cardId)
      if (!cur || cur.projectId !== projectId) continue
      rollback.push({ store: 'cardRecords', record: cur })
      let nextData = { ...cur.data }
      for (const h of cardHits) nextData = applyHitToData(nextData, h)
      await putRecord('cardRecords', { ...cur, data: nextData })
      touchedNotices.set(cur.tabId, 'setting')
      affectedScopes.add(cardHits[0].tabLabel)
      appliedRecords++
    }

    // ③ 表单
    for (const [formKey, formHits] of byForm) {
      const cur = await readRecord<FormData>('formData', formKey)
      if (!cur) continue
      rollback.push({ store: 'formData', record: cur })
      let nextData = { ...cur.data }
      for (const h of formHits) nextData = applyHitToData(nextData, h)
      await putRecord('formData', { ...cur, data: nextData })
      touchedNotices.set(formHits[0].tabId, 'form')
      affectedScopes.add(formHits[0].tabLabel)
      appliedRecords++
    }

    // ④ 章节正文（4.0.2：同步平移/移除该章 aiSpans，避免改名后高亮错位）
    for (const [chapterId, chHits] of byChapter) {
      const cur = await readRecord<Chapter>('chapters', chapterId)
      if (!cur || cur.projectId !== projectId) continue
      rollback.push({ store: 'chapters', record: cur })
      const oldContent = cur.content ?? ''
      const nextContent = chHits[0].afterValue
      const nextSpans = updateAiSpansOnEdit(
        normalizeAiSpans(cur.aiSpans ?? [], oldContent.length),
        oldContent,
        nextContent,
      )
      const updatedAt = Math.max(now(), (cur.updatedAt ?? 0) + 1)
      const nextChapter: Chapter = { ...cur, content: nextContent, wordCount: countWords(nextContent), updatedAt }
      if (nextSpans.length > 0) nextChapter.aiSpans = nextSpans
      else delete nextChapter.aiSpans
      await putRecord('chapters', nextChapter)
      touchedNotices.set('editor', 'chapter')
      affectedScopes.add('正文写作')
      chaptersUpdated++
      appliedRecords++
    }

    // ⑤ 可选写入《设定变更》台账
    let changelogCode: string | undefined
    if (writeChangelog) {
      const allRows = store
        ? (await store.getAll<TableRow>('tableRows')).filter(r => r.projectId === projectId && r.tabId === 'changelog')
        : await db.getTableRowsFor(projectId, 'changelog')
      const code = nextAutoCode('changelog', allRows)
      const order = allRows.reduce((m, r) => Math.max(m, r.order || 0), -1) + 1
      const ts = now()
      const logRow: TableRow = {
        id: uid(),
        projectId,
        tabId: 'changelog',
        order,
        createdAt: ts,
        updatedAt: ts,
        data: {
          '编号': code,
          '变更日期': nowDateText(),
          '变更内容': `${ENTITY_KIND_LABELS[entityKind]}改名：「${oldName}」→「${newName}」`,
          '旧值': oldName,
          '新值': newName,
          '变更原因': '实体重命名级联同步',
          '影响范围': [...affectedScopes].join('、'),
          '已发布章节冲突': chaptersUpdated > 0 ? '有-已处理' : '无',
          '补丁方案': `已同步替换 ${hits.length} 处（涉及 ${appliedRecords} 条记录${chaptersUpdated > 0 ? `，含 ${chaptersUpdated} 章正文` : ''}）`,
          '状态': '已落实',
          '生效起始章': '',
          '关联设定条目': `${ENTITY_KIND_LABELS[entityKind]}:${newName}`,
        },
      }
      await putRecord('tableRows', logRow)
      touchedNotices.set('changelog', 'table')
      changelogCode = code
    }

    if (store) void db.touchProject(projectId, store as Parameters<typeof db.touchProject>[1])
    if (typeof window !== 'undefined') {
      for (const [tabId, kind] of touchedNotices) {
        window.dispatchEvent(new CustomEvent('yfe:agent-write', { detail: { projectId, kind, tabId } }))
      }
    }

    return {
      appliedHits: hits.length,
      appliedRecords,
      touchedTabIds: [...touchedNotices.keys()],
      chaptersUpdated,
      changelogCode,
    }
  } catch (error) {
    // 任一步失败，按逆序尝试回滚已写入记录
    for (let i = rollback.length - 1; i >= 0; i--) {
      try { await putRecord(rollback[i].store, rollback[i].record) } catch { /* 回滚尽力而为 */ }
    }
    return {
      appliedHits: 0,
      appliedRecords: 0,
      touchedTabIds: [],
      chaptersUpdated: 0,
      rolledBack: true,
      error: error instanceof Error ? error.message : String(error),
    }
  }
}
