/**
 * 卡片列表（角色卡 / 其他设定 / 分卷大纲 / 章节细纲）通用批量操作 hook（4.0.2）。
 *
 * 复用 `useBatchSelection`：
 *   · 批量模式开关（默认收起，保持窄侧栏清爽）；
 *   · 批量删除（单次确认 + 清理孤儿草稿 + 诚实回报部分失败）；
 *   · 批量导出所选 JSON；
 *   · 可选角色跨档迁移（主要角色 ↔ 次要角色 ↔ NPC角色，复用 `planCardMove`）。
 */
import { useCallback, useMemo, useState } from 'react'
import type { CardRecord, TabDef } from '@/lib/types'
import { deleteCardRecord, getCardRecords, saveCardRecord } from '@/lib/db'
import { TABS } from '@/lib/schema'
import { planCardMove } from '@/lib/world/cardMove'
import { clearFreeDraft } from '@/lib/editor/freeDraft'
import { downloadBlob } from '@/lib/storage/zip'
import { confirmDialog, showToast } from '@/components/dialogs/dialogs'
import { useBatchSelection } from '@/components/common/useBatchSelection'

const CHAR_TAB_IDS = new Set(['char-main', 'char-secondary', 'char-npc'])

interface Args {
  tab: TabDef
  ownerKey: string
  noun: string
  records: CardRecord[]
  shownRecords: CardRecord[]
  activeId: string | null
  flushBeforeMutate?: () => Promise<boolean>
  setRecords: (next: CardRecord[]) => void
  setActiveId: (id: string | null) => void
}

export function useCardBatchActions({
  tab, ownerKey, noun, records, shownRecords, activeId, flushBeforeMutate, setRecords, setActiveId,
}: Args) {
  const [batchMode, setBatchMode] = useState(false)
  const [busy, setBusy] = useState(false)

  const allIds = useMemo(() => records.map(r => r.id), [records])
  const visibleIds = useMemo(() => shownRecords.map(r => r.id), [shownRecords])
  const sel = useBatchSelection({
    ownerKey: `${ownerKey}::${tab.id}`,
    allIds,
    visibleIds,
    enabled: batchMode,
  })

  const moveTargets = useMemo(() => {
    if (!CHAR_TAB_IDS.has(tab.id)) return []
    return TABS.filter(t => CHAR_TAB_IDS.has(t.id) && t.id !== tab.id)
  }, [tab.id])

  const exitBatch = useCallback(() => {
    sel.clear()
    setBatchMode(false)
  }, [sel])

  const toggleBatchMode = useCallback(() => {
    setBatchMode(prev => {
      if (prev) sel.clear()
      return !prev
    })
  }, [sel])

  const batchDelete = useCallback(async () => {
    if (busy || sel.selectedCount === 0) return
    const targets = records.filter(r => sel.selectedIds.has(r.id))
    if (!targets.length) return
    const ok = await confirmDialog({
      title: `批量删除${noun}`,
      message: `确定删除已选中的 ${targets.length} 份${noun}？此操作不可撤销。`,
      confirmText: `删除 ${targets.length} 份`,
      danger: true,
    })
    if (!ok) return
    setBusy(true)
    const deleted = new Set<string>()
    let failed = 0
    try {
      for (const rec of targets) {
        void clearFreeDraft(`card::${tab.id}::${rec.id}`)
        try {
          await deleteCardRecord(rec.id)
          deleted.add(rec.id)
        } catch {
          failed++
        }
      }
      if (deleted.size > 0) {
        const next = records.filter(r => !deleted.has(r.id))
        setRecords(next)
        if (activeId && deleted.has(activeId)) setActiveId(next[0]?.id ?? null)
        sel.removeIds(deleted)
      }
      if (failed > 0) {
        showToast(`已删除 ${deleted.size} 份，有 ${failed} 份失败（已保留勾选），请重试`, 'error')
      } else {
        showToast(`已批量删除 ${deleted.size} 份${noun}`, 'success')
        if (deleted.size === targets.length) setBatchMode(false)
      }
    } finally {
      setBusy(false)
    }
  }, [busy, sel, records, noun, tab.id, setRecords, activeId, setActiveId])

  const batchExportJson = useCallback(() => {
    const targets = records.filter(r => sel.selectedIds.has(r.id))
    if (!targets.length) return
    const payload = { tabId: tab.id, tabName: tab.name, count: targets.length, cards: targets }
    downloadBlob(
      `${tab.name}-已选${targets.length}份.json`,
      new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }),
    )
    showToast(`已导出所选 ${targets.length} 份${noun}（JSON）`, 'success')
  }, [records, sel.selectedIds, tab.id, tab.name, noun])

  const batchMoveTo = useCallback(async (targetTabId: string) => {
    const to = moveTargets.find(t => t.id === targetTabId)
    if (!to || busy || sel.selectedCount === 0) return
    const targets = records.filter(r => sel.selectedIds.has(r.id))
    if (!targets.length) return
    if (flushBeforeMutate && activeId && sel.selectedIds.has(activeId)) {
      if (!await flushBeforeMutate()) {
        showToast(`当前${noun}未能保存，批量迁移已取消`, 'error')
        return
      }
    }
    const ok = await confirmDialog({
      title: `批量迁移至「${to.name}」`,
      message: `确定将已选中的 ${targets.length} 位角色移至「${to.name}」？立绘与同名字段会完整保留。`,
      confirmText: `迁移 ${targets.length} 位`,
    })
    if (!ok) return
    setBusy(true)
    const moved = new Set<string>()
    let failed = 0
    try {
      const existingTarget = await getCardRecords(to.id)
      let nextOrder = existingTarget.length
      for (const rec of targets) {
        try {
          const plan = planCardMove(tab, to, rec)
          const nextRec: CardRecord = { ...rec, tabId: to.id, data: plan.data, order: nextOrder++ }
          await saveCardRecord(nextRec)
          void clearFreeDraft(`card::${tab.id}::${rec.id}`)
          moved.add(rec.id)
        } catch {
          failed++
        }
      }
      if (moved.size > 0) {
        const remain = records.filter(r => !moved.has(r.id))
        setRecords(remain)
        if (activeId && moved.has(activeId)) setActiveId(remain[0]?.id ?? null)
        sel.removeIds(moved)
      }
      if (failed > 0) {
        showToast(`已迁移 ${moved.size} 位，有 ${failed} 位失败（已保留勾选），请重试`, 'error')
      } else {
        showToast(`已将 ${moved.size} 位角色移至「${to.name}」`, 'success')
        setBatchMode(false)
      }
    } finally {
      setBusy(false)
    }
  }, [moveTargets, busy, sel, records, flushBeforeMutate, activeId, noun, tab, setRecords, setActiveId])

  return {
    batchMode,
    busy,
    moveTargets,
    selectedIds: sel.selectedIds,
    selectedCount: sel.selectedCount,
    visibleCount: sel.visibleCount,
    allVisibleSelected: sel.allVisibleSelected,
    toggleBatchMode,
    exitBatch,
    toggle: sel.toggle,
    selectAllVisible: sel.selectAllVisible,
    batchDelete,
    batchExportJson,
    batchMoveTo,
  }
}
