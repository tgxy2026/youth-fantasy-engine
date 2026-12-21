/**
 * 正文编辑器 · AI 原生片段标识状态（4.0.2）
 *
 * - 正文里的 AI 标识走「行内淡化高亮」：AI 伴写采纳、颉文姬续写 / 选区改稿、WCP 续写 / 润色
 *   写入的文本区间记录在 `Chapter.aiSpans`，由 CM6 `deco-ai-span` 绘制。
 * - 与结构化字段不同：**正文不弹确认框** —— 作者只要手动改到某段 AI 文本，该段标识立即自动移除
 *   （`updateAiSpansOnEdit`），其余未动到的片段照常保留 / 平移。
 * - 保存路径在 `useNovelEditorModel` 各落库出口调用 `withSpans` 写回 `aiSpans`；空数组时不写该字段。
 */
import { useCallback, useRef, useState } from 'react'
import type { AiModeTag, AiTextSpan, Chapter } from '@/lib/types'
import { insertAiSpanNoShift, normalizeAiSpans, totalAiSpanChars, updateAiSpansOnEdit } from '@/lib/ai/aiOrigin'

export interface AiInsertRange {
  start: number
  end: number
  mode: AiModeTag
}

function sameSpans(a: readonly AiTextSpan[], b: readonly AiTextSpan[]): boolean {
  if (a === b) return true
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i].start !== b[i].start || a[i].end !== b[i].end || a[i].mode !== b[i].mode) return false
  }
  return true
}

export function useEditorAiOrigin() {
  const spansRef = useRef<AiTextSpan[]>([])
  const [aiSpans, setAiSpans] = useState<AiTextSpan[]>([])

  const apply = useCallback((next: AiTextSpan[]) => {
    spansRef.current = next
    setAiSpans(next)
  }, [])

  /** 切章 / 重新载入：按该章已保存的区间恢复 */
  const resetForChapter = useCallback((chapter: Chapter | null, text: string) => {
    apply(normalizeAiSpans(chapter?.aiSpans ?? [], text.length))
  }, [apply])

  /** 普通文本变化（打字、粘贴、删除、非 AI 替换）：被改到的 AI 片段自动移除，其余随文本平移 */
  const syncForTextChange = useCallback((oldText: string, newText: string) => {
    if (oldText === newText) return
    const next = updateAiSpansOnEdit(spansRef.current, oldText, newText)
    if (sameSpans(next, spansRef.current)) return
    apply(next)
  }, [apply])

  /** 文本已是插入后的内容且旧片段已完成平移时，补记新插入的 AI 区间（如伴写采纳），不再二次平移 */
  const markAiRange = useCallback((start: number, end: number, mode: AiModeTag) => {
    if (!(end > start)) return
    apply(insertAiSpanNoShift(spansRef.current, start, end, mode))
  }, [apply])

  /** AI 插入同时改变了正文（如建议段 / WCP 应用）：先按 diff 平移旧片段，再并入新 AI 区间（避免双重平移） */
  const applyAiInsert = useCallback((oldText: string, newText: string, insert: AiInsertRange) => {
    const shifted = updateAiSpansOnEdit(spansRef.current, oldText, newText)
    const next = insert.end > insert.start ? insertAiSpanNoShift(shifted, insert.start, insert.end, insert.mode) : shifted
    apply(next)
  }, [apply])

  const clearSpans = useCallback(() => {
    if (spansRef.current.length) apply([])
  }, [apply])

  /** 落库前把当前 AI 区间附加到待保存章节对象；没有区间时不写该可选字段 */
  const withSpans = useCallback((ch: Chapter): Chapter => {
    const spans = normalizeAiSpans(spansRef.current, (ch.content ?? '').length)
    if (!spans.length) {
      if (!('aiSpans' in ch)) return ch
      const rest: Chapter = { ...ch }
      delete rest.aiSpans
      return rest
    }
    return { ...ch, aiSpans: spans }
  }, [])

  return {
    aiSpans, spansRef, aiSpanChars: totalAiSpanChars(aiSpans),
    resetForChapter, syncForTextChange, markAiRange, applyAiInsert, clearSpans, withSpans,
  }
}
