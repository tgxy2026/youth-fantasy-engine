/**
 * 字段设置 · 显示名 / 卡片摘要 / 归档区（从 `AtlasFieldManager.tsx` 拆出的，2026-11-28 · 3.8.0 拆分收尾）。
 *
 * 三段都是只改「界面上怎么显示」的元信息：
 *   · 内置字段显示名：写 fieldAlias，不动存储键与已填内容；
 *   · 卡片摘要：最多 3 项，失效项必须显形；
 *   · 归档区：定义与内容都留着，可随时恢复。
 */
import { ArchiveRestore, Check, RotateCcw, Type } from 'lucide-react'
import { Button } from '@/components/common/Button'
import { ATLAS_FIELD_TYPE_LABEL } from '@/lib/atlas/values'
import { MAX_ALIAS_LEN } from '@/lib/settings/fieldAlias'
import type { AtlasFieldDefinition } from '@/lib/atlas/types'
import type { Dispatch, SetStateAction } from 'react'

const INPUT = 'w-full text-12 px-2 py-1.5 rounded-lg bg-ink-900 border border-ink-700 text-ink-100 outline-none focus:border-amber/50'

type SummaryCandidate = { key: string; label: string; detailHidden?: boolean }

type Props = {
  readOnly?: boolean
  /** 没有这个回调 ＝ 当前页签不提供内置字段改名 */
  onSaveAliases?: (next: Record<string, string>) => void | Promise<void>
  aliasList: string[]
  aliasDraft: Record<string, string>
  setAliasDraft: Dispatch<SetStateAction<Record<string, string>>>
  aliasErr: string
  aliasSaved: boolean
  aliasBusy: boolean
  renamedCount: number
  saveAliasesNow: () => void | Promise<void>
  resetAliases: () => void
  summaryKeys: string[]
  staleSummaryKeys: string[]
  summaryKeyLabel: (k: string) => string
  dropStaleSummary: () => void
  clearSummary: () => void
  summaryCandidates: SummaryCandidate[]
  toggleSummary: (k: string) => void
  badgeKeys: readonly string[]
  busy: boolean
  archived: AtlasFieldDefinition[]
  onRestoreArchived: (f: AtlasFieldDefinition) => void
}

