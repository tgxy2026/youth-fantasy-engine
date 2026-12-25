/**
 * 项目中心 · 编辑项目弹窗（3.8.4 · C1/F5 从 ProjectHub 拆出）。
 *
 * 纯展示 + 表单回调：封面、书名、题材、「把作品题材告诉 AI」、自定义项目的功能模块入口。
 * 表单状态、题材读回与保存动作都留在 ProjectHub。
 */
import type { Dispatch, RefObject, SetStateAction } from 'react'
import { X, ImageIcon, Pencil, Check, ListChecks } from 'lucide-react'
import { Modal } from '@/components/dialogs/Modal'
import { Button } from '@/components/common/Button'
import HelpPopover from '@/components/common/HelpPopover'
import SafeImage from '@/components/common/SafeImage'
import { DropOverlay, type ImageDropApi } from '@/components/common/ImageDropZone'
import { GenrePackSelect } from '@/components/creative/GenrePackSelect'
import { LOCKED_IDS } from '@/lib/schema'
import type { GenrePack } from '@/lib/schemaTemplates/index'
import type { CollectionKind } from '@/lib/types'
import type { ProjectKind } from '@/components/app/ProjectCreateForm'
import CoverAiButton from '@/components/illustration/CoverAiButton'

export interface EditFormValue {
  name: string
  cover: string
  genre: GenrePack
  projectType: ProjectKind
  features: string[]
  genreToAI: boolean
}

