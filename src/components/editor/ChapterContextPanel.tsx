/** A1 · 正文编辑器内的章节资料抽屉。数据只读呈现，细纲编辑仍走原页面。 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { BookOpen, ChevronDown, FileText, Pin, PinOff, RefreshCw, Search, Sparkles, Users, X } from 'lucide-react'
import type { RecordRef } from '@/lib/revision/revisionTypes'
import type { Chapter, Volume } from '@/lib/types'
import type { VisCtx } from '@/lib/schema'
import { getTab } from '@/lib/schema'
import * as db from '@/lib/db'
import { chapterContextRefKey, chapterContextSettingKey, normalizeChapterContextBinding, locateBodyQuote } from '@/lib/revision/chapterContext'
import { buildOutlineTreeGroups, planBatchOutlineBindings, suggestOutlineForChapter, type BatchOutlinePlanRow } from '@/lib/outline/chapterTreePicker'
import { ChapterTreePicker } from '@/components/common/ChapterTreePicker'
import { Modal } from '@/components/dialogs/Modal'
import type { RefName } from '@/components/editor/novelEditorHelpers'
import { Button } from '@/components/common/Button'
import { confirmDialog, showToast } from '@/components/dialogs/dialogs'
import { usePersistedEnum } from '@/lib/settings/uiPrefs'
import { runPlanCompareForChapter, describePlanCompareRun } from '@/lib/app/planCompareRun'
import type { PlanCompareReview } from '@/lib/aiTasks/planCompareAi'
import { EditorSidePane } from '@/components/editor/EditorSidePane'
import { useChapterContextData } from '@/components/editor/useChapterContextData'
import { useAcpWriting } from '@/lib/agentHost/useAcpWriting'
import { acpGateMessage, acpGatedText } from '@/lib/agentHost/acpGate'
import { ChapterNotesPane } from '@/components/editor/ChapterNotesPane'
import { RefHighlightControlsBar, RefItemColorAndIgnore, useRefHighlightControls } from '@/components/editor/RefHighlightControls'
import { ChapterScratchpadPane } from '@/components/editor/ChapterScratchpadPane'
import type { ChapterNote, ChapterNoteCategory } from '@/lib/editor/chapterNotes'
import type { ScratchpadClip } from '@/lib/editor/chapterScratchpad'

const CONTEXT_TABS = ['outline', 'materials', 'quotes', 'notes', 'scratchpad'] as const
export type ContextTab = (typeof CONTEXT_TABS)[number]

export interface NotesController {
  status: 'loading' | 'ready' | 'failed'
  error: string
  notes: ChapterNote[]
  retry: () => void
  addNote: (category: ChapterNoteCategory, body: string, range: { start: number; end: number }) => Promise<boolean>
  toggleResolved: (id: string) => Promise<void>
  reanchor: (id: string, start: number, end: number) => Promise<void>
  remove: (id: string) => Promise<void>
}

export interface ScratchpadController {
  status: 'loading' | 'ready' | 'failed'
  error: string
  clips: ScratchpadClip[]
  retry: () => void
  addClip: (text: string) => Promise<boolean>
  removeClip: (id: string) => Promise<void>
}

interface Props {
  projectId: string
  chapterId: string
  chapterTitle: string
  chapterNo: number
  bodyText: string
  referenced: RefName[]
  ctx: VisCtx
  /** 宽屏时正文区已为抽屉让出位置（不遮挡正文）；窄窗口退回浮层，仍可一键收起 */
  docked?: boolean
  tabRequest?: { nonce: number; tab: ContextTab } | null
  notesCtrl?: NotesController
  scratchpadCtrl?: ScratchpadController
  getSelectionRange?: () => { start: number; end: number } | null
  onLocateOffset?: (offset: number, length: number) => void
  onInsertAtCaret?: (text: string) => void
  onClose: () => void
  onNavigate: (tabId: string) => void
  onOpenRecord: (ref: RecordRef) => void
}

