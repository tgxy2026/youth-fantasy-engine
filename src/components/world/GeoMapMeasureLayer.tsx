/**
 * 地图编辑 · 标尺测距层（4.0 · Phase B 从 GeoMapEditor 抽出的展示组件）
 *
 * 只负责把两个世界坐标点画成虚线测距线 + 两端点 + 结果标签；结果由 geoMapMeasure 纯函数计算。
 * 不落库、不拦截指针；纯图片模式不渲染本层（调用方控制）。
 */
import { measureWorldPoints } from '@/components/world/geoMapMeasure'

export default function GeoMapMeasureLayer({
  start, end, kmPerCell, kSafe, mono, monoInk,
}: {
  start: { x: number; y: number } | null
  end: { x: number; y: number } | null
  kmPerCell: number
  kSafe: number
  mono: boolean
  monoInk: string
}) {
  if (!start || !end) return null
  const measure = measureWorldPoints(start, end, kmPerCell)
  const s1 = 1 / kSafe
  const col = mono ? monoInk : 'rgb(var(--amber))'
  const midX = (start.x + end.x) / 2
  const midY = (start.y + end.y) / 2
  const labelW = (measure.label.length * 7.2 + 18) * s1
  const labelH = 20 * s1
  return (
    <g data-layer="map-measure" pointerEvents="none">
      <line x1={start.x} y1={start.y} x2={end.x} y2={end.y}
        style={{ stroke: col }} strokeWidth={1.7 * s1} strokeDasharray={`${6 * s1} ${4 * s1}`} strokeLinecap="round" />
      <circle cx={start.x} cy={start.y} r={3.4 * s1}
        style={{ fill: 'rgb(var(--ink-900))', stroke: col }} strokeWidth={1.5 * s1} />
      <circle cx={end.x} cy={end.y} r={3.4 * s1}
        style={{ fill: 'rgb(var(--ink-900))', stroke: col }} strokeWidth={1.5 * s1} />
      <g transform={`translate(${midX} ${midY})`}>
        <rect x={-labelW / 2} y={-labelH - 4 * s1} width={labelW} height={labelH} rx={6 * s1}
          style={{ fill: 'rgb(var(--ink-900))', stroke: col }} strokeWidth={1.1 * s1} />
        <text x={0} y={-labelH / 2 - 4 * s1} textAnchor="middle" dominantBaseline="central"
          fontSize={11 * s1} fontWeight={600} style={{ fill: mono ? monoInk : 'rgb(var(--amber))' }}>
          {measure.label}
        </text>
      </g>
    </g>
  )
}
