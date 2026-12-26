import type { Dispatch, SetStateAction } from 'react'
import { getCurrentProjectId, saveTableRow } from '@/lib/db'
import { AI_ORIGIN_KEY, hasAiRecord } from '@/lib/ai/aiOrigin'
import type { TabDef, TableRow } from '@/lib/types'
import type { VisCtx } from '@/lib/schema'
import type { TableSheetModel } from '@/components/sheets/useTableSheetModel'
import { confirmDialog, showToast } from '@/components/dialogs/dialogs'
import HistoryTimeline from '@/components/outline/HistoryTimeline'
import StoryTimeline from '@/components/outline/StoryTimeline'
import StorylineView from '@/components/outline/StorylineView'
import RelationGraph from '@/components/world/RelationGraph'
import FactionGraph from '@/components/world/FactionGraph'
import TableRelationGroups from '@/components/sheets/TableRelationGroups'
import AtlasView from '@/components/atlas/AtlasView'

/** 批量清除表格页签内全部行的 AI 来源标识 */
export function clearTableAiOriginRows(args: {
  tabName: string
  rows: TableRow[]
  drafts: Record<string, Record<string, string>>
  setRows: Dispatch<SetStateAction<TableRow[]>>
  setDrafts: Dispatch<SetStateAction<Record<string, Record<string, string>>>>
}) {
  const { tabName, rows, drafts, setRows, setDrafts } = args
  const targets = rows.filter(r => hasAiRecord({ ...r.data, ...(drafts[r.id] ?? {}) }) !== null)
  if (!targets.length) return
  void confirmDialog({
    title: `清除「${tabName}」全部 AI 标识`,
    message: `确定移除本表 ${targets.length} 行的 AI 来源标识？（内容本身不会改变）`,
    confirmText: `清除 ${targets.length} 行标识`,
  }).then(async ok => {
    if (!ok) return
    let done = 0
    for (const r of targets) {
      const merged = { ...r.data, ...(drafts[r.id] ?? {}) }
      delete merged[AI_ORIGIN_KEY]
      await saveTableRow({ ...r, data: merged })
      done++
    }
    setRows(prev => prev.map(r => {
      if (!targets.some(t => t.id === r.id)) return r
      const nextData = { ...r.data }
      delete nextData[AI_ORIGIN_KEY]
      return { ...r, data: nextData }
    }))
    setDrafts(prev => {
      const next = { ...prev }
      for (const t of targets) {
        if (!next[t.id]) continue
        const patch = { ...next[t.id] }
        delete patch[AI_ORIGIN_KEY]
        if (Object.keys(patch).length === 0) delete next[t.id]
        else next[t.id] = patch
      }
      return next
    })
    showToast(`已清除 ${done} 行的 AI 来源标识`, 'success')
  })
}

interface AltViewsProps {
  tab: TabDef
  ctx: VisCtx
  model: TableSheetModel
  focusRowId?: string | null
  onFocusConsumed?: () => void
  onNavigate?: (id: string, chapterId?: string) => void
  aliasLabels: Record<string, string>
  onEditInTable: () => void
  onOpenFieldSettings?: () => void
  onExportPackage: () => void
  onImportPackage: (file: File) => void
  onOpenMentions: (name: string, aliases: string[]) => void
  selectedIds: Set<string>
  onToggleSelect: (rowId: string, shiftKey?: boolean) => void
  onToggleGroup: (ids: string[]) => void
  onSelectAllVisible: () => void
}

/** 表格页签的非网格替代视图（图鉴 / 关系图 / 剧情线 / 时间轴 / 关系分组） */
export default function TableSheetAltViews({
  tab,
  ctx,
  model,
  focusRowId,
  onFocusConsumed,
  onNavigate,
  aliasLabels,
  onEditInTable,
  onOpenFieldSettings,
  onExportPackage,
  onImportPackage,
  onOpenMentions,
  selectedIds,
  onToggleSelect,
  onToggleGroup,
  onSelectAllVisible,
}: AltViewsProps) {
  const {
    rows, filteredRows, viewMode, isAtlasCapable, isMaster,
    atlasConfig, templateDef, saveRowImage, atlasImageUsage, atlasImageLimit,
    cellVal, setCellDraft, isRowDirty, saving, saveAll, dirtyKeys, revertCellDrafts,
    calendars, calendarRule,
  } = model

  if (viewMode === 'atlas' && isAtlasCapable) {
    return (
      <AtlasView
        projectId={getCurrentProjectId()}
        focusRowId={focusRowId}
        onFocusConsumed={onFocusConsumed}
        tab={tab}
        ctx={ctx}
        refOptions={model.refOptions}
        rows={filteredRows}
        aliases={aliasLabels}
        config={atlasConfig}
        templateDef={templateDef}
        onEditInTable={onEditInTable}
        onSaveImage={saveRowImage}
        imageUsage={atlasImageUsage}
        imageLimit={atlasImageLimit}
        onExportPackage={onExportPackage}
        onImportPackage={onImportPackage}
        onOpenFieldSettings={onOpenFieldSettings}
        cellValue={cellVal}
        onCellChange={setCellDraft}
        dirtyOf={id => {
          const r = rows.find(x => x.id === id)
          return r ? isRowDirty(r) : false
        }}
        saving={saving}
        onSave={saveAll}
        dirtyCount={dirtyKeys.length}
        onRevert={revertCellDrafts}
        selectedIds={isMaster ? undefined : selectedIds}
        onToggleSelect={isMaster ? undefined : onToggleSelect}
        onSelectAllVisible={isMaster ? undefined : onSelectAllVisible}
      />
    )
  }
  if (viewMode === 'graph') {
    return tab.id === 'faction-rels'
      ? <FactionGraph rows={filteredRows} onNavigate={onNavigate} />
      : <RelationGraph rows={filteredRows} />
  }
  if (viewMode === 'storyline' && tab.id === 'foreshadow') return <StorylineView />
  if (viewMode === 'timeline' && tab.id === 'history') {
    return <HistoryTimeline rows={filteredRows} tab={tab} calendars={calendars} calendarRule={calendarRule} />
  }
  if (viewMode === 'timeline' && tab.id === 'timeline') {
    return <StoryTimeline rows={filteredRows} tab={tab} calendars={calendars} calendarRule={calendarRule} />
  }
  if (tab.id === 'relations') {
    return (
      <TableRelationGroups
        tab={tab}
        model={model}
        ctx={ctx}
        onOpenMentions={onOpenMentions}
        selectedIds={selectedIds}
        onToggleSelect={onToggleSelect}
        onToggleGroup={onToggleGroup}
      />
    )
  }
  return null
}
