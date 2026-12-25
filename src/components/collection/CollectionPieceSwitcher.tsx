/**
 * 侧栏「当前篇目」切换器（4.1.0 · 短篇小说合集；4.1.0-patch 改为单行胶囊 + 下拉菜单）。
 *
 * 当前篇目是界面态（本机 uiPrefs）：设定页 / 检索 / 编辑器新建条目都以它为归属。
 * 切篇目会广播 `yfe:active-piece-changed`，App 将新 id 写进 visCtx → 已挂载页面重载。
 * 🔴 普通项目与散文·诗歌合集不渲染（散文没有设定，不需要篇目作用域概念）。
 * 🔴 没有篇目时整条不渲染（不占侧栏顶部）；只有存在未归属设定时才保留一行精简入口。
 * 🔴 「未归属设定」入口只在有未归属条目时出现（图标 + 数量角标），不再常驻大号文字按钮。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { BookMarked, ChevronDown, Inbox } from 'lucide-react'
import UnassignedSettingsDialog from '@/components/collection/UnassignedSettingsDialog'
import { Button } from '@/components/common/Button'
import * as db from '@/lib/db'
import type { Chapter, Volume } from '@/lib/types'
import { realVolumes } from '@/lib/outline/freeVolume'
import { writeActivePieceId } from '@/lib/collection/activePiece'
import { countUnassignedSettings } from '@/lib/collection/unassigned'
import { PIECE_STATUS_DOT } from '@/lib/collection/pieceProfile'
import { Z } from '@/lib/app/zLayer'
import type { VisCtx } from '@/lib/schema'

export default function CollectionPieceSwitcher({
  ctx,
  onNavigate,
}: {
  ctx: VisCtx
  onNavigate?: (tabId: string) => void
}) {
  const kind = ctx.collection
  const projectId = db.getCurrentProjectId()
  const [volumes, setVolumes] = useState<Volume[]>([])
  const [chapters, setChapters] = useState<Chapter[]>([])
  const [loaded, setLoaded] = useState(false)
  const [unassignedCount, setUnassignedCount] = useState(0)
  const [unassignedOpen, setUnassignedOpen] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement | null>(null)
  const seqRef = useRef(0)
  const activePieceId = (ctx.collectionPieceId ?? '').trim()

  const refresh = useCallback(async () => {
    const seq = ++seqRef.current
    if (kind !== 'short-story' || !projectId) {
      setVolumes([])
      setChapters([])
      setUnassignedCount(0)
      setLoaded(false)
      return
    }
    try {
      const [vs, cs, unassigned] = await Promise.all([
        db.getVolumesFor(projectId),
        db.getChaptersFor(projectId),
        countUnassignedSettings(projectId).catch(() => 0),
      ])
      if (seqRef.current !== seq) return
      setVolumes(realVolumes(vs).sort((a, b) => a.order - b.order))
      setChapters(cs)
      setUnassignedCount(unassigned)
      setLoaded(true)
    } catch {
      if (seqRef.current !== seq) return
      setVolumes([])
      setChapters([])
      setUnassignedCount(0)
      setLoaded(true)
    }
  }, [kind, projectId])

  useEffect(() => {
    setMenuOpen(false)
    void refresh()
  }, [refresh])

  useEffect(() => {
    if (kind !== 'short-story') return
    const onVolumes = () => { void refresh() }
    window.addEventListener('yfe:volumes-changed', onVolumes)
    return () => window.removeEventListener('yfe:volumes-changed', onVolumes)
  }, [kind, refresh])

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

  // 菜单打开：点外部 / Esc 收起
  useEffect(() => {
    if (!menuOpen) return
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setMenuOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [menuOpen])

  const wordsByPiece = useMemo(() => {
    const map = new Map<string, number>()
    for (const c of chapters) {
      if (!c.volumeId) continue
      map.set(c.volumeId, (map.get(c.volumeId) ?? 0) + (c.wordCount || 0))
    }
    return map
  }, [chapters])

  if (kind !== 'short-story') return null
  if (!loaded) return null
  const activeVolume = volumes.find(v => v.id === activePieceId) ?? volumes[0]
  const hasPieces = volumes.length > 0
  // 没有篇目且没有未归属设定：整块不渲染（对应新建空项目的干净侧栏）
  if (!hasPieces && unassignedCount === 0) return null

  const closeMenuAndOpenUnassigned = () => {
    setMenuOpen(false)
    setUnassignedOpen(true)
  }

  return (
    <div
      ref={rootRef}
      data-collection-piece-switcher
      className="relative px-2.5 py-1.5 border-b border-ink-700/60 shrink-0"
      onKeyDown={e => { if (e.key === 'Escape' && !e.nativeEvent.isComposing) setMenuOpen(false) }}
    >
      <div className="flex items-center gap-1.5 min-w-0">
        <BookMarked size={13} className="text-amber shrink-0" aria-hidden="true" />
        {hasPieces ? (
          <button
            type="button"
            data-collection-piece-trigger
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen(o => !o)}
            title="当前篇目：设定、检索与 AI 只读本篇（点击切换）"
            className="min-w-0 flex-1 h-6 px-1.5 rounded-md border border-ink-700/70 bg-ink-850/60 hover:border-amber/45 hover:bg-ink-800/70 focus-visible:border-amber/60 outline-none flex items-center gap-1 text-left transition-colors"
          >
            <span className="shrink-0 text-10 text-ink-500">当前篇目</span>
            <span className="min-w-0 flex-1 truncate text-11 text-ink-100">{activeVolume?.title || '选择篇目…'}</span>
            <ChevronDown
              size={11}
              aria-hidden="true"
              className={`shrink-0 text-ink-400 transition-transform ${menuOpen ? 'rotate-180' : ''}`}
            />
          </button>
        ) : (
          <span className="min-w-0 flex-1 text-11 text-ink-500 leading-snug">还没有篇目</span>
        )}
        {unassignedCount > 0 && (
          <Button
            variant="bare"
            iconOnly
            size="xs"
            onClick={() => setUnassignedOpen(true)}
            className="relative shrink-0 !h-6 !w-6 text-amber hover:bg-amber/10"
            title={`未归属设定 ${unassignedCount} 条：查看并改绑或删除`}
            aria-label={`未归属设定 ${unassignedCount} 条`}
          >
            <Inbox size={13} />
            <span
              aria-hidden="true"
              className="absolute -right-0.5 -top-0.5 min-w-[14px] h-[14px] px-0.5 rounded-full bg-amber text-ink-950 text-[9px] leading-[14px] text-center font-semibold tabular-nums"
            >
              {unassignedCount > 99 ? '99+' : unassignedCount}
            </span>
          </Button>
        )}
      </div>

      {menuOpen && hasPieces && (
        <div
          role="menu"
          aria-label="切换当前篇目"
          data-collection-piece-menu
          className="absolute left-2.5 right-2.5 top-full mt-1 rounded-lg border border-ink-700 bg-ink-900 shadow-2xl p-1 max-h-64 overflow-y-auto"
          style={{ zIndex: Z.dropdown }}
        >
          {volumes.map(v => {
            const active = v.id === (activeVolume?.id ?? '')
            const dotCls = v.pieceStatus && v.pieceStatus in PIECE_STATUS_DOT
              ? PIECE_STATUS_DOT[v.pieceStatus]
              : 'bg-ink-600'
            return (
              <button
                key={v.id}
                type="button"
                role="menuitemradio"
                aria-checked={active}
                onClick={() => {
                  if (projectId) writeActivePieceId(projectId, v.id)
                  setMenuOpen(false)
                }}
                className={`w-full flex items-center gap-1.5 rounded-md px-1.5 py-1 text-left text-11 transition-colors ${active
                  ? 'bg-amber/12 text-amber'
                  : 'text-ink-200 hover:bg-ink-800/80 hover:text-ink-50'}`}
                title={`${v.title || '未命名篇目'}${v.pieceStatus ? ` · ${v.pieceStatus}` : ''}`}
              >
                <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${dotCls}`} aria-hidden="true" />
                <span className="min-w-0 flex-1 truncate">{v.title || '未命名篇目'}</span>
                <span className="shrink-0 text-10 text-ink-500 tabular-nums">{(wordsByPiece.get(v.id) ?? 0).toLocaleString()} 字</span>
              </button>
            )
          })}
          <div className="my-1 h-px bg-ink-700/60" aria-hidden="true" />
          {unassignedCount > 0 && (
            <button
              type="button"
              role="menuitem"
              onClick={closeMenuAndOpenUnassigned}
              className="w-full rounded-md px-1.5 py-1 text-left text-11 text-amber/90 hover:bg-amber/10 hover:text-amber flex items-center gap-1.5"
            >
              <Inbox size={12} aria-hidden="true" /> 未归属设定（{unassignedCount} 条）
            </button>
          )}
          <button
            type="button"
            role="menuitem"
            onClick={() => { setMenuOpen(false); onNavigate?.('editor') }}
            className="w-full rounded-md px-1.5 py-1 text-left text-11 text-ink-300 hover:bg-ink-800/80 hover:text-ink-100 flex items-center gap-1.5"
          >
            <BookMarked size={12} aria-hidden="true" /> 在正文编辑中管理篇目
          </button>
          <p className="px-1.5 pt-1 pb-0.5 text-10 leading-snug text-ink-600">设定、检索与 AI 只读当前篇目</p>
        </div>
      )}

      <UnassignedSettingsDialog
        open={unassignedOpen}
        projectId={projectId}
        onClose={() => {
          setUnassignedOpen(false)
          void refresh()
        }}
      />
    </div>
  )
}
