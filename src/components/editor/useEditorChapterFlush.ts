import { useEffect, useLayoutEffect, useRef, useState, type MutableRefObject } from 'react'
import type { Chapter } from '@/lib/types'
import type { EditorSurface } from '@/lib/editor/editorSurface'
import { countWords } from '@/lib/editor/textStats'
import { registerEditorDraftFlush, flushEditorDraftNow } from '@/lib/editor/draftFlush'
import { DESKTOP, getDesktopState, subscribeDesktop } from '@/lib/app/desktop'
import { getPortableState, subscribePortable } from '@/lib/storage/fileBackend'

/** 按章节 id 记账的元信息（标题/摘要）防抖冲刷队列；失败不吞、自动放回待重试 */
export function useEditorMetaFlush() {
  const metaTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const metaPending = useRef(new Map<string, () => Promise<void>>())
  const metaFlush = useRef<() => Promise<{ ok: boolean; errors: unknown[] }>>(async () => {
    const jobs = [...metaPending.current.entries()]
    metaPending.current.clear()
    const errors: unknown[] = []
    await Promise.all(jobs.map(async ([id, job]) => {
      try {
        await job()
      } catch (e) {
        errors.push(e)
        if (!metaPending.current.has(id)) metaPending.current.set(id, job)
      }
    }))
    return { ok: errors.length === 0, errors }
  })
  return { metaTimer, metaPending, metaFlush }
}

/** 摘要框自适应高度（上限 180px） */
export function useSummaryAutoHeight(summary: string | undefined) {
  const summaryRef = useRef<HTMLTextAreaElement>(null)
  useLayoutEffect(() => {
    const el = summaryRef.current
    if (!el) return
    el.style.boxSizing = 'border-box'
    el.style.height = 'auto'
    const maxH = 180
    const h = Math.min(el.scrollHeight, maxH)
    el.style.height = h + 'px'
    el.style.overflowY = el.scrollHeight > maxH ? 'auto' : 'hidden'
  }, [summary])
  return summaryRef
}

/** 订阅桌面/便携端底层落盘错误与待写状态 */
export function useEditorDiskStatus() {
  const [diskError, setDiskError] = useState('')
  const [diskPending, setDiskPending] = useState(false)
  useEffect(() => {
    const sync = () => {
      if (DESKTOP) {
        const s = getDesktopState()
        setDiskError(s.lastError || (s.writeLocked ? s.writeLockReason : ''))
        setDiskPending(s.dirty || s.saving)
      } else {
        const s = getPortableState()
        setDiskError(s.lastError || (s.writeLocked ? s.writeLockReason : ''))
        setDiskPending(s.dirty || s.saving)
      }
    }
    sync()
    return DESKTOP ? subscribeDesktop(sync) : subscribePortable(sync)
  }, [])
  return { diskError, diskPending }
}

interface FlushGuardsArgs {
  taRef: MutableRefObject<EditorSurface | null>
  activeRef: MutableRefObject<Chapter | null>
  chaptersRef: MutableRefObject<Chapter[]>
  draftRef: MutableRefObject<string>
  autosaveTimer: MutableRefObject<ReturnType<typeof setTimeout> | undefined>
  flashTimer: MutableRefObject<ReturnType<typeof setTimeout> | undefined>
  metaTimer: MutableRefObject<ReturnType<typeof setTimeout> | undefined>
  typewriterRafRef: MutableRefObject<number | null>
  metaFlush: MutableRefObject<() => Promise<{ ok: boolean; errors: unknown[] }>>
  withSpans: (ch: Chapter) => { aiSpans?: Chapter['aiSpans'] }
  enqueueSave: (id: string, task: () => Promise<Chapter>) => Promise<Chapter>
  saveChapterWithAi: (ch: Chapter) => Promise<void>
  onUnmountFlushError: () => void
}

/** 关窗（pagehide / visibilitychange）与组件卸载时的草稿冲刷守卫 */
export function useEditorDraftFlushGuards({
  taRef,
  activeRef,
  chaptersRef,
  draftRef,
  autosaveTimer,
  flashTimer,
  metaTimer,
  typewriterRafRef,
  metaFlush,
  withSpans,
  enqueueSave,
  saveChapterWithAi,
  onUnmountFlushError,
}: FlushGuardsArgs) {
  useEffect(() => {
    const flush = () => {
      // IME 组合态期间切后台/失焦不强行落盘未上屏拼音
      if (taRef.current?.isComposing?.()) return
      void flushEditorDraftNow()
    }
    const onVis = () => { if (document.visibilityState === 'hidden') flush() }
    registerEditorDraftFlush(async () => {
      const ch = activeRef.current
      if (!ch || draftRef.current === ch.content) return
      const text = draftRef.current
      const id = ch.id
      const spansAtFlush = withSpans({ ...ch, content: text }).aiSpans
      await enqueueSave(id, async () => {
        const cur = chaptersRef.current.find(c => c.id === id) ?? ch
        const next: Chapter = { ...cur, content: text, wordCount: countWords(text), updatedAt: Date.now() }
        if (spansAtFlush?.length) next.aiSpans = spansAtFlush
        else delete next.aiSpans
        await saveChapterWithAi(next)
        return next
      })
    })
    window.addEventListener('pagehide', flush)
    document.addEventListener('visibilitychange', onVis)
    return () => {
      registerEditorDraftFlush(null)
      window.removeEventListener('pagehide', flush)
      document.removeEventListener('visibilitychange', onVis)
    }
  }, [taRef, activeRef, chaptersRef, draftRef, withSpans, enqueueSave, saveChapterWithAi])

  // 卸载时清理全部定时器并冲刷未落库正文/元信息，防止切走 / 关项目丢稿
  useEffect(() => () => {
    clearTimeout(autosaveTimer.current)
    clearTimeout(flashTimer.current)
    clearTimeout(metaTimer.current)
    if (typewriterRafRef.current !== null) {
      cancelAnimationFrame(typewriterRafRef.current)
      typewriterRafRef.current = null
    }
    metaFlush.current?.()
    const ch = activeRef.current
    if (ch && draftRef.current !== ch.content) {
      const text = draftRef.current
      const id = ch.id
      const spansAtUnmount = withSpans({ ...ch, content: text }).aiSpans
      void enqueueSave(id, async () => {
        const cur = chaptersRef.current.find(c => c.id === id) ?? ch
        const next: Chapter = { ...cur, content: text, wordCount: countWords(text), updatedAt: Date.now() }
        if (spansAtUnmount?.length) next.aiSpans = spansAtUnmount
        else delete next.aiSpans
        await saveChapterWithAi(next)
        return next
      }).catch(onUnmountFlushError)
    }
  }, [autosaveTimer, flashTimer, metaTimer, typewriterRafRef, metaFlush, activeRef, chaptersRef, draftRef, withSpans, enqueueSave, saveChapterWithAi, onUnmountFlushError])
}