function tabLabel(tabId: string): string {
  return getTab(tabId)?.name ?? tabId
}

export default function ChapterContextPanel({
  projectId, chapterId, chapterTitle, chapterNo, bodyText, referenced, ctx, docked = false,
  tabRequest, notesCtrl, scratchpadCtrl, getSelectionRange, onLocateOffset, onInsertAtCaret,
  onClose, onNavigate, onOpenRecord,
}: Props) {
  // 页签是「视图偏好」，不是章节数据：换章不必每次重新点回「关联资料」
  const [activeTab, setActiveTab] = usePersistedEnum<ContextTab>('chapter-context-tab', CONTEXT_TABS, 'outline')
  const refControls = useRefHighlightControls(projectId)
  const lastTabNonce = useRef(0)
  useEffect(() => {
    if (!tabRequest || tabRequest.nonce === lastTabNonce.current) return
    lastTabNonce.current = tabRequest.nonce
    setActiveTab(tabRequest.tab)
  }, [tabRequest, setActiveTab])
  /** 3.2.1 · T-09：正文与细纲对照的即时结果（落档另存检查报告，这里只做当次展示） */
  const [planBusy, setPlanBusy] = useState(false)
  const [planReview, setPlanReview] = useState<PlanCompareReview | null>(null)
  const [pickerOpen, setPickerOpen] = useState(false)
  const [volumes, setVolumes] = useState<Volume[]>([])
  const [chapters, setChapters] = useState<Chapter[]>([])
  const [batchOpen, setBatchOpen] = useState(false)
  const [batchRows, setBatchRows] = useState<BatchOutlinePlanRow[]>([])
  const [batchBusy, setBatchBusy] = useState(false)
  const panelRef = useRef<HTMLElement>(null)
  const {
    binding, bindingLoaded, bindingStatus, bindingError, retryBinding,
    outlineCards, catalogLoaded, query, setQuery, loadingError,
    catalogError, outlineError, outline, groups, pinned, outlineSuggestions, results, pin, unpin, selectOutline,
  } = useChapterContextData({ projectId, chapterId, ctx })
  const outlineTab = getTab('chapter-outline')
  // 3.5.6：ACP 就绪时「正文与细纲对照」走 Agent（判据不变：引文必须逐字落在正文里）
  const acpWriting = useAcpWriting()

  useEffect(() => {
    let alive = true
    void Promise.all([
      db.getVolumesFor(projectId),
      db.getChapterSummariesFor(projectId),
    ]).then(([vols, chs]) => {
      if (!alive) return
      setVolumes(vols)
      setChapters(chs)
    }).catch(() => undefined)
    return () => { alive = false }
  }, [projectId])

  const currentVolumeId = useMemo(
    () => chapters.find(c => c.id === chapterId)?.volumeId ?? '',
    [chapters, chapterId],
  )
  const outlineTreeGroups = useMemo(
    () => buildOutlineTreeGroups(
      outlineCards,
      volumes,
      chapters,
      binding.outlineId ? { [binding.outlineId]: chapterId } : {},
    ),
    [outlineCards, volumes, chapters, binding.outlineId, chapterId],
  )
  const suggestedOutline = useMemo(
    () => (!binding.outlineId && bindingLoaded ? suggestOutlineForChapter(chapterNo, outlineCards) : null),
    [binding.outlineId, bindingLoaded, chapterNo, outlineCards],
  )

  const openBatchModal = async () => {
    setBatchOpen(true)
    setBatchBusy(true)
    try {
      const existing: Record<string, string | undefined> = {}
      await Promise.all(chapters.map(async ch => {
        const raw = await db.getSettingFor<unknown>(projectId, chapterContextSettingKey(ch.id), null)
        const norm = normalizeChapterContextBinding(raw, projectId)
        if (norm.outlineId) existing[ch.id] = norm.outlineId
      }))
      setBatchRows(planBatchOutlineBindings(chapters, volumes, outlineCards, existing))
    } catch {
      showToast('读取章节细纲绑定状态失败，请重试', 'error')
      setBatchOpen(false)
    } finally {
      setBatchBusy(false)
    }
  }

  const applyBatchBindings = async () => {
    const readyRows = batchRows.filter(r => r.status === 'ready' && r.outlineId)
    if (readyRows.length === 0) { setBatchOpen(false); return }
    setBatchBusy(true)
    try {
      for (const row of readyRows) {
        const raw = await db.getSettingFor<unknown>(projectId, chapterContextSettingKey(row.chapterId), null)
        const prev = normalizeChapterContextBinding(raw, projectId)
        if (prev.outlineId) continue
        await db.setSettingFor(projectId, chapterContextSettingKey(row.chapterId), {
          ...prev, outlineId: row.outlineId, updatedAt: Date.now(),
        })
        if (row.chapterId === chapterId) selectOutline(row.outlineId!)
      }
      showToast(`已按章号批量补绑 ${readyRows.length} 章细纲`, 'success')
      setBatchOpen(false)
    } catch {
      showToast('批量绑定过程中出现保存失败，已停止后续写入', 'error')
    } finally {
      setBatchBusy(false)
    }
  }

  // Esc = 收起抽屉（与弹窗同一习惯）；焦点与正文不受影响，作者接着写
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing || e.keyCode === 229) return
      // 弹窗开着时 Esc 先归弹窗：这里不去抢
      if (document.querySelector('[role="dialog"]')) return
      e.preventDefault()
      onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <EditorSidePane ref={panelRef} ariaLabel="本章资料" docked={docked}>
      <header className="flex items-center gap-2 px-3 h-10 border-b border-ink-700 shrink-0">
        <BookOpen size={14} className="text-amber" />
        <span className="shrink-0 whitespace-nowrap text-12 font-semibold text-ink-200">本章资料</span>
        <span className="min-w-0 flex-1 text-11 text-ink-500 truncate" title={chapterTitle}>
          {chapterNo > 0 ? `第${chapterNo}章 · ` : ''}{chapterTitle}
        </span>
        <Button variant="icon-muted" onClick={onClose} className="p-1" title="收起"><X size={16} /></Button>
      </header>
      <nav className="flex border-b border-ink-700 px-2 pt-1 shrink-0" aria-label="章节资料类别">
        {([
          ['outline', '细纲'], ['materials', '关联资料'], ['quotes', '正文引用'],
          ...(notesCtrl ? [['notes', `批注${notesCtrl.notes.length ? `(${notesCtrl.notes.filter(n => !n.resolved).length})` : ''}`] as const] : []),
          ...(scratchpadCtrl ? [['scratchpad', `废稿${scratchpadCtrl.clips.length ? `(${scratchpadCtrl.clips.length})` : ''}`] as const] : []),
        ] as const).map(([key, label]) => (
          <button key={key} type="button" onClick={() => setActiveTab(key)}
            aria-pressed={activeTab === key}
            className={`flex-1 px-1 py-2 text-11 border-b-2 transition-colors whitespace-nowrap ${activeTab === key ? 'border-amber text-amber' : 'border-transparent text-ink-400 hover:text-ink-100'}`}>
            {label}
          </button>
        ))}
      </nav>
      {/* 3.4.0 · B：读取/保存失败分条说明 —— 不能把「没读出来」混成「没绑定」，更不能允许在失败态写覆盖 */}
      {(bindingError || outlineError || catalogError) && <div role="status" className="px-3 py-1.5 space-y-1 text-11 text-danger border-b border-ink-700/60">
        {bindingError && <div className="flex items-start gap-1">
          <span className="min-w-0 flex-1">{bindingError}</span>
          <Button variant="secondary" size="xs" onClick={retryBinding}><RefreshCw size={11} className="mr-0.5" />重试</Button>
        </div>}
        {outlineError && <div>{outlineError}；稍后重新打开本章资料可再试。</div>}
        {catalogError && <div>{catalogError}；已固定条目是否仍存在暂时无法确认。</div>}
      </div>}
      {loadingError && !(bindingError || outlineError || catalogError) && <div role="status" className="px-3 py-1.5 text-11 text-danger">{loadingError}</div>}

      {activeTab === 'outline' && (
        <div className="flex-1 overflow-y-auto p-3 space-y-3">
          <div className="space-y-1.5">
            <div className="flex items-center gap-2">
              <span className="text-11 text-ink-400 shrink-0">绑定细纲</span>
              <button
                id="chapter-outline-binding"
                type="button"
                disabled={!bindingLoaded || !outlineTab}
                aria-busy={bindingStatus === 'loading'}
                aria-expanded={pickerOpen}
                onClick={() => setPickerOpen(v => !v)}
                className="min-w-0 flex-1 flex items-center justify-between gap-1.5 rounded border border-ink-700 bg-ink-900 px-2 py-1.5 text-left text-11 text-ink-100 hover:border-amber/40 disabled:opacity-50"
              >
                <span className="truncate">
                  {bindingStatus === 'loading'
                    ? '正在读取…'
                    : bindingStatus === 'failed'
                      ? '读取失败（已停用编辑）'
                      : outline?.name ?? '未绑定（点击搜索或按卷选择）'}
                </span>
                <ChevronDown size={12} className={`shrink-0 text-ink-500 transition-transform ${pickerOpen ? 'rotate-180' : ''}`} />
              </button>
              {binding.outlineId && bindingLoaded && (
                <Button variant="secondary" size="xs" onClick={() => { selectOutline(''); setPickerOpen(false) }} title="解除本章细纲绑定">解绑</Button>
              )}
            </div>

            {pickerOpen && bindingLoaded && (
              <div className="rounded-lg border border-ink-700 bg-ink-900/95 overflow-hidden">
                <ChapterTreePicker
                  mode="single"
                  groups={outlineTreeGroups}
                  selectedIds={new Set(binding.outlineId ? [binding.outlineId] : [])}
                  defaultExpandedGroupId={currentVolumeId}
                  emptyText="暂无细纲卡"
                  placeholder="搜索细纲名称或卷名…"
                  maxHeightClass="max-h-60"
                  onSelectSingle={id => { selectOutline(id); setPickerOpen(false) }}
                />
              </div>
            )}

            {suggestedOutline && (
              <div className="flex items-center justify-between gap-2 rounded-md border border-amber/30 bg-amber/10 px-2 py-1 text-11 text-amber">
                <span className="truncate">按章号匹配到「{suggestedOutline.name}」</span>
                <Button variant="secondary" size="xs" onClick={() => selectOutline(suggestedOutline.id)}>确认绑定</Button>
              </div>
            )}

            <div className="flex items-center justify-between gap-2">
              <p className="text-11 text-ink-500 leading-relaxed flex-1">
                绑定与固定只作用于<b className="text-ink-400">当前这一章</b>；共用的细纲内容仍在「章节细纲」页编辑。
              </p>
              {chapters.length > 0 && outlineCards.length > 0 && (
                <Button variant="secondary" size="xs" disabled={!bindingLoaded} onClick={() => void openBatchModal()} className="shrink-0 text-11 text-amber">
                  <Sparkles size={10} className="mr-0.5" /> 批量补绑
                </Button>
              )}
            </div>
          </div>
          {bindingStatus === 'loading' && <p className="text-11 text-ink-500">正在读取本章绑定…</p>}
          {outline ? (
            <>
              <div className="flex items-center justify-between gap-2 text-11 text-ink-500">
                <span className="truncate">资料来源：章节细纲 · {outline.name}</span>
                <button type="button" className="text-amber hover:text-amber/80 shrink-0" onClick={() => onOpenRecord({ kind: 'outline', projectId, tabId: 'chapter-outline', id: outline.id })}>打开原卡 →</button>
              </div>
              <div className="rounded-lg border border-ink-700/80 yfe-surface-3 p-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-11 text-ink-300">正文与细纲对照</span>
                  <Button
                    variant="secondary"
                    size="xs"
                    disabled={planBusy}
                    onClick={async () => {
                      setPlanBusy(true)
                      const acp = acpWriting?.ready ? { generation: acpWriting.generation, name: acpWriting.name } : null
                      try {
                        const r = await runPlanCompareForChapter({
                          projectId, chapterId, chapterNo, chapterTitle, bodyText, outline,
                          ...(acp ? {
                            acpText: acpGatedText({
                              task: 'plan-compare',
                              generation: acp.generation,
                              title: '发送细纲与正文至 ACP Agent',
                              message: acpGateMessage(acp.name, '本章细纲里已填的计划项与本章正文', '逐条对照完成情况'),
                              agentName: acp.name,
                              ask: confirmDialog,
                            }),
                          } : {}),
                        })
                        setPlanReview(r.review ?? null)
                        showToast(describePlanCompareRun(r), r.state === 'completed' ? 'success' : 'error')
                      } finally {
                        setPlanBusy(false)
                      }
                    }}
                  >
                    {planBusy ? '对照中…' : '开始核对'}
                  </Button>
                </div>
                <p className="mt-1 text-11 text-ink-500 leading-relaxed">
                  用本章细纲里已填的计划逐条对照正文，判定「已体现 / 部分体现 / 未找到体现 / 与计划不同 / 证据不足」。引文必须逐字来自正文，摘不出原句就判证据不足。
                </p>
                {planReview && (
                  <ul className="mt-1.5 space-y-1">
                    {planReview.items.map(it => {
                      const label = it.status === 'completed' ? '已体现'
                        : it.status === 'partial' ? '部分体现'
                          : it.status === 'not-found' ? '未找到体现'
                            : it.status === 'different' ? '与计划不同' : '证据不足'
                      const tone = it.status === 'completed' ? 'text-success'
                        : it.status === 'not-found' ? 'text-danger'
                          : it.status === 'different' ? 'text-amber'
                            : it.status === 'partial' ? 'text-amber' : 'text-ink-500'
                      return (
                        <li key={it.planFieldId} className="border-t border-ink-700/60 pt-1 text-11 leading-relaxed">
                          <span className={`${tone} mr-1`}>{label}</span>
                          <span className="text-ink-300">{it.planQuote.slice(0, 40)}{it.planQuote.length > 40 ? '…' : ''}</span>
                          <div className="text-11 text-ink-500">
                            {it.reason}
                            {it.bodyQuotes.length > 0 && (
                              <span className="ml-1 text-ink-400">· 正文依据：{it.bodyQuotes[0].slice(0, 30)}</span>
                            )}
                          </div>
                        </li>
                      )
                    })}
                  </ul>
                )}
              </div>
              {groups.length ? groups.map((group, index) => (
                <div key={`${group.label}-${index}`} className="rounded-lg border border-ink-700/80 yfe-surface-3 p-2">
                  <div className="text-11 font-medium text-amber/90 mb-1">{group.label}</div>
                  <dl className="space-y-2">
                    {group.values.map(item => <div key={item.label}>
                      <dt className="flex items-center gap-1.5 text-11 text-ink-500">
                        {item.label}
                        {item.purpose && <span className="rounded bg-amber/10 px-1 py-0.5 text-11 text-amber">{item.purpose}</span>}
                      </dt>
                      <dd className="text-11 text-ink-200 whitespace-pre-wrap break-words leading-relaxed">{item.value}</dd>
                    </div>)}
                  </dl>
                </div>
              )) : <p className="text-11 text-ink-500">这张细纲卡目前没有已填写的字段。</p>}
              {outlineSuggestions.length > 0 && (
                <div className="rounded-lg border border-ink-700 yfe-surface-3 p-2 space-y-2">
                  <div className="text-11 font-medium text-ink-300">细纲中提到的登记资料</div>
                  <p className="text-11 text-ink-500 leading-relaxed">按名称、别称或编号做字面匹配。唯一匹配可直接固定；同名资料会列出候选供你选择。固定只方便本章查看，不会自动加入 AI 续写请求；导出 WCP 网页资料包时会自动带入。</p>
                  {outlineSuggestions.map(suggestion => (
                    <div key={`${suggestion.fieldKey}|${suggestion.term}`} className="border-t border-ink-700/60 pt-1.5">
                      <div className="mb-1 text-11 text-ink-500">
                        <span className="text-ink-300">{suggestion.fieldLabel}</span>
                        {suggestion.purpose && <span className="ml-1 text-amber">· {suggestion.purpose}</span>}
                        <span className="ml-1">· 命中“{suggestion.term}”{suggestion.ambiguous ? '，同名多条，请选择' : '，唯一匹配'}</span>
                      </div>
                      <div className="space-y-1">
                        {suggestion.candidates.map(candidate => (
                          <button key={chapterContextRefKey(candidate.ref)} type="button"
                            disabled={!bindingLoaded || candidate.pinned} onClick={() => pin(candidate.ref)}
                            className="w-full flex items-center gap-1.5 rounded px-1.5 py-1 text-left text-11 text-ink-300 hover:bg-ink-800 disabled:cursor-default disabled:opacity-60">
                            <Pin size={11} className="text-amber shrink-0" />
                            <span className="min-w-0 flex-1 truncate">{candidate.pinned ? '已固定：' : '固定：'}{candidate.name} · {candidate.source}</span>
                          </button>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </>
          ) : (
            <div className="rounded-lg border border-dashed border-ink-700 p-3 text-11 text-ink-500 leading-relaxed">
              {bindingStatus === 'loading'
                ? '正在读取本章绑定，读完再判断是否已绑定。'
                : binding.outlineId
                  ? (outlineError
                    ? `已记录绑定（${binding.outlineId}），但细纲列表没读出来 —— 暂时无法确认这张卡是否还在，请稍后重试。`
                    : '绑定的细纲卡已失效，请重新选择。')
                  : '尚未绑定细纲。手动选择可避免同名章节或重复章号误绑。'}
              <div className="mt-2">
                <Button variant="secondary" size="xs" onClick={() => onNavigate('chapter-outline')}>
                  <FileText size={12} className="mr-1" />前往章节细纲
                </Button>
              </div>
            </div>
          )}
        </div>
      )}

      {activeTab === 'materials' && (
        <div className="flex-1 min-h-0 overflow-y-auto p-2 space-y-3">
          <div className="relative">
            <Search size={13} className="absolute left-2 top-2 text-ink-500" />
            <input value={query} onChange={e => setQuery(e.target.value)} placeholder="搜索角色、设定、伏笔等资料"
              className="w-full rounded border border-ink-700 bg-ink-900 pl-7 pr-2 py-1.5 text-11 text-ink-100 outline-none focus:border-amber/50" />
          </div>
          {query.trim() && (catalogLoaded ? results.length ? results.map(item => (
            <button key={chapterContextRefKey(item.ref)} type="button" disabled={!bindingLoaded} onClick={() => pin(item.ref)}
              className="w-full text-left rounded-lg px-2 py-1.5 hover:bg-ink-800 flex items-center gap-2">
              <Pin size={12} className="text-amber shrink-0" />
              <span className="min-w-0 flex-1"><span className="block truncate text-11 text-ink-100">{item.name}</span><span className="block truncate text-11 text-ink-500">{item.source}{item.value ? ` · ${item.value}` : ''}</span></span>
              <span className="text-11 text-amber">固定</span>
            </button>
          )) : <p className="px-2 py-1 text-11 text-ink-500">{catalogError ? '资料目录读取失败，暂时无法搜索；可稍后重新打开本章资料。' : '没有找到可固定的资料。'}</p> : <p className="px-2 py-1 text-11 text-ink-500">正在读取资料…</p>)}
          <div>
            <div className="px-1 py-1 text-11 text-ink-500">固定资料 · {pinned.length}</div>
            {pinned.length === 0 ? <p className="px-2 py-2 text-11 text-ink-500">暂时没有固定资料。固定只方便本章查看，不会自动加入 AI 续写请求；导出 WCP 网页资料包时会自动带入。</p> : pinned.map(({ ref, item, unavailable }) => (
              <div key={chapterContextRefKey(ref)} className="rounded-lg px-2 py-1.5 hover:bg-ink-800 flex items-start gap-2">
                <Users size={12} className="text-amber mt-0.5 shrink-0" />
                <button type="button" disabled={!item} onClick={() => onOpenRecord(ref)} className="text-left min-w-0 flex-1 disabled:cursor-default">
                  <span className="block truncate text-11 text-ink-100">{item?.name ?? ref.id}</span>
                  <span className="block text-11 text-ink-500">{item ? `${item.source}${item.value ? ` · ${item.value}` : ''}` : unavailable}</span>
                </button>
                <button type="button" disabled={!bindingLoaded} onClick={() => unpin(ref)} className="text-ink-500 hover:text-danger p-0.5 disabled:opacity-40" title="移除固定资料"><PinOff size={12} /></button>
              </div>
            ))}
          </div>
        </div>
      )}

      {activeTab === 'quotes' && (
        <div className="flex-1 overflow-y-auto p-2">
          <RefHighlightControlsBar
            caseSensitive={refControls.caseSensitive}
            onToggleCase={() => refControls.setCaseSensitive(!refControls.caseSensitive)}
            colorMode={refControls.colorMode}
            onToggleColorMode={() => refControls.setColorMode(refControls.colorMode === 'category' ? 'off' : 'category')}
            ignoreList={refControls.ignoreList}
            onRemoveIgnore={w => void refControls.removeIgnore(w)}
          />
          <p className="px-1 pb-2 text-11 text-ink-500">正文命中已登记的资料名称；“正文提及”只表示文本命中，不代表作者指定了出场安排。</p>
          {referenced.length === 0 ? <p className="p-3 text-11 text-ink-500">当前正文没有命中已登记的角色或世界设定。</p> : referenced.map((item, index) => {
            const quote = locateBodyQuote(item.name, bodyText)
            return <div key={`${chapterContextRefKey(item.ref)}|${item.name}|${index}`}
              className="group w-full rounded-lg px-2 py-1.5 hover:bg-ink-800 flex items-start gap-1.5">
              <button type="button" onClick={() => onOpenRecord(item.ref)} className="flex-1 min-w-0 text-left flex items-start gap-2">
                <FileText size={12} className="text-amber mt-0.5 shrink-0" />
                <span className="min-w-0 flex-1"><span className="block truncate text-11 text-ink-100">{item.name}{item.aliasOf ? `（${item.aliasOf}的别称）` : ''}</span>
                  <span className="block text-11 text-ink-500">正文提及 · {tabLabel(item.tabId)}{quote.located ? ` · 第 ${quote.paragraphIndex + 1} 段` : ''}</span></span>
              </button>
              <RefItemColorAndIgnore
                name={item.name}
                currentColor={refControls.customColors[item.name]}
                onSetColor={cid => void refControls.setColorForName(item.name, cid)}
                onIgnore={() => void refControls.addIgnore(item.name)}
              />
            </div>
          })}
        </div>
      )}

      {activeTab === 'notes' && notesCtrl && (
        <ChapterNotesPane
          projectId={projectId}
          chapterId={chapterId}
          chapterNo={chapterNo}
          chapterTitle={chapterTitle}
          bodyText={bodyText}
          status={notesCtrl.status}
          error={notesCtrl.error}
          notes={notesCtrl.notes}
          onRetry={notesCtrl.retry}
          onAddNote={notesCtrl.addNote}
          onToggleResolved={notesCtrl.toggleResolved}
          onReanchor={notesCtrl.reanchor}
          onDelete={notesCtrl.remove}
          onLocateOffset={(offset, length) => onLocateOffset?.(offset, length)}
          getSelectionRange={() => getSelectionRange?.() ?? null}
        />
      )}

      {activeTab === 'scratchpad' && scratchpadCtrl && (
        <ChapterScratchpadPane
          status={scratchpadCtrl.status}
          error={scratchpadCtrl.error}
          clips={scratchpadCtrl.clips}
          onRetry={scratchpadCtrl.retry}
          onAddClip={scratchpadCtrl.addClip}
          onInsertAtCaret={text => onInsertAtCaret?.(text)}
          onDeleteClip={scratchpadCtrl.removeClip}
        />
      )}

      <footer className="px-3 py-2 border-t border-ink-700 text-11 text-ink-500 leading-relaxed shrink-0">
        跟随当前章：切换章节会换成那一章自己的绑定与固定项，正文草稿与光标留在编辑区。
        <span className="mt-1 block">固定只方便本章查看；续写是否带入固定资料，仍按「颉文姬 · 编辑 → 续写 → 给 AI 的资料」里你勾选的来源，不因打开这个抽屉而改变；导出 WCP 网页资料包时会自动带入这些固定资料。</span>
        {!docked && <span className="mt-1 block text-ink-600">窄窗口下抽屉浮在正文右侧，按 Esc 或右上角 × 收起，快捷键与工具栏都仍可用。</span>}
      </footer>
      <Modal
        open={batchOpen}
        onClose={() => !batchBusy && setBatchOpen(false)}
        title="按章号批量补绑细纲（预览确认）"
        width="lg"
        footer={(
          <div className="flex items-center justify-end gap-2">
            <Button variant="secondary" disabled={batchBusy} onClick={() => setBatchOpen(false)}>取消</Button>
            <Button
              variant="primary"
              disabled={batchBusy || batchRows.filter(r => r.status === 'ready').length === 0}
              onClick={() => void applyBatchBindings()}
            >
              {batchBusy ? '处理中…' : `确认批量绑定（${batchRows.filter(r => r.status === 'ready').length} 章）`}
            </Button>
          </div>
        )}
      >
        <div className="space-y-2 text-11">
          <p className="text-ink-400 leading-relaxed">
            仅对「未绑定」且「恰好存在唯一一张同章号细纲卡」的章节执行补绑；已绑定、重号冲突或无匹配项不会改动。
          </p>
          <div className="max-h-72 overflow-y-auto border border-ink-700 rounded-lg divide-y divide-ink-700/60">
            {batchRows.map(row => (
              <div key={row.chapterId} className="flex items-center justify-between gap-2 px-3 py-1.5">
                <span className="truncate text-ink-200">第{row.chapterNo}章 {row.chapterTitle}</span>
                {row.status === 'ready' && <span className="text-success shrink-0">→ {row.outlineName}</span>}
                {row.status === 'already-bound' && <span className="text-ink-500 shrink-0">已绑定：{row.outlineName}</span>}
                {row.status === 'ambiguous' && <span className="text-amber shrink-0">重号冲突（{row.candidateNames?.length ?? 0} 张），需人工选择</span>}
                {row.status === 'unmatched' && <span className="text-ink-500 shrink-0">未找到同章号细纲</span>}
              </div>
            ))}
            {batchRows.length === 0 && !batchBusy && (
              <div className="px-3 py-4 text-center text-ink-500">暂无章节可分析</div>
            )}
          </div>
        </div>
      </Modal>
    </EditorSidePane>
  )
}
