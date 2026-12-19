/**
 * 地图编辑 · 顶部工具条（4.0 · Phase 0 从 GeoMapEditor 原样抽出的 JSX）
 *
 * 纯展示 + 回调：标题/地图胶囊/风格下拉/叠加开关/绘制与纯图入口。
 * 纯图片模式下仅保留切回与换图；所有文案与 aria/title 与拆分前逐字一致。
 */
import {
  MapPin, SlidersHorizontal, Palette, ChevronDown, Check, Pencil, ImagePlus, X, Ruler, Download, Eye,
} from 'lucide-react'
import { Z } from '@/lib/app/zLayer'
import HelpPopover from '@/components/common/HelpPopover'
import { Button } from '@/components/common/Button'
import { MAP_CARTO_STYLES, MAP_CARTO_STYLE_IDS, type MapCartoStyleId } from '@/lib/settings/palette'
import { LAYER_COLORS, formatDistance } from '@/components/world/geoMapGeometry'
import { MAP_IMAGE_HINT_SPEC, MAP_IMAGE_ACCEPT } from '@/lib/media/mapImage'
import type { MapTool } from '@/components/world/geoMapModelTypes'
import { MAP_MONO_STYLES, MONO_HATCH_GLYPH } from '@/components/world/geoMapMono'
import IllustrationEntryButton from '@/components/illustration/IllustrationEntryButton'

/** 彩色主题下的迷你制图预览卡（底色 + 经纬线 + 双色大陆轮廓 + 边框特征） */
function ColorStyleMiniMap({ id }: { id: MapCartoStyleId }) {
  const st = MAP_CARTO_STYLES[id]
  return (
    <svg width="38" height="26" viewBox="0 0 38 26" className="rounded-[4px] shrink-0" aria-hidden="true">
      <rect x="0.5" y="0.5" width="37" height="25" rx="3" style={{ fill: st.canvasBg, stroke: st.frameInk }} strokeWidth="1" />
      <path
        d="M 13 0 V 26 M 25 0 V 26 M 0 13 H 38"
        fill="none"
        style={{ stroke: st.graticule }}
        strokeWidth="0.6"
        strokeDasharray={st.gridStyle === 'solid' ? undefined : '2 2'}
        opacity="0.55"
      />
      <path d="M 5 17 C 7 8, 15 6, 19 11 C 21 14, 17 20, 11 21 Z" style={{ fill: st.palette[0], stroke: st.borderInk }} fillOpacity="0.72" strokeWidth="0.75" />
      <path d="M 21 10 C 26 7, 32 9, 33 15 C 31 20, 24 20, 22 15 Z" style={{ fill: st.palette[1], stroke: st.borderInk }} fillOpacity="0.72" strokeWidth="0.75" />
      <circle cx="29" cy="14" r="1.4" style={{ fill: st.palette[2] }} />
    </svg>
  )
}

/** 黑白主题下的风格小预览：只用纯黑线/图案，不显示彩色色点 */
function MonoStyleSwatch({ id, ink }: { id: MapCartoStyleId; ink: string }) {
  const ms = MAP_MONO_STYLES[id] ?? MAP_MONO_STYLES.parchment
  return (
    <svg width="24" height="16" viewBox="0 0 24 16" aria-hidden="true">
      <rect x="1.5" y="1.5" width="21" height="13" fill="none" style={{ stroke: ink }} strokeWidth="1.1" strokeDasharray={ms.depthDash[1] || undefined} />
      <path d={MONO_HATCH_GLYPH[ms.hatch]} fill="none" style={{ stroke: ink }} strokeWidth="1.1" />
    </svg>
  )
}

interface GeoMapTopbarProps {
  tabName: string
  curMapName: string
  hasCurMap: boolean
  kmPerCell: number
  markerCount: number
  drawnCount: number
  isImageMode: boolean
  editing: boolean
  onToggleEditing: () => void
  mono: boolean
  monoInk: string
  monoLayerDash: (key: 'foreshadow' | 'character' | 'timeline') => string | undefined
  mapStyle: MapCartoStyleId
  carto: { label: string; palette: readonly string[] }
  styleMenuOpen: boolean
  onToggleStyleMenu: () => void
  onCloseStyleMenu: () => void
  onPickMapStyle: (id: MapCartoStyleId) => void
  layers: { foreshadow: boolean; character: boolean; timeline: boolean }
  onToggleLayer: (key: 'foreshadow' | 'character' | 'timeline') => void
  onOpenMapInfo: () => void
  onOpenPicker: () => void
  onPickMapImage: (file: File | null) => void
  tool: MapTool
  onTogglePin: () => void
  onToggleMeasure: () => void
  onOpenExport: () => void
}

