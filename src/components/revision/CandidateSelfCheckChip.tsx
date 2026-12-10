/**
 * 候选卡片上的「本地零额度初检」胶囊条（3.9.0 · Stage 3B / C2）。
 *
 * 只读展示：统计套话词 / 敏感词 / 常见错别字，折叠查看具体词条。
 * 不发送任何内容、不调用模型、不阻断作者应用或放弃候选。
 */
import { useMemo, useState } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'
import { inspectCandidateText } from '@/lib/revision/candidateSelfCheck'

export default function CandidateSelfCheckChip({ text }: { text: string }) {
  const [open, setOpen] = useState(false)
  const result = useMemo(() => inspectCandidateText(text), [text])
  const tellCount = result.hardCount + result.softCount
  const tips: string[] = []
  if (tellCount > 0) tips.push(`疑似套话 ${tellCount} 处`)
  if (result.sensitiveCount > 0) tips.push(`敏感词 ${result.sensitiveCount} 处`)
  if (result.typoCount > 0) tips.push(`常见错字 ${result.typoCount} 处`)
  const summary = tips.length ? `本地初检提示：${tips.join(' / ')}` : '本地初检：未见套话 / 敏感词 / 常见错字'

  return (
    <div className="mt-1.5 text-11">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(value => !value)}
        className={`inline-flex max-w-full items-center gap-1 rounded-md border px-2 py-0.5 text-left ${tips.length
          ? 'border-amber/30 bg-amber/5 text-amber'
          : 'border-ink-700/60 bg-ink-800/40 text-ink-400'}`}
      >
        {open ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
        <span className="truncate">{summary}</span>
      </button>
      <span className="ml-2 text-10 text-ink-500">仅提示，不影响应用或放弃；本地离线统计，不发送任何内容。</span>
      {open && (
        <div className="mt-1 space-y-1 rounded-md border border-ink-700/60 bg-ink-950/60 px-2 py-1.5 text-10 text-ink-400">
          {result.topWords.length > 0 && (
            <div>
              <span className="text-ink-500">套话高频：</span>
              {result.topWords.map(word => `${word.word}×${word.count}`).join('、')}
            </div>
          )}
          {result.hardHits.length > 0 && (
            <div className="[overflow-wrap:anywhere]">
              <span className="text-ink-500">命中词：</span>
              {result.hardHits.slice(0, 8).map(hit => `${hit.word}×${hit.count}`).join('、')}
              {result.hardHits.length > 8 ? ` 等 ${result.hardHits.length} 个` : ''}
            </div>
          )}
          {result.sensitive.length > 0 && (
            <div className="[overflow-wrap:anywhere]">
              <span className="text-ink-500">敏感词：</span>
              {result.sensitive.slice(0, 8).map(hit => `${hit.word}×${hit.count}`).join('、')}
            </div>
          )}
          {result.typos.length > 0 && (
            <div className="[overflow-wrap:anywhere]">
              <span className="text-ink-500">常见错字：</span>
              {result.typos.slice(0, 8).map(hit => `${hit.word}→${hit.suggest}×${hit.count}`).join('、')}
            </div>
          )}
          {result.clean && <div>未发现套话、敏感词或常见错别字。</div>}
          {result.truncated && <div className="text-ink-500">候选较长，仅检查前 6 万字。</div>}
        </div>
      )}
    </div>
  )
}
