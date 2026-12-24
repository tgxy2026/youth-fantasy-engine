/**
 * 跑团工作台 · 新建一局向导（4.0 · Phase C）
 * 标题 / 规则包 / 引用世界版本 / 可选固定种子 / 场景起始三选一（空白 · 内置模板 · 故事剧本导入）
 * / 从角色卡挑玩家与同伴。只组装数据由父组件落库；不在此处直接写 db。
 */
import { useEffect, useMemo, useState } from 'react'
import { Modal } from '@/components/dialogs/Modal'
import { Button } from '@/components/common/Button'
import { showToast } from '@/components/dialogs/dialogs'
import { listFreeChars } from '@/lib/tavern/store'
import { getScript, listScripts } from '@/lib/tavern/script'
import type { TavernCharIndexItem, TavernScriptIndexItem } from '@/lib/tavern/types'
import { DEFAULT_RULE_PACK_ID, RULE_PACKS, getRulePack } from '@/lib/run/rules'
import {
  SCENARIO_TEMPLATES, actsToText, cloneScenarioTemplate, parseActsText, scenarioFromScript, validateScenario,
} from '@/lib/run/scenario'
import type { RunCompanion, RunScenario, RunWorldRef } from '@/lib/run/runTypes'
import type { WorldStoredRecord } from '@/lib/world/worldTypes'
import { errText } from '@/components/tavern/run/runUi'

export interface RunSetupPayload {
  title: string
  worldRef?: RunWorldRef
  rulePack: string
  seed?: number
  scriptId?: string
  playerCharId?: string
  companions: RunCompanion[]
  scenario?: RunScenario
}

type StartMode = 'blank' | 'template' | 'script'

interface RunSetupDialogProps {
  open: boolean
  busy: boolean
  worlds: WorldStoredRecord[]
  onCreate: (payload: RunSetupPayload) => void | Promise<void>
  onClose: () => void
}

