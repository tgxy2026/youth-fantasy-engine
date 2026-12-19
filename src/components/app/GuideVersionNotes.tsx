import { useState } from 'react'
import { ChevronLeft, ChevronRight, Sparkles } from 'lucide-react'
import CollapsibleSection from '@/components/common/CollapsibleSection'
import { Button } from '@/components/common/Button'
import HelpPopover from '@/components/common/HelpPopover'
import { ALL_VERSION_NOTES } from '@/lib/help/articles/version-index'

export interface LegacyVersionTip {
  title: string
  body: string
}

export interface LegacyVersionEntry {
  id: string
  version: string
  title: string
  summary: string
  tips: LegacyVersionTip[]
}

type UnifiedNote =
  | {
      kind: 'article'
      id: string
      version: string
      title: string
      summary: string
      sections: { id: string; heading: string; body: string[] }[]
    }
  | {
      kind: 'legacy'
      id: string
      version: string
      title: string
      summary: string
      tips: LegacyVersionTip[]
    }

/**
 * 使用指南 · 统一版本更新说明（F-03 收口）：
 * 合并 19 条 ALL_VERSION_NOTES + 4 条历史静态版本（3.6.1/3.6.0/3.4.0/3.2.0），
 * 默认整体折叠，展开后通过下拉或上/下一版仅渲染当前选中的 1 个版本。
 */
export default function GuideVersionNotes({ legacy }: { legacy: LegacyVersionEntry[] }) {
  const allNotes: UnifiedNote[] = [
    ...[...ALL_VERSION_NOTES].reverse().map(art => ({
      kind: 'article' as const,
      id: art.id,
      version: `v${art.verifiedAgainst}`,
      title: art.title,
      summary: art.summary,
      sections: art.sections,
    })),
    ...legacy.map(item => ({
      kind: 'legacy' as const,
      id: item.id,
      version: item.version,
      title: item.title,
      summary: item.summary,
      tips: item.tips,
    })),
  ]

  const [selectedId, setSelectedId] = useState(allNotes[0]?.id ?? '')
  const idx = Math.max(0, allNotes.findIndex(n => n.id === selectedId))
  const cur = allNotes[idx]
  if (!cur) return null

  const goPrev = () => { if (idx > 0) setSelectedId(allNotes[idx - 1].id) }
  const goNext = () => { if (idx < allNotes.length - 1) setSelectedId(allNotes[idx + 1].id) }

  return (
    <CollapsibleSection
      prefKey="guide-version-notes-open"
      defaultOpen={false}
      title="版本更新说明"
      icon={<Sparkles size={14} />}
      badge={
        <span className="text-10 px-1.5 py-0.5 rounded bg-amber/15 text-amber border border-amber/30 ws-num">
          共 {allNotes.length} 版 · 最新 {allNotes[0].version}
        </span>
      }
      summary="按版本选择查看，不占用首页篇幅"
      className="mb-4"
    >
      <div className="flex flex-wrap items-center gap-2 mb-4 pb-3 border-b border-ink-700/60">
        <label className="flex items-center gap-1.5 text-11 text-ink-300">
          <span>选择版本</span>
          <select
            aria-label="选择版本更新说明"
            value={cur.id}
            onChange={e => setSelectedId(e.target.value)}
            className="h-7 max-w-[18rem] rounded-lg border border-ink-700 bg-ink-900 px-2 text-11 text-ink-100 outline-none focus:border-amber/40"
          >
            {allNotes.map(n => (
              <option key={n.id} value={n.id}>{n.version} · {n.title}</option>
            ))}
          </select>
        </label>
        <div className="flex items-center gap-1.5 ml-auto">
          <Button size="xs" variant="secondary" disabled={idx <= 0} onClick={goPrev}>
            <ChevronLeft size={12} /> 较新版
          </Button>
          <span className="text-10 text-ink-500 ws-num px-1">{idx + 1} / {allNotes.length}</span>
          <Button size="xs" variant="secondary" disabled={idx >= allNotes.length - 1} onClick={goNext}>
            较旧版 <ChevronRight size={12} />
          </Button>
        </div>
      </div>

      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-13 font-semibold text-ink-100">{cur.title}</h3>
          <span className="text-10 px-1.5 py-0.5 rounded bg-amber/15 text-amber border border-amber/30 ws-num">
            {cur.version}
          </span>
          {cur.kind === 'legacy' && (
            <HelpPopover title="这个版本改了什么" width="22rem">
              {cur.summary}
            </HelpPopover>
          )}
        </div>
        {cur.kind === 'article' ? (
          <>
            <p className="text-12 text-ink-300 leading-relaxed">{cur.summary}</p>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {cur.sections.map(sec => (
                <div key={sec.id} className="rounded-lg bg-ink-800/60 border border-ink-700/60 px-4 py-3 space-y-1.5">
                  <div className="text-12 font-semibold text-amber/90">{sec.heading}</div>
                  {sec.body.map((p, pIdx) => (
                    <p key={pIdx} className="text-11 text-ink-300 leading-relaxed">{p}</p>
                  ))}
                </div>
              ))}
            </div>
          </>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 2xl:grid-cols-3 gap-3">
            {cur.tips.map(tip => (
              <div key={tip.title} className="rounded-lg bg-ink-800/60 border border-ink-700/60 px-4 py-3">
                <div className="text-12 font-semibold text-amber/90">{tip.title}</div>
                <div className="text-11 text-ink-300 leading-relaxed mt-1">{tip.body}</div>
              </div>
            ))}
          </div>
        )}
      </div>
    </CollapsibleSection>
  )
}
