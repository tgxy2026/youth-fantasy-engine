import { useEffect, useMemo } from 'react'
import { Z } from '@/lib/app/zLayer'
import type { PointerEvent as RPointerEvent } from 'react'
import {
  Maximize2, MapPin, Pencil, ImagePlus, X, Plus, Minus, Layers, MousePointer2, Eraser, Undo2, Redo2, LocateFixed,
} from 'lucide-react'
import type { TabDef } from '@/lib/types'
import HelpPopover from '@/components/common/HelpPopover'
import { PAGE_DESCRIPTION_CLASS } from '@/components/common/PageHeader'
import { MAP_SPACE_FALLBACK } from '@/lib/settings/palette'
import { Button } from '@/components/common/Button'
import { useImageDrop, DropOverlay } from '@/components/common/ImageDropZone'
import { useGeoMapModel } from '@/components/world/useGeoMapModel'
import { GeoMapSidebar, RangePicker, AddMarkerForm, DetailPanel } from '@/components/world/GeoMapParts'
import { LAYER_COLORS, G, computeCellOutlinePath, computeCellFillPath } from '@/components/world/geoMapGeometry'
import { useMonoTheme } from '@/lib/settings/useMonoTheme'
import { monoDashLookup, MONO_DASHES } from '@/lib/settings/monoMarks'
import * as db from '@/lib/db'
import { showToast } from '@/components/dialogs/dialogs'
import { readMapImageFile, MAP_IMAGE_ACCEPT, MAP_IMAGE_HINT_SPEC } from '@/lib/media/mapImage'
import { registerFormEditor, tableLeaseKey } from '@/lib/agentHost/formLease'

/** 区域外轮廓的圆角半径（世界坐标）：0.24 格 ≈ 让 1km 方块的海岸线柔和一些，又不至于吃掉小范围 */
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

