/**
 * 地图编辑 · 弹窗（4.0 · Phase B 从 GeoMapParts 拆出的独立文件）
 *
 * MapInfoModal（新建/编辑地图信息与比例尺）、RangePicker（选择绘制范围）、共享 Field 表单项。
 * 行为、文案与拆分前逐字一致。
 */
import { useEffect, useMemo, useState } from 'react'
import { MapPin, Pencil } from 'lucide-react'
import type { TableRow } from '@/lib/types'
import { Modal } from '@/components/dialogs/Modal'
import { Button } from '@/components/common/Button'
import { foldVh } from '@/lib/settings/theme'
import { parseKmPerCell, formatDistance, formatArea } from '@/components/world/geoMapGeometry'

export interface MapInfoSubmit {
  name: string
  kmPerCell: string
  note: string
  linkedPlace: string
  parentMap: string
}

const QUICK_SCALE_CHOICES: ReadonlyArray<{ km: number; label: string }> = [
  { km: 0.05, label: '50米' },
  { km: 0.1, label: '100米' },
  { km: 0.5, label: '500米' },
  { km: 1, label: '1公里' },
  { km: 5, label: '5公里' },
  { km: 10, label: '10公里' },
  { km: 50, label: '50公里' },
  { km: 100, label: '100公里' },
]

export function MapInfoModal({
  open, title, name, kmPerCell, note, linkedPlace = '', parentMap = '',
  placeOptions = [], parentMapOptions = [], onSubmit, onCancel,
}: {
  open: boolean
  title: string
  name: string
  kmPerCell: string
  note: string
  linkedPlace?: string
  parentMap?: string
  placeOptions?: string[]
  parentMapOptions?: string[]
  onSubmit: (v: MapInfoSubmit) => void
  onCancel: () => void
}) {
  const [n, setN] = useState(name)
  const [km, setKm] = useState(kmPerCell || '1')
  const [d, setD] = useState(note)
  const [place, setPlace] = useState(linkedPlace)
  const [pMap, setPMap] = useState(parentMap)
  useEffect(() => {
    if (open) {
      setN(name)
      setKm(kmPerCell || '1')
      setD(note)
      setPlace(linkedPlace)
      setPMap(parentMap)
    }
  }, [open, name, kmPerCell, note, linkedPlace, parentMap])
  if (!open) return null
  const parsedKm = parseKmPerCell(km)
  return (
    <Modal open onClose={onCancel} title={title} icon={<MapPin size={16} />} width={640}>
      <div className="space-y-3.5">
        <Field label="地图名称">
          <input autoFocus value={n} onChange={e => setN(e.target.value)}
            placeholder="如：苍澜大陆全图 / 云州城详图"
            className="w-full bg-ink-900 border border-ink-700 rounded-lg px-2 py-1.5 text-sm text-ink-100 outline-none focus:border-amber/50" />
        </Field>
        <Field label="地图比例尺（单格边长 · 单位：公里，0.1 即 100 米）">
          <div className="space-y-2">
            <div className="flex flex-wrap gap-1">
              {QUICK_SCALE_CHOICES.map(item => {
                const active = Math.abs(parsedKm - item.km) < 1e-6
                return (
                  <button type="button" key={item.km} onClick={() => setKm(String(item.km))}
                    className={'px-2 py-0.5 rounded-md border text-10 transition-colors ' + (active
                      ? 'border-amber/50 bg-amber/20 text-amber'
                      : 'border-ink-700 text-ink-400 hover:text-ink-200 hover:border-ink-600')}>
                    {item.label}
                  </button>
                )
              })}
            </div>
            <div className="flex items-center gap-2">
              <input type="number" min="0.001" step="any" value={km} onChange={e => setKm(e.target.value)}
                className="w-32 bg-ink-900 border border-ink-700 rounded-lg px-2 py-1 text-sm text-ink-100 outline-none focus:border-amber/50 tabular-nums" />
              <span className="text-11 text-ink-400">公里 / 格</span>
              <span className="ml-auto text-10 text-ink-500">1 格 = {formatDistance(parsedKm)} · 10×10 格 = {formatArea(100, parsedKm)}</span>
            </div>
          </div>
        </Field>
        <div className="grid grid-cols-2 gap-2">
          <Field label="对应地点（大地图穿透入口）">
            <select value={place} onChange={e => setPlace(e.target.value)}
              className="w-full bg-ink-900 border border-ink-700 rounded-lg px-2 py-1.5 text-12 text-ink-100 outline-none focus:border-amber/50">
              <option value="">（不绑定）</option>
              {placeOptions.map(p => <option key={p} value={p}>{p}</option>)}
            </select>
          </Field>
          <Field label="上级地图（面包屑返回）">
            <select value={pMap} onChange={e => setPMap(e.target.value)}
              className="w-full bg-ink-900 border border-ink-700 rounded-lg px-2 py-1.5 text-12 text-ink-100 outline-none focus:border-amber/50">
              <option value="">（顶级地图）</option>
              {parentMapOptions.map(m => <option key={m} value={m}>{m}</option>)}
            </select>
          </Field>
        </div>
        <label className="block">
          <div className="flex items-center justify-between text-11 text-ink-400 mb-1">
            <span>地图说明（可选）</span>
            <span className="text-10 text-ink-500 tabular-nums">{d.length} 字</span>
          </div>
          <textarea value={d} onChange={e => setD(e.target.value)} rows={8}
            placeholder="这张图画的是哪片区域、有哪些地理气候约定、势力分布、穿行路线或绘制进度…"
            className="w-full min-h-[180px] bg-ink-900 border border-ink-700 rounded-lg px-2.5 py-2 text-12 text-ink-100 outline-none focus:border-amber/50 resize-y leading-relaxed" />
        </label>
        <div className="flex justify-end gap-2 pt-1">
          <Button onClick={onCancel} variant="secondary" size="md">取消</Button>
          <Button onClick={() => { if (n.trim()) onSubmit({ name: n.trim(), kmPerCell: km, note: d.trim(), linkedPlace: place, parentMap: pMap }) }}
            disabled={!n.trim()} variant="bare"
            className="px-3 py-1.5 rounded-lg bg-amber/20 text-amber border border-amber/40 text-12 hover:bg-amber/30 disabled:opacity-40 transition-colors">
            保存
          </Button>
        </div>
        <p className="text-10 text-ink-500 leading-relaxed">
          改名会连带更新《地理风物》「所属地图」及子地图归属；每张图可独立设置单格边长。
        </p>
      </div>
    </Modal>
  )
}

