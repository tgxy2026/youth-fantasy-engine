/**
 * 地图画布 · 风格化纸面/海面背景与装饰边框层（F-07B · 4.0.0）
 *
 * · 全部颜色取自 src/lib/settings/palette.ts 的 MAP_CARTO_STYLES（零裸 #hex）；
 * · 黑白（mono）主题下不渲染彩色晕染与边框，保持严格二值契约；
 * · 纯图片展示模式下不渲染装饰层。
 */
import type { MapCartoStyle, MapCartoStyleId } from '@/lib/settings/palette'

interface Props {
  mapStyle: MapCartoStyleId
  carto: MapCartoStyle
  mono: boolean
  isImageMode: boolean
}

export function GeoMapBackdropOverlay({ mapStyle, carto, mono, isImageMode }: Props) {
  if (isImageMode || mono) return null

  const doubleFrame = mapStyle === 'parchment' || mapStyle === 'inkwash' || mapStyle === 'atlas'
  const cornerMarks = mapStyle === 'tactical' || mapStyle === 'starchart'

  return (
    <div className="absolute inset-0 pointer-events-none select-none">
      {/* 柔和纸面 / 星云氛围光晕 */}
      <div
        className="absolute inset-0"
        style={{
          background: `radial-gradient(90% 80% at 50% 45%, ${carto.paperTint} 0%, transparent 74%)`,
          opacity: mapStyle === 'parchment' ? 0.16 : mapStyle === 'starchart' ? 0.25 : mapStyle === 'tactical' ? 0.2 : 0.1,
        }}
      />

      {/* 古籍 / 水墨 / 政区：双线制图外框 */}
      {doubleFrame && (
        <>
          <div
            className="absolute inset-2 rounded-sm border"
            style={{ borderColor: carto.frameInk, opacity: mapStyle === 'inkwash' ? 0.26 : 0.34 }}
          />
          <div
            className="absolute inset-[13px] rounded-sm border"
            style={{
              borderColor: carto.frameInk,
              opacity: mapStyle === 'inkwash' ? 0.14 : 0.2,
              borderStyle: mapStyle === 'parchment' ? 'dashed' : 'solid',
            }}
          />
        </>
      )}

      {/* 战术沙盘 / 星海秘图：四角取景框标记 */}
      {cornerMarks && (
        <>
          <span className="absolute top-2.5 left-2.5 w-4 h-4 border-t-2 border-l-2" style={{ borderColor: carto.frameInk, opacity: 0.55 }} />
          <span className="absolute top-2.5 right-2.5 w-4 h-4 border-t-2 border-r-2" style={{ borderColor: carto.frameInk, opacity: 0.55 }} />
          <span className="absolute bottom-2.5 left-2.5 w-4 h-4 border-b-2 border-l-2" style={{ borderColor: carto.frameInk, opacity: 0.55 }} />
          <span className="absolute bottom-2.5 right-2.5 w-4 h-4 border-b-2 border-r-2" style={{ borderColor: carto.frameInk, opacity: 0.55 }} />
        </>
      )}
    </div>
  )
}

/** 风格化经纬底纹 SVG pattern 内容 */
export function GeoMapGraticuleGlyph({
  mapStyle,
  carto,
  mono,
  kSafe,
  cellSpan,
  editing,
}: {
  mapStyle: MapCartoStyleId
  carto: MapCartoStyle
  mono: boolean
  kSafe: number
  cellSpan: number
  editing: boolean
}) {
  const stroke = mono ? 'rgb(var(--graph-grid))' : carto.graticule
  const op = mono ? 1 : editing ? 0.14 : (mapStyle === 'tactical' || mapStyle === 'starchart' ? 0.3 : 0.2)

  if (!mono && carto.gridStyle === 'dot') {
    return (
      <circle cx={cellSpan / 2} cy={cellSpan / 2} r={1.6 / kSafe} style={{ fill: stroke }} opacity={0.28} />
    )
  }

  if (!mono && carto.gridStyle === 'cross') {
    const arm = 8 / kSafe
    return (
      <>
        <path
          d={`M ${cellSpan} 0 L 0 0 0 ${cellSpan}`}
          fill="none"
          style={{ stroke }}
          strokeWidth={0.7 / kSafe}
          opacity={op * 0.65}
        />
        <path
          d={`M ${cellSpan / 2 - arm} ${cellSpan / 2} H ${cellSpan / 2 + arm} M ${cellSpan / 2} ${cellSpan / 2 - arm} V ${cellSpan / 2 + arm}`}
          fill="none"
          style={{ stroke }}
          strokeWidth={0.9 / kSafe}
          opacity={op}
        />
      </>
    )
  }

  if (!mono && carto.gridStyle === 'orbit') {
    return (
      <>
        <path
          d={`M ${cellSpan} 0 L 0 0 0 ${cellSpan}`}
          fill="none"
          style={{ stroke }}
          strokeWidth={0.65 / kSafe}
          strokeDasharray={`${2 / kSafe} ${6 / kSafe}`}
          opacity={op * 0.8}
        />
        <circle cx={0} cy={0} r={1.5 / kSafe} style={{ fill: stroke }} opacity={0.42} />
        <circle cx={cellSpan * 0.52} cy={cellSpan * 0.38} r={0.9 / kSafe} style={{ fill: stroke }} opacity={0.3} />
      </>
    )
  }

  return (
    <>
      <path
        d={`M ${cellSpan} 0 L 0 0 0 ${cellSpan}`}
        fill="none"
        style={{ stroke }}
        strokeWidth={0.8 / kSafe}
        strokeDasharray={!mono && carto.gridStyle === 'solid' ? undefined : `${4 / kSafe} ${4 / kSafe}`}
        opacity={op}
      />
      <circle cx={0} cy={0} r={1.2 / kSafe} style={{ fill: stroke }} opacity={mono ? 1 : 0.24} />
    </>
  )
}
