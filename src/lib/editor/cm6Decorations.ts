/**
 * CodeMirror 6 装饰器与 AI Ghost Widget 映射（O5-1 / O5-2）
 *
 * 将统一装饰模型（`TextDecorationRange`）与行内 AI ghost 建议直接映射为 CM6 `DecorationSet`，
 * 彻底淘汰旧 `<textarea>` + HTML 叠层的 `dangerouslySetInnerHTML` 与 12 万字扫描截断。
 */
import { StateEffect, StateField, type Extension, type Range } from '@codemirror/state'
import { Decoration, type DecorationSet, EditorView, WidgetType } from '@codemirror/view'
import type { TextDecorationRange } from '@/lib/editor/decorations'

export interface Cm6GhostSpec {
  text: string
  at: number
}

export interface Cm6DecorationInput {
  ranges: readonly TextDecorationRange[]
  focusDim: boolean
  ghost?: Cm6GhostSpec | null
}

class GhostWidget extends WidgetType {
  constructor(readonly text: string) {
    super()
  }

  eq(other: GhostWidget): boolean {
    return other.text === this.text
  }

  toDOM(): HTMLElement {
    const span = document.createElement('span')
    span.className = 'ai-ghost pointer-events-none select-none'
    span.setAttribute('aria-hidden', 'true')
    span.textContent = this.text
    return span
  }

  ignoreEvent(): boolean {
    return true
  }
}

const decoFocusMark = Decoration.mark({ class: 'deco-focus' })
const decoDimMark = Decoration.mark({ class: 'deco-dim' })
const decoTtsMark = Decoration.mark({ class: 'deco-tts' })
const decoNoteMark = Decoration.mark({ class: 'deco-note' })
const decoStyleWarnMark = Decoration.mark({ class: 'deco-style-warn' })
const decoRefMark = Decoration.mark({ class: 'ref-mark' })
/** 4.1.6 (M3)：预分配有限色板 / 分类修饰器（恒保留基础类 ref-mark，守住 mono 回退与单测契约） */
const REF_TONE_MARKS: Record<string, Decoration> = {
  'tone-char': Decoration.mark({ class: 'ref-mark ref-tone-char' }),
  'tone-place': Decoration.mark({ class: 'ref-mark ref-tone-place' }),
  'tone-faction': Decoration.mark({ class: 'ref-mark ref-tone-faction' }),
  'tone-item': Decoration.mark({ class: 'ref-mark ref-tone-item' }),
  'tone-setting': Decoration.mark({ class: 'ref-mark ref-tone-setting' }),
  'c1': Decoration.mark({ class: 'ref-mark ref-color-c1' }),
  'c2': Decoration.mark({ class: 'ref-mark ref-color-c2' }),
  'c3': Decoration.mark({ class: 'ref-mark ref-color-c3' }),
  'c4': Decoration.mark({ class: 'ref-mark ref-color-c4' }),
  'c5': Decoration.mark({ class: 'ref-mark ref-color-c5' }),
  'c6': Decoration.mark({ class: 'ref-mark ref-color-c6' }),
  'c7': Decoration.mark({ class: 'ref-mark ref-color-c7' }),
  'c8': Decoration.mark({ class: 'ref-mark ref-color-c8' }),
}
const decoAiSpanMark = Decoration.mark({ class: 'deco-ai-span' })
const decoLocateParaMark = Decoration.mark({ class: 'deco-locate-para' })
const decoLocateMatchMark = Decoration.mark({ class: 'deco-locate-match' })

function mergeIntervals(intervals: { start: number; end: number }[]): { start: number; end: number }[] {
  if (intervals.length <= 1) return intervals
  const sorted = [...intervals].sort((a, b) => a.start - b.start || a.end - b.end)
  const merged: { start: number; end: number }[] = [sorted[0]]
  for (let i = 1; i < sorted.length; i++) {
    const cur = sorted[i]
    const last = merged[merged.length - 1]
    if (cur.start <= last.end) {
      if (cur.end > last.end) last.end = cur.end
    } else {
      merged.push({ ...cur })
    }
  }
  return merged
}

/**
 * 纯构造函数：将正文装饰区间与 ghost 续写建议编译为 CM6 `DecorationSet`。
 * 内部使用 `Decoration.set(..., true)` 自动排序并兼容重叠装饰与行内 widget。
 */
export function buildCm6DecorationSet(docLength: number, input: Cm6DecorationInput): DecorationSet {
  const items: Range<Decoration>[] = []
  const focusIntervals: { start: number; end: number }[] = []

  if (docLength > 0) {
    for (const r of input.ranges) {
      if (!Number.isFinite(r.start) || !Number.isFinite(r.end)) continue
      const start = Math.max(0, Math.min(docLength, r.start))
      const end = Math.max(0, Math.min(docLength, r.end))
      if (end <= start) continue

      switch (r.kind) {
        case 'focus-active':
          focusIntervals.push({ start, end })
          break
        case 'tts-active':
          items.push(decoTtsMark.range(start, end))
          break
        case 'note-anchor':
          items.push(decoNoteMark.range(start, end))
          break
        case 'style-warn':
          items.push(decoStyleWarnMark.range(start, end))
          break
        case 'ref-mark': {
          const sep = r.meta ? r.meta.indexOf('\u0000') : -1
          const tone = sep >= 0 && r.meta ? r.meta.slice(sep + 1) : ''
          items.push((tone && REF_TONE_MARKS[tone] ? REF_TONE_MARKS[tone] : decoRefMark).range(start, end))
          break
        }
        case 'ai-generated':
          items.push(decoAiSpanMark.range(start, end))
          break
        case 'locate-para':
          items.push(decoLocateParaMark.range(start, end))
          break
        case 'locate-match':
          items.push(decoLocateMatchMark.range(start, end))
          break
      }
    }

    if (input.focusDim) {
      const mergedFocus = mergeIntervals(focusIntervals)
      let cursor = 0
      for (const f of mergedFocus) {
        if (f.start > cursor) items.push(decoDimMark.range(cursor, f.start))
        items.push(decoFocusMark.range(f.start, f.end))
        cursor = f.end
      }
      if (cursor < docLength) {
        items.push(decoDimMark.range(cursor, docLength))
      }
    } else if (focusIntervals.length > 0) {
      for (const f of mergeIntervals(focusIntervals)) {
        items.push(decoFocusMark.range(f.start, f.end))
      }
    }
  }

  if (input.ghost?.text) {
    const rawPos = Number.isFinite(input.ghost.at) ? input.ghost.at : docLength
    const pos = Math.max(0, Math.min(docLength, rawPos))
    items.push(Decoration.widget({ widget: new GhostWidget(input.ghost.text), side: 1 }).range(pos))
  }

  return items.length > 0 ? Decoration.set(items, true) : Decoration.none
}

export const setProseDecorations = StateEffect.define<Cm6DecorationInput>()

const proseDecorationsField = StateField.define<DecorationSet>({
  create() {
    return Decoration.none
  },
  update(value, tr) {
    let next = tr.docChanged ? value.map(tr.changes) : value
    for (const e of tr.effects) {
      if (e.is(setProseDecorations)) {
        next = buildCm6DecorationSet(tr.state.doc.length, e.value)
      }
    }
    return next
  },
  provide: field => EditorView.decorations.from(field),
})

export function proseDecorationExtension(): Extension {
  return proseDecorationsField
}
