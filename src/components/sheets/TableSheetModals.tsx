import TableImportDialog from '@/components/sheets/TableImportDialog'
import FeedbackAIPanel from '@/components/ai/FeedbackAIPanel'
import TermDedupPanel from '@/components/tools/TermDedupPanel'
import IdeaConvertDialog, { type IdeaSource } from '@/components/sheets/IdeaConvertDialog'
import AtlasFieldManager from '@/components/atlas/AtlasFieldManager'
import TemplateManagerDialog from '@/components/templates/TemplateManagerDialog'
import CalendarRuleModal from '@/components/common/CalendarRuleModal'
import MentionPanel from '@/components/app/MentionPanel'
import { isTemplateTab } from '@/lib/templates/eligible'
import type { TabDef } from '@/lib/types'
import type { CustomFieldType } from '@/lib/atlas/types'
import type { VisCtx } from '@/lib/schema'
import type { TableSheetModel } from '@/components/sheets/useTableSheetModel'

interface TableSheetModalsProps {
  tab: TabDef
  ctx: VisCtx
  model: TableSheetModel
  atlasFieldTypes: Record<string, { customType?: CustomFieldType; unit?: string }>
  aliasCols: string[]
  aliasRenamed: Record<string, string>
  onSaveAliases: (next: Record<string, string>) => Promise<void> | void
  showFieldMgr: boolean
  onCloseFieldMgr: () => void
  showTemplate: boolean
  onCloseTemplate: () => void
  showCalRule: boolean
  onCloseCalRule: () => void
  mention: { name: string; aliases: string[] } | null
  onCloseMention: () => void
  onNavigate?: (id: string, chapterId?: string) => void
  ideaConvert: IdeaSource | null
  onCloseIdeaConvert: () => void
  onIdeaConverted: (info: { sourceId: string; label: string; code: string; sourcePatch: Record<string, string> }) => Promise<void>
}

/** 表格页签次级弹窗与辅助面板（导入 / 字段与模板配置 / 历法 / 提及 / 反馈与查重 / 灵感转目标） */
export default function TableSheetModals({
  tab,
  ctx,
  model,
  atlasFieldTypes,
  aliasCols,
  aliasRenamed,
  onSaveAliases,
  showFieldMgr,
  onCloseFieldMgr,
  showTemplate,
  onCloseTemplate,
  showCalRule,
  onCloseCalRule,
  mention,
  onCloseMention,
  onNavigate,
  ideaConvert,
  onCloseIdeaConvert,
  onIdeaConverted,
}: TableSheetModalsProps) {
  const {
    rows, sortedRows, effectiveColumns, dirtyKeys, saving,
    isAtlasCapable, atlasConfig, atlasNewerFormat, saveAtlasConfig, syncAtlasConfig, createAtlasFields,
    calendars, saveCalendars, calendarRule, setCalendarRule,
    showImport, setShowImport, showFeedbackAI, setShowFeedbackAI, showDedupAI, setShowDedupAI, handleImport,
  } = model

  return (
    <>
      {showImport && (
        <TableImportDialog
          tab={tab}
          existing={sortedRows}
          calendars={calendars}
          visCtx={ctx}
          extraColumns={effectiveColumns
            .filter(c => c.atlasField)
            .map(c => ({ name: c.name, label: c.atlasField!.label }))}
          // 🔴 R09：类型信息一起传，导出的"显示值"才能还原成库里的"存储值"
          fieldTypes={atlasFieldTypes}
          onCreateFields={isAtlasCapable ? createAtlasFields : undefined}
          onAdd={handleImport}
          onClose={() => setShowImport(false)}
        />
      )}
      {showFeedbackAI && (
        <FeedbackAIPanel rows={rows.map(r => r.data)} onClose={() => setShowFeedbackAI(false)} onNavigate={onNavigate} />
      )}
      {showDedupAI && (
        <TermDedupPanel rows={rows.map(r => r.data)} onClose={() => setShowDedupAI(false)} />
      )}
      {/* 3.3.3 · B4：灵感转目标条目 —— 先预览，确认后才建行；取消零写入 */}
      {tab.id === 'ideas' && (
        <IdeaConvertDialog
          open={!!ideaConvert}
          source={ideaConvert}
          onClose={onCloseIdeaConvert}
          onConverted={info => { void onIdeaConverted(info) }}
        />
      )}
      {isAtlasCapable && showFieldMgr && atlasConfig && (
        <AtlasFieldManager
          tab={tab}
          config={atlasConfig}
          readOnly={atlasNewerFormat}
          hasUnsavedChanges={dirtyKeys.length > 0 || saving}
          aliasKeys={aliasCols}
          aliases={aliasRenamed}
          onSaveAliases={onSaveAliases}
          onSave={saveAtlasConfig}
          onConfigChanged={syncAtlasConfig}
          onClose={onCloseFieldMgr}
        />
      )}
      {isTemplateTab(tab.id) && showTemplate && (
        <TemplateManagerDialog
          tab={tab}
          atlasConfig={atlasConfig}
          onClose={onCloseTemplate}
        />
      )}
      {showCalRule && (
        <CalendarRuleModal
          open
          rule={calendarRule}
          calendars={calendars}
          onSave={({ rule: nextRule, calendars: nextCalendars, renames }) => {
            setCalendarRule(nextRule)
            // 改名要连带更新已引用旧名的行（历史事件 / 时间脉络），见 saveCalendars 的注释
            void saveCalendars(nextCalendars, renames)
            onCloseCalRule()
          }}
          onClose={onCloseCalRule}
        />
      )}
      {mention && (
        <MentionPanel
          name={mention.name}
          aliases={mention.aliases}
          onClose={onCloseMention}
          onNavigate={onNavigate ?? (() => {})}
        />
      )}
    </>
  )
}
