// ============ 语料库 · 卡片页签（浏览 / 编辑 / 启停 / 删除 / 查重 / 语料包）============
import { useCallback, useEffect, useState } from 'react'
import { Copy, FileDown, FileUp, RefreshCw, Search, Trash2, X } from 'lucide-react'
import { Button } from '@/components/common/Button'
import { copyText, showToast } from '@/components/dialogs/dialogs'
import { proseApi, type ProseCard, type ProseCardSummary, type ProseDuplicatePair } from '@/lib/prose/bridge'
import { formatExcerptSourceName, parseExcerptSource } from '@/lib/prose/validate'
import { CONTRACT, LIMITS, countWords } from '../../../shared/proseLibrary.mjs'
import { PROSE_INPUT_CLS, splitTags } from './proseUiShared'

const PAGE_SIZE = 10

export function ProseCardsTab({ dir, onChanged, refreshKey = 0 }: { dir: string; onChanged: () => void; refreshKey?: number }) {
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
            className={`${PROSE_INPUT_CLS} w-full pl-6`} aria-label="搜索素材卡" />
        </div>
        <select value={typeFilter} onChange={e => { setTypeFilter(e.target.value); setOffset(0) }} className={PROSE_INPUT_CLS} aria-label="按类型筛选">
          <option value="">全部类型</option>
          {CONTRACT.cardTypes.map(t => <option key={t} value={t}>{t}</option>)}
        </select>
        <select value={statusFilter} onChange={e => { setStatusFilter(e.target.value); setOffset(0) }} className={PROSE_INPUT_CLS} aria-label="按启停状态筛选">
          <option value="">全部状态</option>
          <option value="enabled">仅启用</option>
          <option value="disabled">仅停用</option>
        </select>
        <select value={sourceFilter} onChange={e => { setSourceFilter(e.target.value); setOffset(0) }} className={PROSE_INPUT_CLS} aria-label="按来源筛选">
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
              <input value={draft.title} maxLength={LIMITS.titleMaxChars} className={`${PROSE_INPUT_CLS} mt-0.5 w-full`}
                onChange={e => setDraft({ ...draft, title: e.target.value })} />
            </label>
            <label className="text-11 text-ink-400">类型
              <select value={draft.type} className={`${PROSE_INPUT_CLS} mt-0.5 w-full`}
                onChange={e => setDraft({ ...draft, type: e.target.value })}>
                {CONTRACT.cardTypes.map(t => <option key={t} value={t}>{t}</option>)}
              </select>
            </label>
            <label className="text-11 text-ink-400">手法标签（逗号分隔，1–{LIMITS.techniquesMax} 个）
              <input value={(draft.techniques || []).join('、')} list="prose-tech-suggest" className={`${PROSE_INPUT_CLS} mt-0.5 w-full`}
                onChange={e => setDraft({ ...draft, techniques: splitTags(e.target.value) })} />
              <datalist id="prose-tech-suggest">{CONTRACT.techniqueVocabulary.map(t => <option key={t} value={t} />)}</datalist>
            </label>
            <label className="text-11 text-ink-400">场景 / 情绪 / 题材（逗号分隔）
              <span className="flex gap-1 mt-0.5">
                <input value={(draft.scene || []).join('、')} placeholder="场景" list="prose-scene-suggest" className={`${PROSE_INPUT_CLS} w-full`}
                  onChange={e => setDraft({ ...draft, scene: splitTags(e.target.value) })} />
                <input value={(draft.mood || []).join('、')} placeholder="情绪" list="prose-mood-suggest" className={`${PROSE_INPUT_CLS} w-full`}
                  onChange={e => setDraft({ ...draft, mood: splitTags(e.target.value) })} />
                <input value={(draft.genres || []).join('、')} placeholder="题材" className={`${PROSE_INPUT_CLS} w-full`}
                  onChange={e => setDraft({ ...draft, genres: splitTags(e.target.value) })} />
              </span>
              <datalist id="prose-scene-suggest">{CONTRACT.sceneVocabulary.map(t => <option key={t} value={t} />)}</datalist>
              <datalist id="prose-mood-suggest">{CONTRACT.moodVocabulary.map(t => <option key={t} value={t} />)}</datalist>
            </label>
            <label className="text-11 text-ink-400">视角
              <select value={draft.pov} className={`${PROSE_INPUT_CLS} mt-0.5 w-full`}
                onChange={e => setDraft({ ...draft, pov: e.target.value })}>
                {CONTRACT.povs.map(t => <option key={t} value={t}>{t}</option>)}
              </select>
            </label>
            <label className="text-11 text-ink-400">描写密度
              <select value={draft.strength} className={`${PROSE_INPUT_CLS} mt-0.5 w-full`}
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
                  <select value={parsedSrc.kind} className={`${PROSE_INPUT_CLS} mt-0.5 block`} aria-label="卡片来源类型"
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
                        className={`${PROSE_INPUT_CLS} mt-0.5 w-full`}
                        onChange={e => setDraft({ ...draft, source: `摘录：${formatExcerptSourceName(e.target.value, parsedSrc.author)}` })} />
                    </label>
                    <label className="text-11 text-ink-400 flex-1 min-w-[120px]">作者 / 笔名
                      <input value={parsedSrc.author} placeholder="如 沈从文" aria-label="摘录作者或笔名"
                        className={`${PROSE_INPUT_CLS} mt-0.5 w-full`}
                        onChange={e => setDraft({ ...draft, source: `摘录：${formatExcerptSourceName(parsedSrc.workTitle, e.target.value)}` })} />
                    </label>
                  </>
                )}
              </div>
            )
          })()}
          <label className="block text-11 text-ink-400">正文（{LIMITS.bodyMinWords}–{LIMITS.bodyMaxWords} 字 · 当前 {countWords(draft.body)} 字）
            <textarea value={draft.body} rows={6} className={`${PROSE_INPUT_CLS} mt-0.5 w-full leading-relaxed`}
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
