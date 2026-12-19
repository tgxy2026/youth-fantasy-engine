/**
 * 跑团工作台 · 右侧工具箱（4.0 · Phase C）
 * 6 个页签：场景 / 时钟 / 议程 / 线索 / 同伴 / 秘密·结局；全部读写都经 `onPersist` 单次落库。
 * 无障碍：tablist / tab / tabpanel + 左右方向键切换页签（键盘可达）。
 */
import { useId, useRef, useState, type KeyboardEvent } from 'react'
import RunScenarioPanel from '@/components/tavern/run/RunScenarioPanel'
import RunClocksPanel from '@/components/tavern/run/RunClocksPanel'
import RunAgendaPanel from '@/components/tavern/run/RunAgendaPanel'
import RunCluePanel from '@/components/tavern/run/RunCluePanel'
import RunCompanionPanel from '@/components/tavern/run/RunCompanionPanel'
import RunSecretEndingPanel from '@/components/tavern/run/RunSecretEndingPanel'
import type { RunToolPanelProps } from '@/components/tavern/run/runUi'

type TabId = 'scenario' | 'clocks' | 'agenda' | 'clues' | 'companions' | 'secrets'

interface TabDef {
  id: TabId
  label: string
}

const TABS: readonly TabDef[] = [
  { id: 'scenario', label: '场景' },
  { id: 'clocks', label: '时钟' },
  { id: 'agenda', label: '议程' },
  { id: 'clues', label: '线索' },
  { id: 'companions', label: '同伴' },
  { id: 'secrets', label: '秘密·结局' },
]

export default function RunToolbox({ session, onPersist }: RunToolPanelProps) {
  const [tab, setTab] = useState<TabId>('clues')
  const baseId = useId()
  const tabRefs = useRef<Partial<Record<TabId, HTMLButtonElement | null>>>({})

  const counts: Record<TabId, string> = {
    scenario: session.scenario ? '1' : '',
    clocks: (session.clocks?.length ?? 0) ? String(session.clocks?.length) : '',
    agenda: (session.agendas?.length ?? 0) ? String(session.agendas?.length) : '',
    clues: session.clues.length ? `${session.clues.filter(c => c.acquired).length}/${session.clues.length}` : '',
    companions: session.companions.length ? String(session.companions.length) : '',
    secrets: session.secrets.length ? `${session.secrets.filter(s => s.unlocked).length}/${session.secrets.length}` : '',
  }

  const onTabKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
    e.preventDefault()
    const i = TABS.findIndex(t => t.id === tab)
    const next = TABS[(i + (e.key === 'ArrowRight' ? 1 : TABS.length - 1)) % TABS.length]
    setTab(next.id)
    tabRefs.current[next.id]?.focus()
  }

  const panelProps: RunToolPanelProps = { session, onPersist }

  return (
    <div className="rounded-lg border border-ink-700 bg-ink-850/30 p-3">
      <div role="tablist" aria-label="本局工具箱" className="flex flex-wrap gap-1 border-b border-ink-700/60 pb-2">
        {TABS.map(t => {
          const active = t.id === tab
          return (
            <button
              key={t.id}
              ref={el => { tabRefs.current[t.id] = el }}
              type="button"
              role="tab"
              id={`${baseId}-tab-${t.id}`}
              aria-selected={active}
              aria-controls={`${baseId}-panel-${t.id}`}
              tabIndex={active ? 0 : -1}
              onClick={() => setTab(t.id)}
              onKeyDown={onTabKey}
              className={`rounded-md border px-2 py-1 text-11 transition-colors ${active
                ? 'border-amber/50 bg-amber/10 text-amber'
                : 'border-ink-700 text-ink-400 hover:text-ink-100'}`}
            >
              {t.label}
              {counts[t.id] && <span className="ml-1 text-10 text-ink-500">{counts[t.id]}</span>}
            </button>
          )
        })}
      </div>
      <div
        role="tabpanel"
        id={`${baseId}-panel-${tab}`}
        aria-labelledby={`${baseId}-tab-${tab}`}
        className="pt-2"
      >
        {tab === 'scenario' && <RunScenarioPanel {...panelProps} />}
        {tab === 'clocks' && <RunClocksPanel {...panelProps} />}
        {tab === 'agenda' && <RunAgendaPanel {...panelProps} />}
        {tab === 'clues' && <RunCluePanel {...panelProps} />}
        {tab === 'companions' && <RunCompanionPanel {...panelProps} />}
        {tab === 'secrets' && <RunSecretEndingPanel {...panelProps} />}
      </div>
    </div>
  )
}
