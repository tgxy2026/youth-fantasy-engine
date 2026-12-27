import { GitBranch, X } from 'lucide-react'
import { Button } from '@/components/common/Button'
import {
  CONN_KIND_META, CONN_KIND_ORDER, buildOrthogonalEdgePath, computeConnOffsets, connKindOf,
  type PlotConn,
} from '@/lib/outline/plotEdgeRoute'

interface PlotCanvasEdgesProps {
  width: number
  height: number
  conns: PlotConn[]
  mono: boolean
  connectMode: boolean
  cardCenter: (id: string) => { x: number; y: number }
  onRemoveConn: (idx: number) => void
  onCycleConnKind?: (idx: number) => void
}

/** 推演画布的 SVG 正交圆角连线箭头层（按因果 / 分支 / 回环区分配色与线型） */
export function PlotCanvasSvgEdges({
  width,
  height,
  conns,
  mono,
  cardCenter,
}: Pick<PlotCanvasEdgesProps, 'width' | 'height' | 'conns' | 'mono' | 'cardCenter'>) {
  const offsets = computeConnOffsets(conns)
  return (
    <svg className="absolute inset-0 pointer-events-none" width={width} height={height}>
      <defs>
        {CONN_KIND_ORDER.map(kind => {
          const fill = mono ? 'rgb(var(--ink-100))' : CONN_KIND_META[kind].color
          return (
            <marker
              key={kind}
              id={`pc-arrow-${kind}`}
              markerWidth="10"
              markerHeight="10"
              refX="8"
              refY="3"
              orient="auto"
              markerUnits="strokeWidth"
            >
              {/* 主题化连线色（表现属性不解析 var()，故走 style） */}
              <path d="M0,0 L8,3 L0,6 Z" style={{ fill }} />
            </marker>
          )
        })}
      </defs>
      {conns.map((conn, i) => {
        const [a, b] = conn
        const kind = connKindOf(conn)
        const meta = CONN_KIND_META[kind]
        const pa = cardCenter(a)
        const pb = cardCenter(b)
        const { d } = buildOrthogonalEdgePath(pa, pb, offsets[i] ?? 0)
        const stroke = mono ? 'rgb(var(--ink-100))' : meta.color
        return (
          <path
            key={i}
            d={d}
            style={{ stroke }}
            strokeWidth={2}
            strokeDasharray={meta.dash}
            fill="none"
            markerEnd={`url(#pc-arrow-${kind})`}
            strokeOpacity={mono ? 1 : 0.85}
          />
        )
      })}
    </svg>
  )
}

/** 推演画布连线中点手柄：悬停或连接模式下显示逻辑关系切换徽章与删除按钮 */
export function PlotCanvasConnHandles({
  conns,
  connectMode,
  cardCenter,
  onRemoveConn,
  onCycleConnKind,
}: Pick<PlotCanvasEdgesProps, 'conns' | 'connectMode' | 'cardCenter' | 'onRemoveConn' | 'onCycleConnKind'>) {
  const offsets = computeConnOffsets(conns)
  return (
    <>
      {conns.map((conn, i) => {
        const [a, b] = conn
        const kind = connKindOf(conn)
        const meta = CONN_KIND_META[kind]
        const pa = cardCenter(a)
        const pb = cardCenter(b)
        const { mx, my } = buildOrthogonalEdgePath(pa, pb, offsets[i] ?? 0)
        return (
          <div
            key={`edge-ctrl-${i}`}
            className={`group/edge absolute -translate-x-1/2 -translate-y-1/2 flex items-center gap-1 transition-opacity ${connectMode ? 'opacity-100' : 'opacity-0 hover:opacity-100 focus-within:opacity-100'}`}
            style={{ left: mx, top: my, pointerEvents: 'auto' }}
          >
            {onCycleConnKind && (
              <button
                type="button"
                onPointerDown={e => e.stopPropagation()}
                onClick={e => { e.stopPropagation(); onCycleConnKind(i) }}
                title="点击切换连线逻辑关系（因果 → 分支 → 回环）"
                className="px-1.5 py-0.5 rounded bg-ink-850/95 border border-ink-600 text-11 text-ink-200 hover:border-amber/60 whitespace-nowrap shadow-sm"
                style={{ color: meta.color }}
              >
                {meta.label}
              </button>
            )}
            <Button
              variant="bare"
              onPointerDown={e => e.stopPropagation()}
              onClick={e => { e.stopPropagation(); onRemoveConn(i) }}
              title="取消这条推演链"
              aria-label="取消这条推演链"
              className="w-5 h-5 rounded-full bg-ink-800 border border-ink-600 text-ink-300 hover:text-danger hover:border-red-400 flex items-center justify-center"
            >
              <X size={11} />
            </Button>
          </div>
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
