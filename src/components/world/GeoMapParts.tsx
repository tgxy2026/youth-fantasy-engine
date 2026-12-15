/**
 * 地图编辑的侧栏 / 检查器 / 范围选择器（2026-12-15 地图模块重写 + 3.9.5 比例尺 / 跨图穿透）。
 *
 * 结构：
 *   · GeoMapSidebar —— 左栏：地图列表（新建 / 改名 / 比例尺 / 删除）+ 当前地图的「范围」层级树（含详图穿透入口）；
 *   · MapInfoModal  —— 新建 / 编辑地图弹窗（含每格实际比例尺与穿透关联）；
 *   · RangePicker   —— 点「绘制地图」/ 无选中按画笔时的范围选择器；
 *   · AddMarkerForm —— 点画布空白就地新增；
 *   · DetailPanel   —— 右侧浮动检查卡（名称 / 类别 / 层级 / 比例尺面积 / 下级详图穿透 / 关联）。
 */
import { useEffect, useMemo, useState } from 'react'
import {
  Layers, Plus, Trash2, ExternalLink, MapPin, Eraser, Pencil, ChevronRight, LocateFixed,
  ArrowUpRight, X, Unlink,
} from 'lucide-react'
import * as db from '@/lib/db'
import type { TableRow } from '@/lib/types'
import { uid } from '@/lib/app/id'
import { showToast, confirmDialog } from '@/components/dialogs/dialogs'
import CustomSelect from '@/components/common/CustomSelect'
import { Modal } from '@/components/dialogs/Modal'
import { Button } from '@/components/common/Button'
import { foldVh } from '@/lib/settings/theme'
import { MAP_SPACE_FALLBACK } from '@/lib/settings/palette'
import {
  LAYER_COLORS, parseKmPerCell, formatDistance, formatArea,
  type Marker, type Linked, type SpaceShape,
} from '@/components/world/geoMapGeometry'

/** 范围树（DFS 序）：每棵子树连续，带缩进层级 */
function buildTreeMarkers(markers: Marker[]): { mk: Marker; depth: number }[] {
  const byName = new Map<string, Marker>()
  for (const m of markers) byName.set(m.name, m)
  const children = new Map<string, Marker[]>()
  for (const m of markers) {
    const p = m.parent && byName.has(m.parent) && m.parent !== m.name ? m.parent : ''
    const arr = children.get(p) ?? []
    arr.push(m)
    children.set(p, arr)
  }
  const out: { mk: Marker; depth: number }[] = []
  const walk = (parent: string, depth: number) => {
    if (depth > 12) return
    for (const m of children.get(parent) ?? []) {
      out.push({ mk: m, depth })
      walk(m.name, depth + 1)
    }
  }
  walk('', 0)
  return out
}

/**
 * 左侧栏：地图列表 + 本图范围树。
 *
 * 🔴 删除地图不删地点数据：它们会退回第一张地图，作者可再指派 —— 地图只是「呈现方式」。
 * 🔴 范围树 = 把原先只藏在「绘制地图」弹窗里的层级列表摆到常驻侧栏：选范围不用开弹窗，
 *    也顺手解决「没画格子的地点在画布上看不见」的发现问题。
 */
