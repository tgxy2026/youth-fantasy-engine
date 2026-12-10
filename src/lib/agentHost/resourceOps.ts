/**
 * MCP `Resources` 的页面侧读取实现（3.9.0）。
 *
 * 资源 URI：
 *   · `yfe://projects`
 *   · `yfe://project/{projectId}/bible`
 *   · `yfe://project/{projectId}/characters`
 *   · `yfe://project/{projectId}/foreshadows`
 *   · `yfe://project/{projectId}/chapter/{chapterId}`
 *
 * 🔴 安全口径（与适配规范 §1 / §3 一致）：
 *   · 只读**当前打开且已授权**的项目；未授权项目返回 SCOPE_DENIED；
 *   · 排除 D 级（终结 / 弃用，`isPrunedForAI`）、`__` 内部字段、疑似密钥字段；
 *   · 不返回宿主配置、令牌或本机路径；
 *   · 输出纯 Markdown，长度有上限，超出明确标注截断。
 */

import { TABS } from '@/lib/schema'
import { isInternalFieldKey } from '@/lib/world/worldSets'
import { isPrunedForAI } from '@/lib/ai/secrecy'
import { fail, type AgentScope, type AgentToolResult } from '@/lib/agentHost/contract'
import type { AgentExecutorDeps } from '@/lib/agentHost/executor'
import { str } from '@/lib/agentHost/executorArgs'
import type { CardRecord, FormData, Project, TabDef, TableRow } from '@/lib/types'
import type { OwnedOperation } from '@/lib/storage/ownedOperation'

const CHAR_TABS = ['char-main', 'char-secondary', 'char-npc'] as const
const MAX_RESOURCE_TEXT = 200_000
const MAX_FIELD_TEXT = 4_000
const MAX_CHAPTER_RESOURCES = 300

export type ResourceRef =
  | { kind: 'projects' }
  | { kind: 'bible' | 'characters' | 'foreshadows'; projectId: string }
  | { kind: 'chapter'; projectId: string; chapterId: string }

function decodePart(part: string): string {
  try { return decodeURIComponent(part) } catch { return part }
}

/** 解析资源 URI；未知形态返回 null（上层映射为 -32002）。 */
export function parseResourceUri(uri: string): ResourceRef | null {
  if (uri === 'yfe://projects') return { kind: 'projects' }
  const fixed = /^yfe:\/\/project\/([^/]+)\/(bible|characters|foreshadows)$/.exec(uri)
  if (fixed) return { kind: fixed[2] as 'bible' | 'characters' | 'foreshadows', projectId: decodePart(fixed[1]) }
  const chapter = /^yfe:\/\/project\/([^/]+)\/chapter\/([^/]+)$/.exec(uri)
  if (chapter) return { kind: 'chapter', projectId: decodePart(chapter[1]), chapterId: decodePart(chapter[2]) }
  return null
}

