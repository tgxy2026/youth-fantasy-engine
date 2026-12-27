/**
 * 人物关系 · **按人物分组的文件夹视图**（从 `TableSheet.tsx` 拆出，2026-09-19）。
 *
 * 与表格视图并列的一个渲染分支：`tab.id === 'relations'` 时走这里 ——
 * 把「人物A / 人物B」两列折成「以某人为文件夹」的卡片，方便按人查阅自己的关系网。
 *
 * 状态一律来自 `model`（同名解构，JSX 保持原样）；本组件不持有任何状态。
 */
import { useMemo } from 'react'
import type { VisCtx } from '@/lib/schema'
import { useFieldDisplayLabels } from '@/lib/templates/useFieldRenames'
import { UNSAVED_CHANGES_HINT } from '@/lib/constants'
import type { TabDef } from '@/lib/types'
import { SABC_LABELS } from '@/lib/schema'
import { Button } from '@/components/common/Button'
import CustomSelect from '@/components/common/CustomSelect'
import CharacterSelect from '@/components/world/CharacterSelect'
import TableRefSelect from '@/components/sheets/TableRefSelect'
import { ChevronDown, ChevronRight, Sparkles, Trash2, Users, Search } from 'lucide-react'
import { LONG_REL_COLS, rowBadgeClass } from '@/components/sheets/tableSheetShared'
import { readAliases } from '@/lib/settings/aliases'
import type { TableSheetModel } from '@/components/sheets/useTableSheetModel'

