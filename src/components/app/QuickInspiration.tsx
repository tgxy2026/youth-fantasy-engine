import { useEffect, useRef, useState } from 'react'
import { Lightbulb } from 'lucide-react'
import { Button } from '@/components/common/Button'
import VoiceInputButton from '@/components/creative/VoiceInputButton'
import { addItem, INSPIRATION_MAX } from '@/lib/creative/inspirationBox'
import { registerAuxiliaryLeaveGuard } from '@/lib/editor/leaveBarrier'
import { useSaveHotkey } from '@/lib/app/useSaveHotkey'
import type { Chapter } from '@/lib/types'

/** 快速记录复用灵感夹；每个项目的未提交输入在当前挂载期间独立保留。 */
export default function QuickInspiration({ projectId, onOpen, chapters }: { projectId: string; onOpen: () => void; chapters: Chapter[] }) {
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [notice, setNotice] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  const [chapterByProject, setChapterByProject] = useState<Record<string, string>>({})
  const busyRef = useRef(false)
  const text = drafts[projectId] ?? ''
  const draftRef = useRef(text)
  draftRef.current = text
  const saveRef = useRef<() => Promise<boolean>>(async () => false)
  const save = async () => {
    if (busyRef.current) return false
    if (!text.trim()) return true
    const ownerId = projectId, submitted = text
    busyRef.current = true
    setBusy(true)
    setNotice(current => ({ ...current, [ownerId]: '' }))
    try {
      const result = await addItem(submitted, undefined, ownerId, chapterByProject[ownerId] || undefined)
      if (result.added) {
        setDrafts(current => ({ ...current, [ownerId]: current[ownerId] === submitted ? '' : current[ownerId] }))
        setNotice(current => ({ ...current, [ownerId]: '已保存到本作品的灵感夹。' }))
        if (draftRef.current === submitted) draftRef.current = ''
        return true
      } else {
        const message = result.reason === 'dup' ? '这条灵感已在夹中，输入已保留。' : result.reason === 'full' ? `灵感夹已达 ${INSPIRATION_MAX} 条，输入已保留。` : '请输入灵感。'
        setNotice(current => ({ ...current, [ownerId]: message }))
        return false
      }
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      setNotice(current => ({ ...current, [ownerId]: `保存未确认：${detail}；输入已保留。` }))
      return false
    } finally { busyRef.current = false; setBusy(false) }
  }
  saveRef.current = save
  const saveScope = useSaveHotkey(() => void save(), !busy && !!text.trim())
  useEffect(() => registerAuxiliaryLeaveGuard({
    isDirty: () => !!draftRef.current.trim() || busyRef.current,
    flush: async () => await saveRef.current() ? { ok: true } : { ok: false, scope: 'record', error: '灵感尚未保存，请处理后重试。' },
  }), [])
  return (
    <section aria-label="随手记灵感" data-save-scope={saveScope} className="flex h-full flex-col gap-2">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <h2 className="text-13 font-semibold text-ink-100 flex items-center gap-1.5">
          <Lightbulb size={14} className="text-amber" />随手记灵感
        </h2>
        <label className="ml-auto flex min-w-0 items-center gap-1 text-10 text-ink-400">关联章节
          <select
            aria-label="关联章节"
            disabled={busy}
            value={chapterByProject[projectId] ?? ''}
            onChange={e => setChapterByProject(current => ({ ...current, [projectId]: e.target.value }))}
            className="min-w-0 max-w-32 h-7 rounded-md border border-ink-700 bg-ink-900 px-1.5 text-11 text-ink-100"
          >
            <option value="">不关联</option>
            {chapterByProject[projectId] && !chapters.some(chapter => chapter.id === chapterByProject[projectId]) && (
              <option value={chapterByProject[projectId]}>所选章节不可用</option>
            )}
            {chapters.map(chapter => <option key={chapter.id} value={chapter.id}>{chapter.title || '未命名章节'}</option>)}
          </select>
        </label>
      </div>
      <div className="flex items-center gap-2">
        <input
          type="text"
          aria-label="灵感内容"
          value={text}
          className="min-w-0 flex-1 h-8 rounded-lg border border-ink-700 bg-ink-900 px-2.5 text-12 text-ink-100 outline-none focus:border-amber/50"
          placeholder="记下一个点子、一句台词或一个画面"
          onKeyDown={e => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing && text.trim() && !busy) {
              e.preventDefault()
              void save()
            }
          }}
          onChange={e => { draftRef.current = e.target.value; setDrafts(current => ({ ...current, [projectId]: e.target.value })) }}
        />
        <VoiceInputButton onText={t => { const next = draftRef.current ? `${draftRef.current} ${t}` : t; draftRef.current = next; setDrafts(current => ({ ...current, [projectId]: next })) }} />
      </div>
      <div className="flex items-center gap-2 flex-wrap">
        <Button size="xs" onClick={() => void save()} disabled={busy || !text.trim()}>{busy ? '保存中…' : '保存到灵感夹'}</Button>
        <Button size="xs" variant="secondary" onClick={onOpen}>打开灵感启发</Button>
        {notice[projectId] && <span role="status" className="text-10 text-ink-300 truncate">{notice[projectId]}</span>}
      </div>
    </section>
  )
}
