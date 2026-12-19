/**
 * 跑团工作台 · 同伴面板（4.0 · Phase C 从 RunPanel 拆出）
 * 保留既有：名字 / 立场 / 知晓边界 / 可搭手，添加与移除。知晓边界是硬约束（没写进知晓的事 Ta 不会知道）。
 */
import { useState } from 'react'
import { Plus } from 'lucide-react'
import { Button } from '@/components/common/Button'
import { showToast } from '@/components/dialogs/dialogs'
import { addCompanion, dropCompanion } from '@/lib/run/clues'
import { uid } from '@/lib/app/id'
import { errText, type RunToolPanelProps } from '@/components/tavern/run/runUi'

export default function RunCompanionPanel({ session, onPersist }: RunToolPanelProps) {
  const [name, setName] = useState('')
  const [stance, setStance] = useState('')
  const [knows, setKnows] = useState('')
  const [canHelp, setCanHelp] = useState(true)

  const save = async (next: typeof session, fail: string) => {
    try { await onPersist({ ...next, updatedAt: Date.now() }) }
    catch (e) { showToast(fail + '：' + errText(e)) }
  }

  const doAdd = async () => {
    if (!name.trim()) return
    const next = addCompanion(session, {
      charId: uid(), name, stance,
      knows: knows.split(/[、,，\s]+/).filter(Boolean), canHelp,
    })
    setName(''); setStance(''); setKnows(''); setCanHelp(true)
    await save(next, '添加同伴失败')
  }

  return (
    <div className="space-y-2">
      <div className="text-12 font-semibold text-ink-200">同伴 <span className="text-10 font-normal text-ink-500">知晓边界：没写在「知晓」里的事，Ta 不会知道</span></div>
      {session.companions.length === 0 && <div className="text-11 text-ink-500">还没有同伴。</div>}
      <div className="space-y-1">
        {session.companions.map(c => (
          <div key={c.charId} className="flex items-start gap-2 text-11">
            <div className="flex-1 min-w-0">
              <span className="text-ink-100">{c.name}</span>
              {c.stance && <span className="text-ink-500">｜{c.stance}</span>}
              <span className="text-ink-500">｜知晓：{c.knows.length ? c.knows.join('、') : '（无）'}</span>
              {c.canHelp && <span className="text-info">｜可搭手</span>}
            </div>
            <Button variant="bare" type="button" className="shrink-0 text-10 text-ink-500 hover:text-danger"
              onClick={() => void save(dropCompanion(session, c.charId), '移除同伴失败')}>移除</Button>
          </div>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-1.5 border-t border-ink-700/60 pt-2">
        <input className="h-8 w-24 bg-ink-900 border border-ink-700 rounded px-2 text-12 text-ink-100 outline-none focus:border-amber/50"
          placeholder="名字" aria-label="同伴名字" value={name} onChange={e => setName(e.target.value)} />
        <input className="h-8 w-32 bg-ink-900 border border-ink-700 rounded px-2 text-12 text-ink-100 outline-none focus:border-amber/50"
          placeholder="立场（如：欠你一条命）" aria-label="同伴立场" value={stance} onChange={e => setStance(e.target.value)} />
        <input className="h-8 w-36 bg-ink-900 border border-ink-700 rounded px-2 text-12 text-ink-100 outline-none focus:border-amber/50"
          placeholder="知晓（逗号分隔）" aria-label="同伴知晓" value={knows} onChange={e => setKnows(e.target.value)} />
        <label className="flex items-center gap-1 text-11 text-ink-400">
          <input type="checkbox" checked={canHelp} onChange={e => setCanHelp(e.target.checked)} />可搭手
        </label>
        <Button variant="secondary" size="sm" disabled={!name.trim()} onClick={() => void doAdd()}>
          <Plus size={13} /> 添加
        </Button>
      </div>
    </div>
  )
}
