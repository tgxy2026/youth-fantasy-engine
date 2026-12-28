/**
 * 大纲页 · 页头与工具条（3.8.4 · C1/F5 从 OutlineSheet 拆出）。
 *
 * 只负责标题 / 说明 / 保存状态 / 字段与功能入口 / 填写进度条；
 * 所有状态与动作仍由 OutlineSheet 持有并通过回调传入。
 */
import {
  Plus, Save, Check, Layers, Sparkles, Wand2, Globe2,
} from 'lucide-react'
import type { CardRecord, TabDef } from '@/lib/types'
import HelpPopover from '@/components/common/HelpPopover'
import { PAGE_DESCRIPTION_CLASS, PAGE_HEADER_STICKY_CLASS, PAGE_TITLE_CLASS, pageSummary } from '@/components/common/PageHeader'
import { Button } from '@/components/common/Button'
import { Z } from '@/lib/app/zLayer'
import FieldAliasButton, { moduleAliasTargets } from '@/components/sheets/FieldAliasButton'
import ModuleFieldManagerButton from '@/components/sheets/ModuleFieldManager'
import { useModuleCustomFields } from '@/lib/forms/customFields'
import { aiCapabilityOf } from '@/lib/ai/aiScope'
import { AiOriginSummaryPill } from '@/components/common/AiOriginBadge'

