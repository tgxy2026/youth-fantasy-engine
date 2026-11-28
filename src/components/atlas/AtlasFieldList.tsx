/**
 * 字段设置 · 字段列表与删除恢复提示（从 `AtlasFieldManager.tsx` 拆出的，2026-11-28 · 3.8.0 拆分收尾）。
 *
 * 纯展示 + 回调：待核对删除记录、自定义字段列表（含「隐藏 · AI 会写」「不适用于任何条目」标记）。
 * 所有写操作仍由主弹窗执行，这里不碰存储。
 */
import { ArrowDown, ArrowUp, Archive, Pencil, RotateCcw, Trash2 } from 'lucide-react'
import { Button } from '@/components/common/Button'
import { ATLAS_FIELD_TYPE_LABEL } from '@/lib/atlas/values'
import type { AtlasFieldDefinition } from '@/lib/atlas/types'
import type { PendingFieldPurge } from '@/lib/atlas/purgeRecovery'

type Group = { id: string; label: string }

type Props = {
  tabId: string
  readOnly?: boolean
  busy: boolean
  pendingError: string
  pendingPurges: PendingFieldPurge[]
  reloadPending: () => void
  retryPurge: (p: PendingFieldPurge) => void
  dismissIntactPurge: (p: PendingFieldPurge) => void
  active: AtlasFieldDefinition[]
  groups: Group[]
  isDeadScope: (f: Pick<AtlasFieldDefinition, 'appliesTo'>) => boolean
  widenToAnyCategory: (f: AtlasFieldDefinition) => void
  move: (id: string, dir: -1 | 1) => void
  onEdit: (f: AtlasFieldDefinition) => void
  onArchive: (f: AtlasFieldDefinition) => void
  requestDeleteField: (f: AtlasFieldDefinition) => void
}

