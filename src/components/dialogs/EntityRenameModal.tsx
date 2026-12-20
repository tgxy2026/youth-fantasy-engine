/**
 * 实体改名 → 影响面预览 → 确认级联替换 弹窗（4.0.2）。
 *
 * 三分组折叠展示：
 *   ① 结构化引用列（默认全选 · 精确 / 多选拆项匹配）
 *   ② 自由文本字段（默认勾选；1~2 字短词默认不勾并标橙色提醒）
 *   ③ 正文草稿 / 已写章节（默认不勾选，提示按需确认）
 */
import { useEffect, useMemo, useState } from 'react'
import { AlertTriangle, ArrowRight, ChevronDown, ChevronRight, GitCompareArrows } from 'lucide-react'
import { Modal } from '@/components/dialogs/Modal'
import { Button } from '@/components/common/Button'
import {
  ENTITY_KIND_LABELS, type EntityRenamePlan, type RenameHit, type RenameHitGroup,
} from '@/lib/world/entityRename'

interface Props {
  open: boolean
  plan: EntityRenamePlan | null
  busy?: boolean
  onConfirmSync: (selectedHits: RenameHit[], writeChangelog: boolean) => void
  onRenameOnly: () => void
  onCancel: () => void
}

const GROUP_META: Record<RenameHitGroup, { title: string; subtitle: string; badgeCls: string }> = {
  structured: {
    title: '① 结构化引用列',
    subtitle: '强烈建议同步（精确 / 多选拆项匹配）',
    badgeCls: 'border-emerald-500/35 bg-emerald-500/10 text-emerald-400',
  },
  text: {
    title: '② 自由文本字段',
    subtitle: '表单 / 卡片 / 大纲 / 表格文本命中',
    badgeCls: 'border-amber/35 bg-amber/10 text-amber',
  },
  chapter: {
    title: '③ 正文草稿 / 已写章节',
    subtitle: '默认不勾选，请确认不会误改语气或同名异义词',
    badgeCls: 'border-ink-600 bg-ink-800 text-ink-300',
  },
}

