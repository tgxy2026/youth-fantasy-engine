/**
 * 跑团工作台 · 线索板面板（4.0 · Phase C 从 RunPanel 拆出）
 * 保留既有：已获 / 待发现两态、来源下拉、先埋待寻勾选、内联添加、来源计入；
 * 新增：待发现线索可一键「标为已获」、任意线索可删除；手动改线索后同步结算秘密 / 结局。
 */
import { useState } from 'react'
import { Plus } from 'lucide-react'
import { Button } from '@/components/common/Button'
import { showToast } from '@/components/dialogs/dialogs'
import {
  acquireClue, clueStats, dropClue, pendingClues, plantClue, revealClue,
} from '@/lib/run/clues'
import { applyEndings, checkSecretUnlock } from '@/lib/run/endings'
import type { RunClueSource, RunSession } from '@/lib/run/runTypes'
import { errText, type RunToolPanelProps } from '@/components/tavern/run/runUi'

export default function RunCluePanel({ session, onPersist }: RunToolPanelProps) {
  const [text, setText] = useState('')
  const [source, setSource] = useState<RunClueSource>('取证')
  const [hidden, setHidden] = useState(false)
  const stats = clueStats(session)

  const settle = (next: RunSession): RunSession => applyEndings(checkSecretUnlock(next).session)
  const save = async (next: RunSession, fail: string) => {
    try { await onPersist({ ...next, updatedAt: Date.now() }) }
    catch (e) { showToast(fail + '：' + errText(e)) }
  }

  const doAdd = async () => {
    if (!text.trim()) return
    const next = hidden
      ? plantClue(session, { text, source })
      : acquireClue(session, { text, source }).session
    setText('')
    await save(settle(next), '添加线索失败')
  }

  return (
    <div className="space-y-2">
      <div className="text-12 font-semibold text-ink-200">线索板 <span className="text-10 font-normal text-ink-500">已获 {stats.acquired} / {stats.total}</span></div>
      {session.clues.length === 0 && <div className="text-11 text-ink-500">还没有线索 —— 去「取证 / 观察 / 交谈」。</div>}
      <div className="space-y-1">
        {session.clues.map(c => (
          <div key={c.id} className={`flex items-start gap-1.5 text-11 ${c.acquired ? 'text-ink-200' : 'text-ink-600'}`}>
            <div className="flex-1 min-w-0">
              {c.acquired ? '●' : '○'} {c.text} <span className="text-ink-500">（{c.source}）</span>
              {c.linksSecretId && <span className="text-ink-500"> · 关联秘密</span>}
            </div>
            {!c.acquired && (
              <Button variant="bare" type="button" className="shrink-0 text-10 text-amber hover:underline"
                onClick={() => void save(settle(revealClue(session, c.id)), '标为已获失败')}>标为已获</Button>
            )}
            <Button variant="bare" type="button" className="shrink-0 text-10 text-ink-500 hover:text-danger"
              title="删除这条线索" onClick={() => void save(settle(dropClue(session, c.id)), '删除线索失败')}>✕</Button>
          </div>
        ))}
      </div>
      {pendingClues(session).length > 0 && (
        <div className="text-10 text-ink-500">○ 表示开局先埋、还没发现的线索（{pendingClues(session).length} 条）。</div>
      )}
      <div className="flex flex-wrap items-center gap-1.5 border-t border-ink-700/60 pt-2">
        <select className="h-8 bg-ink-900 border border-ink-700 rounded px-2 text-11 text-ink-200 outline-none"
          aria-label="线索来源" value={source} onChange={e => setSource(e.target.value as RunClueSource)}>
          {(['取证', '观察', '交谈', '其他'] as const).map(s => <option key={s} value={s}>{s}</option>)}
        </select>
        <input className="h-8 flex-1 min-w-[8rem] bg-ink-900 border border-ink-700 rounded px-2 text-12 text-ink-100 outline-none focus:border-amber/50"
          placeholder="补充或预埋一条线索…" aria-label="线索内容" value={text}
          onChange={e => setText(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) void doAdd() }} />
        <label className="flex items-center gap-1 text-11 text-ink-400">
          <input type="checkbox" checked={hidden} onChange={e => setHidden(e.target.checked)} />先埋待寻
        </label>
        <Button variant="secondary" size="sm" disabled={!text.trim()} onClick={() => void doAdd()}>
          <Plus size={13} /> 添加线索
        </Button>
      </div>
    </div>
  )
}
