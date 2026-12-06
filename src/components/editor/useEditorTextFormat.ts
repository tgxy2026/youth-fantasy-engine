import type { ClipboardEvent as ReactClipboardEvent, MutableRefObject, RefObject } from 'react'
import { indentBlock, outdentBlock, indentForNewLine, normalizePastedText, type IndentUnit } from '@/lib/editor/indent'

interface Opts {
  taRef: RefObject<HTMLTextAreaElement | null>
  selRef: MutableRefObject<{ start: number; end: number } | null>
  indentUnit: IndentUnit
  pasteNormalize: boolean
  updateContent: (content: string) => void
  onContentChange: (value: string) => void
}

/** 编辑器原生撤销栈写入、Tab 缩进、回车续缩进与粘贴归一 */
export function useEditorTextFormat({
  taRef, selRef, indentUnit, pasteNormalize, updateContent, onContentChange,
}: Opts) {
  const replaceAllText = (next: string) => {
    const ta = taRef.current
    if (!ta) { updateContent(next); return }
    const caretBefore = ta.selectionStart ?? 0
    ta.focus()
    ta.setSelectionRange(0, ta.value.length)
    let ok = false
    try { ok = document.execCommand('insertText', false, next) } catch { ok = false }
    if (!ok) ta.setRangeText(next, 0, ta.value.length, 'end')
    const pos = Math.min(caretBefore, ta.value.length)
    ta.setSelectionRange(pos, pos)
    selRef.current = { start: pos, end: pos }
    onContentChange(ta.value)
  }

  const applyIndent = (dir: 'in' | 'out') => {
    const ta = taRef.current
    if (!ta) return
    const v = ta.value
    const s0 = ta.selectionStart, s1 = ta.selectionEnd
    const blockStart = v.lastIndexOf('\n', s0 - 1) + 1
    let blockEnd = v.indexOf('\n', s1)
    if (blockEnd === -1) blockEnd = v.length
    if (s1 > s0 && v[s1 - 1] === '\n') blockEnd = s1 - 1
    const block = v.slice(blockStart, blockEnd)
    const next = dir === 'in' ? indentBlock(block, indentUnit) : outdentBlock(block, indentUnit)
    if (next === block) return
    ta.focus()
    ta.setSelectionRange(blockStart, blockEnd)
    let ok = false
    try { ok = document.execCommand('insertText', false, next) } catch { ok = false }
    if (!ok) ta.setRangeText(next, blockStart, blockEnd, 'end')
    ta.setSelectionRange(blockStart, blockStart + next.length)
    selRef.current = { start: blockStart, end: blockStart + next.length }
    onContentChange(ta.value)
  }

  const insertNewlineWithIndent = () => {
    const ta = taRef.current
    if (!ta) return
    const v = ta.value
    const s0 = ta.selectionStart, s1 = ta.selectionEnd
    const lineStart = v.lastIndexOf('\n', s0 - 1) + 1
    const indent = indentForNewLine(v.slice(lineStart, s0))
    const text = '\n' + indent
    ta.focus()
    let ok = false
    try { ok = document.execCommand('insertText', false, text) } catch { ok = false }
    if (!ok) ta.setRangeText(text, s0, s1, 'end')
    onContentChange(ta.value)
  }

  const handlePaste = (e: ReactClipboardEvent<HTMLTextAreaElement>) => {
    if (!pasteNormalize) return
    const text = e.clipboardData.getData('text/plain')
    if (!text || !text.includes('\n')) return
    const ta = taRef.current
    if (!ta) return
    const normalized = normalizePastedText(text, indentUnit)
    if (normalized === text) return
    e.preventDefault()
    let ok = false
    try { ok = document.execCommand('insertText', false, normalized) } catch { ok = false }
    if (!ok) ta.setRangeText(normalized, ta.selectionStart, ta.selectionEnd, 'end')
    onContentChange(ta.value)
  }

  return { replaceAllText, applyIndent, insertNewlineWithIndent, handlePaste }
}

/** 经 execCommand('insertText') 差分写入控制态文本框，保留浏览器原生 Ctrl+Z 撤销栈 */
export function applyControlledInsert(
  ta: HTMLTextAreaElement,
  nextValue: string,
  onContentChange: (value: string) => void,
) {
  const cur = ta.value
  let p0 = 0
  while (p0 < cur.length && p0 < nextValue.length && cur[p0] === nextValue[p0]) p0++
  let s0 = 0
  while (
    s0 < cur.length - p0
    && s0 < nextValue.length - p0
    && cur[cur.length - 1 - s0] === nextValue[nextValue.length - 1 - s0]
  ) s0++
  ta.focus()
  ta.setSelectionRange(p0, cur.length - s0)
  let inserted = false
  try { inserted = document.execCommand('insertText', false, nextValue.slice(p0, nextValue.length - s0)) } catch { inserted = false }
  onContentChange(inserted ? ta.value : nextValue)
}
