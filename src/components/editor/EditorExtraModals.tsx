import { useEffect, useState, useMemo, useRef } from 'react'
import { foldVh } from '@/lib/settings/theme'
import * as db from '@/lib/db'
import { countWords } from '@/lib/editor/textStats'
import type { Chapter, Volume } from '@/lib/types'
import { diffLines, diffStats } from '@/lib/editor/textDiff'
import { History, Trash2, Lock, Eye, EyeOff, RotateCcw } from 'lucide-react'
import { BatchActionBar, BatchCheckbox, BatchDangerButton } from '@/components/common/BatchActionBar'
import { useBatchSelection } from '@/components/common/useBatchSelection'
import { confirmDialog, showToast } from '@/components/dialogs/dialogs'
import { Modal as BaseModal } from '@/components/dialogs/Modal'
import { createNamedChapterSnapshot } from '@/components/editor/createNamedSnapshot'
import { Button } from '@/components/common/Button'
import { Z } from '@/lib/app/zLayer'
import NumberField from '@/components/common/NumberField'
import { ToolModal } from '@/components/editor/ToolModal'
import { usePersistedEnum } from '@/lib/settings/uiPrefs'
import { SNAPSHOT_DELTA_OPTIONS, SNAPSHOT_MAX_OPTIONS } from '@/lib/db/chapters'

// ============ 时光机：版本历史 ============
/** 快照来源标签（2.4.0 · A3）：让作者一眼看出哪几版是 AI 动笔前留的旧稿 */
const SNAP_SOURCE_LABEL: Record<db.SnapshotSource, string> = {
  'auto': '自动留档',
  'ai-rewrite': 'AI 改写前',
  'ai-continue': 'AI 续写前',
  'ai-generate': 'AI 生成前',
  'manual-restore': '回滚前留档',
  'manual-named': '命名快照',
}

