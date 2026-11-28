/** Agent 只读查询扩展实现（酒馆报告 / 章节快照 / 世界包 / 备份 / 全库搜索 / 项目概览） */
import * as db from '@/lib/db'
import { TABS } from '@/lib/schema'
import { activeKeyOf, isInternalFieldKey, isMultiSetTab, subTabIdOf } from '@/lib/world/worldSets'
import { getActivePack, modulesFor } from '@/lib/schemaTemplates/index'
import { agentActionAllowed, fail, projectSummary, type AgentScope, type AgentToolResult } from '@/lib/agentHost/contract'
import type { AgentExecutorDeps } from '@/lib/agentHost/executor'
import { num, str } from '@/lib/agentHost/executorArgs'
import type { BackupMeta } from '@/lib/db/backups'
import type { Snapshot } from '@/lib/db/chapters'
import type { TavernReport } from '@/lib/tavern/types'
import type { CardRecord, FormData, Project, TabDef, TableRow } from '@/lib/types'
import type { WorldStoredRecord } from '@/lib/world/worldTypes'

export interface ExecutorReadContext {
  deps: AgentExecutorDeps
  projectOf(projectId: string): Promise<Project | AgentToolResult>
  cardTabs(): TabDef[]
}

export function createExecutorReadOps({ deps, projectOf, cardTabs }: ExecutorReadContext) {
  async function listTavernReports(args: Record<string, unknown>): Promise<AgentToolResult> {
    const projectId = str(args, 'projectId', 200)
    const project = await projectOf(projectId)
    if ('ok' in project) return project
    const offset = args.offset === undefined ? 0 : num(args, 'offset')
    const limit = args.limit === undefined ? 20 : num(args, 'limit')
    if (limit < 1 || limit > 100) return fail('BAD_REQUEST', 'limit 必须在 1 到 100 之间。')
    const owner = deps.captureOwner(projectId)
    const reports = (await owner.store.getAllByIndex<TavernReport>('tavernReports', 'projectId', projectId))
      .filter(report => report.projectId === projectId).sort((a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id))
    return { ok: true, value: { projectId, total: reports.length, offset, reports: reports.slice(offset, offset + limit).map(report => ({
      id: report.id, sessionTitle: report.sessionTitle, anchorChapterId: report.anchorChapterId,
      anchorChapterLabel: report.anchorChapterLabel, mode: report.mode, createdAt: report.createdAt,
    })) } }
  }

  async function readTavernReport(args: Record<string, unknown>): Promise<AgentToolResult> {
    const projectId = str(args, 'projectId', 200)
    const reportId = str(args, 'reportId', 200)
    const project = await projectOf(projectId)
    if ('ok' in project) return project
    const owner = deps.captureOwner(projectId)
    const report = await owner.store.get<TavernReport>('tavernReports', reportId)
    if (!report || report.projectId !== projectId) return fail('NOT_FOUND', `推演报告不存在：${reportId}`)
    return { ok: true, value: report }
  }

  async function listChapterSnapshots(args: Record<string, unknown>): Promise<AgentToolResult> {
    const projectId = str(args, 'projectId', 200)
    const chapterId = str(args, 'chapterId', 200)
    const project = await projectOf(projectId)
    if ('ok' in project) return project
    const owner = deps.captureOwner(projectId)
    const chapter = await owner.store.get<import('@/lib/types').Chapter>('chapters', chapterId)
    if (!chapter || chapter.projectId !== projectId) return fail('NOT_FOUND', `章节不存在：${chapterId}`)
    const snapshots = (await owner.store.getAllByIndex<Snapshot>('snapshots', 'chapterId', chapterId))
      .filter(snapshot => snapshot.projectId === projectId).sort((a, b) => b.createdAt - a.createdAt)
    return { ok: true, value: { projectId, chapterId, snapshots: snapshots.map(snapshot => ({
      id: snapshot.id, chapterTitle: snapshot.chapterTitle, wordCount: snapshot.wordCount,
      createdAt: snapshot.createdAt, source: snapshot.source ?? 'auto', label: snapshot.label, note: snapshot.note,
    })) } }
  }

  async function readChapterSnapshot(args: Record<string, unknown>): Promise<AgentToolResult> {
    const projectId = str(args, 'projectId', 200)
    const snapshotId = str(args, 'snapshotId', 200)
    const project = await projectOf(projectId)
    if ('ok' in project) return project
    const owner = deps.captureOwner(projectId)
    const snapshot = await owner.store.get<Snapshot>('snapshots', snapshotId)
    if (!snapshot || snapshot.projectId !== projectId) return fail('NOT_FOUND', `章节快照不存在：${snapshotId}`)
    return { ok: true, value: { ...snapshot, source: snapshot.source ?? 'auto' } }
  }

  async function listWorldSets(args: Record<string, unknown>): Promise<AgentToolResult> {
    const projectId = str(args, 'projectId', 200)
    const tabId = str(args, 'tabId', 120)
    const project = await projectOf(projectId)
    if ('ok' in project) return project
    if (!isMultiSetTab(tabId)) return fail('BAD_REQUEST', `不是多套世界设定栏目：${tabId}`)
    const owner = deps.captureOwner(projectId)
    const [cards, rawActive] = await Promise.all([
      owner.store.getAll<CardRecord>('cardRecords'),
      db.getSettingFor<unknown>(projectId, activeKeyOf(tabId), [], owner),
    ])
    const active = new Set(Array.isArray(rawActive) ? rawActive.filter((id): id is string => typeof id === 'string') : [])
    const sets = cards.filter(card => card.projectId === projectId && card.tabId === subTabIdOf(tabId))
      .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))
      .map(card => ({ id: card.id, name: card.name, order: card.order, active: active.has(card.id) }))
    const fields = (modulesFor(tabId, getActivePack()) ?? []).flatMap(module => module.fields.map(field => ({
      path: `${module.name}::${field.name}`, name: field.name, description: field.desc,
    })))
    return { ok: true, value: { projectId, tabId, fields, sets } }
  }

  async function listWorldPacks(args: Record<string, unknown>): Promise<AgentToolResult> {
    const projectId = str(args, 'projectId', 200)
    const project = await projectOf(projectId)
    if ('ok' in project) return project
    const owner = deps.captureOwner(projectId)
    const worlds = (await owner.store.getAll<WorldStoredRecord>('worlds'))
      .filter(world => world.origin?.projectId === projectId)
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map(world => ({ id: world.id, name: world.name, updatedAt: world.updatedAt, fingerprint: world.fingerprint,
        tables: (world.tables ?? []).map(table => ({ tabId: table.tabId, kind: table.kind, rows: table.rows.length })),
        versions: (world.versions ?? []).map(version => ({ version: version.v, at: version.at, fingerprint: version.fingerprint, note: version.note })),
      }))
    return { ok: true, value: { projectId, worlds } }
  }

  async function readWorldPackTable(args: Record<string, unknown>): Promise<AgentToolResult> {
    const projectId = str(args, 'projectId', 200)
    const worldId = str(args, 'worldId', 200)
    const tabId = str(args, 'tabId', 120)
    const offset = args.offset === undefined ? 0 : num(args, 'offset')
    const limit = args.limit === undefined ? 20 : num(args, 'limit')
    const version = args.version === undefined ? undefined : num(args, 'version')
    if (limit < 1 || limit > 100) return fail('BAD_REQUEST', 'limit 必须在 1 到 100 之间。')
    const project = await projectOf(projectId)
    if ('ok' in project) return project
    const owner = deps.captureOwner(projectId)
    const world = await owner.store.get<WorldStoredRecord>('worlds', worldId)
    if (!world || world.origin?.projectId !== projectId) return fail('NOT_FOUND', `世界包不存在：${worldId}`)
    const source = version === undefined ? world : (world.versions ?? []).find(item => item.v === version)
    if (!source) return fail('NOT_FOUND', `世界包版本不存在：${version}`)
    const table = (source.tables ?? []).find(item => item.tabId === tabId)
    if (!table) return fail('NOT_FOUND', `世界包栏目不存在：${tabId}`)
    return { ok: true, value: { projectId, worldId, tabId, version: version ?? null, kind: table.kind,
      total: table.rows.length, offset, rows: table.rows.slice(offset, offset + limit).map(row => ({
        id: row.id, name: row.name, order: row.order,
        fields: Object.fromEntries(Object.entries(row.data).filter(([key]) => !isInternalFieldKey(key))),
      })), activeIds: source.activeSubs?.[tabId] ?? [],
    } }
  }

  async function listProjectBackups(args: Record<string, unknown>): Promise<AgentToolResult> {
    const projectId = str(args, 'projectId', 200)
    const offset = args.offset === undefined ? 0 : num(args, 'offset')
    const limit = args.limit === undefined ? 20 : num(args, 'limit')
    if (limit < 1 || limit > 100) return fail('BAD_REQUEST', 'limit 必须在 1 到 100 之间。')
    const project = await projectOf(projectId)
    if ('ok' in project) return project
    const owner = deps.captureOwner(projectId)
    const backups = (await owner.store.getAll<BackupMeta>('backups')).filter(item => item.projectId === projectId)
      .sort((a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id))
    return { ok: true, value: { projectId, total: backups.length, offset, backups: backups.slice(offset, offset + limit).map(item => ({
      id: item.id, kind: item.kind, label: item.label, createdAt: item.createdAt, bytes: item.bytes,
      note: item.note, fingerprint: item.fingerprint, stats: item.stats,
    })) } }
  }

  async function searchProject(args: Record<string, unknown>): Promise<AgentToolResult> {
    const projectId = str(args, 'projectId', 200)
    const query = str(args, 'query', 200).trim()
    const limit = args.limit === undefined ? 30 : num(args, 'limit')
    if (limit < 1 || limit > 100) return fail('BAD_REQUEST', 'limit 必须在 1 到 100 之间。')
    const project = await projectOf(projectId)
    if ('ok' in project) return project
    const owner = deps.captureOwner(projectId)
    const [chapters, cards, rows, forms] = await Promise.all([
      deps.getChapters(owner), owner.store.getAll<CardRecord>('cardRecords'),
      owner.store.getAll<TableRow>('tableRows'), owner.store.getAll<FormData>('formData'),
    ])
    const results: { kind: string; id: string; tabId?: string; title: string; field: string; excerpt: string }[] = []
    const needle = query.toLocaleLowerCase()
    const add = (kind: string, id: string, title: string, field: string, value: unknown, tabId?: string) => {
      if (results.length >= limit || typeof value !== 'string') return
      const index = value.toLocaleLowerCase().indexOf(needle)
      if (index < 0) return
      results.push({ kind, id, ...(tabId ? { tabId } : {}), title, field,
        excerpt: value.slice(Math.max(0, index - 80), Math.min(value.length, index + query.length + 80)) })
    }
    for (const chapter of chapters.filter(item => item.projectId === projectId)) {
      add('chapter', chapter.id, chapter.title, 'title', chapter.title)
      add('chapter', chapter.id, chapter.title, 'summary', chapter.summary)
      add('chapter', chapter.id, chapter.title, 'content', chapter.content)
      if (results.length >= limit) break
    }
    for (const card of cards.filter(item => item.projectId === projectId)) {
      add('card', card.id, card.name, 'name', card.name, card.tabId)
      for (const [key, value] of Object.entries(card.data ?? {})) {
        if (!isInternalFieldKey(key)) add('card', card.id, card.name, key, value, card.tabId)
      }
      if (results.length >= limit) break
    }
    for (const row of rows.filter(item => item.projectId === projectId)) {
      const tab = TABS.find(item => item.id === row.tabId && item.type === 'table')
      if (!tab) continue
      const allowed = new Set((tab.columns ?? []).filter(column => !column.hidden).map(column => column.name))
      for (const [key, value] of Object.entries(row.data ?? {})) {
        if (allowed.has(key)) add('table', row.id, row.data[tab.displayCol ?? '名称'] ?? '', key, value, row.tabId)
      }
      if (results.length >= limit) break
    }
    for (const tab of TABS.filter(item => item.type === 'form')) {
      const form = forms.find(item => item.tabId === `${projectId}::${tab.id}`)
      if (!form) continue
      for (const [key, value] of Object.entries(form.data ?? {})) {
        if (!isInternalFieldKey(key)) add('form', tab.id, tab.name, key, value, tab.id)
      }
      if (results.length >= limit) break
    }
    owner.assertCurrent()
    return { ok: true, value: { projectId, query, limit, results, limitReached: results.length >= limit } }
  }

  /** 一次查询：项目 + 卷 + 章节统计 + 设定栏目 + 可写能力 + 版本（updatedAt）。 */
  async function getProject(args: Record<string, unknown>, scope: AgentScope): Promise<AgentToolResult> {
    const projectId = str(args, 'projectId', 200)
    const project = await projectOf(projectId)
    if ('ok' in project) return project
    const owner = deps.captureOwner(projectId)
    owner.assertCurrent()
    const [volumes, chapters] = await Promise.all([deps.getVolumes(owner), deps.getChapters(owner)])
    const cards = await owner.store.getAll<CardRecord>('cardRecords')
    owner.assertCurrent()
    const projectVolumes = volumes.filter(v => v.projectId === projectId)
    const projectChapters = chapters.filter(c => c.projectId === projectId)
    const grantedActions = scope.projects.find(g => g.projectId === projectId)?.actions ?? []
    const writable = agentActionAllowed(scope, projectId, 'setting:create')
    const intros: Record<string, string> = deps.resolveProjectIntroTexts ? await deps.resolveProjectIntroTexts([project]).catch(() => ({})) : {}
    return {
      ok: true,
      value: {
        ...projectSummary(project, intros[projectId]),
        open: true,
        grantedActions,
        volumes: projectVolumes
          .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
          .map(v => ({ id: v.id, title: v.title, description: v.description ?? '', order: v.order, isFree: v.isFree === true })),
        chapters: projectChapters.length,
        totalWords: projectChapters.reduce((sum, c) => sum + (typeof c.wordCount === 'number' ? c.wordCount : 0), 0),
        chapterUpdatedAt: projectChapters.reduce((max, c) => Math.max(max, c.updatedAt || 0), 0),
        settings: cardTabs().map(tab => ({
          tabId: tab.id, name: tab.name, group: tab.group,
          cardCount: cards.filter(r => r.projectId === projectId && r.tabId === tab.id).length,
          writable,
          canUpdate: agentActionAllowed(scope, projectId, 'setting:write'),
        })),
      },
    }
  }

  return {
    listTavernReports, readTavernReport, listChapterSnapshots, readChapterSnapshot,
    listWorldSets, listWorldPacks, readWorldPackTable, listProjectBackups, searchProject, getProject,
  }
}
