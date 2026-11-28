/**
 * 表格页签的 **历法配置与改名级联**（从 `useTableSheetModel.ts` 拆出的，2026-11-28 · 3.8.0 拆分收尾）。
 *
 * 【为什么拆】历法属于**项目级**配置，历史事件 / 时间脉络两张表共用；读写与级联改名
 *   和表格行编辑是两套生命周期。3.8.0 收官后模型文件仍在软上限区间，这一块独立出来后
 *   模型侧只剩「把值交给视图」。
 *
 * 🔴 搬动时保住的红线：
 *   · 只有历史事件 / 时间脉络两张表加载历法，其它页签不做这次读库；
 *   · 兼容旧版单值 `calendarName`：存在则迁移为多历法并清空旧键；
 *   · 改名必须**连带更新两张表里的行**，且当前页签的内存态（含未保存草稿）一起改，
 *     否则界面仍显示旧名、一保存又写回去；
 *   · 删除**不在这里处理**：只从清单移除，已填的行保留旧名文本（清空行＝销毁作者数据）。
 */
import { useCallback, useEffect, useState } from 'react'
import type { CalendarDef, TableRow } from '@/lib/types'
import { getSetting, getTableRowsFor, saveTableRow, setSetting, setSettingFor } from '@/lib/db'
import { captureCandidateOwner } from '@/lib/ai/candidateContext'
import { showToast } from '@/components/dialogs/dialogs'

/** 与 `beginRecordOperation()` 的返回结构一致（只用到这三项） */
type OperationOwner = { projectId: string; current: () => boolean; assertCurrent: () => void }
type DraftMap = Record<string, Record<string, string>>

type Args = {
  tabId: string
  /** 记录归属键：项目 / 账号 / 候选上下文变化时重新加载 */
  ownerKey: string
  isCurrent: () => boolean
  beginOperation: () => OperationOwner
  setRows: (action: TableRow[] | ((prev: TableRow[]) => TableRow[])) => void
  setDrafts: (action: DraftMap | ((prev: DraftMap) => DraftMap)) => void
}

const CALENDAR_TABS = ['history', 'timeline'] as const
/** 页签中文名（提示语用），与 CALENDAR_TABS 一一对应 */
const CALENDAR_TAB_LABEL: Record<(typeof CALENDAR_TABS)[number], string> = {
  history: '历史事件',
  timeline: '时间脉络',
}

export function useTableCalendars({
  tabId, ownerKey, isCurrent, beginOperation, setRows, setDrafts,
}: Args) {
  // 历法配置（项目级多历法数值体系），时间轴按数值判定跨历法先后顺序
  const [calendars, setCalendars] = useState<CalendarDef[]>([{ name: '灵历', value: 0 }])

  useEffect(() => {
    if (tabId !== 'history' && tabId !== 'timeline') return
    const owner = captureCandidateOwner()
    // 加载历法配置；兼容旧版单值 calendarName：若存在则迁移为多历法
    getSetting<CalendarDef[]>('calendars', []).then(list => {
      if (!owner.current()) return
      if (list && list.length > 0) { setCalendars(list); return }
      getSetting<string>('calendarName', '').then(old => {
        if (!owner.current()) return
        if (old && old.trim()) {
          const migrated = [{ name: old.trim(), value: 0 }]
          setCalendars(migrated)
          setSetting('calendars', migrated)
          setSetting('calendarName', '')
        }
      })
    })
  }, [tabId, ownerKey])

  /**
   * 保存历法清单（2.7.2：改由页头「历法规则」弹窗统一提交，见 `CalendarRuleModal`）。
   *
   * 🔴 `renames` ＝「改名」的连带更新。历法是**项目级**的，历史事件 / 时间脉络两张表的
   *    「历法」列都引用它。若只改配置不改行，那些行就成了下拉里查不到的孤儿值
   *    （时间轴上还会因取不到历法权重而排序错乱）。所以改名要一次性把两张表里
   *    所有引用旧名的行改成新名。
   * ⚠️ **删除不在这里处理**：按定版口径，删除只把历法从清单移除，已填的行保留旧名文本
   *    （清空行＝销毁作者数据，交给他自己决定要不要改）。
   */
  const saveCalendars = useCallback(async (
    next: CalendarDef[],
    renames: Array<{ from: string; to: string }> = [],
  ) => {
    const map = new Map(renames.map(r => [r.from, r.to]))
    const hit: string[] = []
    // 🔴 2026-10-02 六维审计 P2：这条级联是异步 fire-and-forget（调用方 void）——
    //    不兜底的话，中途写失败会留下「配置已改、行还是旧名」的孤儿值（正是本功能要根治的问题），
    //    还会产生 unhandled rejection、界面上一个字都不说。
    try {
      const owner = beginOperation()
      await setSettingFor(owner.projectId, 'calendars', next)
      owner.assertCurrent(); setCalendars(next)
      if (renames.length === 0) return
      for (const tid of CALENDAR_TABS) {
        owner.assertCurrent()
        const list = await getTableRowsFor(owner.projectId, tid)
        owner.assertCurrent()
        let changed = 0
        for (const row of list) {
          const cur = (row.data['历法'] ?? '').trim()
          const to = map.get(cur)
          if (!to) continue
          owner.assertCurrent()
          await saveTableRow({ ...row, data: { ...row.data, '历法': to } })
          owner.assertCurrent()
          changed++
        }
        if (changed === 0) continue
        hit.push(`${CALENDAR_TAB_LABEL[tid]} ${changed} 行`)
        // 当前页签就是这张表 ⇒ 内存态（含未保存草稿）一起改，否则界面仍显示旧名、一保存又写回去
        if (tabId === tid) {
          setRows(prev => prev.map(r => {
            const to2 = map.get((r.data['历法'] ?? '').trim())
            return to2 ? { ...r, data: { ...r.data, '历法': to2 } } : r
          }))
          setDrafts(prev => {
            const out: DraftMap = {}
            for (const [rid, fields] of Object.entries(prev)) {
              const to2 = map.get((fields['历法'] ?? '').trim())
              out[rid] = to2 ? { ...fields, '历法': to2 } : fields
            }
            return out
          })
        }
      }
    } catch (e) {
      if (!isCurrent()) return
      showToast(
        `历法改名未能全部同步（${hit.length ? `已改：${hit.join('、')}；` : ''}请打开这两张表核对后重存一次）：`
        + (e instanceof Error ? e.message : String(e)),
        'error', 8000,
      )
      return
    }
    if (hit.length > 0) showToast(`历法改名已同步：${hit.join('、')}`)
  }, [tabId, setDrafts, setRows, beginOperation, isCurrent])

  return { calendars, saveCalendars }
}
