/**
 * M3｜纯本地「角色对白声纹对比」面板（懒加载，零网络请求、零打分评判）
 * 文案严格对齐 4.1.4 Step 1 定稿与 tests/manuscriptCheck.test.ts 红线。
 */
import { useCallback, useState } from 'react'
import { Loader2, MessageSquareQuote } from 'lucide-react'
import * as db from '@/lib/db'
import { flattenAll } from '@/lib/outline/chapterSeq'
import { readAliases } from '@/lib/settings/aliases'
import { Button } from '@/components/common/Button'
import Panel from '@/components/common/Panel'
import {
  analyzeDialogueVoiceprint,
  type VoiceprintReport,
  type VoiceprintSpeakerInput,
} from '@/lib/audit/dialogueVoiceprint'

type ScopeMode = 'recent5' | 'recent15' | 'all'

const SCOPE_LABELS: Record<ScopeMode, string> = {
  recent5: '最近 5 章',
  recent15: '最近 15 章',
  all: '全书章节',
}

export default function DialogueVoiceprintPanel() {
  const [scope, setScope] = useState<ScopeMode>('recent15')
  const [busy, setBusy] = useState(false)
  const [report, setReport] = useState<VoiceprintReport | null>(null)
  const [scopeLabel, setScopeLabel] = useState('')

  const runAnalysis = useCallback(async (targetScope: ScopeMode) => {
    setBusy(true)
    try {
      const [vols, chs, mainCards, secCards, npcCards] = await Promise.all([
        db.getAllVolumes(),
        db.getAllChapters(),
        db.getCardRecords('char-main'),
        db.getCardRecords('char-secondary'),
        db.getCardRecords('char-npc'),
      ])
      const ordered = flattenAll(vols, chs)
      const picked = targetScope === 'recent5'
        ? ordered.slice(-5)
        : targetScope === 'recent15'
          ? ordered.slice(-15)
          : ordered
      const speakers: VoiceprintSpeakerInput[] = [
        ...mainCards.map(c => ({ id: c.id, name: c.name, aliases: readAliases('char-main', c.data) })),
        ...secCards.map(c => ({ id: c.id, name: c.name, aliases: readAliases('char-secondary', c.data) })),
        ...npcCards.map(c => ({ id: c.id, name: c.name, aliases: readAliases('char-npc', c.data) })),
      ]
      const res = analyzeDialogueVoiceprint(
        picked.map(c => ({ title: c.title, content: c.content || '' })),
        speakers,
        { minQuotes: 10 },
      )
      setReport(res)
      setScopeLabel(`${SCOPE_LABELS[targetScope]}（${picked.length} 章）`)
    } finally {
      setBusy(false)
    }
  }, [])

  return (
    <Panel className="p-4 space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1 space-y-0.5">
          <h2 className="text-14 font-semibold text-ink-100 flex items-center gap-1.5">
            <MessageSquareQuote size={15} className="text-amber shrink-0" />
            <span>角色对白声纹对比（纯本地统计）</span>
          </h2>
          <p className="text-11 text-ink-400 leading-relaxed">
            只统计可唯一归属到角色的引号内台词分布，不发送正文、不做评判打分；帮你一眼看出几位主要角色的说话习惯有没有拉开区分度。
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
          {(['recent5', 'recent15', 'all'] as const).map(m => (
            <Button
              key={m}
              variant="toggle"
              size="xs"
              selected={scope === m}
              onClick={() => setScope(m)}
            >
              {SCOPE_LABELS[m]}
            </Button>
          ))}
          <Button variant="primary" size="xs" disabled={busy} onClick={() => void runAnalysis(scope)}>
            {busy ? <Loader2 size={12} className="animate-spin" /> : null}
            {busy ? '统计中…' : '开始统计'}
          </Button>
        </div>
      </div>

      {report && (
        <div className="space-y-3">
          <div className="rounded-lg border border-ink-700/70 bg-ink-900/50 px-3 py-1.5 text-11 text-ink-300 ws-num">
            统计范围：{scopeLabel} · 已归属 {report.assignedQuotes} 句 · 未归属 {report.unassignedQuotes} 句（无主语或同段多人行自动跳过）
          </div>

          {report.totalQuotes === 0 ? (
            <div className="text-center text-12 text-ink-500 py-6">
              选定范围内未检测到引号内对白。
            </div>
          ) : report.rows.length < 2 ? (
            <div className="text-center text-12 text-ink-500 py-6">
              需要至少 2 位角色各有 ≥ 10 句可归属对白，才能生成横向对比。
            </div>
          ) : (
            <div className="overflow-x-auto rounded-lg border border-ink-700/70">
              <table className="w-full text-left text-12">
                <thead className="bg-ink-800/80 text-11 text-ink-400 border-b border-ink-700/70">
                  <tr>
                    <th className="px-3 py-2 font-medium">角色（句数）</th>
                    <th className="px-3 py-2 font-medium">平均句长</th>
                    <th className="px-3 py-2 font-medium">标点习惯（/千字）</th>
                    <th className="px-3 py-2 font-medium">高频 2–3 字词组（Top 5）</th>
                    <th className="px-3 py-2 font-medium">与他人的高频词重合</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-ink-700/50">
                  {report.rows.map(row => (
                    <tr key={row.id} className="hover:bg-ink-800/40">
                      <td className="px-3 py-2 font-medium text-ink-100 whitespace-nowrap">
                        {row.name} <span className="text-11 text-ink-500 ws-num">（{row.quoteCount} 句）</span>
                      </td>
                      <td className="px-3 py-2 text-ink-200 ws-num whitespace-nowrap">{row.avgChars} 字</td>
                      <td className="px-3 py-2 text-ink-300 ws-num whitespace-nowrap">
                        ？{row.punctPerK.question} · ！{row.punctPerK.exclamation} · …{row.punctPerK.ellipsis}
                      </td>
                      <td className="px-3 py-2 text-ink-200">
                        {row.topPhrases.length > 0
                          ? row.topPhrases.map(p => `${p.phrase}(${p.count})`).join('、')
                          : <span className="text-ink-500">暂无重复词组</span>}
                      </td>
                      <td className="px-3 py-2 text-ink-300">
                        {row.overlaps.length > 0 ? (
                          <div className="flex flex-wrap gap-1.5">
                            {row.overlaps.slice(0, 3).map(ov => (
                              <span
                                key={ov.otherId}
                                className="px-1.5 py-0.5 rounded border border-ink-700 bg-ink-900/60 text-11"
                                title={`重合词组：${ov.sharedPhrases.join('、')}`}
                              >
                                与 {ov.otherName} 重合 {ov.sharedPhrases.length} 项
                              </span>
                            ))}
                          </div>
                        ) : (
                          <span className="text-ink-500">无重合</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <p className="text-11 text-ink-500">
            提示：重合度偏高未必是问题（例如同门师兄弟或刻意呼应）；是否拉开口吻差异由作者自行决定。
          </p>
        </div>
      )}
    </Panel>
  )
}
