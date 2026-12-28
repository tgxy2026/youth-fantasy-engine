import type { ClipboardEvent as ReactClipboardEvent, MutableRefObject, RefObject } from 'react'
import { indentBlock, outdentBlock, indentForNewLine, normalizePastedText, type IndentUnit } from '@/lib/editor/indent'
import { planSceneBreakReplace } from '@/lib/editor/textTools'
import { readBoolPref } from '@/lib/settings/uiPrefs'
import type { EditorSurface } from '@/lib/editor/editorSurface'

interface Opts {
  taRef: RefObject<EditorSurface | null>
  selRef: MutableRefObject<{ start: number; end: number } | null>
  indentUnit: IndentUnit
  pasteNormalize: boolean
  updateContent: (content: string) => void
}

/** 编辑器原生 CM6 撤销栈写入、Tab 缩进、回车续缩进与粘贴归一 */
export function useEditorTextFormat({
  taRef, selRef, indentUnit, pasteNormalize, updateContent,
}: Opts) {
  const replaceAllText = (next: string) => {
    const ta = taRef.current
    if (!ta) { updateContent(next); return }
    const caretBefore = ta.selectionStart ?? 0
    ta.focus()
    const pos = Math.min(caretBefore, next.length)
    ta.replaceRange(0, ta.value.length, next, pos, pos)
    selRef.current = { start: pos, end: pos }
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
    if (s0 === s1) {
      const nextCaret = Math.max(blockStart, Math.min(blockStart + next.length, s0 + (next.length - block.length)))
      ta.replaceRange(blockStart, blockEnd, next, nextCaret, nextCaret)
      selRef.current = { start: nextCaret, end: nextCaret }
    } else {
      ta.replaceRange(blockStart, blockEnd, next, blockStart, blockStart + next.length)
      selRef.current = { start: blockStart, end: blockStart + next.length }
    }
  }

  const insertNewlineWithIndent = () => {
    const ta = taRef.current
    if (!ta) return
    const v = ta.value
    const s0 = ta.selectionStart, s1 = ta.selectionEnd
    if (s0 === s1 && readBoolPref('editor-scene-break-auto', true)) {
      const sb = planSceneBreakReplace(v, s0)
      if (sb) {
        const text = sb.text + '\n'
        ta.focus()
        const caret = sb.start + text.length
        ta.replaceRange(sb.start, sb.end, text, caret, caret, true)
        selRef.current = { start: caret, end: caret }
        return
      }
    }
    const lineStart = v.lastIndexOf('\n', s0 - 1) + 1
    const indent = indentForNewLine(v.slice(lineStart, s0))
    const text = '\n' + indent
    ta.focus()
    const caret = s0 + text.length
    ta.replaceRange(s0, s1, text, caret, caret)
  }

  /** 4.1.6 (M6)：整行 *** 或 --- 按空格时替换为场景分隔符（可 Ctrl+Z 一步退回） */
  const tryConvertSceneBreakOnSpace = (): boolean => {
    const ta = taRef.current
    if (!ta || !readBoolPref('editor-scene-break-auto', true)) return false
    if (ta.selectionStart !== ta.selectionEnd) return false
    const sb = planSceneBreakReplace(ta.value, ta.selectionStart)
    if (!sb) return false
    ta.focus()
    const caret = sb.start + sb.text.length
    ta.replaceRange(sb.start, sb.end, sb.text, caret, caret, true)
    selRef.current = { start: caret, end: caret }
    return true
  }

  const handlePaste = (e: ClipboardEvent | ReactClipboardEvent<HTMLElement>) => {
    if (!pasteNormalize) return
    const text = e.clipboardData?.getData('text/plain')
    if (!text || !text.includes('\n')) return
    const ta = taRef.current
    if (!ta) return
    const normalized = normalizePastedText(text, indentUnit)
    if (normalized === text) return
    e.preventDefault()
    const s0 = ta.selectionStart, s1 = ta.selectionEnd
    const caret = s0 + normalized.length
    ta.replaceRange(s0, s1, normalized, caret, caret)
  }

  return { replaceAllText, applyIndent, insertNewlineWithIndent, tryConvertSceneBreakOnSpace, handlePaste }
}
