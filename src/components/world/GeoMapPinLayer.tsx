/**
 * 地图编辑 · 图钉层（4.0 · Phase B 从 GeoMapEditor 抽出的展示组件）
 *
 * 渲染六边形模式下的图钉图形与名称；拖动预览位置由调用方合并进 pins；关联地点失效用虚线描边提示。
 * 纯图片模式不渲染本层（调用方控制）；画笔 / 橡皮 / 标尺工具下不拦截指针（点击穿透去涂格/取点）。
 */
import type { PointerEvent as RPointerEvent } from 'react'
import type { GeoMapPin } from '@/components/world/geoMapPins'

export default function GeoMapPinLayer({
  pins, selectedPinId, danglingPinIds, kSafe, mono, monoInk, interactive, onPinPointerDown,
}: {
  pins: GeoMapPin[]
  selectedPinId: string | null
  danglingPinIds: Set<string>
  kSafe: number
  mono: boolean
  monoInk: string
  interactive: boolean
  onPinPointerDown: (e: RPointerEvent<SVGGElement>, pinId: string) => void
}) {
  return (
    <g data-layer="map-pins">
      {pins.map(pin => {
        const dangling = danglingPinIds.has(pin.id)
        const isSel = selectedPinId === pin.id
        const s1 = 1 / kSafe
        const label = pin.name.length > 12 ? pin.name.slice(0, 12) + '…' : pin.name
        const col = mono ? monoInk : 'rgb(var(--amber))'
        return (
          <g key={pin.id} data-pin-id={pin.id}
            data-hover-title={`${pin.name}${dangling ? '（关联地点已不存在）' : ''}`}
            transform={`translate(${pin.x} ${pin.y})`}
            onPointerDown={e => onPinPointerDown(e, pin.id)}
            pointerEvents={interactive ? 'auto' : 'none'}
            style={{ cursor: interactive ? 'grab' : 'crosshair' }}>
            {/* 扩大点击热区：图钉本体很小，透明圆不参与绘制但可拖拽（画笔/标尺下随父层禁用） */}
            <circle cx={0} cy={-8 * s1} r={14 * s1} fill="none" stroke="none" pointerEvents={interactive ? 'all' : 'none'} />
            {isSel && (
              <circle cx={0} cy={0} r={13 * s1} fill="none" style={{ stroke: col }}
                strokeWidth={1.4 * s1} strokeDasharray={`${3 * s1} ${2 * s1}`} />
            )}
            <path
              d={`M 0 0 L ${-4.4 * s1} ${-8.6 * s1} A ${6 * s1} ${6 * s1} 0 1 1 ${4.4 * s1} ${-8.6 * s1} Z`}
              style={{
                fill: mono ? 'rgb(var(--ink-900))' : 'rgb(var(--amber))',
                stroke: mono ? monoInk : 'rgb(var(--ink-900))',
              }}
              strokeWidth={1.2 * s1}
              strokeDasharray={dangling ? `${2.4 * s1} ${1.8 * s1}` : undefined} />
            <circle cx={0} cy={-10.5 * s1} r={2.1 * s1}
              style={{ fill: mono ? monoInk : 'rgb(var(--ink-900))' }} />
            <text x={0} y={5 * s1} textAnchor="middle" dominantBaseline="hanging"
              fontSize={11 * s1} fontWeight={isSel ? 700 : 500} pointerEvents="none"
              style={{
                fill: mono ? monoInk : 'rgb(var(--ink-100))',
                paintOrder: 'stroke', stroke: 'rgb(var(--graph-halo))', strokeWidth: 3 * s1,
              }}>
              {label}
            </text>
          </g>
        )
      })}
    </g>
  )
}
