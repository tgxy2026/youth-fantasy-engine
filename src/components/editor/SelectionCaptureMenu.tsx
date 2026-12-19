/**
 * 正文选区 · 「存为灵感素材 / 存为参考资料」轻量菜单（4.0 · Phase D · D-2）
 *
 * 挂在编辑器选区快捷条下（`EditorSelectionBar` 内渲染），独立组件不塞进 `NovelEditor.tsx`；
 * 选区仍由编辑器持有：这里只读文本并调 `selectionCaptureOps` 落库，不改正文、不动撤销栈。
 * 菜单打开时两步：① 选存为哪一类；② 确认类型 / 标题 / 标签后保存（失败保留界面与文本，可重试）。
 */
import { useEffect, useState } from 'react'
import { Button } from '@/components/common/Button'
import { showToast } from '@/components/dialogs/dialogs'
import * as db from '@/lib/db'
import {
  IDEA_CAPTURE_TYPES, defaultKbCaptureTitle, normalizeSelection, suggestIdeaType,
} from '@/lib/editor/selectionCapture'
import {
  loadCaptureContext, saveSelectionAsIdea, saveSelectionAsKb, type CaptureContextInfo,
} from '@/lib/editor/selectionCaptureOps'

interface Props {
  /** 选区文本（来自选区快捷条） */
  text: string
  /** 当前章 id（可空：取不到章信息时来源降级） */
  chapterId?: string | null
  onClose: () => void
  /** 保存成功后回调（父级关菜单并收起选区条） */
  onDone?: () => void
}

type Step = 'menu' | 'idea' | 'kb'

