import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { AlertTriangle, BookOpen, ChevronDown, ChevronRight, Compass, FileText, History, TrendingUp, X } from 'lucide-react'
import Panel from '@/components/common/Panel'
import { Button } from '@/components/common/Button'
import HelpPopover from '@/components/common/HelpPopover'
import type { CardRecord, Chapter, TableRow, Volume } from '@/lib/types'
import type { VisCtx } from '@/lib/schema'
import { tabVisible, getTab } from '@/lib/schema'
import { readSetPref, readStringPref, writeSetPref, writeStringPref } from '@/lib/settings/uiPrefs'
import { showToast } from '@/components/dialogs/dialogs'
import { humanAgo } from '@/lib/outline/chapterAudit'
import { chapterStatusMismatch, chapterHasContent } from '@/lib/app/chapterBoardView'
import { describeChapterContext, type ChapterContextBrief } from '@/lib/app/chapterBoardContext'
import ChapterSetsPanel from '@/components/app/ChapterSetsPanel'
import { flattenAll } from '@/lib/outline/chapterSeq'
import * as db from '@/lib/db'
import {
  mergeFeaturesForUpgrade, needsProgressiveUnlock, recommendUpgrades, upgradeDismissKey,
} from '@/lib/app/projectPresets'
import {
  loadBoardState, saveBoardState, limitCovering, locateBoardAnchor,
  BOARD_STATUSES, type BoardStatus, type BoardView, type ChapterBoardState,
} from '@/lib/app/chapterBoardState'

interface Props {
  projectId: string
  chapters: Chapter[]
  chapterOutlines: CardRecord[]
  volumes: Volume[]
  ideas: TableRow[]
  foreshadows: TableRow[]
  ctx: VisCtx
  chapterContexts?: Record<string, ChapterContextBrief>
  onNavigate: (id: string, chapterId?: string) => void
  onExport: () => void | Promise<void>
  onModulesEnabled?: () => void
  summary?: ReactNode
  goals?: ReactNode
}

const finished = new Set<Chapter['status']>(['完稿', '已发布'])

