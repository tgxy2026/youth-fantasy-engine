/**
 * 重要节点卡片（从 `CharacterBioPage.tsx` 拆出的，2026-11-28 · 3.8.0 拆分收尾）。
 *
 * 纯展示：节点信息 + 上移 / 下移 / 原文 / 编辑 / 删除。所有动作由页面注入，
 * 卡片本身不读写库（与「只搬不改」的拆分口径一致）。
 */
import { ArrowDown, ArrowUp, BookOpen, Pencil, Trash2 } from 'lucide-react'
import { Button } from '@/components/common/Button'
import { SOURCE_LABEL } from '@/lib/settings/charBioText'
import type { BioEventNode } from '@/lib/settings/charBiography'

type Args = {
  node: BioEventNode
  /** 在前传分组内的序号（仅前传需要上移 / 下移） */
  idx: number
  totalInGroup: number
  displayTag: string
  onNavigateChapter?: (chapterId: string) => void
  onEdit: () => void
  onDelete: () => void
  onReorder: (dir: -1 | 1) => void
}

export default function CharacterBioNodeCard({
  node, idx, totalInGroup, displayTag, onNavigateChapter, onEdit, onDelete, onReorder,
}: Args) {
  return (
    <div className="rounded-lg border border-ink-700/75 border-l-2 border-l-amber/50 yfe-surface-3 p-3 space-y-1.5 ws-control">
      <div className="flex items-start justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5 min-w-0">
          <span className="px-1.5 py-px rounded-md text-10 font-medium bg-amber/15 text-amber border border-amber/25 ws-num">
            {node.phase === 'prequel' ? '开篇前' : `第 ${node.chapterNo} 章`}
          </span>
          <span className="px-1.5 py-px rounded text-10 bg-ink-800 border border-ink-700 text-ink-300">{displayTag}</span>
          {node.storyTime && <span className="text-10 text-ink-500">{node.storyTime}</span>}
          <span className="text-13 font-medium text-ink-100">{node.title}</span>
        </div>
        <div className="flex items-center gap-0.5 shrink-0">
          {node.phase === 'prequel' && (
            <>
              <Button variant="bare" iconOnly size="xs" disabled={idx === 0} onClick={() => onReorder(-1)} title="上移">
                <ArrowUp size={12} />
              </Button>
              <Button variant="bare" iconOnly size="xs" disabled={idx === totalInGroup - 1} onClick={() => onReorder(1)} title="下移">
                <ArrowDown size={12} />
              </Button>
            </>
          )}
          {node.chapterId && (
            <Button variant="bare" size="xs" onClick={() => onNavigateChapter?.(node.chapterId!)} title="跳转到对应章节正文">
              <BookOpen size={11} /> 原文
            </Button>
          )}
          <Button variant="bare" iconOnly size="xs" onClick={onEdit} title="编辑节点">
            <Pencil size={12} />
          </Button>
          <Button variant="icon-danger" iconOnly size="xs" onClick={onDelete} title="删除节点">
            <Trash2 size={12} />
          </Button>
        </div>
      </div>
      {node.summary && <p className="text-12 text-ink-300 leading-relaxed whitespace-pre-wrap">{node.summary}</p>}
      <div className="flex flex-wrap items-center justify-between gap-2 text-10 text-ink-500">
        {node.evidence ? <span className="border-l-2 border-ink-700 pl-1.5">「{node.evidence}」</span> : <span />}
        <span>来源：{SOURCE_LABEL[node.source]}</span>
      </div>
    </div>
  )
}
