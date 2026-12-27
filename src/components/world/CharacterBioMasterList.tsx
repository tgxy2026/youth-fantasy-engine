/**
 * 小传左栏角色分组列表（从 `CharacterBioPage.tsx` 拆出的，2026-11-28 · 3.8.0 拆分收尾）。
 *
 * 按「主要 / 次要 / NPC」分组，组头可折叠；每行显示节点数、正文状态与两个行内动作
 * （查看提及 / 删除小传）。选中与删除都交给页面处理，本组件不碰存储。
 */
import { ChevronDown, ChevronRight, Search, Trash2, UserRound } from 'lucide-react'
import type { CardRecord } from '@/lib/types'
import type { CharacterBiography } from '@/lib/settings/charBiography'
import { readAliases } from '@/lib/settings/aliases'
import { Button } from '@/components/common/Button'

type Args = {
  title: string
  list: CardRecord[]
  activeId: string | null
  bios: Record<string, CharacterBiography>
  /** 当前角色的小传正文是否有未保存改动（显示小黄点） */
  proseDirty: boolean
  /** 搜索中不作折叠 */
  searching: boolean
  collapsed: Set<string>
  onToggleTier: (title: string) => void
  onSelect: (id: string) => void
  onMention: (info: { id: string; name: string; aliases: string[] }) => void
  onDelete: (card: CardRecord) => void
}

export default function CharacterBioMasterList({
  title, list, activeId, bios, proseDirty, searching, collapsed,
  onToggleTier, onSelect, onMention, onDelete,
}: Args) {
  if (list.length === 0) return null
  const isCollapsed = !searching && collapsed.has(title)
  return (
    <div className="space-y-1.5">
      <button
        type="button"
        onClick={() => onToggleTier(title)}
        aria-expanded={!isCollapsed}
        className="w-full flex items-center gap-1 px-1 py-0.5 text-11 font-medium text-ink-400 hover:text-ink-100 transition-colors text-left"
      >
        {isCollapsed ? <ChevronRight size={12} className="shrink-0" /> : <ChevronDown size={12} className="shrink-0" />}
        <span>{title}</span>
        <span className="text-10 text-ink-500 ws-num">（{list.length}）</span>
      </button>
      {!isCollapsed && list.map(c => {
        const isActive = c.id === activeId
        const bio = bios[c.id]
        const nodeCount = bio?.nodes.length ?? 0
        const hasProse = !!bio?.prose.trim()
        return (
          <div
            key={c.id}
            onClick={() => onSelect(c.id)}
            title={c.name}
            className={`group cursor-pointer rounded-lg border px-3 py-2.5 transition-[border-color,background-color] duration-150 ${
              isActive
                ? 'bg-amber/12 border-amber/30 text-amber ws-control'
                : 'bg-ink-850/90 border-ink-700/75 text-ink-300 hover:border-ink-600 hover:bg-ink-800/60'
            }`}
          >
            <div className="flex items-center gap-2">
              <Button
                variant="bare"
                className="min-w-0 flex-1 !justify-start"
                onClick={e => { e.stopPropagation(); onSelect(c.id) }}
                aria-pressed={isActive}
                aria-label={`选择角色：${c.name}`}
              >
                <UserRound size={13} className="shrink-0" />
                <span className="text-13 font-medium truncate">{c.name}</span>
              </Button>
              {isActive && proseDirty && <span className="w-1.5 h-1.5 rounded-full bg-amber shrink-0" />}
              <Button
                variant="bare"
                iconOnly
                size="xs"
                title={`查看「${c.name}」在正文中的提及`}
                onClick={e => {
                  e.stopPropagation()
                  onMention({ id: c.id, name: c.name, aliases: readAliases(c.tabId, c.data) })
                }}
                className="opacity-40 group-hover:opacity-100 text-ink-500 hover:text-amber transition-[opacity,color] duration-150"
              >
                <Search size={12} />
              </Button>
              <Button
                variant="icon-danger"
                iconOnly
                size="xs"
                title={`删除「${c.name}」的角色小传`}
                onClick={e => { e.stopPropagation(); onDelete(c) }}
                className="opacity-40 group-hover:opacity-100 transition-[opacity,color] duration-150"
              >
                <Trash2 size={12} />
              </Button>
            </div>
            <div className="text-10 text-ink-500 mt-0.5 truncate ws-num">
              {nodeCount} 个节点 · {hasProse ? '已有正文' : '待写正文'}
            </div>
          </div>
        )
      })}
    </div>
  )
}
