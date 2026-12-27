import Panel from '@/components/common/Panel'
import { useEffect, useMemo, useState } from 'react'
import { useSaveHotkey } from '@/lib/app/useSaveHotkey'
import { UNSAVED_CHANGES_HINT } from '@/lib/constants'
import { MessageSquareCode, RotateCcw, X } from 'lucide-react'
import { Button } from '@/components/common/Button'
import HelpPopover from '@/components/common/HelpPopover'
import { showToast } from '@/components/dialogs/dialogs'
import { foldVh } from '@/lib/settings/theme'
import { usePersistedSet } from '@/lib/settings/uiPrefs'
import {
  listPrompts, savePromptOverride, resetPromptOverride, resetAllPromptOverrides,
  PROMPT_GROUPS, type PromptEntry, type PromptGroup,
} from '@/lib/ai/promptSettings'

/**
 * 「AI 提示词」设置板块（4.0.0 F-02 紧凑化改造）：
 * · 45 条提示词按分组排成紧凑 toggle 标签网格（默认全部收起，一屏扫完）；
 * · 点击某标签在底部展开**唯一一个**详情编辑器（再点收起）；
 * · 保留多条目草稿 drafts 互不覆盖、Ctrl+S 保存当前编辑条目、逐条还原出厂与「全部还原出厂」。
 */
