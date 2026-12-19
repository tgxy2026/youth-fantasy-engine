import { useEffect, useMemo, useState } from 'react'
import { Z } from '@/lib/app/zLayer'
import type { PointerEvent as RPointerEvent } from 'react'
import type { TabDef } from '@/lib/types'
import { MAP_SPACE_FALLBACK, MAP_CARTO_STYLES } from '@/lib/settings/palette'
import { DropOverlay } from '@/components/common/ImageDropZone'
import { usePersistedBool } from '@/lib/settings/uiPrefs'
import { useGeoMapModel } from '@/components/world/useGeoMapModel'
import {
  GeoMapSidebar, RangePicker, AddMarkerForm, DetailPanel, MapInfoModal,
} from '@/components/world/GeoMapParts'
import {
  LAYER_COLORS, G, HEX_W, HEX_R, HEX_H, HEX_ROW_H, hashNum,
  computeCellOutlinePath, hexPolygonPoints, computeScaleBar, suggestChildScale,
  type Marker,
} from '@/components/world/geoMapGeometry'
import {
  buildMapOutlines, computeMarkerVisualCenters, buildMapLabelLayouts, categoryTextureId, isPointLandmark,
} from '@/components/world/geoMapLayout'
import { useGeoMapEditorState } from '@/components/world/useGeoMapEditorState'
import GeoMapTopbar from '@/components/world/GeoMapTopbar'
import GeoMapFloatingHud from '@/components/world/GeoMapFloatingHud'
import GeoMapStatusBar from '@/components/world/GeoMapStatusBar'
import { GeoMapBackdropOverlay, GeoMapGraticuleGlyph } from '@/components/world/GeoMapBackdrop'
import GeoMapPinCard from '@/components/world/GeoMapPinCard'
import GeoMapMeasureLayer from '@/components/world/GeoMapMeasureLayer'
import GeoMapPinLayer from '@/components/world/GeoMapPinLayer'
import {
  buildMapExportSvg, computeExportPixels, computeExportWorldRect,
  type MapExportInput, type MapExportOptions,
} from '@/components/world/geoMapExport'
import { exportMapImage, resolveExportTheme } from '@/components/world/geoMapExportDom'
import GeoMapExportDialog from '@/components/world/GeoMapExportDialog'
import { useMonoTheme } from '@/lib/settings/useMonoTheme'
import { monoDashLookup } from '@/lib/settings/monoMarks'
import { MAP_MONO_STYLES } from '@/components/world/geoMapMono'
import GeoMapMonoDefs from '@/components/world/GeoMapMonoDefs'
import * as db from '@/lib/db'
import { showToast } from '@/components/dialogs/dialogs'
import { registerFormEditor, tableLeaseKey } from '@/lib/agentHost/formLease'

