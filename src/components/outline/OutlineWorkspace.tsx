/**
 * 大纲页 · 主从工作区（3.8.4 · C1/F5 从 OutlineSheet 拆出）。
 *
 * 左：目录（搜索 / 切换 / 排序 / 删除）；右：当前卡片的模块表单与设定草稿箱。
 * 切换守卫、保存与草稿状态都留在 OutlineSheet；这里只接收回调并渲染。
 */
import type { KeyboardEvent, RefObject } from 'react'
import {
  Trash2, Copy, ChevronUp, ChevronDown, BookOpen, FileText, Info,
} from 'lucide-react'
import type { CardRecord, TabDef } from '@/lib/types'
import { UNSAVED_CHANGES_HINT } from '@/lib/constants'
import AutoTextarea from '@/components/common/AutoTextarea'
import SettingDraftBox from '@/components/common/SettingDraftBox'
import AtlasCellInput from '@/components/atlas/AtlasCellInput'
import { AiOriginBadge } from '@/components/common/AiOriginBadge'
import { hasAiField } from '@/lib/ai/aiOrigin'
import { Button } from '@/components/common/Button'
import { MasterDetail, MasterList } from '@/components/common/MasterDetail'
import { CardBatchHeader } from '@/components/common/CardBatchHeader'
import { BatchCheckbox } from '@/components/common/BatchActionBar'
import type { useCardBatchActions } from '@/components/common/useCardBatchActions'
import { FREE_DRAFT_KEY, isInternalFieldKey } from '@/lib/world/worldSets'
import type { useModuleCustomFields } from '@/lib/forms/customFields'