export function RangePicker({ rows, drawnCells, onPick, onClose }: {
  rows: TableRow[]; drawnCells: Map<string, number>
  onPick: (id: string) => void; onClose: () => void
}) {
  const [q, setQ] = useState('')

  /** DFS 展开成有序列表（子树连续），每项带 depth 与已画格数 */
  const tree = useMemo(() => {
    const byName = new Map<string, TableRow>()
    for (const r of rows) byName.set(r.data['名称'] || '', r)
    const children = new Map<string, TableRow[]>()
    for (const r of rows) {
      const p = r.data['层级归属'] || ''
      const key = p && byName.has(p) && p !== (r.data['名称'] || '') ? p : ''
      const arr = children.get(key) ?? []
      arr.push(r)
      children.set(key, arr)
    }
    const out: { id: string; name: string; category: string; depth: number; drawn: number }[] = []
    const walk = (parent: string, depth: number) => {
      if (depth > 12) return
      for (const r of children.get(parent) ?? []) {
        const nm = r.data['名称'] || '(未命名)'
        out.push({ id: r.id, name: nm, category: r.data['类别'] || '区域', depth, drawn: drawnCells.get(r.id) ?? 0 })
        walk(nm, depth + 1)
      }
    }
    walk('', 0)
    return out
  }, [rows, drawnCells])

  /** 搜索：命中的条目 + 其祖先链（保住层级上下文，否则搜出来的子项看不出归属） */
  const items = useMemo(() => {
    const kw = q.trim().toLowerCase()
    if (!kw) return tree
    const keep = new Set<number>()
    tree.forEach((it, idx) => {
      if (!it.name.toLowerCase().includes(kw) && !it.category.toLowerCase().includes(kw)) return
      keep.add(idx)
      let d = it.depth
      let i = idx - 1
      while (d > 0 && i >= 0) {
        if (tree[i].depth < d) { keep.add(i); d = tree[i].depth }
        i--
      }
    })
    return tree.filter((_, i) => keep.has(i))
  }, [q, tree])

  return (
    <Modal
      open
      onClose={onClose}
      title="绘制地图 · 选择范围"
      icon={<Pencil size={16} />}
      width={480}
      maxHeight="80vh"
      bodyClassName="p-0"
    >
      <div className="px-3 pt-3 pb-2 border-b border-ink-700">
        <input autoFocus value={q} onChange={e => setQ(e.target.value)}
          placeholder="搜索地点名称或类别…"
          className="w-full bg-ink-900 border border-ink-700 rounded-lg px-2.5 py-1.5 text-12 text-ink-100 outline-none focus:border-amber/50" />
        <div className="mt-2 text-10 text-ink-500 leading-relaxed">
          选定后进入<strong className="text-amber">画笔</strong>：单击涂一格、按住拖框批量涂，切「橡皮」擦格。
          建议从最大的范围开始画（大陆 → 区域 → 城市），后画的叠在先画的之上。共 {tree.length} 个地点{q.trim() ? '，匹配 ' + items.length + ' 个' : ''}。
        </div>
      </div>
      <div className="overflow-y-auto p-1.5"
        style={{ maxHeight: foldVh('52vh') }}>
        {items.length === 0 && (
          <div className="text-center text-ink-500 text-12 py-6">
            {tree.length === 0 ? '《地理风物》还没有条目，请先去登记。' : '没有匹配「' + q.trim() + '」的地点。'}
          </div>
        )}
        {items.map(it => (
          <button type="button" key={it.id} onClick={() => onPick(it.id)} title={'绘制「' + it.name + '」'}
            className="w-full flex items-center gap-1.5 px-2 py-1.5 rounded-lg hover:bg-ink-800 transition-colors text-left">
            <span className="shrink-0" style={{ width: it.depth * 14 }} />
            {it.depth > 0 && <span className="shrink-0 text-10 text-ink-600">└</span>}
            <span className="text-12 text-ink-100 truncate">{it.name}</span>
            <span className="shrink-0 text-10 text-ink-500">{it.category}</span>
            {it.drawn > 0
              ? <span className="ml-auto shrink-0 text-10 text-success/90">已画 {it.drawn} 格</span>
              : <span className="ml-auto shrink-0 text-10 text-ink-600">未绘制</span>}
          </button>
        ))}
      </div>
    </Modal>
  )
}

export function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <div className="text-11 text-ink-400 mb-1">{label}</div>
      {children}
    </label>
  )
}