export default function OutlineHeader({
  tab,
  noun,
  recordCount,
  totalWords = 0,
  activeWords = 0,
  saved,
  dirty,
  saving,
  draft,
  filledCount,
  totalFields,
  aiOriginCount = 0,
  onClearAiOrigin,
  aliasTargets,
  canCustomFields,
  customState,
  aiCap,
  writingReady,
  blockedHint,
  onSave,
  onOpenTemplates,
  onOpenWcp,
  onAdd,
  onFillNew,
  onFillExisting,
}: {
  tab: TabDef
  noun: string
  recordCount: number
  /** 4.1.6 (M4)：本页可见记录总字数（含当前未保存草稿；合集模式严格按篇目隔离） */
  totalWords?: number
  activeWords?: number
  saved: boolean
  dirty: boolean
  saving: boolean
  draft: CardRecord | null
  filledCount: number
  totalFields: number
  aiOriginCount?: number
  onClearAiOrigin?: () => void
  aliasTargets: ReturnType<typeof moduleAliasTargets>
  canCustomFields: boolean
  customState: ReturnType<typeof useModuleCustomFields>
  aiCap: ReturnType<typeof aiCapabilityOf>
  writingReady: boolean
  blockedHint: string
  onSave: () => void
  onOpenTemplates: () => void
  onOpenWcp: () => void
  onAdd: () => void
  onFillNew: () => void
  onFillExisting: () => void
}) {
  return (
    <header className={`${PAGE_HEADER_STICKY_CLASS} mb-4`} style={{ zIndex: Z.pageBase }}>
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-[10rem] flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className={`${PAGE_TITLE_CLASS} whitespace-nowrap`}>{tab.name}</h1>
            <HelpPopover title={`${tab.name} · 怎么填`} width="22rem" size={14}>{`${tab.description}

这是「${tab.name}」大纲，按${noun}拆分规划：

· 左侧目录用「新建${noun}」新增；悬停或键盘聚焦可上移 / 下移排序、删除，详情中可以复制。
· 键盘聚焦目录条目后按 ↑ / ↓ 可切换；输入框方向键保持编辑用途。切换前会保存当前草稿，失败时留在原处。
· 编辑「卷名 / 章节号·标题」时会自动同步左侧目录名。
· 右侧按模块（定位 / 核心 / 钩子……）双栏铺开，长文自动撑高。
· 顶部进度条显示当前${noun}已填字段比例；修改后点「保存」或 Ctrl+S。${tab.tips?.length ? '\n\n填写提示：\n' + tab.tips.map(tip => '· ' + tip).join('\n') : ''}`}</HelpPopover>
          </div>
          <p className={PAGE_DESCRIPTION_CLASS} title={tab.description}>
            <span className="hidden @min-[64rem]/workspace:inline">{pageSummary(tab.description, `「${tab.name}」：左侧新建与排序，右侧按模块填写后保存。`)}</span>
            <span className="@min-[64rem]/workspace:hidden">按{noun}规划故事，选择目录后填写，修改后保存。</span>
          </p>
        </div>
        <div className="ml-auto flex max-w-full flex-wrap items-center justify-end gap-2 pt-0.5">
          <span className="text-11 text-ink-500 tabular-nums" title={draft ? `本页共 ${totalWords.toLocaleString()} 字，当前条目 ${activeWords.toLocaleString()} 字（不含内部字段）` : `本页共 ${totalWords.toLocaleString()} 字（不含内部字段）`}>
            {recordCount} 个{noun} · 共 {totalWords.toLocaleString()} 字{draft ? `（当前 ${activeWords.toLocaleString()} 字）` : ''}
          </span>
          {/* Narrow toolbars already show the save button state; don't reserve another invisible status slot. */}
          <span className={`hidden @min-[64rem]/workspace:inline text-11 transition-opacity ${saved ? 'opacity-100 text-success' : 'opacity-0'}`}>
            <Check size={11} className="inline -mt-0.5 mr-0.5" />已保存
          </span>
          <FieldAliasButton
            tabId={tab.id}
            tabName={tab.name}
            intro={`给这一页的字段起你自己看得懂的名字（每张${noun}用的是同一套字段）。`}
            targets={aliasTargets}
          />
          {canCustomFields && (
            <ModuleFieldManagerButton
              tab={tab}
              config={customState.config}
              readOnly={customState.newerFormat}
              onSave={customState.saveConfig}
            />
          )}
          <Button variant="toggle" selected={dirty}
            onClick={onSave}
            disabled={!dirty || saving}
            className="font-medium hover:bg-amber/25"
            title={dirty ? '保存（Ctrl+S）' : '本页无待提交修改；实际存储状态见存储区'}
          >
            <Save size={13} /> {saving ? '保存中…' : (dirty ? '保存' : '无待提交修改')}
          </Button>
          <Button variant="secondary" onClick={onOpenTemplates} className="flex items-center gap-1.5 font-medium transition-colors" title="套用经典结构模板快速搭建大纲">
            <Layers size={14} /> 模板库
          </Button>
          {draft && (
            <Button variant="secondary" size="md" onClick={onOpenWcp} className="flex items-center gap-1.5 font-medium transition-colors"
              title="导出大纲 / 细纲推演资料包，交给网页模型推演">
              <Globe2 size={14} /> WCP 推演包
            </Button>
          )}
          <Button onClick={onAdd} variant="primary" size="md" className="flex items-center">
            <Plus size={14} /> 新建{noun}
          </Button>
          {aiCap !== 'none' && (
            <>
              {/* 🔴 2026-10-03 老大定案：与角色管理组同一组语义 ——
                  「AI 新增」= 凭空建一条新大纲（不影响已有条目）；
                  「AI 补全」= 在**当前这一条**上补空白（与表单页 / 表格行同一口径，已填的保留）。 */}
              <Button variant="secondary" onClick={onFillNew} disabled={!writingReady} className="flex items-center gap-1.5 font-medium transition-colors disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-ink-800" title={!writingReady ? blockedHint : `提供粗略想法，让 AI 新建一份${tab.name}（不影响已有${noun}）`}>
                <Sparkles size={14} /> AI 新增
              </Button>
              <Button variant="secondary" onClick={onFillExisting} disabled={!writingReady || !draft} className="flex items-center gap-1.5 font-medium transition-colors disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-ink-800" title={!writingReady ? blockedHint : !draft ? `先选一条${noun}，再让 AI 补全它的空白字段` : `让 AI 补全「${draft.name}」未填写的字段（已填的会保留）`}>
                <Wand2 size={14} /> AI 补全
              </Button>
            </>
          )}
          {/* AI 来源汇总胶囊：统一固定在工具栏最右侧 */}
          {aiOriginCount > 0 && <AiOriginSummaryPill count={aiOriginCount} onClearAll={onClearAiOrigin} />}
        </div>
      </div>
      {draft && (
        <div className="mt-3 flex items-center gap-3">
          <div className="flex-1 h-1 bg-ink-700/60 rounded-full overflow-hidden">
            <div
              className="h-full bg-amber/70 rounded-full transition-[width] duration-500"
              style={{ width: `${totalFields ? (filledCount / totalFields) * 100 : 0}%` }}
            />
          </div>
          <span className="text-10 text-ink-400 shrink-0 max-w-[65%] truncate" title={`${draft.name} · ${filledCount} / ${totalFields} 项已填`}>{draft.name} · {filledCount} / {totalFields} 项已填</span>
        </div>
      )}
    </header>
  )
}