export default function AtlasFieldMetaSections({
  readOnly, onSaveAliases, aliasList, aliasDraft, setAliasDraft, aliasErr, aliasSaved, aliasBusy,
  renamedCount, saveAliasesNow, resetAliases, summaryKeys, staleSummaryKeys, summaryKeyLabel,
  dropStaleSummary, clearSummary, summaryCandidates, toggleSummary, badgeKeys, busy,
  archived, onRestoreArchived,
}: Props) {
  return (
    <>
      {/* 内置字段显示名（2026-10-18 合并：原来是表头另一个「字段名」按钮，两件事挤在一行） */}
      {onSaveAliases && aliasList.length > 0 && (
        <section className="space-y-2">
          <details>
            <summary className="flex items-center gap-2 text-12 font-semibold text-ink-200 cursor-pointer select-none">
              <span className="w-1 h-3.5 bg-amber rounded-full" />
              <Type size={12} className="text-ink-400" />
              内置字段显示名
              <span className="text-10 font-normal text-ink-500">
                {renamedCount > 0 ? `${renamedCount} 个已改名` : '未改名'} · 只改界面上的字
              </span>
            </summary>
            <div className="mt-2 space-y-2">
              <p className="text-10 text-ink-500 leading-relaxed">
                留空＝用原字段名。AI 读表仍按<b>原字段名</b>理解这一列，
                改名不动已填内容、不动分组、不动存储键。
              </p>
              <div className="grid grid-cols-2 gap-x-3 gap-y-1.5">
                {aliasList.map(key => (
                  <label key={key} className="flex items-center gap-2 min-w-0">
                    <span className="text-11 text-ink-500 w-28 shrink-0 truncate" title={key}>{key}</span>
                    <input
                      value={aliasDraft[key] ?? ''}
                      placeholder={key}
                      maxLength={MAX_ALIAS_LEN}
                      disabled={!!readOnly}
                      onChange={e => setAliasDraft(d => ({ ...d, [key]: e.target.value }))}
                      className={INPUT}
                    />
                  </label>
                ))}
              </div>
              {aliasErr && <div className="text-11 text-danger">{aliasErr}</div>}
              <div className="flex items-center gap-2">
                <Button variant="primary" size="md" onClick={() => void saveAliasesNow()} disabled={!!readOnly || aliasBusy}>
                  <Check size={12} /> {aliasBusy ? '保存中…' : '保存显示名'}
                </Button>
                <Button variant="secondary" size="md" onClick={resetAliases} disabled={!!readOnly}>
                  <RotateCcw size={12} /> 全部恢复默认
                </Button>
                {aliasSaved && <span className="text-11 text-success">已保存</span>}
              </div>
            </div>
          </details>
        </section>
      )}

      {/* 卡片摘要（方案 §3.2 必交付项）：最多 3 项，按勾选顺序；全不勾＝系统默认 */}
      <section className="space-y-2">
        <h3 className="text-12 font-semibold text-ink-200 flex items-center gap-2">
          <span className="w-1 h-3.5 bg-amber rounded-full" />
          卡片摘要（{summaryKeys.length - staleSummaryKeys.length} / 3）
          {summaryKeys.length > 0 && !readOnly && (
            <Button
              variant="bare"
              size="xs"
              className="ml-auto text-10 text-ink-400 hover:text-amber"
              onClick={clearSummary}
              title="清空后回到系统默认三项"
            >
              恢复默认
            </Button>
          )}
        </h3>
        {/* 3.6.0：失效键必须显形 —— 否则作者看到「3/3」但卡片只显示 1 项，以为是卡片坏了 */}
        {staleSummaryKeys.length > 0 && (
          <div className="rounded-lg border border-danger/30 bg-danger/5 px-2.5 py-2 space-y-1">
            <div className="text-10 text-danger leading-relaxed">
              摘要里有 {staleSummaryKeys.length} 项已不可用（字段被归档或删除）：
              {staleSummaryKeys.slice(0, 3).map(summaryKeyLabel).join('、')}
              {staleSummaryKeys.length > 3 ? '…' : ''}
              —— 图鉴卡片不会显示它们，也不占「最多 3 项」的有效名额。
            </div>
            {!readOnly && (
              <Button size="xs" variant="secondary" disabled={busy} onClick={dropStaleSummary}>
                移除失效项
              </Button>
            )}
          </div>
        )}
        <p className="text-10 text-ink-500 leading-relaxed">
          图鉴卡片在「名称 + 类别」徽标下方，最多再显示 3 项；按勾选顺序排列。
          一个都不勾 = 用系统默认（各页签的默认三项都
          <strong className="text-ink-300">避开了徽标已显示的字段</strong>，不会重复）。
          标着「徽标」的字段已经在卡片上显示过，通常不必再选。
        </p>
        <div className="flex flex-wrap gap-1.5">
          {summaryCandidates.map(c => {
            const idx = summaryKeys.indexOf(c.key)
            const checked = idx >= 0
            const disabled = !!readOnly || (!checked && summaryKeys.length >= 3)
            return (
              <label
                key={c.key}
                title={disabled && !checked ? '最多 3 项 —— 先取消一个，或点右上「恢复默认」清空' : c.label}
                className={`flex items-center gap-1 text-11 px-2 py-1 rounded-lg border transition-colors ${
                  checked
                    ? 'border-amber/40 bg-amber/10 text-amber'
                    : 'border-ink-700 bg-ink-800/60 text-ink-300'
                } ${disabled ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer hover:border-ink-600'}`}
              >
                <input
                  type="checkbox"
                  className="hidden"
                  checked={checked}
                  disabled={disabled}
                  onChange={() => toggleSummary(c.key)}
                />
                {checked && <span className="text-10 text-amber/80">{idx + 1}</span>}
                {c.label}
                {badgeKeys.includes(c.key) && !checked && (
                  <span className="text-11 text-ink-600" title="这一项已经在卡片名称下方作为徽标显示">徽标</span>
                )}
                {/* 3.6.0：卡片显示但详情里被「详情里显示」开关挡住的项 —— 两处不一致，先说明 */}
                {c.detailHidden && (
                  <span className="text-11 text-amber/80" title="这一项的「详情里显示」是关的：卡片上会出现，点开详情却没有它">详情不显示</span>
                )}
              </label>
            )
          })}
        </div>
      </section>

      {/* 归档区 */}
      {archived.length > 0 && (
        <details className="rounded-lg border border-ink-700 bg-ink-800/40 px-3 py-2">
          <summary className="text-11 text-ink-400 cursor-pointer">已归档（{archived.length}）· 内容都还在，可随时恢复</summary>
          <ul className="mt-2 space-y-1.5">
            {archived.map(f => (
              <li key={f.id} className="flex items-center gap-2 text-12 text-ink-400">
                <span className="truncate">{f.label}</span>
                <span className="text-10 text-ink-600">{ATLAS_FIELD_TYPE_LABEL[f.type]}</span>
                {!readOnly && (
                  <Button variant="bare" size="xs" onClick={() => onRestoreArchived(f)} disabled={busy}
                    className="ml-auto flex items-center gap-1 text-ink-400 hover:text-amber">
                    <ArchiveRestore size={11} /> 恢复
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </details>
      )}
    </>
  )
}
