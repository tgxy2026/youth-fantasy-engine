import { useMemo, useState } from 'react'
import { useMonoTheme } from '@/lib/settings/useMonoTheme'
import { monoDashLookup } from '@/lib/settings/monoMarks'
import type { TableRow, TabDef, CalendarDef, CalendarRule } from '@/lib/types'
import { DEFAULT_CALENDAR_RULE, formatSpanDays, formatStoryRange, assignOverlapColors, interpolateX, spanLinePath, storyDateKey, storySpanDays } from '@/lib/app/storyDate'
import {
  buildTimelineDotsWithTail,
  formatTimelineRange,
  groupEventsByKey,
  resolveCalValue,
  TIMELINE_COLORS,
  timelineBreakInfo,
  TIMELINE_SLOT_W,
  useTimelinePositions,
} from '@/components/outline/useTimelinePositions'
import { Calendar, Users, X, AlarmClock, Layers } from 'lucide-react'
import { Modal } from '@/components/dialogs/Modal'
import { Button } from '@/components/common/Button'
import { usePersistedEnum } from '@/lib/settings/uiPrefs'

const COLORS = TIMELINE_COLORS.slice(0, 6)

interface Evt {
  id: string
  code: string
  title: string
  calName: string
  /** 发生时间（起点） */
  time: string
  /** 结束时间（终点；与起点相同 = 时间点事件） */
  end: string
  /** 持续天数：0=同一天；null=填不全算不出；负数=填反了（要警示，不静默纠正） */
  span: number | null
  /** 上级事件（来源：《历史事件》「上级」列）—— 在卡片上标出隶属关系 */
  upper: string
  ago: string
  truth: string
  legend: string
  who: string
  impact: string
  status: string
  foreshadow: string
  mentioned: string
  remark: string
  key: number
}

interface Props {
  rows: TableRow[]
  tab: TabDef
  calendars: CalendarDef[]
  /** 一年几个月 / 每月几天 —— 持续天数按它换算（不给则按默认 12×30） */
  calendarRule?: CalendarRule
}

const STATUS_STYLE: Record<string, string> = {
  '已定稿': 'bg-success/15 text-success',
  '待补充': 'bg-amber/15 text-amber',
  '已变更': 'bg-rose-500/15 text-rose-300',
}

// 单行水平轴布局常量（2026-09-24 · 主人哥哥定版：蛇形取消，全部水平；
// 二次定版：持续线条移到**轴上方**、尖角向下指轴，卡片留在轴下，靠同色对应）
const SLOT_W = TIMELINE_SLOT_W
const POINT_R = 9
const CARD_W = 210
const BRACKET_DEPTH = 18
/** 同一起点多条线条之间的深度间隔（第 j 条 = DEPTH + j*STEP，向轴上方依次外扩） */
const BRACKET_STEP = 12
/** 单张卡片估高（标题两行 + 区间 + 时长 + 人物 + 状态），用于竖排堆叠的画布总高 */
// 🔴 2.4.4 六维审计：估高要**保守**（实卡含历法名+区间行可换行）——估小了画布总高不足，
// 外层 overflow-auto 会把最后一张卡的底部裁掉。宁可多留白。
const CARD_MAX_H = 150

