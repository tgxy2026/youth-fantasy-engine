import { useEffect, useState, useMemo } from 'react'
import { ChevronRight } from 'lucide-react'
import * as db from '@/lib/db'
import { todayKey } from '@/lib/app/date'
import { projectGoal } from '@/lib/stats/goalPace'
import {
  CHAPTER_GOAL_EVENT, DEFAULT_CHAPTER_GOAL, MAX_CHAPTER_GOAL, normalizeChapterGoal,
} from '@/lib/editor/writingSpeed'
import NumberField from '@/components/common/NumberField'
import { GOAL_ACTUAL_COLOR } from '@/lib/settings/palette'
import { useMonoTheme } from '@/lib/settings/useMonoTheme'
import { usePersistedBool } from '@/lib/settings/uiPrefs'
import { showToast } from '@/components/dialogs/dialogs'

interface Props {
  totalWords: number
  dailyStats: db.DailyStat[]
}

/**
 * 写作目标与完稿预估（v1.3，4.0.0 F-01 紧凑化改造）
 * 设定：每日目标字数 / 单章目标字数 / 全书目标字数 / 完稿截止日。
 * 近 14 天燃尽图改为默认收起（带一行进度摘要），点击展开，避免首屏纵向过长。
 */
export default function WritingGoals({ totalWords, dailyStats }: Props) {
  // mono（3.1.1）：「实际累计」的语义绿失效 ⇒ 改由实线 vs 目标虚线区分（黑/白二值）
  const mono = useMonoTheme()
  const ink = 'rgb(var(--ink-100))'
  const [daily, setDaily] = useState(2000)
  const [chapterGoal, setChapterGoal] = useState(DEFAULT_CHAPTER_GOAL)
  const [total, setTotal] = useState(0)
  const [deadline, setDeadline] = useState('')
  const [loaded, setLoaded] = useState(false)
  const [burndownOpen, setBurndownOpen] = usePersistedBool('dashboard-burndown-open', false)

  useEffect(() => {
    (async () => {
      const legacyGoal = localStorage.getItem('novel-chapter-goal')
      const fallbackChapter = legacyGoal !== null ? normalizeChapterGoal(legacyGoal) : DEFAULT_CHAPTER_GOAL
      const [d, ch, t, dl] = await Promise.all([
        db.getSetting('goalDaily', 2000),
        db.getSetting('goalChapter', fallbackChapter),
        db.getSetting('goalTotal', 0),
        db.getSetting('goalDeadline', ''),
      ])
      setDaily(d); setChapterGoal(normalizeChapterGoal(ch, fallbackChapter)); setTotal(t); setDeadline(dl); setLoaded(true)
    })()
  }, [])

  useEffect(() => {
    const onGoalChanged = (e: Event) => {
      const detail = (e as CustomEvent<{ projectId?: string; value?: number }>).detail
      if (!detail || (detail.projectId && detail.projectId !== db.getCurrentProjectId())) return
      if (typeof detail.value === 'number') setChapterGoal(normalizeChapterGoal(detail.value))
    }
    window.addEventListener(CHAPTER_GOAL_EVENT, onGoalChanged)
    return () => window.removeEventListener(CHAPTER_GOAL_EVENT, onGoalChanged)
  }, [])

  const projection = useMemo(
    () => projectGoal({ totalWords, goalTotal: total, stats: dailyStats }),
    [totalWords, total, dailyStats],
  )
  const recentPace = projection.pace

  // 近 14 天燃尽图数据（缺写字的天按 0 计）
  const BURNDOWN_DAYS = 14
  const burndown = useMemo(() => {
    const byDate = new Map(dailyStats.map(d => [d.date, d.words]))
    const days: { label: string; actualCum: number; targetCum: number }[] = []
    const now = new Date()
    let aCum = 0, tCum = 0
    for (let i = BURNDOWN_DAYS - 1; i >= 0; i--) {
      const dt = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i)
      const key = todayKey(dt)
      aCum += byDate.get(key) ?? 0
      tCum += daily
      days.push({ label: `${dt.getMonth() + 1}/${dt.getDate()}`, actualCum: aCum, targetCum: tCum })
    }
    return days
  }, [dailyStats, daily])
  const bMax = Math.max(1, ...burndown.map(d => Math.max(d.actualCum, d.targetCum)))
  const bW = 560, bH = 128, bL = 44, bR = 10, bT = 10, bB = 20
  const bX = (i: number) => bL + (i / (BURNDOWN_DAYS - 1)) * (bW - bL - bR)
  const bY = (v: number) => bT + (1 - v / bMax) * (bH - bT - bB)
  const bPath = (key: 'actualCum' | 'targetCum') =>
    burndown.map((d, i) => `${i === 0 ? 'M' : 'L'}${bX(i).toFixed(1)},${bY(d[key]).toFixed(1)}`).join(' ')

  const remaining = projection.remaining
  const daysNeeded = projection.daysNeeded
  const estDate = projection.estDate
  const totalPct = total > 0 ? Math.min(100, Math.round((totalWords / total) * 100)) : 0
  const lastPoint = burndown[BURNDOWN_DAYS - 1]
  const burndownDiff = lastPoint ? lastPoint.actualCum - lastPoint.targetCum : 0

  const save = async (patch: Partial<{ daily: number; chapter: number; total: number; deadline: string }>) => {
    const prev = { daily, chapter: chapterGoal, total, deadline }
    try {
      if (patch.daily !== undefined) { setDaily(patch.daily); await db.setSetting('goalDaily', patch.daily) }
      if (patch.chapter !== undefined) {
        const next = normalizeChapterGoal(patch.chapter)
        setChapterGoal(next)
        await db.setSetting('goalChapter', next)
        window.dispatchEvent(new CustomEvent(CHAPTER_GOAL_EVENT, {
          detail: { projectId: db.getCurrentProjectId(), value: next },
        }))
      }
      if (patch.total !== undefined) { setTotal(patch.total); await db.setSetting('goalTotal', patch.total) }
      if (patch.deadline !== undefined) { setDeadline(patch.deadline); await db.setSetting('goalDeadline', patch.deadline) }
    } catch (e) {
      setDaily(prev.daily)
      setChapterGoal(prev.chapter)
      setTotal(prev.total)
      setDeadline(prev.deadline)
      showToast('保存写作目标失败：' + (e instanceof Error ? e.message : String(e)), 'error')
    }
  }

  if (!loaded) return <div className="py-6 text-center text-ink-500 text-12">加载中…</div>

  return (
    <div className="flex flex-1 flex-col gap-2.5">
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
        <label className="block min-w-0">
          <div className="text-10 text-ink-400 mb-1 truncate">每日目标</div>
          <NumberField
            value={daily} min={0} max={100000} step={100}
            onChange={v => save({ daily: v ?? 0 })}
            className="w-full h-8 bg-ink-800 border border-ink-700 rounded-lg px-2 text-12 text-ink-100 outline-none focus:border-amber/50 tabular-nums"
          />
        </label>
        <label className="block min-w-0">
          <div className="text-10 text-ink-400 mb-1 truncate">单章目标</div>
          <NumberField
            value={chapterGoal} min={0} max={MAX_CHAPTER_GOAL} step={500}
            onChange={v => save({ chapter: v ?? 0 })}
            className="w-full h-8 bg-ink-800 border border-ink-700 rounded-lg px-2 text-12 text-ink-100 outline-none focus:border-amber/50 tabular-nums"
          />
        </label>
        <label className="block min-w-0">
          <div className="text-10 text-ink-400 mb-1 truncate">全书目标</div>
          <NumberField
            value={total} min={0} max={100000000} step={10000}
            onChange={v => save({ total: v ?? 0 })}
            placeholder="1000000"
            className="w-full h-8 bg-ink-800 border border-ink-700 rounded-lg px-2 text-12 text-ink-100 outline-none focus:border-amber/50 tabular-nums"
          />
        </label>
        <label className="block min-w-0">
          <div className="text-10 text-ink-400 mb-1 truncate">完稿截止</div>
          <input
            type="date" value={deadline}
            onChange={e => save({ deadline: e.target.value })}
            className="w-full h-8 bg-ink-800 border border-ink-700 rounded-lg px-1.5 text-11 text-ink-100 outline-none focus:border-amber/50 tabular-nums"
          />
        </label>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
        <div className="bg-ink-800/75 border border-ink-700/60 rounded-lg px-2.5 py-1.5 min-w-0">
          <div className="text-10 text-ink-500 truncate">当前总字数</div>
          <div className="text-14 font-semibold text-ink-50 mt-0.5 ws-num truncate">{totalWords.toLocaleString()}</div>
        </div>
        <div className="bg-ink-800/75 border border-ink-700/60 rounded-lg px-2.5 py-1.5 min-w-0">
          <div className="text-10 text-ink-500 truncate">近7日日均</div>
          <div className="text-14 font-semibold text-amber mt-0.5 ws-num truncate">{recentPace.toLocaleString()}</div>
        </div>
        <div className="bg-ink-800/75 border border-ink-700/60 rounded-lg px-2.5 py-1.5 min-w-0">
          <div className="text-10 text-ink-500 truncate">距目标还差</div>
          <div className="text-14 font-semibold text-ink-50 mt-0.5 ws-num truncate">{remaining.toLocaleString()}</div>
        </div>
        <div className="bg-ink-800/75 border border-ink-700/60 rounded-lg px-2.5 py-1.5 min-w-0">
          <div className="text-10 text-ink-500 truncate">预估完稿</div>
          <div className="text-13 font-semibold text-success mt-0.5 ws-num truncate">
            {total > 0 ? (estDate ? estDate.toLocaleDateString() : '—') : '设目标'}
          </div>
        </div>
      </div>

      {total > 0 && (
        <div>
          <div className="flex items-center justify-between text-10 mb-1">
            <span className="text-ink-400">全书完成度</span>
            <span className="text-ink-200 ws-num">{totalPct}%</span>
          </div>
          <div className="h-1.5 bg-ink-700 rounded-full overflow-hidden">
            <div className="h-full bg-amber/70 rounded-full transition-all duration-500" style={{ width: `${totalPct}%` }} />
          </div>
        </div>
      )}

      {/* 近 14 天燃尽图：默认收起，带单行摘要，按需展开 */}
      {daily > 0 && burndown.length > 0 && (
        <div className="rounded-lg border border-ink-700/70 bg-ink-850/70 overflow-hidden">
          <button
            type="button"
            aria-expanded={burndownOpen}
            onClick={() => setBurndownOpen(v => !v)}
            className="w-full flex items-center gap-2 px-2.5 py-1.5 text-left text-11 hover:bg-ink-800/60 transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-amber"
          >
            <span className="font-medium text-ink-200 shrink-0">近 14 天燃尽图</span>
            <span className="min-w-0 flex-1 truncate text-10 text-ink-400 ws-num">
              累计 {lastPoint.actualCum.toLocaleString()} / {lastPoint.targetCum.toLocaleString()} 字
              {burndownDiff >= 0
                ? <span className="text-success"> · 超出 {burndownDiff.toLocaleString()}</span>
                : <span className="text-danger"> · 落后 {(-burndownDiff).toLocaleString()}</span>}
            </span>
            <span className="shrink-0 flex items-center gap-0.5 text-10 text-ink-400">
              {burndownOpen ? '收起' : '展开'}
              <ChevronRight size={12} className={`transition-transform duration-150 ${burndownOpen ? 'rotate-90' : ''}`} aria-hidden />
            </span>
          </button>
          {burndownOpen && (
            <div className="px-2.5 pb-2.5 pt-1 border-t border-ink-700/50">
              <div className="flex items-center justify-end gap-3 text-10 text-ink-400 mb-1">
                <span className="flex items-center gap-1">
                  {mono ? <svg width="14" height="8" aria-hidden="true"><line x1="1" y1="4" x2="13" y2="4" style={{ stroke: ink }} strokeWidth="1.6" strokeDasharray="5 4" /></svg>
                    : <i className="w-3.5 h-0.5 bg-amber/70 inline-block rounded" />} 目标累计
                </span>
                <span className="flex items-center gap-1">
                  {mono ? <svg width="14" height="8" aria-hidden="true"><line x1="1" y1="4" x2="13" y2="4" style={{ stroke: ink }} strokeWidth="2.4" /></svg>
                    : <i className="w-3.5 h-0.5 inline-block rounded" style={{ background: GOAL_ACTUAL_COLOR }} />} 实际累计
                </span>
              </div>
              <svg viewBox={`0 0 ${bW} ${bH}`} className="w-full" style={{ maxHeight: bH }} role="img" aria-label="近14天码字燃尽图">
                {[0, 0.5, 1].map(f => (
                  <g key={f}>
                    <line x1={bL} x2={bW - bR} y1={bY(bMax * f)} y2={bY(bMax * f)} style={{ stroke: 'rgb(var(--ink-700))' }} strokeDasharray="3 3" strokeWidth={0.6} />
                    <text x={bL - 6} y={bY(bMax * f) + 3} textAnchor="end" fontSize={9} style={{ fill: 'rgb(var(--ink-500))' }}>{Math.round(bMax * f).toLocaleString()}</text>
                  </g>
                ))}
                {[0, Math.floor((BURNDOWN_DAYS - 1) / 2), BURNDOWN_DAYS - 1].map(i => (
                  <text key={i} x={bX(i)} y={bH - 5} textAnchor={i === 0 ? 'start' : i === BURNDOWN_DAYS - 1 ? 'end' : 'middle'} fontSize={9} style={{ fill: 'rgb(var(--ink-500))' }}>{burndown[i].label}</text>
                ))}
                <path d={bPath('targetCum')} fill="none" style={{ stroke: mono ? ink : 'rgb(var(--amber))' }} strokeOpacity={mono ? 1 : 0.75} strokeWidth={mono ? 2 : 1.6} strokeDasharray="5 4" />
                <path d={bPath('actualCum')} fill="none" style={{ stroke: mono ? ink : GOAL_ACTUAL_COLOR }} strokeWidth={mono ? 2.4 : 2} />
                <circle cx={bX(BURNDOWN_DAYS - 1)} cy={bY(lastPoint.actualCum)} r={3} style={{ fill: mono ? ink : GOAL_ACTUAL_COLOR }} />
              </svg>
            </div>
          )}
        </div>
      )}

      {deadline && (
        <div className="text-10 text-ink-400 leading-relaxed">
          截止 {deadline}：{daysNeeded > 0
            ? `还需约 ${daysNeeded} 天（${estDate?.toLocaleDateString()} 前可达成）`
            : projection.reason === 'reached' ? '全书目标已达成'
              : projection.reason === 'no-goal' ? '未设全书目标'
                : '近 7 日暂无码字记录'}
          {(() => {
            const dl = new Date(deadline).getTime()
            if (isNaN(dl) || daysNeeded === 0) return null
            const diff = Math.round((dl - Date.now()) / 86400000)
            if (diff < daysNeeded) return <span className="text-danger"> · 仅剩 {diff} 天，恐难如期完稿</span>
            return null
          })()}
        </div>
      )}
      {recentPace === 0 && total > 0 && !deadline && (
        <div className="text-10 text-ink-500">近 7 日暂无码字记录，开始写作后自动估算完稿日期。</div>
      )}
    </div>
  )
}
