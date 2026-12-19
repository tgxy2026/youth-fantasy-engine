/**
 * 地图编辑 · 详情面板与就地新增（4.0 · Phase B 从 GeoMapParts 拆出的独立文件）
 *
 * AddMarkerForm（画布空白处就地新增地点）、DetailPanel（右侧浮动检查卡）。
 * 行为、文案与拆分前逐字一致。
 */
import { useEffect, useState } from 'react'
import {
  Plus, X, Pencil, LocateFixed, ArrowUpRight, Unlink, ExternalLink, Eraser, Trash2,
} from 'lucide-react'
import type { TableRow } from '@/lib/types'
import CustomSelect from '@/components/common/CustomSelect'
import { Button } from '@/components/common/Button'
import {
  LAYER_COLORS, parseKmPerCell, formatDistance, formatArea,
  type Marker, type Linked,
} from '@/components/world/geoMapGeometry'
import { Field } from '@/components/world/GeoMapDialogs'

export function AddMarkerForm({ categories, parentOptions, onCancel, onCreate }: {
  categories: string[]; parentOptions: string[];
  onCancel: () => void; onCreate: (name: string, category: string, parent: string) => void
}) {
  const [name, setName] = useState('')
  const [category, setCategory] = useState(categories[1] ?? categories[0] ?? '区域')
  const [parent, setParent] = useState('')
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2 text-ink-100 font-medium">
        <Plus size={14} className="text-amber" />
        <span>就地新增地理范围</span>
        <button type="button" onClick={onCancel} aria-label="关闭新增" className="ml-auto inline-flex items-center justify-center h-6 w-6 rounded-md text-ink-400 hover:text-ink-100 hover:bg-ink-800 transition-colors">
          <X size={13} />
        </button>
      </div>
      <Field label="名称"><input autoFocus value={name} onChange={e => setName(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing && name.trim()) onCreate(name, category, parent) }} className="w-full bg-ink-900 border border-ink-700 rounded-lg px-2 py-1.5 text-sm text-ink-100 outline-none focus:border-amber/50" placeholder="如：南荒秘境" /></Field>
      <Field label="类别（可在下拉里新增自定义类别）">
        <CustomSelect tabId="geography" colName="类别" options={categories} value={category} onChange={setCategory} />
      </Field>
      <Field label="层级归属（可选，父级区域；选后会被包进其父框）">
        <select value={parent} onChange={e => setParent(e.target.value)} className="w-full bg-ink-900 border border-ink-700 rounded-lg px-2 py-1.5 text-sm text-ink-100 outline-none focus:border-amber/50">
          <option value="">（无 / 顶级）</option>
          {parentOptions.map(n => <option key={n} value={n}>{n}</option>)}
        </select>
      </Field>
      <div className="flex gap-2 pt-1">
        <Button variant="bare" disabled={!name.trim()} onClick={() => onCreate(name, category, parent)} className="flex-1 px-3 py-1.5 rounded-lg bg-amber/20 text-amber border border-amber/40 text-12 hover:bg-amber/30 disabled:opacity-40 transition-colors">新增地点</Button>
        <Button onClick={onCancel} variant="secondary" size="md">取消</Button>
      </div>
      <p className="text-10 text-ink-500 leading-relaxed">新增后会同时出现在《地理风物》里，其余字段（地貌、势力归属、行程时间等）可到表格补全。</p>
    </div>
  )
}

