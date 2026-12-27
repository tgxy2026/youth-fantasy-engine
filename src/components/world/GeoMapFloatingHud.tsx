/**
 * 地图编辑 · 画布浮动 HUD（4.0 · Phase 0 从 GeoMapEditor 原样抽出的 JSX）
 *
 * 左上（侧栏折叠 + 跨图面包屑）、绘制态提示条、右上缩放、底部工具轨、比例尺与指北针。
 * 纯展示 + 回调；所有 title/aria-label/className 与拆分前逐字一致（黑白主题不依赖颜色）。
 */
import {
  PanelLeftOpen, PanelLeftClose, ChevronRight, Plus, Minus, Maximize2, LocateFixed,
  MousePointer2, Pencil, Eraser, Undo2, Redo2,
} from 'lucide-react'
import { Z } from '@/lib/app/zLayer'
import { Button } from '@/components/common/Button'
import { formatDistance } from '@/components/world/geoMapGeometry'
import type { MapTool } from '@/components/world/geoMapModelTypes'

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

export interface HudBreadcrumb {
  id: string
  name: string
  focusMarkerName?: string
}

interface GeoMapFloatingHudProps {
  sidebarCollapsed: boolean
  onToggleSidebar: () => void
  isImageMode: boolean
  editing: boolean
  breadcrumbs: HudBreadcrumb[]
  onNavigateBreadcrumb: (id: string, focusMarkerName?: string) => void
  tool: MapTool
  paintTarget: string | null
  paintTargetName: string | undefined
  onFinishPaint: () => void
  onZoomIn: () => void
  onZoomOut: () => void
  onFitView: () => void
  selected: string | null
  onFitSelected: (id: string) => void
  onChooseTool: (t: MapTool) => void
  canUndo: boolean
  canRedo: boolean
  onUndo: () => void
  onRedo: () => void
  loading: boolean
  scaleBar: { widthPx: number; label: string; halfLabel: string }
  kmPerCell: number
  /** 浮动检查卡（新增表单 / 详情面板）插在缩放控件与底部工具轨之间 */
  children?: React.ReactNode
}

