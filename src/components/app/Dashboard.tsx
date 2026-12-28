import Panel from '@/components/common/Panel'
import { useEffect, useState, useCallback, useMemo } from 'react'
import { writerBudgetFor } from '@/lib/ai/aiWriterBudget'
import { realVolumes } from '@/lib/outline/freeVolume'
import * as db from '@/lib/db'
import type { Volume, Chapter, TableRow, CardRecord } from '@/lib/types'
import {
  PenLine, BookOpen, Flame, Clock, GitBranch, Lightbulb, Sparkles,
  TrendingUp, FileText, ChevronRight, Users, Loader2, AlertCircle
} from 'lucide-react'
import HelpPopover from '@/components/common/HelpPopover'
import CollapsibleSection from '@/components/common/CollapsibleSection'
import { useMonoTheme } from '@/lib/settings/useMonoTheme'
import AIDataSourceNote from '@/components/ai/AIDataSourceNote'
import CharacterDistribution from '@/components/world/CharacterDistribution'
import WritingGoals from '@/components/creative/WritingGoals'
import { TABS, tabVisible, type VisCtx } from '@/lib/schema'
import { todayKey } from '@/lib/app/date'
import { buildWritingReview } from '@/lib/outline/writingReview'
import { useWritingReady } from '@/lib/agentHost/useWritingReady'
import { buildUiProjectContext as buildProjectContext } from '@/lib/ai/aiContextUi'
import { aiDiagnoseProject, type ProjectDiagnosis } from '@/lib/ai/aiTasks'
import { Button } from '@/components/common/Button'
import PageHeader from '@/components/common/PageHeader'
import { LoadingState } from '@/components/common/LoadingState'
import { useWordCountWithPunct } from '@/lib/editor/wordCountMode'
import { countWords } from '@/lib/editor/textStats'
// 3.4.0 · A.3：规划板卡片上的「细纲绑定 / 固定资料」只读摘要（来源：chapterContext32:<章>）
import { buildChapterContextIndex, type ChapterContextBrief } from '@/lib/app/chapterBoardContext'
// 2.9.1 · E 档：把「检查工具 → 全书结构配比」的结论接到主面板（模板来源与创意写作共用同一份会话输入）
import { hydrateCreativeSession, useCreativeSession } from '@/lib/creative/creativeSession'
import { getStoryTemplate } from '@/lib/outline/storyStructures'
import { buildChapterShares, alignBeats, PACE_MIN_CHAPTERS } from '@/lib/outline/structurePace'
import WritingWorkflow from '@/components/app/WritingWorkflow'
import QuickInspiration from '@/components/app/QuickInspiration'
import { flattenAll } from '@/lib/outline/chapterSeq'
import DashboardWritingCalendar from '@/components/app/DashboardWritingCalendar'
import DashboardWeekChart from '@/components/app/DashboardWeekChart'
import DashboardReviewPanel from '@/components/app/DashboardReviewPanel'
import WordSprintBar from '@/components/common/WordSprintBar'
import { lazyPage } from '@/components/common/LazyPage'

const ShareCardDialog = lazyPage(() => import('@/components/app/ShareCardDialog'), '打卡分享卡')
const WeeklyReportDialog = lazyPage(() => import('@/components/app/WeeklyReportDialog'), '本周周报')

interface Props {
  onNavigate: (id: string, chapterId?: string) => void
  projectId: string
  projectName: string
  onExport: () => void | Promise<void>
  refreshKey: number
  /** 3.9.0：渐进解锁启用模块后，通知 App 重读项目可见性 */
  onModulesEnabled?: () => void
  /** 项目形态：自定义项目（未启用「伏笔追踪」时）隐藏「未回收伏笔」卡与「伏笔告警」；「角色出场分布」对自定义项目同样隐藏 */
  ctx: VisCtx
}