export default function GeoMapTopbar({
  tabName, curMapName, hasCurMap, kmPerCell, markerCount, drawnCount, isImageMode, editing, onToggleEditing,
  mono, monoInk, monoLayerDash, mapStyle, carto, styleMenuOpen,
  onToggleStyleMenu, onCloseStyleMenu, onPickMapStyle, layers, onToggleLayer,
  onOpenMapInfo, onOpenPicker, onPickMapImage, tool, onTogglePin, onToggleMeasure, onOpenExport,
}: GeoMapTopbarProps) {
  return (
    <div data-guide="page-header" className="relative px-4 py-2 border-b border-ink-700/60 bg-ink-900/95 backdrop-blur shrink-0" style={{ zIndex: Z.pageBase }}>
      <div className="flex items-center gap-2.5 flex-wrap">
        <div className="flex items-center gap-2 min-w-0">
          <MapPin size={15} className="text-amber shrink-0" />
          <span className="font-semibold text-ink-100">{tabName}</span>
          {hasCurMap && (
            <button
              type="button"
              onClick={onOpenMapInfo}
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
            <span className="hidden xl:inline text-11 text-ink-500">{markerCount} 范围 · {drawnCount} 已绘</span>
          )}
          <HelpPopover title="地图编辑" width="23rem" className="ml-0.5">
            {'六边形制图地图 · 分图比例尺 · 跨图穿透 · 纯图展示\n\n'
              + '· 文明风六边形格网：所有范围均在六边形格网上绘制，浏览态自动平滑成有机海岸线与国界，绘制态切回精确六边形网格。\n'
              + '· 每张地图独立设置比例尺：点击顶部地图胶囊或左栏编辑按钮，可设「1 格 = 50 米 ~ 500 公里」（如大陆图 1 格 = 20 公里、城池详图 1 格 = 100 米）。\n'
              + '· 跨图穿透跳转：在地点详情中「新建详细地图」或「关联已有地图」（或命名为「地点+详图」），大地图上双击范围或点击「↗ 详图」角标即可穿透进入，顶部面包屑一键返回并定位。\n'
              + '· 纯图片静态展示：点「上传纯图」（或直接拖入图片）进入静态观赏模式，仅支持滚轮缩放、拖动平移与更换图片，不混杂任何手绘/地点编辑功能；点「切回六边形地图」可还原。\n'
              + '· 图钉 / 标尺 / 导出：顶栏「图钉」点画布落钉（不落格子，可拖动/改名/关联地点）；「标尺」两点测距（按每格公里换算）；「导出图片」输出 PNG（当前视口 / 全图、1x/2x、当前主题 / 白底打印，可附带比例尺/指北针/标题），PNG 失败会自动回退下载 SVG 并提示。\n'
              + '· 纯黑白主题下仍可切换 6 套制图风格（靠纹理、轮廓线型与线宽区分，不使用颜色与半透明）。\n'
              + '· 滚轮或 ＋/－ 缩放（手机 / 平板用右上角按钮），右上角「适应」复位；Ctrl+Z 撤销 · Ctrl+Shift+Z / Ctrl+Y 重做（最多 30 步）。'}
          </HelpPopover>
        </div>

        <div className="flex items-center gap-1.5 ml-auto flex-wrap">
          {/* 制图风格下拉选择（6 套主题；仅六边形模式；黑白主题下按纹理/线型区分） */}
          {!isImageMode && (
            <div className="relative">
              <button
                type="button"
                onClick={onToggleStyleMenu}
                title="切换地图制图风格（6 套预设）"
                className="inline-flex items-center gap-1.5 h-7 px-2.5 rounded-lg border border-ink-700 bg-ink-900/75 text-11 text-ink-200 hover:text-amber hover:border-amber/40 transition-colors"
              >
                <Palette size={11} className="text-amber shrink-0" />
                {mono
                  ? <MonoStyleSwatch id={mapStyle} ink={monoInk} />
                  : (
                    <span className="flex items-center gap-0.5 shrink-0" aria-hidden="true">
                      {carto.palette.slice(0, 3).map((c, idx) => (
                        <span key={idx} className="w-1.5 h-1.5 rounded-full" style={{ background: c }} />
                      ))}
                    </span>
                  )}
                <span>{carto.label}</span>
                <ChevronDown size={11} className="text-ink-500" />
              </button>
              {styleMenuOpen && (
                <>
                  <div
                    className="fixed inset-0"
                    style={{ zIndex: Z.pagePanel }}
                    onClick={onCloseStyleMenu}
                  />
                  <div
                    className="absolute right-0 top-full mt-1.5 w-72 rounded-xl border border-ink-700/90 bg-ink-900/95 backdrop-blur-md p-1.5 shadow-2xl space-y-1"
                    style={{ zIndex: Z.pagePanelTop }}
                  >
                    {MAP_CARTO_STYLE_IDS.map(id => {
                      const st = MAP_CARTO_STYLES[id]
                      const on = mapStyle === id
                      return (
                        <button
                          key={id}
                          type="button"
                          onClick={() => { onPickMapStyle(id); onCloseStyleMenu() }}
                          className={'w-full flex items-center gap-2.5 rounded-lg px-2 py-1.5 text-left transition-colors ' + (on
                            ? 'bg-amber/15 border border-amber/35'
                            : 'hover:bg-ink-800/75 border border-transparent')}
                        >
                          <div className="shrink-0" aria-hidden="true">
                            {mono ? (
                              <MonoStyleSwatch id={id} ink={monoInk} />
                            ) : (
                              <ColorStyleMiniMap id={id} />
                            )}
                          </div>
                          <div className="flex-1 min-w-0">
                            <div className={'flex items-center gap-1 text-12 ' + (on ? 'text-amber font-medium' : 'text-ink-100')}>
                              <span>{st.label}</span>
                              {on && <Check size={11} className="ml-auto shrink-0" />}
                            </div>
                            <div className="text-10 text-ink-500 truncate">{mono ? (MAP_MONO_STYLES[id]?.note ?? st.desc) : st.desc}</div>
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
                    onClick={() => onToggleLayer(key)}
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

          {/* 图钉 / 标尺 / 导出图片 */}
          <div className="flex items-center gap-1.5">
            {!isImageMode && (
              <>
                {editing && (
                  <Button variant="bare" onClick={onTogglePin}
                    className={`inline-flex items-center gap-1 h-7 px-2.5 rounded-lg border text-11 transition-colors ${tool === 'pin'
                      ? 'border-amber/60 bg-amber/20 text-amber'
                      : 'border-ink-700 text-ink-300 hover:text-amber hover:border-amber/40'}`}
                    title="图钉：在画布上点一下标记没有画格子的地点（不落格子）；点图钉可改名/关联地点，拖动改位置">
                    <MapPin size={11} /> 图钉
                  </Button>
                )}
                <Button variant="bare" onClick={onToggleMeasure}
                  className={`inline-flex items-center gap-1 h-7 px-2.5 rounded-lg border text-11 transition-colors ${tool === 'measure'
                    ? 'border-amber/60 bg-amber/20 text-amber'
                    : 'border-ink-700 text-ink-300 hover:text-amber hover:border-amber/40'}`}
                  title="标尺测距：点第一点 → 移动预览 → 点第二点固定；结果按「每格公里」换算；Esc 或再点退出">
                  <Ruler size={11} /> 标尺
                </Button>
              </>
            )}
            <Button variant="bare" onClick={onOpenExport}
              className="inline-flex items-center gap-1 h-7 px-2.5 rounded-lg border border-ink-700 text-11 text-ink-300 hover:text-amber hover:border-amber/40 transition-colors"
              title="导出当前地图为 PNG 图片（支持当前视口 / 全图，白底打印可选）">
              <Download size={11} /> 导出图片
            </Button>
          </div>

          {/* 只读 / 编辑总开关 + 绘制入口 / 纯图片静态展示入口 */}
          <div className="flex items-center gap-1.5">
            {!isImageMode ? (
              <>
                <Button
                  variant="bare"
                  aria-pressed={editing}
                  onClick={onToggleEditing}
                  className={`inline-flex items-center gap-1 h-7 px-2.5 rounded-lg border text-11 font-medium transition-colors ${editing
                    ? 'border-amber/60 bg-amber/20 text-amber hover:bg-amber/25'
                    : 'border-ink-600 bg-ink-850/80 text-ink-100 hover:text-amber hover:border-amber/40'}`}
                  title={editing ? '退出编辑模式，回到只读浏览（防误拖/误改）' : '进入编辑模式，解锁绘制、拖动、新增地点与图钉操作'}
                >
                  {editing ? <><Eye size={11} /> 退出编辑</> : <><Pencil size={11} /> 编辑地图</>}
                </Button>
                {editing && (
                  <Button variant="bare" onClick={onOpenPicker} className="inline-flex items-center gap-1 h-7 px-2.5 rounded-lg border border-amber/40 bg-amber/10 text-11 text-amber hover:bg-amber/20 transition-colors" title="选择一个范围，进入画笔用六边形格子画出它的形状">
                    <Pencil size={11} /> 绘制范围
                  </Button>
                )}
              </>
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
                  if (f) onPickMapImage(f)
                  e.currentTarget.value = ''
                }}
              />
              <ImagePlus size={11} /> {isImageMode ? '更换图片' : '上传纯图'}
            </label>
            <IllustrationEntryButton
              targetKey="map"
              slot="map"
              targetLabel="地图底图"
              sceneHint={curMapName ? `${curMapName} 俯视世界地图，无文字、无水印、无罗盘` : '俯视幻想世界地图，无文字、无水印、无罗盘'}
              onApply={f => onPickMapImage(f)}
            />
            {isImageMode && (
              <Button
                variant="bare"
                onClick={() => onPickMapImage(null)}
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
  )
}
