/**
 * 人物小传页签（3.7.1 · W2/W3）
 *
 * 角色管理组独立页签：聚焦主要角色与次要角色，提供「人物生平小传正文 + 重要节点事件轴」双层结构。
 * 支持手动编辑、从 3.7.0 状态演变零消耗引入、角色卡双向跳转、Markdown 导出，以及 API / MCP / ACP 三模式 AI 整理。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ExternalLink, FileUp, History, Globe2, Loader2, Plus, Save, ScrollText, Sparkles, Tags, Undo2,
} from 'lucide-react'
import * as db from '@/lib/db'
import type { CustomOptionPayload } from '@/lib/db'
import type { NavigateToReference } from '@/lib/app/navigation'
import { TABS } from '@/lib/schema'
import type { CardRecord, Chapter, Volume } from '@/lib/types'
import { chapterSeqMap } from '@/lib/outline/chapterSeq'
import { tierLabelOf } from '@/lib/settings/charBioText'
import { readAliases } from '@/lib/settings/aliases'
import { resolveOptions } from '@/lib/settings/customOptions'
import { evolutionOf, readStateRecords, type StateRecord } from '@/lib/settings/stateTrack'
import {
  BIO_NODE_TAGS, BIO_TAG_COL_NAME, emptyBiography,
  readAllBiographies, renameBioNodeTag,
  saveBiographyProse, sortBioNodes,
  type BioEventNode, type CharacterBiography,
} from '@/lib/settings/charBiography'
import { useWritingReady } from '@/lib/agentHost/useWritingReady'
import { AI_ASSIST_ONLY_HINT, useAiModePolicy } from '@/lib/ai/aiModePolicy'
import { useSaveHotkey } from '@/lib/app/useSaveHotkey'
import { Button } from '@/components/common/Button'
import CustomSelect, { CUSTOM_OPTIONS_EVENT } from '@/components/common/CustomSelect'
import HelpPopover from '@/components/common/HelpPopover'
import PageHeader, { pageSummary } from '@/components/common/PageHeader'
import { MasterDetail, MasterList } from '@/components/common/MasterDetail'
import { LoadingState } from '@/components/common/LoadingState'
import AutoTextarea from '@/components/common/AutoTextarea'
import AIDataSourceNote from '@/components/ai/AIDataSourceNote'
import MentionPanel from '@/components/app/MentionPanel'
import { confirmDialog, showToast } from '@/components/dialogs/dialogs'
import WcpExportModal from '@/components/wcp/WcpExportModal'
import WcpImportModal from '@/components/wcp/WcpImportModal'
import { useWcpInboxOpenRequest } from '@/components/wcp/useWcpInboxWatch'
import {
  AddBioCharacterModal, BatchScanPanel, BioNodeForm, ComposePreviewPanel, StatePromotePanel, type ScanCandidate,
} from '@/components/world/CharacterBioPanels'
import CharacterBioMasterList from '@/components/world/CharacterBioMasterList'
import CharacterBioNodeCard from '@/components/world/CharacterBioNodeCard'
import { useCharacterBioNodes } from '@/components/world/useCharacterBioNodes'
import { useCharacterBioCards } from '@/components/world/useCharacterBioCards'

interface Props {
  focusRowId?: string | null
  onFocusConsumed?: () => void
  onNavigate?: (id: string, chapterId?: string, rowId?: string) => void
  onNavigateReference?: NavigateToReference
}

export default function CharacterBioPage({ focusRowId, onFocusConsumed, onNavigate, onNavigateReference }: Props) {
  const tabMeta = useMemo(() => TABS.find(t => t.id === 'char-bio'), [])
  const { ready: writingReady, viaAcp, agentName, generation, blockedHint } = useWritingReady()
  const assistOnly = useAiModePolicy() === 'assist-only'

  const [loaded, setLoaded] = useState(false)
  const [cards, setCards] = useState<CardRecord[]>([])
  const [bios, setBios] = useState<Record<string, CharacterBiography>>({})
  const [stateRecords, setStateRecords] = useState<StateRecord[]>([])
  const [chapters, setChapters] = useState<{ chapter: Chapter; chapterNo: number }[]>([])

  const [query, setQuery] = useState('')
  const [collapsedTiers, setCollapsedTiers] = useState<Set<string>>(() => new Set())
  const [activeId, setActiveId] = useState<string | null>(null)
  const [proseDraft, setProseDraft] = useState('')
  const [savingProse, setSavingProse] = useState(false)

  const [tagFilter, setTagFilter] = useState<string>('全部')
  const [tagOptionsPayload, setTagOptionsPayload] = useState<CustomOptionPayload>({ items: [], hidden: [] })
  const [manageTagsOpen, setManageTagsOpen] = useState(false)
  const [addModalOpen, setAddModalOpen] = useState(false)
  const [addingBio, setAddingBio] = useState(false)
  const [mention, setMention] = useState<{ id: string; name: string; aliases: string[] } | null>(null)
  const [formOpen, setFormOpen] = useState(false)
  const [editingNode, setEditingNode] = useState<BioEventNode | null>(null)
  const [nodeSaving, setNodeSaving] = useState(false)

  const [promoteOpen, setPromoteOpen] = useState(false)
  const [scanOpen, setScanOpen] = useState(false)
  const [scanning, setScanning] = useState(false)
  const [scanCandidates, setScanCandidates] = useState<ScanCandidate[] | null>(null)
  const [scanPicked, setScanPicked] = useState<Set<string>>(new Set())
  const [scanMaxChapterNo, setScanMaxChapterNo] = useState(0)

  const [composing, setComposing] = useState(false)
  const [composePreview, setComposePreview] = useState<{ mode: 'draft' | 'continue'; text: string } | null>(null)
  /** 3.7.3 · WCP 小传资料包：导出 / 回流（回流 Part 1 可填入小传草稿，Part 2 里程碑勾选追加） */
  const [wcpExportOpen, setWcpExportOpen] = useState(false)
  const [wcpImportOpen, setWcpImportOpen] = useState(false)
  useWcpInboxOpenRequest(setWcpImportOpen)

  const abortRef = useRef<AbortController | null>(null)
  useEffect(() => () => { abortRef.current?.abort() }, [])

  const loadAll = useCallback(async () => {
    const [mainList, secList, npcList, bioMap, stList, vols, chs, tagOpts] = await Promise.all([
      db.getCardRecords('char-main').catch(() => [] as CardRecord[]),
      db.getCardRecords('char-secondary').catch(() => [] as CardRecord[]),
      db.getCardRecords('char-npc').catch(() => [] as CardRecord[]),
      readAllBiographies(),
      readStateRecords(),
      db.getAllVolumes().catch(() => [] as Volume[]),
      db.getAllChapters().catch(() => [] as Chapter[]),
      db.getCustomOptions('char-bio', BIO_TAG_COL_NAME).catch((): CustomOptionPayload => ({ items: [], hidden: [] })),
    ])
    const allCards = [...mainList, ...secList, ...npcList]
    const seq = chapterSeqMap(vols, chs)
    const orderedChs = chs
      .map(ch => ({ chapter: ch, chapterNo: seq.get(ch.id) ?? 0 }))
      .filter(x => x.chapterNo > 0)
      .sort((a, b) => a.chapterNo - b.chapterNo)
    setCards(allCards)
    setBios(bioMap)
    setStateRecords(stList)
    setChapters(orderedChs)
    setTagOptionsPayload(tagOpts)
    setLoaded(true)
    setActiveId(prev => {
      if (prev && allCards.some(c => c.id === prev)) return prev
      return allCards.find(c => c.id in bioMap)?.id ?? null
    })
  }, [])

  useEffect(() => { void loadAll() }, [loadAll])

  useEffect(() => {
    let alive = true
    const onChanged = (e: Event) => {
      const d = (e as CustomEvent<{ tabId?: string; colName?: string }>).detail
      if (!d || d.tabId !== 'char-bio' || d.colName !== BIO_TAG_COL_NAME) return
      void db.getCustomOptions('char-bio', BIO_TAG_COL_NAME).then(p => {
        if (alive) setTagOptionsPayload(p)
      }).catch(() => {})
    }
    window.addEventListener(CUSTOM_OPTIONS_EVENT, onChanged)
    return () => { alive = false; window.removeEventListener(CUSTOM_OPTIONS_EVENT, onChanged) }
  }, [])

  useEffect(() => {
    if (focusRowId && cards.some(c => c.id === focusRowId)) {
      setActiveId(focusRowId)
      onFocusConsumed?.()
    }
  }, [focusRowId, cards, onFocusConsumed])

  const selectedCard = useMemo(
    () => cards.find(c => c.id === activeId) ?? null,
    [cards, activeId],
  )
  const selectedBio = useMemo(
    () => (selectedCard ? (bios[selectedCard.id] ?? emptyBiography(selectedCard.id)) : null),
    [selectedCard, bios],
  )
  const proseDirty = !!selectedBio && proseDraft !== selectedBio.prose

  useEffect(() => {
    setProseDraft(selectedBio?.prose ?? '')
    setFormOpen(false)
    setEditingNode(null)
    setPromoteOpen(false)
    setScanOpen(false)
    setScanCandidates(null)
    setScanPicked(new Set())
    setComposePreview(null)
  }, [selectedCard?.id, selectedBio?.prose])

  const switchCharacter = async (nextId: string) => {
    if (nextId === activeId) return
    if (proseDirty && selectedCard) {
      const leave = await confirmDialog({
        title: '小传正文尚未保存',
        message: `「${selectedCard.name}」的小传正文有未保存改动，切换角色会丢弃这些改动。是否继续切换？`,
        confirmText: '放弃改动并切换',
        cancelText: '留在本角色',
      })
      if (!leave) return
    }
    setActiveId(nextId)
  }

  const handleSaveProse = useCallback(async () => {
    if (!selectedCard || savingProse || !proseDirty) return
    setSavingProse(true)
    try {
      const r = await saveBiographyProse(selectedCard.id, proseDraft)
      if (!r.ok || !r.bio) {
        showToast('保存小传失败，原内容未变动，请重试', 'error')
        return
      }
      setBios(prev => ({ ...prev, [selectedCard.id]: r.bio! }))
      showToast('已保存角色小传正文', 'success')
    } catch (e) {
      showToast('保存小传失败：' + (e instanceof Error ? e.message : String(e)), 'error')
    } finally {
      setSavingProse(false)
    }
  }, [selectedCard, savingProse, proseDirty, proseDraft])

  useSaveHotkey(handleSaveProse, !!selectedCard && proseDirty && !savingProse)

  const bioCardIdsSet = useMemo(() => new Set(Object.keys(bios)), [bios])
  const bioCards = useMemo(
    () => cards.filter(c => bioCardIdsSet.has(c.id) || c.id === activeId),
    [cards, bioCardIdsSet, activeId],
  )

  /** 卡片级动作：导出 Markdown / 新建或切换小传 / 删除小传（见 useCharacterBioCards） */
  const { handleExportMd, handlePickCharacterForBio, handleDeleteBiography } = useCharacterBioCards({
    cards, selectedCard, selectedBio, proseDraft, proseDirty, activeId, bios, bioCardIdsSet,
    addingBio, setBios, setActiveId, setAddingBio, setAddModalOpen, setQuery, switchCharacter,
  })

  const filteredCards = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return bioCards
    return bioCards.filter(c => {
      if (c.name.toLowerCase().includes(q)) return true
      const aliases = readAliases(c.tabId, c.data)
      return aliases.some(a => a.toLowerCase().includes(q))
    })
  }, [bioCards, query])

  const mainCards = useMemo(() => filteredCards.filter(c => c.tabId === 'char-main'), [filteredCards])
  const secCards = useMemo(() => filteredCards.filter(c => c.tabId === 'char-secondary'), [filteredCards])
  const npcCards = useMemo(() => filteredCards.filter(c => c.tabId === 'char-npc'), [filteredCards])

  const charStates = useMemo(() => {
    if (!selectedCard) return []
    const pid = selectedCard.projectId || db.getCurrentProjectId() || ''
    return evolutionOf(stateRecords, { kind: 'card', tabId: selectedCard.tabId, id: selectedCard.id, projectId: pid })
  }, [selectedCard, stateRecords])

  const resolvedTagNames = useMemo(
    () => resolveOptions([...BIO_NODE_TAGS], tagOptionsPayload).map(o => o.name),
    [tagOptionsPayload],
  )
  const displayTagOf = useCallback(
    (raw: string) => tagOptionsPayload.renamed?.[raw] ?? raw,
    [tagOptionsPayload.renamed],
  )

  const sortedNodes = useMemo(() => sortBioNodes(selectedBio?.nodes ?? []), [selectedBio])
  const allFilterTags = useMemo(() => {
    const base = ['全部', ...resolvedTagNames]
    const seen = new Set(base)
    for (const n of sortedNodes) {
      const label = displayTagOf(n.tag)
      if (label && !seen.has(label)) {
        seen.add(label)
        base.push(label)
      }
    }
    return base
  }, [resolvedTagNames, sortedNodes, displayTagOf])

  useEffect(() => {
    if (tagFilter !== '全部' && !allFilterTags.includes(tagFilter)) {
      setTagFilter('全部')
    }
  }, [tagFilter, allFilterTags])

  const visibleNodes = useMemo(
    () => (tagFilter === '全部'
      ? sortedNodes
      : sortedNodes.filter(n => displayTagOf(n.tag) === tagFilter || n.tag === tagFilter)),
    [sortedNodes, tagFilter, displayTagOf],
  )
  const prequelNodes = useMemo(() => visibleNodes.filter(n => n.phase === 'prequel'), [visibleNodes])
  const storyNodes = useMemo(() => visibleNodes.filter(n => n.phase === 'story'), [visibleNodes])
  const allPrequelCount = useMemo(() => sortedNodes.filter(n => n.phase === 'prequel').length, [sortedNodes])
  /** 节点 CRUD 与两条 AI 链路（见 useCharacterBioNodes） */
  const {
    refreshSelectedBio, handleSaveNode, handleDeleteNode, handleReorderPrequel, handlePromoteStates,
    handleScanChapters, handleApplyScan, handleCompose,
  } = useCharacterBioNodes({
    selectedCard, selectedBio, sortedNodes, chapters, resolvedTagNames, proseDraft, charStates,
    writingReady, viaAcp, agentName, generation, allPrequelCount,
    scanCandidates, scanPicked, scanMaxChapterNo, scanning, composing, nodeSaving, editingNode, abortRef,
    setBios, setFormOpen, setEditingNode, setNodeSaving, setScanning, setScanCandidates,
    setScanPicked, setScanMaxChapterNo, setComposing, setComposePreview, setScanOpen,
  })

  const handleRenameTag = async (oldName: string, newName: string) => {
    const next = newName.trim()
    if (!oldName.trim() || !next || oldName === next) return
    const prevDisplay = tagOptionsPayload.renamed?.[oldName]
    let totalUpdated = 0
    const r1 = await renameBioNodeTag(oldName, next)
    if (r1.ok) totalUpdated += r1.updated
    if (prevDisplay && prevDisplay !== oldName) {
      const r2 = await renameBioNodeTag(prevDisplay, next)
      if (r2.ok) totalUpdated += r2.updated
    }
    if (totalUpdated > 0) {
      const fresh = await readAllBiographies()
      setBios(fresh)
    }
    setTagFilter(prev => (prev === oldName || prev === prevDisplay ? next : prev))
  }

  const toggleTier = (title: string) => {
    setCollapsedTiers(prev => {
      const next = new Set(prev)
      if (next.has(title)) next.delete(title)
      else next.add(title)
      return next
    })
  }

  if (!loaded) return <div className="page-enter h-full min-h-0 flex flex-col"><LoadingState /></div>

  /** 最近一章：小传候选节点需要一个章坐标（只用于记录，不会改正文） */
  const latestChapter = chapters.reduce<{ chapter: Chapter; chapterNo: number } | null>(
    (acc, cur) => (!acc || cur.chapterNo > acc.chapterNo ? cur : acc), null,
  )

  return (
    <div className="page-enter h-full min-h-0 flex flex-col">
      <PageHeader
        title="角色小传"
        description={pageSummary(tabMeta?.description, '主要与次要角色的生平小传与重要节点事件轴')}
        help={(
          <HelpPopover title="角色小传怎么用" width="22rem" size={14}>
            <div className="space-y-1.5">
              <p>· 分上下两层：上层写角色生平小传长文，下层按「开篇前 → 正文章号」记重要里程碑节点。</p>
              <p>· 前传节点可手动上下调序；正文节点按章号升序，并可直接点「原文」回正文。</p>
              <p>· 节点类型支持自定义增、改、删（含预填类型）；可从「状态演变」零消耗引入，或在「颉文姬 · 整理」自动抽取。</p>
              <AIDataSourceNote feature="char-bio" />
            </div>
          </HelpPopover>
        )}
        actions={(
          <div className="flex flex-wrap items-center gap-2">
            {selectedCard && (
              <>
                <Button
                  variant="toggle"
                  size="md"
                  selected={proseDirty}
                  disabled={!proseDirty || savingProse}
                  onClick={() => void handleSaveProse()}
                  title={proseDirty ? '保存小传正文（Ctrl+S）' : '小传正文已保存'}
                >
                  <Save size={14} /> {savingProse ? '保存中…' : proseDirty ? '保存正文' : '已保存'}
                </Button>
                {/* 🔴 2026-11-25 主人指正：导出是「把内容送出去」，箭头该朝上；
                    此前用 Download（向下）表达的是「拿进来」，与导入同义，语义反了。
                    与 BookVersionPanel 的「导出」（FileUp）保持一致。 */}
                <Button variant="secondary" size="md" onClick={() => setWcpExportOpen(true)}
                  title="导出该角色的小传资料包，交给网页模型整理">
                  <Globe2 size={14} /> WCP 小传包
                </Button>
                <Button variant="secondary" size="md" onClick={handleExportMd}>
                  <FileUp size={14} /> 导出 Markdown
                </Button>
              </>
            )}
            <Button variant="primary" size="md" onClick={() => setAddModalOpen(true)}>
              <Plus size={14} /> 新增角色小传
            </Button>
          </div>
        )}
      />

      {bioCards.length === 0 ? (
        <div className="flex-1 flex flex-col items-center justify-center border border-dashed border-ink-700 rounded-xl text-ink-500 gap-2.5 p-8">
          <ScrollText size={26} className="text-ink-600" />
          <p className="text-13 text-ink-300">{cards.length > 0 ? '还没有建立任何角色小传' : '项目内还没有角色卡'}</p>
          <p className="text-11 text-ink-500">
            {cards.length > 0
              ? '请从已有「主要角色 / 次要角色 / NPC 角色」中挑选人物，即可开始编写小传正文与节点轴。'
              : '请先在「主要角色」「次要角色」或「NPC 角色」页签建好角色卡，再来这里编写小传。'}
          </p>
          <div className="flex flex-wrap items-center gap-2 pt-1">
            {cards.length > 0 ? (
              <Button variant="primary" size="sm" onClick={() => setAddModalOpen(true)}>
                <Plus size={13} /> 新增角色小传
              </Button>
            ) : (
              <Button variant="secondary" size="sm" onClick={() => onNavigate?.('char-main')}>前往主要角色</Button>
            )}
          </div>
        </div>
      ) : (
        <MasterDetail>
          <MasterList
            widthClass="w-44 lg:w-52"
            query={query}
            onQueryChange={setQuery}
            placeholder="搜角色名或别称…"
            isEmpty={filteredCards.length === 0}
            emptyHint="没有匹配的角色"
          >
            <div className="space-y-3">
              <CharacterBioMasterList
                title="主要角色"
                list={mainCards}
                activeId={activeId}
                bios={bios}
                proseDirty={proseDirty}
                searching={!!query.trim()}
                collapsed={collapsedTiers}
                onToggleTier={toggleTier}
                onSelect={id => void switchCharacter(id)}
                onMention={setMention}
                onDelete={c => void handleDeleteBiography(c)}
              />
              <CharacterBioMasterList
                title="次要角色"
                list={secCards}
                activeId={activeId}
                bios={bios}
                proseDirty={proseDirty}
                searching={!!query.trim()}
                collapsed={collapsedTiers}
                onToggleTier={toggleTier}
                onSelect={id => void switchCharacter(id)}
                onMention={setMention}
                onDelete={c => void handleDeleteBiography(c)}
              />
              <CharacterBioMasterList
                title="NPC 角色"
                list={npcCards}
                activeId={activeId}
                bios={bios}
                proseDirty={proseDirty}
                searching={!!query.trim()}
                collapsed={collapsedTiers}
                onToggleTier={toggleTier}
                onSelect={id => void switchCharacter(id)}
                onMention={setMention}
                onDelete={c => void handleDeleteBiography(c)}
              />
            </div>
          </MasterList>

          <div className="flex-1 min-w-0 min-h-0 overflow-y-auto overscroll-contain pr-1 space-y-4">
            {selectedCard && selectedBio && (
              <>
                {/* 角色头条 */}
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-ink-700/75 yfe-surface-2 px-4 py-3 ws-surface">
                  <div className="flex items-center gap-2 min-w-0">
                    <h2 className="text-15 font-semibold text-ink-50 truncate">{selectedCard.name}</h2>
                    <span className="px-2 py-0.5 rounded-full text-10 bg-amber/15 text-amber border border-amber/30">
                      {tierLabelOf(selectedCard.tabId)}
                    </span>
                    <span className="text-11 text-ink-500 ws-num">{sortedNodes.length} 个重要节点</span>
                  </div>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      if (onNavigateReference) {
                        onNavigateReference({ tabId: selectedCard.tabId, label: selectedCard.name, rowId: selectedCard.id, sourceId: selectedCard.id })
                      } else {
                        onNavigate?.(selectedCard.tabId, undefined, selectedCard.id)
                      }
                    }}
                  >
                    <ExternalLink size={13} /> 回到角色卡
                  </Button>
                </div>

                {/* 上层：人物生平小传正文 */}
                {!(selectedCard.id in bios) && (
                  <div className="rounded-lg border border-amber/30 bg-amber/8 px-3 py-2 text-11 text-amber">
                    该角色暂无小传 —— 直接在下方输入或用 AI 起草后保存，即可创建小传。
                  </div>
                )}
                <section className="rounded-xl border border-ink-700/75 yfe-surface-2 p-4 space-y-3 ws-surface">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h3 className="text-13 font-semibold text-ink-100">一、人物生平小传正文</h3>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {proseDirty && (
                        <Button variant="secondary" size="sm" onClick={() => setProseDraft(selectedBio.prose)}>
                          <Undo2 size={13} /> 撤销
                        </Button>
                      )}
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={assistOnly || !writingReady || composing}
                        title={assistOnly ? AI_ASSIST_ONLY_HINT : (!writingReady ? blockedHint : '根据角色卡、重要节点与状态演变生成小传')}
                        onClick={() => void handleCompose(proseDraft.trim() ? 'continue' : 'draft')}
                      >
                        {composing ? <Loader2 size={13} className="animate-spin" /> : <Sparkles size={13} />}
                        {composing ? '生成中…' : proseDraft.trim() ? 'AI 续写小传' : 'AI 起草小传'}
                      </Button>
                    </div>
                  </div>
                  <AutoTextarea
                    value={proseDraft}
                    onChange={setProseDraft}
                    minRows={5}
                    maxHeight={0}
                    placeholder={`为「${selectedCard.name}」撰写人物生平小传（支持自由分段）…`}
                    className="w-full rounded-lg border border-ink-700 yfe-surface-1 px-3 py-2.5 text-13 text-ink-100 leading-relaxed outline-none focus:border-amber/50"
                  />
                  {composePreview && (
                    <ComposePreviewPanel
                      mode={composePreview.mode}
                      text={composePreview.text}
                      hasExisting={!!proseDraft.trim()}
                      onAppend={() => {
                        setProseDraft(prev => (prev.trim() ? `${prev.trimEnd()}\n\n${composePreview.text}` : composePreview.text))
                        setComposePreview(null)
                      }}
                      onReplace={() => {
                        setProseDraft(composePreview.text)
                        setComposePreview(null)
                      }}
                      onDiscard={() => setComposePreview(null)}
                    />
                  )}
                </section>

                {/* 下层：重要节点事件轴 */}
                <section className="rounded-xl border border-ink-700/75 yfe-surface-2 p-4 space-y-3 ws-surface">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h3 className="text-13 font-semibold text-ink-100">二、重要节点事件轴</h3>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <Button variant="secondary" size="sm" onClick={() => setPromoteOpen(v => !v)}>
                        <History size={13} /> 从状态演变引入（{charStates.length}）
                      </Button>
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => setScanOpen(v => !v)}
                        title="按章节范围抽取该角色的里程碑节点候选"
                      >
                        <Sparkles size={13} /> AI 从正文整理节点
                      </Button>
                      <Button
                        variant="primary"
                        solid
                        size="sm"
                        onClick={() => { setEditingNode(null); setFormOpen(true) }}
                      >
                        <Plus size={13} /> 新增节点
                      </Button>
                    </div>
                  </div>

                  {/* 动态节点类型筛选 + 自定义管理入口 */}
                  <div className="flex flex-wrap items-center gap-1.5">
                    {allFilterTags.map(tag => (
                      <Button
                        key={tag}
                        variant="toggle"
                        size="sm"
                        selected={tagFilter === tag}
                        onClick={() => setTagFilter(tag)}
                      >
                        {tag}
                      </Button>
                    ))}
                    <Button
                      variant="toggle"
                      size="sm"
                      selected={manageTagsOpen}
                      onClick={() => setManageTagsOpen(v => !v)}
                      title="新增自定义节点类型，或重命名、移除默认类型"
                      className="ml-auto"
                    >
                      <Tags size={13} /> 管理类型
                    </Button>
                  </div>

                  {manageTagsOpen && (
                    <div className="flex flex-wrap items-center gap-2.5 rounded-lg border border-ink-700 bg-ink-900/60 px-3 py-2">
                      <span className="text-12 text-ink-300 shrink-0">自定义节点类型：</span>
                      <div className="w-56 h-8 rounded-lg border border-ink-700 bg-ink-950 px-1 flex items-center focus-within:border-amber/50">
                        <CustomSelect
                          tabId="char-bio"
                          colName={BIO_TAG_COL_NAME}
                          options={[...BIO_NODE_TAGS]}
                          value={tagFilter === '全部' ? '' : tagFilter}
                          onChange={v => setTagFilter(v || '全部')}
                          payload={tagOptionsPayload}
                          onRenameBuiltin={(oldName, newName) => void handleRenameTag(oldName, newName)}
                        />
                      </div>
                    </div>
                  )}

                  {formOpen && (
                    <BioNodeForm
                      key={editingNode?.id ?? 'new'}
                      initial={editingNode}
                      nextPrequelOrder={allPrequelCount}
                      saving={nodeSaving}
                      defaultTag={resolvedTagNames[0]}
                      tagOptionsPayload={tagOptionsPayload}
                      onRenameTag={(oldName, newName) => void handleRenameTag(oldName, newName)}
                      onCancel={() => { setFormOpen(false); setEditingNode(null) }}
                      onSubmit={handleSaveNode}
                    />
                  )}

                  {promoteOpen && (
                    <StatePromotePanel
                      records={charStates}
                      existingNodes={selectedBio.nodes}
                      busy={nodeSaving}
                      onPromote={handlePromoteStates}
                      onClose={() => setPromoteOpen(false)}
                    />
                  )}

                  {scanOpen && (
                    <BatchScanPanel
                      chapterCount={chapters.length}
                      lastScannedNo={selectedBio.lastScannedChapterNo ?? 0}
                      writingReady={writingReady}
                      blockedHint={blockedHint}
                      scanning={scanning}
                      candidates={scanCandidates}
                      picked={scanPicked}
                      onTogglePick={key => setScanPicked(prev => {
                        const next = new Set(prev)
                        if (next.has(key)) next.delete(key)
                        else next.add(key)
                        return next
                      })}
                      onScan={(f, t) => void handleScanChapters(f, t)}
                      onApply={() => void handleApplyScan()}
                      onClose={() => setScanOpen(false)}
                    />
                  )}

                  {visibleNodes.length === 0 ? (
                    <div className="rounded-lg border border-dashed border-ink-700 py-8 text-center text-12 text-ink-500">
                      {sortedNodes.length === 0
                        ? '还没有重要节点，可点上方「新增节点」、「从状态演变引入」或「AI 从正文整理节点」。'
                        : `「${tagFilter}」分类下暂无节点。`}
                    </div>
                  ) : (
                    <div className="space-y-4">
                      {prequelNodes.length > 0 && (
                        <div className="space-y-2">
                          <div className="text-11 font-medium text-ink-400">开篇前（前传 · {prequelNodes.length}）</div>
                          <div className="space-y-2">
                            {prequelNodes.map((n, idx) => (
                              <CharacterBioNodeCard
                                key={n.id}
                                node={n}
                                idx={idx}
                                totalInGroup={prequelNodes.length}
                                displayTag={displayTagOf(n.tag)}
                                onNavigateChapter={id => onNavigate?.('editor', id)}
                                onEdit={() => { setEditingNode(n); setFormOpen(true) }}
                                onDelete={() => void handleDeleteNode(n)}
                                onReorder={dir => void handleReorderPrequel(n.id, dir)}
                              />
                            ))}
                          </div>
                        </div>
                      )}
                      {storyNodes.length > 0 && (
                        <div className="space-y-2">
                          <div className="text-11 font-medium text-ink-400">正文阶段（按章升序 · {storyNodes.length}）</div>
                          <div className="space-y-2">
                            {storyNodes.map((n, idx) => (
                              <CharacterBioNodeCard
                                key={n.id}
                                node={n}
                                idx={idx}
                                totalInGroup={storyNodes.length}
                                displayTag={displayTagOf(n.tag)}
                                onNavigateChapter={id => onNavigate?.('editor', id)}
                                onEdit={() => { setEditingNode(n); setFormOpen(true) }}
                                onDelete={() => void handleDeleteNode(n)}
                                onReorder={dir => void handleReorderPrequel(n.id, dir)}
                              />
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </section>
              </>
            )}
          </div>
        </MasterDetail>
      )}
      {selectedCard && (
        <>
          <WcpExportModal
            open={wcpExportOpen}
            onClose={() => setWcpExportOpen(false)}
            scene="bio-organize"
            chapterId={latestChapter?.chapter.id}
            chapterNo={latestChapter?.chapterNo ?? 0}
            draft={proseDraft}
            focusCharacterId={selectedCard.id}
            focusCharacterName={selectedCard.name}
            onOpenImport={() => setWcpImportOpen(true)}
          />
          <WcpImportModal
            open={wcpImportOpen}
            onClose={() => setWcpImportOpen(false)}
            scene="bio-organize"
            chapterId={latestChapter?.chapter.id}
            chapterNo={latestChapter?.chapterNo ?? 0}
            content={proseDraft}
            onUseBody={text => setProseDraft(text)}
            useBodyLabel="填入小传草稿"
            onApplied={() => void refreshSelectedBio(selectedCard.id)}
          />
        </>
      )}
      <AddBioCharacterModal
        open={addModalOpen}
        cards={cards}
        existingBioIds={bioCardIdsSet}
        adding={addingBio}
        onClose={() => setAddModalOpen(false)}
        onPick={handlePickCharacterForBio}
        onNavigateTab={tabId => { setAddModalOpen(false); onNavigate?.(tabId) }}
      />
      {mention && (
        <MentionPanel
          name={mention.name}
          aliases={mention.aliases}
          onClose={() => setMention(null)}
          onNavigate={onNavigate ?? (() => {})}
          onNavigateReference={onNavigateReference}
        />
      )}
    </div>
  )
}