export default function AIPromptSettings({ refreshKey = 0 }: { refreshKey?: number }) {
  const [entries, setEntries] = useState<PromptEntry[]>(() => listPrompts())
  const [drafts, setDrafts] = useState<Record<string, string>>({})

  // aiTasks 已移出冷启动首屏；打开「AI 提示词」设置页时按需触发登记并刷新列表
  useEffect(() => {
    let alive = true
    void import('@/lib/ai/aiTasks').then(() => {
      if (alive) setEntries(listPrompts())
    }).catch(() => {})
    return () => { alive = false }
  }, [])
  // 仍走 prompt-expanded 集合键（兼容 uiPrefs 约定：空集合 = 全部收起；单选时集合最多 1 个 id）
  const [expandedPrompts, updateExpandedPrompts] = usePersistedSet('prompt-expanded')
  const [busy, setBusy] = useState(false)
  const [editingId, setEditingId] = useState('')

  const reload = (opts?: { dropAllDrafts?: boolean }) => {
    setEntries(listPrompts())
    if (opts?.dropAllDrafts) setDrafts({})
  }

  const dropDraft = (id: string) => {
    setDrafts((d) => {
      if (!(id in d)) return d
      const next = { ...d }
      delete next[id]
      return next
    })
  }
  useEffect(() => { reload() }, [refreshKey])

  const grouped = useMemo(() => {
    const map = new Map<PromptGroup, PromptEntry[]>()
    for (const g of PROMPT_GROUPS) {
      const list = entries.filter(e => e.group === g)
      if (list.length) map.set(g, list)
    }
    return [...map.entries()]
  }, [entries])

  const changedCount = entries.filter(e => e.overridden).length
  const dirtyCount = entries.filter(e => drafts[e.id] !== undefined && drafts[e.id] !== e.text).length

  // 取集合中第一个有效条目作为当前展开的唯一编辑器
  const selectedEntry = useMemo(
    () => entries.find(e => expandedPrompts.has(e.id)) ?? null,
    [entries, expandedPrompts],
  )

  const toggleEntry = (id: string) => {
    updateExpandedPrompts(prev => {
      if (prev.has(id)) return new Set()
      return new Set([id])
    })
  }

  const save = async (e: PromptEntry) => {
    const text = drafts[e.id] ?? e.text
    if (!text.trim()) { showToast('提示词不能为空', 'error'); return }
    setBusy(true)
    try {
      await savePromptOverride(e.id, text)
      dropDraft(e.id)
      reload()
      showToast('已保存，下一次调用即生效')
    } catch (err) {
      showToast('保存失败：' + (err instanceof Error ? err.message : String(err)), 'error')
    } finally { setBusy(false) }
  }

  const reset = async (e: PromptEntry) => {
    setBusy(true)
    try {
      await resetPromptOverride(e.id)
      dropDraft(e.id)
      reload()
      showToast(`「${e.name}」已还原为出厂设置`)
    } catch (err) {
      showToast('还原失败：' + (err instanceof Error ? err.message : String(err)), 'error')
    } finally { setBusy(false) }
  }

  const resetAll = async () => {
    setBusy(true)
    try {
      await resetAllPromptOverrides()
      reload({ dropAllDrafts: true })
      showToast('全部提示词已还原为出厂设置')
    } catch (err) {
      showToast('还原失败：' + (err instanceof Error ? err.message : String(err)), 'error')
    } finally { setBusy(false) }
  }

  const editingEntry = (editingId ? entries.find(e => e.id === editingId) : undefined) ?? selectedEntry ?? undefined
  const editingDirty = !!editingEntry
    && drafts[editingEntry.id] !== undefined
    && drafts[editingEntry.id] !== editingEntry.text
  const saveScope = useSaveHotkey(() => { if (editingEntry) void save(editingEntry) }, editingDirty && !busy)

  return (
    <Panel data-save-scope={saveScope} className="!p-4 md:!p-5">
      <div className="flex flex-wrap items-center gap-2 mb-3">
        <h2 className="text-14 font-semibold text-ink-100 flex items-center gap-2">
          <MessageSquareCode size={14} className="text-amber" /> AI 提示词
        </h2>
        <span className="text-11 text-ink-500 ws-num">共 {entries.length} 条</span>
        {changedCount > 0 && (
          <span className="rounded border border-amber/30 bg-amber/15 px-1.5 py-0.5 text-11 text-amber ws-num">
            已改 {changedCount} 条
          </span>
        )}
        {dirtyCount > 0 && (
          <span className="rounded border border-amber/40 bg-amber/10 px-1.5 py-0.5 text-11 text-amber ws-num">
            待存 {dirtyCount} 条
          </span>
        )}
        <HelpPopover title="AI 提示词怎么改" width="24rem">
          {'这里列出各 AI 功能「内置的提示词全文」 —— 它们原本写死在程序里，现在可以直接改。\n\n【怎么使用】点击任意分组里的标签即可在下方展开该条的编辑器；再次点击收起。未保存的草稿在切换标签后仍会保留。\n\n【改坏了怎么办】每条都有「还原出厂」；底部「全部还原出厂」一次恢复所有。保存的只是「你改过的那些」，出厂原文永远在程序里，不会被覆盖。\n\n⚠️ 两件事别在这里改：\n· 「酒馆模式的扮演协议」 —— 在「酒馆模式 → 控制面板」里改；\n· 「提示词的骨架结构」（比如要求返回 JSON 的格式约定）—— 改坏了会解析不出结果。'}
        </HelpPopover>
        <div className="ml-auto">
          <Button size="xs" variant="secondary" disabled={changedCount === 0 || busy} onClick={() => void resetAll()}>
            全部还原出厂
          </Button>
        </div>
      </div>

      {/* 按分组紧凑标签矩阵 */}
      <div className="space-y-2.5">
        {grouped.map(([group, list]) => (
          <div key={group} className="flex flex-col sm:flex-row sm:items-start gap-1.5 sm:gap-3">
            <div className="flex items-center gap-1.5 sm:w-28 shrink-0 pt-1">
              <span className="text-11 font-semibold text-ink-200">{group}</span>
              <span className="text-11 text-ink-500 ws-num">{list.length}</span>
            </div>
            <div className="flex flex-1 flex-wrap gap-1.5 min-w-0">
              {list.map(e => {
                const isCollapsed = !expandedPrompts.has(e.id)
                const isSelected = selectedEntry?.id === e.id && !isCollapsed
                const isDirty = drafts[e.id] !== undefined && drafts[e.id] !== e.text
                return (
                  <Button
                    key={e.id}
                    variant="toggle"
                    size="xs"
                    selected={isSelected}
                    aria-pressed={isSelected}
                    title={e.note || e.name}
                    onClick={() => toggleEntry(e.id)}
                    className="gap-1"
                  >
                    {(e.overridden || isDirty) && (
                      <span
                        className={`w-1.5 h-1.5 rounded-full shrink-0 ${isDirty ? 'bg-amber' : 'bg-amber/70'}`}
                        aria-hidden
                      />
                    )}
                    <span>{e.name}</span>
                    {isDirty && <span className="text-amber">*</span>}
                  </Button>
                )
              })}
            </div>
          </div>
        ))}

        {entries.length === 0 && (
          <p className="text-12 text-ink-500">暂无可编辑的提示词（尚未登记）。</p>
        )}
      </div>

      {/* 唯一详情编辑器 */}
      {selectedEntry ? (() => {
        const e = selectedEntry
        const draft = drafts[e.id] ?? e.text
        const dirty = draft !== e.text
        return (
          <div className="mt-4 rounded-xl border border-amber/30 yfe-surface-3 p-3.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-11 px-1.5 py-0.5 rounded border border-ink-700 bg-ink-800/70 text-ink-300">{e.group}</span>
              <span className="text-13 font-semibold text-ink-100">{e.name}</span>
              {e.overridden && (
                <span className="rounded border border-amber/30 bg-amber/15 px-1.5 py-0.5 text-11 text-amber">已改过</span>
              )}
              <Button size="xs" variant="secondary" className="ml-auto" onClick={() => updateExpandedPrompts(() => new Set())}>
                <X size={11} /> 收起
              </Button>
            </div>
            {e.note && <p className="mt-1.5 text-11 text-ink-400 leading-relaxed">{e.note}</p>}
            <textarea
              value={draft}
              onChange={ev => { setEditingId(e.id); setDrafts(d => ({ ...d, [e.id]: ev.target.value })) }}
              spellCheck={false}
              className="mt-2.5 w-full rounded-md border border-ink-700 bg-ink-950 px-2.5 py-2 text-12 text-ink-100 leading-relaxed outline-none focus:border-amber/50 font-mono"
              style={{ height: foldVh('32vh'), minHeight: 140 }}
            />
            <div className="mt-2.5 flex flex-wrap items-center gap-2">
              <Button size="sm" variant="primary" disabled={!dirty || busy} onClick={() => void save(e)}>
                保存
              </Button>
              <Button size="sm" variant="secondary" disabled={!e.overridden || busy} onClick={() => void reset(e)}>
                <RotateCcw size={11} /> 还原出厂
              </Button>
              {dirty && <span className="text-11 text-amber">{UNSAVED_CHANGES_HINT}</span>}
              <span className="ml-auto text-11 text-ink-500 ws-num">
                {draft.length} 字 · 出厂 {e.defaultText.length} 字
              </span>
            </div>
          </div>
        )
      })() : (
        <p className="mt-3 pt-2.5 border-t border-ink-700/50 text-11 text-ink-500">
          点击上方任意提示词标签即可查看与编辑全文；保存的只有你改动过的条目，出厂原文始终保留。
        </p>
      )}
    </Panel>
  )
}
