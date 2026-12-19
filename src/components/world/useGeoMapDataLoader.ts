/**
 * 地图编辑 · 数据加载（4.0 · Phase 0 从 useGeoMapModel 原样抽出的纯行为拆分）
 *
 * 读取地理/伏笔/时间脉络/地图表与角色卡；保留六维审计 P1 的 try/catch/finally 复位约束，
 * 以及类别选项的跨表刷新监听。
 */
import { useCallback, useEffect } from 'react'
import type { Dispatch, SetStateAction } from 'react'
import * as db from '@/lib/db'
import type { CardRecord, TableRow } from '@/lib/types'
import { TABS } from '@/lib/schema'
import { tableLeaseKey, waitForAgentForm } from '@/lib/agentHost/formLease'
import { showToast } from '@/components/dialogs/dialogs'
import { CUSTOM_OPTIONS_EVENT, resolveOptions, type ResolvedOption } from '@/components/common/CustomSelect'
import { BUILTIN_CATEGORIES } from '@/components/world/geoMapGeometry'

interface LoaderArgs {
  setAllRows: Dispatch<SetStateAction<TableRow[]>>
  setMaps: Dispatch<SetStateAction<TableRow[]>>
  setMapId: Dispatch<SetStateAction<string>>
  setFs: Dispatch<SetStateAction<TableRow[]>>
  setTl: Dispatch<SetStateAction<TableRow[]>>
  setChars: Dispatch<SetStateAction<CardRecord[]>>
  setCatOptions: Dispatch<SetStateAction<ResolvedOption[]>>
  setLoading: Dispatch<SetStateAction<boolean>>
}

export function useGeoMapDataLoader({
  setAllRows, setMaps, setMapId, setFs, setTl, setChars, setCatOptions, setLoading,
}: LoaderArgs) {
  // ---------- 数据加载 ----------
  const loadCategories = useCallback(async () => {
    const payload = await db.getCustomOptions('geography', '类别')
    setCatOptions(resolveOptions(BUILTIN_CATEGORIES, payload))
  }, [setCatOptions])

  const load = useCallback(async () => {
    setLoading(true)
    await waitForAgentForm(db.getCurrentProjectId(), tableLeaseKey('geography'))
    await waitForAgentForm(db.getCurrentProjectId(), tableLeaseKey('geomaps'))
    // 🔴 六维审计 P1：原先没有 try/catch/finally —— 任何读取 reject 都会让 setLoading(false)
    //    永不执行，地图页永久停在加载态。错误如实提示 + finally 必复位。
    try {
      const [gRows, fsRows, tlRows, mapRowsAll, charTabs] = await Promise.all([
        db.getTableRows('geography'),
        db.getTableRows('foreshadow'),
        db.getTableRows('timeline'),
        db.getTableRows('geomaps'),
        Promise.all(TABS.filter(t => t.type === 'card' && t.group === '角色管理').map(t => db.getCardRecords(t.id))),
      ])
      setAllRows(gRows)
      setMaps(mapRowsAll)
      setMapId(prev => (prev && mapRowsAll.some(m => m.id === prev) ? prev : (mapRowsAll[0]?.id ?? '')))
      setFs(fsRows)
      setTl(tlRows)
      setChars(charTabs.flat())
      await loadCategories()
    } catch (e) {
      showToast('地图数据加载失败：' + (e instanceof Error ? e.message : String(e)), 'error')
    } finally {
      setLoading(false)
    }
  }, [loadCategories, setAllRows, setMaps, setMapId, setFs, setTl, setChars, setLoading])
  useEffect(() => { void load() }, [load])

  // 别处（表格里的下拉）增删类别时，图例与下拉同步刷新
  useEffect(() => {
    const onChanged = (e: Event) => {
      const d = (e as CustomEvent<{ tabId: string; colName: string }>).detail
      if (!d || d.tabId !== 'geography' || d.colName !== '类别') return
      void loadCategories()
    }
    window.addEventListener(CUSTOM_OPTIONS_EVENT, onChanged)
    return () => window.removeEventListener(CUSTOM_OPTIONS_EVENT, onChanged)
  }, [loadCategories])

  return { load }
}