export default function Dashboard({ onNavigate, projectId, projectName, onExport, refreshKey, onModulesEnabled, ctx }: Props) {
  /** 结构配比预警用的模板来源 —— `creativeSession.inputs.structureId` 是它的单一真源 */
  const cs = useCreativeSession()
  const [volumes, setVolumes] = useState<Volume[]>([])
  const [chapters, setChapters] = useState<Chapter[]>([])
  const [chapterOutlines, setChapterOutlines] = useState<CardRecord[]>([])
  const [foreshadows, setForeshadows] = useState<TableRow[]>([])
  const [ideas, setIdeas] = useState<TableRow[]>([])
  const [progress, setProgress] = useState<TableRow[]>([])
  const [dailyStats, setDailyStats] = useState<db.DailyStat[]>([])
  const [loaded, setLoaded] = useState(false)
  const [shareCardOpen, setShareCardOpen] = useState(false)
  const [weeklyReportOpen, setWeeklyReportOpen] = useState(false)
  const mono = useMonoTheme()
  const isLite = ctx.type !== 'full'
  // 完整项目始终展示「未回收伏笔」卡；自定义项目仅在启用了「伏笔追踪」功能时展示
  const showForeshadowCard = ctx.type === 'full' || ctx.features.includes('foreshadow')
  const hiddenTabIds = useMemo(
    () => new Set(TABS.filter(t => !tabVisible(t.id, ctx)).map(t => t.id)),
    [ctx]
  )
  // #004 字数口径开关：默认「文字」（3.6.4 起覆盖所有语言文字字符）；切到「文字＋标点」＝含所有标点（Unicode \p{P}）。
  // 🔴 落库的 `wordCount` 始终是**不含标点**的口径、不改动用户数据 —— 含标点模式只在显示层
  //    用 countWords(content, 'text-punct') 实时重算，所以开关随时可逆、历史数据不会被打脏。
  const [withPunct, setWithPunct] = useWordCountWithPunct()

  /**
   * 结构配比预警（2.9.1 · E 档打通）。
   *
   * 为什么搬到主面板：这条结论本来只在「检查工具 → 全书结构配比」里 —— 那是要作者**专门去开**的页面，
   * 而结构跑偏（如中段塌陷、开局占比过大）属于「越写越看不出来」的问题，等想起来去查时往往已写了十几万字。
   * 🔴 这里只做一件事：明显偏移（引擎口径 |Δ| > 15 个百分点）时在健康提醒里加一行；
   *    逐拍明细仍在原面板看。用的是**同一套引擎、同一个模板来源**，不另算一套。
   * ⚠️ 定义位置必须在本组件**任何 early return 之前** —— 它用了 `useMemo`，挪到下面会破 hooks 顺序。
   */
  const structureWarn = useMemo(() => {
    if (chapters.length < PACE_MIN_CHAPTERS) return null
    const tpl = getStoryTemplate(cs.inputs.structureId)
    if (!tpl) return null
    // 🔴 必须**按叙事序排序**（2026-10-08 实机抓到的真 bug，就栽在这里）：
    //    `alignBeats` 的位置轴是「按传入顺序赋 no = 1..M」—— 顺序不是叙事序，每章落进哪一拍就全错，
    //    预警要么不出现、要么指错拍。而 `db.getAllChapters()` 返回的是**卷内 order 排列**
    //    （0,1,…,9,0,1,…0），不是全局章序。实测同一项目：未排序 ⇒ 0 个拍节判 notable；排序后 ⇒ 3 个。
    //    ⚠️ `StructurePacePanel` 一直是对的（它拿数时就排过序）⇒ **只测那边永远发现不了这个问题**，
    //      这正是本轮实机验证的价值所在。
    const { shares } = buildChapterShares(
      [...chapters].sort((a, b) => a.order - b.order)
        .map(c => ({ id: c.id, title: c.title || '未命名章', words: c.wordCount || 0 }))
    )
    if (!shares.length) return null
    const off = alignBeats(tpl, shares).filter(a => a.level === 'notable')
    return off.length > 0 ? off : null
  }, [chapters, cs.inputs.structureId])

  /** 含标点字数（只在开启「文字＋标点」口径时按需从整章正文重算一次；不驻留正文） */
  const [punctTotal, setPunctTotal] = useState<number | null>(null)

  const totalWords = useMemo(
    () => (withPunct
      // 标点口径需要正文；正文只在开启时按需读一次，不常驻工作台状态（见下方 punctTotal）
      ? (punctTotal ?? chapters.reduce((s, c) => s + c.wordCount, 0))
      : chapters.reduce((s, c) => s + c.wordCount, 0)),
    [chapters, withPunct, punctTotal],
  )

  /**
   * 3.4.0 · A：读失败必须说出来。
   * 🔴 原先 `load()` 没有 catch —— 读库失败时 Promise 静默 rejected、`loaded` 永远是 false，
   *    页面就停在「加载中…」不动，作者既不知道发生了什么，也没有重试入口。
   *    这里只负责**如实呈现 + 可重试**；不清空任何已有数据，也不碰规划板的本机视图偏好。
   */
  const [loadError, setLoadError] = useState('')
  /** 3.4.0 · A.3：章节 → 细纲绑定 / 固定资料条数（只读，来自正文「本章资料」写入的项目设置） */
  const [chapterContexts, setChapterContexts] = useState<Record<string, ChapterContextBrief>>({})
  const load = useCallback(async () => {
    try {
      const [v, c, outlines, f, i, p, ds, ctxRaw] = await Promise.all([
        // 🔴 工作台只消费章节元数据（标题 / 摘要 / 状态 / 序次 / 已存字数）——
        //    读轻量摘要，避免把全书百万字正文搬进 React state；正文在开启含标点口径时按需补读。
        db.getAllVolumes(), db.getChapterSummariesFor(projectId),
        db.getCardRecords('chapter-outline'),
        db.getTableRows('foreshadow'), db.getTableRows('ideas'), db.getTableRows('progress'),
        db.getDailyStats(),
        // 一次批量读：逐章读设置会让 300 章的面板打开时打 300 次库（见 getSettingsByPrefix 注释）
        db.getSettingsByPrefix(projectId, 'chapterContext32:'),
      ])
      setVolumes(v); setChapters(c); setChapterOutlines(outlines); setForeshadows(f); setIdeas(i); setProgress(p)
      setDailyStats(ds)
      setChapterContexts(buildChapterContextIndex(c, ctxRaw))
      setLoadError('')
      setLoaded(true)
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : String(e))
    }
  }, [projectId])

  useEffect(() => { load() }, [load, refreshKey])

  // 开启「文字＋标点」口径时才补读整章正文，算完即丢（只保留总数）——
  // 这样默认工作台不会常驻全书正文，切口径也仍能拿到真实含标点字数。
  useEffect(() => {
    setPunctTotal(null)
    if (!withPunct) return
    let alive = true
    void db.getChaptersFor(projectId)
      .then(list => {
        if (!alive) return
        setPunctTotal(list.reduce((s, c) => s + countWords(c.content || '', 'text-punct'), 0))
      })
      .catch(() => { if (alive) setPunctTotal(null) })
    return () => { alive = false }
  }, [withPunct, projectId, refreshKey])

  // 模板选择的单一来源在 creativeSession（幂等，重复调用无害）——
  // 本页可能在「创意写作」从未打开过时进入，那就先 hydrate 一次。
  useEffect(() => { hydrateCreativeSession() }, [])

  // AI 健康诊断（可选增强：未配模型不调用，静态提醒照常显示）
  const { ready: writingReady, blockedHint } = useWritingReady()
  const [diag, setDiag] = useState<ProjectDiagnosis | null>(null)
  const [diagLoading, setDiagLoading] = useState(false)
  const [diagError, setDiagError] = useState<string | null>(null)

  // 渲染期统计与筛选（2026-10-04 六维审计 A5）：数据量随项目增长（章节 / 伏笔 / 灵感表），
  // 包 useMemo 免每次渲染重算（如切换字数口径、诊断弹窗状态变化引起的重渲染）。
  // 🔴 必须放在下面 `if (!loaded) return` **之前** —— hook 不能条件调用。
  const { publishedCount, doneCount, draftCount } = useMemo(() => ({
    publishedCount: chapters.filter(c => c.status === '已发布').length,
    doneCount: chapters.filter(c => c.status === '完稿' || c.status === '已发布').length,
    draftCount: chapters.filter(c => c.status === '草稿' || c.status === '修改').length,
  }), [chapters])
  const unf = useMemo(() => foreshadows.filter(r => {
    const s = Object.entries(r.data).find(([k]) => k.includes('状态'))
    return s ? s[1] === '未回收' : true
  }), [foreshadows])
  const unusedIdeas = useMemo(() => ideas.filter(r => {
    const s = Object.entries(r.data).find(([k]) => k.includes('状态'))
    return s ? s[1] === '未用' : true
  }), [ideas])

  // 按日期索引的当日字数（年度网格与「近 7 日」共用）；包 useMemo 让 yearGrid 的依赖稳定，
  // 否则每次渲染都新建 Map ⇒ 年度网格 useMemo 形同虚设（react-hooks/exhaustive-deps 告警的实质）
  const statMap = useMemo(() => new Map(dailyStats.map(s => [s.date, s.words])), [dailyStats])
  const review = useMemo(() => buildWritingReview(dailyStats), [dailyStats])
  // 近 7 天逐日自动产量（用于创作摘要内嵌 Sparkline）—— 必须在 early return 之前
  const last7Days = useMemo(() => {
    const out: { label: string; words: number }[] = []
    for (let i = 6; i >= 0; i--) {
      const d = new Date()
      d.setDate(d.getDate() - i)
      out.push({ label: `${d.getMonth() + 1}/${d.getDate()}`, words: statMap.get(todayKey(d)) ?? 0 })
    }
    return out
  }, [statMap])

  if (!loaded) {
    if (loadError) {
      return <div role="alert" className="w-full max-w-xl mx-auto mt-10 rounded-xl border border-danger/30 bg-danger/5 p-6">
        <div className="flex items-center gap-2 text-14 font-semibold text-danger"><AlertCircle size={16} /> 写作面板数据读取失败</div>
        <p className="mt-2 text-12 text-content-secondary leading-relaxed">
          章节、卷或统计有一项没能读出来，所以这里不会显示任何数字 —— 避免把读失败当成「项目是空的」。
          规划板的筛选与滚动位置仍保留在本机，下次成功读取后会自动恢复。
        </p>
        <p className="mt-1 text-11 text-content-muted [overflow-wrap:anywhere]">{loadError}</p>
        <div className="mt-3 flex items-center gap-2">
          <Button variant="secondary" size="sm" onClick={() => { setLoadError(''); void load() }}>重新读取</Button>
        </div>
      </div>
    }
    return <LoadingState />
  }

  // AI 健康诊断：读项目实际资料 + 关键统计，输出健康分 + 风险 + 下一步建议
  const runDiag = async () => {
    setDiagLoading(true); setDiagError(null); setDiag(null)
    try {
      const ctx = await buildProjectContext({ budget: await writerBudgetFor('project-diagnose') })
      const r = await aiDiagnoseProject(ctx.text, {
        chapters: chapters.length,
        words: totalWords,
        volumes: volumes.length,
        unf: unf.length,
        unusedIdeas: unusedIdeas.length,
      })
      setDiag(r)
    } catch (e) {
      setDiagError(e instanceof Error ? e.message : String(e))
    } finally {
      setDiagLoading(false)
    }
  }

  // ---- 码字日历（自动记录）----
  /**
   * 🔴 2.9.1 产量口径统一：统计卡的「近 7 日产量」改走**自动统计**（保存章节时记录的净增量），
   * 与码字日历同源即为权威口径；「写作进度」的手工登记降为参考视图（下方柱状图）。
   * 此前同一面板存在两个不同的「近 7 日」数字（一个手工、一个自动），作者无从判断该信哪个。
   */
  const autoWeekTotal = last7Days.reduce((sum, d) => sum + d.words, 0)
  const todayWords = last7Days[last7Days.length - 1]?.words ?? 0
  const sparkMax = Math.max(1, ...last7Days.map(d => Math.max(0, d.words)))

  const statCards = [
    {
      label: '累计字数',
      value: totalWords > 10000 ? `${(totalWords / 10000).toFixed(2)} 万` : `${totalWords}`,
      sub: `${chapters.length} 章 · ${realVolumes(volumes).length} 卷`,
      icon: <BookOpen size={16} />, color: 'text-amber',
      help: withPunct
        ? '正文编辑器里全部章节的字数之和。当前口径＝文字＋标点（含所有标点符号），按正文实时重算，不改动已保存的数据。'
        : '正文编辑器里全部章节的字数之和（所有语言的字母、数字逐字符计，不含标点与空格）。保存章节时自动更新，无需手工登记。',
    },
    {
      label: '完稿章节',
      value: `${doneCount}`,
      sub: `已发布 ${publishedCount} · 草稿中 ${draftCount}`,
      icon: <FileText size={16} />, color: 'text-success',
      help: '统计状态为「完稿」+「已发布」的章节数。章节状态在正文编辑器工具栏的下拉里改，会同步到章节总表。',
    },
    {
      label: '未回收伏笔',
      value: `${unf.length}`,
      sub: '按剧情计划跟进',
      icon: <GitBranch size={16} />, color: 'text-info',
      help: '来自「伏笔追踪」中状态为「未回收」的条目。数量本身不代表错误或作品健康结论，可到伏笔追踪或编辑器的闭环看板逐条点检。',
    },
    {
      label: '近 7 日产量',
      value: `${(autoWeekTotal / 10000).toFixed(2)} 万`,
      sub: `日均 ${Math.round(autoWeekTotal / 7)} 字`,
      icon: <TrendingUp size={16} />, color: 'text-amber',
      help: '来自编辑器自动记录的实际码字量（近 7 天求和，与下方「码字日历」同源）。要对照你手工登记的完成情况，看下方「近 7 日写作字数」。',
    },
  ]

  const quickLinks = [
    { id: 'editor', name: '正文编辑', icon: <PenLine size={15} /> },
    { id: 'chapter-master', name: '章节总表', icon: <FileText size={15} /> },
    { id: 'foreshadow', name: '伏笔追踪', icon: <GitBranch size={15} /> },
    { id: 'timeline', name: '时间脉络', icon: <Clock size={15} /> },
    { id: 'hookpoints', name: '爽点节奏', icon: <Flame size={15} /> },
    { id: 'ideas', name: '灵感素材', icon: <Lightbulb size={15} /> },
  ]

  const weekDeltaText = review.weekTrend === 'new' ? '前 7 日净产量为 0'
    : review.weekTrend === 'none' || review.weekDeltaPct === null ? '暂无前 7 日对比'
    : `近 7 日较前 7 日 ${review.weekDeltaPct > 0 ? '+' : ''}${review.weekDeltaPct}%`
  const weekDeltaClass = review.weekTrend === 'up' ? 'text-success' : review.weekTrend === 'down' ? 'text-danger' : review.weekTrend === 'new' ? 'text-amber' : 'text-content-muted'

  const visibleStatCards = statCards.filter(c => !(c.label === '未回收伏笔' && !showForeshadowCard))
  const creationSummary = (
    <Panel aria-label="创作摘要" data-guide="dashboard-summary" className="h-full !p-4 flex flex-col gap-2.5">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <h2 className="text-13 font-semibold text-content-primary">创作摘要</h2>
        <p className="text-12 text-content-secondary">今日 <strong className="font-semibold text-content-primary ws-num">{todayWords.toLocaleString()}</strong> 字</p>
        <p className={`text-11 ${weekDeltaClass}`}>{weekDeltaText}</p>
        {/* 字数口径切换：靠右收拢到同一标题行，节约整行高度 */}
        <div className="ml-auto flex flex-wrap items-center gap-1">
          <Button
            variant="toggle"
            size="xs"
            selected={!withPunct}
            aria-pressed={!withPunct}
            onClick={() => setWithPunct(false)}
          >文字</Button>
          <Button
            variant="toggle"
            size="xs"
            selected={withPunct}
            aria-pressed={withPunct}
            onClick={() => setWithPunct(true)}
          >文字＋标点</Button>
          <HelpPopover title="字数口径说明" width="22rem" pin>
            「文字」统计所有语言文字的字母与数字（中文、英文、日文假名、韩文、俄文等，逐字符计），不含标点与空格；「文字＋标点」在此基础上加上所有标点符号（含中英文）。切换只影响显示，不会改动已保存的数据。
          </HelpPopover>
        </div>
      </div>

      {/* 统计指标横带：单层容器 + 细线分隔，避免四张套娃小框截断标题 */}
      <div className={`grid rounded-lg border border-line-subtle/75 bg-surface-panel/80 divide-y sm:divide-y-0 sm:divide-x divide-line-subtle/60 overflow-hidden ${visibleStatCards.length === 3 ? 'grid-cols-1 sm:grid-cols-3' : 'grid-cols-2 sm:grid-cols-4'}`}>
        {visibleStatCards.map(card => (
          <div key={card.label} className="px-3 py-2.5 min-w-0">
            <div className={`flex items-center gap-1 ${card.color}`}>
              {card.icon}
              <span className="text-12 text-content-secondary whitespace-nowrap">{card.label}</span>
              <HelpPopover title={card.label} width="18rem" size={11}>
                {card.help}
              </HelpPopover>
            </div>
            <div className="mt-1 text-[20px] leading-tight font-semibold text-content-primary tracking-tight ws-num truncate">{card.value}</div>
            <div className="mt-0.5 text-11 text-content-muted truncate">{card.sub}</div>
          </div>
        ))}
      </div>

      {/* 近 7 日净增自适应走势图：去多余套框，以细底线承载节奏对比 */}
      <div className="flex flex-1 min-h-[3.5rem] flex-col gap-1.5 pt-1">
        <div className="flex items-center justify-between gap-2 text-11 text-ink-400 shrink-0">
          <span>近 7 日走势</span>
          <span className="text-ink-500 ws-num">
            峰值 {sparkMax > 1 || last7Days.some(d => d.words > 0) ? Math.max(0, ...last7Days.map(d => d.words)).toLocaleString() : '0'} 字
          </span>
        </div>
        <div className="flex flex-1 min-h-8 items-end gap-2 min-w-0 border-b border-ink-700/60" role="img" aria-label={`近7日产量：${last7Days.map(d => `${d.label} ${d.words}字`).join('，')}`}>
          {last7Days.map(d => {
            const pct = d.words > 0 ? Math.max(12, Math.round((d.words / sparkMax) * 100)) : 4
            return (
              <div key={d.label} className="flex-1 flex flex-col items-center justify-end h-full min-w-0" title={`${d.label}：${d.words.toLocaleString()} 字`}>
                <div
                  className="w-full max-w-[2.75rem] rounded-t transition-[height,background-color] duration-300"
                  style={{
                    height: `${pct}%`,
                    background: d.words > 0
                      ? (mono ? 'rgb(var(--ink-100))' : 'rgb(var(--amber) / 0.78)')
                      : (mono ? 'rgb(var(--ink-700))' : 'rgb(var(--ink-700) / 0.65)'),
                  }}
                />
              </div>
            )
          })}
        </div>
        <div className="flex items-center gap-2 text-11 text-ink-500 ws-num shrink-0">
          {last7Days.map(d => (
            <span key={d.label} className="flex-1 text-center truncate">{d.label}</span>
          ))}
        </div>
      </div>
    </Panel>
  )

  return (
    <div className="w-full page-enter">
      <PageHeader title="写作面板" description={<span className="font-medium [overflow-wrap:anywhere]">{projectName || '当前项目'}</span>} help={
          <HelpPopover title="写作面板怎么用" width="22rem" size={14}>
            {'项目创作概览，数字根据当前项目记录汇总，不需要重复手动维护。\n\n· 继续创作 / 项目起步清单 / 章节规划板：接着上次写、缺什么资料一眼看清、按卷排章规划（每章列出更新时间，并对「状态与正文对不上」的章给出 ⚠ 提示 —— 只提示，不会自动改状态）；每张章卡还显示该章的细纲绑定与固定资料条数（取自正文「本章资料」，不按章节名猜；未绑定写「未绑定细纲」，绑定的卡被删写「已失效」）；\n· 章节收藏集：把跨卷章节收在一起，按原有顺序浏览；删集不删章，失效成员会标出来；\n· 统计卡（最多四张）：累计字数 / 完稿章节 / 未回收伏笔 / 近 7 日产量（自定义项目未启用「伏笔追踪」时不显示「未回收伏笔」，仅三张）；\n· 详细统计与趋势：默认收起，点击展开；开合偏好仅保存在本机，不修改章节或目标。\n· 码字日历：在正文编辑器写作时自动打卡，年度热力图看全年节奏（可切换年份），右侧是全年产量 / 打卡天数 / 最长连续 / 最佳单日；\n· 近 7 日写作字数：来自「写作进度」手工登记的目标与实际；\n· 快捷入口：常用页签一键直达；\n· 番茄冲刺计时条：顶部可选 15 / 25 / 45 分钟与可选字数目标，按项目独立存在本机，切换页签不中断，结束时温和提示本轮净增字数；\n· 生成打卡分享卡：用 12 周微缩热力图与自定义座右铭生成 1080×608 打卡图，可复制或下载 PNG，只含进度统计不含正文与设定；\n· 分卷进度 / 创作建议：查看进度与可行动事项，普通建议不代表保存或同步故障。\n\n每个区块标题旁的 ? 都有更细的说明。'}
          </HelpPopover>
      } actions={
        <div className="flex flex-wrap items-center gap-2">
          <WordSprintBar key={`sprint-${projectId}`} projectId={projectId} currentWords={totalWords} compact />
          <Button variant="secondary" size="sm" onClick={() => setShareCardOpen(true)} title="生成不含正文与设定的写作进度打卡图">
            <Sparkles size={13} /> 打卡分享卡
          </Button>
        </div>
      } />
      {shareCardOpen && (
        <ShareCardDialog
          open={shareCardOpen}
          bookTitle={projectName || '当前项目'}
          totalWords={totalWords}
          dailyStats={dailyStats}
          onClose={() => setShareCardOpen(false)}
        />
      )}

      {/* 刷新时读失败：保留上次成功读取的内容，但必须说明「这不是最新数据」 */}
      {loadError && <div role="alert" className="mb-4 flex flex-wrap items-center gap-2 rounded-lg border border-danger/30 bg-danger/5 px-3 py-2 text-11 text-danger">
        <AlertCircle size={13} className="shrink-0" />
        <span className="min-w-0 flex-1">刷新数据失败（{loadError}）；下面显示的是上次成功读取的内容，可能不是最新的。</span>
        <Button variant="secondary" size="xs" onClick={() => void load()}>重试</Button>
      </div>}

      <WritingWorkflow key={projectId} projectId={projectId} chapters={chapters} chapterOutlines={chapterOutlines} volumes={volumes} ideas={ideas}
        foreshadows={foreshadows} ctx={ctx} chapterContexts={chapterContexts} onNavigate={onNavigate} onExport={onExport} onModulesEnabled={onModulesEnabled}
        summary={creationSummary}
        goals={<WritingGoals totalWords={totalWords} dailyStats={dailyStats} />} />

      {/* Layer 4a：快捷入口（6 列等宽无孤儿） + 随手记灵感 等高双列 */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 mb-3 items-stretch">
        <Panel className={`!p-4 flex flex-col gap-2.5 ${hiddenTabIds.has('inspire-tools') ? 'lg:col-span-12' : 'lg:col-span-7'}`}>
          <h2 className="shrink-0 text-13 font-semibold text-ink-100 flex items-center gap-1.5">
            <Flame size={14} className="text-amber" /> 快捷入口
            <HelpPopover title="快捷入口" width="19rem">
              {'连载期间使用频率最高的 6 个页签，点一下直达：\n\n· 正文编辑：码字主战场；\n· 章节总表：全书章节台账（字数/伏笔/出场人物）；\n· 伏笔追踪：挖坑填坑总账；\n· 时间脉络：剧情日期与事件对照，防穿帮；\n· 爽点节奏：每章爽点分布，防「太平淡」；\n· 灵感素材：素材随手入库，卡文时来翻。'}
            </HelpPopover>
          </h2>
          <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-6 gap-2">
            {quickLinks.filter(q => !hiddenTabIds.has(q.id)).map(q => (
              <Button variant="bare"
                key={q.id}
                onClick={() => onNavigate(q.id)}
                className="flex flex-col items-center justify-center gap-1 py-2.5 px-1.5 rounded-lg bg-ink-800/65 border border-ink-700/75 text-ink-200 hover:border-amber/40 hover:text-amber transition-[color,border-color,transform,box-shadow] duration-150 ws-control card-hover min-w-0"
              >
                {q.icon}
                <span className="text-11 font-medium truncate max-w-full">{q.name}</span>
              </Button>
            ))}
          </div>
        </Panel>

        {!hiddenTabIds.has('inspire-tools') && (
          <Panel className="lg:col-span-5 !p-4 flex flex-col">
            <QuickInspiration projectId={projectId} chapters={flattenAll(volumes, chapters)} onOpen={() => onNavigate('inspire-tools')} />
          </Panel>
        )}
      </div>

      {/* Layer 4b：分卷进度 + 创作建议 等高双列 */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3 items-stretch">
        {volumes.length > 0 && (
          <Panel className="!p-4 flex flex-col h-full">
            <div className="flex items-center gap-2 mb-3">
              <h2 className="text-13 font-semibold text-ink-100 flex items-center gap-1.5">
                <BookOpen size={14} className="text-amber" /> 分卷进度
                <HelpPopover title="分卷进度" width="19rem">
                  {'每卷的完稿率 = （完稿 + 已发布）章节数 ÷ 该卷总章节数。\n\n卷与章在正文编辑器左侧目录里新建/改名；章节状态（构思/细纲/草稿/修改/完稿/已发布）在编辑器工具栏切换，这里会立刻反映。'}
                </HelpPopover>
              </h2>
              <Button variant="bare" onClick={() => onNavigate('editor')}
                className="ml-auto flex items-center gap-0.5 text-11 text-ink-400 hover:text-amber transition-colors">
                去写作 <ChevronRight size={11} />
              </Button>
            </div>
            <div className="space-y-2">
              {volumes.map(vol => {
                const chs = chapters.filter(c => c.volumeId === vol.id)
                const done = chs.filter(c => c.status === '完稿' || c.status === '已发布').length
                const pct = chs.length ? Math.round((done / chs.length) * 100) : 0
                return (
                  <div key={vol.id}>
                    <div className="flex items-center justify-between text-11 mb-1">
                      <span className="text-ink-200 truncate">{vol.title}</span>
                      <span className="text-ink-400 ws-num shrink-0 ml-2">{done}/{chs.length} 章 · {pct}%</span>
                    </div>
                    <div className="h-1.5 bg-ink-700 rounded-full overflow-hidden">
                      <div className="h-full bg-amber/70 rounded-full transition-[width] duration-500" style={{ width: `${pct}%` }} />
                    </div>
                  </div>
                )
              })}
            </div>
          </Panel>
        )}

        <Panel className="!p-4 flex flex-col h-full">
          <h2 className="text-13 font-semibold text-ink-100 mb-3 flex items-center gap-2">
            <Clock size={14} className="text-amber" /> 创作建议
            <Button onClick={runDiag}
              disabled={!writingReady || diagLoading}
              title={!writingReady ? blockedHint : '用 AI 基于项目实际资料做一次健康诊断（健康分 + 风险 + 下一步建议）'} variant="secondary" size="xs" className="flex items-center gap-1 rounded-md">
              {diagLoading ? <Loader2 size={11} className="animate-spin" /> : <Sparkles size={11} />}
              AI 诊断
            </Button>
            <HelpPopover title="创作建议" width="20rem">
              {'根据当前资料整理创作建议，不替代保存、写锁或同步状态：\n\n· 未回收伏笔 → 按剧情计划点检，数量本身不代表错误；\n· 灵感素材有未使用素材 → 卡文时可先翻它；\n· 近 7 日无产量记录 → 打开编辑器开始写作，系统会自动记录；\n· 还没有章节 → 可先准备作品信息与大纲，再建立章节。\n\n没有新建议时，继续按自己的节奏创作。'}
              <AIDataSourceNote feature="project-diagnose" />
            </HelpPopover>
          </h2>
          <div className="space-y-2 text-12">
            {showForeshadowCard && unf.length > 0 && (
              <div className="flex items-start gap-2 text-info">
                <span className="mt-1 w-1.5 h-1.5 rounded-full bg-sky-400 shrink-0" />
                <span>未回收伏笔 {unf.length} 条，可按剧情计划逐条点检</span>
              </div>
            )}
            {!hiddenTabIds.has('ideas') && unusedIdeas.length > 0 && (
              <div className="flex items-start gap-2 text-ink-300">
                <span className="mt-1 w-1.5 h-1.5 rounded-full bg-amber shrink-0" />
                <span>灵感素材有 {unusedIdeas.length} 条未使用素材</span>
              </div>
            )}
            {structureWarn && (
              <div className="flex items-start gap-2 text-amber">
                <span className="mt-1 w-1.5 h-1.5 rounded-full bg-amber shrink-0" />
                <span>结构配比有 {structureWarn.length} 个拍节明显偏移（{structureWarn.map(a => a.name).join('、')}）——到「检查工具 → 全书结构配比」看逐拍明细</span>
              </div>
            )}
            {autoWeekTotal === 0 && (
              <div className="flex items-start gap-2 text-ink-300">
                <span className="mt-1 w-1.5 h-1.5 rounded-full bg-ink-500 shrink-0" />
                <span>近 7 日无产量记录——打开编辑器写一章，系统会自动记账</span>
              </div>
            )}
            {chapters.length === 0 && (
              <div className="flex items-start gap-2 text-ink-300">
                <span className="mt-1 w-1.5 h-1.5 rounded-full bg-ink-500 shrink-0" />
                <span>{isLite ? '还没有章节——先想清楚主要人物与核心设定，再开始动笔' : '还没有章节——建议先填「作品信息」与「全书总纲」再动笔'}</span>
              </div>
            )}
            {(!showForeshadowCard || unf.length === 0) && (hiddenTabIds.has('ideas') || unusedIdeas.length === 0) && !structureWarn && autoWeekTotal > 0 && chapters.length > 0 && (
              <div className="flex items-start gap-2 text-success">
                <span className="mt-1 w-1.5 h-1.5 rounded-full bg-emerald-400 shrink-0" />
                <span>目前没有新的创作建议，继续保持节奏</span>
              </div>
            )}
          </div>

          {diagError && (
            <div className="mt-3 flex items-start gap-2 px-3 py-2 rounded-lg bg-danger/10 border border-danger/25 text-12 text-danger">
              <AlertCircle size={13} className="mt-0.5 shrink-0" />
              <span>{diagError}</span>
            </div>
          )}
          {diag && (
            <div className="mt-3 pt-3 border-t border-ink-700 space-y-2.5">
              <div className="flex items-center gap-2">
                <span className="text-12 font-semibold text-amber">AI 健康诊断</span>
                <span className="text-11 text-ink-400">健康分 <span className="text-ink-100 font-medium">{diag.score}</span>/100</span>
              </div>
              <p className="text-12 text-ink-300 leading-relaxed">{diag.summary}</p>
              {diag.risks.length > 0 && (
                <div className="space-y-1.5">
                  <div className="text-11 text-ink-500">风险提示</div>
                  {diag.risks.map((r, i) => (
                    <div key={i} className="flex items-start gap-2 text-12">
                      <span className={`mt-1 w-1.5 h-1.5 rounded-full shrink-0 ${r.level === '严重' ? 'bg-red-400' : r.level === '中等' ? 'bg-amber' : 'bg-sky-400'}`} />
                      <span><span className="text-ink-200">{r.title}</span>{r.detail ? <span className="text-ink-400"> —— {r.detail}</span> : null}</span>
                    </div>
                  ))}
                </div>
              )}
              {diag.nextSteps.length > 0 && (
                <div className="space-y-1.5">
                  <div className="text-11 text-ink-500">下一步建议</div>
                  {diag.nextSteps.map((s, i) => (
                    <div key={i} className="flex items-start gap-2 text-12 text-ink-300">
                      <span className="mt-1 w-1.5 h-1.5 rounded-full bg-emerald-400 shrink-0" />
                      <span>{s}</span>
                    </div>
                  ))}
                </div>
              )}
              <Button variant="bare" onClick={() => setDiag(null)} className="text-11 text-ink-500 hover:text-ink-300">收起诊断</Button>
            </div>
          )}
        </Panel>
      </div>

      <div data-guide="dashboard-stats" className="mt-3">
        <CollapsibleSection
          prefKey="dashboard-statistics-open"
          defaultOpen={false}
          title="详细统计与趋势"
          icon={<TrendingUp size={14} />}
          summary="码字日历 · 近 7 日写作字数 · 角色出场分布 · 创作复盘"
          bodyClassName="p-4"
        >
          <DashboardWritingCalendar statMap={statMap} todayWords={todayWords} onOpenWeeklyReport={() => setWeeklyReportOpen(true)} />
          <WeeklyReportDialog
            open={weeklyReportOpen}
            projectName={projectName}
            statMap={statMap}
            chapters={chapters}
            onClose={() => setWeeklyReportOpen(false)}
          />

          {/* 近7日字数 */}
          <DashboardWeekChart
            progress={progress}
            showProgressLink={!hiddenTabIds.has('progress')}
            onNavigate={onNavigate}
          />

          {/* 角色出场分布 */}
          {!isLite && (
            <Panel className="mt-4">
              <h2 className="text-13 font-semibold text-ink-100 mb-4 flex items-center gap-2">
                <Users size={14} className="text-amber" /> 角色出场分布
                <HelpPopover title="角色出场分布" width="22rem">
                  {'自动扫描各章正文，统计每位角色（主要 / 次要，不含 NPC 与已退场）在每章的出现次数，用热力矩阵呈现：\n\n· 颜色越亮 = 该章出场越多；\n· 展示全部（主要 / 次要，不含 NPC 与已退场）角色与全部章节；\n· 点任意单元格直达对应章节。\n\n用来发现「某角色写了三卷没再出场」或「主角某章莫名消失」这类失衡。'}
                </HelpPopover>
              </h2>
              <CharacterDistribution onNavigate={onNavigate} />
            </Panel>
          )}

          <DashboardReviewPanel review={review} totalWords={totalWords} />
        </CollapsibleSection>
      </div>
    </div>
  )
}
