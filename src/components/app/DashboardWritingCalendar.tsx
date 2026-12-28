/**
 * 写作面板 · 码字日历年度热力图（3.8.4 · C1/F5 从 Dashboard 拆出）。
 *
 * 完全自动记录：正文保存时的净增量。按年生成网格（周一开头、补齐首尾整周），
 * 右侧一行显示全年产量 / 打卡天数 / 最长连续 / 最佳单日。
 */
import { useMemo, useState } from 'react'
import { CalendarDays, ChevronLeft, ChevronRight, Zap } from 'lucide-react'
import { Button } from '@/components/common/Button'
import HelpPopover from '@/components/common/HelpPopover'
import Panel from '@/components/common/Panel'
import { todayKey } from '@/lib/app/date'

/** 码字日历数字卡：≥1 万显示「X.XX 万」，否则带千分位 */
const fmtWords = (n: number) => (n >= 10000 ? `${(n / 10000).toFixed(2)} 万` : `${n.toLocaleString()}`)
/** 闰年判定（打卡率的分母：365 / 366） */
const isLeapYear = (y: number) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0

export default function DashboardWritingCalendar({
  statMap,
  todayWords,
  onOpenWeeklyReport,
}: {
  statMap: Map<string, number>
  todayWords: number
  /** 4.1.6 (M10)：打开「本书本周周报」弹窗 */
  onOpenWeeklyReport?: () => void
}) {
  // ---- 年度网格（码字日历）----
  const [calYear, setCalYear] = useState(() => new Date().getFullYear())
  const thisYear = new Date().getFullYear()
  const yearGrid = useMemo(() => {
    const jan1 = new Date(calYear, 0, 1)
    const dec31 = new Date(calYear, 11, 31)
    const lead = (jan1.getDay() + 6) % 7            // 周一 = 0：1 月 1 日前面补几天
    const tail = 6 - ((dec31.getDay() + 6) % 7)     // 12 月 31 日后面补几天
    const cells: { date: string; words: number; inYear: boolean; month: number; dom: number }[] = []
    const cur = new Date(calYear, 0, 1 - lead)
    const end = new Date(calYear, 11, 31 + tail)
    while (cur <= end) {
      const key = todayKey(cur)
      cells.push({
        date: key,
        words: statMap.get(key) ?? 0,
        inYear: cur.getFullYear() === calYear,
        month: cur.getMonth() + 1,
        dom: cur.getDate(),
      })
      cur.setDate(cur.getDate() + 1)
    }
    const weeks = Math.ceil(cells.length / 7)
    // 月标签：每月 1 日所在的那一列（周）打一个标签
    const months: { col: number; label: string }[] = []
    cells.forEach((c, i) => {
      if (c.inYear && c.dom === 1) months.push({ col: Math.floor(i / 7), label: `${c.month} 月` })
    })
    const inYear = cells.filter(c => c.inYear)
    const total = inYear.reduce((s, c) => s + c.words, 0)
    const wroteDays = inYear.filter(c => c.words > 0).length
    const best = inYear.reduce((a, c) => (c.words > a.words ? c : a), { date: '', words: 0 } as { date: string; words: number })
    // 年内最长连续产出天数
    let longest = 0, run = 0
    for (const c of inYear) {
      if (c.words > 0) { run++; if (run > longest) longest = run } else run = 0
    }
    return { cells, weeks, months, total, wroteDays, best, longest }
  }, [calYear, statMap])

  const todayStr = todayKey(new Date())
  // 连续打卡：从今天（或昨天）往前数有产出的连续天数
  let streak = 0
  {
    const cur = new Date()
    if ((statMap.get(todayStr) ?? 0) === 0) cur.setDate(cur.getDate() - 1) // 今天还没写不打断打卡，从昨天起算
    for (;;) {
      const w = statMap.get(todayKey(cur)) ?? 0
      if (w > 0) { streak++; cur.setDate(cur.getDate() - 1) } else break
    }
  }
  // 热力图：从「近 26 周」改为**按年**（v3.1.2 · 主人拍板 C 方案：年度热力图撑满 + 右栏年度数字）。
  // 色阶最低档从 /20 提到 /40：浅色主题（护眼/羊皮卷）下 amber 低透明度与近白背景对比度不足 1.6:1，
  // 有产出的格子看起来和空格子一样，热力图等于失效。四档仍保留递进关系。
  //
  // 🔴 档位是**单一判据**，色阶与「纯黑白」下的线型标记都由它派生（2026-10-16 全量审计）：
  //    mono 主题会把 `bg-amber/N` 与 `bg-ink-800` 一起回收成纯白 ⇒ 四档底色塌成一档、
  //    热力图彻底失效。故除颜色外再输出 `data-heat`，由 `index.css` 的 mono 段用
  //    **线型 / 粗细 / 填充**区分（P0-D 验收第 4 条：图表用线型、符号或文字区分信息）。
  const heatLevel = (w: number) => (w === 0 ? 0 : w < 500 ? 1 : w < 1500 ? 2 : w < 3000 ? 3 : 4)
  const heatColor = (w: number) =>
    ['bg-ink-800', 'bg-amber/40', 'bg-amber/60', 'bg-amber/80', 'bg-amber'][heatLevel(w)]

  return (
    <Panel className="mb-6">
      <div className="flex flex-wrap items-center gap-6 mb-4">
        <h2 className="text-13 font-semibold text-ink-100 flex items-center gap-2">
          <CalendarDays size={14} className="text-amber" /> 码字日历
          <HelpPopover title="码字日历怎么看" width="21rem">
            {'完全自动记录：只要在正文编辑器里写字并保存，当天产出就会计入（删字也算变动量）。\n\n· 今日 xx 字：今天的净产出；\n· 连续码字：从今天（今天还没写则从昨天）往前数连续有产出的天数，断一天归零；\n· 年度热力图：一整年每天一格（周一开头、列＝周），颜色越亮当天写得越多（<500 / <1500 / <3000 / 3000+ 四档），鼠标悬停看具体字数；\n· 「‹ 2026 ›」切换年份；\n· 右侧年度指标：全年总产量 / 打卡天数与打卡率 / 年内最长连续 / 最佳单日。\n\n用它盯「手感」和断更风险，比看总字数更有用。'}
          </HelpPopover>
        </h2>
        {/* 今日产出 */}
        <div className="flex items-center gap-3">
          <div>
            <div className="text-12 text-ink-100 font-semibold">
              今日 {todayWords.toLocaleString()} 字
            </div>
          </div>
        </div>
        {/* 连续打卡 + 本周周报 */}
        <div className="flex items-center gap-3 ml-auto">
          {onOpenWeeklyReport && (
            <Button variant="secondary" size="xs" onClick={onOpenWeeklyReport} title="查看本书本周码字净增、上周对比与活跃日统计（与码字日历同源）">
              本周周报
            </Button>
          )}
          <div className="flex items-center gap-2">
            <Zap size={15} className={streak > 0 ? 'text-amber' : 'text-ink-600'} />
            <div>
              <div className="text-15 font-bold text-ink-50 leading-none">{streak} <span className="text-11 font-normal text-ink-400">天连续码字</span></div>
              <div className="text-11 text-ink-500 mt-0.5">{todayWords > 0 ? '今日已打卡 ✓' : '今天还没动笔，去写两章？'}</div>
            </div>
          </div>
        </div>
      </div>

      {/* 主人二次调整：四个年度统计**横向一行**（不再竖排右栏）——
          区块高度改由热力图决定，右侧不再撑高、热力图下方也不再留大片空白 */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 mb-2">
            {/* 年份切换用 bare（非定宽图标变体）：带中文 title/aria-label 不会挤成竖排，
                闸 uiUxGuards 只约束 icon-amber/danger/muted 三个定宽变体 */}
            <Button variant="bare" onClick={() => setCalYear(y => y - 1)} title="上一年" aria-label="上一年" className="px-1.5 py-1 rounded border border-ink-700 text-ink-300 hover:text-amber hover:border-amber/40">
              <ChevronLeft size={14} />
            </Button>
            <span className="text-13 font-semibold text-ink-100 tabular-nums">{calYear} 年</span>
            <Button variant="bare" onClick={() => setCalYear(y => Math.min(thisYear, y + 1))} disabled={calYear >= thisYear} title="下一年" aria-label="下一年" className="px-1.5 py-1 rounded border border-ink-700 text-ink-300 hover:text-amber hover:border-amber/40 disabled:opacity-40">
              <ChevronRight size={14} />
            </Button>
            {calYear !== thisYear && (
              <Button variant="bare" className="ml-1 text-11 text-amber" onClick={() => setCalYear(thisYear)}>回到今年</Button>
            )}
            {/* 年度统计：横向一行，label + 值 + 备注并列；窄窗口自动换行 */}
            <div className="ml-auto flex flex-wrap items-center gap-x-5 gap-y-1">
              {[
                { k: '全年产量', v: fmtWords(yearGrid.total), s: `${calYear} 年累计` },
                { k: '打卡天数', v: `${yearGrid.wroteDays} 天`, s: `打卡率 ${Math.round(yearGrid.wroteDays / (isLeapYear(calYear) ? 366 : 365) * 100)}%` },
                { k: '最长连续', v: `${yearGrid.longest} 天`, s: '年内最长' },
                { k: '最佳单日', v: `${yearGrid.best.words.toLocaleString()} 字`, s: yearGrid.best.date || '暂无记录' },
              ].map(c => (
                <div key={c.k} className="flex items-baseline gap-1.5" title={c.k + '：' + c.s}>
                  <span className="text-11 text-ink-500">{c.k}</span>
                  <span className="text-13 font-bold text-ink-50 tabular-nums">{c.v}</span>
                  <span className="text-11 text-ink-500 hidden sm:inline">{c.s}</span>
                </div>
              ))}
            </div>
          </div>
          {/* 月标签行：与热力网格同列宽，每月 1 日所在列打标 */}
          <div className="grid pb-1" style={{ gridTemplateColumns: `repeat(${yearGrid.weeks}, minmax(0, 1fr))` }}>
            {Array.from({ length: yearGrid.weeks }, (_, w) => {
              const lab = yearGrid.months.find(m => m.col === w)
              return <div key={w} className="text-10 text-ink-600 leading-none truncate">{lab ? lab.label : ''}</div>
            })}
          </div>
          {/* 热力网格：列＝周（周一→周日），格子 aspect-square ⇒ 随容器宽度等比方，天然撑满 */}
          <div
            className="grid gap-[3px]"
            style={{
              gridTemplateColumns: `repeat(${yearGrid.weeks}, minmax(0, 1fr))`,
              gridTemplateRows: 'repeat(7, auto)',
              gridAutoFlow: 'column',
            }}
          >
            {yearGrid.cells.map(c => (
              <div
                key={c.date}
                data-heat={c.inYear ? heatLevel(c.words) : -1}
                title={c.inYear ? `${c.date}：${c.words} 字` : c.date}
                className={`aspect-square w-full rounded-[2px] transition-colors ${c.inYear ? heatColor(c.words) : 'bg-transparent'} ${c.date === todayStr ? 'ring-1 ring-amber/70' : ''} hover:ring-1 hover:ring-amber/60`}
              />
            ))}
          </div>
          <div className="flex items-center gap-1.5 mt-2 text-11 text-ink-500">
            <span>少</span>
            <span data-heat={0} className="w-2.5 h-2.5 rounded-[2px] bg-ink-800 inline-block" />
            <span data-heat={1} className="w-2.5 h-2.5 rounded-[2px] bg-amber/40 inline-block" />
            <span data-heat={2} className="w-2.5 h-2.5 rounded-[2px] bg-amber/60 inline-block" />
            <span data-heat={3} className="w-2.5 h-2.5 rounded-[2px] bg-amber/80 inline-block" />
            <span data-heat={4} className="w-2.5 h-2.5 rounded-[2px] bg-amber inline-block" />
            <span>多</span>
      </div>
    </Panel>
  )
}