export default function SelectionCaptureMenu({ text, chapterId, onClose, onDone }: Props) {
  const [step, setStep] = useState<Step>('menu')
  const [ctx, setCtx] = useState<CaptureContextInfo | null>(null)
  const [ctxError, setCtxError] = useState('')
  const [type, setType] = useState<string>(() => suggestIdeaType(text))
  const [kbTitle, setKbTitle] = useState('')
  const [kbTags, setKbTags] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const previewText = normalizeSelection(text)
  const textLen = previewText.length

  useEffect(() => {
    let alive = true
    const pid = db.getCurrentProjectId()
    if (!pid) { setCtxError('当前没有打开的项目，无法保存'); return }
    void loadCaptureContext(pid, chapterId).then(info => {
      if (!alive) return
      setCtx(info)
      setKbTitle(defaultKbCaptureTitle(info.sourceLabel))
    }).catch(e => {
      if (alive) setCtxError('读取章节信息失败：' + (e instanceof Error ? e.message : String(e)))
    })
    return () => { alive = false }
  }, [chapterId])

  const saveIdea = async () => {
    if (!ctx || saving) return
    if (textLen === 0) { setError('选区是空的，没有可保存的内容'); return }
    setSaving(true); setError('')
    const r = await saveSelectionAsIdea({ projectId: ctx.projectId, text, type, source: ctx.sourceLabel })
    setSaving(false)
    if (!r.ok) {
      setError(r.error ?? '保存失败')
      showToast('保存灵感素材失败：' + (r.error ?? '未知原因'), 'error')
      return
    }
    if (r.dupPeers?.length) {
      showToast(`已存入灵感素材${r.code ? ' ' + r.code : ''}（与 ${r.dupPeers.join('、')} 近似，可去灵感素材表核对）`, 'info')
    } else {
      showToast(`已存入灵感素材${r.code ? ' ' + r.code : ''}`, 'success')
    }
    onDone?.()
  }

  const saveKb = async () => {
    if (!ctx || saving) return
    if (textLen === 0) { setError('选区是空的，没有可保存的内容'); return }
    setSaving(true); setError('')
    const r = await saveSelectionAsKb({
      projectId: ctx.projectId, text, title: kbTitle, source: ctx.sourceLabel, tags: kbTags,
    })
    setSaving(false)
    if (!r.ok) {
      setError(r.error ?? '保存失败')
      showToast('保存参考资料失败：' + (r.error ?? '未知原因'), 'error')
      return
    }
    showToast(r.truncated
      ? `已存入参考资料「${r.title ?? ''}」（内容超长已截断；默认未启用）`
      : `已存入参考资料「${r.title ?? ''}」（默认未启用，到「素材资料 → 我的资料」勾选启用）`, 'success')
    onDone?.()
  }

  return (
    <div role="menu" aria-label="存为素材与参考资料"
      // 外层的选区条 onMouseDown preventDefault（保住正文选区）会阻止菜单输入框获得焦点，这里截住冒泡
      onMouseDown={e => e.stopPropagation()}
      onKeyDown={e => { if (e.key === 'Escape' && !e.nativeEvent.isComposing) onClose() }}
      className="rounded-lg border border-ink-600/90 bg-ink-900/95 backdrop-blur-sm shadow-xl p-2 text-11 max-w-[24rem]">
      {step === 'menu' && (
        <div className="flex flex-wrap items-center gap-1">
          <span className="px-1 text-10 text-ink-500">选区 {textLen} 字 · 存为</span>
          <Button variant="secondary" size="xs" onClick={() => setStep('idea')}>灵感素材</Button>
          <Button variant="secondary" size="xs" onClick={() => setStep('kb')}>参考资料</Button>
          <Button variant="bare" size="xs" className="text-ink-500" onClick={onClose}>取消</Button>
        </div>
      )}

      {step !== 'menu' && (
        <div className="space-y-1.5">
          <div className="flex items-center gap-2">
            <Button variant="bare" size="xs" className="text-ink-400" onClick={() => { setStep('menu'); setError('') }}>← 返回</Button>
            <span className="text-11 font-medium text-ink-200">{step === 'idea' ? '存为灵感素材' : '存为参考资料'}</span>
            <span className="ml-auto text-10 text-ink-500">{textLen} 字</span>
          </div>
          {ctxError && <div role="alert" className="text-11 text-danger leading-relaxed">{ctxError}</div>}
          {!ctx && !ctxError && <div className="text-10 text-ink-500">读取章节信息…</div>}
          {ctx && (
            <div className="text-10 text-ink-500 break-words">来源：{ctx.sourceLabel}</div>
          )}
          {previewText && (
            <div className="line-clamp-2 rounded border border-ink-700/70 bg-ink-950/60 px-2 py-1 text-10 text-ink-300 leading-relaxed">
              {previewText}
            </div>
          )}

          {step === 'idea' && (
            <div className="flex flex-wrap items-center gap-1.5">
              <select className="h-7 bg-ink-900 border border-ink-700 rounded px-2 text-11 text-ink-100 outline-none"
                aria-label="灵感类型" value={type} onChange={e => setType(e.target.value)}>
                {IDEA_CAPTURE_TYPES.map(t => <option key={t} value={t}>{t}</option>)}
              </select>
              <Button variant="primary" size="xs" disabled={!ctx || saving || textLen === 0} onClick={() => void saveIdea()}>
                {saving ? '保存中…' : '保存为灵感'}
              </Button>
              <span className="text-10 text-ink-500">状态记为「未用」</span>
            </div>
          )}

          {step === 'kb' && (
            <div className="space-y-1.5">
              <input className="h-7 w-full bg-ink-900 border border-ink-700 rounded px-2 text-11 text-ink-100 outline-none focus:border-amber/50"
                aria-label="参考资料标题" placeholder="参考资料标题" value={kbTitle} onChange={e => setKbTitle(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) void saveKb() }} />
              <div className="flex flex-wrap items-center gap-1.5">
                <input className="h-7 flex-1 min-w-[8rem] bg-ink-900 border border-ink-700 rounded px-2 text-11 text-ink-100 outline-none focus:border-amber/50"
                  aria-label="参考资料标签" placeholder="标签（逗号分隔，可选）" value={kbTags} onChange={e => setKbTags(e.target.value)}
                  onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) void saveKb() }} />
                <Button variant="primary" size="xs" disabled={!ctx || saving || textLen === 0} onClick={() => void saveKb()}>
                  {saving ? '保存中…' : '保存为资料'}
                </Button>
              </div>
              <div className="text-10 text-ink-500">默认不启用（不自动注入），到「素材资料 → 我的资料」勾选后才参与召回。</div>
            </div>
          )}

          {error && <div role="alert" className="text-11 text-danger leading-relaxed">{error}</div>}
        </div>
      )}
    </div>
  )
}
