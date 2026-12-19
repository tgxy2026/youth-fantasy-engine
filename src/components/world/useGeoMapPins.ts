/**
 * 地图编辑 · 图钉状态与持久化（4.0 · Phase B）
 *
 * 图钉存《地图》表隐藏列「地点图钉」（JSON）；本 hook 负责解析、选中、增删改、拖动落库与撤销条目。
 * 纯图片模式不读取/不编辑图钉（进入时清掉选中与拖动态）；保存失败如实提示且不假装成功。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Dispatch, SetStateAction } from 'react'
import * as db from '@/lib/db'
import type { TableRow } from '@/lib/types'
import { uid } from '@/lib/app/id'
import { showToast } from '@/components/dialogs/dialogs'
import { G, computeVisualCenter } from '@/components/world/geoMapGeometry'
import type { Marker, SpaceShape } from '@/components/world/geoMapGeometry'
import {
  GEO_MAP_PINS_FIELD, MAX_PINS_PER_MAP, isPinDangling, nextPinName, parseGeoMapPins,
  removeGeoMapPin, serializeGeoMapPins, updateGeoMapPin, type GeoMapPin,
} from '@/components/world/geoMapPins'
import type { MapUndoEntry } from '@/components/world/geoMapModelTypes'

interface Args {
  curMap: TableRow | undefined
  mapId: string
  mapMode: '格子' | '图片'
  selectedMarker: string | null
  addPos: { x: number; y: number } | null
  markers: Marker[]
  spaceShapes: Map<string, SpaceShape>
  setMaps: Dispatch<SetStateAction<TableRow[]>>
  setSelectedMarker: Dispatch<SetStateAction<string | null>>
  setAddPos: Dispatch<SetStateAction<{ x: number; y: number } | null>>
  pushUndoEntry: (entry: MapUndoEntry) => void
}

export function useGeoMapPins({
  curMap, mapId, mapMode, selectedMarker, addPos, markers, spaceShapes,
  setMaps, setSelectedMarker, setAddPos, pushUndoEntry,
}: Args) {
  const raw = curMap?.data[GEO_MAP_PINS_FIELD] || ''
  const parsed = useMemo(() => parseGeoMapPins(raw), [raw])
  const pins = parsed.pins
  const [selectedPinId, setSelectedPinId] = useState<string | null>(null)
  const [pinDragPos, setPinDragPos] = useState<{ id: string; x: number; y: number } | null>(null)
  const savingRef = useRef(false)

  // 换地图 / 切纯图片模式：清掉选中与拖动预览（纯图片模式禁用图钉）
  useEffect(() => {
    setSelectedPinId(null)
    setPinDragPos(null)
  }, [mapId, mapMode])

  // 选中地图范围时收起图钉卡（反之由 selectPin 负责收起范围）
  useEffect(() => {
    if (selectedMarker) setSelectedPinId(null)
  }, [selectedMarker])
  useEffect(() => {
    if (addPos) setSelectedPinId(null)
  }, [addPos])
  useEffect(() => {
    if (selectedPinId && !pins.some(p => p.id === selectedPinId)) setSelectedPinId(null)
  }, [pins, selectedPinId])

  const markerIds = useMemo(() => new Set(markers.map(m => m.id)), [markers])
  const danglingPinIds = useMemo(() => {
    const set = new Set<string>()
    for (const p of pins) if (isPinDangling(p, markerIds)) set.add(p.id)
    return set
  }, [pins, markerIds])
  const selectedPin = pins.find(p => p.id === selectedPinId) ?? null

  const saveSerialized = async (after: string): Promise<boolean> => {
    if (!curMap || savingRef.current) return false
    savingRef.current = true
    try {
      const fresh = await db.getTableRows('geomaps')
      const row = fresh.find(r => r.id === curMap.id) ?? curMap
      const before = row.data[GEO_MAP_PINS_FIELD] || ''
      if (before === after) return true
      const nextRow: TableRow = { ...row, data: { ...row.data, [GEO_MAP_PINS_FIELD]: after } }
      await db.saveTableRow(nextRow)
      setMaps(prev => prev.map(m => (m.id === nextRow.id ? nextRow : m)))
      pushUndoEntry({ kind: 'pins', mapId: nextRow.id, before, after })
      return true
    } catch (e) {
      showToast('图钉保存失败：' + (e instanceof Error ? e.message : String(e)), 'error')
      return false
    } finally {
      savingRef.current = false
    }
  }

  const selectPin = useCallback((id: string | null) => {
    setSelectedPinId(id)
    if (id) {
      setSelectedMarker(null)
      setAddPos(null)
    }
  }, [setSelectedMarker, setAddPos])

  /** 在画布世界坐标处落钉（不落格子，不改「地图格子」） */
  const addPinAt = async (pos: { x: number; y: number }): Promise<void> => {
    if (mapMode === '图片' || !curMap) return
    if (pins.length >= MAX_PINS_PER_MAP) {
      showToast(`一张地图最多 ${MAX_PINS_PER_MAP} 个图钉`, 'error')
      return
    }
    if (!Number.isFinite(pos.x) || !Number.isFinite(pos.y)) return
    const pin: GeoMapPin = {
      id: uid(), name: nextPinName(pins), x: pos.x, y: pos.y, kind: 'default',
    }
    const ok = await saveSerialized(serializeGeoMapPins([...pins, pin]))
    if (ok) {
      setSelectedPinId(pin.id)
      setSelectedMarker(null)
      setAddPos(null)
      showToast('已添加图钉：可在右侧改名或关联地点', 'success')
    }
  }

  const movePin = async (id: string, x: number, y: number): Promise<void> => {
    const pin = pins.find(p => p.id === id)
    if (!pin || !Number.isFinite(x) || !Number.isFinite(y)) return
    if (Math.abs(pin.x - x) < 1e-6 && Math.abs(pin.y - y) < 1e-6) return
    await saveSerialized(serializeGeoMapPins(updateGeoMapPin(pins, id, { x, y })))
  }

  const updatePin = async (
    id: string,
    patch: Partial<Pick<GeoMapPin, 'name' | 'geoId' | 'x' | 'y' | 'kind'>>,
  ): Promise<boolean> => {
    const pin = pins.find(p => p.id === id)
    if (!pin) return false
    const nextPatch: Partial<Pick<GeoMapPin, 'name' | 'geoId' | 'x' | 'y' | 'kind'>> = { ...patch }
    if ('geoId' in patch) {
      const gid = (patch.geoId ?? '').trim()
      if (gid) {
        const mk = markers.find(m => m.id === gid)
        if (mk) {
          const shape = spaceShapes.get(mk.id)
          if (shape && shape.cells.size > 0) {
            // 关联已有格子的地点：吸附到该地点所在格中心（仅视觉位置，不改「地图格子」）
            const center = computeVisualCenter(shape.cells, G)
            nextPatch.x = center.x
            nextPatch.y = center.y
          }
          if (!nextPatch.name && (!pin.name.trim() || pin.name.startsWith('图钉'))) {
            nextPatch.name = mk.name
          }
        }
      }
    }
    return saveSerialized(serializeGeoMapPins(updateGeoMapPin(pins, id, nextPatch)))
  }

  const removePin = async (id: string): Promise<void> => {
    const pin = pins.find(p => p.id === id)
    if (!pin) return
    const ok = await saveSerialized(serializeGeoMapPins(removeGeoMapPin(pins, id)))
    if (ok) {
      if (selectedPinId === id) setSelectedPinId(null)
      if (pinDragPos?.id === id) setPinDragPos(null)
      showToast(`已删除图钉「${pin.name}」`, 'info')
    }
  }

  return {
    pins,
    pinsCorrupted: parsed.corrupted,
    selectedPin,
    selectedPinId,
    pinDragPos,
    setPinDragPos,
    danglingPinIds,
    selectPin,
    addPinAt,
    movePin,
    updatePin,
    removePin,
  }
}
