/**
 * 地图编辑 · 地点增删改与跨图关联动作（4.0 · Phase 0 从 useGeoMapModel 原样抽出）
 *
 * 保留既有数据写入口径：面板/弹窗确认、就地新增默认落当前地图、删除连库且需确认；
 * 不改变任何字段名、默认值或提示文案。
 */
import type { Dispatch, SetStateAction } from 'react'
import * as db from '@/lib/db'
import type { TableRow } from '@/lib/types'
import { uid } from '@/lib/app/id'
import { confirmDialog, showToast } from '@/components/dialogs/dialogs'
import { parseKmPerCell } from '@/components/world/geoMapGeometry'
import type { Marker } from '@/components/world/geoMapGeometry'

interface MarkerOpsArgs {
  rows: TableRow[]
  selected: string | null
  paintTarget: string | null
  maps: TableRow[]
  allRows: TableRow[]
  curMapName: string
  mapId: string
  addPos: { x: number; y: number } | null
  setAllRows: Dispatch<SetStateAction<TableRow[]>>
  setMaps: Dispatch<SetStateAction<TableRow[]>>
  setSelected: Dispatch<SetStateAction<string | null>>
  setAddPos: Dispatch<SetStateAction<{ x: number; y: number } | null>>
  setMapId: Dispatch<SetStateAction<string>>
  finishPaint: () => void
  load: () => Promise<void>
  /** 新建并进入详图前清掉面包屑定位意图（与拆分前一致） */
  clearPendingFocusName: () => void
}

export function useGeoMapMarkerOps({
  rows, selected, paintTarget, maps, allRows, curMapName, mapId, addPos,
  setAllRows, setMaps, setSelected, setAddPos, setMapId, finishPaint, load, clearPendingFocusName,
}: MarkerOpsArgs) {
  // ---------- 数据写入（与旧版同口径） ----------
  const createMarker = async (name: string, category: string, parent: string) => {
    if (!addPos || !name.trim()) return
    const pid = db.getCurrentProjectId()
    const row: TableRow = {
      id: uid(), projectId: pid, tabId: 'geography', order: allRows.length,
      data: {
        '名称': name.trim(),
        '类别': category || '区域', ...(parent ? { '层级归属': parent } : {}),
        // 就地新增的地点默认落在当前地图上，否则新点会立刻从画布上消失
        ...(curMapName ? { '所属地图': curMapName } : {}),
      },
    }
    await db.saveTableRow(row)
    setAllRows(prev => [...prev, row])
    setAddPos(null)
    setSelected(row.id)
    showToast(`已登记「${name.trim()}」，在右侧点「开始绘制」为它画出地理形状`, 'success')
  }

  const updateSelected = async (patch: Record<string, string>) => {
    if (!selected) return
    const r = rows.find(x => x.id === selected)
    if (!r) return
    const updated: TableRow = { ...r, data: { ...r.data, ...patch } }
    await db.saveTableRow(updated)
    setAllRows(prev => prev.map(x => x.id === selected ? updated : x))
  }
  const clearCoords = async () => {
    if (!selected) return
    const nm = rows.find(x => x.id === selected)?.data['名称'] || '该范围'
    const ok = await confirmDialog({
      title: `清空「${nm}」的绘制？`,
      message: '这个范围画好的所有格子会被清掉并从地图上消失，《地理风物》档案仍完整保留。\n\n确定清空吗？',
      confirmText: '清空绘制',
      cancelText: '取消',
    })
    if (!ok) return
    await updateSelected({ '地图格子': '' })
    if (paintTarget === selected) finishPaint()
    setSelected(null)
    showToast(`已清空「${nm}」的绘制（《地理风物》条目保留）`, 'info')
  }
  const deleteMarker = async () => {
    if (!selected) return
    const r = rows.find(x => x.id === selected)
    const nm = r?.data['名称'] || '该地点'
    const ok = await confirmDialog({
      title: `删除地点「${nm}」？`,
      message:
        '注意：这是「连库删除」：\n'
        + `《地理风物》里的「${nm}」整条档案（范围与面积、相对地理位置、行程时间等全部字段）会一起消失，且无法撤销。\n\n`
        + '如果只是想擦掉它画好的格子、但保留档案 —— 请改用「清空绘制」。',
      confirmText: '确认两边一起删除',
      cancelText: '取消',
      danger: true,
    })
    if (!ok) return
    await db.deleteTableRow(selected)
    setAllRows(prev => prev.filter(x => x.id !== selected))
    if (paintTarget === selected) finishPaint()
    setSelected(null)
    showToast(`已删除「${nm}」（地图与《地理风物》同步移除）`, 'success')
  }
  const gotoTable = () => window.dispatchEvent(new CustomEvent('yfe:navigate', { detail: 'geography' }))

  /** 为某地点一键新建下级详图并直接进入 */
  const createChildMapForMarker = async (
    mk: Marker,
    opts: { name: string; kmPerCell: string; note: string; placeName?: string; parentMapName?: string },
  ) => {
    const name = opts.name.trim()
    if (!name) return
    if (maps.some(m => (m.data['名称'] || '') === name)) {
      showToast('已有同名地图，换个名字', 'error')
      return
    }
    const newId = uid()
    const row: TableRow = {
      id: newId,
      projectId: db.getCurrentProjectId(),
      tabId: 'geomaps',
      order: maps.length,
      data: {
        '编号': '',
        '名称': name,
        '每格公里': String(parseKmPerCell(opts.kmPerCell)),
        '说明': opts.note.trim(),
        '对应地点': (opts.placeName ?? mk.name).trim(),
        '上级地图': (opts.parentMapName ?? curMapName).trim(),
      },
    }
    await db.saveTableRow(row)
    await load()
    clearPendingFocusName()
    setMapId(newId)
    showToast(`已创建并进入详图「${name}」`, 'success')
  }

  /** 将一张已有地图绑定为当前选中地点的下级详图 */
  const bindChildMap = async (targetMapId: string, markerName: string) => {
    const target = maps.find(m => m.id === targetMapId)
    if (!target || target.id === mapId) return
    const updated: TableRow = {
      ...target,
      data: { ...target.data, '对应地点': markerName.trim(), '上级地图': curMapName },
    }
    await db.saveTableRow(updated)
    setMaps(prev => prev.map(m => (m.id === targetMapId ? updated : m)))
    showToast(`已将「${target.data['名称'] || ''}」关联为「${markerName}」的详图`, 'success')
  }

  /** 解除下级详图绑定 */
  const unbindChildMap = async (targetMapId: string) => {
    const target = maps.find(m => m.id === targetMapId)
    if (!target) return
    const updated: TableRow = {
      ...target,
      data: { ...target.data, '对应地点': '', '上级地图': '' },
    }
    await db.saveTableRow(updated)
    setMaps(prev => prev.map(m => (m.id === targetMapId ? updated : m)))
    showToast('已解除详图关联', 'info')
  }

  return {
    createMarker, updateSelected, clearCoords, deleteMarker, gotoTable,
    createChildMapForMarker, bindChildMap, unbindChildMap,
  }
}
