/**
 * 我的参考资料 · 文档列表（4.0 · Phase D · D-5 从 KnowledgeBasePanel 拆出）
 * 纯展示列表：启用勾选、类型/字数/索引状态/来源、标签与备注、行内元数据编辑、删除按钮。
 */
import { useState } from 'react'
import { FileText, Pencil, Trash2 } from 'lucide-react'
import { Button } from '@/components/common/Button'
import type { KbDoc } from '@/lib/search/knowledgeBase'

interface Props {
  docs: KbDoc[]
  running: boolean
  busy: boolean
  onToggle: (doc: KbDoc, on: boolean) => void
  onRemove: (doc: KbDoc) => void
  onUpdateMeta?: (doc: KbDoc, patch: { tags: string; source: string; note: string }) => Promise<boolean>
}

export default function KnowledgeDocList({ docs, running, busy, onToggle, onRemove, onUpdateMeta }: Props) {
  const [editingId, setEditingId] = useState('')
  const [sourceInput, setSourceInput] = useState('')
  const [tagsInput, setTagsInput] = useState('')
  const [noteInput, setNoteInput] = useState('')
  const [saving, setSaving] = useState(false)

  const startEdit = (d: KbDoc) => {
    setEditingId(d.id)
    setSourceInput(d.source ?? '')
    setTagsInput((d.tags ?? []).join('、'))
    setNoteInput(d.note ?? '')
  }

  const submitEdit = async (d: KbDoc) => {
    if (!onUpdateMeta || saving) return
    setSaving(true)
    try {
      const ok = await onUpdateMeta(d, {
        source: sourceInput,
        tags: tagsInput,
        note: noteInput,
      })
      if (ok) setEditingId('')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="space-y-2">
      {docs.map(d => {
        const isEditing = editingId === d.id
        return (
          <div key={d.id} className="bg-ink-800 border border-ink-700 rounded-lg px-3 py-2">
            <div className="flex items-center gap-2.5">
              <input
                type="checkbox"
                className="accent-amber shrink-0"
                checked={d.enabled}
                disabled={running || busy}
                onChange={e => onToggle(d, e.target.checked)}
                title={d.enabled ? '已启用：会被召回' : '未启用：不会被召回'}
                aria-label={`启用参考资料「${d.title}」`}
              />
              <FileText size={13} className={`shrink-0 ${d.enabled ? 'text-amber' : 'text-ink-600'}`} />
              <div className="min-w-0 flex-1">
                <div className={`text-12 truncate ${d.enabled ? 'text-ink-100' : 'text-ink-400'}`} title={d.title}>
                  {d.title}
                </div>
                <div className="text-10 text-ink-500">
                  {d.sourceType.toUpperCase()} · {d.chars.toLocaleString()} 字
                  {d.chunkCount > 0 ? ` · 已索引 ${d.chunkCount} 块` : ' · 未建索引'}
                  {d.source ? ` · 来源 ${d.source}` : ''}
                </div>
              </div>
              {onUpdateMeta && (
                <Button variant="icon-muted" size="xs" className="shrink-0"
                  disabled={running || busy || saving}
                  onClick={() => (isEditing ? setEditingId('') : startEdit(d))}
                  title="编辑来源 / 标签 / 备注" aria-label={`编辑「${d.title}」来源与标签`}>
                  <Pencil size={12} />
                </Button>
              )}
              <Button variant="icon-danger" size="xs" className="shrink-0"
                disabled={running} onClick={() => onRemove(d)} title="删除这篇及其索引">
                <Trash2 size={12} />
              </Button>
            </div>
            {d.tags && d.tags.length > 0 && (
              <div className="mt-1 flex flex-wrap gap-1 pl-6">
                {d.tags.map(t => (
                  <span key={t} className="rounded border border-ink-700 bg-ink-800/70 px-1.5 py-0.5 text-10 text-ink-300">{t}</span>
                ))}
              </div>
            )}
            {d.note && <div className="mt-1 pl-6 text-10 text-ink-500 break-words">{d.note}</div>}
            {isEditing && (
              <div className="mt-2 pl-6 pt-2 border-t border-ink-700/60 space-y-1.5">
                <div className="grid gap-1.5 sm:grid-cols-2">
                  <input
                    className="h-7 rounded border border-ink-700 bg-ink-950 px-2 text-11 text-ink-100 outline-none focus:border-amber/40"
                    placeholder="来源（如：第12章 · 雪夜）"
                    aria-label="编辑参考资料来源"
                    value={sourceInput}
                    onChange={e => setSourceInput(e.target.value)}
                    onKeyDown={e => {
                      if (e.key === 'Enter' && !e.nativeEvent.isComposing) void submitEdit(d)
                      else if (e.key === 'Escape') setEditingId('')
                    }}
                  />
                  <input
                    className="h-7 rounded border border-ink-700 bg-ink-950 px-2 text-11 text-ink-100 outline-none focus:border-amber/40"
                    placeholder="标签（逗号或顿号分隔）"
                    aria-label="编辑参考资料标签"
                    value={tagsInput}
                    onChange={e => setTagsInput(e.target.value)}
                    onKeyDown={e => {
                      if (e.key === 'Enter' && !e.nativeEvent.isComposing) void submitEdit(d)
                      else if (e.key === 'Escape') setEditingId('')
                    }}
                  />
                </div>
                <div className="flex items-center gap-1.5">
                  <input
                    className="h-7 flex-1 rounded border border-ink-700 bg-ink-950 px-2 text-11 text-ink-100 outline-none focus:border-amber/40"
                    placeholder="备注（可选，≤200 字）"
                    aria-label="编辑参考资料备注"
                    value={noteInput}
                    onChange={e => setNoteInput(e.target.value)}
                    onKeyDown={e => {
                      if (e.key === 'Enter' && !e.nativeEvent.isComposing) void submitEdit(d)
                      else if (e.key === 'Escape') setEditingId('')
                    }}
                  />
                  <Button variant="primary" size="xs" disabled={saving} onClick={() => void submitEdit(d)}>
                    {saving ? '保存中…' : '保存'}
                  </Button>
                  <Button variant="bare" size="xs" disabled={saving} onClick={() => setEditingId('')}>
                    取消
                  </Button>
                </div>
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}
