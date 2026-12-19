/**
 * 跑团工作台 · 场景卡与事实台账面板（4.0 · Phase C）
 * 场景卡只编辑模组元信息（标题 / 前提 / 目标 / 幕结构）—— 地点 / 时间 / 在场 / 描述仍走既有「开场」；
 * 下方是轻量事实知情台账（玩家已知 / 仅 KP 知道 / 所有人知道），用于防 KP 泄密。
 */
import { useEffect, useState } from 'react'
import { Plus } from 'lucide-react'
import { Button } from '@/components/common/Button'
import { confirmDialog, showToast } from '@/components/dialogs/dialogs'
import {
  SCENARIO_TEMPLATES, actsToText, cloneScenarioTemplate, parseActsText, validateScenario,
} from '@/lib/run/scenario'
import {
  FACT_KNOWN_BY_LABELS, addFact, createFact, dropFact,
} from '@/lib/run/facts'
import type { RunFactKnownBy, RunScenario } from '@/lib/run/runTypes'
import { errText, type RunToolPanelProps } from '@/components/tavern/run/runUi'

export default function RunScenarioPanel({ session, onPersist }: RunToolPanelProps) {
  const [title, setTitle] = useState(session.scenario?.title ?? '')
  const [premise, setPremise] = useState(session.scenario?.premise ?? '')
  const [goal, setGoal] = useState(session.scenario?.goal ?? '')
  const [actsText, setActsText] = useState(actsToText(session.scenario?.acts))
  const [errors, setErrors] = useState<string[]>([])
  const [templatePick, setTemplatePick] = useState('')
  const [factText, setFactText] = useState('')
  const [factKnown, setFactKnown] = useState<RunFactKnownBy>('kp')
  const facts = session.facts ?? []

  // 切局 / 外部保存后同步草稿（模板套用只改本地草稿，点保存才落库）
  useEffect(() => {
    setTitle(session.scenario?.title ?? '')
    setPremise(session.scenario?.premise ?? '')
    setGoal(session.scenario?.goal ?? '')
    setActsText(actsToText(session.scenario?.acts))
    setErrors([])
  }, [session.id, session.scenario])

  const save = async (next: typeof session, fail: string, okMsg?: string) => {
    try {
      await onPersist({ ...next, updatedAt: Date.now() })
      if (okMsg) showToast(okMsg)
      return true
    } catch (e) {
      showToast(fail + '：' + errText(e))
      return false
    }
  }

  const applyTemplate = (id: string) => {
    setTemplatePick(id)
    if (!id) return
    const tpl = cloneScenarioTemplate(id)
    if (!tpl) { showToast('模板不存在'); return }
    setTitle(tpl.title); setPremise(tpl.premise); setGoal(tpl.goal); setActsText(actsToText(tpl.acts))
    setErrors([])
  }

  const doSaveScenario = async () => {
    const acts = parseActsText(actsText)
    const scenario: RunScenario = {
      title: title.trim(), premise: premise.trim(), goal: goal.trim(),
      ...(acts.length ? { acts } : {}),
    }
    const errs = validateScenario(scenario)
    setErrors(errs)
    if (errs.length) return
    const ok = await save({ ...session, scenario }, '保存场景卡失败', '场景卡已保存')
    if (ok) setErrors([])
  }

  const doClearScenario = async () => {
    if (!session.scenario) return
    const okd = await confirmDialog({
      title: '清空场景卡？', message: '只清空场景卡（标题 / 前提 / 目标 / 幕结构），不动地点、时间等开场设定。',
      danger: true, confirmText: '清空',
    })
    if (!okd) return
    setTitle(''); setPremise(''); setGoal(''); setActsText(''); setErrors([])
    await save({ ...session, scenario: undefined }, '清空场景卡失败', '已清空场景卡')
  }

  const doAddFact = async () => {
    const fact = createFact({ text: factText, knownBy: factKnown })
    if (!fact) return
    setFactText('')
    await save({ ...session, facts: addFact(session.facts, fact) }, '添加事实失败')
  }

  return (
    <div className="space-y-3">
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <span className="text-12 font-semibold text-ink-200">场景卡 <span className="text-10 font-normal text-ink-500">只放模组元信息；地点 / 时间 / 在场仍走「开场」</span></span>
        </div>
        <select className="h-8 w-full bg-ink-900 border border-ink-700 rounded px-2 text-11 text-ink-200 outline-none"
          aria-label="套用内置场景模板" value={templatePick} onChange={e => applyTemplate(e.target.value)}>
          <option value="">套用内置模板（调查 / 密室 / 追踪）…</option>
          {SCENARIO_TEMPLATES.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select>
        {templatePick && (
          <div className="text-10 text-ink-500">{SCENARIO_TEMPLATES.find(t => t.id === templatePick)?.hint}</div>
        )}
        <input className="h-8 w-full bg-ink-900 border border-ink-700 rounded px-2 text-12 text-ink-100 outline-none focus:border-amber/50"
          placeholder="场景标题" aria-label="场景标题" value={title} onChange={e => setTitle(e.target.value)} />
        <textarea className="w-full min-h-[48px] bg-ink-900 border border-ink-700 rounded px-2 py-1.5 text-12 text-ink-100 outline-none focus:border-amber/50 resize-y"
          placeholder="前提：玩家一开始面对的局面" aria-label="场景前提" value={premise} onChange={e => setPremise(e.target.value)} />
        <textarea className="w-full min-h-[40px] bg-ink-900 border border-ink-700 rounded px-2 py-1.5 text-12 text-ink-100 outline-none focus:border-amber/50 resize-y"
          placeholder="目标：这一局想达成的结果" aria-label="场景目标" value={goal} onChange={e => setGoal(e.target.value)} />
        <textarea className="w-full min-h-[48px] bg-ink-900 border border-ink-700 rounded px-2 py-1.5 text-12 text-ink-100 outline-none focus:border-amber/50 resize-y"
          placeholder={'幕结构（每行一幕：标题｜作用）\n例：接案｜认识委托人，拿到第一手线索'}
          aria-label="幕结构" value={actsText} onChange={e => setActsText(e.target.value)} />
        {errors.length > 0 && (
          <div role="alert" className="rounded border border-danger/50 bg-danger/10 px-2 py-1.5 text-11 text-danger">
            {errors.map((m, i) => <div key={i}>{m}</div>)}
          </div>
        )}
        <div className="flex items-center gap-1.5">
          <Button variant="primary" size="sm" onClick={() => void doSaveScenario()}>保存场景卡</Button>
          {session.scenario && (
            <Button variant="secondary" size="sm" onClick={() => void doClearScenario()}>清空场景卡</Button>
          )}
        </div>
      </div>

      <div className="space-y-2 border-t border-ink-700/60 pt-2">
        <div className="text-12 font-semibold text-ink-200">事实台账 <span className="text-10 font-normal text-ink-500">谁知道什么（防 KP 泄密）</span></div>
        {facts.length === 0 && <div className="text-11 text-ink-500">还没有登记事实。</div>}
        <div className="space-y-1">
          {facts.map(f => (
            <div key={f.id} className="flex items-start gap-2 text-11">
              <div className="flex-1 min-w-0">
                <span className={`rounded border px-1.5 py-0.5 text-10 ${f.knownBy === 'kp' ? 'border-amber/50 text-amber' : 'border-ink-700 text-ink-400'}`}>
                  {FACT_KNOWN_BY_LABELS[f.knownBy]}
                </span>{' '}
                <span className="text-ink-300">{f.text}</span>
              </div>
              <Button variant="bare" type="button" className="shrink-0 text-10 text-ink-500 hover:text-danger"
                title="删除这条事实" onClick={() => void save({ ...session, facts: dropFact(session.facts, f.id) }, '删除事实失败')}>✕</Button>
            </div>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <select className="h-8 bg-ink-900 border border-ink-700 rounded px-2 text-11 text-ink-200 outline-none"
            aria-label="事实知情范围" value={factKnown} onChange={e => setFactKnown(e.target.value as RunFactKnownBy)}>
            {(Object.keys(FACT_KNOWN_BY_LABELS) as RunFactKnownBy[]).map(k => (
              <option key={k} value={k}>{FACT_KNOWN_BY_LABELS[k]}</option>
            ))}
          </select>
          <input className="h-8 flex-1 min-w-[8rem] bg-ink-900 border border-ink-700 rounded px-2 text-12 text-ink-100 outline-none focus:border-amber/50"
            placeholder="一条事实（如：钥匙在钟座底下）" aria-label="事实内容" value={factText}
            onChange={e => setFactText(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) void doAddFact() }} />
          <Button variant="secondary" size="sm" disabled={!factText.trim()} onClick={() => void doAddFact()}>
            <Plus size={13} /> 添加事实
          </Button>
        </div>
      </div>
    </div>
  )
}
