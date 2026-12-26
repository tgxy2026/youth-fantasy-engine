import { GitBranch, Move, LocateFixed } from 'lucide-react'
import HelpPopover from '@/components/common/HelpPopover'
import { PAGE_DESCRIPTION_CLASS } from '@/components/common/PageHeader'
import AIDataSourceNote from '@/components/ai/AIDataSourceNote'
import { Button } from '@/components/common/Button'
import { monoCardBorder } from '@/lib/settings/monoMarks'

export interface PlotLegendEntry {
  key: string
  label: string
  color: string
}

interface PlotCanvasHeaderProps {
  title: string
  cardCount: number
  connCount: number
  legend: PlotLegendEntry[]
  mono: boolean
  ink: string
  connectMode: boolean
  onToggleConnectMode: () => void
  onResetView?: () => void
}

/** 情节推演页顶部通栏操作区与图例（包在外层 data-guide="page-header" 容器内） */
export function PlotCanvasHeader({
  title,
  cardCount,
  connCount,
  legend,
  mono,
  ink,
  connectMode,
  onToggleConnectMode,
  onResetView,
}: PlotCanvasHeaderProps) {
  return (
    <>
      <div className="flex items-center gap-3 flex-wrap">
        <div className="flex items-center gap-2 min-w-0">
          <GitBranch size={15} className="text-amber shrink-0" />
          <span className="font-semibold text-ink-100">{title}</span>
          <span className="text-11 text-ink-500 ws-num">{cardCount} 张卡片 · {connCount} 条推演链</span>
          <HelpPopover title="情节推演" width="20rem" className="ml-1">
            {'把本章写作简报升级成可拖拽、可连线的结构化推演画布\n\n'
              + '· 左侧勾选章节 → 点「生成推演」，复用颉文姬「本章写作简报」同一 AI 管线，每章生成一列卡片（待办伏笔 / 钩子爽点 / 角色状态 / 下一章衔接）。\n'
              + '· 结构模板：左下角选一套叙事结构，点「按模板铺节点」把节拍铺成紫色卡片（不耗 AI）；与推演卡混排连线，可以对着骨架推演全书走向。\n'
              + '· 拖动卡片自由排布；按住空白处左键拖动可平移画布，卡片多到超出一屏时画布自动扩展并出现滚动条。\n'
              + '· 连接模式：依次点两张卡即可连成一条推演链；鼠标移到连线上点「×」可取消该连线。\n'
              + '· 推演内容会自动保存为项目快照（切换页面 / 重启都不丢失）。「清空推演本」可一键复位。'}
            <AIDataSourceNote feature="plot-canvas" />
          </HelpPopover>
        </div>
        <div className="flex items-center gap-1.5 ml-auto flex-wrap">
          {legend.map((m, idx) => {
            const b = monoCardBorder(idx)
            return (
              <span key={m.key} className="flex items-center gap-1 text-10 text-ink-400">
                {mono
                  ? <span className="w-3 h-3 inline-block rounded-sm" style={{ borderStyle: b.borderStyle, borderWidth: b.borderWidth, borderColor: ink }} />
                  : <span className="w-2.5 h-2.5 rounded-full inline-block" style={{ background: m.color }} />}
                {m.label}
              </span>
            )
          })}
          <span className="flex items-center gap-1 text-10 text-ink-500 border border-ink-700 rounded-md px-1.5 py-1" title="按住鼠标左键拖动空白处即可平移画布">
            <Move size={10} /> 左键拖动平移
          </span>
          {onResetView && cardCount > 0 && (
            <Button
              variant="bare"
              data-touch-control="1"
              onClick={onResetView}
              className="flex items-center gap-1 px-2 py-1 rounded-md border border-ink-700 text-11 text-ink-400 hover:text-amber hover:border-amber/40 transition-colors"
              title="回到首个推演卡片附近"
            >
              <LocateFixed size={11} /> 定位起点
            </Button>
          )}
          <Button
            variant="bare"
            data-touch-control="1"
            onClick={onToggleConnectMode}
            className={`flex items-center gap-1 px-2 py-1 rounded-md border text-11 transition-colors ${connectMode ? 'border-amber/40 text-amber bg-amber/15' : 'border-ink-700 text-ink-400 hover:text-ink-200'}`}
            title="连接模式：依次点两张卡连成推演链；鼠标移到连线上点 × 取消"
          >
            <GitBranch size={11} /> {connectMode ? '连接中…' : '连接模式'}
          </Button>
        </div>
      </div>
      <p className={PAGE_DESCRIPTION_CLASS}>把本章简报铺成可拖拽、可连线的剧情卡片画布。</p>
    </>
  )
}