export default function GeoMapEditor({ tab }: { tab: TabDef }) {
  // 🔴 纯黑白（3.1.1）：图层语义色失效 ⇒ 改由线型承载；地块层级色失效 ⇒ 改由轮廓线型按深度承载。
  const mono = useMonoTheme()
  const monoInk = 'rgb(var(--ink-100))'
  const monoLayerDash = useMemo(() => monoDashLookup(['foreshadow', 'character', 'timeline']), [])

  const [sidebarCollapsed, setSidebarCollapsed] = usePersistedBool('geo-map-sidebar-collapsed', false)
  const [styleMenuOpen, setStyleMenuOpen] = useState(false)
  const [editMapModalOpen, setEditMapModalOpen] = useState(false)
  const [exportOpen, setExportOpen] = useState(false)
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
    editing, setEditing, tool, paintTarget, chooseTool, startPaint, finishPaint, pickerOpen, setPickerOpen, openPicker, pickRange,
    boxPreview, hoverCell, undo, redo, canUndo, canRedo, vp,
    mapMode, mapImage, mapImageSize, setMapImageSize,
    pins, pinsCorrupted, selectedPin, pinDragPos, danglingPinIds, selectPin, updatePin, removePin,
    measureStart, measureEnd,
  } = useGeoMapModel()

  const carto = MAP_CARTO_STYLES[mapStyle]
  const monoStyle = MAP_MONO_STYLES[mapStyle] ?? MAP_MONO_STYLES.parchment
  const mapSeed = useMemo(() => (mapId ? (hashNum(mapId) % 997) + 1 : 1), [mapId])

  const outlines = useMemo(
    () => buildMapOutlines({ markers, spaceShapes, tool, mapSeed }),
    [markers, spaceShapes, tool, mapSeed],
  )

  const { visualCenters, hasDrawnChildrenById } = useMemo(
    () => computeMarkerVisualCenters({ markers, spaceShapes, drawnIds }),
    [markers, spaceShapes, drawnIds],
  )

  const kSafe = Math.max(view.k, 0.05)

  const labelLayouts = useMemo(
    () => buildMapLabelLayouts({
      markers, drawnIds, hover, selected, depthMap, childMapByMarkerId, spaceShapes,
      visualCenters, hasDrawnChildrenById, tool, kSafe, view,
    }),
    [markers, drawnIds, hover, selected, depthMap, childMapByMarkerId, spaceShapes, visualCenters, hasDrawnChildrenById, tool, kSafe, view],
  )
  const scaleBar = useMemo(() => computeScaleBar(view.k, kmPerCell), [view.k, kmPerCell])
  const { allPlaceNames, availableChildMaps, saveCurMapInfo, onPickMapImage, dropMap } = useGeoMapEditorState({
    maps, curMap, mapId, allRows, mapImage, loading, setMapImageSize, load,
  })

  const isImageMode = mapMode === '图片'
  const pinList = useMemo(() => pins.map(p => (
    pinDragPos && pinDragPos.id === p.id ? { ...p, x: pinDragPos.x, y: pinDragPos.y } : p
  )), [pins, pinDragPos])
  const shownPin = selectedPin
    ? (pinList.find(p => p.id === selectedPin.id) ?? selectedPin)
    : null
  const showInspector = !isImageMode && !!(addPos || selMarker || selectedPin)

  const makeExportInput = (): MapExportInput => ({
    mapName: curMapName || '地图',
    mapMode,
    kmPerCell,
    mapStyle,
    mapSeed,
    markers,
    spaceShapes,
    spaceColors,
    depthMap,
    drawnIds,
    visualCenters,
    childMapByMarkerId,
    pins: pinList,
    vp,
    view,
    mapImage,
    mapImageSize,
    mono,
  })
  const estimateExport = (opts: MapExportOptions) => {
    const input = makeExportInput()
    const rect = computeExportWorldRect(input, opts)
    return computeExportPixels(rect, opts.scale)
  }
  const handleExport = async (opts: MapExportOptions): Promise<boolean> => {
    if (isImageMode && !mapImage) {
      showToast('当前纯图片模式还没有上传图片，无法导出', 'error')
      return false
    }
    try {
      const input = makeExportInput()
      const out = buildMapExportSvg(input, opts, resolveExportTheme())
      const res = await exportMapImage(out.svg, out.width, out.height, input.mapName)
      if (!res.ok) {
        showToast('导出失败：' + (res.reason || '未知错误'), 'error')
        return false
      }
      if (res.fellBack) showToast(`PNG 导出失败（${res.reason || '环境不支持'}），已改为下载 SVG`, 'info')
      else showToast(`已导出地图 PNG（${out.width}×${out.height}）`, 'success')
      return true
    } catch (e) {
      showToast('导出失败：' + (e instanceof Error ? e.message : String(e)), 'error')
      return false
    }
  }

  return (
    <div data-adaptive-map className="flex flex-col h-full min-h-0">
      <GeoMapTopbar
        tabName={tab.name}
        curMapName={curMapName}
        hasCurMap={!!curMap}
        kmPerCell={kmPerCell}
        markerCount={markers.length}
        drawnCount={drawnIds.size}
        isImageMode={isImageMode}
        editing={editing}
        onToggleEditing={() => setEditing(v => !v)}
        mono={mono}
        monoInk={monoInk}
        monoLayerDash={monoLayerDash}
        mapStyle={mapStyle}
        carto={carto}
        styleMenuOpen={styleMenuOpen}
        onToggleStyleMenu={() => setStyleMenuOpen(v => !v)}
        onCloseStyleMenu={() => setStyleMenuOpen(false)}
        onPickMapStyle={setMapStyle}
        layers={layers}
        onToggleLayer={key => setLayers(l => ({ ...l, [key]: !l[key] }))}
        onOpenMapInfo={() => setEditMapModalOpen(true)}
        onOpenPicker={() => openPicker('paint')}
        onPickMapImage={f => void onPickMapImage(f)}
        tool={tool}
        onTogglePin={() => chooseTool('pin')}
        onToggleMeasure={() => chooseTool('measure')}
        onOpenExport={() => setExportOpen(true)}
      />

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
          style={{
            background: (!isImageMode && !mono)
              ? `radial-gradient(125% 95% at 50% 42%, ${carto.canvasBg} 0%, ${carto.canvasEdge} 82%)`
              : 'radial-gradient(125% 95% at 50% 42%, rgb(var(--ink-850)) 0%, rgb(var(--ink-900)) 76%)',
          }}>
          <GeoMapBackdropOverlay mapStyle={mapStyle} carto={carto} mono={mono} isImageMode={isImageMode} />

          {dropMap.dragging && <DropOverlay label="松开即可切换为纯图片展示" radius="" />}

          {!isImageMode && pinsCorrupted && (
            <div role="status" className="absolute top-3 left-1/2 -translate-x-1/2 rounded-full border border-amber/40 bg-ink-900/90 px-3 py-1 text-10 text-amber shadow"
              style={{ zIndex: Z.pageHandle }}>
              {pins.length > 0
                ? `图钉数据有损坏：已跳过无法识别的条目（保留 ${pins.length} 个）`
                : '图钉数据无法解析：已按无图钉处理，新增图钉会覆盖损坏内容'}
            </div>
          )}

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
              <span>「{curMapName || '当前地图'}」还没有地点。{editing ? <>可以<strong className="text-ink-300">单击这里的空白处</strong>就地新增地点，或到《地理风物》将地点的「所属地图」指到这里。</> : <>点击右上<strong className="text-ink-300">「编辑地图」</strong>后可单击空白处新增地点，或到《地理风物》将地点的「所属地图」指到这里。</>}</span>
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
              {/* 经纬底纹：随 6 套风格切换虚线/实线/十字/星轨/点阵 */}
              <pattern id="gm-graticule" width={G * 6} height={G * 6} patternUnits="userSpaceOnUse">
                <GeoMapGraticuleGlyph
                  mapStyle={mapStyle}
                  carto={carto}
                  mono={mono}
                  kSafe={kSafe}
                  cellSpan={G * 6}
                  editing={editing}
                />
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
              {mono && <GeoMapMonoDefs style={mapStyle} ink={monoInk} />}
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
                          ? (monoStyle.depthDash[depth % monoStyle.depthDash.length] || undefined)
                          : (tool === 'select' && depth === 1 && !active ? `${6 / kSafe} ${3.5 / kSafe}` : undefined)
                        const fillOp = Math.min(0.68, carto.fillOpacity + depth * 0.1)
                        const strokeW = (active ? 2.4 : depth === 0 ? 1.8 : depth === 1 ? 1.35 : 1.15) * (mono ? monoStyle.strokeScale : carto.borderWidthScale) / kSafe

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

                            {/* 黑白主题按制图风格叠加纯黑纹理（六套风格图案化区分；无 alpha，严格二值） */}
                            {mono && oc && (
                              <path d={oc} fillRule="evenodd" fill="url(#gm-mono-hatch)" pointerEvents="none" />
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
                                data-hover-title={`${mk.name}（${mk.category}）`}
                                onMouseEnter={tool === 'select' ? () => setHover(mk.id) : undefined}
                                onMouseLeave={tool === 'select' ? () => setHover(null) : undefined}
                                onPointerDown={e => onPointerDown(e, 'node', mk)}
                                style={{ cursor: tool === 'select' ? 'pointer' : 'crosshair' }}
                              >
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
                                  fill: mono ? monoInk : (depth <= 1 ? carto.labelInk : col),
                                  fontFamily: !mono && carto.serif && depth === 0 ? '"Noto Serif SC", "Source Han Serif SC", Georgia, serif' : undefined,
                                  paintOrder: 'stroke',
                                  stroke: mono ? 'rgb(var(--graph-halo))' : carto.labelHalo,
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

                  {/* 悬停六边形预览（仅画笔 / 橡皮） */}
                  {(tool === 'paint' || tool === 'erase') && hoverCell && (
                    <polygon points={hexPolygonPoints(hoverCell.gx, hoverCell.gy, G)}
                      style={{ fill: 'rgb(var(--graph-accent-text))', stroke: 'rgb(var(--graph-accent-text))' }}
                      fillOpacity={mono ? 1 : 0.18} strokeWidth={2 / kSafe} pointerEvents="none" />
                  )}

                  {/* 标尺测距层：不落库，只展示 */}
                  {tool === 'measure' && (
                    <GeoMapMeasureLayer
                      start={measureStart}
                      end={measureEnd}
                      kmPerCell={kmPerCell}
                      kSafe={kSafe}
                      mono={mono}
                      monoInk={monoInk}
                    />
                  )}

                  {/* 图钉层：纯图片模式不渲染；画笔/标尺工具下不拦截指针 */}
                  {!isImageMode && (
                    <GeoMapPinLayer
                      pins={pinList}
                      selectedPinId={selectedPin?.id ?? null}
                      danglingPinIds={danglingPinIds}
                      kSafe={kSafe}
                      mono={mono}
                      monoInk={monoInk}
                      interactive={tool === 'select' || tool === 'pin'}
                      onPinPointerDown={(e, pinId) => onPointerDown(e as unknown as RPointerEvent<SVGElement>, 'pin', undefined, pinId)}
                    />
                  )}
                </>
              )}
            </g>
          </svg>

          <GeoMapFloatingHud
            sidebarCollapsed={sidebarCollapsed}
            onToggleSidebar={() => setSidebarCollapsed(c => !c)}
            isImageMode={isImageMode}
            editing={editing}
            breadcrumbs={breadcrumbs}
            onNavigateBreadcrumb={navigateBreadcrumb}
            tool={tool}
            paintTarget={paintTarget}
            paintTargetName={paintTarget ? byId.get(paintTarget)?.name : undefined}
            onFinishPaint={finishPaint}
            onZoomIn={() => zoomBy(1.25)}
            onZoomOut={() => zoomBy(0.8)}
            onFitView={fitView}
            selected={selected}
            onFitSelected={fitToMarker}
            onChooseTool={chooseTool}
            canUndo={canUndo}
            canRedo={canRedo}
            onUndo={() => void undo()}
            onRedo={() => void redo()}
            loading={loading}
            scaleBar={scaleBar}
            kmPerCell={kmPerCell}
          >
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
              ) : shownPin ? (
                <GeoMapPinCard
                  pin={shownPin}
                  markers={markers.map(m => ({ id: m.id, name: m.name }))}
                  dangling={danglingPinIds.has(shownPin.id)}
                  geoLinked={shownPin.geoId && byId.has(shownPin.geoId)
                    ? { id: shownPin.geoId, name: byId.get(shownPin.geoId)!.name }
                    : undefined}
                  onUpdate={patch => void updatePin(shownPin.id, patch)}
                  onDelete={() => void removePin(shownPin.id)}
                  onClose={() => selectPin(null)}
                />
              ) : null}
            </div>
          )}

          </GeoMapFloatingHud>
        </div>
      </div>

      <GeoMapStatusBar
        isImageMode={isImageMode}
        editing={editing}
        mapNote={mapNote}
        mono={mono}
        monoInk={monoInk}
        cartoLabel={carto.label}
        cartoColor={carto.palette[0]}
        layers={layers}
        anyLayerOn={anyLayerOn}
        tool={tool}
        monoLayerDash={monoLayerDash}
      />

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
        onSubmit={v => { setEditMapModalOpen(false); void saveCurMapInfo(v) }}
        onCancel={() => setEditMapModalOpen(false)}
      />

      <GeoMapExportDialog
        open={exportOpen}
        isImageMode={isImageMode}
        hasImage={!!mapImage}
        estimate={estimateExport}
        onExport={handleExport}
        onClose={() => setExportOpen(false)}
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
