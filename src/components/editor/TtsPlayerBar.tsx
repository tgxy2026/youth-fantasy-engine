/**
 * 听书校对控制条（3.9.0 · Stage 3B / C3）。
 *
 * 紧凑地贴在状态栏上方：播放 / 暂停 / 停止、从光标起读、语速与本机音色选择。
 * 语音全部走系统 `speechSynthesis`（离线、零打包体积），正文不会发往任何服务器。
 * 环境不支持时显示明确原因并禁用播放，不假装出声。
 */
import { useEffect, useRef, useState, type RefObject } from 'react'
import type { EditorSurface } from '@/lib/editor/editorSurface'
import { Pause, Play, Square, X } from 'lucide-react'
import { Button } from '@/components/common/Button'
import {
  createTtsReader, preferredVoices, splitTtsSegments,
  TTS_RATES, type TtsRate, type TtsSegment, type TtsSnapshot, type TtsVoice, type TtsReader,
} from '@/lib/editor/ttsReader'

export interface TtsPlayRequest {
  nonce: number
  start: number
  end?: number
}

interface Props {
  text: string
  chapterId: string
  taRef: RefObject<EditorSurface | null>
  playRequest?: TtsPlayRequest | null
  manualScrollPaused?: boolean
  onActiveSegmentChange?: (segment: TtsSegment | null) => void
  autoNext?: boolean
  onToggleAutoNext?: (v: boolean) => void
  onChapterDone?: () => void
  onManualStop?: () => void
  onClose: () => void
}