/** 疑似密钥字段：即使作者手工写进设定卡，也不通过资源接口回传。 */
function isSensitiveKey(key: string): boolean {
  const leaf = key.includes('::') ? key.slice(key.lastIndexOf('::') + 2) : key
  return /^(api_?key|secret|secretref|token|access_?token|password)$/i.test(leaf.trim())
}

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…（已截断，原长 ${text.length} 字符）` : text
}

function usableEntries(data: Record<string, string> | undefined): [string, string][] {
  if (!data || isPrunedForAI(data)) return []
  return Object.entries(data)
    .filter(([key, value]) => !isInternalFieldKey(key) && !isSensitiveKey(key) && String(value ?? '').trim())
    .map(([key, value]) => [key, String(value)])
}

function renderEntries(lines: string[], data: Record<string, string> | undefined): void {
  const entries = usableEntries(data)
  if (!entries.length) { lines.push('- （暂无已填写字段）'); return }
  for (const [key, value] of entries) lines.push(`- ${key}：${clip(value, MAX_FIELD_TEXT)}`)
}

function visibleColumns(tab: TabDef | undefined): string[] {
  return (tab?.columns ?? []).filter(column => !column.hidden).map(column => column.name).filter(name => !isInternalFieldKey(name) && !isSensitiveKey(name))
}

function renderRow(line: string[]): string {
  return `- ${line.join('｜')}`
}

export interface ExecutorResourceContext {
  deps: AgentExecutorDeps
  projectOf(projectId: string): Promise<Project | AgentToolResult>
}

export function createExecutorResourceOps({ deps, projectOf }: ExecutorResourceContext) {
  async function renderProjects(scope: AgentScope): Promise<string> {
    const projects = await deps.getProjects()
    const current = deps.currentProjectId()
    const granted = new Set(scope.projects.map(item => item.projectId))
    const intros: Record<string, string> = deps.resolveProjectIntroTexts
      ? await deps.resolveProjectIntroTexts(projects).catch(() => ({}))
      : {}
    const lines = ['# 项目列表', '']
    for (const project of projects) {
      lines.push(`## ${project.name}`)
      lines.push(`- ID：${project.id}`)
      lines.push(`- 题材：${project.genre || '未填写'}`)
      lines.push(`- 类型：${project.projectType ?? 'full'}`)
      lines.push(`- 当前打开：${project.id === current ? '是' : '否'}`)
      lines.push(`- 已授权：${granted.has(project.id) ? '是' : '否'}`)
      const intro = (intros[project.id] ?? project.intro ?? '').trim()
      if (intro) lines.push(`- 简介：${clip(intro, 600)}`)
      lines.push('')
    }
    return lines.join('\n')
  }

  async function renderBible(project: Project, owner: OwnedOperation): Promise<string> {
    const [volumes, chapters, cards, forms] = await Promise.all([
      deps.getVolumes(owner),
      deps.getChapters(owner),
      owner.store.getAll<CardRecord>('cardRecords'),
      owner.store.getAll<FormData>('formData'),
    ])
    owner.assertCurrent()
    const projectVolumes = volumes.filter(item => item.projectId === project.id).sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
    const projectChapters = chapters.filter(item => item.projectId === project.id)
    const lines = [`# 《${project.name}》设定圣经`, '']
    lines.push(`- 题材：${project.genre || '未填写'}`)
    lines.push(`- 章节：${projectChapters.length} 章`)
    lines.push(`- 总字数：${projectChapters.reduce((sum, item) => sum + (item.wordCount || 0), 0)}`)
    lines.push('')
    if (projectVolumes.length) {
      lines.push('## 分卷')
      for (const volume of projectVolumes) {
        lines.push(`- ${volume.title}${volume.description ? `：${clip(volume.description, 800)}` : ''}`)
      }
      lines.push('')
    }
    for (const tab of TABS.filter(item => item.type === 'form')) {
      const record = forms.find(item => item.tabId === `${project.id}::${tab.id}`)
      if (!record) continue
      const entries = usableEntries(record.data)
      if (!entries.length) continue
      lines.push(`## ${tab.name}`)
      renderEntries(lines, record.data)
      lines.push('')
    }
    const cardGroups = CHAR_TABS.map(tabId => ({ tab: deps.getTab(tabId), cards: cards.filter(card => card.projectId === project.id && card.tabId === tabId && !isPrunedForAI(card.data)) }))
    const otherCards = cards.filter(card => card.projectId === project.id && !CHAR_TABS.includes(card.tabId as typeof CHAR_TABS[number]) && !isPrunedForAI(card.data))
    lines.push('## 设定卡概览')
    for (const group of cardGroups) {
      if (!group.tab) continue
      lines.push(`### ${group.tab.name}（${group.cards.length}）`)
      if (!group.cards.length) lines.push('- （暂无）')
      for (const card of group.cards.sort((a, b) => a.order - b.order)) lines.push(`- ${card.name}`)
    }
    const otherTabs = new Map<string, number>()
    for (const card of otherCards) otherTabs.set(card.tabId, (otherTabs.get(card.tabId) ?? 0) + 1)
    for (const [tabId, count] of otherTabs) lines.push(`- ${deps.getTab(tabId)?.name ?? tabId}：${count} 条`)
    return clip(lines.join('\n'), MAX_RESOURCE_TEXT)
  }

  async function renderCharacters(project: Project, owner: OwnedOperation): Promise<string> {
    const [cards, rows] = await Promise.all([
      owner.store.getAll<CardRecord>('cardRecords'),
      owner.store.getAll<TableRow>('tableRows'),
    ])
    owner.assertCurrent()
    const lines = [`# 《${project.name}》角色档案`, '']
    for (const tabId of CHAR_TABS) {
      const tab = deps.getTab(tabId)
      if (!tab) continue
      const list = cards.filter(card => card.projectId === project.id && card.tabId === tabId && !isPrunedForAI(card.data))
        .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))
      if (!list.length) continue
      lines.push(`## ${tab.name}`)
      for (const card of list) {
        lines.push(`### ${card.name}`)
        renderEntries(lines, card.data)
        lines.push('')
      }
    }
    const relationTab = TABS.find(item => item.id === 'relations' && item.type === 'table')
    const relationRows = rows.filter(row => row.projectId === project.id && row.tabId === 'relations' && !isPrunedForAI(row.data))
    if (relationRows.length) {
      const columns = visibleColumns(relationTab)
      lines.push('## 角色关系')
      for (const row of relationRows.sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))) {
        const cells = columns
          .map(column => [column, String(row.data[column] ?? '').trim()] as const)
          .filter(([, value]) => value)
          .map(([column, value]) => `${column}：${clip(value, 800)}`)
        if (cells.length) lines.push(renderRow(cells))
      }
    }
    if (lines.length === 2) lines.push('（暂无可读取的角色资料）')
    return clip(lines.join('\n'), MAX_RESOURCE_TEXT)
  }

  async function renderForeshadows(project: Project, owner: OwnedOperation): Promise<string> {
    const rows = await owner.store.getAll<TableRow>('tableRows')
    owner.assertCurrent()
    const tab = TABS.find(item => item.id === 'foreshadow' && item.type === 'table')
    const columns = visibleColumns(tab)
    const list = rows.filter(row => row.projectId === project.id && row.tabId === 'foreshadow' && !isPrunedForAI(row.data))
      .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))
    const lines = [`# 《${project.name}》伏笔追踪`, '']
    if (!list.length) lines.push('（暂无伏笔条目）')
    for (const row of list) {
      const cells = columns
        .map(column => [column, String(row.data[column] ?? '').trim()] as const)
        .filter(([, value]) => value)
        .map(([column, value]) => `${column}：${clip(value, 1_200)}`)
      if (cells.length) lines.push(renderRow(cells))
    }
    return clip(lines.join('\n'), MAX_RESOURCE_TEXT)
  }

  async function renderChapter(project: Project, owner: OwnedOperation, chapterId: string): Promise<AgentToolResult> {
    const chapter = await owner.store.get<import('@/lib/types').Chapter>('chapters', chapterId)
    if (!chapter || chapter.projectId !== project.id) return fail('NOT_FOUND', `章节不存在：${chapterId}`)
    const lines = [`# ${chapter.title || '（未命名章节）'}`, '']
    lines.push(`- 项目：${project.name}`)
    lines.push(`- 字数：${chapter.wordCount || 0}`)
    lines.push(`- 更新时间：${new Date(chapter.updatedAt || 0).toISOString()}`)
    if (chapter.summary) lines.push(`- 概要：${clip(chapter.summary, 2_000)}`)
    lines.push('', '## 正文', '')
    const content = chapter.content || ''
    lines.push(content.length > MAX_RESOURCE_TEXT
      ? `${content.slice(0, MAX_RESOURCE_TEXT)}\n\n（正文过长，已截断：原长 ${content.length} 字符，请用 yfe_read_chapter 分段读取。）`
      : content)
    return { ok: true, value: { uri: `yfe://project/${encodeURIComponent(project.id)}/chapter/${encodeURIComponent(chapterId)}`, mimeType: 'text/markdown', text: lines.join('\n') } }
  }

  async function listMcpResources(scope: AgentScope): Promise<AgentToolResult> {
    const projects = await deps.getProjects()
    const current = deps.currentProjectId()
    const granted = new Set(scope.projects.map(item => item.projectId))
    const resources: { uri: string; name: string; description: string; mimeType: string }[] = [
      { uri: 'yfe://projects', name: '项目列表', description: '所有项目的概览、当前打开状态与授权状态。', mimeType: 'text/markdown' },
    ]
    for (const project of projects) {
      if (project.id !== current || !granted.has(project.id)) continue
      const prefix = `yfe://project/${encodeURIComponent(project.id)}`
      resources.push(
        { uri: `${prefix}/bible`, name: `《${project.name}》设定圣经`, description: '作品信息、分卷、世界设定与设定卡概览。', mimeType: 'text/markdown' },
        { uri: `${prefix}/characters`, name: `《${project.name}》角色档案`, description: '角色卡与角色关系（不含 D 级与内部字段）。', mimeType: 'text/markdown' },
        { uri: `${prefix}/foreshadows`, name: `《${project.name}》伏笔追踪`, description: '伏笔条目与状态（不含 D 级）。', mimeType: 'text/markdown' },
      )
      const chapters = (await deps.getChapters())
        .filter(item => item.projectId === project.id)
        .sort((a, b) => (a.volumeId ?? '').localeCompare(b.volumeId ?? '') || a.order - b.order)
        .slice(0, MAX_CHAPTER_RESOURCES)
      for (const chapter of chapters) {
        resources.push({
          uri: `${prefix}/chapter/${encodeURIComponent(chapter.id)}`,
          name: `${project.name} · ${chapter.title || chapter.id}`,
          description: '章节正文（已保存版本）。',
          mimeType: 'text/markdown',
        })
      }
    }
    return { ok: true, value: { resources } }
  }

  async function readMcpResource(args: Record<string, unknown>, scope: AgentScope): Promise<AgentToolResult> {
    const uri = str(args, 'uri', 512)
    const ref = parseResourceUri(uri)
    if (!ref) return fail('NOT_FOUND', `未知资源 URI：${uri}`)
    if (ref.kind === 'projects') {
      return { ok: true, value: { uri, mimeType: 'text/markdown', text: await renderProjects(scope) } }
    }
    if (!scope.projects.some(item => item.projectId === ref.projectId)) {
      return fail('SCOPE_DENIED', `当前连接未授权项目：${ref.projectId}。请在引擎「模型设置 → Agent 连接」中授权后再读取。`)
    }
    const project = await projectOf(ref.projectId)
    if ('ok' in project) return project
    const owner = deps.captureOwner(ref.projectId)
    owner.assertCurrent()
    if (ref.kind === 'chapter') return renderChapter(project, owner, ref.chapterId)
    const text = ref.kind === 'bible'
      ? await renderBible(project, owner)
      : ref.kind === 'characters'
        ? await renderCharacters(project, owner)
        : await renderForeshadows(project, owner)
    owner.assertCurrent()
    return { ok: true, value: { uri, mimeType: 'text/markdown', text } }
  }

  return { listMcpResources, readMcpResource }
}
