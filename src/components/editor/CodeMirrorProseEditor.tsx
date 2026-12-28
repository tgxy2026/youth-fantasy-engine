/**
 * CodeMirror 6 单核正文编辑器（O5-1 / O5-2）
 *
 * 以单一 CM6 `EditorView` 取代旧 `<textarea>` + 三层叠层（mirrorRef / highlightRef / ghostRef），
 * 统一承载正文编辑、视口虚拟化（50 万+字零卡顿）、多通道装饰、AI ghost 续写与原生撤销栈。
 * 所有外部行为通过 `EditorSurface` 暴露，与 React 控制逻辑与输入法防线完全对齐。
 */
import { useEffect, useLayoutEffect, useRef, type MutableRefObject } from 'react'
import { Annotation, Compartment, EditorState, Prec, Transaction, type Extension } from '@codemirror/state'
import { EditorView, keymap, placeholder as cmPlaceholder } from '@codemirror/view'
import { defaultKeymap, history, historyKeymap, isolateHistory, redo, undo } from '@codemirror/commands'
import type { EditorCoords, EditorSurface } from '@/lib/editor/editorSurface'
import { proseDecorationExtension, setProseDecorations, type Cm6GhostSpec } from '@/lib/editor/cm6Decorations'
import type { TextDecorationRange } from '@/lib/editor/decorations'
import {
  planPunctPair,
  planPunctPairAtCaret,
  planPunctPairFromClose,
  planPunctPairFromCloseAtCaret,
} from '@/lib/editor/punctPair'
import { currentUiZoom, foldPx } from '@/lib/settings/theme'

export interface CodeMirrorProseEditorProps {
  surfaceRef: MutableRefObject<EditorSurface | null>
  chapterKey: string | null
  value: string
  fontSize: number
  paddingBottom?: string
  placeholder?: string
  ranges: readonly TextDecorationRange[]
  focusDim: boolean
  ghost?: Cm6GhostSpec | null
  onChange: (next: string) => void
  onKeyDown?: (e: KeyboardEvent) => boolean | void
  onPaste?: (e: ClipboardEvent) => void
  onSelectionChange?: () => void
  onCaretActivity?: () => void
  onCtrlClickCaret?: (offset: number) => void
  onPlainClick?: () => void
  onScroll?: () => void
  onAfterInputOrCompose?: (isComposing: boolean) => void
}

const syncFromPropsAnn = Annotation.define<boolean>()
const apiReplaceAnn = Annotation.define<boolean>()
const punctPairAnn = Annotation.define<boolean>()

function buildThemeExtension(fontSize: number, paddingBottom: string): Extension {
  return EditorView.theme({
    '&': {
      height: '100%',
      backgroundColor: 'transparent',
    },
    '.cm-content': {
      fontSize: `${fontSize}px`,
      lineHeight: '1.9',
      letterSpacing: '0.02em',
      color: 'rgb(var(--ink-100))',
      caretColor: 'rgb(var(--amber))',
      paddingTop: '1.5rem',
      paddingLeft: '1.5rem',
      paddingRight: '1.5rem',
      paddingBottom,
    },
    '@media (min-width: 768px)': {
      '.cm-content': {
        paddingLeft: '2rem',
        paddingRight: '2rem',
      },
    },
    '.cm-line': {
      padding: '0',
    },
    '.cm-placeholder': {
      color: 'rgb(var(--ink-400) / 0.6)',
    },
  })
}

function computeMinimalDiff(prev: string, next: string): { from: number; to: number; insert: string } | null {
  if (prev === next) return null
  let prefix = 0
  const minLen = Math.min(prev.length, next.length)
  while (prefix < minLen && prev.charCodeAt(prefix) === next.charCodeAt(prefix)) {
    prefix++
  }
  let suffix = 0
  while (
    suffix < minLen - prefix &&
    prev.charCodeAt(prev.length - 1 - suffix) === next.charCodeAt(next.length - 1 - suffix)
  ) {
    suffix++
  }
  return {
    from: prefix,
    to: prev.length - suffix,
    insert: next.slice(prefix, next.length - suffix),
  }
}

