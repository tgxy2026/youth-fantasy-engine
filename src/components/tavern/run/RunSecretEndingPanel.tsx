/**
 * 跑团工作台 · 秘密与结局面板（4.0 · Phase C 从 RunPanel 拆出）
 * 保留既有：秘密自动揭晓 / KP 说破两态、结局 Tier（达成 / 接近 / 未启）与「还差什么」、内联添加；
 * 新增：删除秘密 / 删除结局（删除后按 applyEndings 重算 reached）。
 */
import { useState } from 'react'
import { AlertTriangle, CheckCircle2, Plus } from 'lucide-react'
import { Button } from '@/components/common/Button'
import { showToast } from '@/components/dialogs/dialogs'
import { applyEndings, evalEndings, lockedSecrets } from '@/lib/run/endings'
import { uid } from '@/lib/app/id'
import type { RunEnding, RunSecret } from '@/lib/run/runTypes'
import { errText, tierCls, type RunToolPanelProps } from '@/components/tavern/run/runUi'

export default function RunSecretEndingPanel({ session, onPersist }: RunToolPanelProps) {
  const [secretDraft, setSecretDraft] = useState('')
  const [endingDraft, setEndingDraft] = useState('')
  const ends = evalEndings(session)

  const save = async (next: typeof session, fail: string) => {
    try { await onPersist({ ...next, updatedAt: Date.now() }) }
    catch (e) { showToast(fail + '：' + errText(e)) }
  }

  const doAddSecret = async () => {
    const text = secretDraft.trim()
    if (!text) return
    const sec: RunSecret = {
      id: `sec_${uid()}`,
      text,
      unlocked: false,
      ...(session.clues.length > 0 ? { revealOn: { clueIds: [session.clues[session.clues.length - 1].id] } } : {}),
    }
    setSecretDraft('')
    await save({ ...session, secrets: [...session.secrets, sec] }, '添加秘密失败')
  }

  const doAddEnding = async () => {
    const name = endingDraft.trim()
    if (!name) return
    const lastSec = session.secrets[session.secrets.length - 1]
    const lastClue = session.clues[session.clues.length - 1]
    const ending: RunEnding = {
      id: `end_${uid()}`,
      name,
      reached: false,
      condition: lastSec ? { secretIds: [lastSec.id] } : lastClue ? { clueIds: [lastClue.id] } : {},
    }
    setEndingDraft('')
    await save(applyEndings({ ...session, endings: [...session.endings, ending] }), '添加结局失败')
  }

  return (
    <div className="space-y-3">
      <div className="space-y-2">
        <div className="text-12 font-semibold text-ink-200">秘密 <span className="text-10 font-normal text-ink-500">满足条件自动揭晓；也可由 KP 说破</span></div>
        {session.secrets.length === 0 && <div className="text-11 text-ink-500">这一局还没设秘密。</div>}
        <div className="space-y-1">
          {session.secrets.map(s => (
            <div key={s.id} className={`flex items-start gap-2 text-11 ${s.unlocked ? 'text-amber' : 'text-ink-500'}`}>
              <span className="flex-1 min-w-0">{s.unlocked ? '🔓 已揭' : '🔒 未揭'}：{s.text}</span>
              <Button variant="bare" type="button" className="shrink-0 text-10 text-ink-500 hover:text-danger"
                title="删除这条秘密" onClick={() => void save({ ...session, secrets: session.secrets.filter(x => x.id !== s.id) }, '删除秘密失败')}>✕</Button>
            </div>
          ))}
        </div>
        {lockedSecrets(session).length > 0 && <div className="text-10 text-ink-500">未揭 {lockedSecrets(session).length} 条。</div>}
        <div className="flex flex-wrap items-center gap-1.5">
          <input className="h-8 flex-1 min-w-[10rem] bg-ink-900 border border-ink-700 rounded px-2 text-12 text-ink-100 outline-none focus:border-amber/50"
            placeholder="预设本局秘密（自动关联上一条线索或由 KP 揭晓）…" aria-label="秘密内容" value={secretDraft}
            onChange={e => setSecretDraft(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) void doAddSecret() }} />
          <Button variant="secondary" size="sm" disabled={!secretDraft.trim()} onClick={() => void doAddSecret()}>
            <Plus size={13} /> 添加秘密
          </Button>
        </div>
      </div>

      <div className="space-y-2 border-t border-ink-700/60 pt-2">
        <div className="text-12 font-semibold text-ink-200">结局</div>
        {ends.length === 0 ? <div className="text-11 text-ink-500">还没设结局。</div> : (
          <div className="space-y-1">
            {ends.map(e => (
              <div key={e.ending.id} className="flex items-start gap-2 text-11">
                <div className="flex-1 min-w-0">
                  <span className={tierCls(e.tier)}>
                    {e.tier === '达成' ? <CheckCircle2 size={11} className="inline -mt-0.5" /> : e.tier === '接近' ? <AlertTriangle size={11} className="inline -mt-0.5" /> : null}
                    {' '}{e.ending.name} · {e.tier}
                  </span>
                  {e.missing.length > 0 && <span className="text-ink-600"> —— 还差：{e.missing.join('；')}</span>}
                </div>
                <Button variant="bare" type="button" className="shrink-0 text-10 text-ink-500 hover:text-danger"
                  title="删除这个结局" onClick={() => void save(applyEndings({ ...session, endings: session.endings.filter(x => x.id !== e.ending.id) }), '删除结局失败')}>✕</Button>
              </div>
            ))}
          </div>
        )}
        <div className="flex flex-wrap items-center gap-1.5">
          <input className="h-8 flex-1 min-w-[10rem] bg-ink-900 border border-ink-700 rounded px-2 text-12 text-ink-100 outline-none focus:border-amber/50"
            placeholder="添加结局分支（默认挂接最新秘密或线索）…" aria-label="结局名称" value={endingDraft}
            onChange={e => setEndingDraft(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) void doAddEnding() }} />
          <Button variant="secondary" size="sm" disabled={!endingDraft.trim()} onClick={() => void doAddEnding()}>
            <Plus size={13} /> 添加结局
          </Button>
        </div>
      </div>
    </div>
  )
}