export function GeoMapSidebar({
  maps, mapId, onPick, rowCountOf, onChanged, disabled, markers, spaceShapes, spaceColors,
  drawnIds, selected, onSelect, onHover, onFit, mono, isImageMode, childMapByMarkerId, onEnterChildMap, placeOptions,
}: {
  maps: TableRow[]
  mapId: string
  onPick: (id: string) => void
  rowCountOf: (name: string) => number
  onChanged: () => void
  disabled?: boolean
  markers: Marker[]
  spaceShapes: Map<string, SpaceShape>
  spaceColors: Map<string, string>
  drawnIds: Set<string>
  selected: string | null
  onSelect: (id: string) => void
  onHover: (id: string | null) => void
  onFit: (id: string) => void
  mono: boolean
  isImageMode: boolean
  childMapByMarkerId: Map<string, TableRow>
  onEnterChildMap: (targetMapId: string) => void
  placeOptions: string[]
}) {
  const [busy, setBusy] = useState(false)
  /** 弹窗意图：新建 / 编辑地图信息（null = 关闭） */
  const [ask, setAsk] = useState<{ mode: 'add' | 'rename'; target?: TableRow } | null>(null)
  /** 左侧栏页签：范围树 vs 地图列表（纯图片模式强制停在地图页签），避免上下双滚动区互相挤压打架 */
  const [sideTab, setSideTab] = useState<'places' | 'maps'>('places')
  const effectiveTab: 'places' | 'maps' = isImageMode ? 'maps' : sideTab

  const submitMapInfo = async (v: MapInfoSubmit) => {
    const intent = ask
    setAsk(null)
    if (!intent) return
    const { name, kmPerCell, note, linkedPlace, parentMap } = v
    if (maps.some(m => (m.data['名称'] || '') === name && m.id !== intent.target?.id)) {
      showToast('已有同名地图，换个名字', 'error')
      return
    }
    const cleanKm = String(parseKmPerCell(kmPerCell))
    setBusy(true)
    try {
      if (intent.mode === 'add') {
        await db.saveTableRow({
          id: uid(), projectId: db.getCurrentProjectId(), tabId: 'geomaps', order: maps.length,
          data: {
            '编号': '',
            '名称': name,
            '每格公里': cleanKm,
            '说明': note,
            '对应地点': linkedPlace,
            '上级地图': parentMap,
          },
        })
        showToast('已新建地图「' + name + '」', 'success')
      } else if (intent.target) {
        const old = intent.target.data['名称'] || ''
        // ⚠️ 名称是《地理风物》「所属地图」及子地图「上级地图」的引用值：改名必须连带更新
        await db.saveTableRow({
          ...intent.target,
          data: {
            ...intent.target.data,
            '名称': name,
            '每格公里': cleanKm,
            '说明': note,
            '对应地点': linkedPlace,
            '上级地图': parentMap === name ? '' : parentMap,
          },
        })
        if (old && old !== name) {
          for (const r of await db.getTableRows('geography')) {
            if ((r.data['所属地图'] || '') === old) {
              await db.saveTableRow({ ...r, data: { ...r.data, '所属地图': name } })
            }
          }
          for (const m of maps) {
            if (m.id !== intent.target.id && (m.data['上级地图'] || '') === old) {
              await db.saveTableRow({ ...m, data: { ...m.data, '上级地图': name } })
            }
          }
        }
        showToast('已保存「' + name + '」设置', 'success')
      }
      onChanged()
    } finally {
      setBusy(false)
    }
  }

  const delMap = async (m: TableRow) => {
    if (maps.length <= 1) {
      showToast('至少要保留一张地图', 'error')
      return
    }
    const name = m.data['名称'] || ''
    const n = rowCountOf(name)
    if (!await confirmDialog({
      title: '删除地图',
      message: n > 0
        ? '「' + name + '」上有 ' + n + ' 个地点。删除地图不会删除地点数据 —— 它们会退回第一张地图，可再次指派。确定删除？'
        : '确定删除空地图「' + name + '」？',
      danger: true,
    })) return
    setBusy(true)
    try {
      const fallback = maps.find(x => x.id !== m.id)?.data['名称'] || ''
      for (const r of await db.getTableRows('geography')) {
        if ((r.data['所属地图'] || '') === name) {
          await db.saveTableRow({ ...r, data: { ...r.data, '所属地图': fallback } })
        }
      }
      // 清理指向被删地图的「上级地图」引用，避免留下悬空面包屑
      for (const other of maps) {
        if (other.id !== m.id && (other.data['上级地图'] || '') === name) {
          await db.saveTableRow({ ...other, data: { ...other.data, '上级地图': '' } })
        }
      }
      await db.deleteTableRow(m.id)
      showToast('已删除「' + name + '」', 'success')
      onChanged()
    } finally {
      setBusy(false)
    }
  }

  const tree = useMemo(() => buildTreeMarkers(markers), [markers])
  const drawnCount = tree.reduce((n, t) => n + (drawnIds.has(t.mk.id) ? 1 : 0), 0)
  const curMapRow = maps.find(m => m.id === mapId)
  const curMapLabel = curMapRow?.data['名称'] || '未命名'

  return (
    <aside data-guide="geo-map-list" className="w-48 sm:w-60 shrink-0 border-r border-ink-700/70 bg-ink-900/60 flex flex-col min-h-0">
      {/* 顶部单栏页签头：地图 / 范围 二选一，先选图再看范围，彻底释放垂直空间 */}
      <div className="flex items-center gap-1 px-2 py-2 border-b border-ink-700/70 shrink-0">
        <button
          type="button"
          onClick={() => setSideTab('maps')}
          className={'flex-1 inline-flex items-center justify-center gap-1 h-7 px-2 rounded-lg text-11 transition-colors ' + (effectiveTab === 'maps'
            ? 'bg-amber/15 text-amber border border-amber/35 font-medium'
            : 'text-ink-400 hover:text-ink-200 hover:bg-ink-800/60 border border-transparent')}
        >
          <Layers size={11} className="shrink-0" />
          <span>地图</span>
          <span className="text-10 opacity-75 tabular-nums">{maps.length}</span>
        </button>
        {!isImageMode && (
          <button
            type="button"
            onClick={() => setSideTab('places')}
            className={'flex-1 inline-flex items-center justify-center gap-1 h-7 px-2 rounded-lg text-11 transition-colors ' + (effectiveTab === 'places'
              ? 'bg-amber/15 text-amber border border-amber/35 font-medium'
              : 'text-ink-400 hover:text-ink-200 hover:bg-ink-800/60 border border-transparent')}
          >
            <MapPin size={11} className="shrink-0" />
            <span>范围</span>
            <span className="text-10 opacity-75 tabular-nums">{markers.length}</span>
          </button>
        )}
        <button type="button" disabled={disabled || busy} onClick={() => setAsk({ mode: 'add' })}
          title="新建一张独立画布"
          data-touch-target="1"
          className="shrink-0 inline-flex items-center justify-center h-7 w-7 rounded-lg border border-ink-700 text-ink-300 hover:text-amber hover:border-amber/40 disabled:opacity-40 transition-colors">
          <Plus size={12} />
        </button>
      </div>

      {effectiveTab === 'maps' ? (
        <>
          <div className="flex-1 min-h-0 overflow-y-auto p-2 space-y-1">
            {maps.map(m => {
              const nm = m.data['名称'] || '未命名'
              const on = m.id === mapId
              const places = rowCountOf(nm)
              const km = parseKmPerCell(m.data['每格公里'])
              const parentMapName = (m.data['上级地图'] || '').trim()
              const mImg = m.data['底图模式'] === '图片'
              return (
                <div key={m.id}
                  className={'group relative flex items-center gap-0.5 rounded-lg border px-2 py-1.5 transition-colors ' + (on ? 'border-amber/40 bg-amber/10' : 'border-transparent hover:border-ink-700 hover:bg-ink-800/50')}
                  data-touch-row>
                  {on && <span className="absolute left-0 top-1.5 bottom-1.5 w-0.5 rounded-full bg-amber" aria-hidden="true" />}
                  <button type="button" onClick={() => { onPick(m.id); if (!mImg) setSideTab('places') }}
                    title={mImg ? `切到「${nm}」（纯图片静态展示）` : '切到「' + nm + '」（' + places + ' 个地点 · 1 格 = ' + formatDistance(km) + '）'}
                    className="flex-1 min-w-0 text-left pl-1">
                    <div className="flex items-center gap-1 min-w-0">
                      {parentMapName && !mImg && <span className="text-9 text-ink-500 shrink-0" title={`从属于「${parentMapName}」`}>↳</span>}
                      <span className={'block text-12 truncate ' + (on ? 'text-amber font-medium' : 'text-ink-200')}>{nm}</span>
                    </div>
                    <span className="block text-10 text-ink-500 truncate">
                      {mImg ? '纯图片展示' : `${places} 个地点 · ${formatDistance(km, true)}/格`}
                    </span>
                  </button>
                  <button type="button" disabled={busy} onClick={() => setAsk({ mode: 'rename', target: m })}
                    title="地图信息与比例尺：改名称、每格长度、关联地点与说明"
                    className="shrink-0 inline-flex items-center justify-center h-5 w-5 rounded text-ink-500 opacity-0 group-hover:opacity-100 hover:text-amber transition-opacity">
                    <Pencil size={10} />
                  </button>
                  <button type="button" disabled={busy} onClick={() => void delMap(m)}
                    title="删除这张地图（地点不会被删，会退回第一张图）"
                    className="shrink-0 inline-flex items-center justify-center h-5 w-5 rounded text-ink-500 opacity-0 group-hover:opacity-100 hover:text-danger transition-opacity">
                    <Trash2 size={10} />
                  </button>
                </div>
              )
            })}
          </div>
          {isImageMode && (
            <div className="px-3 py-3 border-t border-ink-700/70 text-10 leading-relaxed text-ink-500 shrink-0">
              当前为<strong className="text-ink-300 font-medium">纯图片静态展示</strong>模式，仅支持平移与缩放观赏；如需手绘六边形范围，可点击顶栏「切回六边形地图」。
            </div>
          )}
        </>
      ) : (
        <>
          {/* 当前地图快捷切换条 */}
          <div className="flex items-center gap-1.5 px-3 py-2 border-b border-ink-700/60 bg-ink-900/40 shrink-0">
            <button type="button" onClick={() => setSideTab('maps')}
              title="切换地图画布"
              className="flex-1 min-w-0 flex items-center gap-1 text-left text-11 text-ink-300 hover:text-amber transition-colors">
              <Layers size={10} className="text-amber/80 shrink-0" />
              <span className="truncate">{curMapLabel}</span>
            </button>
            <span className="shrink-0 text-10 text-ink-500 tabular-nums">{drawnCount}/{markers.length} 已绘</span>
          </div>
          <div className="flex-1 min-h-0 overflow-y-auto px-2 py-2 space-y-0.5">
            {tree.length === 0 && (
              <div className="px-1.5 py-3 text-10 leading-relaxed text-ink-500">
                这张图还没有地点。点画布空白处就地新增，或去「地理风物」登记后把「所属地图」指到这张图。
              </div>
            )}
            {tree.map(({ mk, depth }) => {
              const cells = spaceShapes.get(mk.id)?.cells.size ?? 0
              const col = spaceColors.get(mk.id) || MAP_SPACE_FALLBACK
              const on = selected === mk.id
              const childMap = childMapByMarkerId.get(mk.id)
              return (
                <div key={mk.id}
                  className={'group flex items-center gap-1 rounded-lg pr-1 transition-colors ' + (on ? 'bg-amber/10' : 'hover:bg-ink-800/60')}
                  data-touch-row>
                  <button type="button" onClick={() => onSelect(mk.id)} onDoubleClick={() => onFit(mk.id)}
                    onMouseEnter={() => onHover(mk.id)} onMouseLeave={() => onHover(null)}
                    title={`${mk.name}（${mk.category}）· ${cells > 0 ? cells + ' 格' : '未绘制'} · 双击定位`}
                    className="flex-1 min-w-0 flex items-center gap-1.5 py-1.5 text-left"
                    style={{ paddingLeft: 9 + depth * 12 }}>
                    {depth > 0 && <ChevronRight size={9} className="shrink-0 text-ink-600" aria-hidden="true" />}
                    <span className="w-2 h-2 rounded-full shrink-0" style={{ background: mono ? 'rgb(var(--ink-300))' : col, opacity: cells > 0 ? 1 : 0.3 }} />
                    <span className={'truncate text-12 ' + (on ? 'text-amber font-medium' : cells > 0 ? 'text-ink-200' : 'text-ink-400')}>{mk.name}</span>
                    <span className="ml-auto shrink-0 text-10 tabular-nums text-ink-500">{cells > 0 ? cells : '—'}</span>
                  </button>
                  {childMap && (
                    <button type="button"
                      onClick={e => { e.stopPropagation(); onEnterChildMap(childMap.id) }}
                      title={`穿透进入详图「${childMap.data['名称'] || ''}」`}
                      className="shrink-0 inline-flex items-center justify-center h-5 w-5 rounded text-amber/80 hover:text-amber hover:bg-amber/15 transition-colors">
                      <ArrowUpRight size={11} />
                    </button>
                  )}
                </div>
              )
            })}
          </div>
        </>
      )}

      <MapInfoModal
        open={!!ask}
        title={ask?.mode === 'add' ? '新建地图' : '地图信息与比例尺'}
        name={ask?.mode === 'rename' ? (ask.target?.data['名称'] || '') : ''}
        kmPerCell={ask?.mode === 'rename' ? String(parseKmPerCell(ask.target?.data['每格公里'])) : '1'}
        note={ask?.mode === 'rename' ? (ask.target?.data['说明'] || '') : ''}
        linkedPlace={ask?.mode === 'rename' ? (ask.target?.data['对应地点'] || '') : ''}
        parentMap={ask?.mode === 'rename' ? (ask.target?.data['上级地图'] || '') : ''}
        placeOptions={placeOptions}
        parentMapOptions={maps.filter(m => m.id !== ask?.target?.id).map(m => m.data['名称'] || '').filter(Boolean)}
        onSubmit={v => void submitMapInfo(v)}
        onCancel={() => setAsk(null)}
      />
    </aside>
  )
}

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

/**
 * 地图信息与比例尺弹窗（新建 / 编辑 / 建子图共用）。
 */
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

/**
 * 范围选择器：按「层级归属」缩进展示所有地理范围，选定后进入画笔模式。
 *
 * 🔴 树必须按父子关系做 DFS（保证子树连续），不能按深度排序 —— 按深度会把父子拆散。
 */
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

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <div className="text-11 text-ink-400 mb-1">{label}</div>
      {children}
    </label>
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
