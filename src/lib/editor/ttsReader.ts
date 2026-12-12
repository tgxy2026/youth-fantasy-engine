/**
 * 原生「听书校对」引擎（3.9.0 · Stage 3B / C3）。
 *
 * 只用浏览器 / Electron 内置的 `window.speechSynthesis`：零打包体积、完全离线，
 * 不引入任何第三方 TTS 逆向协议，也不打包音源文件。
 *
 * 【职责】
 *   · 把正文切成可朗读的句子段（保留 start/end 偏移，跳过空白与分割线）；
 *   · 维护播放状态机：朗读 / 暂停 / 继续 / 停止，一段结束自动续读下一段；
 *   · 无 `speechSynthesis` 或调用失败时返回明确的中文原因，绝不假装在播。
 *
 * 纯逻辑不依赖 React；`TtsPlayerBar` 只负责把快照画到界面上。
 */

export type TtsState = 'idle' | 'speaking' | 'paused' | 'done' | 'error' | 'unavailable'

export const TTS_RATES = [0.8, 1, 1.25, 1.5, 2] as const
export type TtsRate = (typeof TTS_RATES)[number]

export interface TtsSegment {
  text: string
  start: number
  end: number
}

export interface TtsVoice {
  name: string
  lang: string
  voiceURI: string
  /** 浏览器原始 SpeechSynthesisVoice；供 speak 时回填，不参与 UI 比较 */
  raw?: unknown
}

export interface TtsUtterance {
  text: string
  rate: number
  voice: unknown
  onstart: (() => void) | null
  onend: (() => void) | null
  onerror: ((event: unknown) => void) | null
}

export interface TtsSynth {
  speak(utterance: TtsUtterance): void
  cancel(): void
  pause(): void
  resume(): void
  getVoices(): TtsVoice[]
}

export interface TtsSnapshot {
  state: TtsState
  index: number
  total: number
  segment: TtsSegment | null
  message: string
}

export interface TtsReader {
  snapshot(): TtsSnapshot
  subscribe(listener: (snapshot: TtsSnapshot) => void): () => void
  setSegments(segments: TtsSegment[]): void
  play(fromOffset?: number): boolean
  playRange(start: number, end: number): boolean
  pause(): void
  resume(): void
  stop(): void
  dispose(): void
  setRate(rate: TtsRate): void
  setVoice(voice: TtsVoice | null): void
  voices(): TtsVoice[]
  available(): boolean
}

