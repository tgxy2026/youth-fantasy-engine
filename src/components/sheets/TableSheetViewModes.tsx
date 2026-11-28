/**
 * 表格页头的**视图切换器**（从 `TableSheet.tsx` 拆出的，2026-11-28 · 3.8.0 拆分收尾）。
 *
 * 【为什么拆】四种「表格 ⇄ 其它视图」的切换器是同一段 JSX 复制四遍（图鉴 / 时间轴 / 关系图 /
 *   剧情线），加上历法规则按钮共 ~85 行占了页头很大一块。整块搬到独立组件后，
 *   `TableSheet.tsx` 不再被这四段条件渲染撑长。
 *
 * 🔴 搬动时保住的红线：
 *   · 每个切换器都提供「表格」回程键，且当前态高亮用同一套 class；
 *   · 能力判据来自模型（`isAtlasTab` / 页签 id），这里不自己推断；
 *   · 历法规则按钮刻意挂在时间轴切换旁边 —— 排序口径本来就是同一件事的两半；
 *   · 所有按钮 size / class 与同排其它控件一致（uiUxGuards 同排同 size）。
 */
import { Calendar, CalendarClock, GitBranch, Network, Table2, BookOpen } from 'lucide-react'
import { Button } from '@/components/common/Button'
import type { TableViewMode } from '@/components/sheets/tableSheetOrder'

type Args = {
  viewMode: TableViewMode
  setViewMode: (mode: TableViewMode) => void
  isAtlasCapable: boolean
  isTimelineCapable: boolean
  isGraphCapable: boolean
  isStorylineCapable: boolean
  onShowCalRule: () => void
  calendarRule: { monthsPerYear: number; daysPerMonth: number }
}

export default function TableSheetViewModes({
  viewMode, setViewMode, isAtlasCapable, isTimelineCapable, isGraphCapable,
  isStorylineCapable, onShowCalRule, calendarRule,
}: Args) {
  return (
    <>
      {/* 3.1.3：种族生物 / 物品资源的「表格 ⇄ 图鉴」（方案 §3.1；入口只开放 races / items） */}
      {isAtlasCapable && (
        <div className="h-9 flex items-center yfe-surface-2 border border-ink-700/75 rounded-lg p-0.5 ws-control">
          <Button variant="bare"
            onClick={() => setViewMode('table')}
            className={`flex items-center gap-1 px-3 h-7 rounded text-12 transition-colors
              ${viewMode === 'table' ? 'bg-amber/15 text-amber' : 'text-ink-400 hover:text-ink-200'}`}
          >
            <Table2 size={11} /> 表格
          </Button>
          <Button variant="bare"
            onClick={() => setViewMode('atlas')}
            className={`flex items-center gap-1 px-3 h-7 rounded text-12 transition-colors
              ${viewMode === 'atlas' ? 'bg-amber/15 text-amber' : 'text-ink-400 hover:text-ink-200'}`}
            title="图鉴视图：卡片墙浏览，点卡片看完整资料，可就地编辑（与表格共用同一份草稿）"
          >
            <BookOpen size={11} /> 图鉴
          </Button>
        </div>
      )}
      {isTimelineCapable && (
        <div className="h-9 flex items-center yfe-surface-2 border border-ink-700/75 rounded-lg p-0.5 ws-control">
          <Button variant="bare"
            onClick={() => setViewMode('table')}
            className={`flex items-center gap-1 px-3 h-7 rounded text-12 transition-colors
              ${viewMode === 'table' ? 'bg-amber/15 text-amber' : 'text-ink-400 hover:text-ink-200'}`}
          >
            <Table2 size={11} /> 表格
          </Button>
          <Button variant="bare"
            onClick={() => setViewMode('timeline')}
            className={`flex items-center gap-1 px-3 h-7 rounded text-12 transition-colors
              ${viewMode === 'timeline' ? 'bg-amber/15 text-amber' : 'text-ink-400 hover:text-ink-200'}`}
          >
            <Calendar size={11} /> 时间轴
          </Button>
        </div>
      )}
      {/* 历法规则：只有带「故事内时间」列的表（历史事件 / 时间脉络）才需要它。
          ⚠️ 刻意挂在时间轴切换旁边 —— 这两件事本来就是同一件事的两半（排序口径）。 */}
      {isTimelineCapable && (
        <Button variant="secondary" onClick={onShowCalRule}
          className="flex items-center gap-1.5 font-medium shrink-0"
          title={`当前：一年 ${calendarRule.monthsPerYear} 个月 × 每月 ${calendarRule.daysPerMonth} 天（共 ${calendarRule.monthsPerYear * calendarRule.daysPerMonth} 天）。点这里修改 —— 月份与日期的下拉、时间轴的持续时长都按它算`}
        >
          <CalendarClock size={12} /> 历法规则
        </Button>
      )}
      {isGraphCapable && (
        <div className="h-9 flex items-center yfe-surface-2 border border-ink-700/75 rounded-lg p-0.5 ws-control">
          <Button variant="bare"
            onClick={() => setViewMode('table')}
            className={`flex items-center gap-1 px-3 h-7 rounded text-12 transition-colors
              ${viewMode === 'table' ? 'bg-amber/15 text-amber' : 'text-ink-400 hover:text-ink-200'}`}
          >
            <Table2 size={11} /> 表格
          </Button>
          <Button variant="bare"
            onClick={() => setViewMode('graph')}
            className={`flex items-center gap-1 px-3 h-7 rounded text-12 transition-colors
              ${viewMode === 'graph' ? 'bg-amber/15 text-amber' : 'text-ink-400 hover:text-ink-200'}`}
          >
            <Network size={11} /> 关系图
          </Button>
        </div>
      )}
      {isStorylineCapable && (
        <div className="h-9 flex items-center yfe-surface-2 border border-ink-700/75 rounded-lg p-0.5 ws-control">
          <Button variant="bare"
            onClick={() => setViewMode('table')}
            className={`flex items-center gap-1 px-3 h-7 rounded text-12 transition-colors
              ${viewMode === 'table' ? 'bg-amber/15 text-amber' : 'text-ink-400 hover:text-ink-200'}`}
          >
            <Table2 size={11} /> 表格
          </Button>
          <Button variant="bare"
            onClick={() => setViewMode('storyline')}
            className={`flex items-center gap-1 px-3 h-7 rounded text-12 transition-colors
              ${viewMode === 'storyline' ? 'bg-amber/15 text-amber' : 'text-ink-400 hover:text-ink-200'}`}
          >
            <GitBranch size={11} /> 剧情线
          </Button>
        </div>
      )}
    </>
  )
}