export function CodeMirrorProseEditor({
  surfaceRef,
  chapterKey,
  value,
  fontSize,
  paddingBottom = '16px',
  placeholder = '',
  ranges,
  focusDim,
  ghost = null,
  onChange,
  onKeyDown,
  onPaste,
  onSelectionChange,
  onCaretActivity,
  onCtrlClickCaret,
  onPlainClick,
  onScroll,
  onAfterInputOrCompose,
}: CodeMirrorProseEditorProps) {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const viewRef = useRef<EditorView | null>(null)
  const themeCompRef = useRef(new Compartment())
  const placeholderCompRef = useRef(new Compartment())
  const isComposingRef = useRef(false)
  const compositionChangedDocRef = useRef(false)
  const chapterKeyRef = useRef(chapterKey)

  // 最新回调引用，避免因闭包变更重建 EditorView
  const cbRef = useRef({
    onChange,
    onKeyDown,
    onPaste,
    onSelectionChange,
    onCaretActivity,
    onCtrlClickCaret,
    onPlainClick,
    onScroll,
    onAfterInputOrCompose,
  })
  cbRef.current = {
    onChange,
    onKeyDown,
    onPaste,
    onSelectionChange,
    onCaretActivity,
    onCtrlClickCaret,
    onPlainClick,
    onScroll,
    onAfterInputOrCompose,
  }

  const decoRef = useRef({ ranges, focusDim, ghost })
  decoRef.current = { ranges, focusDim, ghost }

  const latestInitRef = useRef({ value, fontSize, paddingBottom, placeholder, chapterKey })
  latestInitRef.current = { value, fontSize, paddingBottom, placeholder, chapterKey }

  // 合成事件与原生 DOM 监听登记表（在 React StrictMode 清理重启后保持同一 EditorSurface 句柄与订阅不丢）
  const selectListenersRef = useRef(new Set<EventListenerOrEventListenerObject>())
  const inputListenersRef = useRef(new Set<EventListenerOrEventListenerObject>())
  const domListenersRef = useRef(
    new Set<{
      type: string
      listener: EventListenerOrEventListenerObject
      options?: boolean | AddEventListenerOptions
    }>(),
  )
  const stableSurfaceRef = useRef<EditorSurface | null>(null)
  const scrollPinRef = useRef<{
    token: number
    requestedTop: number
    toBottom: boolean
    expiresAt: number
    repins: number
  } | null>(null)
  const scrollTokenSeqRef = useRef(0)
  const isRepinningRef = useRef(false)

  const clearScrollPin = () => {
    scrollPinRef.current = null
  }

  const repinScrollIfNeeded = (view: EditorView) => {
    if (isRepinningRef.current || viewRef.current !== view) return
    const pin = scrollPinRef.current
    if (!pin) return
    if (performance.now() > pin.expiresAt || pin.repins >= 8) {
      scrollPinRef.current = null
      return
    }
    const max = Math.max(0, view.scrollDOM.scrollHeight - view.scrollDOM.clientHeight)
    const target = pin.toBottom ? max : Math.max(0, Math.min(pin.requestedTop, max))
    if (Math.abs(view.scrollDOM.scrollTop - target) > 2) {
      isRepinningRef.current = true
      try {
        view.scrollDOM.scrollTop = target
      } finally {
        isRepinningRef.current = false
      }
      pin.repins += 1
    }
  }

  const applyTargetScrollTop = (view: EditorView, requestedTop: number) => {
    const token = ++scrollTokenSeqRef.current
    const initialMax = Math.max(0, view.scrollDOM.scrollHeight - view.scrollDOM.clientHeight)
    const toBottom = requestedTop > 0 && requestedTop >= view.scrollDOM.scrollHeight - 2
    scrollPinRef.current = {
      token,
      requestedTop,
      toBottom,
      expiresAt: performance.now() + 600,
      repins: 0,
    }
    const initialTarget = toBottom ? initialMax : Math.max(0, Math.min(requestedTop, initialMax))
    isRepinningRef.current = true
    try {
      view.scrollDOM.scrollTop = initialTarget
    } finally {
      isRepinningRef.current = false
    }
    view.requestMeasure({
      read() {
        return undefined
      },
      write() {
        if (scrollPinRef.current?.token !== token) return
        repinScrollIfNeeded(view)
      },
    })
  }

  const buildState = useRef((doc: string, fs: number, pb: string, ph: string) => {
    const notifySet = (
      set: Set<EventListenerOrEventListenerObject>,
      type: string,
      target: EventTarget,
    ) => {
      if (set.size === 0) return
      const ev = new Event(type)
      try {
        Object.defineProperty(ev, 'target', { value: target, configurable: true })
      } catch {
        // 某些运行时禁止覆盖 target，不影响无参回调
      }
      for (const fn of [...set]) {
        if (typeof fn === 'function') fn(ev)
        else fn.handleEvent(ev)
      }
    }

    const baseExtensions: Extension[] = [
      history(),
      keymap.of([...defaultKeymap, ...historyKeymap]),
      EditorView.lineWrapping,
      EditorView.contentAttributes.of({
        'aria-label': '正文编辑区',
        'data-prose-editor': '1',
        spellcheck: 'false',
      }),
      themeCompRef.current.of(buildThemeExtension(fs, pb)),
      placeholderCompRef.current.of(cmPlaceholder(ph)),
      proseDecorationExtension(),
      // 最高优先级拦截：让业务快捷键（AI 伴写 Ctrl+Enter / → / Alt+\ / Alt+/ / Esc、@ 补全、/ 命令、Tab/Enter 缩进）
      // 优先于 CM6 defaultKeymap（后者内置了 Mod-Enter / ArrowRight / Enter 等绑定，会提前吞掉事件）
      Prec.highest(EditorView.domEventHandlers({
        keydown(event) {
          clearScrollPin()
          const handled = cbRef.current.onKeyDown?.(event)
          return handled === true || event.defaultPrevented
        },
      })),
      EditorView.domEventHandlers({
        beforeinput(event, view) {
          if (isComposingRef.current || view.composing) return false
          if (event.inputType === 'insertText' && event.data && event.data.includes('\n')) {
            event.preventDefault()
            const main = view.state.selection.main
            view.dispatch({
              changes: { from: main.from, to: main.to, insert: event.data },
              selection: { anchor: main.from + event.data.length },
              scrollIntoView: true,
              userEvent: 'input.type',
            })
            return true
          }
          return false
        },
        wheel() {
          clearScrollPin()
          return false
        },
        pointerdown() {
          clearScrollPin()
          return false
        },
        touchstart() {
          clearScrollPin()
          return false
        },
        paste(event) {
          cbRef.current.onPaste?.(event)
          return event.defaultPrevented
        },
        compositionstart() {
          clearScrollPin()
          isComposingRef.current = true
          compositionChangedDocRef.current = false
          cbRef.current.onAfterInputOrCompose?.(true)
          return false
        },
        compositionend(_event, view) {
          isComposingRef.current = false
          const didChange = compositionChangedDocRef.current
          compositionChangedDocRef.current = false
          const expectedKey = chapterKeyRef.current
          queueMicrotask(() => {
            if (viewRef.current !== view || chapterKeyRef.current !== expectedKey) return
            if (didChange) {
              const docText = view.state.doc.toString()
              const caretPos = view.state.selection.main.head
              const plan =
                planPunctPairAtCaret(docText, caretPos) ??
                planPunctPairFromCloseAtCaret(docText, caretPos)
              if (plan) {
                const diff = computeMinimalDiff(docText, plan.value)
                if (diff) {
                  view.dispatch({
                    changes: diff,
                    selection: { anchor: plan.caret, head: plan.caret },
                    annotations: [punctPairAnn.of(true), apiReplaceAnn.of(true)],
                  })
                  cbRef.current.onChange(plan.value)
                }
              }
            }
            cbRef.current.onAfterInputOrCompose?.(false)
          })
          return false
        },
        blur(_event, view) {
          if (isComposingRef.current && !view.composing) {
            isComposingRef.current = false
            compositionChangedDocRef.current = false
            cbRef.current.onAfterInputOrCompose?.(false)
          }
          return false
        },
        keyup() {
          cbRef.current.onCaretActivity?.()
          cbRef.current.onSelectionChange?.()
          return false
        },
        mouseup() {
          cbRef.current.onSelectionChange?.()
          return false
        },
        click(event, view) {
          cbRef.current.onCaretActivity?.()
          cbRef.current.onSelectionChange?.()
          if (event.ctrlKey || event.metaKey) {
            requestAnimationFrame(() => {
              if (viewRef.current === view) {
                cbRef.current.onCtrlClickCaret?.(view.state.selection.main.head)
              }
            })
          } else {
            cbRef.current.onPlainClick?.()
          }
          return false
        },
      }),
      EditorView.updateListener.of(update => {
        if (update.selectionSet) {
          notifySet(selectListenersRef.current, 'select', update.view.contentDOM)
          cbRef.current.onSelectionChange?.()
        }
        if (!update.docChanged) {
          if (update.heightChanged || update.geometryChanged) {
            repinScrollIfNeeded(update.view)
          }
          return
        }
        clearScrollPin()

        const fromProps = update.transactions.some(tr => tr.annotation(syncFromPropsAnn))
        const fromApiReplace = update.transactions.some(tr => tr.annotation(apiReplaceAnn))
        const fromPunctPair = update.transactions.some(tr => tr.annotation(punctPairAnn))
        if (fromProps) return

        notifySet(inputListenersRef.current, 'input', update.view.contentDOM)

        const nextText = update.state.doc.toString()
        if (fromApiReplace) return

        const isUserType = update.transactions.some(tr => tr.isUserEvent('input.type'))
        const composing = isComposingRef.current || update.view.composing
        if (composing) compositionChangedDocRef.current = true

        if (!composing && isUserType && !fromPunctPair) {
          let insertedData = ''
          for (const tr of update.transactions) {
            if (!tr.isUserEvent('input.type')) continue
            tr.changes.iterChanges((_fa, _ta, _fb, _tb, inserted) => {
              insertedData = inserted.toString()
            })
          }
          const head = update.state.selection.main.head
          const plan =
            (insertedData ? planPunctPair(nextText, head, insertedData) : null) ??
            (insertedData ? planPunctPairFromClose(nextText, head, insertedData) : null)
          if (plan) {
            const view = update.view
            const expectedKey = chapterKeyRef.current
            queueMicrotask(() => {
              if (viewRef.current !== view || chapterKeyRef.current !== expectedKey) return
              const cur = view.state.doc.toString()
              if (cur !== nextText) {
                cbRef.current.onChange(cur)
                return
              }
              const diff = computeMinimalDiff(cur, plan.value)
              if (diff) {
                view.dispatch({
                  changes: diff,
                  selection: { anchor: plan.caret, head: plan.caret },
                  annotations: [punctPairAnn.of(true), apiReplaceAnn.of(true)],
                })
                cbRef.current.onChange(plan.value)
              } else {
                cbRef.current.onChange(cur)
              }
              cbRef.current.onAfterInputOrCompose?.(false)
            })
            return
          }
        }

        cbRef.current.onChange(nextText)
        if (!fromPunctPair) {
          cbRef.current.onAfterInputOrCompose?.(composing)
        }
      }),
    ]

    return EditorState.create({ doc, extensions: baseExtensions })
  })

  useLayoutEffect(() => {
    const host = hostRef.current
    if (!host) return

    const init = latestInitRef.current
    chapterKeyRef.current = init.chapterKey
    const view = new EditorView({
      state: buildState.current(init.value, init.fontSize, init.paddingBottom, init.placeholder),
      parent: host,
    })
    view.dom.classList.add('novel-prose-cm6')
    viewRef.current = view

    const handleScroll = () => {
      repinScrollIfNeeded(view)
      cbRef.current.onScroll?.()
    }
    view.scrollDOM.addEventListener('scroll', handleScroll, { passive: true })

    // 初始装饰灌入
    view.dispatch({
      effects: setProseDecorations.of(decoRef.current),
    })

    const resolveTargetForEvent = (v: EditorView, type: string): EventTarget | null => {
      if (type === 'select' || type === 'input') return null
      if (type === 'scroll' || type === 'wheel') return v.scrollDOM
      if (type === 'pointerdown') return v.dom
      return v.contentDOM
    }

    const domListeners = domListenersRef.current
    for (const entry of domListeners) {
      resolveTargetForEvent(view, entry.type)?.addEventListener(entry.type, entry.listener, entry.options)
    }

    const getSelectionRange = (v: EditorView): { start: number; end: number; dir: 'forward' | 'backward' | 'none' } => {
      const main = v.state.selection.main
      const from = Math.min(main.anchor, main.head)
      const to = Math.max(main.anchor, main.head)
      const dir = main.anchor > main.head ? 'backward' : main.head > main.anchor ? 'forward' : 'none'
      return { start: from, end: to, dir }
    }

    if (!stableSurfaceRef.current) {
      stableSurfaceRef.current = {
        get value() {
          const v = viewRef.current
          return v ? v.state.doc.toString() : ''
        },
        get selectionStart() {
          const v = viewRef.current
          return v ? getSelectionRange(v).start : 0
        },
        get selectionEnd() {
          const v = viewRef.current
          return v ? getSelectionRange(v).end : 0
        },
        get selectionDirection() {
          const v = viewRef.current
          return v ? getSelectionRange(v).dir : 'none'
        },
        get clientWidth() {
          const v = viewRef.current
          return v ? v.scrollDOM.clientWidth : 0
        },
        get clientHeight() {
          const v = viewRef.current
          return v ? v.scrollDOM.clientHeight : 0
        },
        get scrollHeight() {
          const v = viewRef.current
          return v ? v.scrollDOM.scrollHeight : 0
        },
        get scrollTop() {
          const v = viewRef.current
          return v ? v.scrollDOM.scrollTop : 0
        },
        set scrollTop(top: number) {
          const v = viewRef.current
          if (v) applyTargetScrollTop(v, top)
        },
        get isConnected() {
          const v = viewRef.current
          return v ? v.dom.isConnected : false
        },
        get fontSize() {
          const v = viewRef.current
          if (!v) return latestInitRef.current.fontSize
          const parsed = parseFloat(getComputedStyle(v.contentDOM).fontSize || '')
          return Number.isFinite(parsed) && parsed > 0 ? parsed : latestInitRef.current.fontSize
        },
        get lineHeight() {
          const v = viewRef.current
          if (!v) return latestInitRef.current.fontSize * 1.9
          const cs = getComputedStyle(v.contentDOM)
          const lh = parseFloat(cs.lineHeight || '')
          if (Number.isFinite(lh) && lh > 0) return lh
          const fs = parseFloat(cs.fontSize || '')
          return (Number.isFinite(fs) && fs > 0 ? fs : latestInitRef.current.fontSize) * 1.9
        },
        focus(options) {
          const v = viewRef.current
          if (!v) return
          if (options?.preventScroll) {
            v.contentDOM.focus({ preventScroll: true })
          } else {
            v.focus()
          }
        },
        setSelectionRange(start, end = start, direction) {
          const v = viewRef.current
          if (!v) return
          const len = v.state.doc.length
          const s = Math.max(0, Math.min(len, start))
          const e = Math.max(0, Math.min(len, end))
          const anchor = direction === 'backward' ? e : s
          const head = direction === 'backward' ? s : e
          v.dispatch({
            selection: { anchor, head },
          })
        },
        replaceRange(from, to, text, selStart, selEnd, isolateUndo) {
          const v = viewRef.current
          if (!v) return
          const len = v.state.doc.length
          const a = Math.max(0, Math.min(len, from))
          const b = Math.max(a, Math.min(len, to))
          const nextLen = len - (b - a) + text.length
          const defaultCaret = a + text.length
          const sa = Math.max(0, Math.min(nextLen, selStart ?? defaultCaret))
          const sb = Math.max(sa, Math.min(nextLen, selEnd ?? sa))
          v.dispatch({
            changes: { from: a, to: b, insert: text },
            selection: { anchor: sa, head: sb },
            scrollIntoView: true,
            annotations: isolateUndo ? [apiReplaceAnn.of(true), isolateHistory.of('full')] : apiReplaceAnn.of(true),
          })
          cbRef.current.onChange(v.state.doc.toString())
        },
        undo() {
          const v = viewRef.current
          return v ? undo(v) : false
        },
        redo() {
          const v = viewRef.current
          return v ? redo(v) : false
        },
        coordsAtOffset(offset): EditorCoords | null {
          const v = viewRef.current
          if (!v) return null
          const pos = Math.max(0, Math.min(v.state.doc.length, offset))
          const z = currentUiZoom()
          const rect = v.coordsAtPos(pos)
          if (rect) {
            const hostRect = v.dom.getBoundingClientRect()
            return {
              left: foldPx(rect.left - hostRect.left, z),
              top: foldPx(rect.top - hostRect.top, z),
              height: foldPx(Math.max(1, rect.bottom - rect.top), z),
            }
          }
          // 若位置在视口外（coordsAtPos 返回 null），使用行块估算绝对纵向坐标
          try {
            const block = v.lineBlockAt(pos)
            const padTop = parseFloat(getComputedStyle(v.contentDOM).paddingTop || '24') || 24
            const padLeft = parseFloat(getComputedStyle(v.contentDOM).paddingLeft || '24') || 24
            return {
              left: padLeft,
              top: block.top + padTop - v.scrollDOM.scrollTop,
              height: Math.max(1, block.height),
            }
          } catch {
            return null
          }
        },
        scrollToOffset(offset, align = 'nearest') {
          const v = viewRef.current
          if (!v) return
          clearScrollPin()
          const pos = Math.max(0, Math.min(v.state.doc.length, offset))
          v.dispatch({
            effects: EditorView.scrollIntoView(pos, {
              y: align === 'center' ? 'center' : align === 'start' ? 'start' : 'nearest',
            }),
          })
        },
        containerSize() {
          const v = viewRef.current
          if (!v) return { width: 0, height: 0 }
          return {
            width: v.dom.clientWidth || v.scrollDOM.clientWidth,
            height: v.dom.clientHeight || v.scrollDOM.clientHeight,
          }
        },
        isFocused() {
          const v = viewRef.current
          return v ? v.hasFocus : false
        },
        isComposing() {
          return isComposingRef.current || Boolean(viewRef.current?.composing)
        },
        addEventListener(type, listener, options) {
          if (type === 'select') {
            selectListenersRef.current.add(listener)
            return
          }
          if (type === 'input') {
            inputListenersRef.current.add(listener)
            return
          }
          domListenersRef.current.add({ type, listener, options })
          const v = viewRef.current
          if (v) resolveTargetForEvent(v, type)?.addEventListener(type, listener, options)
        },
        removeEventListener(type, listener, options) {
          if (type === 'select') {
            selectListenersRef.current.delete(listener)
            return
          }
          if (type === 'input') {
            inputListenersRef.current.delete(listener)
            return
          }
          for (const entry of [...domListenersRef.current]) {
            if (entry.type === type && entry.listener === listener) {
              domListenersRef.current.delete(entry)
            }
          }
          const v = viewRef.current
          if (v) resolveTargetForEvent(v, type)?.removeEventListener(type, listener, options)
        },
      }
    }

    const surface = stableSurfaceRef.current
    surfaceRef.current = surface

    // 兼容实机验证探针（page.evaluate 读取 contentDOM.value / selectionStart / selectionEnd / setSelectionRange）
    const domCompatKeys = ['value', 'selectionStart', 'selectionEnd', 'selectionDirection', 'setSelectionRange'] as const
    Object.defineProperties(view.contentDOM, {
      value: {
        configurable: true,
        get: () => surface.value,
        set: (next: string) => {
          const text = String(next ?? '')
          surface.replaceRange(0, surface.value.length, text, text.length, text.length)
        },
      },
      selectionStart: { configurable: true, get: () => surface.selectionStart },
      selectionEnd: { configurable: true, get: () => surface.selectionEnd },
      selectionDirection: { configurable: true, get: () => surface.selectionDirection },
      setSelectionRange: {
        configurable: true,
        value: (start: number, end?: number, dir?: 'forward' | 'backward' | 'none') => {
          surface.setSelectionRange(start, end, dir)
        },
      },
    })

    return () => {
      for (const entry of domListeners) {
        resolveTargetForEvent(view, entry.type)?.removeEventListener(entry.type, entry.listener, entry.options)
      }
      for (const k of domCompatKeys) {
        try {
          Reflect.deleteProperty(view.contentDOM, k)
        } catch {
          // 忽略不可删除宿主属性
        }
      }
      surfaceRef.current = null
      view.scrollDOM.removeEventListener('scroll', handleScroll)
      viewRef.current = null
      view.destroy()
    }
    // 仅挂载/卸载时初始化 EditorView；chapterKey / props 变更由下列 effect 增量驱动
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [surfaceRef])

  // 切章时重置 EditorState，保证撤销历史与选区按章隔离
  useEffect(() => {
    const view = viewRef.current
    if (!view) return
    if (chapterKeyRef.current !== chapterKey) {
      chapterKeyRef.current = chapterKey
      clearScrollPin()
      isComposingRef.current = false
      const init = latestInitRef.current
      view.setState(buildState.current(value, init.fontSize, init.paddingBottom, init.placeholder))
      view.dispatch({
        effects: setProseDecorations.of(decoRef.current),
      })
      return
    }
    if (isComposingRef.current) return
    const currentDoc = view.state.doc.toString()
    const diff = computeMinimalDiff(currentDoc, value)
    if (diff) {
      const prevSel = view.state.selection.main
      const nextLen = value.length
      view.dispatch({
        changes: diff,
        selection: {
          anchor: Math.min(prevSel.anchor, nextLen),
          head: Math.min(prevSel.head, nextLen),
        },
        annotations: [syncFromPropsAnn.of(true), Transaction.addToHistory.of(false)],
      })
    }
  }, [chapterKey, value])

  // 主题字号与底部留白变化
  useEffect(() => {
    const view = viewRef.current
    if (!view) return
    view.dispatch({
      effects: [
        themeCompRef.current.reconfigure(buildThemeExtension(fontSize, paddingBottom)),
        placeholderCompRef.current.reconfigure(cmPlaceholder(placeholder)),
      ],
    })
  }, [fontSize, paddingBottom, placeholder])

  // 装饰区间（段落聚焦 / TTS 朗读 / 批注锚点 / 文体提示 / 引用高亮 / AI 生成片段）与 AI ghost 同步
  useEffect(() => {
    const view = viewRef.current
    if (!view) return
    view.dispatch({
      effects: setProseDecorations.of({ ranges, focusDim, ghost }),
    })
  }, [ranges, focusDim, ghost])

  return (
    <div
      ref={hostRef}
      className="novel-textarea absolute inset-0 z-10 overflow-hidden"
    />
  )
}
