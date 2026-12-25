/**
 * 合集篇目档案的纯函数层（4.1.0）。
 *
 * 篇目档案复用 `Volume` 的可选字段：状态 `pieceStatus` / 目标字数 `targetWords` /
 * 标签 `tags` / 备注 `pieceNotes`；未填写的一律不落空键（老数据与普通项目不受影响）。
 * 🔴 这里不读写库、不做权限判断；界面只经 `applyProfileToVolume` 生成新卷对象。
 */
import type { Volume } from '@/lib/types'

export const PIECE_STATUSES = ['构思', '草稿', '修改', '完稿', '已发布'] as const
export type PieceStatus = (typeof PIECE_STATUSES)[number]

/** 状态圆点颜色（与章节状态同色系；侧栏篇目菜单用） */
export const PIECE_STATUS_DOT: Record<PieceStatus, string> = {
  '构思': 'bg-ink-500',
  '草稿': 'bg-amber',
  '修改': 'bg-orange-400',
  '完稿': 'bg-emerald-400',
  '已发布': 'bg-emerald-500',
}

export interface PieceProfileForm {
  status: string
  targetWords: string
  tags: string
  notes: string
}

/** 由现有篇目生成编辑表单初值 */
export function profileFormOf(vol: Pick<Volume, 'pieceStatus' | 'targetWords' | 'tags' | 'pieceNotes'> | null | undefined): PieceProfileForm {
  return {
    status: vol?.pieceStatus && (PIECE_STATUSES as readonly string[]).includes(vol.pieceStatus) ? vol.pieceStatus : '',
    targetWords: typeof vol?.targetWords === 'number' && vol.targetWords > 0 ? String(vol.targetWords) : '',
    tags: (vol?.tags ?? []).join('、'),
    notes: vol?.pieceNotes ?? '',
  }
}

/** 标签输入：支持中英文逗号 / 顿号 / 分号 / 换行分隔；去空、去重、保序 */
export function parseTagInput(raw: string): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const part of String(raw ?? '').split(/[,，、;；\n]+/)) {
    const t = part.trim()
    if (!t || seen.has(t)) continue
    seen.add(t)
    out.push(t)
  }
  return out
}

/** 目标字数：空 / 非法 / ≤0 → undefined（不写字段）；否则取正整数 */
export function parseTargetWords(raw: string): number | undefined {
  const s = String(raw ?? '').trim()
  if (!s) return undefined
  const n = Number(s)
  if (!Number.isFinite(n) || n <= 0) return undefined
  return Math.min(100_000_000, Math.round(n))
}

/** 表单里目标字数是否非法（非空但不是正数） */
export function isTargetWordsInvalid(raw: string): boolean {
  const s = String(raw ?? '').trim()
  if (!s) return false
  return parseTargetWords(s) === undefined
}

/** 应用表单到篇目（返回新对象；清空字段时显式去掉键，不保留 undefined 空壳） */
export function applyProfileToVolume(vol: Volume, form: PieceProfileForm): Volume {
  const next: Volume = { ...vol }
  const status = form.status.trim()
  if (status && (PIECE_STATUSES as readonly string[]).includes(status)) next.pieceStatus = status as PieceStatus
  else delete next.pieceStatus

  const target = parseTargetWords(form.targetWords)
  if (target === undefined) delete next.targetWords
  else next.targetWords = target

  const tags = parseTagInput(form.tags)
  if (tags.length > 0) next.tags = tags
  else delete next.tags

  const notes = form.notes.trim()
  if (notes) next.pieceNotes = notes
  else delete next.pieceNotes
  return next
}

/** 列表/标题上的一行摘要（状态 · 进度 · 标签；空字段不显示） */
export function profileSummaryOf(vol: Pick<Volume, 'pieceStatus' | 'targetWords' | 'tags' | 'pieceNotes'>, wordCount?: number): string {
  const parts: string[] = []
  if (vol.pieceStatus) parts.push(`状态：${vol.pieceStatus}`)
  if (typeof vol.targetWords === 'number' && vol.targetWords > 0) {
    parts.push(typeof wordCount === 'number'
      ? `字数：${wordCount.toLocaleString()} / 目标 ${vol.targetWords.toLocaleString()}`
      : `目标 ${vol.targetWords.toLocaleString()} 字`)
  }
  if ((vol.tags ?? []).length) parts.push(`标签：${(vol.tags ?? []).join('、')}`)
  if (vol.pieceNotes) parts.push(`备注：${vol.pieceNotes}`)
  return parts.join(' · ')
}
