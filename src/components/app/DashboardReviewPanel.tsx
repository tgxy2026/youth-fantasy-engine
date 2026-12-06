/**
 * 写作面板 · 创作复盘（3.8.4 · C1/F5 从 Dashboard 拆出）。
 *
 * 回顾「跟之前比」：本周 vs 上周 / 连续写作 / 最高产的一天 / 本月产量。
 * 刻意不做第三个字数图表 —— 与上方热力图 / 柱状图互补而非重复。
 */
import { TrendingUp } from 'lucide-react'
import HelpPopover from '@/components/common/HelpPopover'
import Panel from '@/components/common/Panel'
import type { WritingReview } from '@/lib/outline/writingReview'

export default function DashboardReviewPanel({
  review,
  totalWords,
}: {
  review: WritingReview
  totalWords: number
}) {
  return (
    <Panel className="mt-6">
      <h2 className="text-13 font-semibold text-ink-100 mb-4 flex items-center gap-2">
        <TrendingUp size={14} className="text-amber" /> 创作复盘
        <HelpPopover title="创作复盘怎么看" width="23rem">
          {'回顾「跟之前比」的情况，与上方热力图 / 近 7 日柱状图（看「当前状态」）互补：\n\n· 本周 vs 上周：近 7 天与前 7 天的净字数对比（上周为 0 时不编造增幅，只标「上周还没开始」）；\n· 连续写作：历史最长与当前连续天数 —— 今天还没动笔不算断，不用凌晨赶工；\n· 最高产的一天 / 本月产量。\n\n数据来自软件本就记录的每日字数净增量（增删都记，所以删字那天会显示负数，是如实的）。纯本地计算，不联网。'}
        </HelpPopover>
      </h2>

      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        {/* 本周 vs 上周 */}
        <div className="rounded-lg border border-ink-700 yfe-surface-3 px-3 py-2.5">
          <div className="text-10 text-ink-500">本周（近 7 天）</div>
          <div className="mt-1 flex items-baseline gap-1.5">
            <span className="text-16 font-bold text-ink-100 tabular-nums">{review.thisWeek.toLocaleString('zh-CN')}</span>
            <span className="text-10 text-ink-500">字</span>
          </div>
          <div className={`mt-0.5 text-10 ${
            review.weekTrend === 'up' ? 'text-rose-400'
            : review.weekTrend === 'down' ? 'text-success'
            : 'text-ink-500'
          }`}>
            {review.weekTrend === 'new' ? '上周还没开始'
              : review.weekTrend === 'none' ? '暂无对比数据'
              : review.weekDeltaPct === null ? '—'
              : `较上周 ${review.weekDeltaPct > 0 ? '+' : ''}${review.weekDeltaPct}%`}
          </div>
        </div>

        {/* 连续写作 */}
        <div className="rounded-lg border border-ink-700 yfe-surface-3 px-3 py-2.5">
          <div className="text-10 text-ink-500">连续写作</div>
          <div className="mt-1 flex items-baseline gap-1.5">
            <span className="text-16 font-bold text-ink-100 tabular-nums">{review.currentStreak}</span>
            <span className="text-10 text-ink-500">天</span>
          </div>
          <div className="mt-0.5 text-10 text-ink-500">
            历史最长 {review.longestStreak} 天
            {review.longestStreakRange ? `（${review.longestStreakRange.from.slice(5)}–${review.longestStreakRange.to.slice(5)}）` : ''}
          </div>
        </div>

        {/* 最高产的一天 */}
        <div className="rounded-lg border border-ink-700 yfe-surface-3 px-3 py-2.5">
          <div className="text-10 text-ink-500">最高产的一天</div>
          <div className="mt-1 flex items-baseline gap-1.5">
            <span className="text-16 font-bold text-ink-100 tabular-nums">
              {review.bestDay ? review.bestDay.words.toLocaleString('zh-CN') : '—'}
            </span>
            {review.bestDay && <span className="text-10 text-ink-500">字</span>}
          </div>
          <div className="mt-0.5 text-10 text-ink-500">{review.bestDay ? review.bestDay.date : '还没有记录'}</div>
        </div>

        {/* 本月产量 */}
        <div className="rounded-lg border border-ink-700 yfe-surface-3 px-3 py-2.5">
          <div className="text-10 text-ink-500">本月产量</div>
          <div className="mt-1 flex items-baseline gap-1.5">
            <span className="text-16 font-bold text-ink-100 tabular-nums">{review.thisMonth.toLocaleString('zh-CN')}</span>
            <span className="text-10 text-ink-500">字</span>
          </div>
          <div className="mt-0.5 text-10 text-ink-500">
            {totalWords > 0 ? `占全书约 ${Math.round((review.thisMonth / totalWords) * 100)}%` : '—'}
          </div>
        </div>
      </div>

      {review.insights.length > 0 && (
        <ul className="mt-3 space-y-1">
          {review.insights.map((s, i) => (
            <li key={i} className="text-11 leading-relaxed text-ink-400">· {s}</li>
          ))}
        </ul>
      )}

      <div className="mt-3 text-10 text-ink-500">
        共动笔 {review.activeDays} 天
        {review.firstDay ? ` · 首次 ${review.firstDay}` : ''}
        {review.lastDay ? ` · 最近 ${review.lastDay}` : ''}
      </div>
    </Panel>
  )
}
