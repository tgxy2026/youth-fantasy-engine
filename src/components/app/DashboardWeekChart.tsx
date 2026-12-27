/**
 * 写作面板 · 近 7 日写作字数（手工登记柱状图）（3.8.4 · C1/F5 从 Dashboard 拆出）。
 *
 * 数据来自「写作进度」表的手工登记，只作参考视图；自动统计的权威口径在码字日历。
 */
import { TrendingUp, ChevronRight } from 'lucide-react'
import { Button } from '@/components/common/Button'
import HelpPopover from '@/components/common/HelpPopover'
import Panel from '@/components/common/Panel'
import { todayKey } from '@/lib/app/date'
import type { TableRow } from '@/lib/types'

export default function DashboardWeekChart({
  progress,
  showProgressLink,
  onNavigate,
}: {
  progress: TableRow[]
  showProgressLink: boolean
  onNavigate: (id: string) => void
}) {
  const today = new Date()
  const days: { date: string; words: number }[] = []
  for (let i = 6; i >= 0; i--) {
    const d = new Date(today)
    d.setDate(d.getDate() - i)
    const ds = todayKey(d)
    const rec = progress.find(r => r.data['日期'] === ds)
    const w = rec ? parseInt(rec.data['实际字数'] || '0', 10) || 0 : 0
    days.push({ date: ds, words: w })
  }
  const maxDay = Math.max(...days.map(d => d.words), 1)
  const weekTotal = days.reduce((s, d) => s + d.words, 0)

  return (
    <Panel className="mt-6">
      <h2 className="text-13 font-semibold text-ink-100 mb-4 flex items-center gap-2">
        <TrendingUp size={14} className="text-amber" /> 近 7 日写作字数（手工登记）
        <HelpPopover title="近 7 日写作字数（手工登记）" width="20rem">
          {'柱子高度 = 「写作进度」里当天登记的实际字数，需要手工登记（可写目标字数与实际字数做对比复盘）。\n\n· 这是「参考视图」：上方统计卡与「码字日历」走的是编辑器自动记录（权威口径），本图是你自己登记的计划完成情况 —— 两者口径不同，不必强求一致；\n· 点下方「去登记今日字数」直接跳到进度表。'}
        </HelpPopover>
      </h2>
      {weekTotal === 0 ? (
        <div className="py-12 text-center text-12 text-ink-500">
          在「写作进度」登记每日字数后，这里会出现柱状图
        </div>
      ) : (
        <div className="flex items-end gap-2 h-32">
          {days.map(d => (
            // 整列撑满 h-32：列本身若靠内容撑高，柱子的百分比高度就没有可参照的确定高度 → 塌成 0
            <div key={d.date} className="flex-1 h-full flex flex-col items-center gap-1.5 group">
              {/* 字数常显：原先 opacity-0 要悬停才出现，配合柱子塌陷会被误判为"没数据" */}
              <span className="text-11 text-ink-400 group-hover:text-amber transition-colors ws-num">{d.words}</span>
              {/* 图表区撑满剩余高度，给柱子的百分比高度一个确定的参照父级 */}
              <div className="w-full flex-1 flex items-end border-b border-ink-700/60">
                {/* 柱子用实心 amber：amber/40 在浅色主题（护眼/羊皮卷）下对比度仅约 1.5:1 */}
                <div
                  className="w-full rounded-t bg-amber group-hover:bg-amber-soft transition-[height,background-color] duration-300"
                  style={{ height: `${Math.max((d.words / maxDay) * 100, 2)}%` }}
                />
              </div>
              <span className="text-11 text-ink-500 ws-num">{d.date.slice(5)}</span>
            </div>
          ))}
        </div>
      )}
      {/* 🔴 用 bare + 显式 h-8（2026-10-12 主人反馈「去…按钮被压成竖排」）：
          `icon-amber` 是**定宽图标键**（ICON_SIZE.sm = h-8 w-8 = 32px），
          里面塞「去写作 + 箭头」时宽度不够 ⇒ 文字被挤成一行一个字。
          文字型导航键必须走 bare + 显式 h-8（同 NovelEditorChapterTree 的导出键口径）。 */}
      {/* 🔴 「写作进度」在自定义项目里可能没启用 ⇒ 此时**不渲染**这个入口（2026-10-16 全量审计）。
          原先无条件渲染，而 `onNavigate` 在 App 层被 `tabVisible` 静默 return ——
          按钮摆在那儿、点了毫无反应，正是「绝不静默」要禁的形态。
          过滤口径与下方 quickLinks 的 `hiddenTabIds` 完全一致。 */}
      {showProgressLink && (
        <Button variant="bare" onClick={() => onNavigate('progress')}
          className="mt-4 flex items-center gap-1 h-8 px-2.5 rounded-lg text-11 text-ink-400 hover:text-amber transition-colors">
          去登记今日字数 <ChevronRight size={11} />
        </Button>
      )}
    </Panel>
  )
}
