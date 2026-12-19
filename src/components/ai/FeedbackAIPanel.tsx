import { useEffect, useMemo, useRef, useState } from 'react'
import AIDataSourceNote from '@/components/ai/AIDataSourceNote'
import { Sparkles, Loader2, AlertCircle, BarChart3, Copy } from 'lucide-react'
import * as db from '@/lib/db'
import { copyText } from '@/components/dialogs/dialogs'
import { resolveFeedbackChapterRefs, type FeedbackChapterRef } from '@/lib/feedback/feedbackAnchor'
import { useWritingReady } from '@/lib/agentHost/useWritingReady'
import { aiAnalyzeFeedback, type FeedbackEntry } from '@/lib/ai/aiTasks'
import { toFeedbackEntries } from '@/lib/app/viewSelectors'
import { ToolModal } from '@/components/editor/EditorModals'
import { Button } from '@/components/common/Button'

interface Props {
  /** 读者反馈表当前所有行（含未保存草稿） */
  rows: Record<string, string>[]
  onClose: () => void
  /** 跳转章正文（可选；缺省走 yfe:navigate 事件） */
  onNavigate?: (id: string, chapterId?: string) => void
}

/**
 * 读者反馈 AI 分析弹窗。
 * 把已登记的运营台账（数据 + 吐槽 + 流失点）交给 AI 做编辑视角诊断。
 * 纯增强：未配置模型时按钮禁用，本表手动填写完全不受影响。
 */
export default function FeedbackAIPanel({ rows, onClose, onNavigate }: Props) {
  // 3.5.6：读者反馈分析经 acpRegistry 走 ACP，判据合流为写作就绪
  const { ready: writingReady, blockedHint } = useWritingReady()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<{ summary: string; churnAttribution: string; suggestions: string } | null>(null)

  const entries: FeedbackEntry[] = toFeedbackEntries(rows)

  /** 章节表（按叙事序）：仅用于把「流失点章节」对到真实章节做跳转，读不到不影响分析 */
  const [chapters, setChapters] = useState<FeedbackChapterRef[]>([])
  useEffect(() => {
    let alive = true
    void Promise.all([db.getAllChapters(), db.getAllVolumes()]).then(([cs, vs]) => {
      if (!alive) return
      const vo = new Map(vs.map(v => [v.id, v.order]))
      const sorted = [...cs].sort((a, b) =>
        ((vo.get(a.volumeId) ?? 0) - (vo.get(b.volumeId) ?? 0)) || (a.order - b.order))
      setChapters(sorted.map(c => ({ id: c.id, title: c.title || '（未命名章节）' })))
    }).catch(() => { if (alive) setChapters([]) })
    return () => { alive = false }
  }, [])
  const anchors = useMemo(() => {
    const seen = new Set<string>()
    const out: FeedbackChapterRef[] = []
    for (const e of entries) {
      for (const m of resolveFeedbackChapterRefs(e.churnChapter, chapters)) {
        if (seen.has(m.chapterId)) continue
        seen.add(m.chapterId)
        out.push({ id: m.chapterId, title: m.chapterTitle })
      }
    }
    return out
  }, [entries, chapters])
  const jumpChapter = (id: string) => {
    if (onNavigate) onNavigate('editor', id)
    else window.dispatchEvent(new CustomEvent('yfe:navigate', { detail: { tabId: 'editor', chapterId: id } }))
  }
  const copySummary = () => {
    if (!result) return
    const text = [
      '读者反馈 AI 分析摘要',
      '',
      '① 总体诊断', result.summary,
      '', '② 流失归因', result.churnAttribution,
      '', '③ 应对建议', result.suggestions,
    ].join('\n')
    void copyText(text, '已复制分析摘要')
  }

  const mounted = useRef(true)
  useEffect(() => () => { mounted.current = false }, [])

  const run = async () => {
    setLoading(true)
    setError(null)
    setResult(null)
    try {
      const r = await aiAnalyzeFeedback(entries)
      if (mounted.current) setResult(r)
    } catch (e) {
      if (mounted.current) setError(e instanceof Error ? e.message : String(e))
    } finally {
      if (mounted.current) setLoading(false)
    }
  }

  return (
    <ToolModal title="读者反馈 AI 分析" icon={<BarChart3 size={16} />} onClose={onClose} wide>
      <div className="flex items-center gap-1.5 mb-3">
        <span className="flex-1 text-11 text-ink-500">
          把已登记的读者反馈 / 运营数据交给 AI，做流失归因与应对建议分析。未接入模型或 ACP 不影响本表手动填写。
        </span>
      </div>
      <AIDataSourceNote feature="feedback-ai" />

      {anchors.length > 0 && (
        <div className="mt-2 mb-2 flex flex-wrap items-center gap-1.5 text-11 text-ink-400">
          <span>流失点章节可定位：</span>
          {anchors.map(a => (
            <Button key={a.id} variant="bare" size="xs"
              className="rounded-full border border-amber/35 bg-amber/10 px-2 py-0.5 text-11 text-amber hover:bg-amber/20 transition-colors"
              title="跳到该章正文" onClick={() => jumpChapter(a.id)}>
              {a.title}
            </Button>
          ))}
        </div>
      )}

      {entries.length === 0 && !result && (
        <div className="text-12 text-ink-400 py-6 text-center">
          还没有可分析的反馈记录——先在表格里登记几行（数据周期 / 追读 / 均订 / 高频吐槽 / 流失点 / 流失原因），再来分析。
        </div>
      )}

      {entries.length > 0 && !result && (
        <Button onClick={run}
          disabled={!writingReady || loading}
          
          title={!writingReady ? blockedHint : '基于已登记的反馈记录做 AI 分析'} variant="primary" size="md" className="flex items-center">
          {loading ? <Loader2 size={13} className="animate-spin" /> : <Sparkles size={13} />}
          {loading ? '分析中…' : `开始分析（${entries.length} 条记录）`}
        </Button>
      )}

      {error && (
        <div className="flex items-start gap-2 px-3 py-2 rounded-lg bg-danger/10 border border-danger/25 text-12 text-danger mt-3">
          <AlertCircle size={13} className="mt-0.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {result && (
        <div className="space-y-4 mt-2">
          <Section title="① 总体诊断" body={result.summary} />
          <Section title="② 流失归因" body={result.churnAttribution} />
          <Section title="③ 应对建议" body={result.suggestions} />
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="bare"
              onClick={() => setResult(null)}
              className="px-3 py-2 bg-ink-700 text-ink-200 border border-ink-600 rounded-lg text-12 hover:bg-ink-600"
            >
              重新分析
            </Button>
            <Button variant="secondary" size="sm" onClick={copySummary} title="复制三段分析摘要（不落库）">
              <Copy size={12} /> 复制摘要
            </Button>
          </div>
        </div>
      )}
    </ToolModal>
  )
}

function Section({ title, body }: { title: string; body: string }) {
  return (
    <div>
      <div className="text-12 font-semibold text-amber mb-1">{title}</div>
      <div className="text-12 text-ink-200 leading-relaxed whitespace-pre-wrap break-words yfe-surface-3 border border-ink-700 rounded-lg px-3 py-2">
        {body}
      </div>
    </div>
  )
}
