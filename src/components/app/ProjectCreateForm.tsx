/**
 * 项目中心 · 新建项目表单（3.8.4 · C1/F5 从 ProjectHub 拆出）。
 *
 * 纯展示 + 表单回调：新建态、封面拖拽区、项目形态、题材、书名与创建按钮。
 * 表单状态、图片读取与创建动作都留在 ProjectHub —— 这里只负责把界面画出来。
 */
import type { Dispatch, RefObject, SetStateAction } from 'react'
import { X, ImageIcon, ListChecks } from 'lucide-react'
import { Button } from '@/components/common/Button'
import HelpPopover from '@/components/common/HelpPopover'
import SafeImage from '@/components/common/SafeImage'
import { DropOverlay, type ImageDropApi } from '@/components/common/ImageDropZone'
import { GenrePackSelect } from '@/components/creative/GenrePackSelect'
import { DEFAULT_IDS, LOCKED_IDS } from '@/lib/schema'
import type { GenrePack } from '@/lib/schemaTemplates/index'
import { PROJECT_PRESETS, collectionProjectSpec, type ProjectShape } from '@/lib/app/projectPresets'
import type { CollectionKind } from '@/lib/types'
import CoverAiButton from '@/components/illustration/CoverAiButton'

export type ProjectKind = 'full' | 'custom'

export interface CreateFormValue {
  name: string
  cover: string
  projectType: ProjectKind
  features: string[]
  genre: GenrePack
  /** 4.1.0 作品形态：novel=普通单部长篇；short-story / essay=合集（不走完整/自定义选择） */
  shape: ProjectShape
}

/** 作品形态选项（新建表单第一选择；合集与普通项目互斥） */
const SHAPES: { value: ProjectShape; label: string; desc: string }[] = [
  { value: 'novel', label: '长篇小说', desc: '一本书一个项目 · 完整 / 自定义功能' },
  { value: 'short-story', label: '短篇小说合集', desc: '一个项目多篇 · 每篇独立角色与世界观设定' },
  { value: 'essay', label: '散文·诗歌合集', desc: '一个项目多篇 · 支持篇下分小节' },
]

function collectionOfShape(shape: ProjectShape): CollectionKind | null {
  return shape === 'novel' ? null : shape
}

