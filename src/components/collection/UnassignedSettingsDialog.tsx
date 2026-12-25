/**
 * 短篇小说合集「未归属设定」清理与改绑弹窗（4.1.0）。
 *
 * 合集不设公共设定层：每条表格行 / 卡片必须属于一个现存篇目（`data.__workId`）。
 * 篇目被删或缺失后，其专属设定不会被删除、也不会变成公共，而是成为「未归属」，
 * 不进任何篇目视图、检索与 AI 上下文。这里集中列出全部未归属 / 失效归属条目：
 *   · 改绑：显式指定目标篇目，写入 `__workId`，之后只在目标篇目出现；
 *   · 删除：确认后彻底删除该条设定（不可恢复）。
 * 🔴 只读当前项目、只列合集可见的卡片/表格页签（不碰章节台账 chapter-vol-*）。
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import { Modal } from '@/components/dialogs/Modal'
import { Button } from '@/components/common/Button'
import { confirmDialog, showToast } from '@/components/dialogs/dialogs'
import * as db from '@/lib/db'
import { TABS, isVolumeLedgerTab } from '@/lib/schema'
import { collectionAllowsTab } from '@/lib/collection/rules'
import { classifyRowScope, withPieceScope } from '@/lib/collection/scope'
import { realVolumes } from '@/lib/outline/freeVolume'
import { resolveRowTitle } from '@/lib/settings/rowTitle'
import { isInternalFieldKey } from '@/lib/world/worldSets'
import type { CardRecord, TableRow, Volume } from '@/lib/types'

interface Props {
  open: boolean
  projectId: string
  onClose: () => void
}

type UnassignedItem =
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

const selectCls = 'h-7 max-w-[150px] rounded-md border border-ink-700 bg-ink-900/80 px-2 text-11 text-ink-100 outline-none focus:border-amber/60'

export default function UnassignedSettingsDialog({ open, projectId, onClose }: Props) {
  const [pieces, setPieces] = useState<Volume[]>([])
  const [items, setItems] = useState<UnassignedItem[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [busyKey, setBusyKey] = useState('')
  const [targets, setTargets] = useState<Record<string, string>>({})
  const [reloadKey, setReloadKey] = useState(0)

  const tabs = useMemo(
    () => TABS.filter(t => collectionAllowsTab(t.id, 'short-story')
      && (t.type === 'card' || t.type === 'table')
      && !isVolumeLedgerTab(t.id)),
    [],
  )

  useEffect(() => {
    if (!open || !projectId) return
    let alive = true
    setLoading(true)
    setError('')
    setTargets({})
    void (async () => {
      try {
        const vols = realVolumes(await db.getVolumesFor(projectId))
        const valid = new Set(vols.map(v => v.id))
        const groups = await Promise.all(tabs.map(async tab => {
          const out: UnassignedItem[] = []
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
        if (!alive) return
        setPieces(vols)
        setItems(groups.flat())
        setLoading(false)
      } catch (e) {
        if (!alive) return
        setError(e instanceof Error ? e.message : String(e))
        setLoading(false)
      }
    })()
    return () => { alive = false }
  }, [open, projectId, tabs, reloadKey])

  const reload = useCallback(() => setReloadKey(k => k + 1), [])

  const doReassign = async (item: UnassignedItem) => {
    const targetId = (targets[item.key] ?? '').trim()
    if (!targetId || !pieces.some(p => p.id === targetId)) {
      showToast('请先选择要改绑到的篇目', 'info')
      return
    }
    if (busyKey) return
    setBusyKey(item.key)
    try {
      const data = withPieceScope(item.data, targetId)
      if (item.kind === 'table') await db.saveTableRow({ ...item.record, data })
      else await db.saveCardRecord({ ...item.record, data })
      const target = pieces.find(p => p.id === targetId)
      showToast(`已把「${item.title}」改绑到「${target?.title || '未命名篇目'}」`, 'success')
      reload()
    } catch (e) {
      showToast(`改绑失败：${e instanceof Error ? e.message : String(e)}`, 'error')
    } finally {
      setBusyKey('')
    }
  }

  const doDelete = async (item: UnassignedItem) => {
    if (busyKey) return
    if (!await confirmDialog({
      title: '删除未归属设定',
      message: `删除「${item.title}」（${item.tabName}）？它当前不属于任何篇目，删除后不可恢复。`,
      danger: true,
    })) return
    setBusyKey(item.key)
    try {
      if (item.kind === 'table') await db.deleteTableRow(item.record.id)
      else await db.deleteCardRecord(item.record.id)
      showToast(`已删除未归属设定「${item.title}」`, 'info')
      reload()
    } catch (e) {
      showToast(`删除失败：${e instanceof Error ? e.message : String(e)}`, 'error')
    } finally {
      setBusyKey('')
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="未归属设定"
      width="lg"
      maxHeight="82vh"
      footer={<Button variant="secondary" size="sm" onClick={onClose}>关闭</Button>}
    >
      <div className="space-y-3" data-unassigned-settings-dialog>
        <div className="rounded-lg border border-ink-700/70 bg-ink-900/50 px-3 py-2 text-11 leading-relaxed text-ink-400">
          合集项目不设公共设定：每条设定只属于一个篇目。篇目被删除后，它的专属设定不会删除、也不会变成公共，而是留在「未归属」——不出现在任何篇目视图、检索或 AI 资料中。
          这里可以把它改绑到现存篇目，或确认后删除。
        </div>

        {loading && <div className="py-6 text-center text-12 text-ink-500">正在读取未归属设定…</div>}
        {!loading && error && (
          <div className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-12 text-red-300">
            读取未归属设定失败：{error}
            <Button variant="secondary" size="xs" className="ml-2" onClick={reload}>重试</Button>
          </div>
        )}
        {!loading && !error && items.length === 0 && (
          <div className="rounded-lg border border-dashed border-ink-700 px-3 py-8 text-center text-12 text-ink-500" data-unassigned-empty>
            没有未归属设定 —— 当前所有设定都归属于现存篇目。
          </div>
        )}
        {!loading && !error && items.length > 0 && (
          <>
            <div className="flex items-center justify-between text-11 text-ink-500">
              <span>共 {items.length} 条未归属 / 失效归属设定</span>
              <span>改绑写入目标篇目；删除不可恢复</span>
            </div>
            <div className="space-y-1.5">
              {items.map(item => (
                <div key={item.key} data-unassigned-item className="rounded-lg border border-ink-700/70 bg-ink-900/40 px-2.5 py-2">
                  <div className="flex items-start gap-2 min-w-0">
                    <span className="mt-0.5 shrink-0 rounded bg-ink-800 px-1.5 py-0.5 text-10 text-ink-300">{item.tabName}</span>
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-12 text-ink-100" title={item.title}>{item.title}</div>
                      <div className="mt-0.5 text-10 text-ink-500">
                        {item.state === 'orphan' ? '所属篇目已删除或缺失' : '尚未绑定篇目'}
                      </div>
                    </div>
                  </div>
                  <div className="mt-1.5 flex items-center justify-end gap-1.5">
                    <select
                      aria-label={`改绑「${item.title}」到篇目`}
                      value={targets[item.key] ?? ''}
                      onChange={e => setTargets(t => ({ ...t, [item.key]: e.target.value }))}
                      className={selectCls}
                    >
                      <option value="">选择篇目…</option>
                      {pieces.map(p => <option key={p.id} value={p.id}>{p.title || '未命名篇目'}</option>)}
                    </select>
                    <Button
                      variant="secondary"
                      size="xs"
                      disabled={!targets[item.key] || !!busyKey}
                      onClick={() => void doReassign(item)}
                    >
                      {busyKey === item.key ? '处理中…' : '改绑'}
                    </Button>
                    <Button
                      variant="secondary"
                      size="xs"
                      disabled={!!busyKey}
                      onClick={() => void doDelete(item)}
                    >
                      删除
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          </>
        )}
      </div>
    </Modal>
  )
}
