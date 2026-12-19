/**
 * 正文选区摘录 · 落库编排（4.0 · Phase D · D-2）
 *
 * 只做「读上下文 → 调纯函数 → 写库 → 回报」，不做 UI；
 * 失败一律返回 `{ ok:false, error }`（不抛给界面），正文选区由编辑器自身保留/撤销栈兜底，不丢文本。
 * 🔴 参考资料走 `importDoc`（sourceType 沿用 'paste'，默认 enabled:false，防自动注入）。
 */
import * as db from '@/lib/db'
import { getTab } from '@/lib/schema'
import { nextAutoCode } from '@/lib/ai/autoCode'
import { uid } from '@/lib/app/id'
import { importDoc, listDocs } from '@/lib/search/knowledgeBase'
import { normalizeKbTags } from '@/lib/search/kbMeta'
import {
  defaultKbCaptureTitle, findCaptureDuplicatePeers, formatCaptureSource, kbCapturePrecheck,
  normalizeSelection, planIdeaCapture,
} from '@/lib/editor/selectionCapture'
import type { TableRow } from '@/lib/types'

export interface CaptureContextInfo {
  projectId: string
  bookTitle: string
  chapterNo: number
  chapterTitle: string
  /** 预填来源文案（如《书名》第 12 章 · 雪夜） */
  sourceLabel: string
}

/** 读当前项目名与章节信息，拼出来源文案（读不到不抛，逐项回落） */
export async function loadCaptureContext(projectId: string, chapterId?: string | null): Promise<CaptureContextInfo> {
  let bookTitle = ''
  let chapterNo = 0
  let chapterTitle = ''
  try {
    const proj = await db.getProject(projectId)
    bookTitle = String(proj?.name ?? '').trim()
  } catch { /* 书名读不到不阻断 */ }
  if (chapterId) {
    try {
      const [chapters, volumes] = await Promise.all([db.getAllChapters(), db.getAllVolumes()])
      const volOrder = new Map(volumes.map(v => [v.id, v.order]))
      const ordered = [...chapters].sort((a, b) =>
        ((volOrder.get(a.volumeId) ?? 0) - (volOrder.get(b.volumeId) ?? 0)) || (a.order - b.order))
      const idx = ordered.findIndex(c => c.id === chapterId)
      if (idx >= 0) { chapterNo = idx + 1; chapterTitle = String(ordered[idx].title ?? '').trim() }
    } catch { /* 章节读不到按无章信息处理 */ }
  }
  return { projectId, bookTitle, chapterNo, chapterTitle, sourceLabel: formatCaptureSource({ bookTitle, chapterNo, chapterTitle }) }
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
