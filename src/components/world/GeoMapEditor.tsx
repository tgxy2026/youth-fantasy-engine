import { useEffect, useMemo, useState } from 'react'
import { Z } from '@/lib/app/zLayer'
import type { PointerEvent as RPointerEvent } from 'react'
import {
  Maximize2, MapPin, Pencil, ImagePlus, X, Plus, Minus, MousePointer2, Eraser,
  Undo2, Redo2, LocateFixed, PanelLeftClose, PanelLeftOpen, ChevronRight, ChevronDown, SlidersHorizontal, Check, Palette,
} from 'lucide-react'
import type { TabDef } from '@/lib/types'
import HelpPopover from '@/components/common/HelpPopover'
import { MAP_SPACE_FALLBACK, MAP_CARTO_STYLES, MAP_CARTO_STYLE_IDS } from '@/lib/settings/palette'
import { Button } from '@/components/common/Button'
import { useImageDrop, DropOverlay } from '@/components/common/ImageDropZone'
import { usePersistedBool } from '@/lib/settings/uiPrefs'
import { useGeoMapModel } from '@/components/world/useGeoMapModel'
import {
  GeoMapSidebar, RangePicker, AddMarkerForm, DetailPanel, MapInfoModal, type MapInfoSubmit,
} from '@/components/world/GeoMapParts'
import {
  LAYER_COLORS, G, HEX_W, HEX_R, HEX_H, HEX_ROW_H, hashNum,
  computeCellOutlinePath, computeCellFillPath, hexPolygonPoints,
  computeOrganicFillPath, computeVisualCenter, computeFreeVisualCenter,
  computeScaleBar, formatDistance, suggestChildScale,
  type Marker,
} from '@/components/world/geoMapGeometry'
import { useMonoTheme } from '@/lib/settings/useMonoTheme'
import { monoDashLookup, MONO_DASHES } from '@/lib/settings/monoMarks'
import * as db from '@/lib/db'
import { showToast } from '@/components/dialogs/dialogs'
import { readMapImageFile, MAP_IMAGE_ACCEPT, MAP_IMAGE_HINT_SPEC } from '@/lib/media/mapImage'
import { registerFormEditor, tableLeaseKey } from '@/lib/agentHost/formLease'

/** 绘制态区域外轮廓的小圆角半径（世界坐标） */
const OUTLINE_CORNER = G * 0.24

/** 画布浮动工具条上的按钮（选择 / 画笔 / 橡皮 / 撤销 / 重做） */
function RailBtn({ active, onClick, title, ariaLabel, disabled, children }: {
  active?: boolean; onClick: () => void; title: string; ariaLabel?: string; disabled?: boolean; children: React.ReactNode
}) {
  return (
    <button type="button" onClick={onClick} title={title} aria-label={ariaLabel} disabled={disabled}
      className={'inline-flex items-center gap-1 h-7 px-2.5 rounded-lg text-11 whitespace-nowrap shrink-0 select-none transition-colors disabled:opacity-35 disabled:cursor-not-allowed ' + (active
        ? 'bg-amber/20 text-amber border border-amber/40'
        : 'text-ink-300 hover:text-amber hover:bg-ink-800 border border-transparent')}>
      {children}
    </button>
  )
}

/** 画布右上角浮动缩放键 */
function FloatBtn({ onClick, title, ariaLabel, disabled, children }: {
  onClick: () => void; title: string; ariaLabel: string; disabled?: boolean; children: React.ReactNode
}) {
  return (
    <button type="button" onClick={onClick} title={title} aria-label={ariaLabel} disabled={disabled}
      className="inline-flex items-center justify-center h-8 w-8 rounded-lg border border-ink-700/80 bg-ink-900/85 backdrop-blur text-ink-300 hover:text-amber hover:border-amber/50 shadow-lg transition-colors disabled:opacity-35">
      {children}
    </button>
  )
}
const FLOAT_BTN_CLS = 'inline-flex items-center justify-center h-8 w-8 rounded-lg border border-ink-700/80 bg-ink-900/85 backdrop-blur text-ink-300 hover:text-amber hover:border-amber/50 shadow-lg transition-colors'

function categoryTextureId(category: string): string | null {
  if (category.includes('山')) return 'gm-pat-mountain'
  if (category.includes('秘') || category.includes('禁')) return 'gm-pat-secret'
  if (category.includes('遗')) return 'gm-pat-ruin'
  return null
}

function isPointLandmark(category: string, cellCount: number): boolean {
  if (cellCount <= 0 || cellCount > 4) return false
  return category === '城市' || category === '遗迹' || category === '秘境' || category === '禁地'
}

