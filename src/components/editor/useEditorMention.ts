/**
 * 正文 `@` / `[[` 实体快捷补全（3.9.0 · Stage 3B / C2）。
 *
 * 复用 `useNovelEditorHighlight` 已装载的引用名清单（角色 / 别称 / 世界设定），
 * 光标前出现触发符时在正文附近弹轻量候选层；Enter/Tab 插入标准名，Esc 关闭。
 *
 * 🔴 两条不能破的约束：
 *   · 中文输入法选字期间一律不弹、不提交（keydown / composition / input 三处都守）；
 *   · 插入走 `execCommand('insertText')`（退化时 `setRangeText`），保住浏览器原生 Ctrl+Z 撤销栈，
 *     绝不整段 `setContent` 把作者的历史一起清掉。
 */
import { useCallback, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MutableRefObject, type RefObject } from 'react'
import {
  applyMentionReplacement, canonicalMentionName, detectMention, filterMentionNames, mentionKeyAction,
  type MentionMatch, type MentionName,
} from '@/lib/editor/mentionCore'

export interface MentionPopupState {
  items: MentionName[]
  activeIndex: number
  left: number
  top: number
  trigger: '@' | '[['
}

interface Args {
  /** 章节真正装载完成后才去挂 textarea 监听（首屏 LoadingState 期间没有正文节点） */
  enabled: boolean
  refNames: readonly MentionName[]
  taRef: RefObject<HTMLTextAreaElement | null>
  /** 与打字机模式共用的隐藏测量层（盒模型与 textarea 一致） */
  mirrorRef: RefObject<HTMLDivElement | null>
  selRef: MutableRefObject<{ start: number; end: number } | null>
  onContentChange: (value: string) => void
  chapterId: string | null
}

const POPUP_W = 300
const POPUP_H = 300