export default function TableRelationGroups({ tab, model, ctx, onOpenMentions, selectedIds, onToggleSelect, onToggleGroup }: {
  tab: TabDef
  model: TableSheetModel
  /** 可见性上下文：透传给角色选择 / 跨表引用下拉 */
  ctx: VisCtx
  /** 打开「资料提及」面板（3.1 P1）：主名称 + readAliases 别称列表 */
  onOpenMentions?: (name: string, aliases: string[]) => void
  /** 批量勾选（4.0.2） */
  selectedIds?: Set<string>
  onToggleSelect?: (rowId: string, shiftKey: boolean) => void
  onToggleGroup?: (rowIds: string[]) => void
}) {
  const {
    rows,
    relationGroups,
    relGroupOpen,
    setRelGroupOpen,
    relRowOpen,
    setRelRowOpen,
    cellVal,
    setCellDraft,
    removeRow,
    isRowDirty,
    aiCap,
    writingReady,
    setFillRow,
  } = model

  /** 字段显示名（2.7.3）：与表格视图共用同一份别名映射 */
  const aliasCols = useMemo(() => (tab.columns ?? []).filter(c => !c.hidden).map(c => c.name), [tab])
  const aliasLabels = useFieldDisplayLabels(tab.id, aliasCols)

  return (
    <div className="space-y-2.5">
      {rows.length === 0 && (
        <div className="rounded-xl border border-ink-700 bg-ink-850 px-4 py-16 text-center text-ink-500">
          <div className="flex flex-col items-center gap-2">
            <Users size={20} className="text-ink-600" />
            <span>还没有人物关系，点击右上角「新增一行」开始</span>
          </div>
        </div>
      )}
      {relationGroups.map(g => {
        const gOpen = relGroupOpen.has(g.key)
        /**
         * 关系摘要（3.1.2 视觉巡检 F 条）：文件夹头原只有「人物名 + N 条关系」，右侧一大片空白。
         * 把这位人物身上出现过的**关系类型**去重列出来（最多 3 个，其余折叠成 +N），
         * 折叠状态下也能一眼看出他跟别人都是什么关系，不必逐条展开。
         */
        const relTypes = [...new Set(
          g.rows.map(r => String(r.data['关系类型'] ?? '').trim()).filter(Boolean),
        )]
        const groupRowIds = g.rows.map(r => r.id)
        const groupAllSelected = !!selectedIds && groupRowIds.length > 0 && groupRowIds.every(id => selectedIds.has(id))
        return (
          <div key={g.key} className={`rounded-xl border overflow-hidden ${g.unnamed ? 'border-dashed border-ink-600 bg-ink-850/50' : 'border-ink-700 bg-ink-850'}`}>
            <div className="flex items-center hover:bg-ink-800/60 transition-colors">
              {selectedIds && onToggleGroup && (
                <label className="pl-3 pr-1 py-2.5 flex items-center cursor-pointer shrink-0" title="全选 / 取消全选本组关系">
                  <input
                    type="checkbox"
                    checked={groupAllSelected}
                    onChange={() => onToggleGroup(groupRowIds)}
                    aria-label={`选择「${g.name}」组的全部关系`}
                    className="h-3.5 w-3.5 rounded border-ink-600 bg-ink-900 accent-amber cursor-pointer"
                  />
                </label>
              )}
              <Button variant="bare"
                onClick={() => {
                  const next = new Set(relGroupOpen)
                  if (next.has(g.key)) next.delete(g.key); else next.add(g.key)
                  setRelGroupOpen(next)
                }}
                className="flex-1 !flex items-center gap-2 px-3.5 py-2.5 text-left !justify-start"
              >
                <span className="text-ink-500">{gOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}</span>
                <Users size={12} className="text-amber/80 shrink-0" />
                <span className="text-13 font-semibold text-ink-100 truncate">{g.name}</span>
                <span className="text-10 text-ink-500 shrink-0">{g.rows.length} 条关系</span>
                {relTypes.length > 0 && (
                  <span className="ml-auto flex items-center gap-1 min-w-0 shrink-0">
                    {relTypes.slice(0, 3).map(t => (
                      <span key={t} className="px-1.5 py-px text-10 rounded bg-ink-800 text-ink-400 border border-ink-700 whitespace-nowrap">{t}</span>
                    ))}
                    {relTypes.length > 3 && (
                      <span className="text-10 text-ink-600 whitespace-nowrap" title={relTypes.slice(3).join('、')}>+{relTypes.length - 3}</span>
                    )}
                  </span>
                )}
              </Button>
            </div>
            {gOpen && (
              <div className="border-t border-ink-700/60 px-3 py-2.5 space-y-2">
                {g.rows.map(row => {
                  const a = (row.data['人物A'] ?? '').trim()
                  const other = a === g.name ? (row.data['人物B'] ?? '').trim() : a
                  const type = row.data['关系类型'] ?? ''
                  const status = row.data['关系现状'] ?? ''
                  const rOpen = relRowOpen.has(row.id)
                  const bg = rowBadgeClass(tab.id, row.data)
                  const dirty = isRowDirty(row)
                  const rowSelected = !!selectedIds?.has(row.id)
                  return (
                    <div key={row.id} className={`group rounded-lg border ${rowSelected ? 'bg-amber/10 border-amber/40' : `${bg ?? ''} ${dirty ? 'border-amber/40' : 'border-ink-700/70'}`} hover:border-ink-600 transition-colors`}>
                      <div className="flex items-center gap-2 px-3 py-2">
                        {selectedIds && onToggleSelect && (
                          <input
                            type="checkbox"
                            checked={rowSelected}
                            onChange={() => { /* handled in onClick */ }}
                            onClick={e => { e.stopPropagation(); onToggleSelect(row.id, e.shiftKey) }}
                            aria-label="选择此条关系"
                            className="h-3.5 w-3.5 rounded border-ink-600 bg-ink-900 accent-amber cursor-pointer shrink-0"
                          />
                        )}
                        <Button variant="bare"
                          onClick={() => {
                            const next = new Set(relRowOpen)
                            if (next.has(row.id)) next.delete(row.id); else next.add(row.id)
                            setRelRowOpen(next)
                          }}
                          className="flex-1 !flex items-center gap-2 min-w-0 text-left !justify-start"
                        >
                          <span className="text-ink-500 shrink-0">{rOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}</span>
                          <span className="text-12 text-ink-100 font-medium truncate">↔ {other || '（未填写对方人物）'}</span>
                          {type && (
                            <span className="px-1.5 py-px text-10 rounded bg-ink-800 text-ink-300 border border-ink-700 shrink-0">{type}</span>
                          )}
                          {!rOpen && status && <span className="text-11 text-ink-500 truncate">{status}</span>}
                          {dirty && <span className="w-1.5 h-1.5 rounded-full bg-amber shrink-0" title={UNSAVED_CHANGES_HINT} />}
                        </Button>
                        <Button variant="icon-danger" onClick={() => removeRow(row.id)} className="opacity-40 group-hover:opacity-100 transition-[opacity,color] duration-150 p-1 shrink-0" aria-label="删除此条关系" title="删除此条关系">
                          <Trash2 size={12} />
                        </Button>
                        {/* 资料提及（3.1 P1）：目标取**所在文件夹的人物** —— 文件夹视图里这行关系
                            已按该人物归档（行卡显示的是「↔ 对方」），一行仍然只有一个按钮、
                            语义不分裂；relations 无「别称」列，readAliases 返回空、按主名称检索 */}
                        {onOpenMentions && !g.unnamed && (
                          <Button variant="bare" iconOnly size="xs"
                            onClick={() => onOpenMentions(g.name, readAliases(tab.id, row.data))}
                            className="opacity-40 group-hover:opacity-100 text-ink-500 hover:text-amber transition-[opacity,color] duration-150 shrink-0"
                            title={`查看「${g.name}」在正文中的提及`}
                          >
                            <Search size={12} />
                          </Button>
                        )}
                        {aiCap !== 'none' && (
                          <Button variant="bare" iconOnly size="xs"
                            onClick={() => setFillRow(row)}
                            disabled={!writingReady}
                            className="opacity-40 group-hover:opacity-100 text-ink-500 hover:text-amber transition-[opacity,color] duration-150 shrink-0 disabled:opacity-30 disabled:cursor-not-allowed"
                            title="AI 补全本行空白：只填这一行未填写的字段，不影响其他行 / 表"
                          >
                            <Sparkles size={12} />
                          </Button>
                        )}
                      </div>
                      {rOpen && (
                            <div className="px-3 pb-3 pt-1 border-t border-ink-700/50 mt-1 grid grid-cols-1 md:grid-cols-2 gap-x-4 gap-y-2.5">
                              {tab.columns!.filter(col => !col.hidden).map(col => {
                            const val = cellVal(row, col.name)
                            const long = LONG_REL_COLS.has(col.name)
                            return (
                              <div key={col.name} className={long ? 'md:col-span-2' : ''}>
                                <div className="text-10 text-ink-500 mb-1" title={aliasLabels[col.name] === col.name ? undefined : `${col.name}（原字段名）`}>{aliasLabels[col.name]}</div>
                                {col.type === 'tableRef' ? (
                                  /* 跨表引用：从来源设定表取值，禁止手动输入 */
                                  <TableRefSelect
                                    refTabId={col.refTab!}
                                    refCol={col.refCol!}
                                    value={val}
                                    onChange={v => setCellDraft(row.id, col.name, v)}
                                    placeholder={col.name}
                                  />
                                ) : col.type === 'select' && col.options ? (
                                  <CustomSelect
                                    tabId={tab.id}
                                    colName={col.name}
                                    options={col.options}
                                    value={val}
                                    onChange={v => setCellDraft(row.id, col.name, v)}
                                    labelMap={col.name === '保密等级' ? SABC_LABELS : undefined}
                                    fixedOptions={col.fixedOptions}
                                  />
                                ) : col.type === 'character' ? (
                                  /* 人物A / 人物B：从已创建角色卡选择，禁止手动输入 */
                                  <CharacterSelect
                                    value={val}
                                    onChange={v => setCellDraft(row.id, col.name, v)}
                                    placeholder={col.name}
                                    ctx={ctx}
                                  />
                                ) : (
                                  <input
                                    type={col.type === 'number' ? 'number' : 'text'}
                                    value={val}
                                    onChange={e => setCellDraft(row.id, col.name, e.target.value)}
                                    placeholder={col.name}
                                    className="!py-1 text-12 w-full"
                                  />
                                )}
                              </div>
                            )
                          })}
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}
