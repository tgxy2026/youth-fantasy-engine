/**
 * 地图编辑 · 黑白主题纹理图案定义（4.0 · Phase B）
 *
 * 只在 mono 主题下渲染；所有图案子元素用纯黑实色（fill=ink，无 stroke、无透明度），
 * 让 mono.rendered 扫描能对每个图案取样且严格二值。
 */
import type { MapCartoStyleId } from '@/lib/settings/palette'
import { MAP_MONO_STYLES, MONO_HATCH_TILE } from '@/components/world/geoMapMono'

export default function GeoMapMonoDefs({ style, ink }: { style: MapCartoStyleId; ink: string }) {
  const ms = MAP_MONO_STYLES[style] ?? MAP_MONO_STYLES.parchment
  const tile = MONO_HATCH_TILE[ms.hatch]
  return (
    <pattern id="gm-mono-hatch" width={tile.w} height={tile.h} patternUnits="userSpaceOnUse">
      {ms.hatch === 'lines' && (
        <>
          <rect x="0" y="3" width={tile.w} height="1.3" fill={ink} />
          <rect x="0" y="13" width={tile.w} height="1.1" fill={ink} />
        </>
      )}
      {ms.hatch === 'contour' && (
        <>
          <path d="M 0 6 Q 7 1 14 6 T 28 6 L 28 7.4 Q 21 12.4 14 7.4 T 0 7.4 Z" fill={ink} />
          <path d="M 0 16 Q 7 11 14 16 T 28 16 L 28 17.1 Q 21 22.1 14 17.1 T 0 17.1 Z" fill={ink} />
        </>
      )}
      {ms.hatch === 'dots' && (
        <>
          <circle cx="4" cy="4" r="1.3" fill={ink} />
          <circle cx="14" cy="12" r="1.2" fill={ink} />
          <circle cx="22" cy="5" r="1.1" fill={ink} />
          <circle cx="9" cy="15" r="1" fill={ink} />
        </>
      )}
      {ms.hatch === 'grid' && (
        <>
          <rect x="0" y="0" width={tile.w} height="1.1" fill={ink} />
          <rect x="0" y="0" width="1.1" height={tile.h} fill={ink} />
        </>
      )}
      {ms.hatch === 'stardash' && (
        <>
          <rect x="2" y="4" width="6" height="1.2" fill={ink} transform="rotate(-28 5 4.6)" />
          <rect x="13" y="11" width="5" height="1.2" fill={ink} transform="rotate(24 15.5 11.6)" />
          <circle cx="20" cy="4" r="1.2" fill={ink} />
        </>
      )}
      {ms.hatch === 'diag' && (
        <>
          <path d="M -2 12 L 10 -2 L 12.2 -2 L 0.2 12 Z" fill={ink} />
          <path d="M 0 14 L 12 0 L 14 0 L 2 14 Z" fill={ink} />
        </>
      )}
    </pattern>
  )
}
