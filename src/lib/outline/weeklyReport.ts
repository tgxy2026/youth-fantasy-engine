// ============ 本书每周码字周报纯计算 · 4.1.6 (M10) ============
// 唯一数据源：项目级自动统计 `dailyStats`（与码字日历同源，绝不混用「写作进度」手工登记表）。
// 章节指标如实表述为「本周更新且处于完稿/已发布态的章节数」（因为改错字也会刷新 updatedAt）。
import { todayKey } from '@/lib/app/date'
import type { Chapter } from '@/lib/types'

export interface WeeklyReportDay {
  date: string
  label: string
  words: number
  lastWeekWords: number
}

export interface WeeklyReportSummary {
  weekStart: string
  weekEnd: string
  days: WeeklyReportDay[]
  totalWords: number
  lastWeekTotal: number
  deltaWords: number
  /** null = 上周同期为 0（不除零，界面如实展示「上周暂无记录」） */
  deltaPct: number | null
  activeDays: number
  avgActiveWords: number
  bestDay: { date: string; label: string; words: number } | null
  /** 本周内 updatedAt 落在 [weekStart, weekEnd] 且状态处于 完稿/已发布 的章节数 */
  finishedTouchedChapters: number
}

const WEEKDAY_LABELS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日']

function startOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate())
}

function addDays(d: Date, n: number): Date {
  const out = new Date(d.getFullYear(), d.getMonth(), d.getDate())
  out.setDate(out.getDate() + n)
  return out
}

export function buildWeeklyReport(
  statMap: ReadonlyMap<string, number>,
  chapters: readonly Pick<Chapter, 'status' | 'updatedAt'>[] = [],
  now: Date = new Date(),
): WeeklyReportSummary {
  const today = startOfDay(now)
  const dowFromMonday = (today.getDay() + 6) % 7 // 周一=0 .. 周日=6
  const monday = addDays(today, -dowFromMonday)
  const sunday = addDays(monday, 6)

  const days: WeeklyReportDay[] = []
  let totalWords = 0
  let lastWeekTotal = 0
  let activeDays = 0
  let bestDay: WeeklyReportSummary['bestDay'] = null

  for (let i = 0; i < 7; i++) {
    const d = addDays(monday, i)
    const prevD = addDays(d, -7)
    const date = todayKey(d)
    const prevDate = todayKey(prevD)
    const words = Math.max(0, Number(statMap.get(date) ?? 0) || 0)
    const lastWeekWords = Math.max(0, Number(statMap.get(prevDate) ?? 0) || 0)
    days.push({ date, label: WEEKDAY_LABELS[i], words, lastWeekWords })
    // 本周统计至今日（未来日期保持 0 且不参与上周同期对比的「已过天数」？这里按同曜日对齐比较更直观）
    if (d <= today) {
      totalWords += words
      lastWeekTotal += lastWeekWords
      if (words > 0) activeDays++
      if (words > 0 && (!bestDay || words > bestDay.words)) {
        bestDay = { date, label: WEEKDAY_LABELS[i], words }
      }
    }
  }

  const deltaWords = totalWords - lastWeekTotal
  const deltaPct = lastWeekTotal > 0 ? Math.round((deltaWords / lastWeekTotal) * 100) : null
  const avgActiveWords = activeDays > 0 ? Math.round(totalWords / activeDays) : 0

  const startMs = monday.getTime()
  const endMs = sunday.getTime() + 86_400_000 - 1
  const finishedTouchedChapters = chapters.filter(c =>
    (c.status === '完稿' || c.status === '已发布')
    && Number.isFinite(c.updatedAt)
    && c.updatedAt >= startMs
    && c.updatedAt <= endMs,
  ).length

  return {
    weekStart: todayKey(monday),
    weekEnd: todayKey(sunday),
    days,
    totalWords,
    lastWeekTotal,
    deltaWords,
    deltaPct,
    activeDays,
    avgActiveWords,
    bestDay,
    finishedTouchedChapters,
  }
}

/** 严格白名单周报纯文本（零正文、零设定透传，方便复制或分享） */
export function formatWeeklyReportText(projectName: string, report: WeeklyReportSummary): string {
  const safeName = (projectName || '当前作品').trim()
  const pct = report.deltaPct === null
    ? '上周同期暂无记录'
    : report.deltaPct > 0
      ? `较上周同期 +${report.deltaPct}%`
      : report.deltaPct < 0
        ? `较上周同期 ${report.deltaPct}%`
        : '与上周同期持平'
  const lines = [
    `【本周码字周报】《${safeName}》（${report.weekStart} ～ ${report.weekEnd}）`,
    `· 本周净增：${report.totalWords.toLocaleString()} 字（${pct}）`,
    `· 活跃天数：${report.activeDays} 天（活跃日均 ${report.avgActiveWords.toLocaleString()} 字）`,
    report.bestDay ? `· 最佳单日：${report.bestDay.label}（${report.bestDay.date}）${report.bestDay.words.toLocaleString()} 字` : '· 最佳单日：本周暂未动笔',
    `· 本周更新且处于完稿/已发布态章节：${report.finishedTouchedChapters} 章`,
    '（统计来源：本书自动码字记录 dailyStats，不含任何正文或设定内容）',
  ]
  return lines.join('\n')
}
