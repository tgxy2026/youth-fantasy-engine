// ============ 自由对话 · 左栏树与会话行 ============
//
// 3.8.4 · 第 15 批 C5/F5：自 `useTavernFreeModel.tsx` 抽出（只搬不改）。
import { useMemo, type ReactNode } from 'react'
import { agoText } from '@/lib/tavern/status'
import { storyDisplayName } from '@/lib/tavern/story'
import { type FreeSessionIndexItem, type TavernStoryIndexItem, sessionStoryId } from '@/lib/tavern/types'

export function useTavernFreeSidebar({
  sessions, stories, chars, q, nameOf, session, openSession,
}: {
  sessions: FreeSessionIndexItem[]
  stories: TavernStoryIndexItem[]
  chars: { id: string; name?: string }[]
  q: string
  nameOf: (id: string) => string
  session: { id: string } | null
  openSession: (id: string) => void | Promise<void>
}) {
  /**
   * 左栏树：故事（父）→ 对话（子）。过滤词同时作用于故事名与对话（标题 / 在场角色）。
   *
   * 「未归属」抽屉必留：会话的归属是**推**出来的（自己存的 storyId，或按在场角色反推），
   * 故事被删、卡被删之后就会推不出来 —— 那些对话必须有地方安身，
   * 否则它们会从列表里凭空消失，而作者只会以为「对话丢了」。
   */
  const tree = useMemo(() => {
    const kw = q.trim().toLowerCase()
    const hit = (s: FreeSessionIndexItem) =>
      !kw || `${s.title} ${s.charIds.map(nameOf).join(' ')}`.toLowerCase().includes(kw)
    const kept = sessions.filter(hit)
    const groups = stories
      .map(st => ({ id: st.id, name: storyDisplayName(st), rows: kept.filter(s => sessionStoryId(s, chars) === st.id) }))
      // 过滤时把空组隐掉（否则搜一个词会剩一排空标题）；不过滤时保留，让作者看见结构
      .filter(g => !kw || g.rows.length > 0)
    const orphan = kept.filter(s => {
      const sid = sessionStoryId(s, chars)
      return !sid || !stories.some(st => st.id === sid)
    })
    return { groups, orphan, total: kept.length }
  }, [sessions, stories, chars, q, nameOf])

  /** 一场对话在左栏树里的样子（故事分组与「未归属」两处共用，抽出来免得走样） */
  const renderSessionRow = (s: FreeSessionIndexItem): ReactNode => {
    const active = session?.id === s.id
    const names = s.charIds.map(nameOf).filter(Boolean).join('、') || '（角色已删除）'
    return (
      <button
        key={s.id}
        type="button"
        onClick={() => void openSession(s.id)}
        className={`w-full rounded-md border px-2 py-1.5 text-left transition-colors ${
          active ? 'border-amber/40 bg-amber/15' : 'border-transparent hover:bg-ink-800/60'
        }`}
      >
        <div className={`truncate text-12 ${active ? 'text-amber' : 'text-ink-100'}`}>{s.title}</div>
        <div className="mt-0.5 flex items-center justify-between gap-2">
          <span className="truncate text-10 text-ink-500">{names}</span>
          <span className="shrink-0 text-10 text-ink-600">{agoText(s.lastActiveAt)}</span>
        </div>
      </button>
    )
  }

  return { tree, renderSessionRow }
}
