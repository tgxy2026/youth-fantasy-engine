/**
 * 地图编辑 · 图钉详情卡（4.0 · Phase B）
 *
 * 选中图钉后在右侧浮动检查卡显示：名称 / 关联地点 / 世界坐标 / 删除。
 * 关联地点被删除时不自动改指向，明确标「关联地点已不存在」，由作者重绑或删除。
 */
import { useEffect, useState } from 'react'
import { MapPin, Trash2, X } from 'lucide-react'
import { Button } from '@/components/common/Button'
import { Field } from '@/components/world/GeoMapDialogs'
import type { GeoMapPin } from '@/components/world/geoMapPins'
import { MAX_PIN_NAME_LEN } from '@/components/world/geoMapPins'

export default function GeoMapPinCard({
  pin, markers, dangling, geoLinked, onUpdate, onDelete, onClose,
}: {
  pin: GeoMapPin
  /** 当前地图上的地点（可关联） */
  markers: { id: string; name: string }[]
  /** 关联地点已不存在 */
  dangling: boolean
  /** 关联地点（存在时用于展示当前绑定；不存在时为空） */
  geoLinked?: { id: string; name: string }
  onUpdate: (patch: Partial<Pick<GeoMapPin, 'name' | 'geoId'>>) => void
  onDelete: () => void
  onClose: () => void
}) {
  const [name, setName] = useState(pin.name)
  useEffect(() => { setName(pin.name) }, [pin.id, pin.name])
  const commitName = () => {
    const next = name.trim()
    if (!next || next === pin.name) { setName(pin.name); return }
    onUpdate({ name: next.slice(0, MAX_PIN_NAME_LEN) })
  }
  const linkedId = pin.geoId || ''

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2 min-w-0">
        <MapPin size={14} className="text-amber shrink-0" />
        <span className="text-13 font-medium text-ink-100 truncate">{pin.name || '未命名图钉'}</span>
        <span className="ml-auto shrink-0 rounded-full border border-ink-700 px-2 py-0.5 text-10 text-ink-400">
          {pin.geoId ? '关联图钉' : '自由图钉'}
        </span>
        <button type="button" onClick={onClose} aria-label="收起图钉详情"
          className="shrink-0 inline-flex items-center justify-center h-6 w-6 rounded-md text-ink-400 hover:text-ink-100 hover:bg-ink-800 transition-colors">
          <X size={13} />
        </button>
      </div>

      {dangling && (
        <div role="status" className="rounded-lg border border-amber/40 bg-amber/10 px-2.5 py-2 text-11 text-amber leading-relaxed">
          关联地点已不存在（原图钉仍保留，不会自动改指向）。请重新选择关联地点，或删除这个图钉。
        </div>
      )}

      <Field label="图钉名称">
        <input
          value={name}
          maxLength={MAX_PIN_NAME_LEN}
          onChange={e => setName(e.target.value)}
          onBlur={commitName}
          onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); commitName() } }}
          placeholder="如：青云观 / 渡口遗址"
          className="w-full bg-ink-900 border border-ink-700 rounded-lg px-2 py-1.5 text-sm text-ink-100 outline-none focus:border-amber/50"
        />
      </Field>

      <Field label="关联地点（可选；已绘制的地点会自动吸附到其中心）">
        <select
          value={dangling ? '' : linkedId}
          onChange={e => onUpdate({ geoId: e.target.value || undefined })}
          className="w-full bg-ink-900 border border-ink-700 rounded-lg px-2 py-1.5 text-12 text-ink-100 outline-none focus:border-amber/50"
        >
          {dangling && <option value="">原关联地点已不存在</option>}
          <option value="">（不关联地点 / 自由图钉）</option>
          {geoLinked && (
            <option value={geoLinked.id}>{geoLinked.name}（当前关联）</option>
          )}
          {markers.filter(m => m.id !== geoLinked?.id).map(m => (
            <option key={m.id} value={m.id}>{m.name}</option>
          ))}
        </select>
      </Field>

      {geoLinked && !dangling && (
        <div className="flex items-center gap-1.5 text-11 text-ink-400">
          <span>已关联：</span>
          <span className="rounded-md border border-amber/35 bg-amber/10 px-2 py-0.5 text-10 text-amber truncate">
            {geoLinked.name}
          </span>
        </div>
      )}

      <div className="rounded-lg border border-ink-700/70 bg-ink-900/50 px-2.5 py-2 text-11 text-ink-400 leading-relaxed space-y-0.5">
        <div>
          位置：世界坐标 <span className="tabular-nums text-ink-200">{Math.round(pin.x)}, {Math.round(pin.y)}</span>
        </div>
        <div className="text-10 text-ink-500">
          拖动图钉可改位置（松手保存一次）。图钉不落格子，不改变「地图格子」与地点档案。
        </div>
      </div>

      <div className="pt-2 border-t border-ink-700/70">
        <Button onClick={onDelete} variant="danger" size="md" className="w-full flex items-center justify-center">
          <Trash2 size={11} /> 删除图钉
        </Button>
      </div>
      <p className="text-10 text-ink-500 leading-relaxed">
        删除图钉不影响《地理风物》地点或地图格子；误删可用 Ctrl+Z 撤销。
      </p>
    </div>
  )
}