function scrollParentOf(el: HTMLElement | null): HTMLElement | null {
  let node = el?.parentElement ?? null
  while (node) {
    const overflowY = getComputedStyle(node).overflowY
    if (overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay') return node
    node = node.parentElement
  }
  return null
}

interface BoardRestorePlan {
  scrollTop: number
  anchor: ReturnType<typeof locateBoardAnchor> | null
  anchorTitle: string
  limitBump: number | null
}

type WorkPanel = 'sets' | 'guide' | 'board'

export default function WritingWorkflow({ projectId, chapters, chapterOutlines, volumes, ideas, foreshadows, ctx, chapterContexts = {}, onNavigate, onExport, onModulesEnabled, summary, goals }: Props) {
  const [upgradeDismissed, setUpgradeDismissed] = useState(() => readStringPref(upgradeDismissKey(projectId)) === '1')
  const upgradeCandidates = useMemo(() => {
    if (!needsProgressiveUnlock(ctx) || upgradeDismissed) return []
    const words = chapters.reduce((sum, chapter) => sum + (Number(chapter.wordCount) || 0), 0)
    return recommendUpgrades(ctx.features, { words, chapters: chapters.length })
  }, [ctx, chapters, upgradeDismissed])
  const [ignored, setIgnored] = useState<Set<string>>(() => new Set(readSetPref(`writing-next-ignored:${projectId}`) ?? []))
  const [snoozed, setSnoozed] = useState<Record<string, number>>(() => {
    try {
      const value: unknown = JSON.parse(readStringPref(`writing-next-snoozed:${projectId}`) || '{}')
      return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, number> : {}
    } catch { return {} }
  })

  const [initial] = useState(() => {
    const outlineTab = getTab('chapter-outline')
    return loadBoardState(projectId, {
      volumeIds: volumes.map(v => v.id),
      outlinesAvailable: !!outlineTab && tabVisible(outlineTab.id, ctx),
    })
  })
  const [openPanel, setOpenPanel] = useState<WorkPanel | null>(initial.state.open ? 'board' : null)
  const boardOpen = openPanel === 'board'
  const setsOpen = openPanel === 'sets'
  const togglePanel = (panel: WorkPanel) => setOpenPanel(current => (current === panel ? null : panel))
  const [boardView, setBoardView] = useState<BoardView>(initial.state.view)
  const [chapterLimit, setChapterLimit] = useState(initial.state.chapterLimit)
  const [outlineLimit, setOutlineLimit] = useState(initial.state.outlineLimit)
  const [query, setQuery] = useState(initial.state.query)
  const [status, setStatus] = useState<BoardStatus>(initial.state.status)
  const [volumeId, setVolumeId] = useState(initial.state.volumeId)
  const [restoreNotices, setRestoreNotices] = useState<string[]>(initial.notices)
  const [anchorNotice, setAnchorNotice] = useState<string | null>(null)
  const anchorRef = useRef<string | null>(initial.state.anchorId)
  const scrollTopRef = useRef(initial.state.scrollTop)
  const rootRef = useRef<HTMLDivElement>(null)
  const scrollElRef = useRef<HTMLElement | null>(null)
  const restorePlanRef = useRef<BoardRestorePlan | null>(null)
  const boardStateRef = useRef<ChapterBoardState>(initial.state)

  const visible = (id: string) => {
    const tab = getTab(id)
    return !tab || tabVisible(tab.id, ctx)
  }
  const outlineNames = useMemo(
    () => new Map(chapterOutlines.map(card => [card.id, card.name?.trim() || '未命名细纲'])),
    [chapterOutlines],
  )
  const { recent, recentSource } = useMemo(() => {
    const lastOpened = readStringPref(`editor-last-chapter:${projectId}`)
    const opened = chapters.find(c => c.id === lastOpened)
    return { recent: opened ?? [...chapters].sort((a, b) => b.updatedAt - a.updatedAt)[0], recentSource: opened ? '最近打开' : '最近更新' }
  }, [chapters, projectId])
  const recentVolume = volumes.find(v => v.id === recent?.volumeId)
  const recentTimestamp = recent && Number.isFinite(recent.updatedAt) && recent.updatedAt > 0 ? recent.updatedAt : null
  const unfinished = useMemo(() => [...chapters].filter(c => !finished.has(c.status)).sort((a, b) => b.updatedAt - a.updatedAt)[0], [chapters])
  const unusedIdeas = ideas.filter(r => r.data['状态'] === '未用').length
  const openForeshadows = foreshadows.filter(r => r.data['状态'] === '未回收').length
  const guideDone = (chapters.length > 0 ? 1 : 0)
    + (chapters.some(c => c.wordCount > 0) ? 1 : 0)
    + ((chapterOutlines.length > 0 || chapters.some(c => c.summary.trim())) ? 1 : 0)

  const items = [
    ...(chapters.length === 0 ? [{ key: 'create', title: '建立第一章', detail: '项目还没有章节', tab: 'editor', chapterId: undefined }] : []),
    ...(unfinished ? [{ key: `chapter:${unfinished.id}`, title: `继续「${unfinished.title || '未命名章'}」`, detail: `${unfinished.status} · ${unfinished.wordCount} 字`, tab: 'editor', chapterId: unfinished.id }] : []),
    ...(unusedIdeas > 0 && visible('ideas') ? [{ key: 'ideas', title: `查看 ${unusedIdeas} 条未用灵感`, detail: '来自灵感素材', tab: 'ideas', chapterId: undefined }] : []),
    ...(openForeshadows > 0 && visible('foreshadow') ? [{ key: 'foreshadow', title: `点检 ${openForeshadows} 条未回收伏笔`, detail: '来自伏笔追踪', tab: 'foreshadow', chapterId: undefined }] : []),
  ].filter(i => i.key !== 'create' && i.key !== `chapter:${recent?.id}` && !ignored.has(i.key) && !(snoozed[i.key] > Date.now()))

  const dismiss = (key: string) => {
    const next = new Set(ignored)
    next.add(key)
    setIgnored(next)
    writeSetPref(`writing-next-ignored:${projectId}`, next)
  }
  const postpone = (key: string) => {
    const next = { ...snoozed, [key]: Date.now() + 24 * 60 * 60 * 1000 }
    setSnoozed(next)
    writeStringPref(`writing-next-snoozed:${projectId}`, JSON.stringify(next))
  }
  const resetIgnored = () => {
    setIgnored(new Set())
    writeSetPref(`writing-next-ignored:${projectId}`, [])
    setSnoozed({})
    writeStringPref(`writing-next-snoozed:${projectId}`, '{}')
  }
  const exportBackup = async () => {
    try { await onExport(); showToast('项目备份已导出', 'success') }
    catch (e) { showToast(`导出备份失败：${e instanceof Error ? e.message : String(e)}`, 'error') }
  }
  const dismissUpgrade = () => {
    writeStringPref(upgradeDismissKey(projectId), '1')
    setUpgradeDismissed(true)
  }
  const enableUpgradeModules = async () => {
    if (!upgradeCandidates.length) return
    try {
      const project = await db.getProject(projectId)
      const features = mergeFeaturesForUpgrade(project?.features ?? ctx.features, upgradeCandidates.map(item => item.id))
      await db.updateProject({ id: projectId, projectType: 'custom', features })
      onModulesEnabled?.()
      showToast(`已开启：${upgradeCandidates.map(item => item.name).join('、')}`, 'success')
    } catch (e) {
      showToast(`开启失败：${e instanceof Error ? e.message : String(e)}`, 'error')
    }
  }

  const filtered = useMemo(() => chapters.filter(c => {
    if (volumeId !== 'all' && c.volumeId !== volumeId) return false
    if (status !== 'all' && c.status !== status) return false
    const text = `${c.title} ${c.summary}`.toLowerCase()
    return text.includes(query.trim().toLowerCase())
  }), [chapters, query, status, volumeId])
  const shown = useMemo(() => {
    const volumeOrder = new Map(volumes.map(v => [v.id, v.order]))
    return [...filtered].sort((a, b) => (volumeOrder.get(a.volumeId) ?? Number.MAX_SAFE_INTEGER) - (volumeOrder.get(b.volumeId) ?? Number.MAX_SAFE_INTEGER) || a.order - b.order)
      .slice(0, chapterLimit)
  }, [filtered, volumes, chapterLimit])
  const groups = useMemo(() => {
    const sortedVolumes = [...volumes].sort((a, b) => a.order - b.order)
    return sortedVolumes.map(v => ({ volume: v, chapters: shown.filter(c => c.volumeId === v.id) }))
      .filter(g => g.chapters.length > 0)
  }, [shown, volumes])
  const mismatchCount = useMemo(
    () => groups.reduce((n, g) => n + g.chapters.filter(c => chapterStatusMismatch(c)).length, 0),
    [groups],
  )
  const hasFilter = query.trim() !== '' || status !== 'all' || volumeId !== 'all'
  const clearFilters = () => { setQuery(''); setStatus('all'); setVolumeId('all') }

  if (restorePlanRef.current === null) {
    const st = initial.state
    const ids = filtered.map(c => c.id)
    const existingIds = chapters.map(c => c.id)
    const at = st.anchorId ? ids.indexOf(st.anchorId) : -1
    restorePlanRef.current = {
      scrollTop: st.scrollTop,
      anchor: st.anchorId ? locateBoardAnchor(st.anchorId, ids, existingIds) : null,
      anchorTitle: chapters.find(c => c.id === st.anchorId)?.title || '未命名章',
      limitBump: at >= 0 && at >= st.chapterLimit ? limitCovering(at, st.chapterLimit) : null,
    }
  }

  useEffect(() => {
    const el = scrollParentOf(rootRef.current)
    scrollElRef.current = el
    if (!el) return
    const onScroll = () => { scrollTopRef.current = el.scrollTop }
    el.addEventListener('scroll', onScroll, { passive: true })
    return () => el.removeEventListener('scroll', onScroll)
  }, [])

  useEffect(() => {
    const plan = restorePlanRef.current
    if (!initial.state.open || !plan) return
    if (plan.limitBump) setChapterLimit(prev => Math.max(prev, plan.limitBump as number))
    if (plan.anchor === 'missing') setAnchorNotice(`上次进入的「${plan.anchorTitle}」已不在项目中（可能被删到回收站）；筛选条件已保留。`)
    else if (plan.anchor === 'filtered-out') setAnchorNotice(`上次进入的「${plan.anchorTitle}」不在当前筛选结果里；筛选条件已保留，可清除筛选后再找。`)
    let inner = 0
    const outer = requestAnimationFrame(() => {
      inner = requestAnimationFrame(() => {
        const el = scrollElRef.current
        if (el) el.scrollTop = plan.scrollTop
      })
    })
    return () => { cancelAnimationFrame(outer); if (inner) cancelAnimationFrame(inner) }
  }, [initial])

  boardStateRef.current = {
    version: 1,
    open: boardOpen,
    view: boardView,
    query,
    status,
    volumeId,
    chapterLimit,
    outlineLimit,
    scrollTop: scrollTopRef.current,
    anchorId: anchorRef.current,
    savedAt: initial.state.savedAt,
  }
  useEffect(() => {
    const timer = setTimeout(() => {
      saveBoardState(projectId, { ...boardStateRef.current, scrollTop: scrollTopRef.current, anchorId: anchorRef.current })
    }, 400)
    return () => clearTimeout(timer)
  }, [projectId, boardOpen, boardView, query, status, volumeId, chapterLimit, outlineLimit])
  useEffect(() => () => {
    saveBoardState(projectId, { ...boardStateRef.current, scrollTop: scrollTopRef.current, anchorId: anchorRef.current })
  }, [projectId])

  const openChapterFromBoard = (id: string) => {
    anchorRef.current = id
    saveBoardState(projectId, { ...boardStateRef.current, scrollTop: scrollTopRef.current, anchorId: id })
    setAnchorNotice(null)
    onNavigate('editor', id)
  }

  return (
    <div ref={rootRef} className="space-y-3 mb-3">
      {/* Layer 1：紧凑「继续创作」行动条 */}
      <Panel className="border-amber/25 !px-4 !py-3" aria-labelledby="continue-writing-title" data-continue-writing>
        <div className="flex flex-wrap items-center gap-2 mb-3">
          <h2 id="continue-writing-title" className="text-14 font-semibold text-content-primary flex items-center gap-1.5 shrink-0">
            <Compass size={15} className="text-amber" /> 继续创作
          </h2>
          <HelpPopover title="「继续创作」按什么排" width="23rem" size={12}>
            <div className="space-y-1.5 text-11 leading-relaxed">
              <p>这里不是"最近改过的章节列表"，而是<b>按你上次停下的位置</b>给下一步建议：接着写哪一章、哪份细纲还没落成正文、哪些候选还等你审。</p>
              <p>下面的「接下来可以处理」是按<b>未完成的动作</b>排的，不是按时间 —— 所以它可能包含很久以前留着的候选；点进去处理掉，它就从这里消失。</p>
              <p>换项目后这块会重算，不会沿用上一个项目的进度。</p>
            </div>
          </HelpPopover>
          <Button variant="primary" solid size="sm" onClick={() => onNavigate('editor', recent?.id)} aria-label={recent ? `继续写作：${recent.title || '未命名章'}` : '进入正文编辑，建立第一章'}>
            {recent ? '继续写作' : '开始建立章节'} <ChevronRight size={14} />
          </Button>
          {recent && (
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1" data-continue-target={recent.id}>
              <span className="text-11 text-content-muted">{recentSource}{recentVolume?.title ? ` · ${recentVolume.title}` : ''}</span>
              <h3 className="min-w-0 text-15 font-semibold leading-snug text-content-primary [overflow-wrap:anywhere]">{recent.title || '未命名章'}</h3>
              <span className="rounded border border-line-subtle px-1.5 py-0.5 text-10 text-content-secondary">{recent.status}</span>
              <span className="text-11 text-content-secondary ws-num">{Number.isFinite(recent.wordCount) ? `${recent.wordCount.toLocaleString()} 字` : '字数待统计'}</span>
              <time className="text-11 text-content-muted" dateTime={recentTimestamp ? new Date(recentTimestamp).toISOString() : undefined} title={recentTimestamp ? new Date(recentTimestamp).toLocaleString() : undefined}>
                {recentTimestamp ? `更新于 ${humanAgo(recentTimestamp)}` : '更新时间未知'}
              </time>
            </div>
          )}
        </div>
        {!recent && (
          <div className="mb-2 text-12 leading-relaxed text-content-secondary">
            <span className="font-medium text-content-primary">项目还没有章节</span>
            <span className="ml-2">进入正文编辑器，新建或导入章节；之后可以在这里接着上次的创作。</span>
          </div>
        )}
        {items.length > 0 ? (
          <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-ink-700/50">
            <span className="text-11 font-medium text-content-secondary mr-0.5 shrink-0">接下来可以处理</span>
            {items.slice(0, 3).map(item => (
              <div key={item.key} className="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-ink-700/75 bg-ink-800/55 py-1 pl-2 pr-1 hover:border-ink-600 transition-colors">
                <Button variant="bare" className="min-w-0 !justify-start text-left text-11 text-ink-200 hover:text-amber" onClick={() => onNavigate(item.tab, item.chapterId)}>
                  <span className="truncate">{item.title}</span>
                  <span className="hidden sm:inline shrink-0 text-10 text-content-muted">· {item.detail}</span>
                </Button>
                <Button variant="secondary" size="xs" onClick={() => postpone(item.key)} aria-label={`稍后处理：${item.title}`} title="24 小时后再显示">稍后</Button>
                <Button variant="secondary" size="xs" onClick={() => dismiss(item.key)} aria-label={`忽略建议：${item.title}`} title="仅在本机隐藏这条建议">忽略</Button>
              </div>
            ))}
            {(ignored.size > 0 || Object.keys(snoozed).length > 0) && (
              <Button variant="bare" className="text-11 text-ink-500 hover:text-amber" onClick={resetIgnored}>恢复隐藏</Button>
            )}
          </div>
        ) : (ignored.size > 0 || Object.keys(snoozed).length > 0) ? (
          <div className="pt-1.5 border-t border-ink-700/50 text-11 text-ink-500">
            暂无待处理建议。<Button variant="bare" className="ml-2 text-amber" onClick={resetIgnored}>恢复隐藏建议</Button>
          </div>
        ) : null}
      </Panel>

      {/* Layer 2：等高双核驾驶舱（桌面 lg+ 并排等高；平板/窄屏自然堆叠） */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 items-stretch">
        <div className="min-w-0 lg:col-span-7 flex flex-col">{summary}</div>
        <Panel className="min-w-0 lg:col-span-5 !p-4 flex flex-col h-full">
          <h2 className="text-13 font-semibold text-ink-100 mb-2.5 flex items-center gap-1.5">
            <TrendingUp size={14} className="text-amber" /> 写作目标与完稿预估
            <HelpPopover title="写作目标与完稿预估" width="21rem">
              {'设定每日目标字数 / 单章目标字数 / 全书目标字数 / 完稿截止日（自动保存），系统会：\n\n· 实时显示当前总字数、近 7 日日均、距目标差额；\n· 按「剩余字数 ÷ 近 7 日日均」预估所需天数；\n· 可展开「近 14 天燃尽图」查看目标 vs 实际曲线。\n\n日均取自「写作进度 / 自动码字记录」近 7 天，没有产量记录时无法预估。'}
            </HelpPopover>
          </h2>
          {goals}
        </Panel>
      </div>

      {upgradeCandidates.length > 0 && (
        <Panel className="border-amber/25 !px-4 !py-3">
          <div className="flex flex-wrap items-center gap-2">
            <div className="min-w-0 flex-1">
              <h2 className="text-13 font-semibold text-content-primary">写到一定规模了，要不要补上这些模块？</h2>
              <p className="mt-0.5 text-11 leading-relaxed text-content-muted">
                {upgradeCandidates.map(item => `${item.name}：${item.reason}`).join(' ')}
                <span className="ml-1">只会在现有功能上增量开启，不会关掉已勾选的模块。</span>
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <Button variant="secondary" size="sm" onClick={dismissUpgrade}>暂不提示</Button>
              <Button variant="primary" solid size="sm" onClick={() => void enableUpgradeModules()}>一键启用</Button>
            </div>
          </div>
        </Panel>
      )}

      {/* Layer 3：统一分段停靠栏（章节收藏集 / 项目起步清单 / 章节规划板） */}
      <Panel className="!p-3">
        <div role="group" aria-label="规划与资料（点开查看）" className="grid grid-cols-1 sm:grid-cols-3 gap-2">
          <Button variant="toggle" size="sm" selected={setsOpen} aria-expanded={setsOpen} aria-controls="work-panel-sets"
            className="w-full flex items-center !justify-start text-left" onClick={() => togglePanel('sets')}>
            <span className="text-12 font-semibold text-ink-100 flex items-center gap-1.5"><BookOpen size={13} className="text-amber shrink-0" /> 章节收藏集 {setsOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}</span>
          </Button>
          <Button variant="toggle" size="sm" selected={openPanel === 'guide'} aria-expanded={openPanel === 'guide'} aria-controls="work-panel-guide"
            className="w-full flex items-center !justify-start text-left" onClick={() => togglePanel('guide')}>
            <span className="text-12 font-semibold text-ink-100 flex items-center gap-1.5"><Compass size={13} className="text-amber shrink-0" /> 项目起步清单 <span className="text-10 font-normal text-ink-400 rounded bg-ink-800/80 px-1.5 py-0.5 ws-num">{guideDone}/3</span>{openPanel === 'guide' ? <ChevronDown size={13} /> : <ChevronRight size={13} />}</span>
          </Button>
          <Button variant="toggle" size="sm" selected={boardOpen} aria-expanded={boardOpen} aria-controls="work-panel-board"
            className="w-full flex items-center !justify-start text-left" onClick={() => togglePanel('board')}>
            <span className="text-12 font-semibold text-ink-100 flex items-center gap-1.5 min-w-0"><FileText size={13} className="text-amber shrink-0" /> 章节规划板 <span className="text-10 font-normal text-ink-400 truncate">{boardView === 'outlines' && visible('chapter-outline') ? `${chapterOutlines.length} 张细纲卡` : `${chapters.length} 章`} · 只读视图</span>{boardOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}</span>
          </Button>
        </div>

        {setsOpen && <div id="work-panel-sets" className="mt-3 h-96 border border-ink-700 rounded-lg overflow-hidden">
          <ChapterSetsPanel key={projectId} projectId={projectId} chapters={flattenAll(volumes, chapters)} onNavigate={openChapterFromBoard} />
        </div>}

        {openPanel === 'guide' && <div id="work-panel-guide" className="mt-3 grid grid-cols-2 md:grid-cols-4 gap-2 text-11">
          <Button variant="bare" className="rounded-lg border border-ink-700 bg-ink-800/40 p-2 text-left hover:border-amber/40" onClick={() => onNavigate('editor')}>{chapters.length ? '✓' : '○'} 建卷与建章</Button>
          <Button variant="bare" className="rounded-lg border border-ink-700 bg-ink-800/40 p-2 text-left hover:border-amber/40" onClick={() => onNavigate('editor', recent?.id)}>{chapters.some(c => c.wordCount > 0) ? '✓' : '○'} 写入正文</Button>
          <Button variant="bare" className="rounded-lg border border-ink-700 bg-ink-800/40 p-2 text-left hover:border-amber/40" onClick={() => setOpenPanel('board')}>{chapterOutlines.length || chapters.some(c => c.summary.trim()) ? '✓' : '○'} 查看章节规划</Button>
          <Button variant="bare" className="rounded-lg border border-ink-700 bg-ink-800/40 p-2 text-left hover:border-amber/40" onClick={() => void exportBackup()}>↗ 导出项目备份</Button>
        </div>}

        {boardOpen && <div id="work-panel-board" className="mt-3 pt-3 border-t border-ink-700/60">
          {(restoreNotices.length > 0 || anchorNotice) && <div role="status" className="mb-3 space-y-1 rounded-lg border border-amber/30 bg-amber/5 px-3 py-2 text-11 text-amber">
            {anchorNotice && <div className="flex items-start gap-2">
              <span className="min-w-0 flex-1">{anchorNotice}</span>
              <Button variant="secondary" size="xs" aria-label="关闭提示" onClick={() => setAnchorNotice(null)}><X size={12} /></Button>
            </div>}
            {restoreNotices.map((notice, index) => <div key={`${notice}-${index}`} className="flex items-start gap-2">
              <span className="min-w-0 flex-1">{notice}</span>
              {index === restoreNotices.length - 1 && <Button variant="secondary" size="xs" aria-label="关闭提示" onClick={() => setRestoreNotices([])}><X size={12} /></Button>}
            </div>)}
          </div>}
          {visible('chapter-outline') && <div role="group" aria-label="章节规划板视图" className="mb-3 flex flex-wrap gap-2">
            <Button variant="toggle" size="sm" selected={boardView === 'chapters'} aria-pressed={boardView === 'chapters'} onClick={() => setBoardView('chapters')}>正文章节摘要（{chapters.length}）</Button>
            <Button variant="toggle" size="sm" selected={boardView === 'outlines'} aria-pressed={boardView === 'outlines'} onClick={() => setBoardView('outlines')}>章节细纲卡（{chapterOutlines.length}）</Button>
          </div>}
          <div className="mb-3 flex flex-wrap items-center gap-2 text-11 text-ink-500">
            <span>相关规划资料：</span>
            {(['chapter-master', 'timeline', 'foreshadow', 'hookpoints'] as const).filter(visible).map(id =>
              <Button key={id} variant="bare" className="rounded border border-ink-700 px-2 py-1 text-ink-300 hover:text-amber" onClick={() => onNavigate(id)}>
                {({ 'chapter-master': '章节总表', timeline: '时间脉络', foreshadow: '伏笔追踪', hookpoints: '爽点节奏' })[id]}
              </Button>)}
          </div>
          {(boardView === 'chapters' || !visible('chapter-outline')) ? <>
          <div className="flex flex-wrap gap-2 mb-3">
            <input value={query} onChange={e => setQuery(e.target.value)} aria-label="搜索章节标题或摘要" placeholder="搜索标题或摘要" className="min-w-40 flex-1 rounded-lg border border-ink-700 bg-ink-900 px-3 py-1.5 text-12 text-ink-100" />
            <select value={volumeId} onChange={e => setVolumeId(e.target.value)} aria-label="筛选分卷" className="rounded-lg border border-ink-700 bg-ink-900 px-2 py-1.5 text-12"><option value="all">全部分卷</option>{volumes.map(v => <option key={v.id} value={v.id}>{v.title}</option>)}</select>
            <select value={status} onChange={e => setStatus(e.target.value as BoardStatus)} aria-label="筛选章节状态" className="rounded-lg border border-ink-700 bg-ink-900 px-2 py-1.5 text-12"><option value="all">全部状态</option>{BOARD_STATUSES.map(s => <option key={s} value={s}>{s}</option>)}</select>
            {hasFilter && <Button variant="secondary" size="sm" onClick={clearFilters} title="清除分卷、状态与关键词筛选">清除筛选</Button>}
          </div>
          <p className="mb-2 text-11 text-ink-500">点击卡片直达对应章节编辑（细纲绑定取自「本章资料」，不按名称匹配）</p>
          {mismatchCount > 0 && <p className="mb-3 flex items-center gap-1 text-11 text-amber">
            <AlertTriangle size={11} className="shrink-0" /> 本页已显示的章节里有 {mismatchCount} 章的状态与正文对不上（仅提示，不会自动修改）
          </p>}
          {groups.length === 0 ? <div className="flex flex-col items-center gap-2 py-6 text-center text-12 text-ink-500">
            <span>{chapters.length ? (hasFilter ? `没有符合当前筛选的章节（共 ${chapters.length} 章）` : '没有符合条件的章节') : '还没有章节，先去正文编辑器建立第一章'}</span>
            {chapters.length > 0 && hasFilter && <Button variant="secondary" size="sm" onClick={clearFilters}>清除筛选，查看全部章节</Button>}
          </div> : groups.map(group => <section key={group.volume.id} className="mb-4">
            <h3 className="mb-2 text-12 text-ink-300">{group.volume.title} · {group.chapters.length} 章</h3>
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2">{group.chapters.map(c => {
              const mismatch = chapterStatusMismatch(c)
              const contextLine = visible('chapter-outline') ? describeChapterContext(chapterContexts[c.id], outlineNames) : null
              return <Button key={c.id} variant="bare" data-board-card={c.id} className="min-w-0 rounded-lg border border-ink-700/75 bg-ink-800/45 p-3 text-left hover:border-amber/40 ws-control" onClick={() => openChapterFromBoard(c.id)}>
                <span className="flex justify-between gap-2 text-12 text-ink-100"><span className="truncate">{c.title || '未命名章'}</span><span className="shrink-0 text-amber">{c.status}</span></span>
                <span className="mt-1 block text-11 text-ink-400 line-clamp-2">{c.summary.trim() || '暂无章节摘要'}</span>
                <span className="mt-2 flex items-center gap-1 text-10 text-ink-500"><History size={10} /> {c.wordCount} 字 · {chapterHasContent(c) ? '已有正文' : '尚无正文'} · 更新于 {humanAgo(c.updatedAt)}</span>
                {contextLine && <span
                  className={`mt-1 flex items-center gap-1 text-10 ${contextLine.kind === 'stale' ? 'text-amber' : contextLine.kind === 'unbound' ? 'text-ink-600' : 'text-ink-400'}`}
                  title={contextLine.title}
                ><BookOpen size={10} className="shrink-0" /> {contextLine.text}</span>}
                {mismatch && <span className="mt-1 flex items-center gap-1 text-10 text-amber"><AlertTriangle size={10} className="shrink-0" /> {mismatch}</span>}
              </Button>
            })}</div>
          </section>)}
          {shown.length < filtered.length && <Button variant="secondary" onClick={() => setChapterLimit(n => n + 60)} className="w-full">继续显示章节（{shown.length}/{filtered.length}）</Button>}
          </> : <section>
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-12 text-ink-200">章节细纲卡 · {chapterOutlines.length} 张</h3>
              <Button variant="bare" className="text-11 text-amber" onClick={() => onNavigate('chapter-outline')}>打开章节细纲 <ChevronRight size={12} /></Button>
            </div>
            <p className="mb-3 text-11 text-ink-500">章节细纲卡与正文章节目前没有稳定的关联编号，分别展示以免错配。</p>
            {chapterOutlines.length === 0 ? <p className="text-11 text-ink-500">尚无章节细纲卡</p> : <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2">
              {chapterOutlines.slice(0, outlineLimit).map(card => {
                const lines = Object.entries(card.data ?? {}).filter(([key, value]) =>
                  (key.includes('本章一句话事件') || key.includes('本章功能') || key.includes('场景')) && typeof value === 'string' && value.trim())
                  .map(([, value]) => value.trim())
                return <div key={card.id} className="min-w-0 rounded-lg border border-ink-700 bg-ink-800/50 p-3 text-left">
                  <span className="block truncate text-12 text-ink-100">{card.name || '未命名细纲'}</span>
                  <span className="mt-1 block text-11 text-ink-400 line-clamp-3">{lines.join(' · ') || '尚未填写事件、功能或场景'}</span>
                </div>
              })}
            </div>}
            {chapterOutlines.length > outlineLimit && <Button variant="secondary" className="mt-2 w-full" onClick={() => setOutlineLimit(n => n + 60)}>继续显示细纲（{Math.min(outlineLimit, chapterOutlines.length)}/{chapterOutlines.length}）</Button>}
          </section>}
        </div>}
      </Panel>
    </div>
  )
}
