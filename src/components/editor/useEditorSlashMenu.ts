/**
 * 编辑器 `/` 斜杠命令面板与随手取名挂钩逻辑（3.9.2 · Phase C4）。
 *
 * 🔴 严格遵守 IME 与原生撤销栈约束：
 *   · 通过受控 `onInput(isComposing)` 与 `onKeyDown` 接入，不在外挂全局 `Escape` 监听；
 *   · 选中命令后通过 `execCommand('insertText')` 清除 `/query` 或插入分割线/名字，保留 `Ctrl+Z`。
 */
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MutableRefObject, type RefObject } from 'react'
import { detectSlashCommand, filterSlashCommands, type SlashCommandMeta, type SlashMatch } from '@/lib/editor/slashCore'
import { mentionKeyAction } from '@/lib/editor/mentionCore'
import type { EditorSurface } from '@/lib/editor/editorSurface'
import { measureCaretPopup } from '@/components/editor/novelEditorHelpers'

export type SlashActionId =
  | 'namegen'
  | 'focus-dim'
  | 'typewriter'
  | 'split'
  | 'notes'
  | 'scratchpad'
  | 'beats'
  | 'format'
  | 'divider'

export interface SlashCommandItem extends SlashCommandMeta {
  id: SlashActionId
}

export const SLASH_COMMANDS: readonly SlashCommandItem[] = [
  { id: 'namegen', label: '随手取名', hint: '离线即时生成人名/地点/宗门/功法', keywords: 'qm quming name 角色 地名 招式' },
  { id: 'focus-dim', label: '切换段落聚焦', hint: '点亮当前段、淡化其余段落', keywords: 'jj jujiao focus 专注' },
  { id: 'typewriter', label: '切换打字机模式', hint: '输入行保持在屏幕中部', keywords: 'dzj dazi typewriter' },
  { id: 'split', label: '打开 / 关闭分屏对照', hint: '并排查看上一章 / 细纲 / 角色小传', keywords: 'fp fenping split 对照' },
  { id: 'notes', label: '本章批注', hint: '记录或查看段落级批注与伏笔', keywords: 'pz pizhu note 伏笔' },
  { id: 'scratchpad', label: '本章废稿箱', hint: '打开本章废稿暂存匣', keywords: 'fg feigao scratchpad 暂存' },
  { id: 'beats', label: '切换场景节拍', hint: '展开或收起本章场景节拍清单', keywords: 'jp jiepai beat 大纲' },
  { id: 'format', label: '排版与缩进', hint: '打开正文排版与缩进设置', keywords: 'pb paiban format 缩进' },
  { id: 'divider', label: '插入分割线', hint: '在当前位置插入 *** 场景分隔符', keywords: 'fgx fengexian divider ***' },
]

export interface SlashPopupState {
  items: SlashCommandItem[]
  activeIndex: number
  left: number
  top: number
}

interface Args {
  enabled: boolean
  taRef: RefObject<EditorSurface | null>
  selRef: MutableRefObject<{ start: number; end: number } | null>
  onContentChange: (value: string) => void
  onExecute: (id: SlashActionId) => void
  chapterId: string | null
}

const POPUP_W = 290
const POPUP_H = 310

