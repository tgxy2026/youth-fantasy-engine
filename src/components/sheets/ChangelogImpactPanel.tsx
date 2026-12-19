/**
 * 设定变更 · 影响面分析面板（4.0 · Phase D · D-1）
 *
 * 只读工具：按一行设定变更的「旧称 → 新称 / 生效起始章 / 关联设定条目」，
 * 复用 `findMentions` 扫描正文，输出「已写章节（疑似冲突）/ 待写章节（仍用旧称）/ 影响条目」。
 * 🔴 只提示、不落库、不改正文、不自动合并/替换；读取失败显示错误态并可重试，绝不伪装成空结果。
 * 🔴 不直写 db（只读调用 getAllChapters / getAllVolumes / getAllProjectTableRows / runDataHealthCheck）。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, FileSearch, Loader2, Search, X } from 'lucide-react'
import { Modal } from '@/components/dialogs/Modal'
import { Button } from '@/components/common/Button'
import * as db from '@/lib/db'
import { getTab } from '@/lib/schema'
import { findMentions } from '@/lib/search/mentions'
import { runDataHealthCheck } from '@/lib/storage/dataHealth'
import {
  buildChangelogImpact, impactCounts, parseTermList, type ChangelogImpactReport, type ImpactChapterRef,
  type ImpactEntryRef, type ImpactRowInput,
} from '@/lib/settings/changelogImpact'
import { resolveRowTitle } from '@/lib/settings/rowTitle'
import type { TableRow } from '@/lib/types'

const PAGE = 50

function errText(e: unknown): string { return e instanceof Error ? e.message : String(e) }

function splitEntries(text: string): string[] {
  return String(text ?? '').split(/[、,，;；\n]/).map(s => s.trim()).filter(Boolean)
}

function mergeRowData(row: TableRow, drafts: Record<string, Record<string, string>>): Record<string, string> {
  return { ...row.data, ...(drafts[row.id] ?? {}) }
}

interface RawInputs {
  oldTerm: string
  oldAliases: string[]
  newTerm: string
  newAliases: string[]
  effectiveChapter: string
  chapters: ImpactChapterRef[]
  oldHits: Awaited<ReturnType<typeof findMentions>>
  newHits: Awaited<ReturnType<typeof findMentions>>
  entryNames: string[]
  rows: ImpactRowInput[]
  excludeRowIds: string[]
  chapterTexts: Record<string, string>
}

export interface ChangelogImpactEntryProps {
  rows: TableRow[]
  drafts: Record<string, Record<string, string>>
  onNavigate?: (id: string, chapterId?: string) => void
}

/** 工具栏入口：按钮 + 弹窗 */
export default function ChangelogImpactEntry({ rows, drafts, onNavigate }: ChangelogImpactEntryProps) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button
        variant="secondary"
        onClick={() => setOpen(true)}
        className="flex items-center gap-1.5 transition-colors shrink-0"
        title="按旧称 → 新称与生效起始章，只读扫描正文与关联设定条目：提示前文冲突与待改章节（不改稿、不落库）"
      >
        <FileSearch size={14} /> 影响面分析
      </Button>
      {open && (
        <ChangelogImpactPanel
          rows={rows}
          drafts={drafts}
          onNavigate={onNavigate}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  )
}

interface PanelProps extends ChangelogImpactEntryProps {
  onClose: () => void
}

