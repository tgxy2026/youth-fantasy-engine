/**
 * 跑团工作台 · NPC / 势力议程面板（4.0 · Phase C）
 * 增删改议程与进度（0..10）；「完成」只由作者或 KP 裁决显式标记，不自动改结局。
 */
import { useState } from 'react'
import { Plus, Trash2 } from 'lucide-react'
import { Button } from '@/components/common/Button'
import { showToast } from '@/components/dialogs/dialogs'
import {
  AGENDA_MAX_PROGRESS, addAgenda, createAgenda, dropAgenda, updateAgenda,
} from '@/lib/run/agendas'
import { errText, type RunToolPanelProps } from '@/components/tavern/run/runUi'

export default function RunAgendaPanel({ session, onPersist }: RunToolPanelProps) {
  const [actor, setActor] = useState('')
  const [goal, setGoal] = useState('')
  const agendas = session.agendas ?? []

  const save = async (agendasNext: ReturnType<typeof addAgenda>, fail: string) => {
    try { await onPersist({ ...session, agendas: agendasNext, updatedAt: Date.now() }) }
    catch (e) { showToast(fail + '：' + errText(e)) }
  }

  const doAdd = async () => {
    const agenda = createAgenda({ actor, goal })
    if (!agenda) return
    setActor(''); setGoal('')
    await save(addAgenda(session.agendas, agenda), '添加议程失败')
  }

  return (
    <div className="space-y-2">
      <div className="text-11 text-ink-500">
        NPC / 势力在打什么算盘：KP 可据此埋伏笔或制造压力，进度每轮最多 ±1 步；不自动改写结局清单。
      </div>
      {agendas.length === 0 && <div className="text-11 text-ink-500">这一局还没有议程。</div>}
      <div className="space-y-1.5">
        {agendas.map(a => (
          <div key={a.id} className="rounded-md border border-ink-700 bg-ink-900/40 px-2.5 py-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-12 font-medium text-ink-100">{a.actor}</span>
              <span className="text-11 text-ink-300">目标：{a.goal}</span>
              <span className={`rounded border px-1.5 py-0.5 text-10 ${a.done ? 'border-success/50 text-success' : 'border-ink-700 text-ink-400'}`}>
                {a.done ? '已完成' : '进行中'} · {a.progress}/{AGENDA_MAX_PROGRESS}
              </span>
              <span className="ml-auto flex items-center gap-1">
                <Button variant="bare" type="button" className="text-10 text-ink-400 hover:text-amber disabled:opacity-40"
                  disabled={a.progress <= 0}
                  onClick={() => void save(updateAgenda(session.agendas, a.id, { progress: a.progress - 1 }), '调整议程失败')}>−1</Button>
                <Button variant="bare" type="button" className="text-10 text-ink-400 hover:text-amber disabled:opacity-40"
                  disabled={a.progress >= AGENDA_MAX_PROGRESS}
                  onClick={() => void save(updateAgenda(session.agendas, a.id, { progress: a.progress + 1 }), '调整议程失败')}>+1</Button>
                <Button variant="bare" type="button" className="text-10 text-ink-400 hover:text-amber"
                  onClick={() => void save(updateAgenda(session.agendas, a.id, { done: !a.done }), '调整议程失败')}>
                  {a.done ? '重开' : '标为完成'}
                </Button>
                <Button variant="icon-danger" size="sm" title="删除议程"
                  onClick={() => void save(dropAgenda(session.agendas, a.id), '删除议程失败')}><Trash2 size={12} /></Button>
              </span>
            </div>
          </div>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-1.5 border-t border-ink-700/60 pt-2">
        <input className="h-8 w-24 bg-ink-900 border border-ink-700 rounded px-2 text-12 text-ink-100 outline-none focus:border-amber/50"
          placeholder="行动者" aria-label="议程行动者" value={actor} onChange={e => setActor(e.target.value)} />
        <input className="h-8 flex-1 min-w-[8rem] bg-ink-900 border border-ink-700 rounded px-2 text-12 text-ink-100 outline-none focus:border-amber/50"
          placeholder="目标（如：抢先拿到账本）" aria-label="议程目标" value={goal}
          onChange={e => setGoal(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) void doAdd() }} />
        <Button variant="secondary" size="sm" disabled={!actor.trim() || !goal.trim()} onClick={() => void doAdd()}>
          <Plus size={13} /> 添加议程
        </Button>
      </div>
    </div>
  )
}