const TERMINATORS = new Set(['。', '！', '？', '!', '?', '；', ';', '…'])
const CLOSERS = new Set(['”', '’', '」', '』', '）', ')', '】', '》'])
const RULE_LINE = /^[\s\-—*_=·#]{3,}$/u

function pushSegment(out: TtsSegment[], text: string, from: number, to: number): void {
  let start = from
  let end = to
  while (start < end && /\s/.test(text[start])) start++
  while (end > start && /\s/.test(text[end - 1])) end--
  if (start >= end) return
  const slice = text.slice(start, end)
  if (RULE_LINE.test(slice)) return
  if (!/[\p{L}\p{N}]/u.test(slice)) return
  out.push({ text: slice, start, end })
}

/** 按换行与中文句末标点切段；偏移均相对整章正文，供「从光标起读」定位。 */
export function splitTtsSegments(text: string): TtsSegment[] {
  const out: TtsSegment[] = []
  let start = 0
  let i = 0
  while (i < text.length) {
    const ch = text[i]
    if (ch === '\n') {
      pushSegment(out, text, start, i)
      start = i + 1
      i++
      continue
    }
    if (TERMINATORS.has(ch)) {
      let j = i + 1
      while (j < text.length && (TERMINATORS.has(text[j]) || CLOSERS.has(text[j]))) j++
      pushSegment(out, text, start, j)
      start = j
      i = j
      continue
    }
    i++
  }
  pushSegment(out, text, start, text.length)
  return out
}

/** 从指定字符偏移开始，找第一个尚未读完的段；返回 -1 表示偏移之后没有正文。 */
export function segmentIndexAt(segments: readonly TtsSegment[], offset: number): number {
  const pos = Math.max(0, offset)
  for (let i = 0; i < segments.length; i++) {
    if (pos < segments[i].end) return i
  }
  return -1
}

/** 中文音色优先（zh / cmn），其余按名称排序。 */
export function preferredVoices(voices: readonly TtsVoice[]): TtsVoice[] {
  return [...voices].sort((a, b) => {
    const az = /^(zh|cmn)/i.test(a.lang) ? 0 : 1
    const bz = /^(zh|cmn)/i.test(b.lang) ? 0 : 1
    return az - bz || a.name.localeCompare(b.name, 'zh')
  })
}

function browserSynth(): TtsSynth | null {
  if (typeof window === 'undefined' || !window.speechSynthesis) return null
  const synth = window.speechSynthesis
  return {
    speak: utterance => synth.speak(utterance as unknown as SpeechSynthesisUtterance),
    cancel: () => synth.cancel(),
    pause: () => synth.pause(),
    resume: () => synth.resume(),
    getVoices: () => synth.getVoices().map(voice => ({
      name: voice.name, lang: voice.lang, voiceURI: voice.voiceURI, raw: voice,
    })),
  }
}

function defaultMakeUtterance(text: string): TtsUtterance {
  if (typeof SpeechSynthesisUtterance === 'undefined') throw new Error('当前环境不支持系统语音')
  return new SpeechSynthesisUtterance(text) as unknown as TtsUtterance
}

interface ReaderOptions {
  synth?: TtsSynth | null
  makeUtterance?: (text: string) => TtsUtterance
}

export function createTtsReader(options: ReaderOptions = {}): TtsReader {
  const synth = options.synth !== undefined ? options.synth : browserSynth()
  const makeUtterance = options.makeUtterance ?? defaultMakeUtterance
  const listeners = new Set<(snapshot: TtsSnapshot) => void>()
  let segments: TtsSegment[] = []
  let currentIndex = -1
  let state: TtsState = synth ? 'idle' : 'unavailable'
  let message = synth ? '' : '当前环境不支持系统语音朗读（window.speechSynthesis 不可用）。'
  let rate: TtsRate = 1
  let voice: TtsVoice | null = null
  let current: TtsUtterance | null = null
  let rangeEndOffset: number | null = null
  let disposed = false

  const snapshot = (): TtsSnapshot => ({
    state,
    index: currentIndex,
    total: segments.length,
    segment: currentIndex >= 0 ? segments[currentIndex] ?? null : null,
    message,
  })
  const emit = () => {
    const value = snapshot()
    for (const listener of [...listeners]) listener(value)
  }
  const cancelCurrent = () => {
    current = null
    try { synth?.cancel() } catch { /* 部分环境 cancel 会抛，清理失败不影响状态复位 */ }
  }
  const finish = (next: TtsState, text: string) => {
    current = null
    state = next
    message = text
    emit()
  }

  const speakIndex = (index: number) => {
    if (!synth || disposed) return
    if (index < 0 || index >= segments.length) {
      finish('done', index < 0 ? '当前位置之后没有可朗读的正文。' : '已读完本章。')
      return
    }
    currentIndex = index
    state = 'speaking'
    message = ''
    let utterance: TtsUtterance
    try {
      utterance = makeUtterance(segments[index].text)
    } catch (error) {
      current = null
      state = 'error'
      message = `朗读失败：${error instanceof Error ? error.message : '无法创建语音请求'}。`
      emit()
      return
    }
    utterance.rate = rate
    utterance.voice = voice?.raw ?? null
    utterance.onstart = () => {
      if (disposed || current !== utterance) return
      state = 'speaking'
      message = ''
      emit()
    }
    utterance.onend = () => {
      if (disposed || current !== utterance) return
      current = null
      const nextIdx = currentIndex + 1
      const inRange = rangeEndOffset === null || (nextIdx < segments.length && segments[nextIdx].start < rangeEndOffset)
      if (nextIdx < segments.length && inRange) speakIndex(nextIdx)
      else {
        const wasRange = rangeEndOffset !== null
        rangeEndOffset = null
        finish('done', wasRange ? '已读完选中段落。' : '已读完本章。')
      }
    }
    utterance.onerror = (event: unknown) => {
      if (disposed || current !== utterance) return
      const code = typeof event === 'object' && event !== null && 'error' in event
        ? String((event as { error?: unknown }).error ?? '')
        : ''
      // stop/cancel 会触发 interrupted，这是主动清理，不是失败
      if (code === 'interrupted' || code === 'canceled') return
      finish('error', code
        ? `朗读中断：系统语音引擎返回 ${code}。`
        : '朗读中断：系统语音引擎返回未知错误。')
    }
    current = utterance
    emit()
    try {
      synth.speak(utterance)
    } catch (error) {
      current = null
      finish('error', `朗读失败：${error instanceof Error ? error.message : '无法调用系统语音'}。`)
    }
  }

  return {
    snapshot,
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    setSegments(next) {
      const same = next.length === segments.length && next.every((segment, index) => {
        const old = segments[index]
        return old.text === segment.text && old.start === segment.start && old.end === segment.end
      })
      if (same) return
      const active = state === 'speaking' || state === 'paused'
      segments = next
      currentIndex = -1
      if (active) cancelCurrent()
      if (state !== 'unavailable') {
        state = segments.length ? 'idle' : 'done'
        message = segments.length ? '' : '本章没有可朗读的正文。'
      }
      emit()
    },
    play(fromOffset = 0) {
      if (!synth) {
        state = 'unavailable'
        message = '当前环境不支持系统语音朗读（window.speechSynthesis 不可用）。'
        emit()
        return false
      }
      if (!segments.length) {
        state = 'done'
        message = '本章没有可朗读的正文。'
        emit()
        return false
      }
      const index = segmentIndexAt(segments, fromOffset)
      if (index < 0) {
        currentIndex = -1
        state = 'done'
        message = '当前位置之后没有可朗读的正文。'
        emit()
        return false
      }
      rangeEndOffset = null
      cancelCurrent()
      speakIndex(index)
      return true
    },
    playRange(start: number, end: number) {
      if (!synth) {
        state = 'unavailable'
        message = '当前环境不支持系统语音朗读（window.speechSynthesis 不可用）。'
        emit()
        return false
      }
      if (!segments.length || end <= start) {
        state = 'done'
        message = '选中区域没有可朗读的正文。'
        emit()
        return false
      }
      const index = segmentIndexAt(segments, start)
      if (index < 0 || segments[index].start >= end) {
        currentIndex = -1
        state = 'done'
        message = '选中区域没有可朗读的正文。'
        emit()
        return false
      }
      rangeEndOffset = end
      cancelCurrent()
      speakIndex(index)
      return true
    },
    pause() {
      if (!synth || state !== 'speaking') return
      try { synth.pause() } catch { /* 暂停失败时保持原状态，不假装已暂停 */ return }
      state = 'paused'
      emit()
    },
    resume() {
      if (!synth || state !== 'paused') return
      try { synth.resume() } catch { return }
      state = 'speaking'
      emit()
    },
    stop() {
      if (!synth) return
      rangeEndOffset = null
      cancelCurrent()
      currentIndex = -1
      state = segments.length ? 'idle' : 'done'
      message = ''
      emit()
    },
    dispose() {
      if (disposed) return
      disposed = true
      cancelCurrent()
      listeners.clear()
    },
    setRate(next) {
      if (!TTS_RATES.includes(next) || rate === next) return
      rate = next
      if (current) current.rate = next
    },
    setVoice(next) {
      voice = next
      if (current) current.voice = next?.raw ?? null
    },
    voices() {
      try { return synth?.getVoices() ?? [] } catch { return [] }
    },
    available() {
      return !!synth
    },
  }
}
