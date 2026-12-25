/**
 * 侧栏「当前篇目」选择器（4.1.0 · 短篇小说合集）。
 *
 * 当前篇目是界面态（本机 uiPrefs）：设定页 / 检索 / 编辑器新建条目都以它为归属。
 * 切篇目会广播 `yfe:active-piece-changed`，App 将新 id 写进 visCtx → 已挂载页面重载。
 * 🔴 普通项目与散文·诗歌合集不渲染（散文没有设定，不需要篇目作用域概念）。
 */
import { useEffect, useState } from 'react'
import UnassignedSettingsDialog from '@/components/collection/UnassignedSettingsDialog'
import { Button } from '@/components/common/Button'
import * as db from '@/lib/db'
import type { Volume } from '@/lib/types'
import { realVolumes } from '@/lib/outline/freeVolume'
import { writeActivePieceId } from '@/lib/collection/activePiece'
import type { VisCtx } from '@/lib/schema'

export default function CollectionPieceSwitcher({ ctx }: { ctx: VisCtx }) {
  const kind = ctx.collection
  const projectId = db.getCurrentProjectId()
  const [volumes, setVolumes] = useState<Volume[]>([])
  const [loaded, setLoaded] = useState(false)
  const [unassignedOpen, setUnassignedOpen] = useState(false)
  const activePieceId = (ctx.collectionPieceId ?? '').trim()

  useEffect(() => {
    if (kind !== 'short-story' || !projectId) { setVolumes([]); setLoaded(false); return }
    let alive = true
    setLoaded(false)
    const load = () => {
      void db.getAllVolumes().then(vs => {
        if (!alive) return
        setVolumes(realVolumes(vs))
        setLoaded(true)
      }).catch(() => { if (alive) { setVolumes([]); setLoaded(true) } })
    }
    load()
    const onVolumes = () => load()
    window.addEventListener('yfe:volumes-changed', onVolumes)
    return () => { alive = false; window.removeEventListener('yfe:volumes-changed', onVolumes) }
  }, [kind, projectId])

  // 当前篇目失效（被删 / 首次进入）时落到第一篇，不保留空作用域（须等卷列表读完再判定，避免误清）
  useEffect(() => {
    if (kind !== 'short-story' || !projectId || !loaded) return
    const stale = !!activePieceId && !volumes.some(v => v.id === activePieceId)
    if (volumes.length > 0 && (!activePieceId || stale)) {
      writeActivePieceId(projectId, volumes[0].id)
    } else if (volumes.length === 0 && activePieceId) {
      writeActivePieceId(projectId, '')
    }
  }, [kind, projectId, loaded, volumes, activePieceId])

  if (kind !== 'short-story') return null

  const onChange = (id: string) => {
    if (!projectId) return
    writeActivePieceId(projectId, id)
  }

  return (
    <div className="px-3 py-2 border-b border-ink-700/60 shrink-0" data-collection-piece-switcher>
      <label htmlFor="collection-piece-select" className="text-10 text-ink-500 mb-1 block">当前篇目（设定与 AI 仅作用于本篇）</label>
      {volumes.length === 0 ? (
        <p className="text-11 text-ink-400 leading-snug">还没有篇目：请先到「正文编辑」新建一个篇目。</p>
      ) : (
        <select
          id="collection-piece-select"
          value={volumes.some(v => v.id === activePieceId) ? activePieceId : ''}
          onChange={e => onChange(e.target.value)}
          className="w-full h-7 rounded-md border border-ink-700/70 bg-ink-850/75 text-11 text-ink-100 px-2 outline-none focus:border-amber/60"
          title="切换当前篇目：角色、世界观、设定检索与 AI 上下文只使用当前篇目的数据"
        >
          {!volumes.some(v => v.id === activePieceId) && <option value="">请选择篇目…</option>}
          {volumes.map((v, i) => (
            <option key={v.id} value={v.id}>{i + 1}. {v.title || '未命名篇目'}</option>
          ))}
        </select>
      )}
      <div className="mt-1.5 flex items-center justify-between gap-2">
        <span className="text-10 leading-snug text-ink-600">设定、检索与 AI 只读当前篇目</span>
        <Button
          variant="bare"
          size="xs"
          className="!px-1.5 !h-5 shrink-0 text-ink-400 hover:text-amber"
          onClick={() => setUnassignedOpen(true)}
          title="查看并处理不属于任何现存篇目的设定（改绑或删除）"
        >
          未归属设定…
        </Button>
      </div>
      <UnassignedSettingsDialog open={unassignedOpen} projectId={projectId} onClose={() => setUnassignedOpen(false)} />
    </div>
  )
}
