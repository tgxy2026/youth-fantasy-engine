import type { RefObject } from 'react'
import { Info } from 'lucide-react'
import type { CardRecord, TabDef } from '@/lib/types'
import { AiOriginBadge } from '@/components/common/AiOriginBadge'
import { hasAiField } from '@/lib/ai/aiOrigin'
import { CARD_TABLE_REF_FIELDS } from '@/lib/schema'
import { getCurrentProjectId } from '@/lib/db'
import FieldDescription from '@/components/common/FieldDescription'
import CharacterPortraitPanel from '@/components/world/CharacterPortraitPanel'
import CharacterProfileHeader from '@/components/world/CharacterProfileHeader'
import { characterProfileFacts } from '@/lib/world/characterProfile'
import AutoTextarea from '@/components/common/AutoTextarea'
import MiscBlocksEditor from '@/components/world/MiscBlocksEditor'
import TableRefSelect from '@/components/sheets/TableRefSelect'
import { CARD_SELECT_FIELDS } from '@/lib/world/cardFields'
import { isCharacterCardTab } from '@/lib/world/cardMove'
import AtlasCellInput from '@/components/atlas/AtlasCellInput'
import StateEvolution from '@/components/world/StateEvolution'
import type { CardGroupView } from '@/components/world/useCharacterCardTemplate'
import { cardPromptFields } from '@/lib/illustration/promptCompiler'

const UNBOUNDED_CARD_TABS = new Set(['misc-settings'])

interface Props {
  tab: TabDef
  noun: string
  isCharTab: boolean
  detailRef: RefObject<HTMLDivElement | null>
  draft: CardRecord | null
  cardGroups: CardGroupView[]
  expanded: Set<string>
  toggle: (id: string, open: boolean) => void
  profileFields: { sourceKey: string; label: string }[]
  fieldPermissions: Map<string, { aiRead: boolean; aiWrite: boolean } | undefined>
  cardPending: Set<string>
  portraitBusy: boolean
  updatePortrait: (file: File | null, slot?: 1 | 2) => Promise<void>
  updateField: (path: string, value: string) => void
  renameCard: () => void
}

