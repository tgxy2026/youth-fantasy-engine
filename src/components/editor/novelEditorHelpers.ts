/**
 * 正文编辑器的**纯函数、常量与模块级类型**（从 `useNovelEditorModel.ts` 拆出来的，2026-09-19 D4-2）。
 *
 * 【为什么单独成文件】它们是模块级件、不碰 React 状态，被模型与辅助 hooks 共用：
 *   · 卷/章重排算法 —— 拖拽排序与序号重排共用；
 *   · ghost 常量 —— 伴写防抖/缓存/熔断阈值；
 *   · `measureCaretPopup` —— 基于 `EditorSurface` 测量浮层定位（兼容 80%–160% 缩放）。
 */
import type { Volume, Chapter } from '@/lib/types'
import type { OwnedOperation } from '@/lib/storage/ownedOperation'
import type { EditorSurface } from '@/lib/editor/editorSurface'
import { chapterSeqMap, flattenChapters, flattenAll } from '@/lib/outline/chapterSeq'
import { syncChapterMaster } from '@/lib/outline/chapterMaster'

export type { RefName } from '@/lib/editor/decorations'

// ---- AI 伴写（2.2.0）常量 ----
/** 停笔多久才请求。本地 27B 出一句话约 1~3s，太快会在正常停顿处疯狂起请求 */
export const GHOST_DEBOUNCE_MS = 800
/** 取光标前多少字作前文：两三千字足够带稳语气、人称与专名，再多是浪费上下文窗口 */
export const GHOST_CONTEXT_CHARS = 2000
/** 连续失败多少次自动静默禁用（避免每次停笔都白等一轮超时） */
export const GHOST_MAX_FAILS = 3
/** 同前文缓存上限（LRU） */
export const GHOST_CACHE_MAX = 20

/**
 * 全书顺序的章节平铺：卷按 order、卷内章按 order（同一口径也见于编辑器模型的 flat）。
 * 伴写取「上一章」必须走这个顺序 —— 跨卷时上一章＝上一卷的最后一章，而不是同卷的上一章。
 */
export function orderedChapters(vols: Volume[], chs: Chapter[]): Chapter[] {
  // 🔴 真源是 `chapterSeq.flattenAll`（卷按 order → 章按 order → 孤儿章垫底）。
  //    2026-10-17 收敛：此处原本手写了一份同款展平（还额外重复了「卷要先排」的注释），
  //    与导出 / AI 上下文 / 酒馆三处的口径各自漂移（孤儿章有的丢、有的不排序）。
  //    保留本函数只为兼容既有调用点，行为与 flattenAll 完全一致。
  return flattenAll(vols, chs)
}

/**
 * 伴写前文拼上一章（2026-09-28 · 章首语境补齐）：当前章光标前不足 limit 字时，
 * 用上一章末尾补齐差额，凑满 limit 字作上文 —— 章首几行字也能带稳上一章的语气、人称与情节惯性。
 * 当前章前文够长 / 上一章无正文（第一卷第一章、上一章还没写）时原样返回，行为与旧版零差异。
 */
export function stitchGhostBefore(currentBefore: string, prevTail: string, limit = GHOST_CONTEXT_CHARS): string {
  if (currentBefore.length >= limit || !prevTail) return currentBefore
  return prevTail.slice(-(limit - currentBefore.length)) + currentBefore
}


/**
 * v1.6.3：卷/章拖拽排序的纯计算函数（不触碰状态/存储，便于复用）。
 * order 字段决定排序；跨卷移动章节须同时改 volumeId + order。
 */
export function reorderVolumes(vols: Volume[], dragId: string, overId: string, pos: 'before' | 'after'): Volume[] {
  if (dragId === overId) return vols
  const sorted = [...vols].sort((a, b) => a.order - b.order)
  const fromIdx = sorted.findIndex(v => v.id === dragId)
  if (fromIdx < 0) return vols
  const [moved] = sorted.splice(fromIdx, 1)
  let toIdx = sorted.findIndex(v => v.id === overId)
  if (toIdx < 0) return vols
  if (pos === 'after') toIdx++
  sorted.splice(toIdx, 0, moved)
  return sorted.map((v, i) => ({ ...v, order: i }))
}

export function reorderChapters(chs: Chapter[], dragId: string, overId: string, pos: 'before' | 'after'): Chapter[] {
  if (dragId === overId) return chs
  const sorted = [...chs].sort((a, b) => a.order - b.order)
  const fromIdx = sorted.findIndex(c => c.id === dragId)
  if (fromIdx < 0) return chs
  const [moved] = sorted.splice(fromIdx, 1)
  let toIdx = sorted.findIndex(c => c.id === overId)
  if (toIdx < 0) return chs
  if (pos === 'after') toIdx++
  sorted.splice(toIdx, 0, moved)
  return sorted.map((c, i) => ({ ...c, order: i }))
}

/** 把章节移动（或追加）到目标卷；overId 为 null 表示追加到卷尾 */
export function moveChapterToVolume(ch: Chapter, targetVolId: string, targetChs: Chapter[], overId: string | null, pos: 'before' | 'after'): Chapter[] {
  const sorted = [...targetChs].sort((a, b) => a.order - b.order)
  const moved: Chapter = { ...ch, volumeId: targetVolId }
  if (overId == null) {
    sorted.push(moved)
  } else {
    let toIdx = sorted.findIndex(c => c.id === overId)
    if (toIdx < 0) { sorted.push(moved) }
    else { if (pos === 'after') toIdx++; sorted.splice(toIdx, 0, moved) }
  }
  return sorted.map((c, i) => ({ ...c, volumeId: targetVolId, order: i }))
}

/**
 * 重排后按**全局连续**重算「章节号」（1.9.2 起）。
 * 序号由 (卷序, 章序) 派生，与章节标题无关；标了「不计入序号」的章不占号。
 * 各章仍分别 resync 到自己所在卷的 chapter-vol-<vid> 台账表。
 */
export async function resyncChapterMasterNumbers(vols: Volume[], chs: Chapter[], owner?: OwnedOperation) {
  const seqs = chapterSeqMap(vols, chs)
  const tasks: Promise<void>[] = []
  flattenChapters(vols, chs).forEach((c, i) => {
    tasks.push(syncChapterMaster(c, seqs.get(c.id) ?? 0, i, owner))
  })
  await Promise.all(tasks)
}

/** 通过 `EditorSurface.coordsAtOffset` 测量光标在编辑区内的浮层坐标（内部已完成 UI 缩放折算） */
export function measureCaretPopup(
  editor: EditorSurface | null,
  offset: number,
  popupW: number,
  popupH: number,
  fallback = { left: 16, top: 16 },
): { left: number; top: number } {
  if (!editor) return fallback
  const coords = editor.coordsAtOffset(offset)
  if (!coords) return fallback
  const size = editor.containerSize()
  const left = Math.max(8, Math.min(coords.left, Math.max(8, size.width - popupW)))
  let top = coords.top + coords.height + 4
  // 下方放不下就翻到光标上方；最后仍夹回编辑区，绝不让浮层越出容器
  if (top > size.height - 120 && coords.top > 200) top = coords.top - popupH - 4
  top = Math.max(8, Math.min(top, Math.max(8, size.height - popupH)))
  return { left, top }
}
