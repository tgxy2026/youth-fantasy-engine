/**
 * 地图编辑 · 左侧栏（4.0 · Phase B 从 GeoMapParts 拆出的独立文件）
 *
 * 地图列表（新建 / 改名 / 比例尺 / 删除）+ 当前地图的「范围」层级树（含详图穿透入口）。
 * 行为、文案、data-touch 标记与拆分前逐字一致。
 */
import { useMemo, useState } from 'react'
import {
  Layers, Plus, Trash2, Pencil, MapPin, ArrowUpRight, ChevronRight, Eraser,
} from 'lucide-react'
import * as db from '@/lib/db'
import type { TableRow } from '@/lib/types'
import { uid } from '@/lib/app/id'
import { showToast, confirmDialog } from '@/components/dialogs/dialogs'
import { MAP_SPACE_FALLBACK } from '@/lib/settings/palette'
import {
  parseKmPerCell, formatDistance, type Marker, type SpaceShape,
} from '@/components/world/geoMapGeometry'
import { MapInfoModal, type MapInfoSubmit } from '@/components/world/GeoMapDialogs'
import { useBatchSelection } from '@/components/common/useBatchSelection'
import { BatchActionBar, BatchCheckbox, BatchDangerButton, BatchToggleButton } from '@/components/common/BatchActionBar'
import { useEntityRenameFlow } from '@/components/dialogs/useEntityRenameFlow'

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
  const [placeBatchMode, setPlaceBatchMode] = useState(false)
  const renameFlow = useEntityRenameFlow()
  const effectiveTab: 'places' | 'maps' = isImageMode ? 'maps' : sideTab
  const markerIds = useMemo(() => markers.map(m => m.id), [markers])
  const placeSel = useBatchSelection({
    ownerKey: mapId,
    allIds: markerIds,
    visibleIds: markerIds,
    enabled: placeBatchMode && !isImageMode,
  })

  const exitPlaceBatch = () => {
    placeSel.clear()
    setPlaceBatchMode(false)
  }

  const batchClearCells = async () => {
    if (busy || placeSel.selectedCount === 0) return
    const targets = markers.filter(m => placeSel.selectedIds.has(m.id))
    const ok = await confirmDialog({
      title: '批量清空格子',
      message: `确定清空已选中的 ${targets.length} 个地点的已绘格子？（不会删除地点档案本身）`,
      confirmText: `清空 (${targets.length})`,
      danger: true,
    })
    if (!ok) return
    setBusy(true)
    try {
      const allGeo = await db.getTableRows('geography')
      let cleared = 0
      let skipped = 0
      const selectedNames = new Set(targets.map(t => t.name))
      for (const mk of targets) {
        const hasChildOutside = markers.some(o => o.parent === mk.name && !selectedNames.has(o.name) && (spaceShapes.get(o.id)?.cells.size ?? 0) > 0)
        if (hasChildOutside) { skipped++; continue }
        const row = allGeo.find(r => r.id === mk.id)
        if (!row) continue
        await db.saveTableRow({ ...row, data: { ...row.data, '地图格子': '' } })
        cleared++
      }
      onChanged()
      if (skipped > 0) showToast(`已清空 ${cleared} 个地点格子，跳过 ${skipped} 个（存在未选中的已绘子级）`, 'info')
      else showToast(`已清空 ${cleared} 个地点的格子`, 'success')
      exitPlaceBatch()
    } catch (e) {
      showToast('批量清空失败：' + (e instanceof Error ? e.message : String(e)), 'error')
    } finally { setBusy(false) }
  }

  const batchDeletePlaces = async () => {
    if (busy || placeSel.selectedCount === 0) return
    const targets = markers.filter(m => placeSel.selectedIds.has(m.id))
    const targetNames = new Set(targets.map(t => t.name))
    const linkedMaps = maps.filter(m => targetNames.has((m.data['对应地点'] || '').trim()))
    const linkedNote = linkedMaps.length > 0
      ? `\n\n注意：以下详图的「对应地点」将一并清空以避免悬空引用：${linkedMaps.map(m => m.data['名称']).join('、')}。`
      : ''
    const ok = await confirmDialog({
      title: '批量删除地点',
      message: `确定从《地理风物》中永久删除已选中的 ${targets.length} 个地点？此操作不可撤销。${linkedNote}`,
      confirmText: `删除 (${targets.length})`,
      danger: true,
    })
    if (!ok) return
    setBusy(true)
    try {
      const allGeo = await db.getTableRows('geography')
      const targetIds = new Set(targets.map(t => t.id))
      const deletedNames = new Set<string>()
      let deleted = 0
      let blocked = 0
      for (const mk of targets) {
        const hasExternalChild = allGeo.some(r => !targetIds.has(r.id) && (r.data['层级归属'] || '').trim() === mk.name && mk.name)
        if (hasExternalChild) { blocked++; continue }
        try {
          await db.deleteTableRow(mk.id)
          deleted++
          if (mk.name) deletedNames.add(mk.name)
        } catch { blocked++ }
      }
      const clearedMapNames: string[] = []
      for (const m of linkedMaps) {
        const linked = (m.data['对应地点'] || '').trim()
        if (!deletedNames.has(linked)) continue
        try {
          await db.saveTableRow({ ...m, data: { ...m.data, '对应地点': '' } })
          clearedMapNames.push(m.data['名称'] || '未命名地图')
        } catch { /* 清理失败不覆盖已删结果提示 */ }
      }
      onChanged()
      const clearedNote = clearedMapNames.length > 0 ? `，已同步清空 ${clearedMapNames.join('、')} 的「对应地点」` : ''
      if (blocked > 0) showToast(`已删除 ${deleted} 个地点${clearedNote}，${blocked} 个因仍有未选中子级或写入失败而保留`, 'error')
      else showToast(`已批量删除 ${deleted} 个地点${clearedNote}`, 'success')
      exitPlaceBatch()
    } catch (e) {
      showToast('批量删除失败：' + (e instanceof Error ? e.message : String(e)), 'error')
    } finally { setBusy(false) }
  }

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
        const target = intent.target
        const old = target.data['名称'] || ''
        const commitMapSave = async () => {
          await db.saveTableRow({
            ...target,
            data: {
              ...target.data,
              '名称': name,
              '每格公里': cleanKm,
              '说明': note,
              '对应地点': linkedPlace,
              '上级地图': parentMap === name ? '' : parentMap,
            },
          })
        }
        if (old && old !== name) {
          setBusy(false)
          await renameFlow.start({
            entityKind: 'geomap',
            oldName: old,
            newName: name,
            sourceId: target.id,
            sourceTabId: 'geomaps',
            onCommitName: commitMapSave,
            onAfterSync: () => { onChanged() },
          })
          onChanged()
          return
        }
        await commitMapSave()
        showToast('已保存「' + name + '」设置', 'success')
      }
      onChanged()
    } catch (e) {
      showToast('保存地图失败：' + (e instanceof Error ? e.message : String(e)), 'error')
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
    } catch (e) {
      showToast('删除地图失败：' + (e instanceof Error ? e.message : String(e)), 'error')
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
                      {parentMapName && !mImg && <span className="text-11 text-ink-500 shrink-0" title={`从属于「${parentMapName}」`}>↳</span>}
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
            <span className="shrink-0 text-10 text-ink-500 tabular-nums">{drawnCount}/{markers.length}</span>
            {markers.length > 0 && (
              <BatchToggleButton
                compact
                active={placeBatchMode}
                onClick={() => { if (placeBatchMode) exitPlaceBatch(); else setPlaceBatchMode(true) }}
                title="批量管理地点：清空格子 / 删除地点"
              />
            )}
          </div>
          {placeBatchMode && (
            <div className="px-2 py-1.5 border-b border-ink-700/60 shrink-0">
              <BatchActionBar
                compact
                alwaysShow
                selectedCount={placeSel.selectedCount}
                visibleCount={placeSel.visibleCount}
                allVisibleSelected={placeSel.allVisibleSelected}
                onSelectAll={placeSel.selectAllVisible}
                onClear={exitPlaceBatch}
                unit="个"
              >
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void batchClearCells()}
                  title="清空选中地点的已绘格子（保留地点档案）"
                  className="inline-flex items-center gap-1 h-6 px-2 rounded-lg border border-ink-700 bg-ink-800/80 text-10 text-ink-300 hover:text-amber hover:border-amber/40 disabled:opacity-45 transition-colors"
                >
                  <Eraser size={10} /> 清格
                </button>
                <BatchDangerButton
                  compact
                  label={`删(${placeSel.selectedCount})`}
                  busy={busy}
                  onClick={() => void batchDeletePlaces()}
                />
              </BatchActionBar>
            </div>
          )}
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
              const checked = placeSel.selectedIds.has(mk.id)
              const childMap = childMapByMarkerId.get(mk.id)
              return (
                <div key={mk.id}
                  className={'group flex items-center gap-1 rounded-lg pr-1 transition-colors ' + (checked ? 'bg-amber/15 ring-1 ring-inset ring-amber/35' : on ? 'bg-amber/10' : 'hover:bg-ink-800/60')}
                  data-touch-row>
                  {placeBatchMode && (
                    <span className="pl-1.5 shrink-0 flex items-center">
                      <BatchCheckbox checked={checked} onToggle={shift => placeSel.toggle(mk.id, shift)} label={`选择地点「${mk.name}」`} />
                    </span>
                  )}
                  <button type="button" onClick={e => { if (placeBatchMode) placeSel.toggle(mk.id, e.shiftKey); else onSelect(mk.id) }} onDoubleClick={() => { if (!placeBatchMode) onFit(mk.id) }}
                    onMouseEnter={() => onHover(mk.id)} onMouseLeave={() => onHover(null)}
                    title={`${mk.name}（${mk.category}）· ${cells > 0 ? cells + ' 格' : '未绘制'} · 双击定位`}
                    className="flex-1 min-w-0 flex items-center gap-1.5 py-1.5 text-left"
                    style={{ paddingLeft: (placeBatchMode ? 3 : 9) + depth * 12 }}>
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
      {renameFlow.modal}
    </aside>
  )
}
