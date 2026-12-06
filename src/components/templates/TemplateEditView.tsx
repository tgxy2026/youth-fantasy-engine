/**
 * 模板管理 · 编辑视图（3.8.4 · C3/F5 从 TemplateManagerDialog 拆出）。
 *
 * 模板名称 / 名称字段 / 分组与字段 / 归档区。所有写入仍经调用方的 setDraft 落到本地草稿，
 * 真正落库只在「预览变更并采用」之后由迁移层执行。
 */
import { useMemo } from 'react'
import {
  Archive, ArchiveRestore, ArrowDown, ArrowUp, Check, Pencil, Plus, Trash2, X,
} from 'lucide-react'
import { Button } from '@/components/common/Button'
import {
  addGroup, fieldsOfGroup, moveField, moveGroup, orderedGroups,
  renameGroup, renameTemplate, restoreField, setNameField,
  type EditableFieldPatch,
} from '@/lib/templates/draftOps'
import type { TemplateDef } from '@/lib/templates/definition'
import type { EffectiveField, TemplateFieldPermissions, TemplateFieldType } from '@/lib/templates/types'
import TemplateFieldEditor, { TYPE_LABEL } from './TemplateFieldEditor'

const INPUT = 'w-full text-12 px-2 py-1.5 rounded-lg bg-ink-900 border border-ink-700 text-ink-100 outline-none focus:border-amber/50'

export type Editing = { kind: 'create'; groupId: string } | { kind: 'edit'; fieldId: string } | null

interface EditProps {
  draft: TemplateDef
  setDraft: (next: TemplateDef) => void
  categories: string[]
  editing: Editing
  setEditing: (e: Editing) => void
  editingGroup: { id: string; label: string } | null
  setEditingGroup: (g: { id: string; label: string } | null) => void
  newGroup: string | null
  setNewGroup: (v: string | null) => void
  patchField: (id: string, p: EditableFieldPatch) => void
  patchPerms: (id: string, p: Partial<TemplateFieldPermissions>) => void
  createField: (input: { label: string; type: TemplateFieldType; groupId: string }) => void
  removeGroupNow: (id: string) => void
  archiveNow: (f: EffectiveField) => void
}

