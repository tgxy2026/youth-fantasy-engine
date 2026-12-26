// ============ 语料库 · 审核页签（逐张通过 / 修改 / 弃用 → 入库）============
import { useCallback, useEffect, useMemo, useState } from 'react'
import { Check, Trash2 } from 'lucide-react'
import { Button } from '@/components/common/Button'
import { showToast } from '@/components/dialogs/dialogs'
import { proseApi, type ProseDraft, type ProseDraftCandidate } from '@/lib/prose/bridge'
import { reviewCardToCard, type ReviewCard } from '@/lib/prose/validate'
import { LIMITS, countWords } from '../../../shared/proseLibrary.mjs'
import { PROSE_INPUT_CLS } from './proseUiShared'

export function ProseReviewTab({ dir, incoming, onApproved }: { dir: string; incoming: ProseDraft | null; onApproved: () => void }) {
  const [draft, setDraft] = useState<ProseDraft | null>(null)
  const [drafts, setDrafts] = useState<{ id: string; updatedAt: number }[]>([])
  const [allowExternal, setAllowExternal] = useState<Record<string, boolean>>({})
  const [busyUid, setBusyUid] = useState<string | null>(null)
  const [edits, setEdits] = useState<Record<string, { title: string; body: string }>>({})
  const [confirmDeleteDraftId, setConfirmDeleteDraftId] = useState<string | null>(null)

  const refreshDrafts = useCallback(async () => {
    const r = await proseApi.listDrafts(dir)
    setDrafts(r.ok ? (r.drafts || []).map(d => ({ id: d.id, updatedAt: d.updatedAt })) : [])
  }, [dir])

  useEffect(() => { void refreshDrafts() }, [refreshDrafts])
  useEffect(() => { if (incoming) { setDraft(incoming); setEdits({}); setConfirmDeleteDraftId(null) } }, [incoming])

  const persist = useCallback(async (next: ProseDraft) => {
    setDraft(next)
    await proseApi.saveDraft(dir, next.batchId, next)
  }, [dir])

  const loadDraft = async (id: string) => {
    setConfirmDeleteDraftId(null)
    const r = await proseApi.readDraft(dir, id)
    if (!r.ok || !r.draft) { showToast(r.error || '读取草稿失败', 'error'); return }
    setDraft(r.draft); setEdits({})
  }

  const removeDraft = async (id: string) => {
    if (confirmDeleteDraftId !== id) { setConfirmDeleteDraftId(id); return }
    const r = await proseApi.deleteDraft(dir, id)
    setConfirmDeleteDraftId(null)
    if (!r.ok) { showToast(r.error || '删除草稿失败', 'error'); return }
    setDraft(null)
    showToast('已删除该草稿', 'success')
    void refreshDrafts()
  }

  const approveOne = async (c: ProseDraftCandidate): Promise<boolean> => {
    if (!draft || !c.card) return false
    const edited = edits[c.uid]
    const rc: ReviewCard = {
      uid: c.uid,
      title: edited?.title ?? c.card.title,
      type: c.card.type,
      techniques: c.card.techniques,
      scene: c.card.scene,
      mood: c.card.mood,
      actions: c.card.actions,
      genres: c.card.genres,
      pov: c.card.pov || '不限',
      strength: c.card.strength || '中',
      body: edited?.body ?? c.card.body,
      quote: c.card.quote,
      replacements: c.card.replacements || [],
      sourceKind: c.card.sourceKind || draft.sourceKind,
      sourceName: c.card.sourceName || draft.sourceName,
      note: c.card.note || '',
      deviated: c.card.deviated === true,
    }
    // 人工修改过标题/正文 → 再走一次字数与字段校验（与主进程同一份 validateCard 口径由主进程兜底）
    const r = await proseApi.saveCard(dir, reviewCardToCard(rc, { allowExternal: allowExternal[c.uid] === true }))
    if (!r.ok) { showToast(r.error || '入库失败', 'error'); return false }
    return true
  }

  const mark = async (uid: string, status: 'approved' | 'discarded', savedCard?: { title: string; body: string }) => {
    if (!draft) return
    const next: ProseDraft = {
      ...draft,
      candidates: draft.candidates.map(c => {
        if (c.uid !== uid) return c
        if (status === 'approved' && savedCard && c.card) {
          return { ...c, status, title: savedCard.title, card: { ...c.card, title: savedCard.title, body: savedCard.body } }
        }
        return { ...c, status }
      }),
    }
    await persist(next)
  }

  const handleApprove = async (c: ProseDraftCandidate) => {
    setBusyUid(c.uid)
    const savedTitle = edits[c.uid]?.title ?? c.card?.title ?? c.title
    const savedBody = edits[c.uid]?.body ?? c.card?.body ?? ''
    const ok = await approveOne(c)
    if (ok) {
      await mark(c.uid, 'approved', { title: savedTitle, body: savedBody })
      onApproved()
      showToast(`《${savedTitle}》已入库`, 'success')
    }
    setBusyUid(null)
  }

  const approveAllOk = async () => {
    if (!draft) return
    setBusyUid('__all__')
    // 规划 §4.4：带警告的候选（如去 AI 味词命中、未知标签被丢弃）必须逐条确认，不能混进批量通过
    const list = draft.candidates.filter(c => c.status === 'pending' && c.ok && c.warnings.length === 0)
    let next = draft
    let n = 0
    for (const c of list) {
      const ok = await approveOne(c)
      if (!ok) continue
      const savedTitle = edits[c.uid]?.title ?? c.card?.title ?? c.title
      const savedBody = edits[c.uid]?.body ?? c.card?.body ?? ''
      next = {
        ...next,
        candidates: next.candidates.map(x => x.uid === c.uid
          ? { ...x, status: 'approved', title: savedTitle, ...(x.card ? { card: { ...x.card, title: savedTitle, body: savedBody } } : {}) }
          : x),
      }
      n++
    }
    if (n > 0) { await persist(next); onApproved(); showToast(`已入库 ${n} 张`, 'success') }
    else showToast('没有可直接入库的候选（带警告的需逐条确认）', 'info')
    setBusyUid(null)
  }

  const { pending, bulkPending } = useMemo(() => {
    if (!draft) return { pending: 0, bulkPending: 0 }
    let p = 0
    let b = 0
    for (const c of draft.candidates) {
      if (c.status !== 'pending') continue
      p++
      if (c.ok && c.warnings.length === 0) b++
    }
    return { pending: p, bulkPending: b }
  }, [draft])

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <label className="text-11 text-ink-400">草稿批次
          <select value={draft?.batchId || ''} onChange={e => { if (e.target.value) void loadDraft(e.target.value) }}
            className={`${PROSE_INPUT_CLS} ml-1`} aria-label="选择草稿批次">
            <option value="">— 选择 —</option>
            {drafts.map(d => (
              <option key={d.id} value={d.id}>{d.id}（{new Date(d.updatedAt).toLocaleString()}）</option>
            ))}
            {draft && !drafts.some(d => d.id === draft.batchId) && <option value={draft.batchId}>{draft.batchId}（当前）</option>}
          </select>
        </label>
        {draft && (
          <>
            <span className="text-11 text-ink-500">共 {draft.candidates.length} 条 · 待定 {pending} · 可直接通过 {bulkPending}</span>
            <span className="flex-1" />
            <Button variant="secondary" size="sm" disabled={busyUid !== null || bulkPending === 0} onClick={() => void approveAllOk()}>
              <Check size={12} /> 全部通过（跳过带警告项）
            </Button>
            <Button variant="bare" size="sm" className={confirmDeleteDraftId === draft.batchId ? 'text-red-400' : 'text-ink-400'} onClick={() => void removeDraft(draft.batchId)}>
              <Trash2 size={11} /> {confirmDeleteDraftId === draft.batchId ? '再点一次确认删除' : '删除该草稿'}
            </Button>
          </>
        )}
      </div>

      {!draft && <div className="text-12 text-ink-500 py-6 text-center">还没有选中的草稿 —— 到「整理」页生成候选，或在上方选一个历史草稿</div>}

      {draft && draft.candidates.map(c => {
        const edit = edits[c.uid] || { title: c.card?.title ?? c.title, body: c.card?.body ?? '' }
        const decided = c.status && c.status !== 'pending'
        return (
          <div key={c.uid} className={`rounded border px-2.5 py-2 ${c.status === 'approved' ? 'border-emerald-500/40 bg-emerald-500/5' : c.status === 'discarded' ? 'border-ink-700 bg-ink-900/30 opacity-60' : c.ok ? 'border-ink-700 bg-ink-900/50' : 'border-red-500/40 bg-red-500/5'}`}>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-10 text-ink-500">{c.uid}</span>
              <span className="text-10 rounded bg-ink-700/70 px-1.5 py-px text-ink-300">{c.card?.type || c.type || '?'}</span>
              {(c.card?.techniques || c.techniques || []).map(t => <span key={t} className="text-10 text-amber/90">{t}</span>)}
              {c.card?.deviated && <span className="text-10 text-sky-300">已去专名</span>}
              <span className="flex-1" />
              {c.status === 'approved' && <span className="text-11 text-emerald-400">已入库</span>}
              {c.status === 'discarded' && <span className="text-11 text-ink-500">已弃用</span>}
              {!decided && c.ok && (
                <>
                  <label className="flex items-center gap-1 text-10 text-ink-400 cursor-pointer">
                    <input type="checkbox" className="accent-amber" checked={allowExternal[c.uid] === true}
                      onChange={e => setAllowExternal(m => ({ ...m, [c.uid]: e.target.checked }))} /> 允许外发
                  </label>
                  <Button variant="primary" size="xs" disabled={busyUid !== null} onClick={() => void handleApprove(c)}>
                    {busyUid === c.uid ? '入库中…' : '通过并入库'}
                  </Button>
                  <Button variant="bare" size="xs" className="text-ink-400" disabled={busyUid !== null} onClick={() => void mark(c.uid, 'discarded')}>弃用</Button>
                </>
              )}
              {!decided && !c.ok && (
                <Button variant="bare" size="xs" className="text-ink-400" onClick={() => void mark(c.uid, 'discarded')}>弃用</Button>
              )}
            </div>
            {c.ok && c.card && !decided && (
              <>
                <input value={edit.title} maxLength={LIMITS.titleMaxChars} aria-label="候选标题"
                  onChange={e => setEdits(m => ({ ...m, [c.uid]: { ...edit, title: e.target.value } }))}
                  className={`${PROSE_INPUT_CLS} mt-1.5 w-full font-medium`} />
                {(() => {
                  const effRepl = (c.card.replacements || []).filter(r => r.from && r.from !== r.to)
                  return effRepl.length > 0 ? (
                    <div className="mt-1 rounded bg-sky-500/10 border border-sky-500/25 px-2 py-1 text-10 text-sky-300">
                      去专名已应用：{effRepl.map(r => `${r.from} → ${r.to}`).join('；')}
                    </div>
                  ) : null
                })()}
                <textarea value={edit.body} rows={4} aria-label="候选正文"
                  onChange={e => setEdits(m => ({ ...m, [c.uid]: { ...edit, body: e.target.value } }))}
                  className={`${PROSE_INPUT_CLS} mt-1 w-full leading-relaxed`} />
                <div className="mt-0.5 text-10 text-ink-500">原文对照（未改写；仅按上方替换表处理）：「{c.quote.slice(0, 40)}{c.quote.length > 40 ? '…' : ''}」 · {countWords(edit.body)} 字（要求 {LIMITS.bodyMinWords}–{LIMITS.bodyMaxWords} 字）</div>
              </>
            )}
            {c.status === 'approved' && c.card && (
              <div className="mt-1 text-11 text-ink-300 leading-relaxed">
                <div className="font-medium text-ink-200">《{c.card.title}》</div>
                <div className="mt-0.5 whitespace-pre-wrap break-words text-ink-400">{c.card.body}</div>
              </div>
            )}
            {!c.ok && (
              <ul className="mt-1 text-11 text-red-300 list-disc pl-4">
                {c.errors.map((e, i) => <li key={i}>{e}</li>)}
              </ul>
            )}
            {c.warnings.length > 0 && (
              <ul className="mt-1 text-10 text-amber/90 list-disc pl-4">
                {c.warnings.map((w, i) => <li key={i}>{w}</li>)}
              </ul>
            )}
          </div>
        )
      })}
    </div>
  )
}
