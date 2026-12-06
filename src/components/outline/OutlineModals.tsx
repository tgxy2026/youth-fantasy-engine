/**
 * 大纲页 · 弹窗集合（3.8.4 · C1/F5 从 OutlineSheet 拆出）。
 *
 * 模板库、AI 新增 / 补全 / 整理、WCP 导出导入、名称输入弹窗。
 * 打开状态与提交逻辑留在 OutlineSheet；这里只负责弹窗装配。
 */
import type { CardRecord, TabDef } from '@/lib/types'
import type { TemplateField, FillContext } from '@/lib/ai'
import PromptModal from '@/components/dialogs/PromptModal'
import TemplateLibrary from '@/components/library/TemplateLibrary'
import AITemplateFill from '@/components/ai/AITemplateFill'
import WcpExportModal from '@/components/wcp/WcpExportModal'
import WcpImportModal from '@/components/wcp/WcpImportModal'
import { FREE_DRAFT_KEY } from '@/lib/world/worldSets'

export default function OutlineModals({
  tab,
  isVolume,
  noun,
  cardFields,
  fillContext,
  draft,
  templateOpen,
  onTemplateApplied,
  onCloseTemplates,
  showFillNew,
  showFillExisting,
  showOrganize,
  onFillNew,
  onFillExisting,
  onOrganize,
  onCloseFillNew,
  onCloseFillExisting,
  onCloseOrganize,
  wcpOpen,
  onCloseWcp,
  onOpenWcpImport,
  wcpImportOpen,
  onCloseWcpImport,
  outlineChapterNo,
  namePrompt,
  onSubmitName,
  onCancelName,
}: {
  tab: TabDef
  isVolume: boolean
  noun: string
  cardFields: TemplateField[]
  fillContext: FillContext
  draft: CardRecord | null
  templateOpen: boolean
  onTemplateApplied: () => void
  onCloseTemplates: () => void
  showFillNew: boolean
  showFillExisting: boolean
  showOrganize: boolean
  onFillNew: (values: Record<string, string>) => Promise<boolean | void>
  onFillExisting: (values: Record<string, string>) => void
  onOrganize: (values: Record<string, string>) => void
  onCloseFillNew: () => void
  onCloseFillExisting: () => void
  onCloseOrganize: () => void
  wcpOpen: boolean
  onCloseWcp: () => void
  onOpenWcpImport: () => void
  wcpImportOpen: boolean
  onCloseWcpImport: () => void
  outlineChapterNo: number
  namePrompt: null | { kind: 'add' | 'rename'; def?: string }
  onSubmitName: (value: string) => void
  onCancelName: () => void
}) {
  return (
    <>
      {templateOpen && (
        <TemplateLibrary
          tabId={tab.id}
          isVolume={isVolume}
          onApplied={onTemplateApplied}
          onClose={onCloseTemplates}
        />
      )}

      {showFillNew && (
        <AITemplateFill
          fields={cardFields}
          tabId={tab.id}
          context={fillContext}
          draftScope={`card::${tab.id}::new`}
          title={`AI 新增 · ${tab.name}`}
          sketchPlaceholder={isVolume
            ? '例如：这一卷讲主角初入宗门、卷入内门争斗，卷末以「师父被害」收尾，逼他下山……'
            : '例如：这一章主角第一次动用吞天魔功，在擂台上反杀挑衅的师兄，结尾被长老盯上……'}
          onSubmit={onFillNew}
          onClose={onCloseFillNew}
        />
      )}

      {showFillExisting && draft && (
        <AITemplateFill
          fields={cardFields}
          tabId={tab.id}
          context={fillContext}
          existing={draft.data}
          draftScope={`card::${tab.id}::${draft.id}`}
          title={`AI 补全 · ${draft.name}`}
          sketchPlaceholder={`补充「${draft.name}」已填内容的背景 / 细节，让 AI 补全其余空白字段（已填的不会动）…`}
          onSubmit={onFillExisting}
          onClose={onCloseFillExisting}
        />
      )}

      {/* 3.8.1：AI 整理 —— 读这张卡的设定草稿箱，整理进未填字段（已填的不动）。
          🔴 传了 initialSketch 就**不传 draftScope**（两处同质文本会让人不知道改哪一处）。 */}
      {showOrganize && draft && (
        <AITemplateFill
          fields={cardFields}
          tabId={tab.id}
          context={fillContext}
          existing={draft.data}
          initialSketch={draft.data[FREE_DRAFT_KEY] ?? ''}
          sketchLabel="待整理的草稿（来自草稿箱，可随手改）"
          title={`AI 整理 · ${draft.name}`}
          onSubmit={onOrganize}
          onClose={onCloseOrganize}
        />
      )}
      <WcpExportModal
        open={wcpOpen}
        onClose={onCloseWcp}
        scene="outline-expand"
        chapterNo={outlineChapterNo}
        onOpenImport={onOpenWcpImport}
      />
      <WcpImportModal
        open={wcpImportOpen}
        onClose={onCloseWcpImport}
        scene="outline-expand"
        chapterNo={outlineChapterNo}
      />
      {/* v1.6：应用内输入弹窗（替代浏览器 prompt，桌面端可用） */}
      <PromptModal
        open={!!namePrompt}
        title={namePrompt?.kind === 'rename' ? `修改${noun}名称` : `新建${noun}`}
        label={namePrompt?.kind === 'rename' ? '修改后点「保存」生效' : undefined}
        defaultValue={namePrompt?.def ?? ''}
        placeholder={`请输入${noun}名称`}
        onSubmit={onSubmitName}
        onCancel={onCancelName}
      />
    </>
  )
}