/** 角色卡 / 设定卡右侧详情编辑区 */
export function CharacterDetailPane({
  tab, noun, isCharTab, detailRef, draft, cardGroups, expanded, toggle,
  profileFields, fieldPermissions, cardPending, portraitBusy,
  updatePortrait, updateField, renameCard,
}: Props) {
  return (
    <div ref={detailRef} data-character-detail className="flex-1 min-w-0 min-h-0 overflow-y-auto overscroll-contain pr-1">
      {draft ? (
        <div className="space-y-4">
          <CharacterProfileHeader name={draft.name} portrait={isCharacterCardTab(tab.id) ? (draft.portrait || draft.portrait2) : undefined}
            facts={isCharTab ? characterProfileFacts(profileFields, draft.data) : []} onRename={renameCard} />
          {cardGroups.map(group => {
            const isBasicMod = group.isBasic
            return (
              <details key={group.id} open={expanded.has(group.id)} onToggle={e => toggle(group.id, e.currentTarget.open)} data-card-group={group.id} className="bg-ink-850/95 rounded-xl border border-ink-700/75 overflow-hidden ws-surface">
                <summary className="px-4 py-2.5 bg-ink-900/65 border-b border-ink-700/60 cursor-pointer text-12 font-semibold text-ink-100">
                  <span>{group.label}</span><span className="ml-2 text-11 font-normal text-ink-400 ws-num">{group.fields.length} 项</span>
                </summary>
                <div className={isBasicMod && isCharacterCardTab(tab.id) ? '@container/character-basic flex flex-wrap items-stretch' : ''}>
                  <div className={`divide-y divide-ink-700/45 ${isBasicMod && isCharacterCardTab(tab.id) ? 'flex-1 min-w-[min(100%,20rem)] flex flex-col justify-start' : ''}`}>
                    {group.fields.map(field => {
                      const key = field.key
                      const permissions = fieldPermissions.get(key)
                      const val = draft.data[key] ?? ''
                      const labelTitle = field.atlasField
                        ? (field.desc || `自定义字段（存储键 ${key}，改名不影响已填内容）`)
                        : field.label !== field.name
                          ? `${field.name}（存储键不变，AI 按当前名称理解）`
                          : undefined
                      return (
                        <div key={key} data-card-field={key} className="px-4 py-3 grid grid-cols-1 gap-1.5 hover:bg-ink-800/40 transition-colors">
                          <div>
                            <div className="flex flex-wrap items-baseline gap-x-2">
                              <div className="text-12 font-medium text-ink-100" title={labelTitle}>{field.label}</div>
                              {hasAiField(draft.data, key) && <AiOriginBadge mode={hasAiField(draft.data, key)!} compact />}
                              <FieldDescription label={field.label} description={field.desc} />
                            </div>
                            {cardPending.has(key) ? <p className="mt-1 text-11 text-amber">含义待确认：不供 AI 参考或填写</p>
                              : permissions && (!permissions.aiRead || !permissions.aiWrite) && <p className="mt-1 text-11 text-ink-300">
                                {[!permissions.aiRead && '不供 AI 参考', !permissions.aiWrite && '不允许 AI 填写'].filter(Boolean).join(' · ')}
                              </p>}
                          </div>
                          <div>
                            {field.customType && field.atlasField ? (
                              <AtlasCellInput field={field.atlasField} value={val} onChange={v => updateField(key, v)} />
                            ) : CARD_TABLE_REF_FIELDS[field.name] ? (
                              <TableRefSelect
                                value={val}
                                onChange={v => updateField(key, v)}
                                refTabId={CARD_TABLE_REF_FIELDS[field.name].tabId}
                                refCol={CARD_TABLE_REF_FIELDS[field.name].col}
                                multi={CARD_TABLE_REF_FIELDS[field.name].multi}
                                placeholder={`选择${field.name}`}
                              />
                            ) : CARD_SELECT_FIELDS[field.name] ? (
                              <select
                                aria-label={field.label}
                                value={val}
                                onChange={e => updateField(key, e.target.value)}
                                className="w-full text-12 bg-ink-800 border border-ink-700 rounded px-2 py-1"
                              >
                                {CARD_SELECT_FIELDS[field.name].map(o => (
                                  <option key={o.value} value={o.value}>{o.label}</option>
                                ))}
                              </select>
                            ) : field.type === 'boolean' ? (
                              <select
                                aria-label={field.label}
                                value={val}
                                onChange={e => updateField(key, e.target.value)}
                                className="w-full text-12 bg-ink-800 border border-ink-700 rounded px-2 py-1"
                              >
                                <option value="">—</option>
                                <option value="true">是</option>
                                <option value="false">否</option>
                              </select>
                            ) : field.type === 'select' && (field.options?.length ?? 0) > 0 ? (
                              <select
                                aria-label={field.label}
                                value={val}
                                onChange={e => updateField(key, e.target.value)}
                                className="w-full text-12 bg-ink-800 border border-ink-700 rounded px-2 py-1"
                              >
                                <option value="">—</option>
                                {field.options!.map(o => (
                                  <option key={o} value={o}>{o}</option>
                                ))}
                              </select>
                            ) : tab.id === 'misc-settings' && field.name === '内容' ? (
                              <MiscBlocksEditor value={val} onChange={v => updateField(key, v)} />
                            ) : (
                              <AutoTextarea
                                ariaLabel={field.label}
                                value={val}
                                onChange={v => updateField(key, v)}
                                placeholder="点击填写…"
                                minHeight={32}
                                maxRows={3}
                                maxHeight={UNBOUNDED_CARD_TABS.has(tab.id) ? 0 : undefined}
                              />
                            )}
                            {!val && field.example && (
                              <div className="field-example flex items-start gap-1 mt-0.5"><Info size={10} className="mt-0.5 shrink-0" /><span>示例：{field.example}</span></div>
                            )}
                          </div>
                        </div>
                      )
                    })}
                  </div>
                  {isCharacterCardTab(tab.id) && isBasicMod && (
                    <CharacterPortraitPanel
                      name={draft.name} promptFields={cardPromptFields(draft.data)} portrait={draft.portrait} portrait2={draft.portrait2} busy={portraitBusy}
                      onPick={(f, slot) => void updatePortrait(f, slot)} onRemove={slot => void updatePortrait(null, slot)} />
                  )}
                </div>
              </details>
            )
          })}
          {isCharacterCardTab(tab.id) && !cardGroups.some(group => group.isBasic) && (
            <CharacterPortraitPanel
              name={draft.name} promptFields={cardPromptFields(draft.data)} portrait={draft.portrait} portrait2={draft.portrait2} busy={portraitBusy}
              onPick={(f, slot) => void updatePortrait(f, slot)} onRemove={slot => void updatePortrait(null, slot)} />
          )}
          {isCharacterCardTab(tab.id) && (
            <StateEvolution target={{ kind: 'card', tabId: tab.id, id: draft.id, projectId: draft.projectId || getCurrentProjectId() || '' }} hint="记的是剧情内发生了什么；改字段仍在上面的栏目里。" />
          )}
        </div>
      ) : (
        <div className="h-full flex items-center justify-center text-ink-500 text-sm border border-dashed border-ink-700 rounded-xl">
          选择左侧{noun}或新建一个
        </div>
      )}
    </div>
  )
}
