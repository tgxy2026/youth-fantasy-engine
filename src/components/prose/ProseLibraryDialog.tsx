// ============ 语料库 · 内容与管理工作区（4.1.1；内嵌在「素材资料 → 语料库」页签）============
//
// 入口：素材资料页顶部第三段「语料库」；inline 模式直接渲染为页面区块，非 inline 仍可作为全局弹窗使用。
// 三个子页签：卡片（浏览 / 编辑 / 启停 / 删除）｜整理（粘贴或选文件 → 仅本地模型出候选）｜审核（逐张通过 / 修改 / 弃用 → 入库）。
// 🔴 卡片与草稿都只通过 IPC 读写用户选定目录；本组件不接触 fs，不往引擎数据里写任何素材内容。
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Check, Copy, FileDown, FileUp, FolderOpen, RefreshCw, Search, Trash2, Upload, X } from 'lucide-react'
import { Modal } from '@/components/dialogs/Modal'
import { Button } from '@/components/common/Button'
import NumberField from '@/components/common/NumberField'
import { copyText, showToast } from '@/components/dialogs/dialogs'
import { proseApi, type ProseCard, type ProseCardSummary, type ProseDraft, type ProseDraftCandidate, type ProseDuplicatePair } from '@/lib/prose/bridge'
import { validateCandidates, reviewCardToCard, formatExcerptSourceName, parseExcerptSource, type ReviewCard } from '@/lib/prose/validate'
import { chunkText, listLocalModelOptions, runExtractBatch, resolveLocalModel } from '@/lib/prose/extract'
import { CONTRACT, LIMITS, countWords } from '../../../shared/proseLibrary.mjs'
import type { ProseSettings } from '@/lib/prose/settings'

type TabKey = 'cards' | 'organize' | 'review'

interface Props {
  open: boolean
  onClose: () => void
  dir: string
  settings: ProseSettings
  onChanged: () => void
  /** 4.1.1：内嵌到「素材资料 → 语料库」页签时使用 —— 不套 Modal，直接渲染成页面区块 */
  inline?: boolean
}

const INPUT_CLS = 'rounded bg-ink-900 border border-ink-700 px-2 py-1 text-12 text-ink-100 outline-none focus:border-amber/50'
const PAGE_SIZE = 10

function splitTags(s: string): string[] {
  return [...new Set(s.split(/[,，、]/).map(x => x.trim()).filter(Boolean))]
}

