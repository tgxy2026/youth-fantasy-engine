// ============ 章节树 · 卷组头与「移入卷组」简洁菜单 · 4.1.6 ============
import { useState } from 'react'
import {
  Check, ChevronDown, ChevronRight, FolderInput, FolderPlus, GripVertical, Layers, Unlink,
} from 'lucide-react'
import { Button } from '@/components/common/Button'
import { Z } from '@/lib/app/zLayer'
import { foldVh } from '@/lib/settings/theme'
import type { Volume, VolumeGroup } from '@/lib/types'
import { validGroupIdOfVolume } from '@/lib/outline/volumeGroups'

interface GroupHeaderProps {
  group: VolumeGroup
  volCount: number
  chCount: number
  wordCount: number
  open: boolean
  isOver: boolean
  overPos?: 'before' | 'after'
  onToggle: () => void
  onRename: () => void
  onAddVolume: () => void
  onDissolve: () => void
  onDragStart: () => void
  onDragEnd: () => void
  onDragOver: (pos: 'before' | 'after') => void
  onDrop: () => void
  dragKind: null | 'vol' | 'ch' | 'group'
}

export function VolumeGroupHeader({
  group, volCount, chCount, wordCount, open, isOver, overPos,
  onToggle, onRename, onAddVolume, onDissolve,
  onDragStart, onDragEnd, onDragOver, onDrop, dragKind,
}: GroupHeaderProps) {
  const dropHighlight = isOver
    ? (dragKind === 'vol'
      ? 'ring-1 ring-amber/70 bg-amber/10'
      : overPos === 'before'
        ? 'shadow-[inset_0_2px_0_0_rgb(var(--amber)/0.75)] bg-amber/5'
        : 'shadow-[inset_0_-2px_0_0_rgb(var(--amber)/0.75)] bg-amber/5')
    : ''
  return (
    <div
      data-volume-group-id={group.id}
      className={`group flex items-center gap-1 px-2 py-1.5 rounded-md border border-ink-700/60 bg-ink-800/45 hover:bg-ink-800 transition-colors ${dropHighlight}`}
      onDragOver={e => {
        if (dragKind !== 'group' && dragKind !== 'vol') return
        e.preventDefault()
        const rect = e.currentTarget.getBoundingClientRect()
        const pos: 'before' | 'after' = e.clientY < rect.top + rect.height / 2 ? 'before' : 'after'
        onDragOver(pos)
      }}
      onDrop={e => { e.preventDefault(); onDrop() }}
    >
      <span
        draggable
        onDragStart={e => {
          e.stopPropagation()
          e.dataTransfer.effectAllowed = 'move'
          e.dataTransfer.setData('text/plain', group.id)
          onDragStart()
        }}
        onDragEnd={onDragEnd}
        className="opacity-40 group-hover:opacity-100 cursor-grab active:cursor-grabbing text-ink-500 hover:text-amber transition-opacity shrink-0"
        title="拖动调整卷组顺序"
      >
        <GripVertical size={12} />
      </span>
      <Button
        variant="icon-muted"
        size="xs"
        title={open ? '收起本卷组' : '展开本卷组'}
        aria-label={open ? '收起本卷组' : '展开本卷组'}
        onClick={onToggle}
      >
        {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
      </Button>
      <Layers size={11} className="text-amber/90 shrink-0" />
      <span
        onClick={onRename}
        className="text-12 font-semibold cursor-pointer text-amber/95 hover:text-amber transition-colors flex-1 min-w-0 truncate"
        title={`点击改卷组名：${group.title}`}
      >
        {group.title}
      </span>
      <span
        className="shrink-0 text-10 text-ink-500 group-hover:hidden tabular-nums"
        title={`${volCount} 卷 · ${chCount} 章 · ${(wordCount / 10000).toFixed(1)} 万字`}
      >
        {volCount}卷·{chCount}章
      </span>
      <div className="hidden group-hover:flex group-focus-within:flex items-center shrink-0 gap-0.5">
        <Button
          variant="bare"
          iconOnly
          size="xs"
          onClick={onAddVolume}
          className="text-ink-400 hover:text-amber transition-colors duration-150"
          title="在此卷组内新建卷"
          aria-label="在此卷组内新建卷"
        >
          <FolderPlus size={12} />
        </Button>
        <Button
          variant="bare"
          iconOnly
          size="xs"
          onClick={onDissolve}
          className="text-ink-400 hover:text-amber transition-colors duration-150"
          title="解散卷组（保留所有分卷与章节，不会删除）"
          aria-label="解散卷组"
        >
          <Unlink size={12} />
        </Button>
      </div>
    </div>
  )
}

interface MoveMenuProps {
  vol: Volume
  groups: VolumeGroup[]
  onMoveToGroup: (volumeId: string, groupId: string | null) => void
  onCreateGroupWithVolume: (vol: Volume) => void
  onOpenChange?: (open: boolean) => void
}

/** 卷行上的简洁「移入卷组」操作按钮（照顾多卷批量整理、触控与键盘操作） */
export function VolumeGroupMoveMenu({
  vol, groups, onMoveToGroup, onCreateGroupWithVolume, onOpenChange,
}: MoveMenuProps) {
  const [open, setOpen] = useState(false)
  const setMenuOpen = (next: boolean) => { setOpen(next); onOpenChange?.(next) }
  const currentGroupId = validGroupIdOfVolume(vol, groups)

  return (
    <div className="relative shrink-0">
      <Button
        variant="bare"
        iconOnly
        size="xs"
        onClick={e => { e.stopPropagation(); setMenuOpen(!open) }}
        className={`transition-colors duration-150 ${open ? 'text-amber bg-amber/15' : 'text-ink-400 hover:text-amber'}`}
        title={currentGroupId ? '调整所属卷组' : '移入卷组'}
        aria-label={currentGroupId ? '调整所属卷组' : '移入卷组'}
        aria-haspopup="menu"
        aria-expanded={open}
      >
        <FolderInput size={12} />
      </Button>
      {open && (
        <>
          <div
            className="fixed inset-0"
            style={{ zIndex: Z.pagePanel }}
            onClick={e => { e.stopPropagation(); setMenuOpen(false) }}
            aria-hidden
          />
          <div
            className="absolute right-0 top-full mt-1 min-w-[168px] max-w-[220px] bg-ink-850 border border-ink-700 rounded-lg shadow-2xl py-1 overflow-y-auto ws-surface"
            style={{ zIndex: Z.pagePanelTop, maxHeight: foldVh('45vh') }}
            role="menu"
            onClick={e => e.stopPropagation()}
          >
            <div className="px-2.5 py-1 text-11 text-ink-500">移入卷组</div>
            {groups.length === 0 ? (
              <div className="px-2.5 py-1 text-11 text-ink-500">暂无卷组</div>
            ) : groups.map(g => {
              const active = currentGroupId === g.id
              return (
                <Button
                  key={g.id}
                  variant="bare"
                  role="menuitem"
                  onClick={() => { setMenuOpen(false); onMoveToGroup(vol.id, active ? null : g.id) }}
                  className="w-full !justify-start px-2.5 py-1 text-12 text-ink-100 hover:bg-ink-700 flex items-center gap-1.5"
                  title={active ? `点击移出「${g.title}」` : `移入「${g.title}」`}
                >
                  <span className="w-3 shrink-0 flex items-center justify-center">
                    {active ? <Check size={11} className="text-amber" /> : null}
                  </span>
                  <span className="truncate flex-1 text-left">{g.title}</span>
                </Button>
              )
            })}
            {currentGroupId && (
              <>
                <div className="my-1 mx-2 border-t border-ink-700" />
                <Button
                  variant="bare"
                  role="menuitem"
                  onClick={() => { setMenuOpen(false); onMoveToGroup(vol.id, null) }}
                  className="w-full !justify-start px-2.5 py-1 text-12 text-ink-200 hover:bg-ink-700 flex items-center gap-1.5"
                >
                  <Unlink size={11} className="text-ink-400 shrink-0" />
                  <span className="truncate">移出卷组</span>
                </Button>
              </>
            )}
            <div className="my-1 mx-2 border-t border-ink-700" />
            <Button
              variant="bare"
              role="menuitem"
              onClick={() => { setMenuOpen(false); onCreateGroupWithVolume(vol) }}
              className="w-full !justify-start px-2.5 py-1 text-12 text-amber hover:bg-ink-700 flex items-center gap-1.5"
            >
              <FolderPlus size={11} className="shrink-0" />
              <span className="truncate">新建卷组并移入…</span>
            </Button>
          </div>
        </>
      )}
    </div>
  )
}
