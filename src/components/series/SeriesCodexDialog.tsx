/**
 * M1｜系列宇宙共享库管理弹窗（懒加载，零首屏开销）
 * 文案严格对齐 4.1.4 Step 1 定稿字典。
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { Download, Link2, Layers, Unlink, Upload } from 'lucide-react'
import type { Project } from '@/lib/types'
import { Modal } from '@/components/dialogs/Modal'
import { Button } from '@/components/common/Button'
import { showToast } from '@/components/dialogs/dialogs'
import {
  SERIES_CODEX_TABS,
  SERIES_CODEX_TAB_LABELS,
  countSeriesSnapshotItems,
  parseSeriesPack,
  type SeriesCodexSnapshot,
} from '@/lib/series/seriesCodex'
import {
  bindProjectToMasterProject,
  bindProjectToSeriesPack,
  exportProjectAsSeriesPack,
  loadSeriesMasterSnapshot,
  unlinkProjectSeries,
} from '@/lib/series/seriesCodexStore'

interface Props {
  project: Project
  allProjects: Project[]
  onClose: () => void
  onChanged: () => void | Promise<void>
}

export default function SeriesCodexDialog({ project, allProjects, onClose, onChanged }: Props) {
  const [busy, setBusy] = useState(false)
  const [snapshot, setSnapshot] = useState<SeriesCodexSnapshot | null>(null)
  const [selectedMasterId, setSelectedMasterId] = useState('')
  const [unlinkOpen, setUnlinkOpen] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)

  const link = project.series
  const candidates = useMemo(
    () => allProjects.filter(p => p.id !== project.id && p.collection?.kind !== 'essay'),
    [allProjects, project.id],
  )

  useEffect(() => {
    let alive = true
    void loadSeriesMasterSnapshot(project.id).then(res => {
      if (alive) setSnapshot(res?.snapshot ?? null)
    })
    return () => { alive = false }
  }, [project.id, link?.linkedAt])

  const counts = useMemo(() => {
    const out: Record<string, number> = {}
    for (const tabId of SERIES_CODEX_TABS) {
      if (tabId === 'worldbase' || tabId === 'power') {
        out[tabId] = Object.keys(snapshot?.forms[tabId] ?? {}).filter(k => !k.startsWith('__') && snapshot?.forms[tabId]?.[k]?.trim()).length
      } else {
        out[tabId] = (snapshot?.tables[tabId] ?? []).length
      }
    }
    return out
  }, [snapshot])

  const totalItems = snapshot ? countSeriesSnapshotItems(snapshot) : 0

  const handleBindProject = async () => {
    const master = candidates.find(p => p.id === selectedMasterId)
    if (!master) return
    setBusy(true)
    try {
      await bindProjectToMasterProject(project.id, master)
      showToast(`已绑定系列母库「${master.name}」`, 'success')
      await onChanged()
      onClose()
    } catch (e) {
      showToast(e instanceof Error ? e.message : '绑定失败', 'error')
    } finally {
      setBusy(false)
    }
  }

  const handleImportPack = async (file: File) => {
    setBusy(true)
    try {
      const text = await file.text()
      const parsed = parseSeriesPack(text)
      if (!parsed.ok) { showToast(parsed.error, 'error'); return }
      await bindProjectToSeriesPack(project.id, parsed.pack)
      showToast(`已导入并绑定系列母库「${parsed.pack.seriesName}」（${parsed.pack.count} 条设定）`, 'success')
      await onChanged()
      onClose()
    } catch (e) {
      showToast(e instanceof Error ? e.message : '导入系列母库包失败', 'error')
    } finally {
      setBusy(false)
    }
  }

  const handleExportPack = async () => {
    setBusy(true)
    try {
      const pack = await exportProjectAsSeriesPack(project.id, project.name)
      const blob = new Blob([JSON.stringify(pack, null, 2)], { type: 'application/json;charset=utf-8' })
      const { downloadBlob } = await import('@/lib/storage/zip')
      downloadBlob(`${project.name}-系列母库.series.json`, blob)
      showToast(`已导出系列母库包（${pack.count} 条设定）`, 'success')
    } catch (e) {
      showToast(e instanceof Error ? e.message : '导出系列母库包失败', 'error')
    } finally {
      setBusy(false)
    }
  }

  const handleUnlink = async (mode: 'snapshot' | 'unlink-only') => {
    setBusy(true)
    try {
      const r = await unlinkProjectSeries(project.id, mode)
      showToast(
        mode === 'snapshot'
          ? `已解除绑定并将 ${r.materializedCount} 条继承设定快照化落入本书`
          : '已解除系列母库绑定，本书独有及已覆写设定保持不变',
        'success',
      )
      setUnlinkOpen(false)
      await onChanged()
      onClose()
    } catch (e) {
      showToast(e instanceof Error ? e.message : '解除绑定失败', 'error')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal open onClose={onClose} title={`系列母库 · ${project.name}`} width="lg">
      <div className="space-y-4">
        <div className="rounded-lg border border-ink-700 bg-ink-900/60 p-3.5 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-13 font-medium text-ink-100">
              <Layers size={14} className="text-amber" />
              <span>当前状态</span>
            </div>
            {link ? (
              <span
                className="px-2 py-0.5 rounded-full text-11 border border-amber/35 bg-amber/12 text-amber"
                title={`继承自系列母库「${link.seriesName}」；在本书修改将自动转为本书覆写，不影响母库。`}
              >
                系列母库 · {link.seriesName}
              </span>
            ) : (
              <span className="text-11 text-ink-500">未绑定</span>
            )}
          </div>
          {!link ? (
            <p className="text-12 text-ink-400 leading-relaxed">
              当前项目尚未绑定系列母库。写续作、前传或同世界观合集时，可绑定一份母库只读共享设定。
            </p>
          ) : (
            <div className="space-y-2">
              <p className="text-11 text-ink-400">
                只读挂载 7 类设定（共 {totalItems} 条）：AI 上下文自动回退母库，本书修改自动写时复制为「本书覆写」，绝不反向污染母库。
              </p>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
                {SERIES_CODEX_TABS.map(tabId => (
                  <div key={tabId} className="rounded-md border border-ink-700/70 bg-ink-850/70 px-2.5 py-1.5 flex items-center justify-between text-11">
                    <span className="text-ink-300">{SERIES_CODEX_TAB_LABELS[tabId]}</span>
                    <span className="text-amber font-medium ws-num">{counts[tabId] ?? 0}</span>
                  </div>
                ))}
              </div>
              {!unlinkOpen ? (
                <div className="pt-1">
                  <Button variant="secondary" size="xs" onClick={() => setUnlinkOpen(true)} disabled={busy}>
                    <Unlink size={12} /> 解除系列母库绑定
                  </Button>
                </div>
              ) : (
                <div className="rounded-lg border border-amber/35 bg-amber/8 p-3 space-y-2">
                  <div className="text-12 font-medium text-amber">解除系列母库绑定</div>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      variant="primary"
                      size="xs"
                      disabled={busy}
                      title="将当前可见的母库条目复制进本书作为普通设定，之后完全独立。"
                      onClick={() => void handleUnlink('snapshot')}
                    >
                      快照化保留（推荐）
                    </Button>
                    <Button
                      variant="secondary"
                      size="xs"
                      disabled={busy}
                      title="移除未覆写的继承条目，仅保留本书独有及已覆写条目。"
                      onClick={() => void handleUnlink('unlink-only')}
                    >
                      仅断链（保留已覆写）
                    </Button>
                    <Button variant="bare" size="xs" onClick={() => setUnlinkOpen(false)} disabled={busy}>
                      取消
                    </Button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        <div className="rounded-lg border border-ink-700 bg-ink-900/40 p-3.5 space-y-2.5">
          <div className="text-12 font-medium text-ink-200 flex items-center gap-1.5">
            <Link2 size={13} className="text-amber" /> 绑定本机项目作为系列母库
          </div>
          {candidates.length === 0 ? (
            <p className="text-11 text-ink-500">当前本机没有其他可挂载的设定项目，可先导入外部系列母库包。</p>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={selectedMasterId}
                onChange={e => setSelectedMasterId(e.target.value)}
                className="flex-1 min-w-[12rem] h-8 px-2.5 rounded-lg bg-ink-850 border border-ink-700 text-12 text-ink-100"
              >
                <option value="">选择作为母库的作品…</option>
                {candidates.map(p => (
                  <option key={p.id} value={p.id}>{p.name}（{p.genre || '未分类'}）</option>
                ))}
              </select>
              <Button variant="primary" size="sm" disabled={!selectedMasterId || busy} onClick={() => void handleBindProject()}>
                绑定为母库
              </Button>
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-ink-700/70">
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="secondary" size="sm" disabled={busy} onClick={() => void handleExportPack()}>
              <Download size={13} /> 导出本书为系列母库包
            </Button>
            <Button variant="secondary" size="sm" disabled={busy} onClick={() => fileRef.current?.click()}>
              <Upload size={13} /> 导入系列母库包并绑定
            </Button>
            <input
              ref={fileRef}
              type="file"
              accept="application/json,.json"
              className="hidden"
              onChange={e => {
                const f = e.target.files?.[0]
                if (f) void handleImportPack(f)
                e.target.value = ''
              }}
            />
          </div>
          <Button variant="secondary" size="sm" onClick={onClose}>关闭</Button>
        </div>
      </div>
    </Modal>
  )
}