export default function OutlineWorkspace({
  tab,
  isVolume,
  noun,
  nameKey,
  listScrollRef,
  detailScrollRef,
  listQuery,
  setListQuery,
  isFiltering,
  shownRecords,
  recordCount,
  activeId,
  dirty,
  onSelect,
  onDirectoryKey,
  onMove,
  onRemove,
  draft,
  aliasLabels,
  customState,
  updateField,
  onRename,
  onDuplicate,
  writingReady,
  blockedHint,
  onOrganize,
  batch,
}: {
  tab: TabDef
  isVolume: boolean
  noun: string
  nameKey: string
  listScrollRef: RefObject<HTMLDivElement | null>
  detailScrollRef: RefObject<HTMLDivElement | null>
  listQuery: string
  setListQuery: (value: string) => void
  isFiltering: boolean
  shownRecords: CardRecord[]
  recordCount: number
  activeId: string | null
  dirty: boolean
  onSelect: (id: string) => void
  onDirectoryKey: (event: KeyboardEvent<HTMLButtonElement>, id: string) => void
  onMove: (id: string, dir: -1 | 1) => void
  onRemove: (id: string) => void
  draft: CardRecord | null
  aliasLabels: Record<string, string>
  customState: ReturnType<typeof useModuleCustomFields>
  updateField: (path: string, value: string) => void
  onRename: () => void
  onDuplicate: () => void
  writingReady: boolean
  blockedHint: string
  onOrganize: () => void
  batch?: ReturnType<typeof useCardBatchActions>
}) {
  return (
    <MasterDetail>
      {/* 目录列表（含搜索 + 独立滚动） */}
      <MasterList
        scrollRef={listScrollRef}
        widthClass="w-52 lg:w-56"
        query={listQuery}
        queryMaxLength={200}
        onQueryChange={setListQuery}
        placeholder={`搜${noun}名…`}
        searchHint={isFiltering
          ? <span className="text-10 text-ink-500">筛出 {shownRecords.length} / 共 {recordCount}</span>
          : undefined}
        emptyHint={recordCount === 0 ? `还没有${noun}大纲` : '没有匹配的条目'}
        isEmpty={shownRecords.length === 0}
        header={batch && (
          <CardBatchHeader
            batchMode={batch.batchMode}
            busy={batch.busy}
            count={recordCount}
            selectedCount={batch.selectedCount}
            visibleCount={batch.visibleCount}
            allVisibleSelected={batch.allVisibleSelected}
            onToggleMode={batch.toggleBatchMode}
            onSelectAll={batch.selectAllVisible}
            onExit={batch.exitBatch}
            onDelete={() => void batch.batchDelete()}
            onExportJson={batch.batchExportJson}
          />
        )}
      >
        {shownRecords.map((rec, i) => {
          const isActive = activeId === rec.id
          const isDirty = isActive && dirty
          const isChecked = !!batch?.selectedIds.has(rec.id)
          return (
            <div
              key={rec.id}
              data-outline-record={rec.id}
              data-workspace-record={rec.id}
              onClick={e => { if (batch?.batchMode) batch.toggle(rec.id, e.shiftKey); else onSelect(rec.id) }}
              title={rec.name}
              className={`group cursor-pointer rounded-lg border px-2.5 py-2.5 transition-[border-color,background-color] duration-150
                ${isChecked
                  ? 'bg-amber/15 border-amber/50 text-amber'
                  : isActive
                    ? 'bg-amber/15 border-amber/30 text-amber'
                    : 'bg-ink-850 border-ink-700 text-ink-300 hover:border-ink-500'}`}
            >
              <div className="flex w-full items-center gap-1.5">
                {batch?.batchMode && (
                  <BatchCheckbox checked={isChecked} onToggle={shift => batch.toggle(rec.id, shift)} label={`选择${noun}大纲：${rec.name}`} />
                )}
                <button type="button" data-master-choice={rec.id} onKeyDown={event => onDirectoryKey(event, rec.id)} aria-label={`选择${noun}大纲：${rec.name}`} aria-pressed={isActive}
                  onClick={event => { event.stopPropagation(); if (batch?.batchMode) batch.toggle(rec.id, event.shiftKey); else onSelect(rec.id) }}
                  className="flex min-w-0 flex-1 items-center gap-1.5 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-amber">
                  {isVolume ? <BookOpen size={13} className="shrink-0" /> : <FileText size={13} className="shrink-0" />}
                  <span className="text-13 font-medium truncate flex-1">{rec.name}</span>
                  {isDirty && <span className="w-1.5 h-1.5 rounded-full bg-amber shrink-0" title={UNSAVED_CHANGES_HINT} />}
                </button>
              </div>
              <div className="text-10 text-ink-500 mt-0.5 truncate">
                {Object.entries(rec.data)
                  // 🔴 内部字段（设定草稿箱）不参与摘要 —— 否则列表里会显示那段没整理的草稿，
                  //    作者会以为那是这一条正式填的内容（AI 与导出同样挡掉，见 isInternalFieldKey）。
                  .filter(([k, v]) => v && v.trim() && k !== nameKey && !isInternalFieldKey(k))
                  .map(([, v]) => v)[0] || '未填写'}
              </div>
              {/* 悬停操作：排序 / 删除 */}
              <div data-outline-actions className="flex items-center gap-1 mt-1.5 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity">
                <Button variant="bare" iconOnly size="xs"
                  disabled={i === 0}
                  onClick={e => { e.stopPropagation(); onMove(rec.id, -1) }}
                  className="text-ink-500 hover:text-amber disabled:opacity-30 disabled:cursor-not-allowed"
                  title="上移"
                >
                  <ChevronUp size={12} />
                </Button>
                <Button variant="bare" iconOnly size="xs"
                  disabled={i === shownRecords.length - 1}
                  onClick={e => { e.stopPropagation(); onMove(rec.id, 1) }}
                  className="text-ink-500 hover:text-amber disabled:opacity-30 disabled:cursor-not-allowed"
                  title="下移"
                >
                  <ChevronDown size={12} />
                </Button>
                <span className="flex-1" />
                {/* 🔴 2026-09-22 六维审计 P2：与 `AIConfigPanel` 同一个病 —— `icon-danger` 没传 size
                    ⇒ 走 ICON_SIZE.sm = h-8(32px)，而同一操作条左端的「上移 / 下移」是 `iconOnly size="xs"`(24px)，
                    被 `<span className="flex-1" />` 撑到两端后**差 8px**。补 `iconOnly size="xs"` 对齐。 */}
                <Button variant="icon-danger" iconOnly size="xs" onClick={e => { e.stopPropagation(); onRemove(rec.id) }} title={`删除该${noun}`}>
                  <Trash2 size={12} />
                </Button>
              </div>
            </div>
          )
        })}
      </MasterList>

      {/* 编辑区：全宽双栏（独立滚动） */}
      <div ref={detailScrollRef} data-outline-detail className="flex-1 min-w-0 min-h-0 overflow-y-auto overscroll-contain pr-1">
        {draft ? (
          <div className="space-y-4">
            <div className="flex items-center gap-3 flex-wrap">
              <h2 className="min-w-0 text-lg font-bold text-amber">
                <button type="button" onClick={onRename} title="点击改名（保存后生效）"
                  data-touch-target="1"
                  className="max-w-full [overflow-wrap:anywhere] text-left hover:text-amber-soft focus-visible:outline focus-visible:outline-2 focus-visible:outline-amber">
                  {draft.name}
                </button>
              </h2>
              <span className="text-10 text-ink-500">点击名称可改名 · 修改后点「保存」</span>
              <span className="flex-1" />
              <Button onClick={onDuplicate}
                title={`复制当前${noun}大纲为新${noun}`} variant="secondary" size="md" className="flex items-center">
                <Copy size={11} /> 复制
              </Button>
            </div>
            <div className="columns-1 xl:columns-2 gap-4 space-y-4">
              {tab.modules!.map(mod => {
                const modCustoms = customState.activeFields.filter(cf => cf.groupId === mod.name)
                return (
                <section key={mod.name} className="break-inside-avoid bg-ink-850 yfe-surface-2 rounded-xl border border-ink-700 overflow-hidden">
                  <div className="px-4 py-2.5 bg-ink-800 border-b border-ink-700 flex items-center gap-2">
                    <span className="w-1 h-3 rounded-full bg-amber/70" />
                    <h3 className="text-12 font-semibold text-ink-100">{mod.name}</h3>
                    <span className="text-10 text-ink-500 ml-auto">{mod.fields.length + modCustoms.length} 项</span>
                  </div>
                  <div className="divide-y divide-ink-700/60">
                    {mod.fields.map(field => {
                      const key = `${mod.name}::${field.name}`
                      const val = draft.data[key] ?? ''
                      return (
                        <div key={key} data-workspace-field={key} className="px-4 py-3 grid grid-cols-[140px_1fr] gap-3 hover:bg-ink-800/40 transition-colors">
                          <div>
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span
                                className="text-12 font-medium text-ink-100"
                                title={aliasLabels[key] === field.name ? undefined : `${field.name}（存储键不变，AI 按当前名称理解）`}
                              >{aliasLabels[key]}</span>
                              {hasAiField(draft.data, key) && <AiOriginBadge mode={hasAiField(draft.data, key)!} compact />}
                            </div>
                            {field.desc && <div className="field-desc mt-0.5">{field.desc}</div>}
                          </div>
                          <div>
                            <AutoTextarea
                              value={val}
                              onChange={v => updateField(key, v)}
                              placeholder="点击填写…"
                              className="text-12"
                              minHeight={32}
                            />
                            {!val && field.example && (
                              <div className="field-example flex items-start gap-1 mt-0.5">
                                <Info size={10} className="mt-0.5 shrink-0" />
                                <span>示例：{field.example}</span>
                              </div>
                            )}
                          </div>
                        </div>
                      )
                    })}
                  {modCustoms.map(cf => (
                      <div key={cf.key} data-workspace-field={cf.key} className="px-4 py-3 grid grid-cols-[140px_1fr] gap-3 hover:bg-ink-800/40 transition-colors">
                        <div>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-12 font-medium text-ink-100" title={cf.description || '自定义字段'}>{cf.label}</span>
                            {hasAiField(draft.data, cf.key) && <AiOriginBadge mode={hasAiField(draft.data, cf.key)!} compact />}
                          </div>
                          {cf.description && <div className="field-desc mt-0.5">{cf.description}</div>}
                        </div>
                        <div><AtlasCellInput field={cf} value={draft.data[cf.key] ?? ""} onChange={v => updateField(cf.key, v)} /></div>
                      </div>
                    ))}
                  </div>
                </section>
                )
              })}
              {(() => {
                const modNames = new Set((tab.modules ?? []).map(m => m.name))
                const extraCustoms = customState.activeFields.filter(cf => !modNames.has(cf.groupId))
                if (extraCustoms.length === 0) return null
                return (
                  <section className="break-inside-avoid bg-ink-850 yfe-surface-2 rounded-xl border border-ink-700 overflow-hidden">
                    <div className="px-4 py-2.5 bg-ink-800 border-b border-ink-700 flex items-center gap-2">
                      <span className="w-1 h-3 rounded-full bg-amber/70" />
                      <h3 className="text-12 font-semibold text-ink-100">自定义字段</h3>
                      <span className="text-10 text-ink-500 ml-auto">{extraCustoms.length} 项</span>
                    </div>
                    <div className="divide-y divide-ink-700/60">
                      {extraCustoms.map(cf => (
                        <div key={cf.key} data-workspace-field={cf.key} className="px-4 py-3 grid grid-cols-[140px_1fr] gap-3 hover:bg-ink-800/40 transition-colors">
                          <div>
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="text-12 font-medium text-ink-100" title={cf.description || '自定义字段'}>{cf.label}</span>
                              {hasAiField(draft.data, cf.key) && <AiOriginBadge mode={hasAiField(draft.data, cf.key)!} compact />}
                            </div>
                            {cf.description && <div className="field-desc mt-0.5">{cf.description}</div>}
                          </div>
                          <div><AtlasCellInput field={cf} value={draft.data[cf.key] ?? ""} onChange={v => updateField(cf.key, v)} /></div>
                        </div>
                      ))}
                    </div>
                  </section>
                )
              })()}
            </div>

            {/* ---------- 设定草稿箱（3.8.1 · 每张卡一份，与世界设定页签同一块 UI） ----------
                🔴 存在本卡 `data.__freeDraft__` 里，所以切条目 / 复制卡片 / 自动落库都天然跟着走；
                   内部字段在 AI 上下文、语义索引、设定集导出、左侧摘要与「已填 N 项」里统一挡掉。 */}
            <SettingDraftBox
              value={draft.data[FREE_DRAFT_KEY] ?? ''}
              onChange={v => updateField(FREE_DRAFT_KEY, v)}
              placeholder={isVolume
                ? '这一卷还没想清楚的部分先丢这儿：卷内几个想写的事件、和前后卷的衔接、暂时没法的伏笔……之后再整理成上面那些字段。'
                : '这一章还没想清楚的部分先丢这儿：几个想用的场景、对话灵感、章末想留下的钩子……之后再整理成上面那些字段。'}
              help={`还没想好上面那些字段怎么填时，先把想法堆在这儿 —— 一句话、一大段、杂乱无章都行，不做任何格式要求，框子会跟着文字一路长高。\n\n`
                + `· 这块内容「不发给 AI」：它只是你自己的落档处，不会进模型上下文、也不会进设定集导出。\n`
                + `· 想让它变成真正的设定 → 点「AI 整理到上方字段」：AI 读这段草稿，把内容整理进上面还没填的字段（已填的不动），你可以逐条改完再采用。\n`
                + `· 每张${noun}各有一份草稿箱，切换条目时各自独立保存；复制卡片时草稿也会一起复制。\n`
                + `· 整理进字段之后，那份内容才会被 AI 读到 —— 所以「填了草稿箱但 AI 不知道」是正常的。\n`}
              onOrganize={onOrganize}
              organizeDisabled={!writingReady || (draft.data[FREE_DRAFT_KEY] ?? '').trim().length === 0}
              organizeTitle={writingReady
                ? ((draft.data[FREE_DRAFT_KEY] ?? '').trim().length === 0 ? '先在草稿箱里写点什么，再让 AI 整理' : '让 AI 读这段草稿，整理进上方未填的字段')
                : blockedHint}
            />
          </div>
        ) : (
          <div className="h-full flex items-center justify-center text-ink-500 text-sm border border-dashed border-ink-700 rounded-xl">
            选择左侧{noun}或新建一个
          </div>
        )}
      </div>
    </MasterDetail>
  )
}
