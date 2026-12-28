// ============ 本书每周码字周报弹窗 · 4.1.6 (M10) ============
import { useMemo } from 'react'
import { CalendarDays, Copy } from 'lucide-react'
import { Modal } from '@/components/dialogs/Modal'
import { Button } from '@/components/common/Button'
import { copyText } from '@/components/dialogs/dialogs'
import { buildWeeklyReport, formatWeeklyReportText } from '@/lib/outline/weeklyReport'
import type { Chapter } from '@/lib/types'

interface Props {
  open: boolean
  projectName: string
  statMap: ReadonlyMap<string, number>
  chapters: readonly Pick<Chapter, 'status' | 'updatedAt'>[]
  onClose: () => void
}

export default function WeeklyReportDialog({ open, projectName, statMap, chapters, onClose }: Props) {
  const report = useMemo(() => buildWeeklyReport(statMap, chapters), [statMap, chapters])
  if (!open) return null

  const maxDay = Math.max(1, ...report.days.map(d => Math.max(d.words, d.lastWeekWords)))
  const deltaLabel = report.deltaPct === null
    ? '上周同期暂无记录'
    : report.deltaPct > 0
      ? `较上周 +${report.deltaPct}%`
      : report.deltaPct < 0
        ? `较上周 ${report.deltaPct}%`
        : '与上周持平'

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`本书本周周报 · ${report.weekStart} ～ ${report.weekEnd}`}
      icon={<CalendarDays size={15} />}
      width="lg"
      footer={(
        <div className="flex items-center justify-end gap-2">
          <Button variant="secondary" size="md" onClick={() => void copyText(formatWeeklyReportText(projectName, report), '已复制本周周报')}>
            <Copy size={13} /> 复制周报摘要
          </Button>
          <Button variant="primary" size="md" onClick={onClose}>关闭</Button>
        </div>
      )}
    >
      <div className="space-y-4">
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
          <div className="rounded-lg border border-ink-700 bg-ink-800/40 p-3">
            <div className="text-10 text-ink-500">本周净增</div>
            <div className="mt-1 text-18 font-bold text-ink-50 tabular-nums">{report.totalWords.toLocaleString()}</div>
            <div className="text-10 text-amber mt-0.5">{deltaLabel}</div>
          </div>
          <div className="rounded-lg border border-ink-700 bg-ink-800/40 p-3">
            <div className="text-10 text-ink-500">活跃天数</div>
            <div className="mt-1 text-18 font-bold text-ink-50 tabular-nums">{report.activeDays} 天</div>
            <div className="text-10 text-ink-400 mt-0.5">活跃日均 {report.avgActiveWords.toLocaleString()} 字</div>
          </div>
          <div className="rounded-lg border border-ink-700 bg-ink-800/40 p-3">
            <div className="text-10 text-ink-500">最佳单日</div>
            <div className="mt-1 text-18 font-bold text-ink-50 tabular-nums">
              {report.bestDay ? report.bestDay.words.toLocaleString() : '—'}
            </div>
            <div className="text-10 text-ink-400 mt-0.5">
              {report.bestDay ? `${report.bestDay.label}（${report.bestDay.date.slice(5)}）` : '本周暂未动笔'}
            </div>
          </div>
          <div className="rounded-lg border border-ink-700 bg-ink-800/40 p-3">
            <div className="text-10 text-ink-500">本周完稿/发布</div>
            <div className="mt-1 text-18 font-bold text-ink-50 tabular-nums">{report.finishedTouchedChapters}</div>
            <div className="text-10 text-ink-500 mt-0.5">按 updatedAt 估算</div>
          </div>
        </div>

        <div className="rounded-lg border border-ink-700 bg-ink-900/40 p-3">
          <div className="flex items-center justify-between text-11 text-ink-400 mb-3">
            <span>周一至周日 · 与上周同期对比</span>
            <span className="flex items-center gap-3 text-10">
              <span className="inline-flex items-center gap-1"><span className="w-2 h-2 rounded-sm bg-amber" /> 本周</span>
              <span className="inline-flex items-center gap-1"><span className="w-2 h-2 rounded-sm bg-ink-600" /> 上周</span>
            </span>
          </div>
          <div className="flex items-end gap-2 h-32">
            {report.days.map(d => (
              <div key={d.date} className="flex-1 h-full flex flex-col items-center gap-1">
                <span className="text-10 text-ink-400 tabular-nums">{d.words > 0 ? d.words : ''}</span>
                <div className="w-full flex-1 flex items-end justify-center gap-1 border-b border-ink-700/60 pb-px">
                  <div
                    className="w-2.5 rounded-t bg-ink-600/80 transition-[height] duration-300"
                    style={{ height: `${d.lastWeekWords > 0 ? Math.max(4, Math.round((d.lastWeekWords / maxDay) * 100)) : 0}%` }}
                    title={`上周 ${d.label}：${d.lastWeekWords.toLocaleString()} 字`}
                  />
                  <div
                    className="w-3 rounded-t bg-amber transition-[height] duration-300"
                    style={{ height: `${d.words > 0 ? Math.max(4, Math.round((d.words / maxDay) * 100)) : 0}%` }}
                    title={`本周 ${d.label}（${d.date}）：${d.words.toLocaleString()} 字`}
                  />
                </div>
                <span className="text-10 text-ink-400">{d.label}</span>
              </div>
            ))}
          </div>
        </div>

        <p className="text-10 text-ink-500 leading-relaxed">
          数据口径：仅统计<strong>本书</strong>在编辑器自动记录的码字净增量（<code>dailyStats</code>，与码字日历同源，不含「写作进度」手工登记表）。
          复制的摘要严格遵循白名单，不包含任何正文或设定内容。
        </p>
      </div>
    </Modal>
  )
}