export default function GeoMapFloatingHud({
  sidebarCollapsed, onToggleSidebar, isImageMode, editing, breadcrumbs, onNavigateBreadcrumb,
  tool, paintTarget, paintTargetName, onFinishPaint, onZoomIn, onZoomOut, onFitView,
  selected, onFitSelected, onChooseTool, canUndo, canRedo, onUndo, onRedo,
  loading, scaleBar, kmPerCell, children,
}: GeoMapFloatingHudProps) {
  return (
    <>
      {/* 左上角浮动区：侧栏折叠开关 + 跨图穿透面包屑 */}
      <div className="absolute top-3 left-3 flex items-center gap-1.5 flex-wrap max-w-[calc(100%-9rem)]" style={{ zIndex: Z.pageHandle }}>
        <button
          type="button"
          onClick={onToggleSidebar}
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
                      onClick={() => onNavigateBreadcrumb(bc.id, bc.focusMarkerName)}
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
            {tool === 'erase' ? '橡皮擦除' : '画笔涂格'}：{paintTargetName}
          </span>
          <span className="text-10 text-ink-500 hidden sm:inline">单击一格 · 拖动框选批量 · Esc 完成</span>
          <Button variant="bare" onClick={onFinishPaint} className="text-10 text-ink-300 hover:text-ink-100 shrink-0">完成</Button>
        </div>
      )}

      {/* 右上角浮动缩放控件：＋ / － / 适应 / 定位选中 */}
      <div className="absolute top-3 right-3 flex flex-col gap-1.5" style={{ zIndex: Z.pageHandle }}>
        <button type="button" onClick={onZoomIn} title="放大画面（手机 / 平板没有滚轮时用）" aria-label="放大画面" className={FLOAT_BTN_CLS}>
          <Plus size={14} />
        </button>
        <button type="button" onClick={onZoomOut} title="缩小画面（手机 / 平板没有滚轮时用）" aria-label="缩小画面" className={FLOAT_BTN_CLS}>
          <Minus size={14} />
        </button>
        <FloatBtn onClick={onFitView} title="适应画面（把全部内容放进视野）" ariaLabel="适应画面"><Maximize2 size={13} /></FloatBtn>
        {!isImageMode && selected && (
          <FloatBtn onClick={() => onFitSelected(selected)} title="定位到选中范围" ariaLabel="定位到选中范围"><LocateFixed size={13} /></FloatBtn>
        )}
      </div>

      {children}

      {/* 底部居中浮动工具轨：仅编辑模式 + 六边形模式显示 */}
      {!isImageMode && editing && (
        <div className="absolute bottom-4 left-1/2 -translate-x-1/2 flex items-center gap-1 rounded-xl border border-ink-700/80 bg-ink-900/90 backdrop-blur p-1 shadow-xl"
          style={{ zIndex: Z.pageHandle }}>
          <RailBtn active={tool === 'select'} onClick={() => onChooseTool('select')} title="选择 (V)：点范围看详情 · 双击有详图的范围穿透进入 · 拖范围平移 · 拖空白平移画布 · 点空白新增">
            <MousePointer2 size={13} /> 选择
          </RailBtn>
          <RailBtn active={tool === 'paint'} onClick={() => onChooseTool('paint')} title="画笔 (B)：单击涂一格 · 拖动框选批量涂">
            <Pencil size={13} /> 画笔
          </RailBtn>
          <RailBtn active={tool === 'erase'} onClick={() => onChooseTool('erase')} title="橡皮 (E)：单击擦一格 · 拖动框选批量擦">
            <Eraser size={13} /> 橡皮
          </RailBtn>
          <span className="w-px h-5 bg-ink-700 mx-1" aria-hidden="true" />
          <button type="button" onClick={onUndo} disabled={!canUndo} title="撤销 (Ctrl+Z)" aria-label="撤销"
            className="inline-flex items-center justify-center h-7 w-7 rounded-lg text-ink-300 hover:text-amber hover:bg-ink-800 disabled:opacity-30 disabled:cursor-not-allowed transition-colors">
            <Undo2 size={14} />
          </button>
          <button type="button" onClick={onRedo} disabled={!canRedo} title="重做 (Ctrl+Shift+Z / Ctrl+Y)" aria-label="重做"
            className="inline-flex items-center justify-center h-7 w-7 rounded-lg text-ink-300 hover:text-amber hover:bg-ink-800 disabled:opacity-30 disabled:cursor-not-allowed transition-colors">
            <Redo2 size={14} />
          </button>
        </div>
      )}

      {/* 动态双色刻度比例尺（左下角，纯图片模式隐藏；半透明衬底保证深浅 6 套地图与 9 套主题下均清晰） */}
      {!isImageMode && !loading && (
        <div className="absolute left-3 bottom-4 pointer-events-none select-none flex flex-col gap-1 rounded-lg border border-ink-700/75 bg-ink-900/85 backdrop-blur px-2.5 py-1.5 shadow-sm" style={{ zIndex: Z.pageHandle }}>
          <div className="flex items-end justify-between text-10 tabular-nums text-ink-300" style={{ width: scaleBar.widthPx }}>
            <span>0</span>
            <span>{scaleBar.halfLabel}</span>
            <span className="text-ink-100 font-medium">{scaleBar.label}</span>
          </div>
          <div className="flex h-1.5 rounded-sm overflow-hidden border border-ink-600/80" style={{ width: scaleBar.widthPx }}>
            <span className="flex-1 bg-amber/90" />
            <span className="flex-1 bg-ink-900/90" />
          </div>
          <span className="text-10 text-ink-400">1 格 = {formatDistance(kmPerCell)}</span>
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
          <span className="text-10 font-semibold tracking-widest text-amber/90">N</span>
        </div>
      )}
    </>
  )
}
