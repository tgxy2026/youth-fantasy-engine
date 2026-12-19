/**
 * 地图导出 · 选项弹窗（4.0 · Phase B）
 *
 * 选项：范围（当前视口 / 全图）、倍率（1x / 2x）、背景（当前主题 / 白底打印）、
 * 附带（比例尺 / 指北针 / 标题）。确认后调用导出回调；回调返回 false 时保留弹窗便于重试。
 */
import { useEffect, useState } from 'react'
import { Download, Image as ImageIcon } from 'lucide-react'
import { Modal } from '@/components/dialogs/Modal'
import { Button } from '@/components/common/Button'
import {
  DEFAULT_MAP_EXPORT_OPTIONS, type MapExportOptions,
} from '@/components/world/geoMapExport'

const CHOICES_SCOPE: ReadonlyArray<{ value: MapExportOptions['scope']; label: string }> = [
  { value: 'view', label: '当前视口' },
  { value: 'full', label: '全图' },
]
const CHOICES_SCALE: ReadonlyArray<{ value: MapExportOptions['scale']; label: string }> = [
  { value: 1, label: '1x' },
  { value: 2, label: '2x' },
]
const CHOICES_BG: ReadonlyArray<{ value: MapExportOptions['background']; label: string }> = [
  { value: 'theme', label: '当前主题' },
  { value: 'print', label: '白底打印' },
]

export default function GeoMapExportDialog({
  open, isImageMode, hasImage, estimate, onExport, onClose,
}: {
  open: boolean
  isImageMode: boolean
  hasImage: boolean
  estimate: (options: MapExportOptions) => { width: number; height: number }
  onExport: (options: MapExportOptions) => Promise<boolean>
  onClose: () => void
}) {
  const [opts, setOpts] = useState<MapExportOptions>(DEFAULT_MAP_EXPORT_OPTIONS)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (open) { setOpts(DEFAULT_MAP_EXPORT_OPTIONS); setBusy(false) }
  }, [open])
  if (!open) return null
  const size = estimate(opts)
  const patch = (p: Partial<MapExportOptions>) => setOpts(prev => ({ ...prev, ...p }))
  const run = async () => {
    if (busy) return
    setBusy(true)
    try {
      const ok = await onExport(opts)
      if (ok) onClose()
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal open onClose={busy ? () => undefined : onClose} title="导出地图图片" icon={<ImageIcon size={16} />} width={520}>
      <div className="space-y-3.5">
        {isImageMode && !hasImage && (
          <div role="alert" className="rounded-lg border border-danger/40 bg-danger/10 px-3 py-2 text-11 text-danger leading-relaxed">
            当前处于纯图片静态展示模式但尚未上传图片，无法导出。请先上传图片或切回六边形地图。
          </div>
        )}
        <div>
          <div className="text-11 text-ink-400 mb-1.5">导出范围</div>
          <div className="flex flex-wrap gap-1.5">
            {CHOICES_SCOPE.map(it => (
              <Button key={it.value} variant="toggle" size="xs" selected={opts.scope === it.value}
                onClick={() => patch({ scope: it.value })}>
                {it.label}
              </Button>
            ))}
            <span className="text-10 text-ink-500 self-center">
              {opts.scope === 'view' ? '只导出当前画面看到的区域' : '导出全部已绘制范围与图钉（留白边距）'}
            </span>
          </div>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <div className="text-11 text-ink-400 mb-1.5">输出倍率</div>
            <div className="flex flex-wrap gap-1.5">
              {CHOICES_SCALE.map(it => (
                <Button key={it.value} variant="toggle" size="xs" selected={opts.scale === it.value}
                  onClick={() => patch({ scale: it.value })}>
                  {it.label}
                </Button>
              ))}
            </div>
          </div>
          <div>
            <div className="text-11 text-ink-400 mb-1.5">背景</div>
            <div className="flex flex-wrap gap-1.5">
              {CHOICES_BG.map(it => (
                <Button key={it.value} variant="toggle" size="xs" selected={opts.background === it.value}
                  onClick={() => patch({ background: it.value })}>
                  {it.label}
                </Button>
              ))}
            </div>
          </div>
        </div>
        <div>
          <div className="text-11 text-ink-400 mb-1.5">附带内容</div>
          <div className="flex flex-wrap gap-1.5">
            <Button variant="toggle" size="xs" selected={opts.includeScaleBar} disabled={isImageMode}
              title={isImageMode ? '纯图片模式不包含格网比例尺与指北针' : '在导出图左下角绘制比例尺'}
              onClick={() => patch({ includeScaleBar: !opts.includeScaleBar })}>比例尺</Button>
            <Button variant="toggle" size="xs" selected={opts.includeCompass} disabled={isImageMode}
              title={isImageMode ? '纯图片模式不包含格网比例尺与指北针' : '在导出图右上角绘制指北针'}
              onClick={() => patch({ includeCompass: !opts.includeCompass })}>指北针</Button>
            <Button variant="toggle" size="xs" selected={opts.includeTitle}
              title="在导出图顶部绘制地图标题"
              onClick={() => patch({ includeTitle: !opts.includeTitle })}>标题</Button>
            {isImageMode && <span className="text-10 text-ink-500 self-center">纯图片模式只输出底图与标题（不附带格网比例尺与指北针）</span>}
          </div>
        </div>
        <div className="rounded-lg border border-ink-700 bg-ink-800/40 px-3 py-2 text-11 text-ink-400 leading-relaxed space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span>预计输出：<span className="text-amber tabular-nums font-medium">{size.width} × {size.height}</span> 像素</span>
            <span className="ml-auto rounded border border-ink-700 bg-ink-900/60 px-1.5 py-0.5 text-10 text-ink-300">
              {isImageMode ? '纯图片模式' : '六边形地图'}
            </span>
          </div>
          <div className="text-10 text-ink-500">
            导出的 PNG 只包含地图内容（范围、纹理、地名、图钉与所选附带项），不包含按钮、工具条等交互控件。
          </div>
        </div>
        <div className="flex justify-end gap-2 pt-1">
          <Button onClick={onClose} variant="secondary" size="md" disabled={busy}>取消</Button>
          <Button onClick={() => void run()} variant="primary" size="md" disabled={busy || (isImageMode && !hasImage)}>
            {busy ? '正在导出…' : <><Download size={12} /> 导出 PNG</>}
          </Button>
        </div>
        <p className="text-10 text-ink-500 leading-relaxed">
          如浏览器/环境不支持 PNG 转换，会自动改为下载 SVG 并提示原因；文件保存在本机，不上传网络。
        </p>
      </div>
    </Modal>
  )
}