export default function ProjectCreateForm({
  form,
  setForm,
  busy,
  onCreate,
  onClose,
  onRequestFeatures,
  dropCover,
  coverInputRef,
  onPickCover,
}: {
  form: CreateFormValue
  setForm: Dispatch<SetStateAction<CreateFormValue>>
  busy: boolean
  onCreate: () => void
  onClose: () => void
  onRequestFeatures: (initial: string[]) => void
  dropCover: ImageDropApi
  coverInputRef: RefObject<HTMLInputElement | null>
  onPickCover: (file: File) => void
}) {
  return (
    <div className="mb-6 rounded-2xl border border-amber/30 bg-ink-850/92 backdrop-blur-md p-6 ws-surface page-enter">
      <div className="flex items-center justify-between mb-4">
        <h3 className="text-14 font-semibold text-ink-100">新建项目</h3>
        <Button variant="icon-muted" onClick={onClose} title="关闭" aria-label="关闭"><X size={16} /></Button>
      </div>
      <div className="flex flex-col sm:flex-row gap-5">
        {/* 封面上传（也可把图片直接拖到这张封面位上） */}
        <div className="relative shrink-0" {...dropCover.dropProps}>
          <Button variant="bare"
            onClick={() => coverInputRef.current?.click()}
            className="group relative w-[88px] h-[123px] rounded-lg border border-dashed border-ink-600 hover:border-amber/50 overflow-hidden transition-colors flex items-center justify-center"
            title="上传封面（可选，2MB 以内；也可以把图片直接拖到这里）"
          >
            {form.cover ? (
              <>
                <SafeImage src={form.cover} alt="封面预览" retry={false} className="w-full h-full object-cover" />
                <span
                  onClick={e => { e.stopPropagation(); setForm(f => ({ ...f, cover: '' })) }}
                  className="absolute top-1 right-1 p-0.5 rounded bg-ink-900/85 text-ink-100 border border-ink-600/70 opacity-0 group-hover:opacity-100 transition-opacity hover:bg-ink-900"
                  title="移除封面"
                >
                  <X size={11} />
                </span>
              </>
            ) : (
              <div className="flex flex-col items-center gap-1.5 text-ink-500 group-hover:text-amber/70 transition-colors">
                <ImageIcon size={20} />
                <span className="text-10">上传封面</span>
              </div>
            )}
          </Button>
          {dropCover.dragging && <DropOverlay compact label="松开上传" />}
          <input
            ref={coverInputRef}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={e => {
              const f = e.target.files?.[0]
              if (f) onPickCover(f)
              e.target.value = ''
            }}
          />
          <div className="mt-1.5"><CoverAiButton targetKey="cover-create" projectName={form.name} currentImage={form.cover} label="AI 封面" compact onApplied={dataUrl => setForm(f => ({ ...f, cover: dataUrl }))} /></div>
        </div>
        {/* 书名 + 创建 */}
        <div className="flex-1 flex flex-col gap-3 min-w-0">
          {/* 作品形态（4.1.0）：普通长篇小说 / 短篇小说合集 / 散文·诗歌合集 */}
          <div>
            <label className="text-11 text-ink-400 mb-1 block">作品形态</label>
            <div className="flex flex-col sm:flex-row gap-2">
              {SHAPES.map(opt => {
                const active = form.shape === opt.value
                return (
                  <Button
                    variant="toggle"
                    selected={active}
                    key={opt.value}
                    type="button"
                    onClick={() => {
                      const kind = collectionOfShape(opt.value)
                      if (kind) {
                        const spec = collectionProjectSpec(kind)
                        setForm(f => ({ ...f, shape: opt.value, projectType: 'custom', features: [...spec.features] }))
                      } else {
                        setForm(f => ({ ...f, shape: 'novel', projectType: f.shape === 'novel' ? f.projectType : 'full', features: f.shape === 'novel' ? f.features : [] }))
                      }
                    }}
                    className="flex-1 text-left px-3 py-2 rounded-lg border hover:border-ink-500"
                    title={opt.desc}
                  >
                    <div className="text-12 font-medium">{opt.label}</div>
                    <div className="text-10 text-ink-500 mt-0.5">{opt.desc}</div>
                  </Button>
                )
              })}
            </div>
            {form.shape !== 'novel' && (
              <p className="mt-2 text-10 text-ink-500 leading-relaxed">
                {form.shape === 'short-story'
                  ? '短篇小说合集：一个项目里建多个篇目；角色卡、人物关系、世界观等设定只属于当前篇目，篇目之间互不可见，AI 也只读取当前篇目。'
                  : '散文·诗歌合集：一个项目里可按主题建多个篇目，每个篇目下支持新建多个小节（也可单篇直接写），只保留写作、阅读与既有基础功能页签，不提供角色 / 关系 / 世界观等设定页签。'}
              </p>
            )}
          </div>
          {/* 项目形态：完整 / 自定义（仅普通长篇小说；合集形态走独立的可见性规则） */}
          {form.shape === 'novel' && (
          <div>
            <label className="text-11 text-ink-400 mb-1 block flex items-center gap-1">项目形态
              <HelpPopover title="项目形态怎么选" width="23rem" size={11}>
                {'新建时选择完整项目或自定义项目。自定义项目创建后可在「编辑项目」调整功能清单。\n\n· 完整项目：功能最全，适合中长篇连载——含全部设定表（力量体系、人物关系、国家 / 地理 / 种族 / 物品设定、历史事件、伏笔、时间脉络、知情权限、分卷大纲、设定变更等）与灵感 / 检查工具；\n· 自定义项目：从完整项目功能全集里自由勾选要启用的模块（工作面板里的「写作面板 / 模型设置 / 使用指南 / 关于打赏」、正文写作，以及灵感工具里的「灵感启发 / 素材资料 / 检查工具」为必选、不可取消，拆书与创意写作默认不勾选、需要时单独勾上；备份与恢复 / 全文检索 / 设定检索为全局基础设施、始终常开（不进入清单、不可取消）；其余模块自由勾选）。拿不准就选「完整项目」，用不到的模块不填即可。'}
              </HelpPopover>
            </label>
            <div className="flex flex-col sm:flex-row gap-2">
              {([
                { v: 'full' as const, label: '完整项目', desc: '适合中长篇连载·功能最完整，开箱即用' },
                { v: 'custom' as const, label: '自定义项目', desc: '从功能全集里自由勾选要启用的模块' },
              ]).map(opt => {
                const active = form.projectType === opt.v
                return (
                  <Button variant="toggle" selected={active}
                    key={opt.v}
                    type="button"
                    onClick={() => {
                      if (opt.v === 'custom' && form.projectType !== 'custom') {
                        setForm(f => ({ ...f, projectType: 'custom', features: [] }))
                        onRequestFeatures(DEFAULT_IDS)
                      } else {
                        setForm(f => ({ ...f, projectType: opt.v }))
                      }
                    }}
                    className="flex-1 text-left px-3 py-2 rounded-lg border hover:border-ink-500"
                    title={opt.desc}
                  >
                    <div className="text-12 font-medium">{opt.label}</div>
                    <div className="text-10 text-ink-500 mt-0.5">{opt.desc}</div>
                  </Button>
                )
              })}
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <span className="text-10 text-ink-500">快捷预设：</span>
              {PROJECT_PRESETS.filter(preset => preset.projectType === 'custom').map(preset => (
                <Button
                  key={preset.id}
                  variant="secondary"
                  size="xs"
                  type="button"
                  title={preset.description}
                  onClick={() => setForm(f => ({ ...f, projectType: 'custom', features: [...preset.features] }))}
                >
                  {preset.name}
                </Button>
              ))}
              <span className="text-10 text-ink-600">套用后仍可点「选择功能模块」微调</span>
            </div>
            {form.projectType === 'custom' && (
              <div className="mt-2 flex items-center gap-2 flex-wrap">
                <Button variant="secondary" type="button" onClick={() => onRequestFeatures(form.features.length ? form.features.filter(id => !LOCKED_IDS.includes(id)) : DEFAULT_IDS)} className="flex items-center gap-1.5 rounded-lg transition-colors">
                  <ListChecks size={13} /> {form.features.length ? `已选 ${form.features.length} 个功能 · 重新选择` : '选择功能模块'}
                </Button>
                {form.features.length > 0 && (
                  <span className="text-11 text-ink-500">含必选模块与依赖自动带入项，共 {form.features.length} 项</span>
                )}
              </div>
            )}
          </div>
          )}
          {/* 作品题材（2.7.1 建 · 2.7.2 改口径）：只决定各页签里的字段名与示例怎么写。
              🔴 2.7.2 主人定案：题材**不再决定页签显隐**（完整项目全部显示、自定义项目按勾选），
                 也不在页签里提供切换（改题材回项目管理页「编辑项目」）。 */}
          <div>
            <label className="text-11 text-ink-400 mb-1 flex items-center gap-1">作品题材
              <HelpPopover title="作品题材怎么选" width="23rem" size={11}>
                {'题材会改变适用表单的填写说明与示例。\n\n'
                  + '· 选「历史古代」，「政治架构」里的示例会是「九品十八级、府兵制、刑部大理寺」；\n'
                  + '· 选「科幻末世」，同一批字段的示例会变成「联交所、行星防卫军、生态舱配给」。\n\n'
                  + '📌 它「不影响页签数量」 —— 完整项目的《开书定位》七个页签全部显示；'
                  + '自定义项目则按你在「功能模块」里勾的来。\n'
                  + '📌 选错了不要紧：回项目中心「编辑项目」能改，填过的内容不会丢（换题材只换示例，不动字段名）。\n\n'
                  + '它「默认不会告诉 AI」 —— 题材不进模型看到的资料，AI 不会因为看到「类型：都市异能」'
                  + '就照题材套路发挥。想让它知道：回「编辑项目」打开「把作品题材告诉 AI」，'
                  + '或直接填《作品信息》页的「类型赛道」字段（当任务带入作品信息时，可按资料范围发送你填的描述）。'}
              </HelpPopover>
            </label>
            <GenrePackSelect value={form.genre} onChange={g => setForm(f => ({ ...f, genre: g }))} className="w-full" />
          </div>
          <div className="flex-1">
            <label htmlFor="create-project-name" className="text-11 text-ink-400 mb-1 block">{form.shape === 'novel' ? '书名' : '合集名称'} *</label>
            <input
              id="create-project-name"
              value={form.name}
              onChange={e => setForm({ ...form, name: e.target.value })}
              onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) onCreate() }}
              placeholder={form.shape === 'novel' ? '给这本书起个名字，其他信息之后随时可以补' : form.shape === 'short-story' ? '给这本短篇合集起个名字，创建后再逐篇新建篇目' : '给这本散文·诗歌合集起个名字'}
              autoFocus
              className="w-full text-13"
            />
          </div>
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <Button onClick={onCreate}
              disabled={busy} variant="primary" solid size="md">
              {busy ? '创建中…' : '创建并进入项目'}
            </Button>
            <Button variant="secondary" size="md" onClick={onClose}>
              取消
            </Button>
          </div>
        </div>
      </div>
    </div>
  )
}
