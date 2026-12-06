import { GitBranch, X } from 'lucide-react'
import { Button } from '@/components/common/Button'

interface PlotCanvasEdgesProps {
  width: number
  height: number
  conns: [string, string][]
  mono: boolean
  connectMode: boolean
  cardCenter: (id: string) => { x: number; y: number }
  onRemoveConn: (idx: number) => void
}

/** 推演画布的 SVG 连线箭头层 */
export function PlotCanvasSvgEdges({
  width,
  height,
  conns,
  mono,
  cardCenter,
}: Pick<PlotCanvasEdgesProps, 'width' | 'height' | 'conns' | 'mono' | 'cardCenter'>) {
  return (
    <svg className="absolute inset-0 pointer-events-none" width={width} height={height}>
      <defs>
        <marker id="pc-arrow" markerWidth="10" markerHeight="10" refX="8" refY="3" orient="auto" markerUnits="strokeWidth">
          {/* 主题化连线色（表现属性不解析 var()，故走 style） */}
          <path d="M0,0 L8,3 L0,6 Z" style={{ fill: 'rgb(var(--graph-edge-label))' }} />
        </marker>
      </defs>
      {conns.map(([a, b], i) => {
        const pa = cardCenter(a)
        const pb = cardCenter(b)
        const mx = (pa.x + pb.x) / 2
        return (
          <path
            key={i}
            d={`M ${pa.x} ${pa.y} C ${mx} ${pa.y}, ${mx} ${pb.y}, ${pb.x} ${pb.y}`}
            style={{ stroke: 'rgb(var(--graph-edge-label))' }}
            strokeWidth={2}
            fill="none"
            markerEnd="url(#pc-arrow)"
            strokeOpacity={mono ? 1 : 0.7}
          />
        )
      })}
    </svg>
  )
}

/** 推演画布连线中点删除按钮（悬停显示；连接模式下常显） */
export function PlotCanvasConnHandles({
  conns,
  connectMode,
  cardCenter,
  onRemoveConn,
}: Pick<PlotCanvasEdgesProps, 'conns' | 'connectMode' | 'cardCenter' | 'onRemoveConn'>) {
  return (
    <>
      {conns.map(([a, b], i) => {
        const pa = cardCenter(a)
        const pb = cardCenter(b)
        const mx = (pa.x + pb.x) / 2
        const my = (pa.y + pb.y) / 2
        return (
          <Button
            variant="bare"
            key={`del-${i}`}
            onPointerDown={e => { e.stopPropagation(); onRemoveConn(i) }}
            title="取消这条推演链"
            className={`absolute w-5 h-5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-ink-800 border border-ink-600 text-ink-300 hover:text-danger hover:border-red-400 flex items-center justify-center ${connectMode ? 'opacity-100' : 'opacity-0 hover:opacity-100'}`}
            style={{ left: mx, top: my, pointerEvents: 'auto' }}
          >
            <X size={11} />
          </Button>
        )
      })}
    </>
  )
}

/** 推演画布无卡片时的空态提示 */
export function PlotCanvasEmptyState() {
  return (
    <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
      <div className="text-center text-ink-500 text-sm max-w-sm">
        <GitBranch size={28} className="mx-auto mb-2 opacity-50" />
        左侧选择章节 → 点「生成推演」<br />AI 会把本章写作简报升级成可拖拽、可连线的结构化卡片
        <div className="text-11 text-ink-600 mt-2">卡片多到超出一屏时，画布会自动扩展并出现滚动条；按住左键拖动空白处即可平移。</div>
      </div>
    </div>
  )
}
