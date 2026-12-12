/**
 * 创意写作 · 滚动状态矩阵预览 / 纠偏卡片（3.9.2 · W2-2）。
 *
 * 存 `settingsKV` 的 `rollingState392`（≤ 800 字）；作者可随时展开查看、手动编辑纠偏或清空重置。
 */
import { useEffect, useState } from 'react'
import { RotateCcw, Save } from 'lucide-react'
import { Button } from '@/components/common/Button'
import { showToast } from '@/components/dialogs/dialogs'
import * as db from '@/lib/db'
import { useSaveHotkey } from '@/lib/app/useSaveHotkey'
import {
  ROLLING_STATE_MAX_CHARS, loadRollingState, resetRollingState, saveRollingState,
  type RollingStateDoc,
} from '@/lib/creative/rollingState'

export default function RollingStateCard({ running }: { running: boolean }) {
  const pid = db.getCurrentProjectId()
  const [open, setOpen] = useState(false)
  const [doc, setDoc] = useState<RollingStateDoc | null>(null)
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!pid) { setDoc(null); setDraft(''); return }
    let cancelled = false
    void loadRollingState(pid)
      .then(d => { if (!cancelled) { setDoc(d); setDraft(d.summary) } })
      .catch(() => {})
    return () => { cancelled = true }
  }, [pid, running])

  const dirty = !!pid && draft.trim() !== (doc?.summary ?? '').trim()
  const chars = draft.trim().length

  const onSave = async () => {
    if (!pid) return
    setBusy(true)
    try {
      const saved = await saveRollingState(pid, draft, { editedByUser: true })
      setDoc(saved)
      setDraft(saved.summary)
      showToast('已保存滚动状态纠偏', 'success')
    } catch (e) {
      showToast(e instanceof Error ? e.message : '保存滚动状态失败', 'error')
    } finally {
      setBusy(false)
    }
  }

  const saveScope = useSaveHotkey(() => { void onSave() }, open && dirty && !running && !busy)
  if (!pid) return null

  const onReset = async () => {
    if (!pid) return
    setBusy(true)
    try {
      const next = await resetRollingState(pid)
      setDoc(next)
      setDraft('')
      showToast('已清空滚动状态矩阵', 'success')
    } catch (e) {
      showToast(e instanceof Error ? e.message : '重置滚动状态失败', 'error')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div data-save-scope={saveScope} className="mt-2 rounded-lg border border-ink-700/80 bg-ink-900/40 px-3 py-2 text-11">
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => setOpen(v => !v)}
          className="text-left font-medium text-ink-200 hover:text-ink-100"
        >
          {open ? '▾ ' : '▸ '}滚动状态矩阵
        </button>
        <span className="text-ink-500">
          {doc?.summary ? `${doc.summary.length}/${ROLLING_STATE_MAX_CHARS} 字${doc.editedByUser ? ' · 已人工纠偏' : ''}` : '暂无记录（首章落库后自动累积）'}
        </span>
      </div>
      {open && (
        <div className="mt-2 space-y-2">
          <textarea
            value={draft}
            onChange={e => setDraft(e.target.value)}
            disabled={running || busy}
            maxLength={ROLLING_STATE_MAX_CHARS}
            spellCheck={false}
            placeholder="记录当前关键人物位置、境界、关键道具与未结冲突（≤ 800 字，自动每章追加并按尾保留，也可随时手改纠偏）。"
            className="h-24 w-full resize-y rounded border border-ink-700 bg-ink-900 px-2.5 py-1.5 text-11 leading-relaxed text-ink-200 outline-none focus:border-amber/50 disabled:opacity-60"
          />
          <div className="flex flex-wrap items-center gap-2">
            <Button size="xs" variant="secondary" disabled={running || busy || !dirty} onClick={() => void onSave()}>
              <Save size={11} /> 保存纠偏
            </Button>
            <Button size="xs" variant="secondary" disabled={running || busy || (!draft && !doc?.summary)} onClick={() => void onReset()}>
              <RotateCcw size={11} /> 清空重置
            </Button>
            <span className="ml-auto text-10 text-ink-500">{chars}/{ROLLING_STATE_MAX_CHARS} 字</span>
          </div>
        </div>
      )}
    </div>
  )
}
