/**
 * 短篇小说合集「未归属设定」读取（4.1.0 · 4.1.0-patch 从 UnassignedSettingsDialog 抽出）。
 *
 * 合集不设公共设定层：每条表格行 / 卡片必须属于一个现存篇目（`data.__workId`）。
 * 这里集中读取全部「未归属 / 失效归属」条目，供：
 *   · 未归属设定弹窗列出改绑 / 删除（`UnassignedSettingsDialog`）；
 *   · 侧栏篇目切换器的角标计数（`CollectionPieceSwitcher`）。
 * 🔴 只读项目数据、只列合集可见的卡片/表格页签（不碰章节台账 chapter-vol-*）。
 */
import * as db from '@/lib/db'
import { TABS, isVolumeLedgerTab } from '@/lib/schema'
import { collectionAllowsTab } from '@/lib/collection/rules'
import { classifyRowScope } from '@/lib/collection/scope'
import { realVolumes } from '@/lib/outline/freeVolume'
import { resolveRowTitle } from '@/lib/settings/rowTitle'
import { isInternalFieldKey } from '@/lib/world/worldSets'
import type { CardRecord, TableRow, Volume } from '@/lib/types'

export type UnassignedSettingsItem =
  | {
    key: string
    kind: 'table'
    tabId: string
    tabName: string
    recordId: string
    title: string
    state: 'orphan' | 'unassigned'
    data: Record<string, string>
    record: TableRow
  }
  | {
    key: string
    kind: 'card'
    tabId: string
    tabName: string
    recordId: string
    title: string
    state: 'orphan' | 'unassigned'
    data: Record<string, string>
    record: CardRecord
  }

/** 合集可见且承载设定的页签（卡片 / 表格，不含卷台账子表） */
export const UNASSIGNED_COLLECTION_TABS = TABS.filter(t => collectionAllowsTab(t.id, 'short-story')
  && (t.type === 'card' || t.type === 'table')
  && !isVolumeLedgerTab(t.id))

export async function loadUnassignedSettings(
  projectId: string,
): Promise<{ pieces: Volume[]; items: UnassignedSettingsItem[] }> {
  const pieces = realVolumes(await db.getVolumesFor(projectId))
  const valid = new Set(pieces.map(v => v.id))
  const groups = await Promise.all(UNASSIGNED_COLLECTION_TABS.map(async tab => {
    const out: UnassignedSettingsItem[] = []
    if (tab.type === 'card') {
      const recs = await db.getCardRecordsFor(projectId, tab.id)
      for (const r of recs) {
        const st = classifyRowScope(r.data, valid)
        if (st.kind === 'piece') continue
        const clean = Object.keys(r.data).filter(k => !isInternalFieldKey(k))
        const title = (r.name ?? '').trim() || resolveRowTitle(tab, r.data, { keys: clean }).trim() || '未命名条目'
        out.push({ key: `card:${r.id}`, kind: 'card', tabId: tab.id, tabName: tab.name, recordId: r.id, title, state: st.kind, data: r.data, record: r })
      }
    } else {
      const rows = await db.getTableRowsFor(projectId, tab.id)
      for (const r of rows) {
        const st = classifyRowScope(r.data, valid)
        if (st.kind === 'piece') continue
        const clean = Object.keys(r.data).filter(k => !isInternalFieldKey(k))
        const title = resolveRowTitle(tab, r.data, { keys: clean }).trim() || '未命名条目'
        out.push({ key: `table:${r.id}`, kind: 'table', tabId: tab.id, tabName: tab.name, recordId: r.id, title, state: st.kind, data: r.data, record: r })
      }
    }
    return out
  }))
  return { pieces, items: groups.flat() }
}

/** 侧栏角标用：只数数量，不构造标题 */
export async function countUnassignedSettings(projectId: string): Promise<number> {
  return (await loadUnassignedSettings(projectId)).items.length
}