export function TtsPlayerBar({
  text, chapterId, taRef, playRequest, manualScrollPaused, onActiveSegmentChange,
  autoNext = false, onToggleAutoNext, onChapterDone, onManualStop, onClose,
}: Props) {
  const readerRef = useRef<TtsReader | null>(null)
  if (!readerRef.current) readerRef.current = createTtsReader()
  const reader = readerRef.current
  const [snapshot, setSnapshot] = useState<TtsSnapshot>(() => reader.snapshot())
  const [voices, setVoices] = useState<TtsVoice[]>(() => preferredVoices(reader.voices()))
  const [voiceURI, setVoiceURI] = useState('')
  const [rate, setRate] = useState<TtsRate>(1)

  const onActiveSegRef = useRef(onActiveSegmentChange)
  onActiveSegRef.current = onActiveSegmentChange
  const onChapterDoneRef = useRef(onChapterDone)
  onChapterDoneRef.current = onChapterDone
  const lastPlayNonceRef = useRef(0)
  const prevStateRef = useRef<TtsSnapshot['state']>(snapshot.state)

  useEffect(() => reader.subscribe(setSnapshot), [reader])
  useEffect(() => {
    const active = (snapshot.state === 'speaking' || snapshot.state === 'paused') ? snapshot.segment : null
    onActiveSegRef.current?.(active)
    if (prevStateRef.current === 'speaking' && snapshot.state === 'done' && autoNext) {
      onChapterDoneRef.current?.()
    }
    prevStateRef.current = snapshot.state
  }, [snapshot, autoNext])
  useEffect(() => () => { onActiveSegRef.current?.(null) }, [])

  useEffect(() => { reader.setSegments(splitTtsSegments(text)) }, [reader, text])
  useEffect(() => {
    if (!playRequest || playRequest.nonce === lastPlayNonceRef.current) return
    lastPlayNonceRef.current = playRequest.nonce
    if (playRequest.end !== undefined && playRequest.end > playRequest.start) {
      reader.playRange(playRequest.start, playRequest.end)
    } else {
      reader.play(playRequest.start)
    }
  }, [reader, playRequest])
  // 切章必须马上 cancel：否则旧章的语音队列会继续往下念（首次挂载没有旧队列，不必 stop）
  const mountedChapter = useRef(chapterId)
  useEffect(() => {
    if (mountedChapter.current === chapterId) return
    mountedChapter.current = chapterId
    reader.stop()
  }, [reader, chapterId])
  // 卸载 / 关页面时 stop() 会 cancel 语音队列；不用 dispose()，避免 StrictMode 的假卸载把 reader 永久作废
  useEffect(() => () => reader.stop(), [reader])
  useEffect(() => {
    const stop = () => reader.stop()
    window.addEventListener('beforeunload', stop)
    return () => window.removeEventListener('beforeunload', stop)
  }, [reader])

  useEffect(() => {
    const refresh = () => {
      const list = preferredVoices(reader.voices())
      setVoices(list)
      setVoiceURI(previous => {
        if (previous && list.some(voice => voice.voiceURI === previous)) return previous
        const first = list[0]
        if (!first) return ''
        reader.setVoice(first)
        return first.voiceURI
      })
    }
    refresh()
    const synth = typeof window !== 'undefined' ? window.speechSynthesis : null
    synth?.addEventListener?.('voiceschanged', refresh)
    return () => synth?.removeEventListener?.('voiceschanged', refresh)
  }, [reader])

  const unavailable = snapshot.state === 'unavailable'
  const speaking = snapshot.state === 'speaking'
  const paused = snapshot.state === 'paused'
  const progress = snapshot.total ? `第 ${Math.max(0, snapshot.index + 1)} / ${snapshot.total} 段` : '暂无正文'
  const excerpt = snapshot.segment
    ? snapshot.segment.text.replace(/\s+/g, ' ').slice(0, 60)
    : (snapshot.message || '点击「朗读本章」开始。')

  const toggle = () => {
    if (speaking) { reader.pause(); return }
    if (paused) { reader.resume(); return }
    reader.play(0)
  }
  const changeRate = (value: string) => {
    const next = Number(value)
    const matched = TTS_RATES.find(item => item === next)
    if (!matched) return
    setRate(matched)
    reader.setRate(matched)
  }
  const changeVoice = (uri: string) => {
    setVoiceURI(uri)
    reader.setVoice(voices.find(voice => voice.voiceURI === uri) ?? null)
  }

  return (
    <div className="shrink-0 border-t border-ink-700/60 bg-ink-900/90 backdrop-blur-sm px-4 py-1.5 flex flex-wrap items-center gap-2 text-11 text-ink-400"
      title="听书校对：使用本机系统语音离线朗读，正文不会发往任何服务器">
      <Button variant="bare" size="sm" disabled={unavailable} onClick={toggle}
        className="flex items-center gap-1 px-2 py-0.5 rounded-md border border-ink-700/75 text-ink-300 hover:text-amber transition-colors"
        title={speaking ? '暂停朗读' : paused ? '继续朗读' : '从本章开头朗读'}>
        {speaking ? <Pause size={11} /> : <Play size={11} />}
        {speaking ? '暂停' : paused ? '继续' : '朗读本章'}
      </Button>
      <Button variant="bare" size="sm" disabled={unavailable}
        onClick={() => reader.play(taRef.current?.selectionStart ?? 0)}
        className="px-2 py-0.5 rounded-md border border-ink-700/75 text-ink-300 hover:text-amber transition-colors"
        title="从当前光标位置开始朗读">
        从光标起读
      </Button>
      <Button variant="bare" size="sm" disabled={unavailable} onClick={() => { onManualStop?.(); reader.stop() }}
        className="flex items-center gap-1 px-2 py-0.5 rounded-md border border-ink-700/75 text-ink-300 hover:text-amber transition-colors"
        title="停止朗读并清空语音队列">
        <Square size={10} /> 停止
      </Button>
      {onToggleAutoNext && (
        <Button variant="bare" size="sm" aria-pressed={autoNext}
          onClick={() => onToggleAutoNext(!autoNext)}
          className={`px-2 py-0.5 rounded-md border transition-colors ${autoNext ? 'bg-amber/15 text-amber border-amber/35' : 'border-ink-700/75 text-ink-400 hover:text-ink-200'}`}
          title="读完本章后自动跳到下一非空章节继续朗读（手动切章或停止会立即中断）">
          连读下一章
        </Button>
      )}
      <span className="text-ink-500 tabular-nums">{progress}</span>
      {manualScrollPaused && speaking && (
        <span className="px-1.5 py-0.5 rounded bg-ink-800 text-10 text-ink-400" title="检测到手动滚动，暂停自动跟随 3 秒">
          手动浏览中
        </span>
      )}
      <span className="min-w-0 max-w-[26rem] truncate text-ink-300" role="status" aria-live="polite">{excerpt}</span>
      <div className="ml-auto flex items-center gap-2">
        <label className="flex items-center gap-1 text-ink-500">
          语速
          <select value={rate} onChange={event => changeRate(event.target.value)}
            className="!h-7 !py-0 !px-1 text-11" aria-label="朗读语速">
            {TTS_RATES.map(item => <option key={item} value={item}>{item}x</option>)}
          </select>
        </label>
        <label className="flex items-center gap-1 text-ink-500">
          音色
          <select value={voiceURI} onChange={event => changeVoice(event.target.value)}
            className="!h-7 !py-0 !px-1 text-11 max-w-[13rem]" aria-label="本机音色">
            {voices.length === 0 && <option value="">默认语音（系统未列出音色）</option>}
            {voices.map(voice => <option key={voice.voiceURI} value={voice.voiceURI}>{voice.name}（{voice.lang}）</option>)}
          </select>
        </label>
        <Button variant="bare" size="sm" onClick={() => { onManualStop?.(); reader.stop(); onClose() }}
          className="p-0.5 text-ink-400 hover:text-ink-100" title="关闭听书" aria-label="关闭听书">
          <X size={12} />
        </Button>
      </div>
      {snapshot.message && (
        <div role={snapshot.state === 'error' ? 'alert' : 'status'}
          className={`basis-full text-10 ${snapshot.state === 'error' || unavailable ? 'text-amber' : 'text-ink-500'}`}>
          {snapshot.message}
        </div>
      )}
    </div>
  )
}
