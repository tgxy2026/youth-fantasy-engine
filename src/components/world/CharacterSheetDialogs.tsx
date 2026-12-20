import type { AiModeTag, CardRecord, TabDef } from '@/lib/types'
import type { VisCtx } from '@/lib/schema'
import type { TemplateField } from '@/lib/ai'
import type { ImportRowResult } from '@/lib/storage/tableIO'
import type { NavigateToReference } from '@/lib/app/navigation'
import AITemplateFill from '@/components/ai/AITemplateFill'
import PromptModal from '@/components/dialogs/PromptModal'
import MentionPanel from '@/components/app/MentionPanel'
import TableImportDialog from '@/components/sheets/TableImportDialog'
import { buildCardImportGuide, cardRecordsToTableRows } from '@/lib/storage/cardIO'
import CardMoveDialog from '@/components/world/CardMoveDialog'
import TemplateManagerDialog from '@/components/templates/TemplateManagerDialog'
import { isTemplateTab } from '@/lib/templates/eligible'

interface Props {
  tab: TabDef
  noun: string
  ctx: VisCtx
  draft: CardRecord | null
  recordsWithDraft: CardRecord[]
  exportTemplate: ReturnType<typeof import('@/lib/templates/resolve').resolveTemplateForTab> | undefined
  vtab: ReturnType<typeof import('@/lib/storage/cardIO').cardTabToTableTab>
  cardAiFields: TemplateField[]
  cardAiFillFields: TemplateField[]
  cardAiExisting: Record<string, string> | undefined
  showFill: boolean
  setShowFill: (v: boolean) => void
  handleFill: (values: Record<string, string>, mode?: AiModeTag) => Promise<boolean | undefined> | boolean | undefined
  showFillExisting: boolean
  setShowFillExisting: (v: boolean) => void
  handleFillExisting: (values: Record<string, string>, mode?: AiModeTag) => Promise<boolean | undefined> | boolean | undefined
  showImport: boolean
  setShowImport: (v: boolean) => void
  handleImport: (picked: ImportRowResult[]) => Promise<void>
  showTemplate: boolean
  setShowTemplate: (v: boolean) => void
  namePrompt: { kind: 'add' | 'rename'; def?: string } | null
  setNamePrompt: (v: null) => void
  submitNamePrompt: (v: string) => Promise<void>
  moveOpen: boolean
  setMoveOpen: (v: boolean) => void
  moveTargets: TabDef[]
  moveCardTo: (to: TabDef) => Promise<void>
  mention: { id: string; name: string; aliases: string[] } | null
  setMention: (v: null) => void
  onNavigate?: (id: string, chapterId?: string) => void
  onNavigateReference?: NavigateToReference
}

/** 角色卡 / 设定卡弹窗集合（AI 建卡/补全、导入、模板管理、命名、跨表移动、提及面板） */
export function CharacterSheetDialogs({
  tab, noun, ctx, draft, recordsWithDraft, exportTemplate, vtab,
  cardAiFields, cardAiFillFields, cardAiExisting,
  showFill, setShowFill, handleFill, showFillExisting, setShowFillExisting, handleFillExisting,
  showImport, setShowImport, handleImport, showTemplate, setShowTemplate,
  namePrompt, setNamePrompt, submitNamePrompt,
  moveOpen, setMoveOpen, moveTargets, moveCardTo,
  mention, setMention, onNavigate, onNavigateReference,
}: Props) {
  return (
    <>
      {showFill && (
        <AITemplateFill
          fields={cardAiFields}
          tabId={tab.id}
          draftScope={`card::${tab.id}::${draft?.id ?? 'new'}`}
          title={`AI 新增 · ${tab.name}`}
          sketchPlaceholder="例如：一个叫叶昭的少年，是没落剑派最后一名弟子，性格倔强但重情义，想复兴门派……"
          onSubmit={handleFill}
          onClose={() => setShowFill(false)}
        />
      )}

      {showFillExisting && draft && (
        <AITemplateFill
          fields={cardAiFillFields}
          tabId={tab.id}
          existing={cardAiExisting}
          draftScope={`card::${tab.id}::${draft.id}`}
          title={`AI 补全 · ${draft.name}`}
          sketchPlaceholder={`补充「${draft.name}」已填内容的背景 / 细节，让 AI 补全其余空白字段（已填的不会动）…`}
          onSubmit={handleFillExisting}
          onClose={() => setShowFillExisting(false)}
        />
      )}

      {showImport && (
        <TableImportDialog
          tab={vtab}
          existing={cardRecordsToTableRows(tab, recordsWithDraft, exportTemplate)}
          visCtx={ctx}
          guideBuilder={t => buildCardImportGuide(t, exportTemplate)}
          onAdd={handleImport}
          onClose={() => setShowImport(false)}
        />
      )}

      {isTemplateTab(tab.id) && showTemplate && (
        <TemplateManagerDialog tab={tab} onClose={() => setShowTemplate(false)} />
      )}

      <PromptModal
        open={!!namePrompt}
        title={namePrompt?.kind === 'rename' ? `修改${noun}名称` : `新建${noun}`}
        label={namePrompt?.kind === 'rename' ? '修改后点「保存」生效' : undefined}
        defaultValue={namePrompt?.def ?? ''}
        placeholder={`请输入${noun}名称`}
        onSubmit={submitNamePrompt}
        onCancel={() => setNamePrompt(null)}
      />

      {moveOpen && draft && moveTargets.length > 0 && (
        <CardMoveDialog
          rec={draft}
          from={tab}
          targets={moveTargets}
          onClose={() => setMoveOpen(false)}
          onConfirm={moveCardTo}
        />
      )}

      {mention && (
        <MentionPanel
          name={mention.name}
          aliases={mention.aliases}
          onClose={() => setMention(null)}
          onNavigate={onNavigate ?? (() => {})}
          onNavigateReference={onNavigateReference
            ? jump => onNavigateReference({ ...jump, sourceId: mention.id })
            : undefined}
        />
      )}
    </>
  )
}
