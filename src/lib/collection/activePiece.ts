/**
 * 合集项目 · 当前篇目（界面态，4.1.0）。
 *
 * · 只存本机 `uiPrefs`（`yfe-ui:collection-piece:<projectId>`），不进项目数据、不参与云同步；
 * · 只作为界面筛选 / 新建条目的默认归属；**AI 与后台任务不得读这里** —— 它们必须显式接收
 *   `pieceId`（有焦点章时由章节所在卷派生）。
 * · 切换篇目时广播 `yfe:active-piece-changed`，已挂载的设定页 / 检索页据刷新重载。
 */
import { useEffect, useState } from 'react'
import { readTextPref, writeTextPref } from '@/lib/settings/uiPrefs'

export const ACTIVE_PIECE_EVENT = 'yfe:active-piece-changed'

export function activePiecePrefKey(projectId: string): string {
  return `collection-piece:${projectId}`
}

export function readActivePieceId(projectId: string): string {
  if (!projectId) return ''
  return (readTextPref(activePiecePrefKey(projectId)) ?? '').trim()
}

export function writeActivePieceId(projectId: string, pieceId: string): void {
  if (!projectId) return
  const next = (pieceId ?? '').trim()
  if (readActivePieceId(projectId) === next) return
  writeTextPref(activePiecePrefKey(projectId), next)
  if (typeof window !== 'undefined') {
    try {
      window.dispatchEvent(new CustomEvent(ACTIVE_PIECE_EVENT, { detail: { projectId, pieceId: next } }))
    } catch { /* 广播失败只影响其他已挂载视图，不阻断本次切换 */ }
  }
}

/** React 订阅：当前篇目变化时重渲染并返回最新 id（未选返回 ''） */
export function useActivePieceId(projectId: string | null | undefined): string {
  const pid = projectId ?? ''
  const [pieceId, setPieceId] = useState(() => readActivePieceId(pid))
  useEffect(() => {
    setPieceId(readActivePieceId(pid))
    if (typeof window === 'undefined') return
    const onChange = (e: Event) => {
      const d = (e as CustomEvent<{ projectId?: string; pieceId?: string }>).detail
      if (!d || d.projectId !== pid) return
      setPieceId((d.pieceId ?? '').trim())
    }
    const onStorage = (e: StorageEvent) => {
      if (e.key && e.key.endsWith(activePiecePrefKey(pid))) setPieceId(readActivePieceId(pid))
    }
    window.addEventListener(ACTIVE_PIECE_EVENT, onChange)
    window.addEventListener('storage', onStorage)
    return () => {
      window.removeEventListener(ACTIVE_PIECE_EVENT, onChange)
      window.removeEventListener('storage', onStorage)
    }
  }, [pid])
  return pieceId
}
