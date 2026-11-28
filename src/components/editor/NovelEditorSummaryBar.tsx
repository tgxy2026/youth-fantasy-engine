import type { RefObject } from 'react'
import { AlertTriangle, Layers, Sparkles, Square } from 'lucide-react'
import HelpPopover from '@/components/common/HelpPopover'
import AIDataSourceNote from '@/components/ai/AIDataSourceNote'
import { Button } from '@/components/common/Button'
import type { Chapter } from '@/lib/types'
import type { RegenFailure } from '@/components/editor/regenSummaries'

interface Props {
  summaryRef: RefObject<HTMLTextAreaElement | null>
  active: Chapter
  updateMeta: (patch: Partial<Chapter>) => void
  summarizing: boolean
  stopSummary: () => void
  genSummary: () => Promise<void>
  writingReady: boolean
  acpWriting: { name: string } | null
  regenAll: boolean
  stopRegenAll: () => void
  regenAllSummaries: () => Promise<void>
  regenFailures: RegenFailure[]
}

/** 编辑器章节压缩摘要行与批量重生成失败提示条 */
export function NovelEditorSummaryBar({
  summaryRef, active, updateMeta, summarizing, stopSummary, genSummary,
  writingReady, acpWriting, regenAll, stopRegenAll, regenAllSummaries, regenFailures,
}: Props) {
  return (
    <>
      <div data-editor-summary className="px-5 py-1.5 border-b border-ink-700/50 bg-ink-900/30 shrink-0 flex items-start gap-1.5">
        <textarea
          ref={summaryRef}
          value={active.summary}
          aria-label="章节压缩摘要"
          onChange={e => updateMeta({ summary: e.target.value })}
          placeholder="章节摘要（AI 约 1/10，供诊断与推演）…"
          rows={1}
          className="!bg-transparent !border-transparent !px-0 py-1 text-11 leading-relaxed text-ink-300 hover:!border-ink-700 focus:!border-amber/50 flex-1 min-w-0 resize-none overflow-hidden box-border appearance-none"
        />
        <Button onClick={() => (summarizing ? stopSummary() : void genSummary())}
          disabled={!summarizing && (!writingReady || !active)}
          title={summarizing ? '中止摘要生成（已生成的结果不写入）' : !writingReady ? (acpWriting ? '请先在模型设置中连接 ACP Agent' : '未配置模型') : '让 AI 根据正文自动生成压缩摘要（约原文 1/10）'} variant="ghost" iconOnly size="xs" className="shrink-0">
          {summarizing ? <Square size={12} /> : <Sparkles size={12} />}
        </Button>
        {regenAll ? (
          <Button onClick={stopRegenAll}
            title="中止批量重生成（已更新的章节保持已更新）" aria-label="中止批量重生成"
            variant="ghost" iconOnly size="xs" className="shrink-0">
            <Square size={12} />
          </Button>
        ) : (
          <Button onClick={regenAllSummaries}
            disabled={!writingReady || !active}
            title={!writingReady ? (acpWriting ? '请先在模型设置中连接 ACP Agent' : '未配置模型') : '批量重生成全书各章压缩摘要（约原文 1/10，覆盖现有摘要）'} variant="ghost" iconOnly size="xs" className="shrink-0">
            <Layers size={12} />
          </Button>
        )}
        <HelpPopover title="章节压缩摘要" width="22rem" size={12} className="shrink-0 mt-0.5">
          {'用 AI 把本章正文压缩成约 1/10 长度的连贯摘要（保留关键情节/人物/伏笔/转折/设定），例如「陈渊借雷劫破境，引动青铜小塔吞噬雷池，被苍澜宗执法长老察觉，妹妹陈瑶以桂花糖安抚其经脉反噬」。\n\n· 摘要保存后同步到「章节总表」的一句话事件列；\n· 摘要出现后还会回填《章节细纲》卡的本章事件（原本为空才填 —— 你手写过的计划不会被覆盖）；\n· 它是「综合诊断 / 情节推演」的【简略模式】数据源——用它能大幅加快 AI 调用、省 token；想让 AI 看完整正文时，在这些功能的「完整（正文）」模式里切换即可；\n· 连续性校验与伏笔看板也会读取它来做提示。\n· 桌面 ACP 已连接时可手动生成本章摘要，先确认发送本章正文；批量重生成在 ACP 已连接时整批走 Agent（一批只确认一次），未连接则用 API 模型。'}
          <AIDataSourceNote feature="chapter-summary" />
        </HelpPopover>
      </div>

      {regenFailures.length > 0 && (
        <div data-regen-failures="" className="px-5 py-1.5 border-b border-ink-700/50 bg-danger/10 text-11 text-danger shrink-0 flex items-start gap-1.5">
          <AlertTriangle size={12} className="mt-0.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1">
            上一批摘要有 {regenFailures.length} 章没走完：{regenFailures.slice(0, 3).map(item => item.title).join('、')}{regenFailures.length > 3 ? ` 等 ${regenFailures.length} 章` : ''}。
            {regenFailures.some(item => !item.summarySaved)
              ? '这些章节仍是旧摘要，可再次点「批量重生成」重试。'
              : '摘要已更新，但章节总表没同步成功。'}
          </span>
        </div>
      )}
    </>
  )
}
