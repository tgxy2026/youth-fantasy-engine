// ============ 语料库 · 整理页签（粘贴或选文件 → 仅本地模型出候选）============
import { useEffect, useMemo, useRef, useState } from 'react'
import { FolderOpen, Upload } from 'lucide-react'
import { Button } from '@/components/common/Button'
import NumberField from '@/components/common/NumberField'
import { showToast } from '@/components/dialogs/dialogs'
import { proseApi, type ProseDraft, type ProseDraftCandidate } from '@/lib/prose/bridge'
import { validateCandidates, formatExcerptSourceName, type ReviewCard } from '@/lib/prose/validate'
import { chunkText, listLocalModelOptions, runExtractBatch, resolveLocalModel } from '@/lib/prose/extract'
import { CONTRACT, LIMITS } from '../../../shared/proseLibrary.mjs'
import { PROSE_INPUT_CLS } from './proseUiShared'

export function ProseOrganizeTab({ dir, onDraftReady, goReview }: { dir: string; onDraftReady: (d: ProseDraft) => void; goReview: () => void }) {
  const [sourceText, setSourceText] = useState('')
  const trimmedLen = useMemo(() => sourceText.trim().length, [sourceText])
  const chunkCount = useMemo(() => chunkText(sourceText).length, [sourceText])
  const [fileName, setFileName] = useState('')
  const [sourceKind, setSourceKind] = useState<string>('摘录')
  const [excerptTitle, setExcerptTitle] = useState('')
  const [excerptAuthor, setExcerptAuthor] = useState('')
  const [tone, setTone] = useState('')
  const [candMin, setCandMin] = useState(LIMITS.candidatesPerChunkMin)
  const [candMax, setCandMax] = useState(LIMITS.candidatesPerChunkMax)
  // 4.1.1 · Phase 4「整篇自动挑」：每块允许 0–4 条（挑不到就空手而归，不硬凑）
  const [wholeMode, setWholeMode] = useState(false)
  const effMin = wholeMode ? LIMITS.wholeCandidatesPerChunkMin : candMin
  const effMax = wholeMode ? LIMITS.wholeCandidatesPerChunkMax : candMax
  const [models, setModels] = useState<{ key: string; label: string }[]>([])
  const [modelKey, setModelKey] = useState('')
  const [running, setRunning] = useState(false)
  const [progress, setProgress] = useState({ done: 0, total: 0 })
  const [lastNote, setLastNote] = useState('')
  const abortRef = useRef<AbortController | null>(null)
  const mountedRef = useRef(true)

  useEffect(() => {
    let cancelled = false
    void import('@/lib/ai').then(m => m.loadProviders()).then(ps => {
      if (cancelled) return
      const opts = listLocalModelOptions(ps)
      setModels(opts.map(o => ({ key: o.key, label: o.label })))
      setModelKey(prev => prev || (opts[0]?.key || ''))
    }).catch(() => {})
    return () => { cancelled = true }
  }, [])

  // 关闭弹窗（组件卸载）时中止还在跑的整理：已完成的块仍会走到「保存草稿」，不会白跑，也不会留后台孤儿任务
  useEffect(() => () => { mountedRef.current = false; abortRef.current?.abort() }, [])

  const pickFile = async () => {
    const r = await proseApi.pickTextFile()
    if (r.cancelled) return
    if (!r.ok) { showToast(r.error || '读取文件失败', 'error'); return }
    setSourceText(r.text || ''); setFileName(r.name || '')
    showToast(`已载入 ${r.name}（${(r.text || '').length} 字）`, 'success')
  }

  const start = async () => {
    const text = sourceText.trim()
    if (!text) { showToast('请先粘贴文本或选择一个文本文件', 'info'); return }
    if (text.length > LIMITS.pasteTextMaxChars) { showToast(`文本超过 ${LIMITS.pasteTextMaxChars} 字上限，请分段整理`, 'error'); return }
    const cleanWorkTitle = excerptTitle.trim().replace(/^[《「『]+|[》」』]+$/g, '').trim()
    const cleanAuthor = excerptAuthor.trim()
    if (sourceKind === '摘录') {
      if (!cleanWorkTitle) { showToast('请填写摘录的作品名称', 'error'); return }
      if (!cleanAuthor) { showToast('请填写作者名称或笔名', 'error'); return }
    }
    const composedSourceName = sourceKind === '摘录' ? formatExcerptSourceName(cleanWorkTitle, cleanAuthor) : ''
    if (!modelKey) { showToast('没有可用的本地模型 —— 请先在「模型配置」里配好 Ollama 等本机模型', 'error'); return }
    const provider = await resolveLocalModel(modelKey)
    if (!provider) { showToast('所选本地模型不可用', 'error'); return }
    setRunning(true); setLastNote(''); setProgress({ done: 0, total: chunkText(text).length })
    abortRef.current = new AbortController()
    try {
      const minCount = wholeMode ? effMin : Math.min(candMin, candMax)
      const maxCount = wholeMode ? effMax : Math.max(candMin, candMax)
      const results = await runExtractBatch(provider, text, {
        candidatesMin: minCount, candidatesMax: maxCount, tone: tone.trim() || undefined,
        onProgress: (done, total) => { if (mountedRef.current) setProgress({ done, total }) },
        signal: abortRef.current.signal,
      })
      const aborted = abortRef.current.signal.aborted
      // 现有卡片（标题 + 正文）用于 V7 查重：分页取全库（每页 50 张带正文），不只查最近 30 张
      const existing: { title: string; body: string }[] = []
      for (let off = 0; off < 10000; off += 50) {
        const listed = await proseApi.list({ dir, limit: 50, offset: off, withBody: true })
        if (!listed.ok) break
        const rows = listed.cards || []
        for (const c of rows) existing.push({ title: c.title, body: c.body || '' })
        if (!rows.length || off + rows.length >= (listed.total || 0)) break
      }
      const draftId = `${Date.now().toString(36)}`
      const candidates: ProseDraftCandidate[] = []
      let uidSeq = 0
      let failedChunks = 0
      let retriedChunks = 0
      let firstChunkError = ''
      for (const res of results) {
        if (!res.ok) { failedChunks++; firstChunkError = firstChunkError || res.error || ''; continue }
        if ((res.attempts || 1) > 1) retriedChunks++
        const reviewed = validateCandidates(res.raw, {
          sourceText: res.chunk, existing, sourceKind, sourceName: composedSourceName, startUidIndex: uidSeq,
        })
        uidSeq += reviewed.length
        for (const rc of reviewed) {
          const c = rc.card as ReviewCard | null
          // 同批跨块去重：把前序块已通过的候选加入 existing，避免重复段落多块入草稿
          if (rc.ok && c) existing.push({ title: c.title, body: c.body })
          candidates.push({
            uid: rc.uid, ok: rc.ok, errors: rc.errors, warnings: rc.warnings,
            status: 'pending',
            title: c?.title || '', type: c?.type || '', quote: c?.quote || '',
            replacements: c?.replacements || [], techniques: c?.techniques || [], scene: c?.scene || [],
            mood: c?.mood || [], actions: c?.actions || [], genres: c?.genres || [],
            pov: c?.pov, strength: c?.strength, note: c?.note, card: c || undefined,
          })
        }
      }
      if (!candidates.length) {
        if (mountedRef.current) {
          setLastNote(aborted
            ? '已取消（没有已完成的候选）'
            : failedChunks
              ? `${failedChunks} 个块未能生成候选${firstChunkError ? `：${firstChunkError}` : ''}`
              : '模型没有给出候选（可换一段描写更密的文本再试）')
        }
        return
      }
      const draft: ProseDraft = {
        schema: 1, batchId: draftId, createdAt: Date.now(), sourceKind, sourceName: composedSourceName,
        modelLabel: models.find(m => m.key === modelKey)?.label || modelKey, modelId: modelKey, tone: tone.trim(),
        candidates,
      }
      const saved = await proseApi.saveDraft(dir, draftId, draft)
      if (!saved.ok) { if (mountedRef.current) showToast(saved.error || '草稿保存失败', 'error'); return }
      if (!mountedRef.current) return
      onDraftReady(draft)
      if (aborted) {
        setLastNote(`已取消（已完成的块共生成 ${candidates.length} 条候选，已存为草稿，可到「审核」页查看）`)
      } else {
        setLastNote(`已生成 ${candidates.length} 条候选（${failedChunks ? `另有 ${failedChunks} 块失败` : '全部块完成'}${retriedChunks ? `；${retriedChunks} 块输出无法解析、重试后成功` : ''}）—— 已存为草稿，请到「审核」页逐条确认`)
        goReview()
      }
    } catch (e) {
      if (mountedRef.current) showToast('整理失败：' + (e instanceof Error ? e.message : String(e)), 'error')
    } finally {
      if (mountedRef.current) setRunning(false)
    }
  }

  return (
    <div className="space-y-2">
      <p className="text-11 text-ink-500 leading-relaxed">
        粘贴一段文本或选一个 txt / md 文件（只读，不修改原文件）。系统按 {LIMITS.chunkTargetChars} 字左右切块，逐块交给<b className="text-ink-300">本地模型</b>摘出候选卡：
        只摘原句 + 标注 + 去专名建议，<b className="text-ink-300">不改写原文</b>；提示词要求按「有可借鉴写法、宁缺毋滥」挑选并按原文顺序输出；模型输出无法解析时会自动重试 1 次。
        程序逐条校验（原文连续子串 / 字数 / 枚举 / 查重）并按原文顺序排好存入草稿，<b className="text-ink-300">人工「通过」才入库</b>。
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="secondary" size="sm" onClick={() => void pickFile()} disabled={running}>
          <FolderOpen size={12} /> 选择文本文件
        </Button>
        {fileName && <span className="text-11 text-ink-400">已载入：{fileName}</span>}
        <span className="text-11 text-ink-500">当前文本 {sourceText.length} 字 · 约 {chunkCount} 块 · 建议单次 1,000–4,500 字（1–3 块）</span>
        {trimmedLen > 0 && trimmedLen < 200 && (
          <span className="text-11 text-amber/90">偏短（单张卡需 {LIMITS.bodyMinWords}–{LIMITS.bodyMaxWords} 字，可能挑不出候选）</span>
        )}
        {trimmedLen >= 200 && trimmedLen <= 4500 && (
          <span className="text-11 text-emerald-400/90">字数适中，适合本地模型专注筛选</span>
        )}
        {trimmedLen > 4500 && trimmedLen <= 12000 && (
          <span className="text-11 text-amber/90">偏长，建议优先粘贴描写最密集的 1–3 段，本地模型更准更快</span>
        )}
        {trimmedLen > 12000 && (
          <span className="text-11 text-amber/90">文本较长（约 {chunkCount} 块），本地模型易耗时或挑空，建议按 1,500–4,500 字分批整理</span>
        )}
      </div>
      <textarea value={sourceText} onChange={e => setSourceText(e.target.value)} rows={7} disabled={running}
        placeholder="在此粘贴要整理的文本（推荐单次 1,000–4,500 字，挑选描写密集的片段），或点上面的按钮选文件…"
        className={`${PROSE_INPUT_CLS} w-full leading-relaxed`} aria-label="要整理的文本" />
      <div className="flex flex-wrap items-end gap-3">
        <label className="text-11 text-ink-400">来源
          <select value={sourceKind} onChange={e => setSourceKind(e.target.value)} disabled={running} className={`${PROSE_INPUT_CLS} mt-0.5 block`}>
            {CONTRACT.sourceKinds.map(k => <option key={k} value={k}>{k}</option>)}
          </select>
        </label>
        {sourceKind === '摘录' ? (
          <>
            <label className="text-11 text-ink-400 flex-1 min-w-[140px]">作品名称（必填）
              <input value={excerptTitle} onChange={e => setExcerptTitle(e.target.value)} disabled={running}
                placeholder="如 边城（自动加书名号）" aria-label="作品名称"
                className={`${PROSE_INPUT_CLS} mt-0.5 w-full`} />
            </label>
            <label className="text-11 text-ink-400 flex-1 min-w-[120px]">作者 / 笔名（必填）
              <input value={excerptAuthor} onChange={e => setExcerptAuthor(e.target.value)} disabled={running}
                placeholder="如 沈从文" aria-label="作者或笔名"
                className={`${PROSE_INPUT_CLS} mt-0.5 w-full`} />
            </label>
          </>
        ) : (
          <span className="text-11 text-ink-500 pb-1.5">当前来源无需填写作品名称与作者</span>
        )}
        <label className="text-11 text-ink-400 flex-1 min-w-[140px]">题材 / 语体提示（可选）
          <input value={tone} onChange={e => setTone(e.target.value)} disabled={running} placeholder="如 古风仙侠 / 冷峻都市"
            className={`${PROSE_INPUT_CLS} mt-0.5 w-full`} />
        </label>
      </div>
      <div className="flex flex-wrap items-end gap-3">
        <label className="text-11 text-ink-400 flex items-center gap-1.5 pb-1 cursor-pointer select-none">
          <input type="checkbox" className="accent-amber" checked={wholeMode} disabled={running}
            onChange={e => setWholeMode(e.target.checked)} />
          整篇自动挑（每块 {LIMITS.wholeCandidatesPerChunkMin}–{LIMITS.wholeCandidatesPerChunkMax} 条，挑不到可空手）
        </label>
        <label className="text-11 text-ink-400">每块候选数
          <span className="flex items-center gap-1 mt-0.5">
            <NumberField value={wholeMode ? effMin : candMin} ariaLabel="每块最少候选数" min={wholeMode ? 0 : LIMITS.candidatesPerChunkMin} max={wholeMode ? LIMITS.wholeCandidatesPerChunkMax : LIMITS.candidatesPerChunkMax} step={1} disabled={running || wholeMode}
              onChange={v => {
                const next = v ?? LIMITS.candidatesPerChunkMin
                setCandMin(next)
                if (next > candMax) setCandMax(next)
              }} className={`${PROSE_INPUT_CLS} w-14`} />
            <span className="text-ink-500">–</span>
            <NumberField value={effMax} ariaLabel="每块最多候选数" min={wholeMode ? 0 : LIMITS.candidatesPerChunkMin} max={wholeMode ? LIMITS.wholeCandidatesPerChunkMax : LIMITS.candidatesPerChunkMax} step={1} disabled={running || wholeMode}
              onChange={v => {
                const next = v ?? LIMITS.candidatesPerChunkMax
                setCandMax(next)
                if (next < candMin) setCandMin(next)
              }} className={`${PROSE_INPUT_CLS} w-14`} />
          </span>
        </label>
        <label className="text-11 text-ink-400">本地模型（仅本机模型参与整理）
          <select value={modelKey} onChange={e => setModelKey(e.target.value)} disabled={running} className={`${PROSE_INPUT_CLS} mt-0.5 block min-w-[200px]`}>
            {models.length === 0 && <option value="">未发现本地模型</option>}
            {models.map(m => <option key={m.key} value={m.key}>{m.label}</option>)}
          </select>
        </label>
        <span className="flex-1" />
        {running ? (
          <>
            <span className="text-11 text-amber">整理中 {progress.done} / {progress.total} 块…</span>
            <Button variant="secondary" size="sm" onClick={() => abortRef.current?.abort()}>取消</Button>
          </>
        ) : (
          <Button variant="primary" size="sm" onClick={() => void start()}><Upload size={12} /> 开始整理</Button>
        )}
      </div>
      {lastNote && <div className="text-11 text-ink-400">{lastNote}</div>}
    </div>
  )
}
