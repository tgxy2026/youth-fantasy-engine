/**
 * 大纲页 · 结构模板节拍对照条（3.8.4 · C1/F5 从 OutlineSheet 拆出）。
 *
 * 只读：把所选结构模板的节拍按全书章数折算成章号范围，并高亮当前编辑章所在拍。
 * 模板选择跟随创意写作 / 全书结构配比（单一来源），这里不提供切换。
 */
import { useMemo } from 'react'
import type { CardRecord } from '@/lib/types'
import HelpPopover from '@/components/common/HelpPopover'
import { getStoryTemplate } from '@/lib/outline/storyStructures'
import { chapterNoFromName } from '@/lib/outline/chapterNo'

export default function OutlineStructureBar({
  isVolume,
  structureId,
  records,
  draft,
}: {
  isVolume: boolean
  structureId: string
  records: CardRecord[]
  draft: CardRecord | null
}) {
  const structureTpl = !isVolume ? getStoryTemplate(structureId) : null
  const chapterNos = useMemo(() => records.map(r => chapterNoFromName(r.name)), [records])

  const beatRanges = useMemo(() => {
    if (!structureTpl || records.length === 0) return null
    // 全书尺度：细纲卡数与最大手填章号取大（作者可能跳着排章号）
    const maxNo = chapterNos.reduce((s, n) => Math.max(s, n), 0)
    const m = Math.max(records.length, maxNo, 1)
    // 与归属公式互逆的反推：章 N 的位置 = ((N−0.5)/M)×100 ∈ [from,to)
    //  ⟺ N ≥ from·M/100 + 0.5 且 N < to·M/100 + 0.5
    const ranges = structureTpl.beats.map(b => ({
      name: b.name,
      brief: b.brief,
      from: Math.max(1, Math.ceil((b.from * m) / 100 + 0.5)),
      to: Math.min(m, Math.ceil((b.to * m) / 100 + 0.5) - 1),
    }))
    return { m, ranges }
  }, [structureTpl, records.length, chapterNos])

  const activeBeatIdx = useMemo(() => {
    if (!beatRanges || !draft) return -1
    const no = chapterNoFromName(draft.name)
    if (!no) return -1
    const pos = ((no - 0.5) / beatRanges.m) * 100
    const tplBeats = structureTpl?.beats ?? []
    return tplBeats.findIndex(b => pos >= b.from && pos < b.to)
  }, [beatRanges, draft, structureTpl])

  if (isVolume || !beatRanges || !structureTpl) return null
  return (
    <div data-outline-structure className="mb-3 shrink-0 flex flex-wrap items-center gap-1.5 rounded-lg border border-ink-700/75 yfe-surface-2 px-3 py-2 ws-surface">
      <span className="text-10 text-ink-500 shrink-0">结构对照 · {structureTpl.name}</span>
      {/* 🔴 问号紧跟功能名（红线）：必须排在标签之后、chips 之前，否则被 flex-wrap 的 chips 挤到行尾 */}
      <HelpPopover title="结构对照 · 怎么用" width="22rem">
        {'只读参考条：把所选结构模板的节拍按全书章数折算成章号范围，'
          + '写细纲时可以对着看「这一章落在故事的哪一拍」——当前编辑章所在的拍会高亮。\n\n'
          + '· 模板在「创意写作」面板或检查工具「全书结构配比」里选择，这里跟随同一份选择、不单独存；\n'
          + '· 折算依据是细纲卡数（以及手填章节号里的最大值），选「不使用结构模板」时本条不显示；\n'
          + '· 分卷大纲页不显示——模板是全书章数口径，对卷数折算没有参考意义。'}
      </HelpPopover>
      {beatRanges.ranges.map((r, i) => (
        <span
          key={r.name}
          className={`px-2 py-0.5 rounded-md border text-11 ${
            i === activeBeatIdx
              ? 'bg-amber/15 border-amber/40 text-amber'
              : 'bg-ink-800 border-ink-700 text-ink-300'
          }`}
          title={`${r.name}：${r.brief}`}
        >
          {r.name} {r.to >= r.from ? (r.to > r.from ? `${r.from}-${r.to}` : `${r.from}`) : '—'} 章
        </span>
      ))}
    </div>
  )
}