export function useEditorMention({ enabled, refNames, taRef, mirrorRef, selRef, onContentChange, chapterId }: Args) {
  const namesRef = useRef(refNames)
  namesRef.current = refNames
  const changeRef = useRef(onContentChange)
  changeRef.current = onContentChange

  const [popup, setPopup] = useState<MentionPopupState | null>(null)
  const popupRef = useRef(popup)
  popupRef.current = popup
  const matchRef = useRef<MentionMatch | null>(null)
  const signatureRef = useRef('')
  const composingRef = useRef(false)

  const close = useCallback(() => {
    matchRef.current = null
    signatureRef.current = ''
    setPopup(previous => (previous ? null : previous))
  }, [])

  /** 复用 mirrorRef 测量光标在编辑区内的坐标（禁止 getBoundingClientRect —— 界面缩放会失真） */
  const measure = useCallback((match: MentionMatch): { left: number; top: number } => {
    const ta = taRef.current
    const mirror = mirrorRef.current
    const host = ta?.parentElement ?? null
    if (!ta || !mirror || !host) return { left: 12, top: 12 }
    mirror.textContent = ta.value.slice(0, match.end)
    const marker = document.createElement('span')
    marker.textContent = '\u200b'
    mirror.appendChild(marker)
    const lineHeight = Number.parseFloat(getComputedStyle(ta).lineHeight) || 32
    const caretLeft = mirror.offsetLeft + mirror.clientLeft + marker.offsetLeft
    const caretTop = mirror.offsetTop + mirror.clientTop + marker.offsetTop - ta.scrollTop
    const left = Math.max(8, Math.min(caretLeft, Math.max(8, host.clientWidth - POPUP_W)))
    let top = caretTop + lineHeight + 4
    // 下方放不下就翻到光标上方；最后仍夹回编辑区，绝不让浮层越出容器
    if (top > host.clientHeight - 120 && caretTop > 200) top = caretTop - POPUP_H - 4
    top = Math.max(8, Math.min(top, Math.max(8, host.clientHeight - POPUP_H)))
    return { left, top }
  }, [mirrorRef, taRef])

  const sync = useCallback((force = false) => {
    const ta = taRef.current
    if (!ta) { close(); return }
    const caret = ta.selectionStart
    if (caret !== ta.selectionEnd) { close(); return }
    const match = detectMention(ta.value, caret, composingRef.current)
    if (!match) { close(); return }
    const items = filterMentionNames(namesRef.current, match.query)
    if (!items.length) { close(); return }
    const signature = `${match.trigger}:${match.start}:${match.end}:${match.query}`
    if (!force && signature === signatureRef.current && popupRef.current) return
    const { left, top } = measure(match)
    const previous = popupRef.current
    const sameList = !!previous && previous.trigger === match.trigger
      && previous.items.length === items.length
      && previous.items[0]?.name === items[0]?.name
    matchRef.current = match
    signatureRef.current = signature
    setPopup(current => ({
      items, left, top, trigger: match.trigger,
      activeIndex: sameList && current ? Math.min(current.activeIndex, items.length - 1) : 0,
    }))
  }, [close, measure, taRef])

  /**
   * 必须由受控 `<textarea>` 的 `onChange` 在 `onContentChange(next)` 之后调用：
   * 若直接用 `ta.addEventListener('input')`，目标阶段触发先于 React `#root` 冒泡 `onChange`，
   * `setPopup` 触发的重渲染会读到旧 `draftContent` 并把刚敲下的 `@` / `[[` 回写抹掉。
   */
  const onInput = useCallback((composing: boolean) => {
    composingRef.current = composing
    if (composing) { close(); return }
    sync()
  }, [close, sync])

  useEffect(() => {
    if (!enabled) return
    const ta = taRef.current
    if (!ta) return
    const onSelect = () => sync()
    const onKeyUp = () => sync()
    const onClick = () => sync()
    // 滚动只重算坐标：打字把光标滚进视野时也会触发 scroll，直接关闭会把刚弹出的菜单吃掉
    const onScroll = () => { if (popupRef.current) sync(true) }
    const onBlur = () => close()
    const onCompositionStart = () => { composingRef.current = true; close() }
    const onCompositionEnd = () => { composingRef.current = false; window.setTimeout(() => sync(), 0) }
    ta.addEventListener('select', onSelect)
    ta.addEventListener('keyup', onKeyUp)
    ta.addEventListener('click', onClick)
    ta.addEventListener('scroll', onScroll)
    ta.addEventListener('blur', onBlur)
    ta.addEventListener('compositionstart', onCompositionStart)
    ta.addEventListener('compositionend', onCompositionEnd)
    return () => {
      ta.removeEventListener('select', onSelect)
      ta.removeEventListener('keyup', onKeyUp)
      ta.removeEventListener('click', onClick)
      ta.removeEventListener('scroll', onScroll)
      ta.removeEventListener('blur', onBlur)
      ta.removeEventListener('compositionstart', onCompositionStart)
      ta.removeEventListener('compositionend', onCompositionEnd)
    }
    // chapterId 入依赖：空项目首次建立章节时 textarea 才挂载，必须重新接监听
  }, [enabled, chapterId, taRef, sync, close])

  useEffect(() => { close() }, [chapterId, close])

  const commit = useCallback((item: MentionName) => {
    const ta = taRef.current
    const match = matchRef.current
    if (!ta || !match) { close(); return }
    const live = detectMention(ta.value, ta.selectionStart, false)
    if (!live || live.start !== match.start || live.end !== match.end || live.trigger !== match.trigger) { close(); return }
    const name = canonicalMentionName(item)
    const { next, caret } = applyMentionReplacement(ta.value, live, name)
    ta.focus()
    ta.setSelectionRange(live.start, live.end)
    let inserted = false
    try { inserted = document.execCommand('insertText', false, name) } catch { inserted = false }
    if (!inserted) ta.setRangeText(name, live.start, live.end, 'end')
    changeRef.current(inserted ? ta.value : next)
    selRef.current = { start: caret, end: caret }
    requestAnimationFrame(() => {
      const el = taRef.current
      if (el) el.setSelectionRange(caret, caret)
    })
    close()
  }, [close, selRef, taRef])

  const onKeyDown = useCallback((event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    // 组合态优先：中文选字时方向键 / 回车都归输入法，绝不抢
    if (event.nativeEvent.isComposing) return
    const view = popupRef.current
    if (!view) return
    const result = mentionKeyAction(event.key, view.activeIndex, view.items.length, event.nativeEvent.isComposing)
    if (!result.action) return
    event.preventDefault()
    if (result.action === 'prev' || result.action === 'next') {
      setPopup(previous => (previous ? { ...previous, activeIndex: result.index } : previous))
      return
    }
    if (result.action === 'close') { close(); return }
    const item = view.items[result.index]
    if (item) commit(item)
  }, [close, commit])

  const hover = useCallback((index: number) => {
    setPopup(previous => (previous && previous.activeIndex !== index ? { ...previous, activeIndex: index } : previous))
  }, [])

  return { popup, onKeyDown, onInput, pick: commit, hover }
}