export function VersionHistory({ projectId, chapterId, current, onRestore, onClose }: {
  projectId: string
  chapterId: string
  /** 当前正文 —— 「与当前稿对比」用它做新版 */
  current: string
  /** 3.4.0 · C：恢复必须 await 真实结果（留档 + 落库都成功才算恢复） */
  onRestore: (snapshotId: string, content: string) => Promise<{ ok: boolean; message: string }>
  onClose: () => void
}) {
  const [snaps, setSnaps] = useState<db.Snapshot[]>([])
  const [snapshotsLoading, setSnapshotsLoading] = useState(true)
  const [snapshotsReadFailed, setSnapshotsReadFailed] = useState(false)
  const [preview, setPreview] = useState<db.Snapshot | null>(null)
  const [tab, setTab] = useState<'content' | 'diff'>('content')
  /** 恢复中 / 恢复失败原因 —— 失败时**不关弹窗**，让作者看清为什么没恢复 */
  const [restoring, setRestoring] = useState(false)
  const [restoreError, setRestoreError] = useState('')
  const [snapshotLabel, setSnapshotLabel] = useState('')
  const [snapshotNote, setSnapshotNote] = useState('')
  const createBusy = useRef(false)
  const [creatingSnapshot, setCreatingSnapshot] = useState(false)
  /**
   * 对比基准（2.4.0 · A3 遗留补全）：默认 `'current'`＝当前稿（原行为），也可选**另一个版本**。
   * 此前只能「某版 vs 当前稿」，想看清"这两次改动之间到底动了什么"时没法比 —— 现在可以任意两版互比。
   */
  const [baseId, setBaseId] = useState<'current' | string>('current')
  const [maxKeepPref, setMaxKeepPref] = usePersistedEnum('snapshot-max-per-chapter', SNAPSHOT_MAX_OPTIONS, '30')
  const [charDeltaPref, setCharDeltaPref] = usePersistedEnum('snapshot-auto-char-delta', SNAPSHOT_DELTA_OPTIONS, '200')
  const maxKeepNum = Number(maxKeepPref) || 30
  /** 按时间升序排列供横向时间轴滑块使用 */
  const timelineSnaps = useMemo(() => [...snaps].sort((a, b) => a.createdAt - b.createdAt), [snaps])
  const timelineIdx = preview ? timelineSnaps.findIndex(s => s.id === preview.id) : -1
  useEffect(() => {
    let alive = true
    setSnapshotsLoading(true)
    setSnapshotsReadFailed(false)
    void db.getSnapshots(chapterId).then(items => {
      if (alive && db.getCurrentProjectId() === projectId) { setSnaps(items); setSnapshotsLoading(false) }
    }).catch(() => {
      if (alive) { setSnapshotsReadFailed(true); setRestoreError('版本列表读取失败，请关闭后重试。'); setSnapshotsLoading(false) }
    })
    return () => { alive = false }
  }, [chapterId, projectId])

  const fmt = (t: number) => {
    const d = new Date(t)
    return `${d.getMonth() + 1}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  }

  /** 基准正文；基准被删/换成别的章时回落到当前稿（宁可给出对比，也不要空屏） */
  const baseContent = baseId === 'current' ? current : (snaps.find(s => s.id === baseId)?.content ?? current)
  const baseSnap = baseId === 'current' ? null : (snaps.find(s => s.id === baseId) ?? null)
  const baseLabel = baseSnap ? fmt(baseSnap.createdAt) : '当前稿'

  // 差异只在选中版本 / 基准 / 当前正文变化时重算（长篇对比是一次 LCS，别每帧算）
  const diff = useMemo(() => (preview ? diffLines(baseContent, preview.content) : []), [preview, baseContent])
  const stats = useMemo(() => diffStats(diff), [diff])

  const doRestore = async () => {
    if (!preview || restoring) return
    setRestoring(true)
    setRestoreError('')
    try {
      const r = await onRestore(preview.id, preview.content)
      if (r.ok) {
        showToast(r.message || '已恢复', 'success')
        onClose()
      } else {
        // 留档失败 / 落库失败 / 版本已被淘汰：正文保持原样，这里如实说明
        setRestoreError(r.message)
        // 版本池可能已变（失败原因之一是版本不存在），重读一次列表；重读失败不再覆盖上面的原因
        try {
          const next = await db.getSnapshots(chapterId)
          setSnaps(next)
          if (preview && !next.some(s => s.id === preview.id)) setPreview(null)
        } catch { /* 列表刷新失败不影响已显示的失败原因 */ }
      }
    } finally {
      setRestoring(false)
    }
  }

  const doCreateSnapshot = async () => {
    if (createBusy.current || snapshotsLoading || snapshotsReadFailed || !snapshotLabel.trim()) return
    createBusy.current = true
    setCreatingSnapshot(true)
    setRestoreError('')
    try {
      const created = await createNamedChapterSnapshot(projectId, chapterId, current, snapshotLabel, snapshotNote)
      const next = await db.getSnapshots(chapterId)
      if (db.getCurrentProjectId() !== projectId) return
      setSnaps(next)
      setPreview(next.find(item => item.id === created.id) ?? null)
      setSnapshotLabel('')
      setSnapshotNote('')
      showToast('命名快照已保存', 'success')
    } catch (error) {
      setRestoreError(`快照未能确认：${error instanceof Error ? error.message : String(error)}。可能已创建，请重新打开列表核对。`)
    } finally { createBusy.current = false; setCreatingSnapshot(false) }
  }

  return (
    <ToolModal title={`时光机 · 本章版本历史（每章保留最近 ${maxKeepNum} 版）`} icon={<History size={16} />} onClose={onClose} wide>
      <div className="mb-3 space-y-2 rounded-lg border border-ink-700 p-3">
        <div className="flex flex-wrap items-center gap-3 pb-2 border-b border-ink-700/60 text-11 text-ink-300">
          <label className="flex items-center gap-1.5">
            每章上限
            <select
              aria-label="每章快照上限"
              value={maxKeepPref}
              onChange={e => setMaxKeepPref(e.target.value as (typeof SNAPSHOT_MAX_OPTIONS)[number])}
              className="rounded border border-ink-700 bg-ink-900 px-1.5 py-0.5 text-11 text-ink-100"
            >
              {SNAPSHOT_MAX_OPTIONS.map(v => <option key={v} value={v}>{v} 版</option>)}
            </select>
          </label>
          <label className="flex items-center gap-1.5">
            字数变化留档
            <select
              aria-label="字数变化自动快照阈值"
              value={charDeltaPref}
              onChange={e => setCharDeltaPref(e.target.value as (typeof SNAPSHOT_DELTA_OPTIONS)[number])}
              className="rounded border border-ink-700 bg-ink-900 px-1.5 py-0.5 text-11 text-ink-100"
            >
              <option value="0">仅按 5 分钟</option>
              <option value="200">每变 200 字</option>
              <option value="500">每变 500 字</option>
              <option value="1000">每变 1000 字</option>
            </select>
          </label>
          <span className="text-10 text-ink-500">调低上限不会立即批量删除既有快照，仅在下次留档时逐次裁剪最旧自动版。</span>
        </div>
        <label className="block text-11 text-ink-300">命名当前稿
          <input aria-label="快照名称" maxLength={40} disabled={creatingSnapshot} value={snapshotLabel} onChange={e => setSnapshotLabel(e.target.value)} className="mt-1 w-full rounded border border-ink-700 bg-ink-900 px-2 py-1 text-12 text-ink-100" />
        </label>
        <label className="block text-11 text-ink-300">备注（可选）
          <textarea aria-label="快照备注" maxLength={200} disabled={creatingSnapshot} value={snapshotNote} onChange={e => setSnapshotNote(e.target.value)} rows={2} className="mt-1 w-full rounded border border-ink-700 bg-ink-900 px-2 py-1 text-12 text-ink-100" />
        </label>
        <Button size="sm" disabled={creatingSnapshot || restoring || snapshotsLoading || snapshotsReadFailed || !snapshotLabel.trim()} onClick={() => void doCreateSnapshot()}>{creatingSnapshot ? '保存中…' : '保存命名快照'}</Button>
        <p className="text-11 text-ink-500">命名版本占用本章 {maxKeepNum} 版额度；手动项目包包含命名版本，自动备份不包含快照。</p>
      </div>
      {restoreError && <p role="alert" className="mb-2 text-11 text-danger">{restoreError}</p>}
      {snapshotsLoading ? <p role="status" className="text-12 text-ink-400">正在读取版本历史…</p> : snapshotsReadFailed ? null : snaps.length === 0 ? (
        /* 🔴 视觉巡检（2026-10-17）：空态原来只有 `py-8`，弹窗被压到 177px 高 —— 比
           标题栏高不了多少，看着像一条报错提示而不是一个「版本历史」面板。给个最小高度 +
           居中，空态与有内容时体量接近，打开时不会觉得「点错了」。 */
        <div className="min-h-[220px] flex flex-col items-center justify-center gap-2 px-8 text-center">
          <History size={22} className="text-ink-600" />
          <div className="text-12 text-ink-500 leading-relaxed max-w-md">
            暂无历史版本 —— 写作过程中每 5 分钟或每变化 200 字自动存一版；AI 改写前也会自动留一版旧稿
          </div>
        </div>
      ) : (
        <>
        <p className="mb-2 text-11 text-ink-500 leading-relaxed">
          对比基准「当前稿」＝编辑器里正在显示的内容（<b className="text-ink-400">包含尚未落库的草稿</b>）；
          恢复前会自动把这份内容存成一版「恢复前留档」，所以点错了也能找回。
        </p>
        {timelineSnaps.length >= 2 && (
          <div className="mb-3 rounded-lg border border-ink-700/70 bg-ink-900/50 px-3 py-2">
            <div className="flex items-center justify-between text-10 text-ink-400 mb-1">
              <span>时间轴：{fmt(timelineSnaps[0].createdAt)}</span>
              <span className="text-amber tabular-nums">
                {timelineIdx >= 0
                  ? `${fmt(timelineSnaps[timelineIdx].createdAt)} · ${SNAP_SOURCE_LABEL[db.snapshotSourceOf(timelineSnaps[timelineIdx])]} · ${timelineSnaps[timelineIdx].wordCount} 字`
                  : `拖动滑块回看（共 ${timelineSnaps.length} 版）`}
              </span>
              <span>{fmt(timelineSnaps[timelineSnaps.length - 1].createdAt)}</span>
            </div>
            <input
              type="range"
              aria-label="版本时间轴"
              min={0}
              max={timelineSnaps.length - 1}
              value={timelineIdx >= 0 ? timelineIdx : timelineSnaps.length - 1}
              onChange={e => {
                const idx = Number(e.target.value)
                const target = timelineSnaps[idx]
                if (target) { setPreview(target); setRestoreError('') }
              }}
              className="w-full accent-amber cursor-pointer"
            />
          </div>
        )}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div className="space-y-1.5">
            {snaps.map(s => {
              const src = db.snapshotSourceOf(s)
              const isAI = db.isAISnapshot(s)
              return (
                <Button variant="bare"
                  key={s.id}
                  onClick={() => { setPreview(s); setRestoreError('') }}
                  className={`w-full flex items-center gap-2 px-3 py-2.5 rounded-lg border text-left transition-colors ${preview?.id === s.id ? 'border-amber/40 bg-amber/15' : 'border-ink-700 bg-ink-800 hover:border-ink-600'}`}
                >
                  <span className="text-12 text-ink-200 shrink-0">{fmt(s.createdAt)}</span>
                  {s.label && <span className="text-11 text-ink-200 truncate" title={s.label}>{s.label}</span>}
                  <span className={`shrink-0 px-1.5 py-px rounded text-11 ${isAI ? 'bg-amber/15 text-amber' : 'bg-ink-700/60 text-ink-400'}`}>
                    {SNAP_SOURCE_LABEL[src]}
                  </span>
                  <span className="ml-auto text-11 text-ink-500 shrink-0">{s.wordCount} 字</span>
                </Button>
              )
            })}
          </div>
          <div className="bg-ink-800 border border-ink-700 rounded-lg p-3 flex flex-col">
            {preview ? (
              <>
                <div className="flex items-center gap-2 mb-2">
                  <span className="text-11 text-ink-400">{fmt(preview.createdAt)} · {preview.wordCount} 字</span>
                  <div className="ml-auto flex gap-1">
                    <Button variant="toggle" selected={tab === 'content'} size="xs" onClick={() => setTab('content')}>内容</Button>
                    <Button variant="toggle" selected={tab === 'diff'} size="xs" onClick={() => setTab('diff')}>对比</Button>
                  </div>
                </div>
                {preview.note && <p className="mb-2 whitespace-pre-wrap break-words text-11 text-ink-300">备注：{preview.note}</p>}
                {/* 对比基准可选（A3 遗留补全）：默认当前稿；换成另一版就能比"这两次改动之间动了什么" */}
                {tab === 'diff' && (
                  <div className="flex items-center gap-1.5 mb-1.5">
                    <span className="text-11 text-ink-500 shrink-0">对比基准</span>
                    <select
                      value={baseId}
                      onChange={e => setBaseId(e.target.value)}
                      className="flex-1 min-w-0 bg-ink-900 border border-ink-700 rounded px-1.5 py-0.5 text-11 text-ink-200 outline-none focus:border-amber/40"
                    >
                      <option value="current">当前稿</option>
                      {snaps.filter(s => s.id !== preview.id).map(s => (
                        <option key={s.id} value={s.id}>
                          {fmt(s.createdAt)} · {SNAP_SOURCE_LABEL[db.snapshotSourceOf(s)]}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
                {tab === 'content' ? (
                  <pre className="flex-1 overflow-y-auto text-12 text-ink-200 whitespace-pre-wrap font-serif max-h-64">{preview.content.slice(0, 2000)}{preview.content.length > 2000 ? '…' : ''}</pre>
                ) : (
                  <div className="flex-1 overflow-y-auto max-h-64 font-serif text-12 leading-relaxed">
                    <div className="mb-1.5 text-11 text-ink-500">
                      {baseLabel} → {fmt(preview.createdAt)}：新增 {stats.added} 行 · 删除 {stats.deleted} 行
                      {stats.added === 0 && stats.deleted === 0
                        ? ' —— 两版完全一致'
                        : '（配色口径：新增＝绿 / 删除＝红，与行情涨跌红绿无关）'}
                    </div>
                    {diff.map((l, i) => (
                      <div
                        key={i}
                        className={`whitespace-pre-wrap px-1.5 rounded ${
                          l.kind === 'add' ? 'bg-success/10 text-success'
                            : l.kind === 'del' ? 'bg-danger/10 text-danger/80'
                              : 'text-ink-400'
                        }`}
                      >
                        <span className="select-none text-ink-600 mr-1">{l.kind === 'add' ? '+' : l.kind === 'del' ? '−' : ' '}</span>
                        {l.text || '\u00a0'}
                      </div>
                    ))}
                  </div>
                )}
                <Button variant="primary" onClick={() => void doRestore()} disabled={restoring || creatingSnapshot} className="mt-3 transition-colors">
                  {restoring ? '恢复中（先留档，再写入）…' : '恢复到此版本（当前内容会先自动留档）'}
                </Button>
                <p className="mt-1.5 text-11 text-ink-500 leading-relaxed">
                  只恢复本章正文：不会恢复卷/章结构、设定或大纲，也不等于把整部作品回退到那个时间点。
                  {restoring ? '恢复完成前请不要重复点击。' : ''}
                </p>
              </>
            ) : (
              <div className="flex-1 flex items-center justify-center text-12 text-ink-600">点击左侧版本查看内容或对比</div>
            )}
          </div>
        </div>
        </>
      )}
    </ToolModal>
  )
}

// ============ 回收站 ============
export function TrashBin({ onChanged, onClose }: { onChanged: () => void; onClose: () => void }) {
  const [items, setItems] = useState<db.TrashItem[]>([])
  const [volumes, setVolumes] = useState<Volume[]>([])
  const [busy, setBusy] = useState(false)
  const ownerPidRef = useRef(db.getCurrentProjectId())
  useEffect(() => {
    let alive = true
    const pid = ownerPidRef.current
    void Promise.all([db.listTrash(), db.getAllVolumes()]).then(([t, v]) => {
      if (!alive || db.getCurrentProjectId() !== pid) return
      setItems(t)
      setVolumes(v)
    })
    return () => { alive = false }
  }, [])
  const assertSameProject = () => {
    if (db.getCurrentProjectId() !== ownerPidRef.current) {
      throw new Error('项目已切换，请重新打开回收站')
    }
  }
  const fmt = (t: number) => new Date(t).toLocaleDateString()
  const trashIds = items.map(t => t.id)
  const sel = useBatchSelection({ ownerKey: 'trash-bin', allIds: trashIds, visibleIds: trashIds })

  const restore = async (id: string) => {
    if (busy) return
    setBusy(true)
    try {
      assertSameProject()
      const restored = await db.restoreFromTrash(id)
      if (!restored) {
        setItems(await db.listTrash())
        showToast('该章节已不存在或不属于当前项目', 'info')
        return
      }
      setItems(await db.listTrash())
      const nextVols = await db.getAllVolumes()
      if (nextVols.length !== volumes.length) {
        setVolumes(nextVols)
        window.dispatchEvent(new Event('yfe:volumes-changed'))
      }
      onChanged()
      showToast('已恢复章节', 'success')
    } catch (e) {
      showToast(`恢复失败：${e instanceof Error ? e.message : String(e)}`, 'error')
    } finally {
      setBusy(false)
    }
  }
  const purge = async (id: string) => {
    if (busy) return
    if (!await confirmDialog({ title: '彻底删除', message: '彻底删除后无法恢复，确认？', danger: true })) return
    setBusy(true)
    try {
      assertSameProject()
      await db.purgeTrashItem(id)
      setItems(await db.listTrash())
      showToast('已彻底删除', 'success')
    } catch (e) {
      showToast(`删除失败：${e instanceof Error ? e.message : String(e)}`, 'error')
    } finally {
      setBusy(false)
    }
  }
  const batchRestore = async () => {
    if (busy || sel.selectedCount === 0) return
    const targets = items.filter(t => sel.selectedIds.has(t.id))
    setBusy(true)
    let ok = 0, fail = 0
    try {
      assertSameProject()
      for (const t of targets) {
        try {
          if (db.getCurrentProjectId() !== ownerPidRef.current) { fail++; continue }
          const r = await db.restoreFromTrash(t.id)
          if (r) ok++
          else fail++
        } catch { fail++ }
      }
      setItems(await db.listTrash())
      const nextVols = await db.getAllVolumes()
      if (nextVols.length !== volumes.length) {
        setVolumes(nextVols)
        window.dispatchEvent(new Event('yfe:volumes-changed'))
      }
      sel.clear()
      onChanged()
      if (fail) showToast(`已恢复 ${ok} 章，${fail} 章失败或已不存在`, 'error')
      else showToast(`已恢复 ${ok} 章`, 'success')
    } catch (e) {
      showToast(`恢复失败：${e instanceof Error ? e.message : String(e)}`, 'error')
    } finally { setBusy(false) }
  }
  const batchPurge = async () => {
    if (busy || sel.selectedCount === 0) return
    const targets = items.filter(t => sel.selectedIds.has(t.id))
    if (!await confirmDialog({ title: '批量彻底删除', message: `确定彻底删除选中的 ${targets.length} 个章节？不可恢复！`, confirmText: `删除 ${targets.length} 章`, danger: true })) return
    setBusy(true)
    let ok = 0, fail = 0
    try {
      assertSameProject()
      for (const t of targets) {
        try {
          if (db.getCurrentProjectId() !== ownerPidRef.current) { fail++; continue }
          await db.purgeTrashItem(t.id)
          ok++
        } catch { fail++ }
      }
      setItems(await db.listTrash())
      sel.clear()
      if (fail) showToast(`已彻底删除 ${ok} 章，${fail} 章失败`, 'error')
      else showToast(`已彻底删除 ${ok} 章`, 'success')
    } catch (e) {
      showToast(`删除失败：${e instanceof Error ? e.message : String(e)}`, 'error')
    } finally { setBusy(false) }
  }

  return (
    <ToolModal title={`回收站（${items.length}）`} icon={<Trash2 size={16} />} onClose={onClose}>
      {items.length === 0 ? (
        <div className="py-8 text-center text-12 text-ink-500">回收站是空的——删除的章节会先放到这里，随时可恢复</div>
      ) : (
        <>
          <BatchActionBar
            selectedCount={sel.selectedCount}
            visibleCount={sel.visibleCount}
            allVisibleSelected={sel.allVisibleSelected}
            onSelectAll={sel.selectAllVisible}
            onClear={sel.clear}
            unit="章"
            className="mb-3"
          >
            <Button variant="secondary" size="sm" disabled={busy} onClick={() => void batchRestore()} className="flex items-center gap-1">
              <RotateCcw size={12} /> 批量恢复
            </Button>
            <BatchDangerButton label={`彻底删除 (${sel.selectedCount})`} busy={busy} onClick={() => void batchPurge()} />
          </BatchActionBar>
          <div className="space-y-1.5">
            {items.map(t => {
              const checked = sel.selectedIds.has(t.id)
              return (
              <div
                key={t.id}
                role="button"
                tabIndex={0}
                aria-pressed={checked}
                onClick={e => sel.toggle(t.id, e.shiftKey)}
                onKeyDown={e => {
                  if (e.target !== e.currentTarget || e.nativeEvent.isComposing) return
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault()
                    sel.toggle(t.id, e.shiftKey)
                  }
                }}
                className={`flex items-center gap-2.5 px-3 py-2.5 border rounded-lg cursor-pointer transition-colors ${checked ? 'bg-amber/10 border-amber/40' : 'bg-ink-800 border-ink-700 hover:border-ink-600'}`}
              >
                <BatchCheckbox checked={checked} onToggle={shift => sel.toggle(t.id, shift)} label={`选择「${t.title}」`} />
                <div className="flex-1 min-w-0">
                  <div className="text-12 text-ink-100 truncate">{t.title}</div>
                  <div className="text-11 text-ink-500">
                    {t.wordCount} 字 · {fmt(t.deletedAt)}删除
                    {!volumes.some(v => v.id === t.volumeId) && <span className="text-amber ml-1">（原卷已删，恢复后放入「已恢复章节」卷）</span>}
                  </div>
                </div>
                <Button variant="bare" disabled={busy} onClick={e => { e.stopPropagation(); void restore(t.id) }} className="px-2.5 py-1 bg-success/10 text-success border border-success/25 rounded-md text-11 hover:bg-success/20 transition-colors disabled:opacity-50">恢复</Button>
                <Button variant="bare" disabled={busy} onClick={e => { e.stopPropagation(); void purge(t.id) }} className="px-2.5 py-1 bg-danger/10 text-danger border border-danger/25 rounded-md text-11 hover:bg-danger/20 transition-colors disabled:opacity-50">彻底删除</Button>
              </div>
              )
            })}
          </div>
          {items.length > 1 && (
            <div className="mt-4 flex items-center justify-between">
              <button type="button" onClick={sel.allVisibleSelected ? sel.clear : sel.selectAllVisible} className="text-11 text-ink-400 hover:text-amber transition-colors">
                {sel.allVisibleSelected ? '取消全选' : `全选全部 (${items.length})`}
              </button>
              <Button variant="bare" disabled={busy}
                onClick={async () => {
                  if (busy) return
                  if (!await confirmDialog({ title: '清空回收站', message: `彻底清空 ${items.length} 个章节？不可恢复！`, danger: true })) return
                  setBusy(true)
                  try {
                    await db.emptyTrash()
                    setItems([])
                    sel.clear()
                    showToast('回收站已清空', 'success')
                  } catch (e) {
                    showToast(`清空失败：${e instanceof Error ? e.message : String(e)}`, 'error')
                  } finally {
                    setBusy(false)
                  }
                }}
                className="px-3 py-1.5 text-11 text-ink-400 hover:text-danger transition-colors disabled:opacity-50"
              >清空回收站</Button>
            </div>
          )}
        </>
      )}
    </ToolModal>
  )
}

// ============ 小黑屋（强制锁定专注写作） ============
export function FocusLock({ chapter, initialContent, onSave, onExit }: {
  chapter: Chapter
  initialContent: string
  onSave: (content: string) => void
  onExit: () => void
}) {
  const [text, setText] = useState(initialContent)
  const [mode, setMode] = useState<'none' | 'words' | 'minutes'>('none')
  const [goalWords, setGoalWords] = useState(1000)
  const [goalMinutes, setGoalMinutes] = useState(45)
  const [startCount, setStartCount] = useState(0)
  const [elapsed, setElapsed] = useState(0)
  const [showPwd, setShowPwd] = useState(false)
  const timerRef = useRef<ReturnType<typeof setInterval> | undefined>(undefined)

  useEffect(() => () => clearInterval(timerRef.current), [])

  const start = (m: 'words' | 'minutes') => {
    setMode(m)
    setStartCount(countWords(text))
    const t0 = Date.now()
    setElapsed(0)
    clearInterval(timerRef.current)
    timerRef.current = setInterval(() => setElapsed(Math.floor((Date.now() - t0) / 1000)), 1000)
  }

  const written = Math.max(0, countWords(text) - startCount)
  const goalMet =
    mode === 'none' ? true :
    mode === 'words' ? written >= goalWords :
    elapsed >= goalMinutes * 60

  const tryExit = async (force = false) => {
    if (goalMet || force) {
      if (!goalMet && !await confirmDialog({ title: '放弃退出', message: '目标未达成，确定放弃退出小黑屋？' })) return
      clearInterval(timerRef.current)
      onSave(text)
      onExit()
    } else {
      setShowPwd(true)
    }
  }

  const progress = mode === 'words'
    ? Math.min(100, (written / goalWords) * 100)
    : mode === 'minutes'
      ? Math.min(100, (elapsed / (goalMinutes * 60)) * 100)
      : 100

  if (mode === 'none') {
    return (
      <div className="fixed inset-0 bg-ink-950 flex items-center justify-center" style={{ zIndex: Z.modal }}>
        <div className="w-[440px] bg-ink-850 border border-ink-700 rounded-2xl p-8 text-center"
style={{ maxWidth: foldVh('90vw') }}>
          <div className="w-14 h-14 mx-auto rounded-full bg-amber/15 border border-amber/30 flex items-center justify-center mb-4">
            <Lock size={22} className="text-amber" />
          </div>
          <h2 className="text-17 font-bold text-ink-50 mb-1">小黑屋 · 强制码字</h2>
          <p className="text-12 text-ink-400 mb-6">设定目标后进入全屏锁定，不达成不轻易退出（防拖延）</p>
          <div className="space-y-3">
            <div className="flex items-center gap-2">
              <NumberField value={goalWords} min={100} max={200000} step={500} onChange={v => setGoalWords(v ?? 1000)}
                title="目标字数：100 ~ 200000（超出范围会调回最近的边界）" className="!py-2 text-13 w-32" />
              <Button variant="primary" onClick={() => start('words')} className="flex-1 py-2.5 rounded-lg text-13 transition-colors">按字数锁定</Button>
            </div>
            <div className="flex items-center gap-2">
              <NumberField value={goalMinutes} min={5} max={1440} step={5} onChange={v => setGoalMinutes(v ?? 30)}
                title="目标时长（分钟）：5 ~ 1440（超出范围会调回最近的边界）" className="!py-2 text-13 w-32" />
              <Button variant="bare" onClick={() => start('minutes')} className="flex-1 py-2.5 bg-info/15 text-info border border-info/30 rounded-lg text-13 hover:bg-info/25 transition-colors">按时长锁定</Button>
            </div>
            <Button variant="bare" onClick={() => tryExit()} className="w-full py-2 text-12 text-ink-500 hover:text-ink-300 transition-colors">不设目标，直接退出</Button>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="fixed inset-0 bg-ink-950 flex flex-col" style={{ zIndex: Z.modal }}>
      {/* 顶部进度条 */}
      <div className="h-1 bg-ink-800 shrink-0">
        <div className={`h-full transition-[width,background-color] duration-500 ${goalMet ? 'bg-emerald-400' : 'bg-amber'}`} style={{ width: `${progress}%` }} />
      </div>
      <div className="flex items-center gap-4 px-8 h-14 border-b border-ink-700 shrink-0">
        <span className="text-12 text-ink-300 font-semibold truncate">{chapter.title}</span>
        <span className="text-12 text-ink-500">小黑屋中</span>
        <span className="ml-auto text-13 font-bold text-amber">
          {mode === 'words' ? `+${written} / ${goalWords} 字` : `${Math.floor(elapsed / 60)}:${String(elapsed % 60).padStart(2, '0')} / ${goalMinutes}:00`}
        </span>
        {goalMet ? (
          <span className="text-11 text-success">目标达成 ✓</span>
        ) : (
          <span className="text-11 text-ink-500">未达成前退出需确认</span>
        )}
        <Button variant="secondary" onClick={() => tryExit()} className="flex items-center gap-1 px-3 py-1.5 border-ink-700 rounded-lg text-12 hover:border-amber/40 hover:text-amber transition-colors">
          {goalMet ? '保存并退出' : <><Eye size={12} /> 退出</>}
        </Button>
      </div>
      {/* 编辑区 */}
      <textarea
        value={text}
        onChange={e => setText(e.target.value)}
        className="flex-1 w-full max-w-4xl mx-auto px-8 py-10 bg-transparent outline-none resize-none text-16 leading-9 text-ink-100 font-serif"
        placeholder="专注写作，别碰手机…"
        autoFocus
        spellCheck={false}
      />
      {/* 退出确认遮罩（统一 Modal：修复原 z-[60] 与父层冲突、缺 max-w 小屏溢出） */}
      <BaseModal
        open={showPwd}
        onClose={() => setShowPwd(false)}
        width={360}
        hideHeader
        ariaLabel="退出专注写作确认"
        footer={
          <div className="flex gap-2">
            <Button variant="primary" onClick={() => setShowPwd(false)} className="flex-1 py-2.5 rounded-lg text-13 transition-colors">继续写</Button>
            <Button variant="secondary" onClick={() => { setShowPwd(false); tryExit(true) }} className="flex-1 py-2.5 text-ink-400 border-ink-700 rounded-lg text-13 hover:text-ink-200 transition-colors flex items-center justify-center gap-1">
              <EyeOff size={12} /> 放弃目标
            </Button>
          </div>
        }
      >
        <div className="text-14 font-bold text-ink-50 mb-2">目标还没完成哦</div>
        <div className="text-12 text-ink-400">
          {mode === 'words' ? `还差 ${Math.max(0, goalWords - written)} 字` : `还剩 ${Math.max(0, goalMinutes * 60 - elapsed)} 秒`}
        </div>
      </BaseModal>
    </div>
  )
}
