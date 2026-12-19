/**
 * 地图编辑器 · 页面级状态与动作（4.0 · Phase 0 从 GeoMapEditor 原样抽出）
 *
 * 包含：地图清单/地点名派生、图片上传与清除、地图信息保存（含改名联动更新所属/上级）、
 * 图片尺寸探测。行为与文案与拆分前逐字一致。
 */
import { useEffect, useMemo } from 'react'
import type { Dispatch, SetStateAction } from 'react'
import * as db from '@/lib/db'
import type { TableRow } from '@/lib/types'
import { useImageDrop } from '@/components/common/ImageDropZone'
import { showToast } from '@/components/dialogs/dialogs'
import { readMapImageFile, MAP_IMAGE_ACCEPT } from '@/lib/media/mapImage'
import type { MapInfoSubmit } from '@/components/world/GeoMapParts'

interface Args {
  maps: TableRow[]
  curMap: TableRow | undefined
  mapId: string
  allRows: TableRow[]
  mapImage: string
  loading: boolean
  setMapImageSize: Dispatch<SetStateAction<{ w: number; h: number } | null>>
  load: () => Promise<void>
}

export function useGeoMapEditorState({
  maps, curMap, mapId, allRows, mapImage, loading, setMapImageSize, load,
}: Args) {
  const allPlaceNames = useMemo(
    () => [...new Set(allRows.map(r => (r.data['名称'] || '').trim()).filter(Boolean))],
    [allRows],
  )
  const availableChildMaps = useMemo(
    () => maps.filter(m => m.id !== mapId && !(m.data['对应地点'] || '').trim()),
    [maps, mapId],
  )

  const saveCurMapInfo = async (v: MapInfoSubmit) => {
    if (!curMap) return
    const old = curMap.data['名称'] || ''
    if (maps.some(m => (m.data['名称'] || '') === v.name && m.id !== curMap.id)) {
      showToast('已有同名地图，换个名字', 'error')
      return
    }
    await db.saveTableRow({
      ...curMap,
      data: {
        ...curMap.data,
        '名称': v.name,
        '每格公里': v.kmPerCell,
        '说明': v.note,
        '对应地点': v.linkedPlace,
        '上级地图': v.parentMap === v.name ? '' : v.parentMap,
      },
    })
    if (old && old !== v.name) {
      for (const r of await db.getTableRows('geography')) {
        if ((r.data['所属地图'] || '') === old) {
          await db.saveTableRow({ ...r, data: { ...r.data, '所属地图': v.name } })
        }
      }
      for (const m of maps) {
        if (m.id !== curMap.id && (m.data['上级地图'] || '') === old) {
          await db.saveTableRow({ ...m, data: { ...m.data, '上级地图': v.name } })
        }
      }
    }
    showToast(`已更新「${v.name}」比例尺与信息`, 'success')
    void load()
  }

  /**
   * 🔴 纯图片静态展示模式切换：上传 / 更换 / 清除图片。
   */
  const onPickMapImage = async (file: File | null) => {
    const row = maps.find(m => m.id === mapId)
    if (!row) { showToast('先选一张地图', 'error'); return }
    try {
      if (!file) {
        await db.saveTableRow({ ...row, data: { ...row.data, '底图模式': '格子', '底图': '' } })
        showToast('已切回六边形地图模式（图片已清除）', 'success')
        load()
        return
      }
      const r = await readMapImageFile(file)
      await db.saveTableRow({
        ...row,
        data: { ...row.data, '底图模式': '图片', '底图': r.dataUrl },
      })
      showToast(
        `已切换为纯图片静态展示（${r.w}×${r.h} · ${Math.round(r.bytes / 1024)}KB${r.downscaled ? ' · 为控制体积已压缩' : ''}）`,
        'success',
      )
      load()
    } catch (e) {
      showToast(e instanceof Error ? e.message : '这张图不能用于展示', 'error')
    }
  }

  const dropMap = useImageDrop({ accept: MAP_IMAGE_ACCEPT, onFile: f => onPickMapImage(f), disabled: loading })

  useEffect(() => {
    if (!mapImage) { setMapImageSize(null); return }
    let cancelled = false
    const img = new Image()
    img.onload = () => { if (!cancelled) setMapImageSize({ w: img.naturalWidth || 1600, h: img.naturalHeight || 900 }) }
    img.onerror = () => { if (!cancelled) setMapImageSize(null) }
    img.src = mapImage
    return () => { cancelled = true }
  }, [mapImage, setMapImageSize])

  return { allPlaceNames, availableChildMaps, saveCurMapInfo, onPickMapImage, dropMap }
}