export function useEditorSlashMenu({
  enabled, taRef, selRef, onContentChange, onExecute, chapterId,
}: Args) {
  const [popup, setPopup] = useState<SlashPopupState | null>(null)
  const [nameGenOpen, setNameGenOpen] = useState(false)
  const popupRef = useRef(popup)
  popupRef.current = popup
  const matchRef = useRef<SlashMatch | null>(null)
  const composingRef = useRef(false)
  const onChangeRef = useRef(onContentChange)
  onChangeRef.current = onContentChange
  const onExecRef = useRef(onExecute)
  onExecRef.current = onExecute

  const close = useCallback(() => {
    matchRef.current = null
    setPopup(prev => (prev ? null : prev))
  }, [])

  const measure = useCallback(
    (match: SlashMatch): { left: number; top: number } =>
      measureCaretPopup(taRef.current, match.end, POPUP_W, POPUP_H),
    [taRef],
  )

  const sync = useCallback((repositionOnly = false) => {
    const ta = taRef.current
    if (!enabled || !ta || composingRef.current) { close(); return }
    const caret = ta.selectionStart ?? 0
    if (caret !== (ta.selectionEnd ?? 0)) { close(); return }
    const match = detectSlashCommand(ta.value, caret, composingRef.current)
    if (!match) { close(); return }
    const items = filterSlashCommands(SLASH_COMMANDS, match.query)
    if (items.length === 0) { close(); return }
    const { left, top } = measure(match)
    matchRef.current = match
    setPopup(prev => ({
      items,
      left,
      top,
      activeIndex: repositionOnly && prev ? Math.min(prev.activeIndex, items.length - 1) : (prev && prev.items.length === items.length ? Math.min(prev.activeIndex, items.length - 1) : 0),
    }))
  }, [enabled, taRef, measure, close])

  const onInput = useCallback((composing: boolean) => {
    composingRef.current = composing
    if (composing) { close(); return }
    sync()
  }, [close, sync])

  useEffect(() => {
    close()
    setNameGenOpen(false)
  }, [chapterId, close])

  useEffect(() => {
    if (!enabled) { close(); return }
    const ta = taRef.current
    if (!ta) return
    const onSelect = () => sync()
    const onKeyUp = () => sync()
    const onBlur = () => { if (popupRef.current) close() }
    const onClick = () => sync()
    const onScroll = () => { if (popupRef.current) sync(true) }
    const onCompositionStart = () => { composingRef.current = true; close() }
    const onCompositionEnd = () => { composingRef.current = false; window.setTimeout(() => sync(), 0) }
    ta.addEventListener('select', onSelect)
    ta.addEventListener('keyup', onKeyUp)
    ta.addEventListener('blur', onBlur)
    ta.addEventListener('click', onClick)
    ta.addEventListener('scroll', onScroll)
    ta.addEventListener('compositionstart', onCompositionStart)
    ta.addEventListener('compositionend', onCompositionEnd)
    return () => {
      ta.removeEventListener('select', onSelect)
      ta.removeEventListener('keyup', onKeyUp)
      ta.removeEventListener('blur', onBlur)
      ta.removeEventListener('click', onClick)
      ta.removeEventListener('scroll', onScroll)
      ta.removeEventListener('compositionstart', onCompositionStart)
      ta.removeEventListener('compositionend', onCompositionEnd)
    }
  }, [enabled, chapterId, taRef, sync, close])

  const replaceRangeWithUndo = useCallback((start: number, end: number, replacement: string) => {
    const ta = taRef.current
    if (!ta) return
    ta.focus()
    const nextCaret = start + replacement.length
    ta.replaceRange(start, end, replacement, nextCaret, nextCaret)
    selRef.current = { start: nextCaret, end: nextCaret }
  }, [selRef, taRef])

  const insertAtTrigger = useCallback((replacement: string) => {
    const ta = taRef.current
    const match = matchRef.current
    if (!ta || !match) return
    const live = detectSlashCommand(ta.value, ta.selectionStart, false)
    if (!live || live.start !== match.start || live.end !== match.end) return
    replaceRangeWithUndo(live.start, live.end, replacement)
  }, [replaceRangeWithUndo, taRef])

  const pick = useCallback((item: SlashCommandItem) => {
    const ta = taRef.current
    const match = matchRef.current
    if (!ta || !match) { close(); return }
    const live = detectSlashCommand(ta.value, ta.selectionStart, false)
    if (!live || live.start !== match.start || live.end !== match.end) { close(); return }
    if (item.id === 'divider') {
      insertAtTrigger('\n***\n')
      close()
      return
    }
    insertAtTrigger('')
    close()
    if (item.id === 'namegen') {
      setNameGenOpen(true)
      return
    }
    onExecRef.current(item.id)
  }, [close, insertAtTrigger, taRef])

  const onKeyDown = useCallback((e: KeyboardEvent | ReactKeyboardEvent<HTMLElement>) => {
    const isComposing = 'nativeEvent' in e ? e.nativeEvent.isComposing : e.isComposing
    if (isComposing) return
    const view = popupRef.current
    if (!view) return
    const act = mentionKeyAction(e.key, view.activeIndex, view.items.length, isComposing)
    if (!act.action) return
    e.preventDefault()
    if (act.action === 'prev' || act.action === 'next') {
      setPopup(prev => (prev ? { ...prev, activeIndex: act.index } : prev))
      return
    }
    if (act.action === 'close') { close(); return }
    const chosen = view.items[act.index]
    if (chosen) pick(chosen)
  }, [close, pick])

  const insertTextAtCaret = useCallback((text: string) => {
    const ta = taRef.current
    if (!ta) return
    const s = ta.selectionStart ?? ta.value.length
    const e = ta.selectionEnd ?? s
    replaceRangeWithUndo(s, e, text)
  }, [replaceRangeWithUndo, taRef])

  const hover = useMemo(() => (index: number) => {
    setPopup(prev => (prev && prev.activeIndex !== index ? { ...prev, activeIndex: index } : prev))
  }, [])

  return {
    popup,
    onInput,
    onKeyDown,
    pick,
    hover,
    close,
    nameGenOpen,
    setNameGenOpen,
    insertTextAtCaret,
  }
}