export function EntityRenameModal({ open, plan, busy = false, onConfirmSync, onRenameOnly, onCancel }: Props) {
  const [checked, setChecked] = useState<Set<string>>(() => new Set())
  const [collapsed, setCollapsed] = useState<Set<RenameHitGroup>>(() => new Set())
  const [writeChangelog, setWriteChangelog] = useState(true)

  useEffect(() => {
    if (!open || !plan) return
    const initial = new Set<string>()
    for (const h of plan.structuredHits) if (h.defaultChecked) initial.add(h.id)
    for (const h of plan.textHits) if (h.defaultChecked) initial.add(h.id)
    for (const h of plan.chapterHits) if (h.defaultChecked) initial.add(h.id)
    setChecked(initial)
    // 正文分组默认折叠，避免大量章节把关键结构化引用压到视口外
    setCollapsed(plan.chapterHits.length > 0 && plan.structuredHits.length + plan.textHits.length > 0 ? new Set(['chapter']) : new Set())
    setWriteChangelog(true)
  }, [open, plan])

  const allHits = useMemo(() => {
    if (!plan) return []
    return [...plan.structuredHits, ...plan.textHits, ...plan.chapterHits]
  }, [plan])

  const selectedHits = useMemo(() => allHits.filter(h => checked.has(h.id)), [allHits, checked])

  if (!open || !plan) return null

  const toggleHit = (id: string) => {
    setChecked(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const setGroupAll = (hits: RenameHit[], on: boolean) => {
    setChecked(prev => {
      const next = new Set(prev)
      for (const h of hits) {
        if (on) next.add(h.id)
        else next.delete(h.id)
      }
      return next
    })
  }

  const toggleCollapse = (g: RenameHitGroup) => {
    setCollapsed(prev => {
      const next = new Set(prev)
      if (next.has(g)) next.delete(g)
      else next.add(g)
      return next
    })
  }

  const groups: { key: RenameHitGroup; hits: RenameHit[] }[] = [
    { key: 'structured', hits: plan.structuredHits },
    { key: 'text', hits: plan.textHits },
    { key: 'chapter', hits: plan.chapterHits },
  ]

  return (
    <Modal
      open
      onClose={() => { if (!busy) onCancel() }}
      title={`实体改名同步替换预览 · ${ENTITY_KIND_LABELS[plan.entityKind]}`}
      icon={<GitCompareArrows size={16} />}
      width={680}
      maxHeight="84vh"
    >
      <div className="space-y-3.5 text-12">
        {/* 旧名 → 新名总览 */}
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-ink-700 bg-ink-900/70 px-3 py-2.5">
          <span className="rounded bg-ink-800 px-2 py-0.5 text-ink-200 line-through decoration-danger/70">{plan.oldName}</span>
          <ArrowRight size={13} className="text-amber shrink-0" />
          <span className="rounded border border-amber/40 bg-amber/15 px-2 py-0.5 font-medium text-amber">{plan.newName}</span>
          <span className="ml-auto text-11 text-ink-400 tabular-nums">
            共命中 <b className="text-ink-100">{plan.totalHits}</b> 处 · 已选 <b className="text-amber">{selectedHits.length}</b> 处
          </span>
        </div>

        {plan.isShortTerm && (
          <div className="flex items-start gap-2 rounded-lg border border-amber/40 bg-amber/10 px-3 py-2 text-11 text-amber leading-relaxed">
            <AlertTriangle size={13} className="mt-0.5 shrink-0" />
            <span>旧名「{plan.oldName}」较短（≤2 字），自由文本与正文命中已默认取消勾选，避免误替换普通词语；结构化引用列仍可安全同步。</span>
          </div>
        )}

        {plan.skipped.length > 0 && (
          <div className="rounded-lg border border-amber/35 bg-ink-900/60 px-3 py-2 text-11 text-ink-300">
            <span className="text-amber font-medium">已跳过 {plan.skipped.length} 项：</span>
            {plan.skipped.slice(0, 6).map(s => `${s.tabLabel}·${s.recordTitle}（${s.reason}）`).join('；')}
            {plan.skipped.length > 6 ? '…' : ''}
          </div>
        )}

        {/* 分组命中列表 */}
        <div className="space-y-2.5">
          {groups.map(({ key, hits }) => {
            if (!hits.length) return null
            const meta = GROUP_META[key]
            const isClosed = collapsed.has(key)
            const pickedCount = hits.filter(h => checked.has(h.id)).length
            return (
              <section key={key} className="rounded-xl border border-ink-700 bg-ink-850 overflow-hidden">
                <div className="flex items-center gap-2 px-3 py-2 bg-ink-800/70 border-b border-ink-700/60">
                  <button
                    type="button"
                    onClick={() => toggleCollapse(key)}
                    className="flex-1 min-w-0 flex items-center gap-1.5 text-left"
                  >
                    {isClosed ? <ChevronRight size={13} className="text-ink-500 shrink-0" /> : <ChevronDown size={13} className="text-ink-500 shrink-0" />}
                    <span className="font-medium text-ink-100">{meta.title}</span>
                    <span className={`rounded border px-1.5 py-px text-10 tabular-nums shrink-0 ${meta.badgeCls}`}>
                      {pickedCount}/{hits.length}
                    </span>
                    <span className="hidden sm:inline text-10 text-ink-500 truncate ml-1">{meta.subtitle}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setGroupAll(hits, true)}
                    className="text-10 text-ink-300 hover:text-amber px-1.5 py-0.5 rounded hover:bg-ink-700/60 transition-colors shrink-0"
                  >
                    全选
                  </button>
                  <button
                    type="button"
                    onClick={() => setGroupAll(hits, false)}
                    className="text-10 text-ink-400 hover:text-ink-100 px-1.5 py-0.5 rounded hover:bg-ink-700/60 transition-colors shrink-0"
                  >
                    全不选
                  </button>
                </div>
                {!isClosed && (
                  <div className="max-h-52 overflow-y-auto divide-y divide-ink-700/45">
                    {hits.map(hit => {
                      const on = checked.has(hit.id)
                      return (
                        <label
                          key={hit.id}
                          className={`flex items-start gap-2.5 px-3 py-2 cursor-pointer transition-colors ${on ? 'bg-amber/5' : 'hover:bg-ink-800/45'}`}
                        >
                          <input
                            type="checkbox"
                            checked={on}
                            onChange={() => toggleHit(hit.id)}
                            className="mt-0.5 h-3.5 w-3.5 rounded border-ink-600 bg-ink-900 accent-amber cursor-pointer shrink-0"
                          />
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex flex-wrap items-center gap-1.5 text-11">
                              <span className="rounded bg-ink-800 border border-ink-700 px-1.5 py-px text-10 text-ink-300">{hit.tabLabel}</span>
                              <span className="font-medium text-ink-100 truncate max-w-[14rem]">{hit.recordTitle}</span>
                              <span className="text-ink-500">· {hit.fieldLabel}</span>
                              {hit.matchMode === 'token' && (
                                <span className="text-10 text-emerald-400/90">多选精确项</span>
                              )}
                              {hit.matchCount > 1 && (
                                <span className="text-10 text-amber tabular-nums">×{hit.matchCount}</span>
                              )}
                            </div>
                            <div className="text-11 leading-relaxed break-all text-ink-400">
                              <span className="text-ink-500 mr-1">改前：</span>{hit.beforeSnippet}
                            </div>
                            <div className="text-11 leading-relaxed break-all text-ink-200">
                              <span className="text-emerald-400/90 mr-1">改后：</span>{hit.afterSnippet}
                            </div>
                          </div>
                        </label>
                      )
                    })}
                  </div>
                )}
              </section>
            )
          })}
        </div>

        {/* 台账选项 */}
        <label className="flex items-center gap-2 text-11 text-ink-300 cursor-pointer pt-0.5">
          <input
            type="checkbox"
            checked={writeChangelog}
            onChange={e => setWriteChangelog(e.target.checked)}
            className="h-3.5 w-3.5 rounded border-ink-600 bg-ink-900 accent-amber cursor-pointer"
          />
          <span>同时在「运营维护 → 设定变更」自动登记一条台账记录</span>
        </label>

        {/* 底部三动作 */}
        <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-ink-700/70">
          <Button variant="bare" size="md" disabled={busy} onClick={onCancel}
            className="px-3 py-1.5 text-12 text-ink-400 hover:text-ink-100 transition-colors">
            取消改名
          </Button>
          <Button variant="secondary" size="md" disabled={busy} onClick={onRenameOnly}>
            仅修改当前名称，暂不同步
          </Button>
          <Button
            variant="primary"
            size="md"
            disabled={busy || selectedHits.length === 0}
            onClick={() => onConfirmSync(selectedHits, writeChangelog)}
          >
            {busy ? '同步中…' : `同步替换选中项（${selectedHits.length} 处）`}
          </Button>
        </div>
      </div>
    </Modal>
  )
}