export default function GeoMapEditor({ tab }: { tab: TabDef }) {
  // 🔴 纯黑白（3.1.1）：图层语义色失效 ⇒ 改由线型承载（伏笔实线 / 角色虚线 / 时间脉络点线）；
  //    地块层级色失效 ⇒ 改由轮廓线型按深度承载。只在此主题下分支。
  const mono = useMonoTheme()
  const monoInk = 'rgb(var(--ink-100))'
  const monoLayerDash = useMemo(() => monoDashLookup(['foreshadow', 'character', 'timeline']), [])
  // 地图编辑页打开期间拒绝 Agent 改地图 / 地点 / 格子（页内状态与格集合都在本地，避免并发覆盖）
  useEffect(() => {
    const pid = db.getCurrentProjectId()
    const releaseMaps = registerFormEditor(pid, tableLeaseKey('geomaps'))
    const releaseGeo = registerFormEditor(pid, tableLeaseKey('geography'))
    return () => { releaseGeo(); releaseMaps() }
  }, [])
  const {
    curMapName, mapNote, rows, wrapRef, svgRef, load, categoryNames, markers, byId, depthMap,
    spaceColors, spaceShapes, drawnIds, linked, fitView, fitToMarker, zoomBy,
    onPointerDown, onPointerMove, onPointerUp, onPointerLeave,
    createMarker, updateSelected, clearCoords, deleteMarker, gotoTable, selMarker, selLinked, anyLayerOn,
    allRows, maps, mapId, setMapId, loading, view, hover, setHover, selected, selectMarker, addPos, setAddPos,
    layers, setLayers,
    tool, paintTarget, chooseTool, startPaint, finishPaint, pickerOpen, setPickerOpen, openPicker, pickRange,
    boxPreview, hoverCell, undo, redo, canUndo, canRedo, vp,
    mapMode, mapImage, mapImageSize, setMapImageSize,
  } = useGeoMapModel()

  /**
   * 每个范围的封闭外轮廓（圆角填充 path，世界坐标）。
   * 统一 1 格 = 1 公里 —— 直接算 1km 格的闭环，不再有档位缩放 / 聚合。
   */
  const outlines = useMemo(() => {
    const m = new Map<string, string>()
    for (const mk of markers) {
      const shape = spaceShapes.get(mk.id)
      if (!shape || shape.cells.size === 0) continue
      m.set(mk.id, computeCellFillPath(shape.cells, G, OUTLINE_CORNER))
    }
    return m
  }, [markers, spaceShapes])
  const kSafe = Math.max(view.k, 0.05)

  /**
   * 🔴 B8：上传 / 更换 / 清除底图。
   * `file = null` ⇒ 切回「格子」模式（底图数据一并清掉，避免留一份没用的 dataURL 占体积）。
   */
  const onPickMapImage = async (file: File | null) => {
    const row = maps.find(m => m.id === mapId)
    if (!row) { showToast('先选一张地图', 'error'); return }
    try {
      if (!file) {
        await db.saveTableRow({ ...row, data: { ...row.data, '底图模式': '格子', '底图': '' } })
        showToast('已切回格子模式（底图已清除）', 'success')
        load()
        return
      }
      const r = await readMapImageFile(file)
      await db.saveTableRow({
        ...row,
        data: { ...row.data, '底图模式': '图片', '底图': r.dataUrl },
      })
      showToast(
        `底图已就绪（${r.w}×${r.h} · ${Math.round(r.bytes / 1024)}KB${r.downscaled ? ' · 为控制体积已压缩' : ''}）`,
        'success',
      )
      load()
    } catch (e) {
      showToast(e instanceof Error ? e.message : '这张图不能用作底图', 'error')
    }
  }

  // 底图可以直接拖到画布上（落点＝整块画布，不必先找准「上传底图」那个小按钮）
  const dropMap = useImageDrop({ accept: MAP_IMAGE_ACCEPT, onFile: f => onPickMapImage(f), disabled: loading })

  // 底图尺寸必须解码后才知道（SVGImageElement 没有 naturalWidth）；回报给 model 供 fitView 用
  useEffect(() => {
    if (!mapImage) { setMapImageSize(null); return }
    const img = new Image()
    img.onload = () => setMapImageSize({ w: img.naturalWidth || 1600, h: img.naturalHeight || 900 })
    img.onerror = () => setMapImageSize(null)
    img.src = mapImage
  }, [mapImage, setMapImageSize])

  return (
    <div data-adaptive-map className="flex flex-col h-full min-h-0">
      {/* 顶部工具条（通栏）：标题 / 叠加图层 / 底图与绘制入口 */}
      <div data-guide="page-header" className="px-4 py-2.5 border-b border-ink-700/60 bg-ink-900/95 backdrop-blur shrink-0">
        <div className="flex items-center gap-3 flex-wrap">
          <div className="flex items-center gap-2 min-w-0">
            <MapPin size={15} className="text-amber shrink-0" />
            <span className="font-semibold text-ink-100">{tab.name}</span>
            <span className="text-11 text-ink-500">{markers.length} 个范围 · 已绘制 {drawnIds.size}</span>
            <HelpPopover
              title="地图编辑"
              width="22rem"
              className="ml-1"
            >
              {'手绘格子地图 · 形状由你做主\n\n'
                + '· 统一口径：1 格 = 1 公里 —— 地图上画了多少格，就是多少平方公里，不再有精 / 粗档位。\n'
                + '· 左侧上方管理多张地图：新建 / 重命名 / 删除，每张图独立画布；删除地图不会删地点，地点退回第一张图。\n'
                + '· 左侧下方「范围」树：单击选中看详情、双击把它放进视野；未绘制的范围也列在这里。\n'
                + '· 工具：选择 (V) / 画笔 (B) / 橡皮 (E)。画笔、橡皮下：单击涂 / 擦一格，按住拖出框批量涂 / 擦；右键原地松开或 Esc 完成，右键拖动平移画布。\n'
                + '· 选择工具下：点范围看详情、拖范围整树平移（吸附整格）、拖空白平移画布、点空白处就地新增地点。\n'
                + '· 滚轮或 ＋/－ 缩放（手机 / 平板用右上角按钮），右上角「适应」复位；选中范围后可用「定位」（或左栏双击）把它放进视野。\n'
                + '· Ctrl+Z 撤销 · Ctrl+Shift+Z / Ctrl+Y 重做（仅本页的绘制与平移，内存中最多 30 步）。\n'
                + '· 唯一规则：子范围必须完全画在父范围之内（无飞地）；祖先链上的范围可以叠涂，别的范围不行；擦除被子孙占用的格会被跳过。\n'
                + '· 颜色按层级自动调配：父子高对比、兄弟错开；纯黑白主题下改按轮廓线型与名称区分层级。\n'
                + '· 上传底图可切到图片模式（滚轮缩放、拖动平移、照常可加地点）；「切回格子」会清除底图。\n'
                + '· 点空间查看详情、继续绘制、定位、跳转《地理风物》，或查看挂载的伏笔 / 角色 / 时间脉络（按「地理位置」字段联动）。'}
            </HelpPopover>
          </div>
          <div className="flex items-center gap-1.5 ml-auto flex-wrap">
            {/* 叠层开关：三类关联 */}
            <div className="flex items-center gap-1.5">
              <span className="text-10 text-ink-500 select-none">叠加</span>
              {(['foreshadow', 'character', 'timeline'] as const).map(key => (
                <Button variant="bare"
                  key={key}
                  onClick={() => setLayers(l => ({ ...l, [key]: !l[key] }))}
                  className={`inline-flex items-center gap-1 h-7 px-2.5 rounded-lg border text-11 transition-colors ${layers[key] ? 'border-amber/40 text-amber bg-amber/15' : 'border-ink-700 text-ink-400 hover:text-ink-200 hover:border-ink-600'}`}
                  title={key === 'foreshadow' ? '叠加伏笔关联' : key === 'character' ? '叠加角色关联' : '叠加时间脉络关联'}
                >
                  {mono
                    ? <svg width="12" height="12" aria-hidden="true"><rect x="1.5" y="1.5" width="9" height="9" rx="2" fill="none" style={{ stroke: monoInk }} strokeWidth="1.6" strokeDasharray={monoLayerDash(key) || undefined} /></svg>
                    : <span className="w-2.5 h-2.5 rounded-full inline-block" style={{ background: LAYER_COLORS[key] }} />}
                  {key === 'foreshadow' ? '伏笔' : key === 'character' ? '角色' : '时间脉络'}
                </Button>
              ))}
            </div>

            <span className="w-px h-4 bg-ink-700/80" aria-hidden="true" />

            {/* 绘制入口 / 底图 */}
            <div className="flex items-center gap-1.5">
              {mapMode === '格子' ? (
                <Button variant="bare" onClick={() => openPicker('paint')} className="inline-flex items-center gap-1 h-7 px-2.5 rounded-lg border border-amber/40 bg-amber/10 text-11 text-amber hover:bg-amber/20 transition-colors" title="选择一个范围，进入画笔用格子画出它的形状">
                  <Pencil size={11} /> 绘制地图
                </Button>
              ) : (
                <span className="inline-flex items-center gap-1.5 h-7 px-2.5 rounded-lg border border-amber/40 bg-amber/10 text-11 text-amber" title="当前为图片底图模式：滚轮缩放、拖动平移；地点仍可添加与编辑">
                  图片底图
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
                <ImagePlus size={11} /> {mapMode === '图片' ? '换底图' : '上传底图'}
              </label>
              {mapMode === '图片' && (
                <Button
                  variant="bare"
                  onClick={() => void onPickMapImage(null)}
                  className="inline-flex items-center gap-1 h-7 px-2.5 rounded-lg border border-ink-700 text-11 text-ink-300 hover:text-amber hover:border-amber/40 transition-colors"
                  title="清掉底图，回到用格子画地图的模式"
                >
                  <X size={11} /> 切回格子
                </Button>
              )}
            </div>
          </div>
        </div>
        <p className={PAGE_DESCRIPTION_CLASS}>手绘格子地图：统一 1 格 = 1 公里，按层级自动叠色、标注范围与地点。</p>
      </div>

      {/* 中段：左栏（地图 + 范围树） + 画布 + 右侧检查器（严格等高） */}
      <div className="flex-1 flex min-h-0">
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
        />
        <div data-guide="geo-map-canvas" {...dropMap.dropProps} ref={wrapRef}
          className="flex-1 min-w-0 relative overflow-hidden"
          style={{ background: 'radial-gradient(120% 90% at 50% 38%, rgb(var(--ink-850)) 0%, rgb(var(--ink-900)) 72%)' }}>
          {dropMap.dragging && <DropOverlay label="松开即可用作地图底图" radius="" />}
          {/* 空态 / 加载提示必须 pointer-events-none，否则会挡住「单击空白新增」 */}
          {loading ? (
            <div className="absolute inset-0 flex items-center justify-center text-ink-500 text-sm pointer-events-none" style={{ zIndex: Z.pageHandle }}>加载地理数据…</div>
          ) : rows.length === 0 ? (
            <div className="absolute inset-0 flex items-center justify-center text-ink-500 text-sm px-8 text-center pointer-events-none" style={{ zIndex: Z.pageHandle }}>
              <span>还没有《地理风物》数据。可以直接<strong className="text-ink-300">单击这里的空白处</strong>就地新增地点，也可以先去「地理风物」登记，回来用「绘制地图」给它画形状。</span>
            </div>
          ) : null}
          <svg
            id="geo-map-canvas"
            ref={svgRef}
            viewBox={`0 0 ${vp.w} ${vp.h}`}
            width={vp.w}
            height={vp.h}
            className="block"
            style={{ touchAction: 'none', cursor: tool === 'select' ? 'grab' : 'crosshair' }}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerUp}
            onPointerLeave={onPointerLeave}
            onContextMenu={e => e.preventDefault()}
          >
            <defs>
              <pattern id="gm-dots" width="22" height="22" patternUnits="userSpaceOnUse">
                {/* 主题化网格点（表现属性不解析 var()，故走 style） */}
                <circle cx="1.2" cy="1.2" r="0.85" style={{ fill: 'rgb(var(--graph-grid))' }} opacity={mono ? 1 : (tool === 'select' ? 0.16 : 0.1)} />
              </pattern>
              {/* 绘制态细格网：格距 = G（1 格 = 1 公里）；线宽 1/k 反向缩放 → 屏幕上恒约 1px */}
              <pattern id="gm-cells" width={G} height={G} patternUnits="userSpaceOnUse">
                <path d={`M ${G} 0 L 0 0 0 ${G}`} fill="none" style={{ stroke: 'rgb(var(--graph-grid))' }} strokeWidth={1 / kSafe} opacity={0.5} />
              </pattern>
            </defs>
            <rect width="100%" height="100%" fill="url(#gm-dots)" pointerEvents="none" />
            {/* 背景交互层：拖动平移；原地松手 = 空白新增（绘制模式下松手 = 涂 / 擦一格） */}
            <rect width="100%" height="100%" fill="transparent" onPointerDown={e => onPointerDown(e as RPointerEvent<SVGElement>, 'pan')} />

            <g transform={`translate(${view.x} ${view.y}) scale(${view.k})`}>
              {/* 🔴 B8：图片底图 —— 位于区域层之下。世界坐标 = 图片像素尺寸（1px = 1 世界单位），
                  与地点共用外层 <g> 的 transform（滚轮缩放 / 拖动平移同一套） */}
              {mapMode === '图片' && mapImage && (
                <image
                  href={mapImage}
                  x={0}
                  y={0}
                  width={mapImageSize?.w || 1600}
                  height={mapImageSize?.h || 900}
                  preserveAspectRatio="none"
                  style={{ pointerEvents: 'none' }}
                />
              )}

              {/* 绘制态细格网（区域层之下，作为背景参考线；1 格 = 1 公里，不压住标签文字） */}
              {tool !== 'select' && (
                <rect x={-view.x / view.k} y={-view.y / view.k} width={vp.w / view.k} height={vp.h / view.k}
                  fill="url(#gm-cells)" pointerEvents="none" />
              )}

              {/* 区域层：按层级深度从浅到深叠放（父铺底、子在上）。
                  一块范围 = 一条圆角闭环 path：柔和外发光 + 填充 + 外轮廓 + 单行标签「名称（类别）」。 */}
              {[...markers]
                .filter(m => drawnIds.has(m.id))
                .sort((a, b) => (depthMap.get(a.id) ?? 0) - (depthMap.get(b.id) ?? 0))
                .map(mk => {
                  const shape = spaceShapes.get(mk.id); if (!shape || shape.cells.size === 0) return null
                  const oc = outlines.get(mk.id)
                  // 🔴 mono：层级配色失效 ⇒ 改成「白底 + 黑边」，层级改由轮廓线型按深度承载
                  const col = mono ? monoInk : (spaceColors.get(mk.id) || MAP_SPACE_FALLBACK)
                  const fillCol = mono ? 'rgb(var(--graph-node))' : col
                  const active = hover === mk.id || selected === mk.id
                  const dim = hover && !active
                  const depth = depthMap.get(mk.id) ?? 0
                  const colDash = mono ? (MONO_DASHES[depth % MONO_DASHES.length] || undefined) : undefined
                  const fillOp = depth === 0 ? 0.22 : depth === 1 ? 0.34 : 0.46
                  // 字号（统一 1 公里档）：基础 20，层级递减 1.5/级，下限 15；再换算到屏幕恒定 11~16px
                  //（换算式沿用 2026-10-29 验收：缩小时文字不跟着变小、放大时也不盖满整块）
                  const fsBase = 20
                  const fs = Math.max(15, fsBase - depth * 1.5)
                  const fsScreen = Math.min(16, Math.max(11, fs * 0.75))
                  const fsView = fsScreen / kSafe
                  // 名字放得下才显示（按字数 × 屏幕字号估宽；根范围与悬停 / 选中的永远显示，免得点不到名字）
                  const wPx = shape.bbox.w * view.k
                  const needPx = (mk.name.length + mk.category.length + 3) * fsScreen * 0.6
                  const showLabel = depth === 0 || active || wPx >= needPx
                  // 根范围标签放包围盒右上角外（右对齐），子 / 孙放各自包围盒左上角外（左对齐）——避免父子名字重叠
                  const isTop = depth === 0
                  const tx = isTop ? shape.bbox.x + shape.bbox.w + 4 : shape.bbox.x + 2
                  const anchor = isTop ? 'end' : 'start'
                  return (
                    <g key={mk.id} data-space-id={mk.id}
                      opacity={mono ? 1 : (dim ? 0.4 : 1)}
                      onMouseEnter={tool === 'select' ? () => setHover(mk.id) : undefined}
                      onMouseLeave={tool === 'select' ? () => setHover(null) : undefined}
                      onPointerDown={e => onPointerDown(e, 'node', mk)}
                      style={{ cursor: tool === 'select' ? (selected === mk.id ? 'pointer' : 'grab') : 'crosshair' }}>
                      {/* 外发光：宽描边低透明度垫底，让区域边界柔和（选中 / 悬停时更明显；mono 不用发光） */}
                      {!mono && oc && (
                        <path d={oc} fill="none" strokeLinejoin="round" style={{ stroke: col }}
                          strokeWidth={(active ? 9 : 5.5) / kSafe} strokeOpacity={active ? 0.22 : 0.08} pointerEvents="none" />
                      )}
                      {oc && (
                        <path d={oc} fillRule="evenodd"
                          fillOpacity={mono ? 1 : (active ? Math.min(0.7, fillOp + 0.16) : fillOp)}
                          strokeOpacity={mono ? 1 : (active ? 1 : 0.85)}
                          strokeWidth={(active ? 2.2 : 1.3) / kSafe}
                          strokeLinejoin="round" strokeDasharray={colDash}
                          style={{ fill: fillCol, stroke: col }} />
                      )}
                      {/* 🔴 标签固定单行「名称（类别）」，不显示格数（格数在右侧详情与左栏范围树里查） */}
                      {showLabel && (
                        <text x={tx} y={shape.bbox.y - 5 / kSafe} textAnchor={anchor} fontSize={fsView} fontWeight={600} pointerEvents="none"
                          style={{ fill: col, paintOrder: 'stroke', stroke: 'rgb(var(--graph-halo))', strokeWidth: 3.2 / kSafe }}>{mk.name}（{mk.category}）</text>
                      )}
                      {active && tool === 'select' && showLabel && (
                        <text x={tx} y={shape.bbox.y - 5 / kSafe + fsView + 3 / kSafe} textAnchor={anchor} fontSize={Math.max(9, fsScreen - 3.5) / kSafe} pointerEvents="none"
                          style={{ fill: 'rgb(var(--graph-accent-text))', paintOrder: 'stroke', stroke: 'rgb(var(--graph-halo))', strokeWidth: 3 / kSafe }}>点击看详情 · 拖动整体平移</text>
                      )}
                    </g>
                  )
                })}

              {/* 框选预览矩形（1km 格坐标，含起点与当前点） */}
              {tool !== 'select' && boxPreview && (() => {
                const x0 = Math.min(boxPreview.x0, boxPreview.x1) * G
                const y0 = Math.min(boxPreview.y0, boxPreview.y1) * G
                const w = (Math.abs(boxPreview.x1 - boxPreview.x0) + 1) * G
                const h = (Math.abs(boxPreview.y1 - boxPreview.y0) + 1) * G
                return (
                  <rect x={x0} y={y0} width={w} height={h} rx={3}
                    style={{ fill: 'rgb(var(--graph-accent-text))', stroke: 'rgb(var(--graph-accent-text))' }}
                    fillOpacity={mono ? 1 : 0.16} strokeWidth={1.8 / kSafe} strokeDasharray={`${6 / kSafe} ${4 / kSafe}`} pointerEvents="none" />
                )
              })()}

              {/* 关联高亮轮廓（紧贴实际格子外边界描边 + 多图层角标；世界坐标 = 格 × G） */}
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
                const outlineD = computeCellOutlinePath(shape.cells, G)
                if (!outlineD) return null
                const primary = rings[0]
                const sw = Math.max(1.5, 2.4 / kSafe)
                const haloSw = Math.max(3, 4.4 / kSafe)
                const dash = mono ? (monoLayerDash(primary.key) || undefined) : (rings.length > 1 ? `${6 / kSafe} ${3 / kSafe}` : undefined)
                const badgeX = shape.bbox.x + shape.bbox.w
                const badgeY = shape.bbox.y
                const dotR = 3.5 / kSafe
                return (
                  <g key={`ring-${mk.id}`} pointerEvents="none">
                    <path d={outlineD} fill="none" strokeLinecap="square" strokeLinejoin="miter"
                      style={{ stroke: mono ? 'rgb(var(--graph-halo))' : 'rgb(var(--ink-900))' }} strokeWidth={haloSw} strokeOpacity={mono ? 1 : 0.78} />
                    <path d={outlineD} fill="none" strokeLinecap="square" strokeLinejoin="miter"
                      style={{ stroke: mono ? monoInk : primary.color }} strokeWidth={sw} strokeOpacity={1}
                      strokeDasharray={dash} />
                    {rings.length > 1 && rings.map((ring, ri) => (
                      mono ? (
                        <text key={ring.key} x={badgeX - ri * (10 / kSafe)} y={badgeY - 2 / kSafe} textAnchor="end"
                          fontSize={10 / kSafe} fontWeight={700}
                          style={{ fill: monoInk, paintOrder: 'stroke', stroke: 'rgb(var(--graph-halo))', strokeWidth: 2.5 / kSafe }}>
                          {ring.label}
                        </text>
                      ) : (
                        <circle key={ring.key} cx={badgeX - (rings.length - 1 - ri) * (dotR * 2.4)} cy={badgeY - dotR * 1.4} r={dotR}
                          style={{ fill: ring.color, stroke: 'rgb(var(--ink-900))' }} strokeWidth={1.2 / kSafe} />
                      )
                    ))}
                  </g>
                )
              })}

              {/* 悬停格预览：画笔 / 橡皮下显示指针所在的那一格 */}
              {tool !== 'select' && hoverCell && (
                <rect x={hoverCell.gx * G} y={hoverCell.gy * G} width={G} height={G} rx={2}
                  style={{ fill: 'rgb(var(--graph-accent-text))', stroke: 'rgb(var(--graph-accent-text))' }}
                  fillOpacity={mono ? 1 : 0.14} strokeWidth={2 / kSafe} pointerEvents="none" />
              )}
            </g>
          </svg>

          {/* 绘制态顶部提示条：正在画谁 + 当前工具 + 完成 */}
          {tool !== 'select' && paintTarget && (
            <div className="absolute top-3 left-1/2 -translate-x-1/2 flex items-center gap-2 rounded-full border border-amber/40 bg-ink-900/90 backdrop-blur px-3 py-1.5 shadow-lg max-w-[calc(100%-9rem)]"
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
            {selected && (
              <FloatBtn onClick={() => fitToMarker(selected)} title="定位到选中范围" ariaLabel="定位选中范围"><LocateFixed size={13} /></FloatBtn>
            )}
          </div>

          {/* 底部居中浮动工具轨：选择 / 画笔 / 橡皮 ｜ 撤销 / 重做 */}
          <div className="absolute bottom-4 left-1/2 -translate-x-1/2 flex items-center gap-1 rounded-xl border border-ink-700/80 bg-ink-900/90 backdrop-blur p-1 shadow-xl"
            style={{ zIndex: Z.pageHandle }}>
            <RailBtn active={tool === 'select'} onClick={() => chooseTool('select')} title="选择 (V)：点范围看详情 · 拖范围平移 · 拖空白平移画布 · 点空白新增">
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

          {/* 比例尺：统一 1 格 = 1 公里；条宽 = 一格在世界里的屏幕像素 */}
          {!loading && (
            <div className="absolute left-3 bottom-4 flex items-center gap-2 pointer-events-none select-none" style={{ zIndex: Z.pageHandle }}>
              <span className="block h-1.5 rounded-full" style={{ width: Math.max(10, Math.min(150, G * view.k)), background: 'rgb(var(--amber))' }} />
              <span className="text-10 text-ink-400">1 格 = 1 公里</span>
            </div>
          )}

          {/* 指北针：纯装饰，给画布一点地图工具的氛围 */}
          <div className="absolute right-3 bottom-4 pointer-events-none select-none flex flex-col items-center gap-0.5" style={{ zIndex: Z.pageHandle }} aria-hidden="true">
            <svg width="26" height="26" viewBox="0 0 26 26">
              <circle cx="13" cy="13" r="10.5" fill="none" style={{ stroke: 'rgb(var(--ink-700))' }} strokeWidth="1" />
              <path d="M13 4 L16.2 13 L13 22 L9.8 13 Z" style={{ fill: 'rgb(var(--ink-600))' }} />
              <path d="M13 4 L16.2 13 L9.8 13 Z" style={{ fill: 'rgb(var(--amber))' }} />
            </svg>
            <span className="text-9 font-medium tracking-widest text-ink-500">N</span>
          </div>
        </div>

        {/* 右侧检查器：新增 / 选中详情 / 地图信息 + 本图范围图例（高度与画布严格一致） */}
        <div className="w-80 shrink-0 border-l border-ink-700/70 bg-ink-900/85 overflow-y-auto">
          <div className="p-4">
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
                categories={categoryNames}
                painting={tool !== 'select' && paintTarget === selMarker.id}
                color={mono ? monoInk : (spaceColors.get(selMarker.id) || MAP_SPACE_FALLBACK)}
                parentOptions={markers.filter(m => m.id !== selMarker.id).map(m => m.name)}
                onPatch={updateSelected}
                onClearPainted={clearCoords}
                onPaint={() => startPaint(selMarker.id, 'paint')}
                onDelete={deleteMarker}
                onGotoTable={gotoTable}
                onFit={() => fitToMarker(selMarker.id)}
              />
            ) : (
              <div className="text-12 text-ink-400 space-y-3">
                <div className="flex items-center gap-2 text-ink-100">
                  <MapPin size={15} className="text-amber shrink-0" />
                  <span className="truncate text-13 font-medium">{curMapName || '地图'}</span>
                  <span className="ml-auto shrink-0 text-10 text-ink-500">{markers.length} 个范围</span>
                </div>
                {mapNote ? (
                  <p className="whitespace-pre-wrap text-ink-300 leading-relaxed">{mapNote}</p>
                ) : (
                  <p className="text-ink-500 leading-relaxed">
                    这张地图还没写说明。点左侧列表里该地图右端的<strong className="text-ink-300">地图信息</strong>按钮，
                    可以补一段 —— 比如它画的是哪片区域、有哪些约定、画到哪一步了。
                  </p>
                )}
                {/* 本图范围图例：把「颜色 → 名称」摆到眼前，点一行就选中它看详情 */}
                {markers.length > 0 && (
                  <div className="pt-3 border-t border-ink-700/70">
                    <div className="flex items-center gap-1.5 text-11 text-ink-500 mb-1.5">
                      <Layers size={11} /> 本图范围
                      <span className="ml-auto text-10 text-ink-600">点一行看详情</span>
                    </div>
                    <div className="space-y-0.5 -mx-1">
                      {markers.map(mk => {
                        const n = spaceShapes.get(mk.id)?.cells.size ?? 0
                        const col = spaceColors.get(mk.id) || MAP_SPACE_FALLBACK
                        return (
                          <button type="button" key={mk.id} onClick={() => selectMarker(mk.id)}
                            onMouseEnter={() => setHover(mk.id)} onMouseLeave={() => setHover(null)}
                            className={'w-full flex items-center gap-2 px-1.5 py-1.5 rounded-lg text-left transition-colors ' + (selected === mk.id ? 'bg-amber/10' : 'hover:bg-ink-800/70')}
                            title={`查看「${mk.name}」`}>
                            {/* 未绘制的范围颜色点调淡：说明它在画布上暂时看不到（别以为画丢了） */}
                            <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ background: mono ? monoInk : col, opacity: n > 0 ? 1 : 0.32 }} />
                            <span className="text-12 text-ink-200 truncate">{mk.name}</span>
                            <span className="shrink-0 text-10 text-ink-500">{mk.category}</span>
                            <span className="ml-auto shrink-0 text-10 tabular-nums text-ink-500">{n > 0 ? `${n} 格` : '未绘制'}</span>
                          </button>
                        )
                      })}
                    </div>
                  </div>
                )}
                <p className="text-ink-500 leading-relaxed pt-2 border-t border-ink-700/70">
                  操作指引见右上角问号；点画布上的范围查看详情、继续绘制或跳转表格，点空白处可就地新增地点。
                </p>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* 底部状态条：配色口径 + 叠加图层 + 当前工具提示 */}
      <div className="px-4 py-1.5 border-t border-ink-700/60 bg-ink-900/60 flex items-center gap-3 flex-wrap text-10 text-ink-400 shrink-0">
        <span className="flex items-center gap-1.5">
          {mono
            ? <svg width="12" height="12" aria-hidden="true"><rect x="1.5" y="1.5" width="9" height="9" rx="2" fill="none" style={{ stroke: monoInk }} strokeWidth="1.6" strokeDasharray="7 5" /></svg>
            : <span className="w-3 h-3px rounded-full inline-block" style={{ background: MAP_SPACE_FALLBACK }} />}
          {mono ? '黑白下按轮廓线型与名称区分层级' : '颜色按层级自动调配（父子高对比 · 兄弟错开）'}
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
      </div>

      {pickerOpen && (
        <RangePicker
          rows={rows}
          drawnCells={new Map(markers.filter(m => (spaceShapes.get(m.id)?.cells.size ?? 0) > 0).map(m => [m.id, spaceShapes.get(m.id)!.cells.size]))}
          onPick={pickRange}
          onClose={() => setPickerOpen(false)}
        />
      )}
    </div>
  )
}