function ChangelogImpactPanel({ rows, drafts, onNavigate, onClose }: PanelProps) {
  const defaultRowId = rows.length ? rows[rows.length - 1].id : ''
  const [rowId, setRowId] = useState(defaultRowId)
  const row = rows.find(r => r.id === rowId) ?? null
  const rowData = row ? mergeRowData(row, drafts) : {}
  const [oldInput, setOldInput] = useState<string>(() => rowData['旧值'] ?? '')
  const [newInput, setNewInput] = useState<string>(() => rowData['新值'] ?? '')
  const [effectiveInput, setEffectiveInput] = useState<string>(() => rowData['生效起始章'] ?? '')
  const [entriesInput, setEntriesInput] = useState<string>(() => rowData['关联设定条目'] ?? '')
  const [ignoreInput, setIgnoreInput] = useState('')
  const [ignored, setIgnored] = useState<string[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [raw, setRaw] = useState<RawInputs | null>(null)
  const [healthErrors, setHealthErrors] = useState<number | null>(null)
  const [shown, setShown] = useState(PAGE)
  const [filterKind, setFilterKind] = useState<'all' | 'before' | 'after'>('all')
  const inFlight = useRef(false)

  const applyRow = useCallback((id: string) => {
    setRowId(id)
    const r = rows.find(x => x.id === id)
    const d = r ? mergeRowData(r, drafts) : {}
    setOldInput(d['旧值'] ?? '')
    setNewInput(d['新值'] ?? '')
    setEffectiveInput(d['生效起始章'] ?? '')
    setEntriesInput(d['关联设定条目'] ?? '')
    setRaw(null); setError(''); setHealthErrors(null); setShown(PAGE); setFilterKind('all')
  }, [rows, drafts])

  // 挂载时静默跑一次数据体检（只读，失败不影响面板）
  useEffect(() => {
    let alive = true
    void runDataHealthCheck().then(r => {
      if (alive) setHealthErrors(r.issues.filter(i => i.severity === 'error').length)
    }).catch(() => { if (alive) setHealthErrors(null) })
    return () => { alive = false }
  }, [])

  const runAnalysis = useCallback(async () => {
    if (inFlight.current) return
    const oldP = parseTermList(oldInput)
    const newP = parseTermList(newInput)
    if (!oldP.name && !newP.name) {
      setRaw(null); setError('旧称与新称至少填一项，才能扫描正文。'); return
    }
    inFlight.current = true
    setLoading(true); setError(''); setFilterKind('all')
    try {
      const [chapters, volumes, allRows] = await Promise.all([
        db.getAllChapters(), db.getAllVolumes(), db.getAllProjectTableRows(),
      ])
      const volOrder = new Map(volumes.map(v => [v.id, v.order]))
      const volTitle = new Map(volumes.map(v => [v.id, v.title]))
      const chapterRefs: ImpactChapterRef[] = [...chapters]
        .sort((a, b) => ((volOrder.get(a.volumeId) ?? 0) - (volOrder.get(b.volumeId) ?? 0)) || (a.order - b.order))
        .map(c => ({
          id: c.id, title: c.title || '（未命名章节）', volumeId: c.volumeId,
          volumeTitle: volTitle.get(c.volumeId) ?? '未知卷',
          volumeOrder: volOrder.get(c.volumeId) ?? 0, order: c.order,
        }))
      const rowInputs: ImpactRowInput[] = []
      for (const r of allRows) {
        if (r.tabId === 'changelog' || r.tabId === 'progress') continue
        const tab = getTab(r.tabId)
        if (!tab) continue
        const rowName = resolveRowTitle(tab, r.data)
        if (!rowName) continue
        rowInputs.push({ tabId: r.tabId, tabName: tab.name, rowId: r.id, rowName, data: r.data })
      }
      const chapterTexts: Record<string, string> = {}
      for (const c of chapters) chapterTexts[c.id] = c.content || ''
      const [oldHits, newHits] = await Promise.all([
        oldP.name ? findMentions(oldP.name, oldP.aliases) : Promise.resolve([]),
        newP.name ? findMentions(newP.name, newP.aliases) : Promise.resolve([]),
      ])
      setRaw({
        oldTerm: oldP.name, oldAliases: oldP.aliases, newTerm: newP.name, newAliases: newP.aliases,
        effectiveChapter: effectiveInput, chapters: chapterRefs, oldHits, newHits,
        entryNames: splitEntries(entriesInput), rows: rowInputs,
        excludeRowIds: rowId ? [rowId] : [], chapterTexts,
      })
    } catch (e) {
      setRaw(null)
      setError('读取章节或设定资料失败：' + errText(e))
    } finally {
      inFlight.current = false
      setLoading(false)
    }
  }, [oldInput, newInput, effectiveInput, entriesInput, rowId])

  const report: ChangelogImpactReport | null = useMemo(() => {
    if (!raw) return null
    return buildChangelogImpact({ ...raw, ignoredTerms: ignored })
  }, [raw, ignored])

  // 忽略短语或筛选切换后回到前 50 条
  useEffect(() => { setShown(PAGE) }, [ignored, filterKind])

  const addIgnore = () => {
    const t = ignoreInput.trim()
    if (!t) return
    if (!ignored.some(x => x.toLowerCase() === t.toLowerCase())) setIgnored(prev => [...prev, t])
    setIgnoreInput('')
  }

  const jumpChapter = (chapterId: string) => {
    if (onNavigate) onNavigate('editor', chapterId)
    else window.dispatchEvent(new CustomEvent('yfe:navigate', { detail: { tabId: 'editor', chapterId } }))
  }
  const jumpEntry = (ref: ImpactEntryRef) => {
    window.dispatchEvent(new CustomEvent('yfe:navigate', { detail: { tabId: ref.tabId, rowId: ref.rowId } }))
  }

  const counts = report ? impactCounts(report) : null
  const taggedRows = report
    ? [
        ...report.before.map(hit => ({ hit, isBefore: true })),
        ...report.after.map(hit => ({ hit, isBefore: false })),
      ]
    : []
  const filteredRows = filterKind === 'before'
    ? taggedRows.filter(x => x.isBefore)
    : filterKind === 'after'
      ? taggedRows.filter(x => !x.isBefore)
      : taggedRows
  const visibleChapters = filteredRows.slice(0, shown)

  return (
    <Modal
      open
      onClose={onClose}
      title="设定变更 · 影响面分析"
      width="2xl"
      accent="amber"
      footer={<Button variant="secondary" size="md" onClick={onClose}>关闭</Button>}
    >
      <div className="space-y-3">
        {healthErrors !== null && healthErrors > 0 && (
          <div className="flex items-start gap-2 rounded-lg border border-danger/40 bg-danger/10 px-3 py-2 text-11 leading-relaxed text-ink-200">
            <AlertTriangle size={13} className="mt-0.5 shrink-0 text-danger" />
            <span>数据体检检出 <b className="text-danger tabular-nums">{healthErrors}</b> 处「冲突」级问题 —— 以下影响面仅作线索，请结合体检逐条核对（只读，不改稿）。</span>
          </div>
        )}

        <div className="space-y-2 rounded-lg border border-ink-700 bg-ink-900/30 p-3">
          <label className="flex flex-wrap items-center gap-2 text-11 text-ink-400">
            选一条设定变更
            <select
              className="h-8 flex-1 min-w-[12rem] bg-ink-900 border border-ink-700 rounded px-2 text-12 text-ink-100 outline-none"
              aria-label="选择设定变更行"
              value={rowId}
              onChange={e => applyRow(e.target.value)}
            >
              <option value="">手动输入（不引用表格行）</option>
              {rows.map(r => {
                const d = mergeRowData(r, drafts)
                const label = `${d['编号'] || '（未编号）'} ${(d['变更内容'] || '（无变更内容）').slice(0, 28)}`
                return <option key={r.id} value={r.id}>{label}</option>
              })}
            </select>
          </label>
          {row && (
            <div className="text-11 leading-relaxed text-ink-400">
              变更内容：<span className="text-ink-200">{rowData['变更内容'] || '（空）'}</span>
              {rowData['状态'] && <span className="ml-2 text-ink-500">状态：{rowData['状态']}</span>}
            </div>
          )}
          <div className="grid gap-2 sm:grid-cols-2">
            <label className="flex flex-col gap-1 text-11 text-ink-400">
              旧称（可用顿号分隔别名，首项为主名称）
              <input className="h-8 bg-ink-900 border border-ink-700 rounded px-2 text-12 text-ink-100 outline-none focus:border-amber/50"
                aria-label="旧称" placeholder="如：中州" value={oldInput} onChange={e => setOldInput(e.target.value)} />
            </label>
            <label className="flex flex-col gap-1 text-11 text-ink-400">
              新称（同上）
              <input className="h-8 bg-ink-900 border border-ink-700 rounded px-2 text-12 text-ink-100 outline-none focus:border-amber/50"
                aria-label="新称" placeholder="如：荆州" value={newInput} onChange={e => setNewInput(e.target.value)} />
            </label>
            <label className="flex flex-col gap-1 text-11 text-ink-400">
              生效起始章（空 = 全书立即生效）
              <input className="h-8 bg-ink-900 border border-ink-700 rounded px-2 text-12 text-ink-100 outline-none focus:border-amber/50"
                aria-label="生效起始章" placeholder="章号或章名，如：第12章 / 雪夜" value={effectiveInput}
                onChange={e => setEffectiveInput(e.target.value)} />
            </label>
            <label className="flex flex-col gap-1 text-11 text-ink-400">
              关联设定条目（顿号分隔，可写「表名:名称」）
              <input className="h-8 bg-ink-900 border border-ink-700 rounded px-2 text-12 text-ink-100 outline-none focus:border-amber/50"
                aria-label="关联设定条目" placeholder="如：名词术语:中州、国家势力:中州" value={entriesInput}
                onChange={e => setEntriesInput(e.target.value)} />
            </label>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="primary" size="sm" disabled={loading} onClick={() => void runAnalysis()}>
              {loading ? <Loader2 size={13} className="animate-spin" /> : <Search size={13} />}
              {loading ? '扫描中…' : '开始分析'}
            </Button>
            <span className="text-10 text-ink-500">只读扫描：不改正文、不落库、不自动合并条目；读完只保留在本次会话。</span>
          </div>
          <div className="flex flex-wrap items-center gap-1.5 border-t border-ink-700/60 pt-2">
            <span className="text-10 text-ink-500">忽略短语（本次会话，避免常用词误报）：</span>
            {ignored.map(t => (
              <span key={t} className="inline-flex items-center gap-1 rounded border border-ink-700 px-1.5 py-0.5 text-10 text-ink-300">
                {t}
                <button type="button" className="text-ink-500 hover:text-danger" title={`移除忽略短语「${t}」`}
                  onClick={() => setIgnored(prev => prev.filter(x => x !== t))}><X size={10} /></button>
              </span>
            ))}
            <input className="h-7 w-28 bg-ink-900 border border-ink-700 rounded px-2 text-11 text-ink-100 outline-none focus:border-amber/50"
              placeholder="添加忽略短语" aria-label="忽略短语" value={ignoreInput}
              onChange={e => setIgnoreInput(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); addIgnore() } }} />
            <Button variant="bare" size="xs" disabled={!ignoreInput.trim()} onClick={addIgnore}>忽略</Button>
          </div>
        </div>

        {error && (
          <div role="alert" className="flex items-start gap-2 rounded-lg border border-danger/40 bg-danger/10 px-3 py-2 text-11 text-danger">
            <AlertTriangle size={13} className="mt-0.5 shrink-0" />
            <span className="flex-1">{error}</span>
            <Button variant="secondary" size="xs" onClick={() => void runAnalysis()}>重试</Button>
          </div>
        )}

        {loading && !report && (
          <div className="flex items-center gap-2 py-6 text-12 text-ink-400"><Loader2 size={14} className="animate-spin text-amber" /> 正在扫描章节与关联条目…</div>
        )}

        {report && counts && (
          <div className="space-y-3">
            <div className="text-11 leading-relaxed text-ink-400">
              {report.effective.bookWide
                ? (report.effective.chapter ? `生效章：${report.effective.chapter.title}（此前视为已写、此后视为待写）` : '按「全书立即生效」处理')
                : `生效起始章：${report.effective.chapter?.volumeTitle ?? ''} · ${report.effective.chapter?.title ?? ''}`}
            </div>
            <div className="grid grid-cols-3 gap-2">
              <button
                type="button"
                onClick={() => setFilterKind(k => (k === 'before' ? 'all' : 'before'))}
                className={`text-left rounded-lg border px-2.5 py-1.5 transition-colors ${filterKind === 'before'
                  ? 'border-amber/60 bg-amber/10'
                  : 'border-ink-700 bg-ink-900/40 hover:border-ink-600'}`}
                title="点击只看「已写 · 疑冲突」章节（再点恢复全部）"
              >
                <div className="text-10 text-ink-400">已写 · 疑冲突</div>
                <div className="text-13 font-semibold text-amber tabular-nums">{counts.before} 章</div>
              </button>
              <button
                type="button"
                onClick={() => setFilterKind(k => (k === 'after' ? 'all' : 'after'))}
                className={`text-left rounded-lg border px-2.5 py-1.5 transition-colors ${filterKind === 'after'
                  ? 'border-danger/60 bg-danger/10'
                  : 'border-ink-700 bg-ink-900/40 hover:border-ink-600'}`}
                title="点击只看「待写 · 仍用旧称」章节（再点恢复全部）"
              >
                <div className="text-10 text-ink-400">待写 · 仍用旧称</div>
                <div className="text-13 font-semibold text-danger tabular-nums">{counts.after} 章</div>
              </button>
              <div className="rounded-lg border border-ink-700 bg-ink-900/40 px-2.5 py-1.5">
                <div className="text-10 text-ink-400">影响条目</div>
                <div className="text-13 font-semibold text-ink-100 tabular-nums">{counts.entries} 条</div>
              </div>
            </div>
            {report.effective.warning && (
              <div className="rounded border border-amber/40 bg-amber/5 px-2.5 py-1.5 text-11 text-amber">{report.effective.warning}</div>
            )}
            {counts.before === 0 && counts.after === 0 && counts.entries === 0 && report.unmatchedEntries.length === 0 && (
              <div className="text-11 text-ink-500">没有扫到需要提示的章节或条目。</div>
            )}

            {visibleChapters.map(({ hit: h, isBefore }) => (
              <div key={`${isBefore ? 'b' : 'a'}-${h.chapterId}`} className="rounded-md border border-ink-700 bg-ink-900/40 px-2.5 py-2">
                <div className="flex flex-wrap items-center gap-1.5 text-11">
                  <span className={`rounded border px-1.5 py-0.5 text-10 ${isBefore ? 'border-amber/50 text-amber' : 'border-danger/50 text-danger'}`}>
                    {isBefore ? '已写 · 疑冲突' : '待写 · 仍用旧称'}
                  </span>
                  <span className="text-ink-100">{h.volumeTitle} · {h.chapterTitle}</span>
                  <span className="text-ink-500">{h.hits} 处 · 命中：{h.matchedTerms.join('、')}</span>
                  {!h.inContent && <span className="text-10 text-ink-500">（仅在章名/摘要命中，正文未出现）</span>}
                  <Button variant="bare" size="xs" className="ml-auto text-amber hover:underline"
                    onClick={() => jumpChapter(h.chapterId)}>去正文</Button>
                </div>
                {h.snippet && <div className="mt-1 text-11 leading-relaxed text-ink-400 break-words">…{h.snippet}…</div>}
              </div>
            ))}
            {filteredRows.length > shown && (
              <Button variant="secondary" size="sm" onClick={() => setShown(n => n + PAGE)}>
                显示更多（还有 {filteredRows.length - shown} 章）
              </Button>
            )}

            {report.entryRefs.length > 0 && (
              <div className="space-y-1.5">
                <div className="text-12 font-semibold text-ink-200">影响条目 <span className="text-10 font-normal text-ink-500">关联设定中引用了旧称</span></div>
                {report.entryRefs.map(ref => (
                  <div key={`${ref.tabId}-${ref.rowId}`} className="rounded-md border border-ink-700 bg-ink-900/40 px-2.5 py-2">
                    <div className="flex flex-wrap items-center gap-1.5 text-11">
                      <span className="rounded border border-ink-700 px-1.5 py-0.5 text-10 text-ink-400">{ref.tabName}</span>
                      <span className="text-ink-100">{ref.rowName}</span>
                      <span className="text-ink-500">{ref.hits} 处</span>
                      <Button variant="bare" size="xs" className="ml-auto text-amber hover:underline"
                        onClick={() => jumpEntry(ref)}>去条目</Button>
                    </div>
                    {ref.matches.map((m, idx) => (
                      <div key={idx} className="mt-1 text-10 text-ink-500 break-words">
                        {m.field}：{m.snippet}（{m.terms.join('、')}）
                      </div>
                    ))}
                  </div>
                ))}
              </div>
            )}

            {report.unmatchedEntries.length > 0 && (
              <div className="text-11 text-ink-500">
                这些关联条目不在此刻的设定表里（可能名字不对或还没建）：
                {report.unmatchedEntries.join('、')}
              </div>
            )}
          </div>
        )}
      </div>
    </Modal>
  )
}

