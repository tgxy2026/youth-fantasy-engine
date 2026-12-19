/**
 * 地图编辑 · 底部状态条（4.0 · Phase 0 从 GeoMapEditor 原样抽出的 JSX）
 *
 * 纯展示：纯图片模式说明 / 当前风格与叠加图例 / 操作提示。文案、className 与 mono 守卫不变。
 */
import { LAYER_COLORS } from '@/components/world/geoMapGeometry'
import type { MapTool } from '@/components/world/geoMapModelTypes'

interface GeoMapStatusBarProps {
  isImageMode: boolean
  editing: boolean
  mapNote: string
  mono: boolean
  monoInk: string
  cartoLabel: string
  cartoColor: string
  layers: { foreshadow: boolean; character: boolean; timeline: boolean }
  anyLayerOn: boolean
  tool: MapTool
  monoLayerDash: (key: 'foreshadow' | 'character' | 'timeline') => string | undefined
}

export default function GeoMapStatusBar({
  isImageMode, editing, mapNote, mono, monoInk, cartoLabel, cartoColor,
  layers, anyLayerOn, tool, monoLayerDash,
}: GeoMapStatusBarProps) {
  return (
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
              : <span className="w-2.5 h-2.5 rounded-full inline-block" style={{ background: cartoColor }} />}
            {mono ? `${cartoLabel}风格（黑白图案化）· 双击有详图的地点可穿透进入` : `${cartoLabel}风格（六边形格网）· 双击有详图的地点可穿透进入`}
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
            <span className={`px-1.5 py-0.5 rounded border text-10 ${editing ? 'border-amber/40 bg-amber/15 text-amber' : 'border-ink-700 bg-ink-850 text-ink-300'}`}>
              {editing ? '编辑模式' : '只读浏览'}
            </span>
            <span className="text-ink-500">
              {tool === 'measure'
                ? '标尺：点第一点 · 移动预览 · 点第二点固定 · Esc / 再点「标尺」退出'
                : !editing
                  ? '拖动画布平移 · 滚轮缩放 · 点地点查看详情 · 双击穿透详图 · 点右上「编辑地图」解锁修改'
                  : tool === 'select'
                    ? '单击空白新增 · 拖空白平移 · 拖范围移动 · 滚轮缩放 · V / B / E 切工具'
                    : tool === 'pin'
                      ? '图钉：点画布落钉 · 拖动图钉改位置 · Esc / 再点「图钉」退出（不落格子）'
                      : `${tool === 'erase' ? '橡皮' : '画笔'}：单击一格 · 拖动框选批量${tool === 'erase' ? '擦除' : '涂格'} · 右键 / Esc 完成`}
            </span>
          </span>
        </>
      )}
    </div>
  )
}
