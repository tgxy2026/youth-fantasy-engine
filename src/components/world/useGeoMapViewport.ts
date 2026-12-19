/**
 * 地图编辑 · 视口与缩放（4.0 · Phase 0 从 useGeoMapModel 原样抽出的纯行为拆分）
 *
 * 包含：fitView（内容适配）、fitToMarker（定位某范围）、zoomBy（按钮缩放）与
 * 滚轮缩放监听。换算链仍走主 hook 传入的 toViewBox；不改任何交互口径。
 */
import { useCallback, useEffect } from 'react'
import type { Dispatch, MutableRefObject, RefObject, SetStateAction } from 'react'
import type { SpaceShape } from '@/components/world/geoMapGeometry'
import type { ViewState } from '@/components/world/geoMapModelTypes'

interface ViewportArgs {
  vp: { w: number; h: number }
  setView: Dispatch<SetStateAction<ViewState>>
  rawShapes: Map<string, SpaceShape>
  mapMode: '格子' | '图片'
  mapImage: string
  mapImageSize: { w: number; h: number } | null
  svgRef: RefObject<SVGSVGElement | null>
  loading: boolean
  rowCount: number
  toViewBox: (clientX: number, clientY: number) => { x: number; y: number }
  viewTouched: MutableRefObject<boolean>
}

export function useGeoMapViewport({
  vp, setView, rawShapes, mapMode, mapImage, mapImageSize,
  svgRef, loading, rowCount, toViewBox, viewTouched,
}: ViewportArgs) {
  /** 居中内容：纯图片模式仅适配图片尺寸；六边形模式适配全部已绘制空间 */
  const fitView = useCallback(() => {
    const bboxes: { x: number; y: number; w: number; h: number }[] = []
    if (mapMode === '图片') {
      if (mapImage && mapImageSize) bboxes.push({ x: 0, y: 0, w: mapImageSize.w, h: mapImageSize.h })
    } else {
      for (const s of rawShapes.values()) if (s.cells.size > 0) bboxes.push(s.bbox)
    }
    if (bboxes.length === 0) { setView({ x: 0, y: 0, k: 1 }); return }
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
    for (const b of bboxes) {
      minX = Math.min(minX, b.x); minY = Math.min(minY, b.y)
      maxX = Math.max(maxX, b.x + b.w); maxY = Math.max(maxY, b.y + b.h)
    }
    const bw = (maxX - minX) || 1, bh = (maxY - minY) || 1
    const pad = Math.max(28, Math.min(vp.w, vp.h) * 0.045)
    const k = Math.min(3, Math.max(0.04, Math.min((vp.w - pad * 2) / bw, (vp.h - pad * 2) / bh)))
    const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2
    setView({ k, x: vp.w / 2 - cx * k, y: vp.h / 2 - cy * k })
  }, [rawShapes, vp, mapMode, mapImage, mapImageSize, setView])

  /** 把某个范围放进视野（双击左侧树 / 详情「定位」） */
  const fitToMarker = useCallback((id: string) => {
    const shape = rawShapes.get(id)
    if (!shape || shape.cells.size === 0) return
    viewTouched.current = true
    const pad = Math.max(36, Math.min(vp.w, vp.h) * 0.12)
    const k = Math.min(3, Math.max(0.04, Math.min((vp.w - pad * 2) / shape.bbox.w, (vp.h - pad * 2) / shape.bbox.h)))
    setView({
      k,
      x: vp.w / 2 - (shape.bbox.x + shape.bbox.w / 2) * k,
      y: vp.h / 2 - (shape.bbox.y + shape.bbox.h / 2) * k,
    })
  }, [rawShapes, vp.w, vp.h, setView, viewTouched])

  /** 点击式缩放（触摸设备没有滚轮；算式与滚轮同一套锚点） */
  const zoomBy = useCallback((factor: number) => {
    viewTouched.current = true
    setView(v => {
      const k = Math.min(3, Math.max(0.04, v.k * factor))
      const cx = vp.w / 2, cy = vp.h / 2
      const wx = (cx - v.x) / v.k; const wy = (cy - v.y) / v.k
      return { k, x: cx - wx * k, y: cy - wy * k }
    })
  }, [vp.w, vp.h, setView, viewTouched])

  useEffect(() => {
    const svg = svgRef.current
    if (!svg) return
    const onWheel = (ev: WheelEvent) => {
      viewTouched.current = true
      ev.preventDefault()
      const p = toViewBox(ev.clientX, ev.clientY)
      setView(v => {
        const k = Math.min(3, Math.max(0.04, v.k * Math.exp(-ev.deltaY * 0.0012)))
        const wx = (p.x - v.x) / v.k; const wy = (p.y - v.y) / v.k
        return { k, x: p.x - wx * k, y: p.y - wy * k }
      })
    }
    svg.addEventListener('wheel', onWheel, { passive: false })
    return () => svg.removeEventListener('wheel', onWheel)
  }, [loading, rowCount, toViewBox, svgRef, setView, viewTouched])

  return { fitView, fitToMarker, zoomBy }
}
