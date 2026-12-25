/**
 * 合集「篇目档案」编辑弹窗（4.1.0）。
 *
 * 编辑 Volume 上的可选档案字段：状态 / 目标字数 / 标签 / 备注（标题与简介仍走改名与简介）。
 * 入口：散文篇目列表每一篇的「档案」按钮、短篇章节树每一篇的「档案」按钮；保存后由调用方刷新。
 */
import { useEffect, useState } from 'react'
import { Modal } from '@/components/dialogs/Modal'
import { Button } from '@/components/common/Button'
import { showToast } from '@/components/dialogs/dialogs'
import * as db from '@/lib/db'
import type { Volume } from '@/lib/types'
import {
  PIECE_STATUSES, applyProfileToVolume, isTargetWordsInvalid, profileFormOf, type PieceProfileForm,
} from '@/lib/collection/pieceProfile'

interface Props {
  open: boolean
  vol: Volume | null
  onClose: () => void
  onSaved?: () => void | Promise<void>
}

const inputCls = 'w-full rounded-md border border-ink-700 bg-ink-900/70 px-2.5 py-1.5 text-12 text-ink-100 outline-none focus:border-amber/60 placeholder:text-ink-600'

export default function PieceProfileDialog({ open, vol, onClose, onSaved }: Props) {
  const [form, setForm] = useState<PieceProfileForm>(() => profileFormOf(vol))
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (open) setForm(profileFormOf(vol))
  }, [open, vol?.id, vol?.pieceStatus, vol?.targetWords, vol?.tags, vol?.pieceNotes]) // eslint-disable-line react-hooks/exhaustive-deps

  if (!vol) return null
  const titleText = vol.title?.trim() || '未命名篇目'

  const submit = async () => {
    if (saving) return
    if (isTargetWordsInvalid(form.targetWords)) {
      showToast('目标字数请填正整数，或留空表示不设目标', 'error')
      return
    }
    setSaving(true)
    try {
      await db.saveVolume(applyProfileToVolume(vol, form))
      window.dispatchEvent(new Event('yfe:volumes-changed'))
      showToast(`已保存篇目档案「${titleText}」`, 'success')
      await onSaved?.()
      onClose()
    } catch (e) {
      showToast(`保存篇目档案失败：${e instanceof Error ? e.message : String(e)}`, 'error')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      open={open}
      onClose={saving ? () => {} : onClose}
      title="篇目档案"
      width="md"
      footer={
        <>
          <Button variant="secondary" size="sm" onClick={onClose} disabled={saving}>取消</Button>
          <Button variant="primary" size="sm" onClick={() => void submit()} disabled={saving}>{saving ? '保存中…' : '保存档案'}</Button>
        </>
      }
    >
      <div className="space-y-3" data-piece-profile-dialog>
        <div className="rounded-lg border border-ink-700/70 bg-ink-900/50 px-3 py-2 text-12 text-ink-200">
          篇目：<span className="font-medium text-ink-50">{titleText}</span>
          <p className="mt-1 text-10 leading-relaxed text-ink-500">档案只描述这一篇，不进入 AI 设定资料；状态 / 目标 / 标签 / 备注随时可改。</p>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <label className="block">
            <span className="mb-1 block text-11 text-ink-400">状态</span>
            <select
              value={form.status}
              onChange={e => setForm(f => ({ ...f, status: e.target.value }))}
              className={inputCls}
            >
              <option value="">未设置</option>
              {PIECE_STATUSES.map(s => <option key={s} value={s}>{s}</option>)}
            </select>
          </label>
          <label className="block">
            <span className="mb-1 block text-11 text-ink-400">目标字数</span>
            <input
              type="number"
              min={1}
              step={100}
              inputMode="numeric"
              value={form.targetWords}
              onChange={e => setForm(f => ({ ...f, targetWords: e.target.value }))}
              placeholder="留空不设目标"
              className={inputCls}
            />
          </label>
        </div>
        <label className="block">
          <span className="mb-1 block text-11 text-ink-400">标签</span>
          <input
            type="text"
            value={form.tags}
            onChange={e => setForm(f => ({ ...f, tags: e.target.value }))}
            placeholder="用逗号或顿号分隔，如：童年、江南、成长"
            className={inputCls}
          />
        </label>
        <label className="block">
          <span className="mb-1 block text-11 text-ink-400">备注</span>
          <textarea
            value={form.notes}
            onChange={e => setForm(f => ({ ...f, notes: e.target.value }))}
            rows={4}
            placeholder="这一篇的灵感、修改提醒、投稿去向…（仅自己可见）"
            className={`${inputCls} resize-y leading-relaxed`}
          />
        </label>
      </div>
    </Modal>
  )
}
