/**
 * 正文选区摘录 · 落库编排（4.0 · Phase D · D-2）
 *
 * 只做「读上下文 → 调纯函数 → 写库 → 回报」，不做 UI；
 * 失败一律返回 `{ ok:false, error }`（不抛给界面），正文选区由编辑器自身保留/撤销栈兜底，不丢文本。
 * 🔴 参考资料走 `importDoc`（sourceType 沿用 'paste'，默认 enabled:false，防自动注入）。
 */
import * as db from '@/lib/db'
import { TABS, getTab } from '@/lib/schema'
import { nextAutoCode } from '@/lib/ai/autoCode'
import { uid } from '@/lib/app/id'
import { importDoc, listDocs } from '@/lib/search/knowledgeBase'
import { normalizeKbTags } from '@/lib/search/kbMeta'
import { readActivePieceId } from '@/lib/collection/activePiece'
import { PIECE_SCOPE_KEY } from '@/lib/collection/scope'
import {
  defaultKbCaptureTitle, findCaptureDuplicatePeers, formatCaptureSource, kbCapturePrecheck,
  normalizeSelection, planIdeaCapture,
} from '@/lib/editor/selectionCapture'
import type { CardRecord, CollectionKind, TableRow } from '@/lib/types'

export interface CaptureContextInfo {
  projectId: string
  bookTitle: string
  chapterNo: number
  chapterTitle: string
  /** 预填来源文案（如《书名》第 12 章 · 雪夜） */
  sourceLabel: string
  /** 4.1.6 (M1)：项目形态与当前篇目（用于短篇合集严格归属、散文合集隐藏设定入口） */
  collectionKind?: CollectionKind | null
  activePieceId?: string
}

/** 读当前项目名与章节信息，拼出来源文案（读不到不抛，逐项回落） */
export async function loadCaptureContext(projectId: string, chapterId?: string | null): Promise<CaptureContextInfo> {
  let bookTitle = ''
  let chapterNo = 0
  let chapterTitle = ''
  let collectionKind: CollectionKind | null = null
  try {
    const proj = await db.getProject(projectId)
    bookTitle = String(proj?.name ?? '').trim()
    collectionKind = proj?.collection?.kind ?? null
  } catch { /* 书名读不到不阻断 */ }
  let activePieceId = collectionKind === 'short-story' ? readActivePieceId(projectId) : ''
  if (chapterId) {
    try {
      const [chapters, volumes] = await Promise.all([db.getAllChapters(), db.getAllVolumes()])
      const volOrder = new Map(volumes.map(v => [v.id, v.order]))
      const ordered = [...chapters].sort((a, b) =>
        ((volOrder.get(a.volumeId) ?? 0) - (volOrder.get(b.volumeId) ?? 0)) || (a.order - b.order))
      const idx = ordered.findIndex(c => c.id === chapterId)
      if (idx >= 0) {
        chapterNo = idx + 1
        chapterTitle = String(ordered[idx].title ?? '').trim()
        if (collectionKind === 'short-story' && ordered[idx].volumeId) activePieceId = ordered[idx].volumeId
      }
    } catch { /* 章节读不到按无章信息处理 */ }
  }
  return {
    projectId, bookTitle, chapterNo, chapterTitle,
    sourceLabel: formatCaptureSource({ bookTitle, chapterNo, chapterTitle }),
    collectionKind,
    activePieceId,
  }
}

export interface SaveIdeaResult {
  ok: boolean
  code?: string
  /** 近似重复的既有条目标签（只提示，保存仍成功） */
  dupPeers?: string[]
  error?: string
}