export default function TemplateEditView({
  draft, setDraft, categories, editing, setEditing, editingGroup, setEditingGroup,
  newGroup, setNewGroup, patchField, patchPerms, createField, removeGroupNow, archiveNow,
}: EditProps) {
  const groups = orderedGroups(draft)
  const activeFields = draft.fields.filter(f => !f.archived)
  const archived = draft.fields.filter(f => f.archived)
  const builtinLabels = useMemo(
    () => draft.fields.filter(f => f.source === 'builtin').map(f => f.label),
    [draft.fields],
  )
  const editingField = editing?.kind === 'edit'
    ? draft.fields.find(f => f.id === editing.fieldId)
    : undefined

  return (
    <div className="space-y-4">
      <section className="grid grid-cols-2 gap-3">
        <label className="block">
          <span className="text-11 text-ink-400">模板名称（1–20 字）</span>
          <input
            className={`mt-1 ${INPUT}`}
            value={draft.name}
            maxLength={20}
            onChange={e => setDraft(renameTemplate(draft, e.target.value))}
          />
        </label>
        <label className="block">
          <span className="text-11 text-ink-400">名称字段（记录标题 / 卡片主名）</span>
          <select
            className={`mt-1 ${INPUT}`}
            value={draft.nameFieldId}
            onChange={e => setDraft(setNameField(draft, e.target.value))}
          >
            {activeFields.length === 0 && <option value="">（没有可用字段）</option>}
            {activeFields.map(f => <option key={f.id} value={f.id}>{f.label}</option>)}
          </select>
        </label>
      </section>

      {/* 分组 */}
      <section className="space-y-2">
        <div className="flex items-center justify-between">
          <h3 className="text-12 font-semibold text-ink-200 flex items-center gap-2">
            <span className="w-1 h-3.5 bg-amber rounded-full" />
            分组与字段（{groups.length} 个分组 · {activeFields.length} 个字段）
          </h3>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => setNewGroup('')}
            className="flex items-center gap-1.5"
          >
            <Plus size={12} /> 新增分组
          </Button>
        </div>

        {newGroup !== null && (
          <div className="flex items-center gap-2 rounded-lg border border-amber/30 bg-amber/5 px-3 py-2">
            <input
              className={INPUT}
              value={newGroup}
              maxLength={20}
              placeholder="分组名，例如「战斗数据」"
              onChange={e => setNewGroup(e.target.value)}
            />
            <Button
              variant="primary"
              size="sm"
              onClick={() => {
                const label = newGroup.trim()
                if (!label) return
                setDraft(addGroup(draft, label))
                setNewGroup(null)
              }}
            >
              创建
            </Button>
            <Button variant="secondary" size="sm" onClick={() => setNewGroup(null)}>取消</Button>
          </div>
        )}

        {groups.map((g, gi) => {
          const list = fieldsOfGroup(draft, g.id).filter(f => !f.archived)
          return (
            <div key={g.id} className="rounded-xl border border-ink-700 overflow-hidden">
              <div className="flex items-center gap-2 px-3 py-2 bg-ink-800/60 border-b border-ink-700">
                {editingGroup?.id === g.id ? (
                  <>
                    <input
                      className={INPUT}
                      value={editingGroup.label}
                      maxLength={20}
                      onChange={e => setEditingGroup({ id: g.id, label: e.target.value })}
                    />
                    <Button
                      variant="bare"
                      iconOnly
                      size="xs"
                      className="text-success"
                      onClick={() => {
                        const label = editingGroup.label.trim()
                        if (label) setDraft(renameGroup(draft, g.id, label))
                        setEditingGroup(null)
                      }}
                      title="保存分组名"
                    >
                      <Check size={12} />
                    </Button>
                    <Button variant="bare" iconOnly size="xs" onClick={() => setEditingGroup(null)} title="取消">
                      <X size={12} />
                    </Button>
                  </>
                ) : (
                  <>
                    <span className="text-12 font-medium text-ink-100">{g.label}</span>
                    <span className="text-10 text-ink-500">{list.length} 个字段</span>
                    <div className="ml-auto flex items-center gap-0.5">
                      <Button variant="bare" iconOnly size="xs" disabled={gi === 0}
                        onClick={() => setDraft(moveGroup(draft, g.id, -1))} title="分组上移">
                        <ArrowUp size={12} />
                      </Button>
                      <Button variant="bare" iconOnly size="xs" disabled={gi === groups.length - 1}
                        onClick={() => setDraft(moveGroup(draft, g.id, 1))} title="分组下移">
                        <ArrowDown size={12} />
                      </Button>
                      <Button variant="bare" iconOnly size="xs"
                        onClick={() => setEditingGroup({ id: g.id, label: g.label })} title="重命名分组">
                        <Pencil size={12} />
                      </Button>
                      <Button variant="bare" iconOnly size="xs" disabled={groups.length <= 1}
                        className="hover:text-danger" onClick={() => removeGroupNow(g.id)} title="删除分组（字段会移到第一个剩余分组）">
                        <Trash2 size={12} />
                      </Button>
                    </div>
                  </>
                )}
              </div>

              <ul className="divide-y divide-ink-700">
                {list.map((f, fi) => (
                  <li key={f.id} className="flex items-center gap-2 px-3 py-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="text-12 text-ink-100 truncate">{f.label}</span>
                        <span className="shrink-0 text-10 px-1.5 py-0.5 rounded bg-ink-900 border border-ink-700 text-ink-400">
                          {TYPE_LABEL[f.type]}
                        </span>
                        <span className="shrink-0 text-10 text-ink-600">
                          {f.source === 'builtin' ? '内置' : '自定义'}
                        </span>
                        {draft.nameFieldId === f.id && (
                          <span className="shrink-0 text-10 px-1.5 py-0.5 rounded bg-amber/15 border border-amber/30 text-amber">
                            名称字段
                          </span>
                        )}
                        {f.permissions.aiWrite && (
                          <span className="shrink-0 text-10 px-1.5 py-0.5 rounded bg-info/10 border border-info/30 text-info">
                            AI 可写
                          </span>
                        )}
                      </div>
                      {f.description && (
                        <div className="mt-0.5 text-10 text-ink-500 truncate" title={f.description}>{f.description}</div>
                      )}
                    </div>
                    <div className="shrink-0 flex items-center gap-0.5">
                      <Button variant="bare" iconOnly size="xs" disabled={fi === 0}
                        onClick={() => setDraft(moveField(draft, f.id, -1))} title="上移">
                        <ArrowUp size={12} />
                      </Button>
                      <Button variant="bare" iconOnly size="xs" disabled={fi === list.length - 1}
                        onClick={() => setDraft(moveField(draft, f.id, 1))} title="下移">
                        <ArrowDown size={12} />
                      </Button>
                      <Button variant="bare" iconOnly size="xs"
                        onClick={() => setEditing({ kind: 'edit', fieldId: f.id })} title="编辑字段">
                        <Pencil size={12} />
                      </Button>
                      <Button variant="bare" iconOnly size="xs"
                        className="hover:text-danger" onClick={() => archiveNow(f)}
                        title="归档（字段与已填内容保留，可恢复）">
                        <Archive size={12} />
                      </Button>
                    </div>
                  </li>
                ))}
                <li className="px-3 py-2">
                  <Button
                    variant="bare"
                    size="xs"
                    className="text-ink-400 hover:text-amber flex items-center gap-1"
                    onClick={() => setEditing({ kind: 'create', groupId: g.id })}
                  >
                    <Plus size={11} /> 在这个分组里加字段
                  </Button>
                </li>
              </ul>
            </div>
          )
        })}
      </section>

      {/* 字段编辑 / 新建 */}
      {editing?.kind === 'edit' && editingField && (
        <TemplateFieldEditor
          key={editingField.id}
          mode="edit"
          field={editingField}
          groups={groups}
          categories={categories}
          defaultGroupId={editingField.groupId}
          builtinLabels={builtinLabels}
          onPatch={p => patchField(editingField.id, p)}
          onPermissions={p => patchPerms(editingField.id, p)}
          onCreate={() => { /* 编辑模式不创建 */ }}
          onClose={() => setEditing(null)}
        />
      )}
      {editing?.kind === 'create' && (
        <TemplateFieldEditor
          key={`new-${editing.groupId}`}
          mode="create"
          groups={groups}
          categories={categories}
          defaultGroupId={editing.groupId}
          builtinLabels={builtinLabels}
          onPatch={() => { /* 创建模式只改本地表单 */ }}
          onPermissions={() => { /* 权限在建立后编辑 */ }}
          onCreate={createField}
          onClose={() => setEditing(null)}
        />
      )}

      {/* 归档区 */}
      {archived.length > 0 && (
        <details className="rounded-lg border border-ink-700 bg-ink-800/40 px-3 py-2">
          <summary className="text-11 text-ink-400 cursor-pointer">
            已归档（{archived.length}）· 字段与已填内容都还在，可随时恢复
          </summary>
          <ul className="mt-2 space-y-1.5">
            {archived.map(f => (
              <li key={f.id} className="flex items-center gap-2 text-12 text-ink-400">
                <span className="truncate">{f.label}</span>
                <span className="text-10 text-ink-600">{TYPE_LABEL[f.type]}</span>
                <Button
                  variant="bare"
                  size="xs"
                  className="ml-auto flex items-center gap-1 text-ink-400 hover:text-amber"
                  onClick={() => setDraft(restoreField(draft, f.id))}
                >
                  <ArchiveRestore size={11} /> 恢复
                </Button>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  )
}