export default function RunSetupDialog({ open, busy, worlds, onCreate, onClose }: RunSetupDialogProps) {
  const [title, setTitle] = useState('')
  const [worldPick, setWorldPick] = useState('')
  const [rulePack, setRulePack] = useState(DEFAULT_RULE_PACK_ID)
  const [seedOn, setSeedOn] = useState(false)
  const [seedText, setSeedText] = useState('1')
  const [mode, setMode] = useState<StartMode>('blank')
  const [templateId, setTemplateId] = useState(SCENARIO_TEMPLATES[0].id)
  const [scriptPick, setScriptPick] = useState('')
  const [scTitle, setScTitle] = useState('')
  const [scPremise, setScPremise] = useState('')
  const [scGoal, setScGoal] = useState('')
  const [scActs, setScActs] = useState('')
  const [errors, setErrors] = useState<string[]>([])
  const [chars, setChars] = useState<TavernCharIndexItem[]>([])
  const [scripts, setScripts] = useState<TavernScriptIndexItem[]>([])
  const [playerCharId, setPlayerCharId] = useState('')
  const [companionIds, setCompanionIds] = useState<string[]>([])

  const worldOptions = useMemo(() => {
    const out: { value: string; label: string }[] = []
    for (const w of worlds) {
      if (w.versions.length) for (const v of w.versions) out.push({ value: `${w.id}::${v.v}`, label: `${w.name} v${v.v}` })
      else out.push({ value: `${w.id}::0`, label: `${w.name}（草稿）` })
    }
    return out
  }, [worlds])

  const fillScenario = (s: RunScenario) => {
    setScTitle(s.title); setScPremise(s.premise); setScGoal(s.goal); setScActs(actsToText(s.acts))
  }

  // 打开时重置表单并读取可选的角色卡 / 剧本清单（读失败不阻断建局）
  useEffect(() => {
    if (!open) return
    let cancelled = false
    setTitle(''); setWorldPick(''); setRulePack(DEFAULT_RULE_PACK_ID); setSeedOn(false); setSeedText('1')
    setMode('blank'); setTemplateId(SCENARIO_TEMPLATES[0].id); setScriptPick('')
    setScTitle(''); setScPremise(''); setScGoal(''); setScActs(''); setErrors([])
    setPlayerCharId(''); setCompanionIds([])
    void Promise.all([listFreeChars(), listScripts()])
      .then(([cs, scs]) => { if (!cancelled) { setChars(cs); setScripts(scs) } })
      .catch(() => { if (!cancelled) { setChars([]); setScripts([]) } })
    return () => { cancelled = true }
  }, [open])

  const pickMode = (m: StartMode) => {
    setMode(m); setErrors([])
    if (m === 'template') {
      const tpl = cloneScenarioTemplate(templateId)
      if (tpl) fillScenario(tpl)
    } else if (m === 'blank') {
      setScTitle(''); setScPremise(''); setScGoal(''); setScActs('')
    }
  }

  const pickTemplate = (id: string) => {
    setTemplateId(id)
    const tpl = cloneScenarioTemplate(id)
    if (tpl) fillScenario(tpl)
  }

  const pickScript = (id: string) => {
    setScriptPick(id)
    if (!id) return
    void getScript(id).then(sc => {
      if (!sc) { showToast('这份剧本读不到，可能已被删除'); return }
      fillScenario(scenarioFromScript(sc))
    }).catch(e => showToast('读取剧本失败：' + errText(e)))
  }

  const toggleCompanion = (id: string) => {
    setCompanionIds(prev => (prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]))
  }

  const doCreate = async () => {
    const errs: string[] = []
    let scenario: RunScenario | undefined
    if (mode !== 'blank') {
      const acts = parseActsText(scActs)
      const scn: RunScenario = {
        title: scTitle.trim(), premise: scPremise.trim(), goal: scGoal.trim(),
        ...(acts.length ? { acts } : {}),
      }
      const scErrs = validateScenario(scn)
      if (scErrs.length) errs.push(...scErrs)
      else scenario = scn
    }
    if (mode === 'script' && !scriptPick) errs.push('请选择一个故事剧本，或改用空白 / 模板开始')
    let seed: number | undefined
    if (seedOn) {
      const n = Number(seedText)
      if (!Number.isFinite(n)) errs.push('固定种子必须是数字')
      else seed = Math.floor(n)
    }
    setErrors(errs)
    if (errs.length) return

    let worldRef: RunWorldRef | undefined
    if (worldPick) {
      const [wid, v] = worldPick.split('::')
      const w = worlds.find(x => x.id === wid)
      worldRef = { worldId: wid, version: Number(v) || 0, worldName: w?.name }
    }
    const companions: RunCompanion[] = companionIds.map(id => {
      const c = chars.find(x => x.id === id)
      return { charId: id, name: c?.name ?? '同伴', stance: '', knows: [], canHelp: false }
    })
    await onCreate({
      title: title.trim() || '未命名跑团',
      ...(worldRef ? { worldRef } : {}),
      rulePack,
      ...(seed !== undefined ? { seed } : {}),
      ...(mode === 'script' && scriptPick ? { scriptId: scriptPick } : {}),
      ...(playerCharId ? { playerCharId } : {}),
      companions,
      ...(scenario ? { scenario } : {}),
    })
  }

  const pack = getRulePack(rulePack)

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="新建跑团局"
      width="xl"
      accent="amber"
      footer={
        <>
          <Button variant="secondary" size="md" disabled={busy} onClick={onClose}>取消</Button>
          <Button variant="primary" size="md" disabled={busy} onClick={() => void doCreate()}>
            {busy ? '创建中…' : '创建并开始'}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <div className="grid gap-2 sm:grid-cols-2">
          <label className="flex flex-col gap-1 text-11 text-ink-400">
            这一局的名字
            <input className="h-9 bg-ink-900 border border-ink-700 rounded-lg px-3 text-13 text-ink-100 outline-none focus:border-amber/50"
              placeholder="未命名跑团" value={title} onChange={e => setTitle(e.target.value)} />
          </label>
          <label className="flex flex-col gap-1 text-11 text-ink-400">
            规则包
            <select className="h-9 bg-ink-900 border border-ink-700 rounded-lg px-2 text-13 text-ink-100 outline-none focus:border-amber/50"
              value={rulePack} onChange={e => setRulePack(e.target.value)}>
              {RULE_PACKS.map(p => <option key={p.id} value={p.id}>{p.label}</option>)}
            </select>
          </label>
        </div>
        <p className="text-10 leading-relaxed text-ink-500">{pack.description} {pack.schemaNotes()}</p>

        <div className="grid gap-2 sm:grid-cols-2">
          <label className="flex flex-col gap-1 text-11 text-ink-400">
            引用世界版本（可选）
            <select className="h-9 bg-ink-900 border border-ink-700 rounded-lg px-2 text-12 text-ink-100 outline-none focus:border-amber/50"
              value={worldPick} onChange={e => setWorldPick(e.target.value)} disabled={worldOptions.length === 0}>
              <option value="">{worldOptions.length ? '不引用世界' : '还没有世界包（可稍后在「世界引擎」里建）'}</option>
              {worldOptions.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </label>
          <div className="flex flex-col gap-1 text-11 text-ink-400">
            检定随机源
            <div className="flex items-center gap-2">
              <label className="flex h-9 items-center gap-1.5 text-12 text-ink-300">
                <input type="checkbox" checked={seedOn} onChange={e => setSeedOn(e.target.checked)} />
                固定种子（可复现）
              </label>
              <input className="h-9 w-28 bg-ink-900 border border-ink-700 rounded-lg px-2 text-12 text-ink-100 outline-none focus:border-amber/50 disabled:opacity-50"
                placeholder="种子" inputMode="numeric" aria-label="固定种子" disabled={!seedOn}
                value={seedText} onChange={e => setSeedText(e.target.value)} />
            </div>
          </div>
        </div>

        <div className="space-y-2 rounded-lg border border-ink-700 bg-ink-900/30 p-2.5">
          <div className="text-12 font-semibold text-ink-200">场景从哪开始</div>
          <div className="flex flex-wrap gap-3 text-12 text-ink-300">
            <label className="flex items-center gap-1.5">
              <input type="radio" name="run-start-mode" checked={mode === 'blank'} onChange={() => pickMode('blank')} />空白（即兴）
            </label>
            <label className="flex items-center gap-1.5">
              <input type="radio" name="run-start-mode" checked={mode === 'template'} onChange={() => pickMode('template')} />内置模板
            </label>
            <label className="flex items-center gap-1.5">
              <input type="radio" name="run-start-mode" checked={mode === 'script'} onChange={() => pickMode('script')} />从故事剧本导入
            </label>
          </div>
          {mode === 'template' && (
            <div className="flex flex-wrap items-center gap-2">
              <select className="h-8 bg-ink-900 border border-ink-700 rounded px-2 text-12 text-ink-100 outline-none"
                aria-label="选择场景模板" value={templateId} onChange={e => pickTemplate(e.target.value)}>
                {SCENARIO_TEMPLATES.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
              </select>
              <span className="text-10 text-ink-500">{SCENARIO_TEMPLATES.find(t => t.id === templateId)?.hint}</span>
            </div>
          )}
          {mode === 'script' && (
            <div className="flex flex-wrap items-center gap-2">
              <select className="h-8 bg-ink-900 border border-ink-700 rounded px-2 text-12 text-ink-100 outline-none"
                aria-label="选择故事剧本" value={scriptPick} onChange={e => pickScript(e.target.value)}
                disabled={scripts.length === 0}>
                <option value="">{scripts.length ? '选择一份剧本…' : '还没有故事剧本（可到「酒馆模式 → 故事剧本」新建）'}</option>
                {scripts.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
              <span className="text-10 text-ink-500">只取名称 / 情境 / 目标作为场景卡骨架，不写死剧情。</span>
            </div>
          )}
          {mode !== 'blank' && (
            <div className="space-y-1.5">
              <input className="h-8 w-full bg-ink-900 border border-ink-700 rounded px-2 text-12 text-ink-100 outline-none focus:border-amber/50"
                placeholder="场景标题" aria-label="场景标题" value={scTitle} onChange={e => setScTitle(e.target.value)} />
              <textarea className="w-full min-h-[44px] bg-ink-900 border border-ink-700 rounded px-2 py-1.5 text-12 text-ink-100 outline-none focus:border-amber/50 resize-y"
                placeholder="前提" aria-label="场景前提" value={scPremise} onChange={e => setScPremise(e.target.value)} />
              <textarea className="w-full min-h-[36px] bg-ink-900 border border-ink-700 rounded px-2 py-1.5 text-12 text-ink-100 outline-none focus:border-amber/50 resize-y"
                placeholder="目标" aria-label="场景目标" value={scGoal} onChange={e => setScGoal(e.target.value)} />
              <textarea className="w-full min-h-[44px] bg-ink-900 border border-ink-700 rounded px-2 py-1.5 text-12 text-ink-100 outline-none focus:border-amber/50 resize-y"
                placeholder={'幕结构（每行一幕：标题｜作用，可留空）'} aria-label="幕结构" value={scActs} onChange={e => setScActs(e.target.value)} />
            </div>
          )}
          {errors.length > 0 && (
            <div role="alert" className="rounded border border-danger/50 bg-danger/10 px-2 py-1.5 text-11 text-danger">
              {errors.map((m, i) => <div key={i}>{m}</div>)}
            </div>
          )}
        </div>

        <div className="grid gap-2 sm:grid-cols-2">
          <label className="flex flex-col gap-1 text-11 text-ink-400">
            你扮演的角色（可选）
            <select className="h-9 bg-ink-900 border border-ink-700 rounded-lg px-2 text-12 text-ink-100 outline-none focus:border-amber/50"
              value={playerCharId} onChange={e => setPlayerCharId(e.target.value)} disabled={chars.length === 0}>
              <option value="">{chars.length ? '演自己 / 暂不指定' : '还没有角色卡（可稍后到「酒馆模式 → 角色卡片」新建）'}</option>
              {chars.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </label>
          <div className="flex flex-col gap-1 text-11 text-ink-400">
            随行同伴（可选）
            {chars.length === 0 ? (
              <div className="text-11 text-ink-500">还没有角色卡；创建后可在「同伴」页签里补充。</div>
            ) : (
              <div className="flex max-h-24 flex-wrap gap-x-3 gap-y-1 overflow-y-auto rounded-lg border border-ink-700 bg-ink-900/40 px-2 py-1.5 text-12 text-ink-300">
                {chars.map(c => (
                  <label key={c.id} className="flex items-center gap-1">
                    <input type="checkbox" checked={companionIds.includes(c.id)} onChange={() => toggleCompanion(c.id)} />
                    {c.name}
                  </label>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </Modal>
  )
}