export default function GeoMapEditor({ tab }: { tab: TabDef }) {
  // 🔴 纯黑白（3.1.1）：图层语义色失效 ⇒ 改由线型承载；地块层级色失效 ⇒ 改由轮廓线型按深度承载。
  const mono = useMonoTheme()
  const monoInk = 'rgb(var(--ink-100))'
  const monoLayerDash = useMemo(() => monoDashLookup(['foreshadow', 'character', 'timeline']), [])

  const [sidebarCollapsed, setSidebarCollapsed] = usePersistedBool('geo-map-sidebar-collapsed', false)
  const [styleMenuOpen, setStyleMenuOpen] = useState(false)
  const [editMapModalOpen, setEditMapModalOpen] = useState(false)
  const [childMapDraft, setChildMapDraft] = useState<{
    mk: Marker; name: string; kmPerCell: string; note: string
  } | null>(null)

  // 地图编辑页打开期间拒绝 Agent 改地图 / 地点 / 格子（页内状态与格集合都在本地，避免并发覆盖）
  useEffect(() => {
    const pid = db.getCurrentProjectId()
    const releaseMaps = registerFormEditor(pid, tableLeaseKey('geomaps'))
    const releaseGeo = registerFormEditor(pid, tableLeaseKey('geography'))
    return () => { releaseGeo(); releaseMaps() }
  }, [])

  const {
    curMap, curMapName, kmPerCell, mapStyle, setMapStyle, mapNote,
    rows, wrapRef, svgRef, load, categoryNames, markers, byId, depthMap,
    spaceColors, spaceShapes, drawnIds, linked,
    childMapByMarkerId, breadcrumbs, enterChildMap, navigateBreadcrumb,
    createChildMapForMarker, bindChildMap, unbindChildMap,
    fitView, fitToMarker, zoomBy,
    onPointerDown, onPointerMove, onPointerUp, onPointerLeave,
    createMarker, updateSelected, clearCoords, deleteMarker, gotoTable, selMarker, selLinked, anyLayerOn,
    allRows, maps, mapId, setMapId, loading, view, hover, setHover, selected, selectMarker, addPos, setAddPos,
    layers, setLayers,
    tool, paintTarget, chooseTool, startPaint, finishPaint, pickerOpen, setPickerOpen, openPicker, pickRange,
    boxPreview, hoverCell, undo, redo, canUndo, canRedo, vp,
    mapMode, mapImage, mapImageSize, setMapImageSize,
  } = useGeoMapModel()

  const carto = MAP_CARTO_STYLES[mapStyle]
  const mapSeed = useMemo(() => (mapId ? (hashNum(mapId) % 997) + 1 : 1), [mapId])

  /**
   * 每个范围的填充轮廓（世界坐标）：
   * · 浏览态（tool === 'select'）使用有机海岸线与国界（`computeOrganicFillPath`）；
   * · 绘制态（tool !== 'select'）使用精确网格圆角边界（`computeCellFillPath`），对齐涂擦格。
   */
  const outlines = useMemo(() => {
    const m = new Map<string, string>()
    const organic = tool === 'select'
    for (const mk of markers) {
      const shape = spaceShapes.get(mk.id)
      if (!shape || shape.cells.size === 0) continue
      m.set(
        mk.id,
        organic
          ? computeOrganicFillPath(shape.cells, G, mapSeed)
          : computeCellFillPath(shape.cells, G, OUTLINE_CORNER),
      )
    }
    return m
  }, [markers, spaceShapes, tool, mapSeed])

  /** 每个已绘制范围的「子范围避让」视觉重心（父级标签自动躲开已绘制子级，落到宽敞腹地） */
  const { visualCenters, hasDrawnChildrenById } = useMemo(() => {
    const byName = new Map<string, Marker>()
    for (const mk of markers) byName.set(mk.name, mk)
    const childCells = new Map<string, Set<string>>()
    const hasChild = new Set<string>()
    for (const mk of markers) {
      if (!drawnIds.has(mk.id) || !mk.parent) continue
      const p = byName.get(mk.parent)
      const s = spaceShapes.get(mk.id)
      if (!p || p.id === mk.id || !s || s.cells.size === 0) continue
      hasChild.add(p.id)
      let occ = childCells.get(p.id)
      if (!occ) { occ = new Set<string>(); childCells.set(p.id, occ) }
      for (const c of s.cells) occ.add(c)
    }
    const centers = new Map<string, { x: number; y: number }>()
    for (const mk of markers) {
      const shape = spaceShapes.get(mk.id)
      if (!shape || shape.cells.size === 0) continue
      const occ = childCells.get(mk.id)
      centers.set(
        mk.id,
        occ && occ.size > 0
          ? computeFreeVisualCenter(shape.cells, occ, G)
          : computeVisualCenter(shape.cells, G),
      )
    }
    return { visualCenters: centers, hasDrawnChildrenById: hasChild }
  }, [markers, spaceShapes, drawnIds])

  const kSafe = Math.max(view.k, 0.05)

  /**
   * 2D 屏幕空间标签防堆叠与层级 LOD 排布（浏览与绘制共用）：
   * · 优先级：悬停/选中 > 浅层级 > 有下级详图 > 面积较大；
   * · 顶级大陆若有子范围，标题优雅上浮至北缘上方，避免压住内部大洲；
   * · 冲突时尝试微调偏移，仍碰撞且非悬停/选中/顶级时在当前缩放下自动让位，消除文字堆叠。
   */
  const labelLayouts = useMemo(() => {
    type Layout = {
      x: number; y: number; pointX: number; pointY: number
      fsView: number; showLabel: boolean; isPoint: boolean; isNorthBanner: boolean
    }
    const out = new Map<string, Layout>()
    const drawn = markers.filter(m => drawnIds.has(m.id))
    const sorted = [...drawn].sort((a, b) => {
      const aAct = hover === a.id || selected === a.id ? 1 : 0
      const bAct = hover === b.id || selected === b.id ? 1 : 0
      if (aAct !== bAct) return bAct - aAct
      const da = depthMap.get(a.id) ?? 0
      const db2 = depthMap.get(b.id) ?? 0
      if (da !== db2) return da - db2
      const aDrill = childMapByMarkerId.has(a.id) ? 1 : 0
      const bDrill = childMapByMarkerId.has(b.id) ? 1 : 0
      if (aDrill !== bDrill) return bDrill - aDrill
      return (spaceShapes.get(b.id)?.cells.size ?? 0) - (spaceShapes.get(a.id)?.cells.size ?? 0)
    })

    const occupied: Array<{ x0: number; y0: number; x1: number; y1: number }> = []
    const overlaps = (a: { x0: number; y0: number; x1: number; y1: number }) =>
      occupied.some(b => a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0)

    for (const mk of sorted) {
      const shape = spaceShapes.get(mk.id)
      if (!shape || shape.cells.size === 0) continue
      const center = visualCenters.get(mk.id) ?? { x: shape.bbox.x + shape.bbox.w / 2, y: shape.bbox.y + shape.bbox.h / 2 }
      const depth = depthMap.get(mk.id) ?? 0
      const active = hover === mk.id || selected === mk.id
      const isPoint = tool === 'select' && isPointLandmark(mk.category, shape.cells.size)
      const isNorthBanner = depth === 0 && hasDrawnChildrenById.has(mk.id)
      const childMap = childMapByMarkerId.get(mk.id)

      const fsBase = 20
      const fs = Math.max(15, fsBase - depth * 1.5)
      const fsScreen = Math.min(16, Math.max(11, fs * 0.75))
      const fsView = fsScreen / kSafe
      const wPx = shape.bbox.w * view.k
      const needPx = (mk.name.length + 1.5) * fsScreen * 0.65
      const showLabel = depth === 0 || active || isPoint || wPx >= needPx

      const baseX = isNorthBanner ? shape.bbox.x + shape.bbox.w / 2 : center.x
      const baseY = isNorthBanner
        ? shape.bbox.y - 16 / kSafe
        : (isPoint ? center.y + 13 / kSafe : center.y)

      if (!showLabel) {
        out.set(mk.id, { x: baseX, y: baseY, pointX: center.x, pointY: center.y, fsView, showLabel: false, isPoint, isNorthBanner })
        continue
      }

      const sx = baseX * view.k + view.x
      const sy = baseY * view.k + view.y
      const hw = (mk.name.length * fsScreen * (depth === 0 ? 1.15 : 0.96)) / 2 + 6
      const th = fsScreen * 0.6 + 3
      const bh = fsScreen * 0.6 + (tool === 'select' && childMap ? 18 : 3)

      const candidates: [number, number][] = isNorthBanner
        ? [[0, 0]]
        : (isPoint
            ? [[0, 0], [0, -25], [26, -13], [-26, -13], [0, 16]]
            : [[0, 0], [0, -20], [0, 20], [28, 0], [-28, 0]])

      let picked: [number, number] | null = null
      for (const [ox, oy] of candidates) {
        const box = { x0: sx + ox - hw, y0: sy + oy - th, x1: sx + ox + hw, y1: sy + oy + bh }
        if (!overlaps(box)) {
          picked = [ox, oy]
          occupied.push(box)
          break
        }
      }

      if (!picked && (active || isNorthBanner || depth === 0)) {
        picked = [0, 0]
        occupied.push({ x0: sx - hw, y0: sy - th, x1: sx + hw, y1: sy + bh })
      }

      out.set(mk.id, {
        x: baseX + (picked ? picked[0] / kSafe : 0),
        y: baseY + (picked ? picked[1] / kSafe : 0),
        pointX: center.x,
        pointY: center.y,
        fsView,
        showLabel: !!picked,
        isPoint,
        isNorthBanner,
      })
    }
    return out
  }, [markers, drawnIds, hover, selected, depthMap, childMapByMarkerId, spaceShapes, visualCenters, hasDrawnChildrenById, tool, kSafe, view.k, view.x, view.y])
  const scaleBar = useMemo(() => computeScaleBar(view.k, kmPerCell), [view.k, kmPerCell])
  const allPlaceNames = useMemo(
    () => [...new Set(allRows.map(r => (r.data['名称'] || '').trim()).filter(Boolean))],
    [allRows],
  )
  const availableChildMaps = useMemo(
    () => maps.filter(m => m.id !== mapId && !(m.data['对应地点'] || '').trim()),
    [maps, mapId],
  )

  const saveCurMapInfo = async (v: MapInfoSubmit) => {
    setEditMapModalOpen(false)
    if (!curMap) return
    const old = curMap.data['名称'] || ''
    if (maps.some(m => (m.data['名称'] || '') === v.name && m.id !== curMap.id)) {
      showToast('已有同名地图，换个名字', 'error')
      return
    }
    await db.saveTableRow({
      ...curMap,
      data: {
        ...curMap.data,
        '名称': v.name,
        '每格公里': v.kmPerCell,
        '说明': v.note,
        '对应地点': v.linkedPlace,
        '上级地图': v.parentMap === v.name ? '' : v.parentMap,
      },
    })
    if (old && old !== v.name) {
      for (const r of await db.getTableRows('geography')) {
        if ((r.data['所属地图'] || '') === old) {
          await db.saveTableRow({ ...r, data: { ...r.data, '所属地图': v.name } })
        }
      }
      for (const m of maps) {
        if (m.id !== curMap.id && (m.data['上级地图'] || '') === old) {
          await db.saveTableRow({ ...m, data: { ...m.data, '上级地图': v.name } })
        }
      }
    }
    showToast(`已更新「${v.name}」比例尺与信息`, 'success')
    void load()
  }

  /**
   * 🔴 纯图片静态展示模式切换：上传 / 更换 / 清除图片。
   */
  const onPickMapImage = async (file: File | null) => {
    const row = maps.find(m => m.id === mapId)
    if (!row) { showToast('先选一张地图', 'error'); return }
    try {
      if (!file) {
        await db.saveTableRow({ ...row, data: { ...row.data, '底图模式': '格子', '底图': '' } })
        showToast('已切回六边形地图模式（图片已清除）', 'success')
        load()
        return
      }
      const r = await readMapImageFile(file)
      await db.saveTableRow({
        ...row,
        data: { ...row.data, '底图模式': '图片', '底图': r.dataUrl },
      })
      showToast(
        `已切换为纯图片静态展示（${r.w}×${r.h} · ${Math.round(r.bytes / 1024)}KB${r.downscaled ? ' · 为控制体积已压缩' : ''}）`,
        'success',
      )
      load()
    } catch (e) {
      showToast(e instanceof Error ? e.message : '这张图不能用于展示', 'error')
    }
  }

  const dropMap = useImageDrop({ accept: MAP_IMAGE_ACCEPT, onFile: f => onPickMapImage(f), disabled: loading })

  useEffect(() => {
    if (!mapImage) { setMapImageSize(null); return }
    let cancelled = false
    const img = new Image()
    img.onload = () => { if (!cancelled) setMapImageSize({ w: img.naturalWidth || 1600, h: img.naturalHeight || 900 }) }
    img.onerror = () => { if (!cancelled) setMapImageSize(null) }
    img.src = mapImage
    return () => { cancelled = true }
  }, [mapImage, setMapImageSize])

  const isImageMode = mapMode === '图片'
  const showInspector = !isImageMode && !!(addPos || selMarker)

  return (
    <div data-adaptive-map className="flex flex-col h-full min-h-0">
      {/* 顶部工具条（通栏精简）：纯图片模式仅保留切回与换图；六边形模式显示风格/叠层/绘制 */}
      <div data-guide="page-header" className="relative px-4 py-2 border-b border-ink-700/60 bg-ink-900/95 backdrop-blur shrink-0" style={{ zIndex: Z.pageBase }}>
        <div className="flex items-center gap-2.5 flex-wrap">
          <div className="flex items-center gap-2 min-w-0">
            <MapPin size={15} className="text-amber shrink-0" />
            <span className="font-semibold text-ink-100">{tab.name}</span>
            {curMap && (
              <button
                type="button"
                onClick={() => setEditMapModalOpen(true)}
                title={isImageMode ? '修改当前地图的名称与说明' : '点击修改当前地图的名称、比例尺（每格长度）与关联'}
                className="inline-flex items-center gap-1 h-6 px-2 rounded-md border border-ink-700/80 bg-ink-850/60 text-11 text-ink-300 hover:text-amber hover:border-amber/40 transition-colors"
              >
                <span className="truncate max-w-[10rem]">{curMapName}</span>
                {!isImageMode && (
                  <>
                    <span className="text-ink-600">·</span>
                    <span className="text-amber/90 tabular-nums">1 格 = {formatDistance(kmPerCell)}</span>
                  </>
                )}
                <SlidersHorizontal size={10} className="text-ink-500 ml-0.5" />
              </button>
            )}
            {!isImageMode && (
              <span className="hidden xl:inline text-11 text-ink-500">{markers.length} 范围 · {drawnIds.size} 已绘</span>
            )}
            <HelpPopover title="地图编辑" width="23rem" className="ml-0.5">
              {'六边形制图地图 · 分图比例尺 · 跨图穿透 · 纯图展示\n\n'
                + '· 文明风六边形格网：所有范围均在六边形格网上绘制，浏览态自动平滑成有机海岸线与国界，绘制态切回精确六边形网格。\n'
                + '· 每张地图独立设置比例尺：点击顶部地图胶囊或左栏编辑按钮，可设「1 格 = 50 米 ~ 500 公里」（如大陆图 1 格 = 20 公里、城池详图 1 格 = 100 米）。\n'
                + '· 跨图穿透跳转：在地点详情中「新建详细地图」或「关联已有地图」（或命名为「地点+详图」），大地图上双击范围或点击「↗ 详图」角标即可穿透进入，顶部面包屑一键返回并定位。\n'
                + '· 纯图片静态展示：点「上传纯图」（或直接拖入图片）进入静态观赏模式，仅支持滚轮缩放、拖动平移与更换图片，不混杂任何手绘/地点编辑功能；点「切回六边形地图」可还原。\n'
                + '· 滚轮或 ＋/－ 缩放（手机 / 平板用右上角按钮），右上角「适应」复位；Ctrl+Z 撤销 · Ctrl+Shift+Z / Ctrl+Y 重做（最多 30 步）。'}
            </HelpPopover>
          </div>

          <div className="flex items-center gap-1.5 ml-auto flex-wrap">
            {/* 制图风格下拉选择（6 套主题；仅六边形模式且非纯黑白主题） */}
            {!isImageMode && !mono && (
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setStyleMenuOpen(v => !v)}
                  title="切换地图制图风格（6 套预设）"
                  className="inline-flex items-center gap-1.5 h-7 px-2.5 rounded-lg border border-ink-700 bg-ink-900/75 text-11 text-ink-200 hover:text-amber hover:border-amber/40 transition-colors"
                >
                  <Palette size={11} className="text-amber shrink-0" />
                  <span className="flex items-center gap-0.5 shrink-0" aria-hidden="true">
                    {carto.palette.slice(0, 3).map((c, idx) => (
                      <span key={idx} className="w-1.5 h-1.5 rounded-full" style={{ background: c }} />
                    ))}
                  </span>
                  <span>{carto.label}</span>
                  <ChevronDown size={11} className="text-ink-500" />
                </button>
                {styleMenuOpen && (
                  <>
                    <div
                      className="fixed inset-0"
                      style={{ zIndex: Z.pagePanel }}
                      onClick={() => setStyleMenuOpen(false)}
                    />
                    <div
                      className="absolute right-0 top-full mt-1.5 w-64 rounded-xl border border-ink-700/90 bg-ink-900/95 backdrop-blur-md p-1.5 shadow-2xl space-y-0.5"
                      style={{ zIndex: Z.pagePanelTop }}
                    >
                      {MAP_CARTO_STYLE_IDS.map(id => {
                        const st = MAP_CARTO_STYLES[id]
                        const on = mapStyle === id
                        return (
                          <button
                            key={id}
                            type="button"
                            onClick={() => { setMapStyle(id); setStyleMenuOpen(false) }}
                            className={'w-full flex items-start gap-2 rounded-lg px-2.5 py-2 text-left transition-colors ' + (on
                              ? 'bg-amber/15 border border-amber/35'
                              : 'hover:bg-ink-800/75 border border-transparent')}
                          >
                            <div className="flex flex-col gap-1 shrink-0 pt-0.5" aria-hidden="true">
                              <div className="flex items-center gap-0.5">
                                {st.palette.slice(0, 4).map((c, idx) => (
                                  <span key={idx} className="w-2 h-2 rounded-full" style={{ background: c }} />
                                ))}
                              </div>
                            </div>
                            <div className="flex-1 min-w-0">
                              <div className={'flex items-center gap-1 text-12 ' + (on ? 'text-amber font-medium' : 'text-ink-100')}>
                                <span>{st.label}</span>
                                {on && <Check size={11} className="ml-auto shrink-0" />}
                              </div>
                              <div className="text-10 text-ink-500 truncate">{st.desc}</div>
                            </div>
                          </button>
                        )
                      })}
                    </div>
                  </>
                )}
              </div>
            )}

            {/* 叠层开关：仅六边形模式 */}
            {!isImageMode && (
              <>
                <div className="flex items-center gap-1">
                  <span className="text-10 text-ink-500 select-none mr-0.5">叠加</span>
                  {(['foreshadow', 'character', 'timeline'] as const).map(key => (
                    <Button variant="bare"
                      key={key}
                      onClick={() => setLayers(l => ({ ...l, [key]: !l[key] }))}
                      className={`inline-flex items-center gap-1 h-7 px-2 rounded-lg border text-11 transition-colors ${layers[key] ? 'border-amber/40 text-amber bg-amber/15' : 'border-ink-700 text-ink-400 hover:text-ink-200 hover:border-ink-600'}`}
                      title={key === 'foreshadow' ? '叠加伏笔关联' : key === 'character' ? '叠加角色关联' : '叠加时间脉络关联'}
                    >
                      {mono
                        ? <svg width="12" height="12" aria-hidden="true"><rect x="1.5" y="1.5" width="9" height="9" rx="2" fill="none" style={{ stroke: monoInk }} strokeWidth="1.6" strokeDasharray={monoLayerDash(key) || undefined} /></svg>
                        : <span className="w-2 h-2 rounded-full inline-block" style={{ background: LAYER_COLORS[key] }} />}
                      {key === 'foreshadow' ? '伏笔' : key === 'character' ? '角色' : '时间脉络'}
                    </Button>
                  ))}
                </div>

                <span className="w-px h-4 bg-ink-700/80" aria-hidden="true" />
              </>
            )}

            {/* 绘制入口 / 纯图片静态展示入口 */}
            <div className="flex items-center gap-1.5">
              {!isImageMode ? (
                <Button variant="bare" onClick={() => openPicker('paint')} className="inline-flex items-center gap-1 h-7 px-2.5 rounded-lg border border-amber/40 bg-amber/10 text-11 text-amber hover:bg-amber/20 transition-colors" title="选择一个范围，进入画笔用六边形格子画出它的形状">
                  <Pencil size={11} /> 绘制地图
                </Button>
              ) : (
                <span className="inline-flex items-center gap-1.5 h-7 px-2.5 rounded-lg border border-amber/40 bg-amber/10 text-11 text-amber" title="当前为纯图片静态展示模式：仅支持滚轮缩放与拖动平移">
                  纯图片展示
                </span>
              )}
              <label
                className="inline-flex items-center gap-1 h-7 px-2.5 rounded-lg border border-ink-700 text-11 text-ink-300 hover:text-amber hover:border-amber/40 transition-colors cursor-pointer"
                title={MAP_IMAGE_HINT_SPEC}
              >
                <input
                  type="file"
                  accept={MAP_IMAGE_ACCEPT}
                  className="hidden"
                  onChange={e => {
                    const f = e.target.files?.[0]
                    if (f) void onPickMapImage(f)
                    e.currentTarget.value = ''
                  }}
                />
                <ImagePlus size={11} /> {isImageMode ? '更换图片' : '上传纯图'}
              </label>
              {isImageMode && (
                <Button
                  variant="bare"
                  onClick={() => void onPickMapImage(null)}
                  className="inline-flex items-center gap-1 h-7 px-2.5 rounded-lg border border-ink-700 text-11 text-ink-300 hover:text-amber hover:border-amber/40 transition-colors"
                  title="清除上传的图片，回到六边形格子地图模式"
                >
                  <X size={11} /> 切回六边形地图
                </Button>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* 中段：左栏（可折叠） + 全幅画布（内嵌按需浮动检查卡） */}
      <div className="flex-1 flex min-h-0 relative">
        {!sidebarCollapsed && (
          <GeoMapSidebar
            maps={maps}
            mapId={mapId}
            onPick={setMapId}
            rowCountOf={name => allRows.filter(r => (r.data['所属地图'] || '') === name).length}
            onChanged={() => void load()}
            disabled={loading}
            markers={markers}
            spaceShapes={spaceShapes}
            spaceColors={spaceColors}
            drawnIds={drawnIds}
            selected={selected}
            onSelect={selectMarker}
            onHover={setHover}
            onFit={fitToMarker}
            mono={mono}
            isImageMode={isImageMode}
            childMapByMarkerId={childMapByMarkerId}
            onEnterChildMap={enterChildMap}
            placeOptions={allPlaceNames}
          />
        )}

        <div data-guide="geo-map-canvas" {...dropMap.dropProps} ref={wrapRef}
          className="flex-1 min-w-0 relative overflow-hidden"
          style={{ background: 'radial-gradient(125% 95% at 50% 42%, rgb(var(--ink-850)) 0%, rgb(var(--ink-900)) 76%)' }}>
          {/* 古籍 / 地形氛围微晕染（纯图片模式下不叠加） */}
          {!isImageMode && !mono && (
            <div className="absolute inset-0 pointer-events-none"
              style={{
                background: `radial-gradient(85% 75% at 50% 45%, ${carto.paperTint} 0%, transparent 72%)`,
                opacity: mapStyle === 'parchment' ? 0.08 : 0.05,
              }} />
          )}

          {dropMap.dragging && <DropOverlay label="松开即可切换为纯图片展示" radius="" />}

          {/* 空态 / 加载提示必须 pointer-events-none */}
          {loading ? (
            <div className="absolute inset-0 flex items-center justify-center text-ink-500 text-sm pointer-events-none" style={{ zIndex: Z.pageHandle }}>加载地理数据…</div>
          ) : isImageMode ? (
            !mapImage ? (
              <div className="absolute inset-0 flex items-center justify-center text-ink-500 text-sm px-8 text-center pointer-events-none" style={{ zIndex: Z.pageHandle }}>
                <span>当前处于纯图片静态展示模式但尚未上传图片，可点击右上「更换图片」或直接把图片拖到这里。</span>
              </div>
            ) : null
          ) : rows.length === 0 ? (
            <div className="absolute inset-0 flex items-center justify-center text-ink-500 text-sm px-8 text-center pointer-events-none" style={{ zIndex: Z.pageHandle }}>
              <span>「{curMapName || '当前地图'}」还没有地点。可以<strong className="text-ink-300">单击这里的空白处</strong>就地新增地点，或到《地理风物》将地点的「所属地图」指到这里。</span>
            </div>
          ) : null}

          <svg
            id="geo-map-canvas"
            ref={svgRef}
            viewBox={`0 0 ${vp.w} ${vp.h}`}
            width={vp.w}
            height={vp.h}
            className="block"
            style={{ touchAction: 'none', cursor: (isImageMode || tool === 'select') ? 'grab' : 'crosshair' }}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerUp}
            onPointerLeave={onPointerLeave}
            onContextMenu={e => e.preventDefault()}
          >
            <defs>
              {/* 经纬底纹：世界坐标大间隔淡经纬线 */}
              <pattern id="gm-graticule" width={G * 6} height={G * 6} patternUnits="userSpaceOnUse">
                <path
                  d={`M ${G * 6} 0 L 0 0 0 ${G * 6}`}
                  fill="none"
                  style={{ stroke: mono ? 'rgb(var(--graph-grid))' : carto.graticule }}
                  strokeWidth={0.8 / kSafe}
                  strokeDasharray={`${4 / kSafe} ${4 / kSafe}`}
                  opacity={mono ? 1 : (tool === 'select' ? (mapStyle === 'tactical' || mapStyle === 'starchart' ? 0.28 : 0.18) : 0.1)}
                />
                <circle cx={0} cy={0} r={1.2 / kSafe} style={{ fill: mono ? 'rgb(var(--graph-grid))' : carto.graticule }} opacity={mono ? 1 : 0.22} />
              </pattern>

              {/* 绘制态六边形格网：精准无缝 pointy-top odd-r hex 密铺 */}
              <pattern id="gm-cells" width={HEX_W} height={HEX_ROW_H * 2} patternUnits="userSpaceOnUse">
                <path
                  d={`M ${HEX_W / 2} 0 L ${HEX_W} ${HEX_R / 2} L ${HEX_W} ${HEX_R * 1.5} L ${HEX_W / 2} ${HEX_R * 2} L 0 ${HEX_R * 1.5} L 0 ${HEX_R / 2} Z M ${HEX_W / 2} ${HEX_R * 2} L ${HEX_W / 2} ${HEX_R * 3}`}
                  fill="none"
                  style={{ stroke: 'rgb(var(--graph-grid))' }}
                  strokeWidth={1 / kSafe}
                  opacity={mono ? 1 : 0.5}
                />
              </pattern>

              {/* 类别制图纹理：山脉（小山峰）/ 秘境禁地（点刻迷雾）/ 遗迹（斜纹，path 供黑白审计取样） */}
              <pattern id="gm-pat-mountain" width={26} height={20} patternUnits="userSpaceOnUse">
                <path d="M 3 15 L 9 6 L 15 15 M 13 15 L 18 8 L 23 15" fill="none"
                  style={{ stroke: mono ? monoInk : carto.borderInk }} strokeWidth={1.1} strokeLinecap="round" strokeLinejoin="round" opacity={mono ? 1 : 0.42} />
              </pattern>
              <pattern id="gm-pat-secret" width={16} height={16} patternUnits="userSpaceOnUse">
                <circle cx="4" cy="4" r="1.1" style={{ fill: mono ? monoInk : carto.borderInk }} opacity={mono ? 1 : 0.32} />
                <circle cx="12" cy="11" r="0.9" style={{ fill: mono ? monoInk : carto.borderInk }} opacity={mono ? 1 : 0.28} />
              </pattern>
              <pattern id="gm-pat-ruin" width={12} height={12} patternUnits="userSpaceOnUse" patternTransform="rotate(35)">
                <path d="M 0 0 V 12" fill="none" style={{ stroke: mono ? monoInk : carto.borderInk }} strokeWidth={1.2} opacity={mono ? 1 : 0.3} />
              </pattern>
            </defs>

            {/* 背景交互层 */}
            <rect width="100%" height="100%" fill="transparent" onPointerDown={e => onPointerDown(e as RPointerEvent<SVGElement>, 'pan')} />

            <g transform={`translate(${view.x} ${view.y}) scale(${view.k})`}>
              {isImageMode ? (
                /* 纯图片静态展示：只渲染图片，不混杂任何六边形网格/区域/标记 */
                mapImage ? (
                  <image
                    href={mapImage}
                    x={0}
                    y={0}
                    width={mapImageSize?.w || 1600}
                    height={mapImageSize?.h || 900}
                    preserveAspectRatio="none"
                    style={{ pointerEvents: 'none' }}
                  />
                ) : null
              ) : (
                <>
                  {/* 经纬底纹随世界坐标系缩放平移 */}
                  <rect x={-view.x / view.k} y={-view.y / view.k} width={vp.w / view.k} height={vp.h / view.k}
                    fill="url(#gm-graticule)" pointerEvents="none" />

                  {/* 绘制态六边形细格网（区域层之下，不压住标签文字） */}
                  {tool !== 'select' && (
                    <rect x={-view.x / view.k} y={-view.y / view.k} width={vp.w / view.k} height={vp.h / view.k}
                      fill="url(#gm-cells)" pointerEvents="none" />
                  )}

                  {/* 第一层：区域填充、海岸水纹、国界与类别纹理（按层级浅→深叠放） */}
                  <g data-layer="map-regions">
                    {[...markers]
                      .filter(m => drawnIds.has(m.id))
                      .sort((a, b) => (depthMap.get(a.id) ?? 0) - (depthMap.get(b.id) ?? 0))
                      .map(mk => {
                        const shape = spaceShapes.get(mk.id); if (!shape || shape.cells.size === 0) return null
                        const oc = outlines.get(mk.id)
                        const col = mono ? monoInk : (spaceColors.get(mk.id) || MAP_SPACE_FALLBACK)
                        const fillCol = mono ? 'rgb(var(--graph-node))' : col
                        const active = hover === mk.id || selected === mk.id
                        const dim = hover && !active
                        const depth = depthMap.get(mk.id) ?? 0
                        const patId = categoryTextureId(mk.category)
                        const isPoint = tool === 'select' && isPointLandmark(mk.category, shape.cells.size)

                        const colDash = mono
                          ? (MONO_DASHES[depth % MONO_DASHES.length] || undefined)
                          : (tool === 'select' && depth === 1 && !active ? `${6 / kSafe} ${3.5 / kSafe}` : undefined)
                        const fillOp = depth === 0 ? 0.2 : depth === 1 ? 0.32 : depth === 2 ? 0.44 : 0.56
                        const strokeW = (active ? 2.4 : depth === 0 ? 1.8 : depth === 1 ? 1.35 : 1.15) / kSafe

                        return (
                          <g key={mk.id} data-space-id={mk.id}
                            opacity={mono ? 1 : (dim ? 0.42 : 1)}
                            onMouseEnter={tool === 'select' ? () => setHover(mk.id) : undefined}
                            onMouseLeave={tool === 'select' ? () => setHover(null) : undefined}
                            onPointerDown={e => onPointerDown(e, 'node', mk)}
                            style={{ cursor: tool === 'select' ? (selected === mk.id ? 'pointer' : 'grab') : 'crosshair' }}>
                            {/* 大陆 / 顶级版图：两圈极淡海岸水纹 */}
                            {mono ? null : oc && depth === 0 && tool === 'select' && (
                              <>
                                <path d={oc} fill="none" strokeLinejoin="round" style={{ stroke: carto.coastRipple }}
                                  strokeWidth={14 / kSafe} strokeOpacity={active ? 0.14 : 0.08} pointerEvents="none" />
                                <path d={oc} fill="none" strokeLinejoin="round" style={{ stroke: carto.coastRipple }}
                                  strokeWidth={6 / kSafe} strokeOpacity={active ? 0.24 : 0.14} pointerEvents="none" />
                              </>
                            )}

                            {/* 主体填充与层级国界线 */}
                            {oc && (
                              <path d={oc} fillRule="evenodd"
                                fillOpacity={mono ? 1 : (isPoint ? 0.16 : active ? Math.min(0.7, fillOp + 0.16) : fillOp)}
                                strokeOpacity={mono ? 1 : (isPoint ? 0.48 : active ? 1 : 0.85)}
                                strokeWidth={strokeW}
                                strokeLinejoin="round" strokeDasharray={colDash}
                                style={{ fill: fillCol, stroke: mono ? monoInk : (active ? col : (depth === 0 || depth >= 2 ? col : carto.borderInk)) }} />
                            )}

                            {/* 类别纹理叠加（山脉 / 秘境 / 禁地 / 遗迹） */}
                            {oc && patId && shape.cells.size > 4 && (
                              <path d={oc} fillRule="evenodd" fill={`url(#${patId})`} pointerEvents="none" opacity={mono ? 1 : 0.85} />
                            )}
                          </g>
                        )
                      })}
                  </g>

                  {/* 框选预览范围（六边形外接盒） */}
                  {tool !== 'select' && boxPreview && (() => {
                    const minGx = Math.min(boxPreview.x0, boxPreview.x1)
                    const maxGx = Math.max(boxPreview.x0, boxPreview.x1)
                    const minGy = Math.min(boxPreview.y0, boxPreview.y1)
                    const maxGy = Math.max(boxPreview.y0, boxPreview.y1)
                    const hasOdd = minGy !== maxGy || ((minGy & 1) === 1)
                    const hasEven = minGy !== maxGy || ((minGy & 1) === 0)
                    const x0 = (minGx + (hasEven ? 0 : 0.5)) * HEX_W
                    const x1 = (maxGx + (hasOdd ? 1.5 : 1)) * HEX_W
                    const y0 = minGy * HEX_ROW_H
                    const y1 = maxGy * HEX_ROW_H + HEX_H
                    return (
                      <rect x={x0} y={y0} width={x1 - x0} height={y1 - y0} rx={4}
                        style={{ fill: 'rgb(var(--graph-accent-text))', stroke: 'rgb(var(--graph-accent-text))' }}
                        fillOpacity={mono ? 1 : 0.16} strokeWidth={1.8 / kSafe} strokeDasharray={`${6 / kSafe} ${4 / kSafe}`} pointerEvents="none" />
                    )
                  })()}

                  {/* 第二层：关联高亮轮廓（浏览态贴合有机轮廓，绘制态贴合精确六边形边） */}
                  <g data-layer="map-overlays" pointerEvents="none">
                    {markers.map(mk => {
                      if (!drawnIds.has(mk.id)) return null
                      const lk = linked.get(mk.id)
                      if (!lk) return null
                      const shape = spaceShapes.get(mk.id)
                      if (!shape?.cells.size) return null
                      const rings: { key: 'foreshadow' | 'character' | 'timeline'; label: string; color: string }[] = []
                      if (layers.foreshadow && lk.foreshadow.length) rings.push({ key: 'foreshadow', label: '伏', color: LAYER_COLORS.foreshadow })
                      if (layers.character && lk.character.length) rings.push({ key: 'character', label: '角', color: LAYER_COLORS.character })
                      if (layers.timeline && lk.timeline.length) rings.push({ key: 'timeline', label: '时', color: LAYER_COLORS.timeline })
                      if (rings.length === 0) return null
                      const outlineD = tool === 'select'
                        ? (outlines.get(mk.id) || '')
                        : computeCellOutlinePath(shape.cells, G)
                      if (!outlineD) return null
                      const primary = rings[0]
                      const sw = Math.max(1.3, 2 / kSafe)
                      const haloSw = Math.max(2.6, 3.8 / kSafe)
                      const dash = mono ? (monoLayerDash(primary.key) || undefined) : (rings.length > 1 ? `${6 / kSafe} ${3 / kSafe}` : undefined)
                      const lay = labelLayouts.get(mk.id)
                      const badgeX = lay ? lay.pointX : shape.bbox.x + shape.bbox.w
                      const badgeY = lay ? lay.pointY - 10 / kSafe : shape.bbox.y
                      const dotR = 3.2 / kSafe
                      return (
                        <g key={`ring-${mk.id}`}>
                          <path d={outlineD} fill="none" strokeLinecap="round" strokeLinejoin="round"
                            style={{ stroke: mono ? 'rgb(var(--graph-halo))' : 'rgb(var(--ink-900))' }} strokeWidth={haloSw} strokeOpacity={mono ? 1 : 0.72} />
                          <path d={outlineD} fill="none" strokeLinecap="round" strokeLinejoin="round"
                            style={{ stroke: mono ? monoInk : primary.color }} strokeWidth={sw} strokeOpacity={mono ? 1 : 0.92}
                            strokeDasharray={dash} />
                          {rings.length > 1 && rings.map((ring, ri) => (
                            mono ? (
                              <text key={ring.key} x={badgeX + (ri - (rings.length - 1) / 2) * (10 / kSafe)} y={badgeY} textAnchor="middle"
                                fontSize={10 / kSafe} fontWeight={700}
                                style={{ fill: monoInk, paintOrder: 'stroke', stroke: 'rgb(var(--graph-halo))', strokeWidth: 2.5 / kSafe }}>
                                {ring.label}
                              </text>
                            ) : (
                              <circle key={ring.key} cx={badgeX + (ri - (rings.length - 1) / 2) * (dotR * 2.4)} cy={badgeY} r={dotR}
                                style={{ fill: ring.color, stroke: 'rgb(var(--ink-900))' }} strokeWidth={1.1 / kSafe} />
                            )
                          ))}
                        </g>
                      )
                    })}
                  </g>

                  {/* 第三层：顶层地标符号、防堆叠地名注记与详图穿透角标 */}
                  <g data-layer="map-labels">
                    {[...markers]
                      .filter(m => drawnIds.has(m.id))
                      .sort((a, b) => (depthMap.get(a.id) ?? 0) - (depthMap.get(b.id) ?? 0))
                      .map(mk => {
                        const lay = labelLayouts.get(mk.id)
                        if (!lay) return null
                        const col = mono ? monoInk : (spaceColors.get(mk.id) || MAP_SPACE_FALLBACK)
                        const active = hover === mk.id || selected === mk.id
                        const dim = hover && !active
                        const depth = depthMap.get(mk.id) ?? 0
                        const childMap = childMapByMarkerId.get(mk.id)
                        const { showLabel, isPoint, fsView, pointX, pointY } = lay
                        return (
                          <g key={`lbl-${mk.id}`} opacity={mono ? 1 : (dim ? 0.38 : 1)}>
                            {isPoint && (
                              <g
                                onMouseEnter={tool === 'select' ? () => setHover(mk.id) : undefined}
                                onMouseLeave={tool === 'select' ? () => setHover(null) : undefined}
                                onPointerDown={e => onPointerDown(e, 'node', mk)}
                                style={{ cursor: tool === 'select' ? 'pointer' : 'crosshair' }}
                              >
                                <title>{`${mk.name}（${mk.category}）`}</title>
                                {mk.category === '城市' ? (
                                  <>
                                    <circle cx={pointX} cy={pointY} r={5.5 / kSafe}
                                      style={{ fill: 'rgb(var(--graph-halo))', stroke: col }} strokeWidth={1.6 / kSafe} />
                                    <circle cx={pointX} cy={pointY} r={2.2 / kSafe} style={{ fill: col }} />
                                  </>
                                ) : mk.category === '遗迹' ? (
                                  <polygon
                                    points={`${pointX},${pointY - 5.5 / kSafe} ${pointX + 5.5 / kSafe},${pointY} ${pointX},${pointY + 5.5 / kSafe} ${pointX - 5.5 / kSafe},${pointY}`}
                                    style={{ fill: 'rgb(var(--graph-halo))', stroke: col }} strokeWidth={1.6 / kSafe} />
                                ) : (
                                  <polygon
                                    points={`${pointX},${pointY - 6 / kSafe} ${pointX + 2 / kSafe},${pointY - 2 / kSafe} ${pointX + 6 / kSafe},${pointY} ${pointX + 2 / kSafe},${pointY + 2 / kSafe} ${pointX},${pointY + 6 / kSafe} ${pointX - 2 / kSafe},${pointY + 2 / kSafe} ${pointX - 6 / kSafe},${pointY} ${pointX - 2 / kSafe},${pointY - 2 / kSafe}`}
                                    style={{ fill: col, stroke: 'rgb(var(--graph-halo))' }} strokeWidth={1.2 / kSafe} />
                                )}
                              </g>
                            )}

                            {showLabel && (
                              <text
                                x={lay.x}
                                y={lay.y}
                                textAnchor="middle"
                                dominantBaseline="central"
                                fontSize={fsView}
                                fontWeight={depth === 0 ? 700 : depth === 1 ? 600 : 500}
                                letterSpacing={depth === 0 ? `${3.5 / kSafe}px` : depth === 1 ? `${1.2 / kSafe}px` : undefined}
                                pointerEvents="none"
                                style={{
                                  fill: mono ? monoInk : (depth === 0 ? 'rgb(var(--ink-100))' : depth === 1 ? 'rgb(var(--ink-100))' : col),
                                  fontFamily: !mono && (mapStyle === 'parchment' || mapStyle === 'inkwash') && depth === 0 ? '"Noto Serif SC", "Source Han Serif SC", Georgia, serif' : undefined,
                                  paintOrder: 'stroke',
                                  stroke: 'rgb(var(--graph-halo))',
                                  strokeWidth: (depth <= 1 ? 4.2 : 3.4) / kSafe,
                                }}
                              >
                                {mk.name}
                              </text>
                            )}

                            {tool === 'select' && childMap && showLabel && (
                              <g
                                transform={`translate(${lay.x}, ${lay.y + fsView * 0.92 + 3 / kSafe})`}
                                style={{ cursor: 'pointer' }}
                                onPointerDown={e => e.stopPropagation()}
                                onClick={e => {
                                  e.stopPropagation()
                                  enterChildMap(childMap.id)
                                  showToast(`已进入「${childMap.data['名称'] || '下级详图'}」`, 'info')
                                }}
                              >
                                <rect
                                  x={-25 / kSafe}
                                  y={-6.5 / kSafe}
                                  width={50 / kSafe}
                                  height={13 / kSafe}
                                  rx={6.5 / kSafe}
                                  style={{ fill: 'rgb(var(--ink-900))', stroke: 'rgb(var(--amber))' }}
                                  fillOpacity={mono ? 1 : 0.9}
                                  strokeOpacity={mono ? 1 : 0.7}
                                  strokeWidth={1 / kSafe}
                                />
                                <text
                                  x={0}
                                  y={0.5 / kSafe}
                                  textAnchor="middle"
                                  dominantBaseline="central"
                                  fontSize={8.5 / kSafe}
                                  fontWeight={600}
                                  style={{ fill: 'rgb(var(--amber))' }}
                                >
                                  ↗ 详图
                                </text>
                              </g>
                            )}
                          </g>
                        )
                      })}
                  </g>

                  {/* 悬停六边形预览 */}
                  {tool !== 'select' && hoverCell && (
                    <polygon points={hexPolygonPoints(hoverCell.gx, hoverCell.gy, G)}
                      style={{ fill: 'rgb(var(--graph-accent-text))', stroke: 'rgb(var(--graph-accent-text))' }}
                      fillOpacity={mono ? 1 : 0.18} strokeWidth={2 / kSafe} pointerEvents="none" />
                  )}
                </>
              )}
            </g>
          </svg>

          {/* 左上角浮动区：侧栏折叠开关 + 跨图穿透面包屑 */}
          <div className="absolute top-3 left-3 flex items-center gap-1.5 flex-wrap max-w-[calc(100%-9rem)]" style={{ zIndex: Z.pageHandle }}>
            <button
              type="button"
              onClick={() => setSidebarCollapsed(c => !c)}
              title={sidebarCollapsed ? '展开左侧地图与范围栏' : '收起左侧栏以获得更大画布视野'}
              aria-label={sidebarCollapsed ? '展开左侧栏' : '收起左侧栏'}
              className={FLOAT_BTN_CLS}
            >
              {sidebarCollapsed ? <PanelLeftOpen size={14} /> : <PanelLeftClose size={14} />}
            </button>

            {!isImageMode && breadcrumbs.length > 1 && (
              <nav aria-label="地图层级面包屑" className="inline-flex items-center gap-1 h-8 px-2.5 rounded-lg border border-ink-700/80 bg-ink-900/85 backdrop-blur shadow-lg text-11">
                {breadcrumbs.map((bc, idx) => {
                  const isLast = idx === breadcrumbs.length - 1
                  return (
                    <span key={bc.id} className="inline-flex items-center gap-1 min-w-0">
                      {idx > 0 && <ChevronRight size={11} className="text-ink-600 shrink-0" />}
                      {isLast ? (
                        <span className="text-amber font-medium truncate max-w-[9rem]">{bc.name}</span>
                      ) : (
                        <button
                          type="button"
                          onClick={() => navigateBreadcrumb(bc.id, bc.focusMarkerName)}
                          title={`返回「${bc.name}」${bc.focusMarkerName ? `并定位到「${bc.focusMarkerName}」` : ''}`}
                          className="text-ink-300 hover:text-amber transition-colors truncate max-w-[9rem]"
                        >
                          {bc.name}
                        </button>
                      )}
                    </span>
                  )
                })}
              </nav>
            )}
          </div>

          {/* 绘制态顶部提示条 */}
          {!isImageMode && tool !== 'select' && paintTarget && (
            <div className="absolute top-3 left-1/2 -translate-x-1/2 flex items-center gap-2 rounded-full border border-amber/40 bg-ink-900/90 backdrop-blur px-3 py-1.5 shadow-lg max-w-[calc(100%-10rem)]"
              style={{ zIndex: Z.pageHandle }}>
              <span className="w-2 h-2 rounded-full bg-amber shrink-0" />
              <span className="text-11 text-amber truncate">
                {tool === 'erase' ? '橡皮擦除' : '画笔涂格'}：{byId.get(paintTarget)?.name}
              </span>
              <span className="text-10 text-ink-500 hidden sm:inline">单击一格 · 拖动框选批量 · Esc 完成</span>
              <Button variant="bare" onClick={finishPaint} className="text-10 text-ink-300 hover:text-ink-100 shrink-0">完成</Button>
            </div>
          )}

          {/* 右上角浮动缩放控件：＋ / － / 适应 / 定位选中 */}
          <div className="absolute top-3 right-3 flex flex-col gap-1.5" style={{ zIndex: Z.pageHandle }}>
            <button type="button" onClick={() => zoomBy(1.25)} title="放大画面（手机 / 平板没有滚轮时用）" aria-label="放大画面" className={FLOAT_BTN_CLS}>
              <Plus size={14} />
            </button>
            <button type="button" onClick={() => zoomBy(0.8)} title="缩小画面（手机 / 平板没有滚轮时用）" aria-label="缩小画面" className={FLOAT_BTN_CLS}>
              <Minus size={14} />
            </button>
            <FloatBtn onClick={fitView} title="适应画面（把全部内容放进视野）" ariaLabel="适应画面"><Maximize2 size={13} /></FloatBtn>
            {!isImageMode && selected && (
              <FloatBtn onClick={() => fitToMarker(selected)} title="定位到选中范围" ariaLabel="定位选中范围"><LocateFixed size={13} /></FloatBtn>
            )}
          </div>

          {/* 按需浮动检查卡（未选中时隐藏，释放 100% 画布宽度） */}
          {showInspector && (
            <div
              className="absolute top-3 right-14 bottom-16 w-80 max-w-[calc(100%-5rem)] rounded-2xl border border-ink-700/80 bg-ink-900/95 backdrop-blur-md shadow-2xl overflow-y-auto p-4"
              style={{ zIndex: Z.pageHandle + 1 }}
            >
              {addPos ? (
                <AddMarkerForm
                  categories={categoryNames}
                  parentOptions={markers.map(m => m.name)}
                  onCancel={() => setAddPos(null)}
                  onCreate={createMarker}
                />
              ) : selMarker ? (
                <DetailPanel
                  marker={selMarker}
                  linked={selLinked}
                  cells={spaceShapes.get(selMarker.id)?.cells.size ?? 0}
                  kmPerCell={kmPerCell}
                  categories={categoryNames}
                  painting={tool !== 'select' && paintTarget === selMarker.id}
                  color={mono ? monoInk : (spaceColors.get(selMarker.id) || MAP_SPACE_FALLBACK)}
                  parentOptions={markers.filter(m => m.id !== selMarker.id).map(m => m.name)}
                  childMap={childMapByMarkerId.get(selMarker.id) ?? null}
                  availableChildMaps={availableChildMaps}
                  onEnterChildMap={id => {
                    enterChildMap(id)
                    const m = maps.find(x => x.id === id)
                    showToast(`已进入「${m?.data['名称'] || '下级详图'}」`, 'info')
                  }}
                  onCreateChildMap={() => {
                    setChildMapDraft({
                      mk: selMarker,
                      name: `${selMarker.name}详图`,
                      kmPerCell: String(suggestChildScale(kmPerCell, selMarker.category)),
                      note: `「${selMarker.name}」的局部详细地图（穿透自「${curMapName}」）。`,
                    })
                  }}
                  onBindChildMap={targetId => void bindChildMap(targetId, selMarker.name)}
                  onUnbindChildMap={targetId => void unbindChildMap(targetId)}
                  onPatch={updateSelected}
                  onClearPainted={clearCoords}
                  onPaint={() => startPaint(selMarker.id, 'paint')}
                  onDelete={deleteMarker}
                  onGotoTable={gotoTable}
                  onFit={() => fitToMarker(selMarker.id)}
                  onClose={() => selectMarker(null)}
                />
              ) : null}
            </div>
          )}

          {/* 底部居中浮动工具轨：仅六边形模式显示 */}
          {!isImageMode && (
            <div className="absolute bottom-4 left-1/2 -translate-x-1/2 flex items-center gap-1 rounded-xl border border-ink-700/80 bg-ink-900/90 backdrop-blur p-1 shadow-xl"
              style={{ zIndex: Z.pageHandle }}>
              <RailBtn active={tool === 'select'} onClick={() => chooseTool('select')} title="选择 (V)：点范围看详情 · 双击有详图的范围穿透进入 · 拖范围平移 · 拖空白平移画布 · 点空白新增">
                <MousePointer2 size={13} /> 选择
              </RailBtn>
              <RailBtn active={tool === 'paint'} onClick={() => chooseTool('paint')} title="画笔 (B)：单击涂一格 · 拖动框选批量涂">
                <Pencil size={13} /> 画笔
              </RailBtn>
              <RailBtn active={tool === 'erase'} onClick={() => chooseTool('erase')} title="橡皮 (E)：单击擦一格 · 拖动框选批量擦">
                <Eraser size={13} /> 橡皮
              </RailBtn>
              <span className="w-px h-5 bg-ink-700 mx-1" aria-hidden="true" />
              <button type="button" onClick={() => void undo()} disabled={!canUndo} title="撤销 (Ctrl+Z)" aria-label="撤销"
                className="inline-flex items-center justify-center h-7 w-7 rounded-lg text-ink-300 hover:text-amber hover:bg-ink-800 disabled:opacity-30 disabled:cursor-not-allowed transition-colors">
                <Undo2 size={14} />
              </button>
              <button type="button" onClick={() => void redo()} disabled={!canRedo} title="重做 (Ctrl+Shift+Z / Ctrl+Y)" aria-label="重做"
                className="inline-flex items-center justify-center h-7 w-7 rounded-lg text-ink-300 hover:text-amber hover:bg-ink-800 disabled:opacity-30 disabled:cursor-not-allowed transition-colors">
                <Redo2 size={14} />
              </button>
            </div>
          )}

          {/* 动态双色刻度比例尺（左下角，纯图片模式隐藏） */}
          {!isImageMode && !loading && (
            <div className="absolute left-3 bottom-4 pointer-events-none select-none flex flex-col gap-1" style={{ zIndex: Z.pageHandle }}>
              <div className="flex items-end justify-between text-9 tabular-nums text-ink-400" style={{ width: scaleBar.widthPx }}>
                <span>0</span>
                <span>{scaleBar.halfLabel}</span>
                <span className="text-ink-200 font-medium">{scaleBar.label}</span>
              </div>
              <div className="flex h-1.5 rounded-sm overflow-hidden border border-ink-600/80" style={{ width: scaleBar.widthPx }}>
                <span className="flex-1 bg-amber/90" />
                <span className="flex-1 bg-ink-900/90" />
              </div>
              <span className="text-9 text-ink-500">1 格 = {formatDistance(kmPerCell)}</span>
            </div>
          )}

          {/* 八角风玫瑰指北针（右下角，纯图片模式隐藏） */}
          {!isImageMode && (
            <div className="absolute right-3 bottom-4 pointer-events-none select-none flex flex-col items-center gap-0.5" style={{ zIndex: Z.pageHandle }} aria-hidden="true">
              <svg width="34" height="34" viewBox="0 0 36 36">
                <circle cx="18" cy="18" r="14" fill="none" style={{ stroke: 'rgb(var(--ink-700))' }} strokeWidth="0.9" strokeDasharray="2 2" />
                <circle cx="18" cy="18" r="10" fill="none" style={{ stroke: 'rgb(var(--ink-700))' }} strokeWidth="0.7" />
                {/* 次方位四角 */}
                <path d="M18 18 L24 12 L19.8 18 Z" style={{ fill: 'rgb(var(--ink-600))' }} />
                <path d="M18 18 L24 24 L18 19.8 Z" style={{ fill: 'rgb(var(--ink-600))' }} />
                <path d="M18 18 L12 24 L16.2 18 Z" style={{ fill: 'rgb(var(--ink-600))' }} />
                <path d="M18 18 L12 12 L18 16.2 Z" style={{ fill: 'rgb(var(--ink-600))' }} />
                {/* 主方位指针 */}
                <path d="M18 4 L20.6 18 L18 18 Z" style={{ fill: 'rgb(var(--amber))' }} />
                <path d="M18 4 L15.4 18 L18 18 Z" style={{ fill: 'rgb(var(--ink-200))' }} />
                <path d="M18 32 L20.6 18 L18 18 Z" style={{ fill: 'rgb(var(--ink-700))' }} />
                <path d="M18 32 L15.4 18 L18 18 Z" style={{ fill: 'rgb(var(--ink-500))' }} />
                <path d="M32 18 L18 15.4 L18 20.6 Z" style={{ fill: 'rgb(var(--ink-600))' }} />
                <path d="M4 18 L18 15.4 L18 20.6 Z" style={{ fill: 'rgb(var(--ink-500))' }} />
                <circle cx="18" cy="18" r="2" style={{ fill: 'rgb(var(--ink-900))', stroke: 'rgb(var(--amber))' }} strokeWidth="1" />
              </svg>
              <span className="text-9 font-semibold tracking-widest text-amber/90">N</span>
            </div>
          )}
        </div>
      </div>

      {/* 底部状态条 */}
      <div className="px-4 py-1.5 border-t border-ink-700/60 bg-ink-900/60 flex items-center gap-3 flex-wrap text-10 text-ink-400 shrink-0">
        {isImageMode ? (
          <>
            <span className="flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full inline-block bg-amber/80" />
              纯图片静态展示模式
              {mapNote && <span className="text-ink-500 hidden lg:inline truncate max-w-[20rem]"> · {mapNote}</span>}
            </span>
            <span className="ml-auto text-ink-500">
              拖动画布平移 · 滚轮或 ＋/－ 缩放画面 · 点击「切回六边形地图」恢复编辑
            </span>
          </>
        ) : (
          <>
            <span className="flex items-center gap-1.5">
              {mono
                ? <svg width="12" height="12" aria-hidden="true"><rect x="1.5" y="1.5" width="9" height="9" rx="2" fill="none" style={{ stroke: monoInk }} strokeWidth="1.6" strokeDasharray="7 5" /></svg>
                : <span className="w-2.5 h-2.5 rounded-full inline-block" style={{ background: carto.palette[0] }} />}
              {mono ? '黑白下按轮廓线型与名称区分层级' : `${carto.label}风格（六边形格网）· 双击有详图的地点可穿透进入`}
              {mapNote && <span className="text-ink-500 hidden lg:inline truncate max-w-[20rem]"> · {mapNote}</span>}
            </span>
            <span className="ml-auto flex items-center gap-3">
              {anyLayerOn && (
                <>叠加：
                  {layers.foreshadow && <span className="flex items-center gap-1">
                    {mono ? <svg width="12" height="12" aria-hidden="true"><rect x="1.5" y="1.5" width="9" height="9" rx="2" fill="none" style={{ stroke: monoInk }} strokeWidth="1.6" strokeDasharray={monoLayerDash('foreshadow') || undefined} /></svg> : <span className="w-2.5 h-2.5 rounded-full inline-block" style={{ background: LAYER_COLORS.foreshadow }} />}
                    伏笔</span>}
                  {layers.character && <span className="flex items-center gap-1">
                    {mono ? <svg width="12" height="12" aria-hidden="true"><rect x="1.5" y="1.5" width="9" height="9" rx="2" fill="none" style={{ stroke: monoInk }} strokeWidth="1.6" strokeDasharray={monoLayerDash('character') || undefined} /></svg> : <span className="w-2.5 h-2.5 rounded-full inline-block" style={{ background: LAYER_COLORS.character }} />}
                    角色</span>}
                  {layers.timeline && <span className="flex items-center gap-1">
                    {mono ? <svg width="12" height="12" aria-hidden="true"><rect x="1.5" y="1.5" width="9" height="9" rx="2" fill="none" style={{ stroke: monoInk }} strokeWidth="1.6" strokeDasharray={monoLayerDash('timeline') || undefined} /></svg> : <span className="w-2.5 h-2.5 rounded-full inline-block" style={{ background: LAYER_COLORS.timeline }} />}
                    时间脉络</span>}
                </>
              )}
              <span className="text-ink-500">
                {tool === 'select'
                  ? '单击空白新增 · 拖空白平移 · 滚轮或 ＋/－ 缩放画面 · V / B / E 切工具'
                  : `${tool === 'erase' ? '橡皮' : '画笔'}：单击一格 · 拖动框选批量${tool === 'erase' ? '擦除' : '涂格'} · 右键 / Esc 完成`}
              </span>
            </span>
          </>
        )}
      </div>

      {!isImageMode && pickerOpen && (
        <RangePicker
          rows={rows}
          drawnCells={new Map(markers.filter(m => (spaceShapes.get(m.id)?.cells.size ?? 0) > 0).map(m => [m.id, spaceShapes.get(m.id)!.cells.size]))}
          onPick={pickRange}
          onClose={() => setPickerOpen(false)}
        />
      )}

      {/* 当前地图比例尺与信息弹窗 */}
      <MapInfoModal
        open={editMapModalOpen && !!curMap}
        title="当前地图比例尺与信息"
        name={curMap?.data['名称'] || ''}
        kmPerCell={String(kmPerCell)}
        note={curMap?.data['说明'] || ''}
        linkedPlace={curMap?.data['对应地点'] || ''}
        parentMap={curMap?.data['上级地图'] || ''}
        placeOptions={allPlaceNames}
        parentMapOptions={maps.filter(m => m.id !== curMap?.id).map(m => m.data['名称'] || '').filter(Boolean)}
        onSubmit={v => void saveCurMapInfo(v)}
        onCancel={() => setEditMapModalOpen(false)}
      />

      {/* 从地点一键新建下级详图弹窗 */}
      <MapInfoModal
        open={!!childMapDraft}
        title={childMapDraft ? `新建「${childMapDraft.mk.name}」详细地图` : '新建详细地图'}
        name={childMapDraft?.name || ''}
        kmPerCell={childMapDraft?.kmPerCell || '0.1'}
        note={childMapDraft?.note || ''}
        linkedPlace={childMapDraft?.mk.name || ''}
        parentMap={curMapName}
        placeOptions={allPlaceNames}
        parentMapOptions={maps.map(m => m.data['名称'] || '').filter(Boolean)}
        onSubmit={v => {
          const targetMk = childMapDraft?.mk
          setChildMapDraft(null)
          if (targetMk) {
            void createChildMapForMarker(targetMk, {
              name: v.name,
              kmPerCell: v.kmPerCell,
              note: v.note,
              placeName: v.linkedPlace,
              parentMapName: v.parentMap,
            })
          }
        }}
        onCancel={() => setChildMapDraft(null)}
      />
    </div>
  )
}