export default function AtlasFieldList({
  tabId, readOnly, busy, pendingError, pendingPurges, reloadPending, retryPurge, dismissIntactPurge,
  active, groups, isDeadScope, widenToAnyCategory, move, onEdit, onArchive, requestDeleteField,
}: Props) {
  return (
    <>
      {pendingError && (
        <div className="rounded-lg border border-danger/30 bg-danger/5 px-3 py-2 text-11 text-danger" role="alert">
          {pendingError}
          <Button size="xs" variant="secondary" disabled={busy} onClick={reloadPending}>重新读取</Button>
        </div>
      )}
      {/* 3.3.3 · B6：删除恢复记录及备份线索 */}
      {pendingPurges.length > 0 && (
        <div className="rounded-lg border border-danger/30 bg-danger/5 px-3 py-2.5 space-y-2">
          <div className="text-11 text-danger leading-relaxed">
            有 {pendingPurges.length} 条字段删除记录需要核对。字段仍存在时不会清理其值；
            字段已删除时可重试清理，也可从备份恢复。
          </div>
          <ul className="space-y-1">
            {pendingPurges.map(p => (
              <li key={`${p.tabId}:${p.fieldId}`} className="flex flex-wrap items-center gap-2 text-11">
                <span className="text-ink-200">「{p.fieldLabel}」</span>
                <span className="text-ink-400">
                  {p.tabId === tabId ? '本页' : p.tabId} · 约 {p.remaining < 0 ? '未知' : p.remaining} 行
                  {p.backupId ? ` · 备份 ${p.backupId.slice(0, 8)}` : ''}
                </span>
                <Button size="xs" variant="secondary" disabled={busy} onClick={() => retryPurge(p)}>
                  <RotateCcw size={11} /> 重试清理
                </Button>
                <Button size="xs" variant="secondary" disabled={busy} onClick={() => dismissIntactPurge(p)}>
                  字段仍在，移除记录
                </Button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* 自定义字段列表 */}
      <section className="space-y-2">
        <h3 className="text-12 font-semibold text-ink-200 flex items-center gap-2">
          <span className="w-1 h-3.5 bg-amber rounded-full" />
          自定义字段（{active.length}）
        </h3>
        {active.length === 0 ? (
          <div className="rounded-lg border border-dashed border-ink-700 px-3 py-6 text-center text-11 text-ink-500">
            还没有自定义字段。点下面的「新增字段」给这一页加一个专属栏目（例如给魔兽加「食性」、给丹药加「副作用」）。
          </div>
        ) : (
          <ul className="space-y-1.5">
            {active.map((f, i) => (
              <li key={f.id} className="flex items-center gap-2 rounded-lg border border-ink-700 bg-ink-800/60 px-3 py-2">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="text-13 text-ink-100 truncate">{f.label}</span>
                    <span className="shrink-0 text-10 px-1.5 py-0.5 rounded bg-ink-900 border border-ink-700 text-ink-400">
                      {ATLAS_FIELD_TYPE_LABEL[f.type]}
                    </span>
                    <span className="shrink-0 text-10 text-ink-500">
                      {groups.find(g => g.id === f.groupId)?.label ?? '补充资料'}
                    </span>
                    {/* 隐藏但 AI 可写：列表里就该看得见，不能等点进编辑才知道（3.1.3 · R12） */}
                    {!f.tableVisible && f.aiWritable && (
                      <span
                        className="shrink-0 text-10 px-1.5 py-0.5 rounded bg-amber/15 border border-amber/30 text-amber"
                        title="表格里看不见这一栏，但 AI 仍会往里写 —— 值只出现在详情与检索里"
                      >
                        隐藏 · AI 会写
                      </span>
                    )}
                    {/* 3.6.0 · H1：空适用范围 ⇒ 图鉴里永远不出现，列表里必须标出来 + 给单条修复 */}
                    {isDeadScope(f) && (
                      <>
                        <span
                          className="shrink-0 text-10 px-1.5 py-0.5 rounded bg-danger/15 border border-danger/30 text-danger"
                          title="这个字段的「适用类别」是空的：表格里看得见、填得进，但图鉴卡片与详情永远不会显示它"
                        >
                          不适用于任何条目
                        </span>
                        {!readOnly && (
                          <button
                            type="button"
                            onClick={() => widenToAnyCategory(f)}
                            disabled={busy}
                            className="shrink-0 text-10 px-1.5 py-0.5 rounded border border-amber/30 bg-amber/10 text-amber hover:bg-amber/20 disabled:opacity-50 transition-colors"
                            title="改为「不限类别」：所有条目都会显示这一栏；不会改动已填内容"
                          >
                            改为不限类别
                          </button>
                        )}
                      </>
                    )}
                  </div>
                  {f.description && (
                    <div className="mt-0.5 text-10 text-ink-500 truncate" title={f.description}>{f.description}</div>
                  )}
                </div>
                {!readOnly && (
                  <div className="shrink-0 flex items-center gap-0.5">
                    <Button variant="bare" iconOnly size="xs" onClick={() => move(f.id, -1)} disabled={i === 0 || busy} title="上移">
                      <ArrowUp size={12} />
                    </Button>
                    <Button variant="bare" iconOnly size="xs" onClick={() => move(f.id, 1)} disabled={i === active.length - 1 || busy} title="下移">
                      <ArrowDown size={12} />
                    </Button>
                    <Button variant="bare" iconOnly size="xs" onClick={() => onEdit(f)} title="编辑">
                      <Pencil size={12} />
                    </Button>
                    <Button variant="bare" iconOnly size="xs" className="text-ink-500 hover:text-danger" onClick={() => onArchive(f)} disabled={busy} title="归档：字段与已填内容都保留，只是不再显示">
                      <Archive size={12} />
                    </Button>
                    <Button variant="bare" iconOnly size="xs" className="text-ink-600 hover:text-danger" onClick={() => requestDeleteField(f)} disabled={busy} title="永久删除：先备份，再删定义与已填值（只想隐藏请用归档）">
                      <Trash2 size={12} />
                    </Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  )
}