/** 把选区存为一条「灵感素材」（编号走 nextAutoCode；近似重复只回报不拦截） */
export async function saveSelectionAsIdea(input: {
  projectId: string
  text: string
  type?: string
  source: string
}): Promise<SaveIdeaResult> {
  const text = normalizeSelection(input.text)
  if (!text) return { ok: false, error: '选区是空的，没有可保存的内容' }
  const columns = (getTab('ideas')?.columns ?? []).map(c => c.name)
  const plan = planIdeaCapture({ text, type: input.type, source: input.source, columns })
  if (!plan.ok) return { ok: false, error: plan.reason }
  try {
    const rows = await db.getTableRowsFor(input.projectId, 'ideas')
    const dupPeers = findCaptureDuplicatePeers(text, rows.map(r => ({
      id: r.id, code: String(r.data['编号'] ?? ''), text: String(r.data['内容'] ?? ''),
    })))
    const code = nextAutoCode('ideas', rows)
    const fields: Record<string, string> = { ...plan.fields }
    if (columns.includes('编号')) fields['编号'] = code
    const order = rows.reduce((m, r) => Math.max(m, Number(r.order) || 0), 0) + 1
    const row: TableRow = { id: uid(), projectId: input.projectId, tabId: 'ideas', order, data: fields }
    await db.saveTableRow(row)
    return { ok: true, code, ...(dupPeers.length ? { dupPeers } : {}) }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
}

export interface SaveKbResult {
  ok: boolean
  docId?: string
  title?: string
  truncated?: boolean
  error?: string
}

/** 把选区存为一篇「参考资料」（默认未启用；超上限直接拒绝、超长如实标记截断） */
export async function saveSelectionAsKb(input: {
  projectId: string
  text: string
  title?: string
  source: string
  tags?: string | string[]
}): Promise<SaveKbResult> {
  const text = normalizeSelection(input.text)
  try {
    const existing = await listDocs(input.projectId)
    const pre = kbCapturePrecheck({ docCount: existing.length, textLength: text.length })
    if (!pre.ok) return { ok: false, error: pre.error ?? '无法保存' }
    const title = String(input.title ?? '').trim().slice(0, 80) || defaultKbCaptureTitle(input.source)
    const tags = normalizeKbTags(input.tags)
    const r = await importDoc({
      projectId: input.projectId,
      title,
      text,
      sourceType: 'paste',
      enabled: false,
      source: input.source,
      ...(tags ? { tags } : {}),
    })
    if (!r.ok) return { ok: false, error: r.error ?? '导入失败' }
    return { ok: true, docId: r.doc?.id, title, ...(r.truncated === true || pre.truncated === true ? { truncated: true } : {}) }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
}

// ============ 4.1.6 (M1)：选区一键建角色卡 / 设定条目 ============
export const CHARACTER_CAPTURE_TABS = [
  { id: 'char-main', label: '主要角色' },
  { id: 'char-secondary', label: '次要角色' },
  { id: 'char-npc', label: 'NPC角色' },
] as const

export interface SettingCaptureTarget {
  tabId: string
  name: string
  nameCol: string
  noteCol?: string
}

/** 读取可用于「选区建设定」的世界构建表格型页签 */
export function listSettingCaptureTargets(): SettingCaptureTarget[] {
  const EXCLUDE = new Set(['ideas', 'progress', 'foreshadow', 'chapter-master', 'timeline-table'])
  return TABS
    .filter(t => t.type === 'table' && t.group === '世界构建' && !EXCLUDE.has(t.id) && (t.columns?.length ?? 0) > 0)
    .map(t => {
      const cols = (t.columns ?? []).filter(c => !c.hidden).map(c => c.name)
      const nameCol = cols.find(n => /名称|名字|名号|标题|势力名|地点名/.test(n)) ?? cols[0] ?? ''
      const noteCol = cols.find(n => /备注|说明|简介|描述|来源/.test(n))
      return { tabId: t.id, name: t.name, nameCol, ...(noteCol ? { noteCol } : {}) }
    })
    .filter(x => x.nameCol)
}

/** 规范化选区实体名称：去掉首尾空白与成对引号，限长 24 字 */
export function normalizeEntityCaptureName(raw: string): { name: string; truncated: boolean } {
  let s = normalizeSelection(raw).replace(/\s+/g, ' ')
  s = s.replace(/^[“"「『《（(]+|[”"」』》）)]+$/g, '').trim()
  if (s.length > 24) return { name: s.slice(0, 24).trim(), truncated: true }
  return { name: s, truncated: false }
}

export interface SaveEntityResult {
  ok: boolean
  id?: string
  name?: string
  duplicate?: boolean
  truncated?: boolean
  error?: string
}

/** 把选中词新建为角色卡（短篇合集强制绑定 activePieceId；同名拦截不静默建重） */
export async function saveSelectionAsCharacter(input: {
  projectId: string
  tabId: string
  rawName: string
  source: string
  collectionKind?: CollectionKind | null
  activePieceId?: string
}): Promise<SaveEntityResult> {
  if (input.collectionKind === 'essay') return { ok: false, error: '散文·诗歌合集不支持角色卡' }
  if (input.collectionKind === 'short-story' && !input.activePieceId) {
    return { ok: false, error: '短篇合集请先打开具体篇目后再新建角色卡' }
  }
  const { name, truncated } = normalizeEntityCaptureName(input.rawName)
  if (!name) return { ok: false, error: '选区为空或没有可用名称' }
  try {
    const existing = await db.getCardRecordsFor(input.projectId, input.tabId)
    const scoped = input.collectionKind === 'short-story'
      ? existing.filter(r => r.data?.[PIECE_SCOPE_KEY] === input.activePieceId)
      : existing
    if (scoped.some(r => r.name.trim() === name)) {
      return { ok: false, duplicate: true, name, error: `已存在角色「${name}」` }
    }
    const tab = getTab(input.tabId)
    const data: Record<string, string> = {}
    const fields = (tab?.modules ?? []).flatMap(m => m.fields.map(f => ({ key: `${m.name}::${f.name}`, label: f.name })))
    const nameField = fields.find(f => f.label === '姓名' || f.label === '名称' || f.label === '角色名')
    if (nameField) data[nameField.key] = name
    const noteField = fields.find(f => /初登场|备注|简介|来源/.test(f.label))
    if (noteField && input.source) data[noteField.key] = `来源：${input.source}`
    if (input.collectionKind === 'short-story' && input.activePieceId) {
      data[PIECE_SCOPE_KEY] = input.activePieceId
    }
    const order = existing.reduce((m, r) => Math.max(m, Number(r.order) || 0), 0) + 1
    const rec: CardRecord = {
      id: uid(),
      projectId: input.projectId,
      tabId: input.tabId,
      name,
      data,
      order,
      createdAt: Date.now(),
    }
    await db.saveCardRecord(rec)
    window.dispatchEvent(new Event('yfe:refs-changed'))
    return { ok: true, id: rec.id, name, ...(truncated ? { truncated: true } : {}) }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
}

/** 把选中词新建为世界构建设定表条目（短篇合集强制绑定 activePieceId；同名拦截不静默建重） */
export async function saveSelectionAsSetting(input: {
  projectId: string
  tabId: string
  rawName: string
  source: string
  collectionKind?: CollectionKind | null
  activePieceId?: string
}): Promise<SaveEntityResult> {
  if (input.collectionKind === 'essay') return { ok: false, error: '散文·诗歌合集不支持设定条目' }
  if (input.collectionKind === 'short-story' && !input.activePieceId) {
    return { ok: false, error: '短篇合集请先打开具体篇目后再新建设定条目' }
  }
  const target = listSettingCaptureTargets().find(t => t.tabId === input.tabId)
  if (!target) return { ok: false, error: '未找到可用的设定表' }
  const { name, truncated } = normalizeEntityCaptureName(input.rawName)
  if (!name) return { ok: false, error: '选区为空或没有可用名称' }
  try {
    const rows = await db.getTableRowsFor(input.projectId, input.tabId)
    const scoped = input.collectionKind === 'short-story'
      ? rows.filter(r => r.data?.[PIECE_SCOPE_KEY] === input.activePieceId)
      : rows
    if (scoped.some(r => String(r.data?.[target.nameCol] ?? '').trim() === name)) {
      return { ok: false, duplicate: true, name, error: `「${target.name}」中已存在「${name}」` }
    }
    const cols = (getTab(input.tabId)?.columns ?? []).map(c => c.name)
    const data: Record<string, string> = { [target.nameCol]: name }
    if (cols.includes('编号')) data['编号'] = nextAutoCode(input.tabId, rows)
    if (target.noteCol && input.source) data[target.noteCol] = `来源：${input.source}`
    if (input.collectionKind === 'short-story' && input.activePieceId) {
      data[PIECE_SCOPE_KEY] = input.activePieceId
    }
    const order = rows.reduce((m, r) => Math.max(m, Number(r.order) || 0), 0) + 1
    const row: TableRow = { id: uid(), projectId: input.projectId, tabId: input.tabId, order, data }
    await db.saveTableRow(row)
    window.dispatchEvent(new Event('yfe:refs-changed'))
    return { ok: true, id: row.id, name, ...(truncated ? { truncated: true } : {}) }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
}
