/**
 * 选区悬浮快捷条定位与触发控制（3.9.2 · Phase A4 / CM6 升级）。
 *
 * 🔴 三条边界：
 *   · 复用 `EditorSurface.coordsAtOffset`（内部已完成缩放射程折算）做坐标测量；
 *   · 中文输入法组合态（`isComposing`）下严格关闭，不抢焦点、不截断选字；
 *   · 关闭 `Escape` 统一走 `NovelEditor` 按键责任链，不挂第二套全局 `Escape` 监听。
 */
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { countWords } from '@/lib/editor/textStats'
import type { EditorSurface } from '@/lib/editor/editorSurface'

export interface SelectionBarState {
  start: number
  end: number
  words: number
  left: number
  top: number
  /** 选区原文（供「存为素材/参考资料」菜单读取；不改变定位口径） */
  text: string
}

interface Args {
  enabled: boolean
  taRef: RefObject<EditorSurface | null>
  chapterId: string | null
  withPunct: boolean
}

const BAR_W = 420
const BAR_H = 40

export function useEditorSelectionBar({ enabled, taRef, chapterId, withPunct }: Args) {
  const [bar, setBar] = useState<SelectionBarState | null>(null)
  const barRef = useRef<SelectionBarState | null>(null)
  barRef.current = bar
  const composingRef = useRef(false)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const withPunctRef = useRef(withPunct)
  withPunctRef.current = withPunct

  const close = useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current)
      timerRef.current = null
    }
    setBar(prev => (prev ? null : prev))
  }, [])

  const measure = useCallback((start: number, end: number): { left: number; top: number } => {
    const ta = taRef.current
    if (!ta) return { left: 16, top: 16 }
    const sc = ta.coordsAtOffset(start)
    const ec = ta.coordsAtOffset(end)
    if (!sc || !ec) return { left: 16, top: 16 }
    const size = ta.containerSize()
    const maxW = Math.max(8, size.width - BAR_W - 8)
    const left = Math.max(8, Math.min(sc.left, maxW))
    let top = sc.top - BAR_H - 6
    if (top < 8) {
      top = Math.min(Math.max(8, size.height - BAR_H - 8), ec.top + ec.height + 6)
    }
    return { left, top }
  }, [taRef])

  const evaluate = useCallback(() => {
    const ta = taRef.current
    if (!enabled || !ta || composingRef.current) {
      setBar(prev => (prev ? null : prev))
      return
    }
    const start = ta.selectionStart ?? 0
    const end = ta.selectionEnd ?? 0
    if (end - start < 2) {
      setBar(prev => (prev ? null : prev))
      return
    }
    const selected = ta.value.slice(start, end)
    if (!selected.trim()) {
      setBar(prev => (prev ? null : prev))
      return
    }
    const { left, top } = measure(start, end)
    const words = countWords(selected, withPunctRef.current ? 'text-punct' : 'text')
    setBar({ start, end, words, left, top, text: selected })
  }, [enabled, measure, taRef])

  const scheduleEvaluate = useCallback(() => {
    if (timerRef.current) clearTimeout(timerRef.current)
    timerRef.current = setTimeout(() => {
      timerRef.current = null
      evaluate()
    }, 180)
  }, [evaluate])

  useEffect(() => {
    close()
  }, [chapterId, close])

  useEffect(() => {
    if (!enabled) { close(); return }
    const ta = taRef.current
    if (!ta) return

    const onMouseUp = () => scheduleEvaluate()
    const onKeyUp = (evt: Event) => {
      const e = evt as KeyboardEvent
      if (e.isComposing || composingRef.current) { close(); return }
      if (e.shiftKey || e.key.startsWith('Arrow') || (e.ctrlKey && e.key.toLowerCase() === 'a')) {
        scheduleEvaluate()
      } else if (ta.selectionStart === ta.selectionEnd) {
        close()
      }
    }
    const onSelect = () => {
      if (ta.selectionStart === ta.selectionEnd) close()
    }
    const onInput = () => close()
    const onScroll = () => { if (barRef.current) close() }
    const onCompStart = () => { composingRef.current = true; close() }
    const onCompEnd = () => { composingRef.current = false }

    ta.addEventListener('mouseup', onMouseUp)
    ta.addEventListener('keyup', onKeyUp)
    ta.addEventListener('select', onSelect)
    ta.addEventListener('input', onInput)
    ta.addEventListener('scroll', onScroll)
    ta.addEventListener('compositionstart', onCompStart)
    ta.addEventListener('compositionend', onCompEnd)
    return () => {
      ta.removeEventListener('mouseup', onMouseUp)
      ta.removeEventListener('keyup', onKeyUp)
      ta.removeEventListener('select', onSelect)
      ta.removeEventListener('input', onInput)
      ta.removeEventListener('scroll', onScroll)
      ta.removeEventListener('compositionstart', onCompStart)
      ta.removeEventListener('compositionend', onCompEnd)
      if (timerRef.current) { clearTimeout(timerRef.current); timerRef.current = null }
    }
  }, [enabled, chapterId, taRef, scheduleEvaluate, close])

  return { bar, close }
}