export default function HistoryTimeline({ rows, calendars, calendarRule = DEFAULT_CALENDAR_RULE }: Props) {
  /** 同 StoryTimeline（3.1.1 第四轮审计）：mono 下语义色 → 线型，透明度一律收 1 */
  const mono = useMonoTheme()
  const monoDash = useMemo(() => monoDashLookup(COLORS.map((_, i) => String(i))), [])
  const monoInk = 'rgb(var(--ink-100))'
  const [hover, setHover] = useState<string | null>(null)
  const [filterStatus, setFilterStatus] = usePersistedEnum<'all' | '已定稿' | '待补充' | '已变更'>(
    'history-timeline-status-filter', ['all', '已定稿', '待补充', '已变更'], 'all',
  )
  const [selected, setSelected] = useState<Evt | null>(null)
  /** 横轴间距模式（2.7.2）：等距（默认，零回归）/ 等比（按真实时间差 + 超长空档封顶） */
  const [scale, setScale] = usePersistedEnum<'even' | 'proportional'>(
    'history-timeline-scale', ['even', 'proportional'], 'even',
  )

  const rangeLabel = formatTimelineRange

  const data = useMemo(() => {
    const filtered = rows.filter(r => {
      if (filterStatus === 'all') return true
      return (r.data['状态'] ?? '') === filterStatus
    })
    return filtered
      .map(r => {
        const calName = r.data['历法'] ?? ''
        const time = r.data['发生时间'] ?? ''
        const end = r.data['结束时间'] ?? ''
        const tk = storyDateKey(time)
        const key = resolveCalValue(calendars, calName) * 1e10 + (isFinite(tk) ? tk : Number.POSITIVE_INFINITY)
        return {
          id: r.id,
          code: r.data['编号'] ?? '',
          title: r.data['事件名称'] ?? '',
          calName,
          time,
          end,
          span: storySpanDays(calendarRule, time, end),
          upper: r.data['上级'] ?? '',
          ago: r.data['距今时长'] ?? '',
          truth: r.data['事件经过（真相）'] ?? '',
          legend: r.data['民间流传版本（vs真相）'] ?? '',
          who: r.data['参与者/关联者'] ?? '',
          impact: r.data['影响与后果'] ?? '',
          status: r.data['状态'] ?? '',
          foreshadow: r.data['对应伏笔编号'] ?? '',
          mentioned: r.data['已发布章节是否提及'] ?? '',
          remark: r.data['备注'] ?? '',
          key,
        } as Evt
      })
      .sort((a, b) => a.key - b.key)
  }, [rows, filterStatus, calendars, calendarRule])

  const groups = useMemo(() => groupEventsByKey(data), [data])

  /** 横轴定位（2.7.2「等比」模式，与故事时间轴同口径） */
  const { groupPositions, breakIdx } = useTimelinePositions(groups, scale)

  const groupX = (gi: number) => groupPositions[gi] ?? 0

  /** 插值锚 = 时间点组（组内共享 x）；只取时间可解析的组（key=Infinity 的不能当锚） */
  const dotsWithTail = useMemo(
    () => buildTimelineDotsWithTail(groups, groupPositions, SLOT_W),
    [groups, groupPositions],
  )

  /**
   * 持续时长线段（主人哥哥 2026-09-24 三次定版）：画在轴**上方**，
   * 两端小刻度指着起止在轴上的位置；分层深度按组内序 j（同起点的线依次外扩）。
   *
   * 🔴 颜色 = `assignOverlapColors`（区间图着色）：**相互重叠的线必然不同色**，
   *    互不重叠的线复用色板 —— 此前按组内序取色，示范数据里几根互不重叠的线
   *    全部落到第一色，看起来"颜色根本没区分"（主人哥哥验收指出的正是这个）。
   */
  const brackets = useMemo(() => {
    const geo: { id: string; gi: number; j: number; x0: number; right: number; neg: boolean; label: string }[] = []
    groups.forEach((g, gi) => {
      const x0 = groupPositions[gi] ?? 0
      g.items.forEach((d, j) => {
        if (d.span === null || d.span === 0) return
        // d.key = 历法权重*1e10 + tk(发生时间)，减 tk(发生) 加 tk(结束) ⇒ 同历法的结束键
        const endKey = d.key - storyDateKey(d.time) + storyDateKey(d.end)
        const rawEnd = interpolateX(dotsWithTail, endKey)
        if (rawEnd === null) return
        const lo = Math.min(x0, rawEnd)
        const hi = Math.max(x0, rawEnd)
        const right = Math.max(hi, lo + 24)   // 太短看不清，给最小可视宽度
        geo.push({
          id: d.id, gi, j, x0, right,
          neg: d.span < 0,
          label: `${formatStoryRange(d.time, d.end)}（持续 ${formatSpanDays(Math.abs(d.span))}）`,
        })
      })
    })
    // 贪心着色：重叠线不同色（输入顺序与 geo 对齐）
    const colors = assignOverlapColors(geo.map(s => ({ x0: Math.min(s.x0, s.right), right: Math.max(s.x0, s.right) })))
    return geo.map((s, i) => ({ ...s, colorIdx: colors[i] }))
  }, [groups, dotsWithTail, groupPositions])
  const bracketById = useMemo(
    () => new Map(brackets.map(b => [b.id, b])),
    [brackets],
  )

  const calLegend = [...calendars].sort((a, b) => a.value - b.value)
    .map(c => `${c.name}(${c.value})`).join(' → ')

  /**
   * 轴的 y 位置：轴**上方**要给分层线条留出空间（第 j 条 = DEPTH + j*STEP），
   * 线移到轴上之后，卡片堆顶统一回到轴下 10px，不再按线条深度错开。
   */
  const maxJ = brackets.reduce((m, b) => Math.max(m, b.j), -1)
  const axisY = maxJ >= 0 ? BRACKET_DEPTH + maxJ * BRACKET_STEP + 12 : 14

  const totalW = groupPositions.length
    ? groupPositions[groupPositions.length - 1] + SLOT_W / 2 + 20
    : SLOT_W
  const maxStack = groups.reduce((m, grp) => Math.max(m, grp.items.length), 1)
  const totalH = axisY + 10 + maxStack * CARD_MAX_H + 16

  const detail = (e: Evt) =>
    ([
      e.code && ['编号', e.code],
      e.calName && ['历法', e.calName],
      e.time && ['发生时间', e.time],
      e.end && ['结束时间', e.end],
      (e.span !== null && e.span !== 0) && ['持续时长', `${formatSpanDays(e.span)}${e.span < 0 ? '（结束早于开始，请核对）' : ''}`],
      e.ago && ['距今时长', e.ago],
      e.upper && ['上级事件', e.upper],
      e.status && ['状态', e.status],
      e.truth && ['真相', e.truth],
      e.legend && ['民间流传（vs 真相）', e.legend],
      e.who && ['参与者 / 关联者', e.who],
      e.impact && ['影响与后果', e.impact],
      e.foreshadow && ['对应伏笔编号', e.foreshadow],
      e.mentioned && ['已发布章节是否提及', e.mentioned],
      e.remark && ['备注', e.remark],
    ].filter(Boolean) as [string, string][])

  return (
    <div className="page-enter">
      {/* 工具条 */}
      <div className="mb-4 flex items-center gap-3 flex-wrap">
        <div className="text-12 text-ink-400">
          共 <span className="text-amber font-semibold">{data.length}</span> 个事件
          {calLegend && <>，历法顺序：<span className="text-ink-200">{calLegend}</span></>}
        </div>
        {calendars.length > 1 && (
          <span className="text-10 text-ink-500">（历法顺序：按「历法」列数值排列）</span>
        )}
        <span className="text-10 text-ink-500">
          （同一时间点的事件共用一个圆点、卡片竖排；持续时段用彩色线条标在轴上方，线条颜色与卡片左缘色条对应）
        </span>
        <div className="flex items-center gap-1">
          <span className="text-11 text-ink-500 mr-1">间距：</span>
          {([['even', '等距'], ['proportional', '按时间']] as const).map(([v, label]) => (
            <Button variant="toggle" selected={scale === v}
              key={v}
              onClick={() => setScale(v)}
              className="py-0.5 rounded-md border hover:text-ink-200"
              title={v === 'proportional' ? '按真实时间差排布；超长空档会自动压缩并以 ⟋⟋ 标出' : '所有时间点等距排列'}
            >
              {label}
            </Button>
          ))}
        </div>
        {scale === 'proportional' && breakIdx.length > 0 && (
          <span className="text-10 text-amber/80">
            已压缩 {breakIdx.length} 处超长空档（轴上 ⟋⟋ 处，悬停看真实跨度）
          </span>
        )}
        <div className="flex items-center gap-1 ml-auto">
          <span className="text-11 text-ink-500 mr-1">状态筛选：</span>
          {(['all', '已定稿', '待补充', '已变更'] as const).map(s => (
            <Button variant="toggle" selected={filterStatus === s}
              key={s}
              onClick={() => setFilterStatus(s)}
              className="py-0.5 rounded-md border hover:text-ink-200"
            >
              {s === 'all' ? '全部' : s}
            </Button>
          ))}
        </div>
      </div>

      {/* 时间轴画布（单行水平轴：横向滚动；点击线条 / 卡片 / 圆点弹窗看详情） */}
      <div className="relative overflow-auto" style={{ maxHeight: totalH + 40 }}>
        <div className="relative" style={{ width: totalW, height: totalH }}>
          {/* 水平主轴 + 时长线条（轴上方，分层换色） */}
          <svg className="absolute inset-0" width={totalW} height={totalH} style={{ zIndex: 0, overflow: 'visible' }}>
            {/* 轴体升级（2026-10-02）：底层浅色宽带 + 上层亮线 —— 旧版只有一条 1.5px 灰线，
                轴几乎没有存在感；双层让「时间轴」本身立起来。 */}
            {/* mono 下宽带融进白底（严格二值没有「浅色带」这一档），轴体只留上层纯黑亮线 */}
            <line x1={20} y1={axisY} x2={totalW - 20} y2={axisY} data-tl-axis="1"
              style={{ stroke: mono ? 'rgb(var(--ink-950))' : 'rgb(var(--ink-600) / 0.18)' }} strokeWidth={8} strokeLinecap="round" />
            <line x1={20} y1={axisY} x2={totalW - 20} y2={axisY} style={{ stroke: mono ? 'rgb(var(--ink-100))' : 'rgb(var(--ink-500) / 0.6)' }} strokeWidth={2} strokeLinecap="round" />
            {/* 时间刻度：每个时间点组一根短竖线，让轴有「可丈量」的质感 */}
            {groups.map((_, gi) => (
              <line key={`tick-${gi}`} x1={groupX(gi)} y1={axisY - 6} x2={groupX(gi)} y2={axisY + 6} style={{ stroke: mono ? 'rgb(var(--ink-100))' : 'rgb(var(--ink-400) / 0.4)' }} strokeWidth={1} />
            ))}
            {/* 等比模式：被压缩的超长空档 —— 轴上画断裂符 ⟋⟋ + 真实跨度（诚实标注，不假装等比） */}
            {breakIdx.map(bi => {
              const xm = (groupX(bi) + groupX(bi + 1)) / 2
              const { text: txt, tooltip } = timelineBreakInfo(groups, bi, calendarRule)
              const w = txt.length * 6.4 + 12
              return (
                <g key={`brk-${bi}`} data-hover-title={tooltip}>
                  <path
                    d={`M ${xm - 7} ${axisY + 7} L ${xm + 0.5} ${axisY - 7} M ${xm - 0.5} ${axisY + 7} L ${xm + 7} ${axisY - 7}`}
                    fill="none" style={{ stroke: 'rgb(var(--graph-accent))' }} strokeWidth={1.6} strokeLinecap="round" pointerEvents="none"
                  />
                  <rect x={xm - w / 2} y={axisY - 22} width={w} height={13} rx={4} style={{ fill: mono ? 'rgb(var(--ink-950))' : 'rgb(var(--ink-900) / 0.85)' }} pointerEvents="none" />
                  <text x={xm} y={axisY - 12} textAnchor="middle" fontSize={9} style={{ fill: 'rgb(var(--ink-300))' }} pointerEvents="none">{txt}</text>
                  <rect x={xm - w / 2} y={axisY - 24} width={w} height={20} fill="transparent" style={{ cursor: 'help' }} />
                </g>
              )
            })}
            {brackets.map(b => {
              const on = hover === b.id || selected?.id === b.id
              const color = COLORS[b.colorIdx % COLORS.length]
              const path = spanLinePath(b.x0, b.right, axisY, BRACKET_DEPTH + b.j * BRACKET_STEP, 'up')
              return (
                <path
                  key={`bk-${b.id}`}
                  data-hover-title={b.label}
                  d={path}
                  fill="none"
                  className={mono ? undefined : (b.neg ? 'stroke-rose-400' : color.stroke)}
                  // mono 下：色相 → 线型（负数年份用更密的短划），悬停 → 线宽（不用透明度）
                  style={mono ? { stroke: monoInk, cursor: 'pointer' } : { cursor: 'pointer' }}
                  strokeDasharray={mono ? (b.neg ? '2 3' : monoDash(String(b.colorIdx % COLORS.length))) : undefined}
                  strokeWidth={mono ? (on ? 3 : 1.6) : (on ? 2.5 : 2)}
                  strokeOpacity={mono ? 1 : (on ? 0.95 : 0.6)}
                  strokeLinecap="round"
                  onClick={() => {
                    const hit = data.find(x => x.id === b.id)
                    if (hit) setSelected(hit)
                  }}
                  onMouseEnter={() => setHover(b.id)}
                  onMouseLeave={() => setHover(null)}
                />
              )
            })}
          </svg>

          {/* 事件卡片：同一时间点一组、竖向堆叠；有持续时段的卡片，左缘色条与它的轴上线条同色 */}
          {groups.map((g, gi) => (
            <div
              key={`grp-${gi}-${g.key}`}
              className="absolute flex flex-col gap-2"
              style={{
                left: Math.min(Math.max(groupX(gi) - CARD_W / 2, 4), Math.max(4, totalW - CARD_W - 4)),
                top: axisY + 10,
                width: CARD_W, zIndex: 10,
              }}
            >
              {g.items.map((d) => {
                const bk = bracketById.get(d.id)
                const color = bk ? COLORS[bk.colorIdx % COLORS.length] : null
                const barCls = color ? color.bar : 'border-ink-600'
                const textCls = color ? color.text : 'text-ink-300'
                const active = hover === d.id || selected?.id === d.id
                return (
                  <div
                    key={d.id}
                    className={`border-l-4 ${barCls}`}
                    onMouseEnter={() => setHover(d.id)}
                    onMouseLeave={() => setHover(null)}
                  >
                    <div
                      onClick={() => setSelected(d)}
                      className={`bg-ink-850 border border-l-0 rounded-lg p-2.5 cursor-pointer transition-[border-color,background-color,box-shadow] duration-150
                        ${active && color ? `${color.ring} ring-2 border-amber/40` : 'border-ink-700 hover:border-ink-600'}`}
                    >
                      <div className={`text-10 ${textCls} font-semibold mb-0.5 flex items-center gap-1`}>
                        <Calendar size={9} /> {d.time ? rangeLabel(d, d.calName) : '时间未定'}
                      </div>
                      <div className="text-12 text-ink-100 font-semibold leading-snug line-clamp-2">
                        {d.title || '（未命名事件）'}
                      </div>
                      {/* 持续时长：填反了（负数）也照实显示并标红 —— 那是设定冲突，要让人看见 */}
                      {d.span !== null && d.span !== 0 && (
                        <div className={`mt-1 text-10 flex items-center gap-1 ${d.span < 0 ? 'text-rose-300' : 'text-ink-400'}`}>
                          <AlarmClock size={9} />
                          {d.span < 0 ? `结束早于开始 ${formatSpanDays(Math.abs(d.span))}（请核对）` : `持续 ${formatSpanDays(d.span)}`}
                        </div>
                      )}
                      {d.who && (
                        <div className="mt-1.5 text-10 text-ink-400 flex items-center gap-1">
                          <Users size={9} /> <span className="truncate">{d.who}</span>
                        </div>
                      )}
                      {d.upper && (
                        <div className="mt-1 text-10 text-ink-500 flex items-center gap-1">
                          <Layers size={9} /> <span className="truncate">隶属：{d.upper}</span>
                        </div>
                      )}
                      {d.status && (
                        <div className="mt-1.5">
                          <span className={`text-11 px-1.5 py-0.5 rounded ${STATUS_STYLE[d.status] ?? 'bg-ink-700 text-ink-300'}`}>{d.status}</span>
                        </div>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
          ))}

          {/* 时间点圆点（每组一个，落在水平轴线上） */}
          {groups.map((g, gi) => {
            const active = g.items.some(d => hover === d.id || selected?.id === d.id)
            return (
              <div
                key={`dot-${gi}-${g.key}`}
                className={`absolute rounded-full bg-amber ring-4 ring-ink-900 transition-[transform,background-color] duration-150 ${active ? 'scale-125' : ''}`}
                style={{ left: groupX(gi) - POINT_R, top: axisY - POINT_R, width: POINT_R * 2, height: POINT_R * 2, zIndex: 11 }}
              />
            )
          })}
        </div>
      </div>

      {/* 事件详情弹窗 */}
      {selected && (
        <Modal open onClose={() => setSelected(null)} hideHeader ariaLabel="历史事件详情" width={480} maxHeight="85vh" bodyClassName="!p-0">
          {/* 🔴 2.4.4 六维审计：Modal 的 body 不是 flex 容器 —— 自绘头部必须自带 flex 行，
              否则 flex-1 / shrink-0 全部失效（关闭按钮换行、长标题不截断） */}
          <div className="flex items-start gap-2 p-3">
              <div className="flex-1 min-w-0">
                <div className="text-10 text-amber font-semibold mb-0.5">
                  {selected.time ? rangeLabel(selected, selected.calName) : '时间未定'}
                  {selected.calName && <span className="text-ink-500"> · {selected.calName}</span>}
                </div>
                <h3 className="text-16 font-semibold text-ink-50 leading-snug">{selected.title || '（未命名事件）'}</h3>
              </div>
              <Button variant="bare" iconOnly size="xs"
                title="关闭详情"
onClick={() => setSelected(null)}
                className="shrink-0 rounded-lg p-1 text-ink-500 hover:text-ink-200 hover:bg-ink-700 transition-colors"
              ><X size={16} /></Button>
          </div>
            <div className="p-4 space-y-2.5">
              {detail(selected).map(([label, value]) => (
                <div key={label} className="text-12 leading-relaxed">
                  <span className="text-amber/80 font-semibold">{label}：</span>
                  <span className="text-ink-200">{value}</span>
                </div>
              ))}
            </div>
        </Modal>
      )}
    </div>
  )
}