export function DetailPanel({
  marker, linked, cells, kmPerCell, categories, parentOptions, painting, color,
  childMap, availableChildMaps, onEnterChildMap, onCreateChildMap, onBindChildMap, onUnbindChildMap,
  onPatch, onClearPainted, onPaint, onDelete, onGotoTable, onFit, onClose,
}: {
  marker: Marker
  linked: Linked | undefined
  cells: number
  kmPerCell: number
  categories: string[]
  parentOptions: string[]
  painting: boolean
  color: string
  childMap: TableRow | null
  availableChildMaps: TableRow[]
  onEnterChildMap: (id: string) => void
  onCreateChildMap: () => void
  onBindChildMap: (id: string) => void
  onUnbindChildMap: (id: string) => void
  onPatch: (patch: Record<string, string>) => void
  onClearPainted: () => void
  onPaint: () => void
  onDelete: () => void
  onGotoTable: () => void
  onFit: () => void
  onClose: () => void
}) {
  const [name, setName] = useState(marker.name)
  const [category, setCategory] = useState(marker.category)
  const [parent, setParent] = useState(marker.parent)
  useEffect(() => { setName(marker.name); setCategory(marker.category); setParent(marker.parent) }, [marker])

  const commit = (patch: Record<string, string>) => onPatch(patch)
  const childMapName = childMap?.data['名称'] || ''
  const childKm = childMap ? parseKmPerCell(childMap.data['每格公里']) : 1
  const isExplicitBind = childMap && (childMap.data['对应地点'] || '').trim() === marker.name.trim()
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2 min-w-0">
        <span className="w-3 h-3 rounded-md shrink-0" style={{ background: color }} />
        <span className="text-13 font-medium text-ink-100 truncate">{marker.name}</span>
        <span className="ml-auto shrink-0 rounded-full border border-ink-700 px-2 py-0.5 text-10 text-ink-400">{marker.category}</span>
        <button type="button" onClick={onClose} aria-label="收起详情" className="shrink-0 inline-flex items-center justify-center h-6 w-6 rounded-md text-ink-400 hover:text-ink-100 hover:bg-ink-800 transition-colors">
          <X size={13} />
        </button>
      </div>
      <div className="text-11 text-ink-400">
        当前形状：<span className="text-amber">{cells} 格</span>
        {cells > 0 && <span className="text-ink-500"> · 约 {formatArea(cells, kmPerCell)}</span>}
        {painting && <span className="text-ink-500"> · 绘制中</span>}
      </div>
      <div className="flex gap-1.5">
        <Button onClick={onPaint}
          disabled={painting} variant="primary" size="md" className="flex-1 flex items-center justify-center">
          <Pencil size={12} /> {cells > 0 ? '继续绘制' : '开始绘制'}
        </Button>
        <Button onClick={onFit} variant="secondary" size="md" title="把此范围放进视野（也可在左栏双击它）" className="flex items-center justify-center">
          <LocateFixed size={12} /> 定位
        </Button>
      </div>

      {/* 下级详图 / 跨图穿透 */}
      <div className="rounded-xl border border-ink-700/70 bg-ink-900/60 p-2.5 space-y-2">
        <div className="flex items-center justify-between text-11 text-ink-400">
          <span>下级详图（地图穿透）</span>
          {childMap && <span className="text-10 text-ink-500">{formatDistance(childKm, true)}/格</span>}
        </div>
        {childMap ? (
          <div className="flex items-center gap-1.5">
            <Button variant="bare" onClick={() => onEnterChildMap(childMap.id)}
              className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-lg border border-amber/40 bg-amber/15 px-2.5 py-1.5 text-12 text-amber hover:bg-amber/25 transition-colors truncate">
              <ArrowUpRight size={13} className="shrink-0" />
              <span className="truncate">进入「{childMapName}」</span>
            </Button>
            {isExplicitBind && (
              <button type="button" onClick={() => onUnbindChildMap(childMap.id)} title="解除详图绑定"
                className="inline-flex items-center justify-center h-8 w-8 rounded-lg border border-ink-700 text-ink-400 hover:text-danger hover:border-danger/40 transition-colors shrink-0">
                <Unlink size={12} />
              </button>
            )}
          </div>
        ) : (
          <div className="space-y-1.5">
            <Button variant="bare" onClick={onCreateChildMap}
              className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg border border-amber/35 bg-amber/10 px-2.5 py-1.5 text-11 text-amber hover:bg-amber/20 transition-colors">
              <Plus size={12} /> 新建「{marker.name}」详细地图
            </Button>
            {availableChildMaps.length > 0 && (
              <select value="" onChange={e => { if (e.target.value) onBindChildMap(e.target.value) }}
                className="w-full bg-ink-900 border border-ink-700 rounded-lg px-2 py-1 text-11 text-ink-300 outline-none focus:border-amber/50">
                <option value="">或关联已有地图作为详图…</option>
                {availableChildMaps.map(m => (
                  <option key={m.id} value={m.id}>{m.data['名称'] || '未命名'}（{formatDistance(parseKmPerCell(m.data['每格公里']), true)}/格）</option>
                ))}
              </select>
            )}
          </div>
        )}
      </div>
      <Field label="名称"><input value={name} onChange={e => setName(e.target.value)} onBlur={() => name.trim() && name !== marker.name && commit({ '名称': name.trim() })} className="w-full bg-ink-900 border border-ink-700 rounded-lg px-2 py-1.5 text-sm text-ink-100 outline-none focus:border-amber/50" /></Field>
      <Field label="类别（可在下拉里新增自定义类别）">
        <CustomSelect
          tabId="geography" colName="类别" options={categories} value={category}
          onChange={v => { setCategory(v); commit({ '类别': v }) }}
        />
      </Field>
      <Field label="层级归属（父级区域；选后会被包进其父框）">
        <select value={parent} onChange={e => { setParent(e.target.value); commit({ '层级归属': e.target.value }) }} className="w-full bg-ink-900 border border-ink-700 rounded-lg px-2 py-1.5 text-sm text-ink-100 outline-none focus:border-amber/50">
          <option value="">（无 / 顶级）</option>
          {parentOptions.map(n => <option key={n} value={n}>{n}</option>)}
        </select>
      </Field>
      <Button onClick={onGotoTable} variant="secondary" size="md" className="w-full flex items-center justify-center"><ExternalLink size={12} /> 在《地理风物》中编辑</Button>

      {/* 关联列表 */}
      {linked && (linked.foreshadow.length > 0 || linked.character.length > 0 || linked.timeline.length > 0) && (
        <div className="pt-1 space-y-2">
          <div className="text-11 text-ink-500 uppercase tracking-wider">关联（按「地理位置」字段联动）</div>
          {linked.foreshadow.length > 0 && <LinkedList title="伏笔" color={LAYER_COLORS.foreshadow} items={linked.foreshadow.map(r => r.data['伏笔内容'] || r.data['编号'] || '（未命名）')} />}
          {linked.character.length > 0 && <LinkedList title="角色" color={LAYER_COLORS.character} items={linked.character.map(r => r.name)} />}
          {linked.timeline.length > 0 && <LinkedList title="时间脉络" color={LAYER_COLORS.timeline} items={linked.timeline.map(r => `${r.data['章节标题'] || r.data['章节号'] || ''}：${r.data['重要人物位置与状态'] || ''}`)} />}
        </div>
      )}

      <div className="flex gap-2 pt-2 border-t border-ink-700/70">
        <Button onClick={onClearPainted} title="清掉这个范围画好的所有格子，《地理风物》档案保留" variant="danger" size="md" className="flex-1 flex items-center justify-center"><Eraser size={11} /> 清空绘制</Button>
        <Button onClick={onDelete} title="连《地理风物》档案一起删除，不可撤销" variant="danger" size="md" className="flex-1 flex items-center justify-center"><Trash2 size={11} /> 删除地点</Button>
      </div>
      <p className="text-10 text-ink-500 leading-relaxed">「清空绘制」= 只擦掉画好的格子，档案保留；「删除地点」= 《地理风物》条目连档案一起删除，不可撤销。</p>
    </div>
  )
}

function LinkedListItem({ title, color, items }: { title: string; color: string; items: string[] }) {
  return (
    <div>
      <div className="flex items-center gap-1.5 text-11 text-ink-300 mb-1"><span className="w-2 h-2 rounded-full inline-block" style={{ background: color }} />{title}（{items.length}）</div>
      <ul className="space-y-0.5 pl-3.5">
        {items.slice(0, 12).map((it, i) => <li key={i} className="text-11 text-ink-400 truncate" title={it}>{it}</li>)}
        {items.length > 12 && <li className="text-11 text-ink-600">…还有 {items.length - 12} 条</li>}
      </ul>
    </div>
  )
}
const LinkedList = LinkedListItem
