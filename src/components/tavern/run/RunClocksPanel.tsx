/**
 * 跑团工作台 · 进度时钟面板（4.0 · Phase C）
 * 新增 / 推进 / 回退 / 删除时钟；满格只提示「考虑触发后果」，不自动改结局。
 * 黑白主题可用：格数用实心 / 空心方块 + 数字文本双重表达，不只靠颜色。
 */
import { useState } from 'react'
import { Plus, Trash2 } from 'lucide-react'
import { Button } from '@/components/common/Button'
import { showToast } from '@/components/dialogs/dialogs'
import {
  CLOCK_KINDS, CLOCK_KIND_LABELS, CLOCK_SEGMENTS, addClock, clockFillText, createClock,
  dropClock, fullClockIds, updateClock,
} from '@/lib/run/clocks'
import type { RunClockKind, RunClockSegments } from '@/lib/run/runTypes'
import { errText, type RunToolPanelProps } from '@/components/tavern/run/runUi'

export default function RunClocksPanel({ session, onPersist }: RunToolPanelProps) {
  const [name, setName] = useState('')
  const [segments, setSegments] = useState<RunClockSegments>(4)
  const [kind, setKind] = useState<RunClockKind>('danger')
  const [note, setNote] = useState('')
  const clocks = session.clocks ?? []
  const fullIds = new Set(fullClockIds(session.clocks))

  const save = async (clocksNext: ReturnType<typeof addClock>, fail: string) => {
    try { await onPersist({ ...session, clocks: clocksNext, updatedAt: Date.now() }) }
    catch (e) { showToast(fail + '：' + errText(e)) }
  }

  const doAdd = async () => {
    const clock = createClock({ name, segments, kind, note })
    if (!clock) return
    setName(''); setNote('')
    await save(addClock(session.clocks, clock), '添加时钟失败')
  }

  return (
    <div className="space-y-2">
      <div className="text-11 text-ink-500">
        时钟每轮由系统按 KP 裁决推进（每轮每个时钟最多 ±1 格）；满格只提示，不自动改结局。
      </div>
      {clocks.length === 0 && <div className="text-11 text-ink-500">这一局还没有时钟。</div>}
      <div className="space-y-2">
        {clocks.map(c => {
          const full = fullIds.has(c.id)
          return (
            <div key={c.id} className={`rounded-md border px-2.5 py-2 ${full ? 'border-amber/50 bg-amber/5' : 'border-ink-700 bg-ink-900/40'}`}>
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-12 font-medium text-ink-100">{c.name}</span>
                <span className="text-10 text-ink-500">{CLOCK_KIND_LABELS[c.kind]}</span>
                <span className="text-10 text-ink-400 tabular-nums">{clockFillText(c)}</span>
                <span className="flex items-center gap-0.5" aria-hidden="true">
                  {Array.from({ length: c.segments }, (_, i) => (
                    <span key={i} className={`inline-block w-2 h-2 rounded-sm border ${i < c.filled ? 'bg-amber border-amber' : 'border-ink-600 bg-transparent'}`} />
                  ))}
                </span>
                {full && <span className="rounded border border-amber/50 px-1.5 py-0.5 text-10 text-amber">已满 · 考虑触发后果</span>}
                <span className="ml-auto flex items-center gap-1">
                  <Button variant="bare" type="button" className="h-6 px-1.5 rounded border border-ink-700 bg-ink-900/60 text-10 text-ink-300 hover:text-amber hover:border-amber/40 disabled:opacity-40"
                    disabled={c.filled <= 0}
                    onClick={() => void save(updateClock(session.clocks, c.id, { filled: c.filled - 1 }), '调整时钟失败')}>−1</Button>
                  <Button variant="bare" type="button" className="h-6 px-1.5 rounded border border-ink-700 bg-ink-900/60 text-10 text-ink-300 hover:text-amber hover:border-amber/40 disabled:opacity-40"
                    disabled={c.filled >= c.segments}
                    onClick={() => void save(updateClock(session.clocks, c.id, { filled: c.filled + 1 }), '调整时钟失败')}>+1</Button>
                  <Button variant="icon-danger" size="sm" title="删除时钟"
                    onClick={() => void save(dropClock(session.clocks, c.id), '删除时钟失败')}><Trash2 size={12} /></Button>
                </span>
              </div>
              {c.note && <div className="mt-1 text-10 text-ink-500">{c.note}</div>}
            </div>
          )
        })}
      </div>
      <div className="flex flex-wrap items-center gap-1.5 border-t border-ink-700/60 pt-2">
        <input className="h-8 w-28 bg-ink-900 border border-ink-700 rounded px-2 text-12 text-ink-100 outline-none focus:border-amber/50"
          placeholder="时钟名称" aria-label="时钟名称" value={name}
          onChange={e => setName(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) void doAdd() }} />
        <select className="h-8 bg-ink-900 border border-ink-700 rounded px-2 text-11 text-ink-200 outline-none"
          aria-label="时钟格数" value={segments} onChange={e => setSegments(Number(e.target.value) as RunClockSegments)}>
          {CLOCK_SEGMENTS.map(s => <option key={s} value={s}>{s} 格</option>)}
        </select>
        <select className="h-8 bg-ink-900 border border-ink-700 rounded px-2 text-11 text-ink-200 outline-none"
          aria-label="时钟类型" value={kind} onChange={e => setKind(e.target.value as RunClockKind)}>
          {CLOCK_KINDS.map(k => <option key={k} value={k}>{CLOCK_KIND_LABELS[k]}</option>)}
        </select>
        <input className="h-8 flex-1 min-w-[8rem] bg-ink-900 border border-ink-700 rounded px-2 text-12 text-ink-100 outline-none focus:border-amber/50"
          placeholder="备注（可选）" aria-label="时钟备注" value={note} onChange={e => setNote(e.target.value)} />
        <Button variant="secondary" size="sm" disabled={!name.trim()} onClick={() => void doAdd()}>
          <Plus size={13} /> 添加时钟
        </Button>
      </div>
    </div>
  )
}
