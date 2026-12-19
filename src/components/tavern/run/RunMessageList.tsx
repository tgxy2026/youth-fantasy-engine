/**
 * 跑团工作台 · KP 剧情记录与行动流水（4.0 · Phase C 从 RunPanel 拆出）
 * 剧情消息列表自动滚到底部，区分「你」与「KP」角标；行动流水倒序展示（掷值 / 结果徽章 / 后果）。
 */
import { useEffect, useRef } from 'react'
import type { TavernMessage } from '@/lib/tavern/types'
import type { RunAction } from '@/lib/run/runTypes'

export interface RunMessageListProps {
  messages: TavernMessage[]
  actions: RunAction[]
}

function outcomeBadgeClass(outcome?: string): string {
  if (outcome === '大成功') return 'border-success/40 bg-success/10 text-success'
  if (outcome === '成功') return 'border-amber/40 bg-amber/10 text-amber'
  if (outcome === '失败') return 'border-danger/40 bg-danger/10 text-danger'
  return 'border-ink-600 bg-ink-800 text-ink-300'
}

export default function RunMessageList({ messages, actions }: RunMessageListProps) {
  const listEndRef = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    if (messages.length > 0) {
      listEndRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' })
    }
  }, [messages.length])

  return (
    <>
      {/* KP 叙事剧情流 */}
      <div className="rounded-lg border border-ink-700 bg-ink-850/30 p-3">
        <div className="mb-1.5 flex items-center justify-between text-12 font-semibold text-ink-200">
          <span>KP 剧情记录</span>
          <span className="text-10 font-normal text-ink-500 tabular-nums">{messages.length} 条对话</span>
        </div>
        {messages.length === 0 ? (
          <div className="text-11 text-ink-500">输入你的首个行动，KP 会在此持续演进剧情与裁决结果。</div>
        ) : (
          <div className="max-h-72 overflow-y-auto space-y-2 pr-1">
            {messages.map(m => (
              <div key={m.id} className={`rounded-md px-2.5 py-2 text-12 leading-relaxed whitespace-pre-wrap ${m.role === 'user' ? 'bg-amber/10 border border-amber/25 text-ink-100' : 'bg-ink-900/80 border border-ink-700/70 text-ink-200'}`}>
                <span className={`inline-block rounded px-1.5 py-0.5 text-10 font-medium mr-1.5 ${m.role === 'user'
                  ? 'bg-amber/20 text-amber'
                  : 'bg-ink-800 text-ink-300 border border-ink-700'}`}>
                  {m.role === 'user' ? '你' : 'KP'}
                </span>
                {m.content}
              </div>
            ))}
            <div ref={listEndRef} />
          </div>
        )}
      </div>

      {/* 行动流水 */}
      <div className="rounded-lg border border-ink-700 bg-ink-850/30 p-3">
        <div className="mb-1.5 flex items-center justify-between text-12 font-semibold text-ink-200">
          <span>行动流水 <span className="text-10 font-normal text-ink-500">可记录的后果</span></span>
          {actions.length > 0 && <span className="text-10 font-normal text-ink-500 tabular-nums">{actions.length} 步</span>}
        </div>
        {actions.length === 0 ? <div className="text-11 text-ink-500">还没有行动。</div> : (
          <div className="divide-y divide-ink-700/40">
            {[...actions].reverse().map(a => (
              <div key={a.id} className="py-1.5 first:pt-0 last:pb-0 text-11 text-ink-300">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="rounded border border-ink-700 bg-ink-900/60 px-1 py-0.5 text-10 text-ink-400">{a.kind}</span>
                  <span className="text-ink-200">{a.text}</span>
                  {typeof a.roll === 'number' && (
                    <span className="text-10 text-ink-500 tabular-nums">
                      · 掷 {a.roll}/{a.difficulty}
                    </span>
                  )}
                  {a.outcome && (
                    <span className={`rounded border px-1.5 py-0.5 text-10 ${outcomeBadgeClass(a.outcome)}`}>
                      {a.outcome}
                    </span>
                  )}
                </div>
                {a.consequence && <div className="pl-3 mt-0.5 text-ink-500">↳ {a.consequence}</div>}
              </div>
            ))}
          </div>
        )}
      </div>
    </>
  )
}
