/**
 * M2｜「试演 → 节拍草稿」预览确认弹窗（懒加载，零首屏开销）
 * 文案严格对齐 4.1.4 Step 1 定稿。
 */
import { useEffect, useState } from 'react'
import { Plus, Trash2 } from 'lucide-react'
import * as db from '@/lib/db'
import type { Chapter } from '@/lib/types'
import type { TavernMessage } from '@/lib/tavern/types'
import { foldVh } from '@/lib/settings/theme'
import { Modal } from '@/components/dialogs/Modal'
import { Button } from '@/components/common/Button'
import { showToast } from '@/components/dialogs/dialogs'
import { applyRehearsalBeatsToChapter, extractRehearsalBeats } from '@/lib/tavern/rehearsalToBeats'

interface Props {
  open: boolean
  messages: TavernMessage[]
  speakerNames?: Record<string, string>
  defaultChapterId?: string
  onClose: () => void
}

export default function RehearsalBeatsDialog({
  open,
  messages,
  speakerNames,
  defaultChapterId,
  onClose,
}: Props) {
  const [chapters, setChapters] = useState<Chapter[]>([])
  const [chapterId, setChapterId] = useState(defaultChapterId ?? '')
  const [mode, setMode] = useState<'append' | 'replace'>('append')
  const [beats, setBeats] = useState<string[]>([])
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!open) return
    setBeats(extractRehearsalBeats(messages, { speakerNames, maxBeats: 6 }))
    let alive = true
    void db.getAllChapters().then(list => {
      if (!alive) return
      setChapters(list)
      setChapterId(prev => prev || defaultChapterId || list[0]?.id || '')
    })
    return () => { alive = false }
  }, [open, messages, speakerNames, defaultChapterId])

  if (!open) return null

  const handleConfirm = async () => {
    const pid = db.getCurrentProjectId()
    const validBeats = beats.map(s => s.trim()).filter(Boolean)
    if (!pid || !chapterId) { showToast('请先选择目标章节', 'info'); return }
    if (!validBeats.length) { showToast('请至少保留一条节拍草稿', 'info'); return }
    setSaving(true)
    try {
      await applyRehearsalBeatsToChapter(pid, chapterId, validBeats, mode)
      showToast(`已写入 ${validBeats.length} 条节拍草稿到所选章节`, 'success')
      onClose()
    } catch (e) {
      showToast(e instanceof Error ? e.message : '写入节拍草稿失败', 'error')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="试演转节拍草稿 · 预览确认"
      width="lg"
      footer={(
        <div className="flex items-center justify-end gap-2">
          <Button variant="secondary" disabled={saving} onClick={onClose}>取消</Button>
          <Button variant="primary" disabled={saving || !chapterId || beats.every(b => !b.trim())} onClick={() => void handleConfirm()}>
            {saving ? '写入中…' : '确认写入节拍'}
          </Button>
        </div>
      )}
    >
      <div className="space-y-3">
        <div className="rounded-lg border border-amber/30 bg-amber/8 px-3 py-2 text-11 text-amber">
          不会自动覆盖已有细纲；请先选择目标章节与写入方式（追加到末尾 / 替换草稿）。
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          <label className="space-y-1 text-11 text-ink-400">
            <span>目标章节</span>
            <select
              value={chapterId}
              onChange={e => setChapterId(e.target.value)}
              className="w-full h-8 px-2.5 rounded-lg bg-ink-900 border border-ink-700 text-12 text-ink-100"
            >
              {chapters.length === 0 && <option value="">当前项目暂无章节</option>}
              {chapters.map(c => (
                <option key={c.id} value={c.id}>{c.title}</option>
              ))}
            </select>
          </label>
          <div className="space-y-1 text-11 text-ink-400">
            <span>写入方式</span>
            <div className="flex items-center gap-2 h-8">
              <Button variant="toggle" size="xs" selected={mode === 'append'} onClick={() => setMode('append')}>
                追加到末尾
              </Button>
              <Button variant="toggle" size="xs" selected={mode === 'replace'} onClick={() => setMode('replace')}>
                替换草稿
              </Button>
            </div>
          </div>
        </div>

        <div className="space-y-2 overflow-y-auto pr-0.5" style={{ maxHeight: foldVh('42vh') }}>
          {beats.length === 0 ? (
            <p className="text-12 text-ink-500 py-4 text-center">当前试演暂无可提炼的有效对话轮次。</p>
          ) : beats.map((line, i) => (
            <div key={i} className="flex items-start gap-2">
              <span className="text-11 text-ink-500 ws-num mt-1.5 w-5 text-right shrink-0">{i + 1}.</span>
              <input
                value={line}
                onChange={e => setBeats(prev => prev.map((v, idx) => (idx === i ? e.target.value : v)))}
                className="flex-1 h-8 px-2.5 rounded-lg bg-ink-900 border border-ink-700 text-12 text-ink-100"
              />
              <Button
                variant="icon-danger"
                iconOnly
                size="xs"
                title="删除此条节拍"
                onClick={() => setBeats(prev => prev.filter((_, idx) => idx !== i))}
              >
                <Trash2 size={12} />
              </Button>
            </div>
          ))}
        </div>

        <Button variant="secondary" size="xs" onClick={() => setBeats(prev => [...prev, ''])}>
          <Plus size={12} /> 手动补充一条节拍
        </Button>
      </div>
    </Modal>
  )
}