export default function ProjectEditDialog({
  form,
  setForm,
  projectName,
  busy,
  onCancel,
  onSave,
  onRequestFeatures,
  dropCover,
  coverInputRef,
  onPickCover,
  collectionKind = null,
}: {
  form: EditFormValue
  collectionKind?: CollectionKind | null
  setForm: Dispatch<SetStateAction<EditFormValue>>
  projectName: string | null
  busy: boolean
  onCancel: () => void
  onSave: () => void
  onRequestFeatures: (initial: string[]) => void
  dropCover: ImageDropApi
  coverInputRef: RefObject<HTMLInputElement | null>
  onPickCover: (file: File) => void
}) {
  return (
    <Modal
      open
      onClose={onCancel}
      title={`编辑项目${projectName ? ` · ${projectName}` : ''}`}
      icon={<Pencil size={15} className="text-amber" />}
      width="lg"
      accent="amber"
      footer={
        <>
          <Button variant="secondary" size="md" onClick={onCancel}>
            取消
          </Button>
          <Button onClick={onSave} disabled={busy} variant="primary" solid size="md">
            <Check size={14} /> 保存修改
          </Button>
        </>
      }
    >
      <div className="flex flex-col sm:flex-row items-start gap-5">
        <div className="relative shrink-0" {...dropCover.dropProps}>
          <Button
            variant="bare"
            onClick={() => coverInputRef.current?.click()}
            className="group/cover relative w-[108px] h-[156px] rounded-lg border border-dashed border-ink-600 hover:border-amber/50 overflow-hidden transition-colors flex items-center justify-center shrink-0"
            title="上传封面（可选，2MB 以内；也可以把图片直接拖到这里）"
          >
            {form.cover ? (
              <>
                <SafeImage src={form.cover} alt="封面预览" retry={false} className="w-full h-full object-cover" />
                <span
                  onClick={e => { e.stopPropagation(); setForm(f => ({ ...f, cover: '' })) }}
                  className="absolute top-1 right-1 p-0.5 rounded bg-ink-900/85 text-ink-100 border border-ink-600/70 opacity-0 group-hover/cover:opacity-100 transition-opacity hover:bg-ink-900"
                  title="移除封面"
                >
                  <X size={11} />
                </span>
              </>
            ) : (
              <div className="flex flex-col items-center gap-1.5 text-ink-500 group-hover/cover:text-amber/70 transition-colors">
                <ImageIcon size={18} />
                <span className="text-10">上传封面</span>
              </div>
            )}
          </Button>
          {dropCover.dragging && <DropOverlay compact radius="rounded-lg" label="松开上传" />}
          <div className="mt-1.5"><CoverAiButton targetKey="cover-edit" projectName={form.name || projectName || ''} currentImage={form.cover} label="AI 封面" compact onApplied={dataUrl => setForm(f => ({ ...f, cover: dataUrl }))} /></div>
        </div>
        <input
          ref={coverInputRef}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={e => { const f = e.target.files?.[0]; if (f) onPickCover(f); e.target.value = '' }}
        />
        <div className="min-w-0 flex-1 w-full">
          {/* 🔴 3.2.2（审计 U2）：看得见 ≠ 有名称 —— label 必须用 htmlFor 真正关联到输入框 */}
          <label htmlFor="edit-project-name" className="text-11 text-ink-400 mb-1 block">{collectionKind ? '合集名称 *' : '书名 *'}</label>
          <input
            id="edit-project-name"
            value={form.name}
            onChange={e => setForm(f => ({ ...f, name: e.target.value }))}
            onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) onSave() }}
            autoFocus
            className="w-full text-13"
          />
          {/* 🔴 2.7.2：题材改到这里（页签里已没有切换入口，这里是老项目的唯一改法）。
              只影响各页签里的字段说明与示例怎么写，不影响页签数量；填过的内容不会丢。 */}
          <label className="text-11 text-ink-400 mt-3 mb-1 block">作品题材</label>
          <GenrePackSelect
            value={form.genre}
            onChange={g => setForm(f => ({ ...f, genre: g }))}
            className="w-full"
          />
          {/* 3.0 · 社区反馈：题材此前会**无条件**混进 AI 上下文（「类型：都市异能」），
              而它的定位只是「决定各页签字段名与示例」。现在默认不注入，想要就显式打开。 */}
          <label className="mt-3 inline-flex items-center gap-2 text-12 text-ink-300 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={form.genreToAI}
              onChange={e => setForm(f => ({ ...f, genreToAI: e.target.checked }))}
              className="m-0 h-3.5 w-3.5 shrink-0 accent-amber"
            />
            <span className="inline-flex items-center gap-1 leading-none">
              <span>把作品题材告诉 AI</span>
              <HelpPopover title="把作品题材告诉 AI" width="22rem" size={12}>
                {'默认「不告诉」。\n\n'
                  + '· 关（默认）：题材只决定各页签里的字段名 / 说明 / 示例怎么写，'
                  + '不会出现在发给模型的资料里 —— AI 不会因为看到「类型：都市异能」就照题材套路发挥。\n'
                  + '· 开：发给模型的「作品概览」里会多一行「类型：都市异能」。'
                  + '适合希望 AI 明确知道赛道 / 题材常识的场合。\n\n'
                  + '📌 想要更具体的题材描述，推荐填《作品信息》页的「类型赛道」字段'
                  + '（例如「东方玄幻·升级流」）—— 那是你自己写的，会随设定资料照常发给 AI，'
                  + '比四字包名信息量大得多，也不受这个开关影响。'}
              </HelpPopover>
            </span>
          </label>
        </div>
      </div>
      {form.projectType === 'custom' && !collectionKind && (
        <div className="mt-4 pt-3.5 border-t border-ink-700/60">
          <div className="text-11 text-ink-400 mb-1.5 flex items-center gap-1">功能模块
            <HelpPopover title="自定义项目功能" width="20rem" size={11}>
              {'勾选 / 取消勾选要启用的功能模块。必选模块（工作面板里的写作面板 / 模型设置 / 使用指南 / 关于打赏，正文写作，灵感工具下的灵感启发 / 素材资料 / 检查工具）与依赖自动带入的模块不可取消；其余模块（含拆书、创意写作）自由调整。修改后点击「保存修改」生效。'}
            </HelpPopover>
          </div>
          <Button variant="secondary" type="button" onClick={() => onRequestFeatures(form.features.filter(id => !LOCKED_IDS.includes(id)))} className="flex items-center gap-1.5 rounded-lg transition-colors">
            <ListChecks size={13} /> 已启用 {form.features.length} 个功能 · 编辑功能
          </Button>
        </div>
      )}
    </Modal>
  )
}
