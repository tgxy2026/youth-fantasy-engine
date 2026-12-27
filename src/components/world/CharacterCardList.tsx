import type { KeyboardEvent } from 'react'
import { Layers, Search, Trash2, UserRound } from 'lucide-react'
import type { CardRecord, TabDef } from '@/lib/types'
import { Button } from '@/components/common/Button'
import { BatchCheckbox } from '@/components/common/BatchActionBar'
import { MasterList } from '@/components/common/MasterDetail'
import { CardBatchHeader } from '@/components/common/CardBatchHeader'
import { characterProfileFacts } from '@/lib/world/characterProfile'
import { readAliases } from '@/lib/settings/aliases'
import { UNSAVED_CHANGES_HINT } from '@/lib/constants'

interface ProfileField {
  sourceKey: string
  label: string
}

interface BatchCtrl {
  batchMode: boolean
  busy: boolean
  selectedCount: number
  visibleCount: number
  allVisibleSelected: boolean
  selectedIds: Set<string>
  moveTargets: TabDef[]
  toggleBatchMode: () => void
  selectAllVisible: () => void
  exitBatch: () => void
  batchDelete: () => Promise<void>
  batchExportJson: () => void
  batchMoveTo: (id: string) => Promise<void>
  toggle: (id: string, shiftKey?: boolean) => void
}

interface CharacterCardListProps {
  tab: TabDef
  noun: string
  nounCard: string
  isCharTab: boolean
  records: CardRecord[]
  shownRecords: CardRecord[]
  activeId: string | null
  dirty: boolean
  draft: CardRecord | null
  listQuery: string
  setListQuery: (q: string) => void
  isFiltering: boolean
  listEmptyHint: string
  profileFields: ProfileField[]
  batch: BatchCtrl
  onDirectoryKey: (event: KeyboardEvent<HTMLButtonElement>, id: string) => void
  onSelectCard: (id: string) => void
  onOpenMention: (info: { id: string; name: string; aliases: string[] }) => void
  onRemoveCard: (id: string) => void
}

/** 角色 / 设定卡片左侧主列表（搜索、批量模式、卡片条目与快捷提及/删除） */
export default function CharacterCardList({
  tab,
  noun,
  nounCard,
  isCharTab,
  records,
  shownRecords,
  activeId,
  dirty,
  draft,
  listQuery,
  setListQuery,
  isFiltering,
  listEmptyHint,
  profileFields,
  batch,
  onDirectoryKey,
  onSelectCard,
  onOpenMention,
  onRemoveCard,
}: CharacterCardListProps) {
  return (
    <MasterList
      widthClass="w-44 lg:w-52"
      query={listQuery}
      onQueryChange={setListQuery}
      placeholder={isCharTab ? '搜角色名或别称…' : `搜${noun}名…`}
      searchHint={isFiltering
        ? <span className="text-10 text-ink-500 ws-num">筛出 {shownRecords.length} / 共 {records.length}</span>
        : undefined}
      emptyHint={listEmptyHint}
      isEmpty={shownRecords.length === 0}
      header={
        <CardBatchHeader
          batchMode={batch.batchMode}
          busy={batch.busy}
          count={records.length}
          selectedCount={batch.selectedCount}
          visibleCount={batch.visibleCount}
          allVisibleSelected={batch.allVisibleSelected}
          moveTargets={batch.moveTargets}
          onToggleMode={batch.toggleBatchMode}
          onSelectAll={batch.selectAllVisible}
          onExit={batch.exitBatch}
          onDelete={() => void batch.batchDelete()}
          onExportJson={batch.batchExportJson}
          onMoveTo={id => void batch.batchMoveTo(id)}
        />
      }
    >
      {shownRecords.map(rec => {
        const isActive = activeId === rec.id
        const isDirty = isActive && dirty
        const isChecked = batch.selectedIds.has(rec.id)
        const current = isActive && draft ? draft : rec
        const preview = characterProfileFacts(profileFields, current.data)[0]
        return (
          <div
            key={rec.id}
            onClick={e => { if (batch.batchMode) batch.toggle(rec.id, e.shiftKey); else onSelectCard(rec.id) }}
            title={rec.name}
            className={`group cursor-pointer rounded-lg border px-3 py-2.5 transition-[border-color,background-color] duration-150
              ${isChecked
                ? 'bg-amber/15 border-amber/50 text-amber'
                : isActive
                  ? 'bg-amber/15 border-amber/30 text-amber'
                  : 'bg-ink-850 border-ink-700 text-ink-300 hover:border-ink-500'}`}
          >
            <div className="flex items-center gap-2">
              {batch.batchMode && (
                <BatchCheckbox checked={isChecked} onToggle={shift => batch.toggle(rec.id, shift)} label={`选择「${current.name}」`} />
              )}
              <Button variant="bare" className="min-w-0 flex-1 !justify-start" data-master-choice={rec.id} onKeyDown={event => onDirectoryKey(event, rec.id)} onClick={event => { event.stopPropagation(); if (batch.batchMode) batch.toggle(rec.id, event.shiftKey); else onSelectCard(rec.id) }} aria-pressed={isActive} aria-label={'选择'+noun+'：'+current.name}>
                {isCharTab ? <UserRound size={13} className="shrink-0" /> : <Layers size={13} className="shrink-0" />}
                <span className="text-13 font-medium truncate">{current.name}</span>
              </Button>
              {isDirty && <span className="w-1.5 h-1.5 rounded-full bg-amber shrink-0" title={UNSAVED_CHANGES_HINT} />}
              <Button variant="bare" iconOnly size="xs" title={`查看「${current.name}」在正文中的提及`} aria-label={`查看「${current.name}」在正文中的提及`}
                onClick={e => { e.stopPropagation(); onOpenMention({ id: current.id, name: current.name, aliases: readAliases(tab.id, current.data) }) }}
                className="opacity-40 group-hover:opacity-100 text-ink-500 hover:text-amber transition-[opacity,color] duration-150">
                <Search size={12} />
              </Button>
              <Button variant="icon-danger" iconOnly size="xs" title={`删除这条${nounCard}`} onClick={e => { e.stopPropagation(); onRemoveCard(rec.id) }} className="opacity-40 group-hover:opacity-100 transition-[opacity,color] duration-150">
                <Trash2 size={12} />
              </Button>
            </div>
            <div className="text-10 text-ink-500 mt-0.5 truncate" title={preview ? `${preview.label}：${preview.value}` : undefined}>
              {preview ? `${preview.label}：${preview.value}` : '暂无简要信息'}
            </div>
          </div>
        )
      })}
    </MasterList>
  )
}