// ============ 卡片页签 ============
function CardsTab({ dir, onChanged, refreshKey = 0 }: { dir: string; onChanged: () => void; refreshKey?: number }) {
  const [query, setQuery] = useState('')
  const [appliedQuery, setAppliedQuery] = useState('')
  const [typeFilter, setTypeFilter] = useState('')
  const [statusFilter, setStatusFilter] = useState('')
  const [sourceFilter, setSourceFilter] = useState('')
  const [offset, setOffset] = useState(0)
  const [total, setTotal] = useState(0)
  const [cards, setCards] = useState<ProseCardSummary[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [seq, setSeq] = useState(0)
  const [editing, setEditing] = useState<{ card: ProseCard; updatedAt: number } | null>(null)
  const [draft, setDraft] = useState<ProseCard | null>(null)
  const [saving, setSaving] = useState(false)
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)
  // 4.1.1 · 增强：全库查重面板 / 语料包导出导入
  const [dups, setDups] = useState<ProseDuplicatePair[] | null>(null)
  const [dupBusy, setDupBusy] = useState(false)
  const [packBusy, setPackBusy] = useState(false)
  const [reindexing, setReindexing] = useState(false)

  useEffect(() => {
    const t = setTimeout(() => { setAppliedQuery(query.trim()); setOffset(0) }, 250)
    return () => clearTimeout(t)
  }, [query])

  useEffect(() => {
    if (!dir) return
    let cancelled = false
    setLoading(true); setError(null)
    const filter: Record<string, unknown> = {}
    if (typeFilter) filter.type = typeFilter
    if (statusFilter) filter.enabled = statusFilter === 'enabled'
    if (sourceFilter) filter.source = sourceFilter
    void proseApi.list({ dir, query: appliedQuery, filter, offset, limit: PAGE_SIZE, withBody: true }).then(r => {
      if (cancelled) return
      setLoading(false)
      if (!r.ok) { setError(r.error || '读取卡片列表失败'); setCards([]); setTotal(0); return }
      setCards(r.cards || []); setTotal(r.total || 0)
    })
    return () => { cancelled = true }
  }, [dir, appliedQuery, typeFilter, statusFilter, sourceFilter, offset, seq, refreshKey])

  // 列表有任何变更（保存 / 启停 / 删除 / 导入）都收起查重面板，避免面板里残留已删卡的旧卡片对
  const reload = useCallback(() => { setSeq(s => s + 1); setDups(null); onChanged() }, [onChanged])

  const openEditor = async (id: string) => {
    setConfirmDeleteId(null)
    const r = await proseApi.readCard(dir, id)
    if (!r.ok || !r.card) { showToast(r.error || '读取卡片失败', 'error'); return }
    setEditing({ card: r.card, updatedAt: r.updatedAt || 0 })
    setDraft({ ...r.card })
  }

  const saveEdit = async () => {
    if (!editing || !draft) return
    const parsedSrc = parseExcerptSource(draft.source)
    if (parsedSrc.kind === '摘录') {
      if (!parsedSrc.workTitle) { showToast('请填写摘录的作品名称', 'error'); return }
      if (!parsedSrc.author) { showToast('请填写作者名称或笔名', 'error'); return }
    }
    setSaving(true)
    const r = await proseApi.saveCard(dir, draft, editing.updatedAt)
    setSaving(false)
    if (!r.ok) { showToast(r.error || '保存失败', 'error'); return }
    if (r.card) setEditing({ card: r.card, updatedAt: r.updatedAt || 0 })
    showToast('卡片已保存', 'success')
    reload()
  }

  const toggleEnabled = async (c: ProseCardSummary) => {
    const r = await proseApi.readCard(dir, c.id)
    if (!r.ok || !r.card) { showToast(r.error || '读取卡片失败', 'error'); return }
    const out = await proseApi.saveCard(dir, { ...r.card, enabled: r.card.enabled === false }, r.updatedAt)
    if (!out.ok) { showToast(out.error || '操作失败', 'error'); return }
    showToast(r.card.enabled === false ? `已启用《${c.title}》` : `已停用《${c.title}》`, 'success')
    reload()
  }

  const removeCard = async (id: string) => {
    if (confirmDeleteId !== id) { setConfirmDeleteId(id); return }
    const r = await proseApi.deleteCard(dir, id)
    setConfirmDeleteId(null)
    if (!r.ok) { showToast(r.error || '删除失败', 'error'); return }
    if (editing?.card.id === id) { setEditing(null); setDraft(null) }
    showToast('已移入语料库的 trash 回收目录', 'success')
    reload()
  }

  const copyBody = async (c: ProseCardSummary) => {
    // 统一走 copyText：非安全上下文有 execCommand 兜底，失败也不静默（红线：复制必须走统一工具）
    await copyText(c.body || c.excerpt || '', '已复制卡片正文')
  }

  const checkDuplicates = async () => {
    setDupBusy(true)
    try {
      const r = await proseApi.duplicates(dir)
      if (!r.ok) { showToast(r.error || '查重失败', 'error'); return }
      const pairs = r.pairs || []
      setDups(pairs)
      showToast(pairs.length ? `发现 ${pairs.length} 对相似卡片（正文相似度 ≥ ${Math.round(LIMITS.dedupeSimilarity * 100)}%）` : `已比对 ${r.scanned ?? 0} 张，没有发现相似卡片`, 'info')
    } finally { setDupBusy(false) }
  }

  const exportPack = async () => {
    setPackBusy(true)
    try {
      const r = await proseApi.exportPack(dir)
      if (r.cancelled) return
      if (!r.ok) { showToast(r.error || '导出语料包失败', 'error'); return }
      showToast(`已导出 ${r.count ?? 0} 张卡片到 ${r.path}`, 'success')
    } finally { setPackBusy(false) }
  }

  const importPack = async () => {
    setPackBusy(true)
    try {
      const r = await proseApi.importPack(dir)
      if (r.cancelled) return
      if (!r.ok) { showToast(r.error || '导入语料包失败', 'error'); return }
      const extra = [r.skippedDup ? `跳过重复 ${r.skippedDup}` : '', r.skippedInvalid ? `无效 ${r.skippedInvalid}` : ''].filter(Boolean).join('、')
      showToast(`已从 ${r.source || '语料包'} 导入 ${r.imported ?? 0} 张${extra ? `（${extra}）` : ''}`, 'success')
      setDups(null)
      reload()
    } finally { setPackBusy(false) }
  }

  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE))

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative flex-1 min-w-[180px]">
          <Search size={12} className="absolute left-2 top-1/2 -translate-y-1/2 text-ink-500" />
          <input value={query} onChange={e => setQuery(e.target.value)} placeholder="搜标题 / 正文 / 手法标签"
            className={`${INPUT_CLS} w-full pl-6`} aria-label="搜索素材卡" />
        </div>
        <select value={typeFilter} onChange={e => { setTypeFilter(e.target.value); setOffset(0) }} className={INPUT_CLS} aria-label="按类型筛选">
          <option value="">全部类型</option>
          {CONTRACT.cardTypes.map(t => <option key={t} value={t}>{t}</option>)}
        </select>
        <select value={statusFilter} onChange={e => { setStatusFilter(e.target.value); setOffset(0) }} className={INPUT_CLS} aria-label="按启停状态筛选">
          <option value="">全部状态</option>
          <option value="enabled">仅启用</option>
          <option value="disabled">仅停用</option>
        </select>
        <select value={sourceFilter} onChange={e => { setSourceFilter(e.target.value); setOffset(0) }} className={INPUT_CLS} aria-label="按来源筛选">
          <option value="">全部来源</option>
          <option value="自写">自写</option>
          <option value="摘录">摘录</option>
          <option value="本地模型辅助">本地模型辅助</option>
        </select>
        <Button variant="secondary" size="sm" disabled={reindexing} onClick={() => {
          setReindexing(true)
          void proseApi.reindex(dir).then(r => {
            if (r.ok) { showToast(`索引已重建：${r.count ?? 0} 张`, 'success'); reload() }
            else showToast(r.error || '重建索引失败', 'error')
          }).finally(() => setReindexing(false))
        }}>
          <RefreshCw size={11} /> {reindexing ? '重建中…' : '重建索引'}
        </Button>
        <Button variant="secondary" size="sm" disabled={dupBusy} onClick={() => void checkDuplicates()}>
          <Copy size={11} /> {dupBusy ? '查重中…' : '查重'}
        </Button>
        <Button variant="secondary" size="sm" disabled={packBusy} onClick={() => void exportPack()}>
          <FileUp size={11} /> 导出语料包
        </Button>
        <Button variant="secondary" size="sm" disabled={packBusy} onClick={() => void importPack()}>
          <FileDown size={11} /> 导入语料包
        </Button>
        <span className="text-11 text-ink-500">共 {total} 张</span>
      </div>

      {dups !== null && (
        <div className="rounded border border-amber/40 bg-amber/5 px-2.5 py-2 text-11">
          <div className="flex items-center gap-2">
            <span className="text-ink-200">相似卡片 {dups.length} 对（正文相似度 ≥ {Math.round(LIMITS.dedupeSimilarity * 100)}%）</span>
            <span className="flex-1" />
            <Button variant="bare" size="xs" className="text-ink-400" onClick={() => setDups(null)}><X size={11} /> 收起</Button>
          </div>
          {dups.length === 0 && <div className="mt-1 text-ink-500">全库没有发现内容高度相似的卡片。</div>}
          <ul className="mt-1 space-y-1">
            {dups.map(p => (
              <li key={`${p.aId}-${p.bId}`} className="flex flex-wrap items-center gap-2">
                <span className="text-ink-300">《{p.aTitle}》 ↔ 《{p.bTitle}》</span>
                <span className="text-amber/90">相似度 {Math.round(p.similarity * 100)}%</span>
                <span className="flex-1" />
                <Button variant="secondary" size="xs" onClick={() => void openEditor(p.aId)}>编辑 A</Button>
                <Button variant="secondary" size="xs" onClick={() => void openEditor(p.bId)}>编辑 B</Button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {error && <div className="rounded border border-red-500/40 bg-red-500/10 px-2 py-1 text-11 text-red-300">{error}</div>}
      {loading && <div className="text-11 text-ink-500 py-3">读取中…</div>}
      {!loading && !error && cards.length === 0 && (
        <div className="text-12 text-ink-500 py-6 text-center">{appliedQuery || typeFilter || statusFilter || sourceFilter ? '没有符合条件的素材卡' : '语料库还是空的 —— 到「整理」页粘贴或选一段文本，让本地模型帮你摘候选'}</div>
      )}

      <ul className="space-y-1.5">
        {cards.map(c => (
          <li key={c.id} className="rounded border border-ink-700 bg-ink-900/50 px-2.5 py-2">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-12 font-medium text-ink-100">《{c.title}》</span>
              <span className="text-10 rounded bg-ink-700/70 px-1.5 py-px text-ink-300">{c.type}</span>
              {c.enabled === false && <span className="text-10 text-ink-500">已停用</span>}
              {c.allowExternal && <span className="text-10 text-amber/90">允许外发</span>}
              <span className="text-10 text-ink-500">{c.words} 字 · {(c.techniques || []).join('、')}</span>
              {c.source && <span className="text-10 text-ink-500">来源：{c.source}</span>}
              {typeof c.usedCount === 'number' && c.usedCount > 0 && <span className="text-10 text-ink-500">用过 {c.usedCount} 次</span>}
              <span className="flex-1" />
              <Button variant="bare" size="xs" className="text-ink-400" title="复制正文" onClick={() => void copyBody(c)}><Copy size={11} /> 复制</Button>
              <Button variant="secondary" size="xs" onClick={() => void openEditor(c.id)}>编辑</Button>
              <Button variant="secondary" size="xs" onClick={() => void toggleEnabled(c)}>{c.enabled === false ? '启用' : '停用'}</Button>
              <Button variant="bare" size="xs" onClick={() => void removeCard(c.id)}
                className={confirmDeleteId === c.id ? 'text-red-400' : 'text-ink-400'}>
                <Trash2 size={11} /> {confirmDeleteId === c.id ? '再点一次确认删除' : '删除'}
              </Button>
            </div>
            <div className="mt-1 whitespace-pre-wrap break-words text-11 text-ink-300 leading-relaxed">{c.body || c.excerpt}{c.body ? '' : (c.excerpt && c.words > c.excerpt.length ? '…' : '')}</div>
          </li>
        ))}
      </ul>

      {pages > 1 && (
        <div className="flex items-center justify-center gap-2 text-11 text-ink-400">
          <Button variant="secondary" size="xs" disabled={offset <= 0} onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}>上一页</Button>
          <span>{Math.floor(offset / PAGE_SIZE) + 1} / {pages}</span>
          <Button variant="secondary" size="xs" disabled={offset + PAGE_SIZE >= total} onClick={() => setOffset(offset + PAGE_SIZE)}>下一页</Button>
        </div>
      )}

      {editing && draft && (
        <div className="mt-3 rounded border border-amber/40 bg-ink-900/70 p-3 space-y-2">
          <div className="flex items-center gap-2">
            <span className="text-12 font-semibold text-amber">编辑《{editing.card.title}》</span>
            <span className="text-10 text-ink-500">{editing.card.id}</span>
            <span className="flex-1" />
            <Button variant="bare" size="xs" onClick={() => { setEditing(null); setDraft(null) }}><X size={11} /> 关闭</Button>
          </div>
          <div className="grid gap-2 sm:grid-cols-2">
            <label className="text-11 text-ink-400">标题
              <input value={draft.title} maxLength={LIMITS.titleMaxChars} className={`${INPUT_CLS} mt-0.5 w-full`}
                onChange={e => setDraft({ ...draft, title: e.target.value })} />
            </label>
            <label className="text-11 text-ink-400">类型
              <select value={draft.type} className={`${INPUT_CLS} mt-0.5 w-full`}
                onChange={e => setDraft({ ...draft, type: e.target.value })}>
                {CONTRACT.cardTypes.map(t => <option key={t} value={t}>{t}</option>)}
              </select>
            </label>
            <label className="text-11 text-ink-400">手法标签（逗号分隔，1–{LIMITS.techniquesMax} 个）
              <input value={(draft.techniques || []).join('、')} list="prose-tech-suggest" className={`${INPUT_CLS} mt-0.5 w-full`}
                onChange={e => setDraft({ ...draft, techniques: splitTags(e.target.value) })} />
              <datalist id="prose-tech-suggest">{CONTRACT.techniqueVocabulary.map(t => <option key={t} value={t} />)}</datalist>
            </label>
            <label className="text-11 text-ink-400">场景 / 情绪 / 题材（逗号分隔）
              <span className="flex gap-1 mt-0.5">
                <input value={(draft.scene || []).join('、')} placeholder="场景" list="prose-scene-suggest" className={`${INPUT_CLS} w-full`}
                  onChange={e => setDraft({ ...draft, scene: splitTags(e.target.value) })} />
                <input value={(draft.mood || []).join('、')} placeholder="情绪" list="prose-mood-suggest" className={`${INPUT_CLS} w-full`}
                  onChange={e => setDraft({ ...draft, mood: splitTags(e.target.value) })} />
                <input value={(draft.genres || []).join('、')} placeholder="题材" className={`${INPUT_CLS} w-full`}
                  onChange={e => setDraft({ ...draft, genres: splitTags(e.target.value) })} />
              </span>
              <datalist id="prose-scene-suggest">{CONTRACT.sceneVocabulary.map(t => <option key={t} value={t} />)}</datalist>
              <datalist id="prose-mood-suggest">{CONTRACT.moodVocabulary.map(t => <option key={t} value={t} />)}</datalist>
            </label>
            <label className="text-11 text-ink-400">视角
              <select value={draft.pov} className={`${INPUT_CLS} mt-0.5 w-full`}
                onChange={e => setDraft({ ...draft, pov: e.target.value })}>
                {CONTRACT.povs.map(t => <option key={t} value={t}>{t}</option>)}
              </select>
            </label>
            <label className="text-11 text-ink-400">描写密度
              <select value={draft.strength} className={`${INPUT_CLS} mt-0.5 w-full`}
                onChange={e => setDraft({ ...draft, strength: e.target.value })}>
                {CONTRACT.strengths.map(t => <option key={t} value={t}>{t}</option>)}
              </select>
            </label>
          </div>
          <div className="flex flex-wrap items-center gap-3 text-11 text-ink-400">
            <span>适用动作：</span>
            {CONTRACT.cardActions.map(a => (
              <label key={a} className="flex items-center gap-1 cursor-pointer">
                <input type="checkbox" className="accent-amber" checked={(draft.actions || []).includes(a)}
                  onChange={e => setDraft({ ...draft, actions: e.target.checked ? [...(draft.actions || []).filter(x => x !== a), a] : (draft.actions || []).filter(x => x !== a) })} />
                {a}
              </label>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-3 text-11 text-ink-400">
            <label className="flex items-center gap-1 cursor-pointer">
              <input type="checkbox" className="accent-amber" checked={draft.enabled !== false}
                onChange={e => setDraft({ ...draft, enabled: e.target.checked })} /> 启用（参与召回）
            </label>
            <label className="flex items-center gap-1 cursor-pointer">
              <input type="checkbox" className="accent-amber" checked={draft.allowExternal === true}
                onChange={e => setDraft({ ...draft, allowExternal: e.target.checked })} /> 允许外发（云端模型可用；默认关）
            </label>
          </div>
          {(() => {
            const parsedSrc = parseExcerptSource(draft.source)
            return (
              <div className="flex flex-wrap items-end gap-2 text-11 text-ink-400">
                <label className="text-11 text-ink-400">来源
                  <select value={parsedSrc.kind} className={`${INPUT_CLS} mt-0.5 block`} aria-label="卡片来源类型"
                    onChange={e => {
                      const nextKind = e.target.value
                      if (nextKind === '摘录') {
                        const composed = formatExcerptSourceName(parsedSrc.workTitle, parsedSrc.author)
                        setDraft({ ...draft, source: `摘录：${composed}` })
                      } else {
                        setDraft({ ...draft, source: nextKind })
                      }
                    }}>
                    {CONTRACT.sourceKinds.map(k => <option key={k} value={k}>{k}</option>)}
                  </select>
                </label>
                {parsedSrc.kind === '摘录' && (
                  <>
                    <label className="text-11 text-ink-400 flex-1 min-w-[140px]">作品名称
                      <input value={parsedSrc.workTitle} placeholder="如 边城（自动加书名号）" aria-label="摘录作品名称"
                        className={`${INPUT_CLS} mt-0.5 w-full`}
                        onChange={e => setDraft({ ...draft, source: `摘录：${formatExcerptSourceName(e.target.value, parsedSrc.author)}` })} />
                    </label>
                    <label className="text-11 text-ink-400 flex-1 min-w-[120px]">作者 / 笔名
                      <input value={parsedSrc.author} placeholder="如 沈从文" aria-label="摘录作者或笔名"
                        className={`${INPUT_CLS} mt-0.5 w-full`}
                        onChange={e => setDraft({ ...draft, source: `摘录：${formatExcerptSourceName(parsedSrc.workTitle, e.target.value)}` })} />
                    </label>
                  </>
                )}
              </div>
            )
          })()}
          <label className="block text-11 text-ink-400">正文（{LIMITS.bodyMinWords}–{LIMITS.bodyMaxWords} 字 · 当前 {countWords(draft.body)} 字）
            <textarea value={draft.body} rows={6} className={`${INPUT_CLS} mt-0.5 w-full leading-relaxed`}
              onChange={e => setDraft({ ...draft, body: e.target.value })} />
          </label>
          <div className="flex justify-end gap-2">
            <Button variant="primary" size="sm" disabled={saving} onClick={() => void saveEdit()}>{saving ? '保存中…' : '保存卡片'}</Button>
          </div>
        </div>
      )}
    </div>
  )
}

// ============ 整理页签 ============
function OrganizeTab({ dir, onDraftReady, goReview }: { dir: string; onDraftReady: (d: ProseDraft) => void; goReview: () => void }) {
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
        className={`${INPUT_CLS} w-full leading-relaxed`} aria-label="要整理的文本" />
      <div className="flex flex-wrap items-end gap-3">
        <label className="text-11 text-ink-400">来源
          <select value={sourceKind} onChange={e => setSourceKind(e.target.value)} disabled={running} className={`${INPUT_CLS} mt-0.5 block`}>
            {CONTRACT.sourceKinds.map(k => <option key={k} value={k}>{k}</option>)}
          </select>
        </label>
        {sourceKind === '摘录' ? (
          <>
            <label className="text-11 text-ink-400 flex-1 min-w-[140px]">作品名称（必填）
              <input value={excerptTitle} onChange={e => setExcerptTitle(e.target.value)} disabled={running}
                placeholder="如 边城（自动加书名号）" aria-label="作品名称"
                className={`${INPUT_CLS} mt-0.5 w-full`} />
            </label>
            <label className="text-11 text-ink-400 flex-1 min-w-[120px]">作者 / 笔名（必填）
              <input value={excerptAuthor} onChange={e => setExcerptAuthor(e.target.value)} disabled={running}
                placeholder="如 沈从文" aria-label="作者或笔名"
                className={`${INPUT_CLS} mt-0.5 w-full`} />
            </label>
          </>
        ) : (
          <span className="text-11 text-ink-500 pb-1.5">当前来源无需填写作品名称与作者</span>
        )}
        <label className="text-11 text-ink-400 flex-1 min-w-[140px]">题材 / 语体提示（可选）
          <input value={tone} onChange={e => setTone(e.target.value)} disabled={running} placeholder="如 古风仙侠 / 冷峻都市"
            className={`${INPUT_CLS} mt-0.5 w-full`} />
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
              }} className={`${INPUT_CLS} w-14`} />
            <span className="text-ink-500">–</span>
            <NumberField value={effMax} ariaLabel="每块最多候选数" min={wholeMode ? 0 : LIMITS.candidatesPerChunkMin} max={wholeMode ? LIMITS.wholeCandidatesPerChunkMax : LIMITS.candidatesPerChunkMax} step={1} disabled={running || wholeMode}
              onChange={v => {
                const next = v ?? LIMITS.candidatesPerChunkMax
                setCandMax(next)
                if (next < candMin) setCandMin(next)
              }} className={`${INPUT_CLS} w-14`} />
          </span>
        </label>
        <label className="text-11 text-ink-400">本地模型（仅本机模型参与整理）
          <select value={modelKey} onChange={e => setModelKey(e.target.value)} disabled={running} className={`${INPUT_CLS} mt-0.5 block min-w-[200px]`}>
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

// ============ 审核页签 ============
function ReviewTab({ dir, incoming, onApproved }: { dir: string; incoming: ProseDraft | null; onApproved: () => void }) {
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
            className={`${INPUT_CLS} ml-1`} aria-label="选择草稿批次">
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
                  className={`${INPUT_CLS} mt-1.5 w-full font-medium`} />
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
                  className={`${INPUT_CLS} mt-1 w-full leading-relaxed`} />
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

// ============ 弹窗外壳 ============
export default function ProseLibraryDialog({ open, onClose, dir, settings, onChanged, inline = false }: Props) {
  const [tab, setTab] = useState<TabKey>('cards')
  const [incoming, setIncoming] = useState<ProseDraft | null>(null)
  // 三个页签保持挂载后，CardsTab 不会自动重新拉取；审核入库或切回卡片页时递增它触发刷新
  const [cardsRefresh, setCardsRefresh] = useState(0)
  const tabs = useMemo(() => ([
    { key: 'cards' as TabKey, label: '卡片' },
    { key: 'organize' as TabKey, label: '整理' },
    { key: 'review' as TabKey, label: '审核' },
  ]), [])

  if (!open) return null
  const footer = (
    <div className="text-10 text-ink-500">数据只存在你选择的目录（{settings.dir || '未连接'}）；不进作品数据、导出包与云同步 · 总开关为{settings.enabled ? '开启' : '关闭'}</div>
  )
  const content = (
    <div className="space-y-3">
      <div className="flex items-center gap-1 border-b border-ink-700 pb-1" role="tablist" aria-label="语料库页签">
        {tabs.map(t => (
          <button key={t.key} role="tab" aria-selected={tab === t.key}
            onClick={() => { setTab(t.key); if (t.key === 'cards') setCardsRefresh(n => n + 1) }}
            className={`px-3 py-1 text-12 rounded-t ${tab === t.key ? 'bg-ink-700/70 text-amber' : 'text-ink-400 hover:text-ink-100'}`}>
            {t.label}
          </button>
        ))}
      </div>
      {!dir && <div className="rounded border border-amber/40 bg-amber/5 px-2 py-1 text-11 text-amber">还没有连接语料库目录 —— 请先在「素材资料 → 语料库」里点「选择目录」。</div>}
      {dir && (
        <>
          {/* 三个页签保持挂载、只切显隐：切页签不会丢掉正在整理的进度与已粘贴文本 */}
          <div hidden={tab !== 'cards'}><CardsTab dir={dir} onChanged={onChanged} refreshKey={cardsRefresh} /></div>
          <div hidden={tab !== 'organize'}><OrganizeTab dir={dir} onDraftReady={setIncoming} goReview={() => setTab('review')} /></div>
          <div hidden={tab !== 'review'}><ReviewTab dir={dir} incoming={incoming} onApproved={() => { onChanged(); setCardsRefresh(n => n + 1) }} /></div>
        </>
      )}
    </div>
  )
  if (inline) {
    return (
      <section data-guide="material-prose-workspace" className="rounded-lg border border-ink-700 bg-ink-800/40 p-4">
        <div className="mb-2 flex flex-wrap items-center gap-2">
          <h2 className="text-14 font-semibold text-ink-100">语料内容、整理与审核</h2>
          <span className="text-11 text-ink-500">直接查看卡片正文 / 搜索与筛选 / 交给本地模型摘候选 / 逐张审核入库</span>
        </div>
        {content}
        <div className="mt-3 border-t border-ink-700/70 pt-2">{footer}</div>
      </section>
    )
  }
  return (
    <Modal open={open} onClose={onClose} title="语料库" width={880} maxHeight="88vh" footer={footer}>
      {content}
    </Modal>
  )
}