import { useEffect, useLayoutEffect, useState, useCallback, useMemo, useRef, useSyncExternalStore } from 'react'
import { UNSAVED_CHANGES_HINT } from '@/lib/constants'
import { Z } from '@/lib/app/zLayer'
import type { TabDef, CardRecord } from '@/lib/types'
import { type VisCtx } from '@/lib/schema'
import { getCardRecords, getCardRecordsFor, saveCardRecord, deleteCardRecord, getCurrentProjectId } from '@/lib/db'
import { filterRowsInPiece, withPieceScope, PIECE_SCOPE_KEY } from '@/lib/collection/scope'
import { clearFreeDraft } from '@/lib/editor/freeDraft'
import { uid } from '@/lib/app/id'
import { candidateApplyContext, captureCandidateOwner } from '@/lib/ai/candidateContext'
import { getStorageContextEpoch, subscribeStorageContext } from '@/lib/storage/contextEpoch'
import { captureStorageWriteOwner } from '@/lib/storage/writeOwner'
import { captureOwnedOperation } from '@/lib/storage/ownedOperation'
import { cardLeaseKey, registerFormEditor, waitForAgentForm, withFormSave } from '@/lib/agentHost/formLease'
import { Plus, Trash2, UserRound, Layers, Save, EyeOff, Search, Sparkles, Wand2, ScrollText } from 'lucide-react'
import { useCardDraftSave } from './useCardDraftSave'
import DraftSaveFeedback from '@/components/common/DraftSaveFeedback'
import PageInfoNotes from '@/components/common/PageInfoNotes'
import { readPortraitFile } from '@/lib/media/imagePortrait'
import HelpPopover from '@/components/common/HelpPopover'
import { PAGE_DESCRIPTION_CLASS, PAGE_HEADER_STICKY_CLASS, PAGE_TITLE_CLASS, pageSummary } from '@/components/common/PageHeader'
import CharacterTools from '@/components/world/CharacterTools'
import { characterProfileFacts } from '@/lib/world/characterProfile'
import { confirmDialog, showToast } from '@/components/dialogs/dialogs'
import { useWritingReady } from '@/lib/agentHost/useWritingReady'
import { useSaveHotkey } from '@/lib/app/useSaveHotkey'
import { useCardBatchActions } from '@/components/common/useCardBatchActions'
import { CardBatchHeader } from '@/components/common/CardBatchHeader'
import { BatchCheckbox } from '@/components/common/BatchActionBar'
import { useEntityRenameFlow } from '@/components/dialogs/useEntityRenameFlow'
import { TAB_TO_ENTITY_KIND } from '@/lib/world/entityRename'
import FieldAliasButton from '@/components/sheets/FieldAliasButton'
import ModuleFieldManagerButton from '@/components/sheets/ModuleFieldManager'
import { MasterDetail, MasterList, useMasterFilter, useMasterQuery } from '@/components/common/MasterDetail'
import { useMasterRecordNavigation } from '@/components/common/useMasterRecordNavigation'
import { aiCapabilityOf } from '@/lib/ai/aiScope'
import { AiOriginSummaryPill, confirmClearAiOrigin, useAiOriginGuard } from '@/components/common/AiOriginBadge'
import { clearAiField, clearAllAiOrigin, countAiFields, hasAiField, markAiFields, markAiRecord } from '@/lib/ai/aiOrigin'
import type { AiModeTag } from '@/lib/types'
import { Button } from '@/components/common/Button'
import { SaveFab } from '@/components/common/SaveFab'
import { LoadingState } from '@/components/common/LoadingState'
import { usePersistedBool } from '@/lib/settings/uiPrefs'
import { readAliases } from '@/lib/settings/aliases'
import { buildCardRecords, exportCardsCsv } from '@/lib/storage/cardIO'
import { planCardMove } from '@/lib/world/cardMove'
import { downloadBlob } from '@/lib/storage/zip'
import type { ImportRowResult } from '@/lib/storage/tableIO'
import { isTemplateTab } from '@/lib/templates/eligible'
import { guardTabWrite, type TabWriteSource } from '@/lib/templates/migrationGuard'
import { useDetailWorkspaceView } from '@/components/common/useDetailWorkspaceView'
import type { NavigateToReference } from '@/lib/app/navigation'
import { useCharacterCardTemplate } from '@/components/world/useCharacterCardTemplate'
import { CharacterDetailPane } from '@/components/world/CharacterDetailPane'
import { CharacterSheetDialogs } from '@/components/world/CharacterSheetDialogs'

interface Props {
  tab: TabDef
  /**
   * 从别处（如酒馆「推演报告」里的定位链接）跳过来时，要**直接打开的那条记录**。
   * 🔴 审计 P1-5：card 类页签以前收不到这个参数 —— 报告里指向角色卡的问题，
   *    点进来只是切了个页签、什么都不选中，作者会以为那个链接是坏的。
   */
  focusRowId?: string | null
  onFocusConsumed?: () => void
  /** 跳转页签 / 正文（3.1 P1「资料提及」面板的章节跳转用） */
  onNavigate?: (id: string, chapterId?: string) => void
  /**
   * 3.3.0 UX05：带来源的关联跳转（记下来源，目标页给「返回」入口）。
   * 第 4 参是**来源记录 id**（当前这张卡）—— 返回时按行目标选中同一张卡，
   * 否则回来只剩页签、作者还得自己再找一遍那张卡。
   */
  onNavigateReference?: NavigateToReference
  /**
   * 可见性上下文（3.1.x）：透传给批量导入弹窗，供「AI 智能拆分」注入候选值
   * （角色名 / 势力名等）。与 `TableSheet` 的 `ctx` 同一口径。
   */
  ctx?: VisCtx
}

export default function CharacterSheet(props: Props) {
  useSyncExternalStore(subscribeStorageContext, getStorageContextEpoch)
  return <CharacterSheetWorkspace key={candidateApplyContext()} {...props} />
}

function CharacterSheetWorkspace({ tab, focusRowId, onFocusConsumed, onNavigate, onNavigateReference, ctx = { type: 'full', features: [] } }: Props) {
  // 4.1.0 短篇小说合集：角色卡严格按当前篇目过滤（无公共层；未选篇目为空）
  const pieceScoped = ctx.collection === 'short-story'
  const scopePiece = (ctx.collectionPieceId ?? '').trim()
  const [draftStorageOwner] = useState(() => {
    const projectId = getCurrentProjectId()
    return { projectId, ...captureStorageWriteOwner(projectId) }
  })
  const [records, setRecords] = useState<CardRecord[]>([])
  const [activeId, setActiveId] = useState<string | null>(null)
  const [loaded, setLoaded] = useState(false)
  // 当前编辑中的本地副本（dirty 状态）
  const [draft, setDraft] = useState<CardRecord | null>(null)
  /** B7：立绘压缩中（压缩是异步的，要防重复点击） */
  const [portraitBusy, setPortraitBusy] = useState(false)
  const portraitRequest = useRef({ version: 0 })
  useEffect(() => {
    const request = portraitRequest.current
    request.version++
    setPortraitBusy(false)
    return () => { request.version++ }
  }, [activeId, tab.id])
  // AI 新增弹窗（原「AI 补全」，2026-10-03 改名 —— 它实际是凭空建一张新卡）
  const [showFill, setShowFill] = useState(false)
  // AI 补全弹窗（在**当前这张卡**上补空白字段，已填的保留）
  const [showFillExisting, setShowFillExisting] = useState(false)
  // 筛选：开启后隐藏「人物状态 = 已退场」的角色，避免角色过多时难以定位
  const [hideRetired, setHideRetired] = usePersistedBool('character-sheet-hide-retired', false)
  /** 「资料提及」面板（3.1 P1）：卡片标题行放大镜按钮打开，纯读不落库 */
  const [mention, setMention] = useState<{ id: string; name: string; aliases: string[] } | null>(null)
  /** 批量导入弹窗（3.1.x）：角色页签的「导入」按钮打开 */
  const [showImport, setShowImport] = useState(false)
  /** 跨页签移动弹窗（3.1.3）：主要 / 次要 / NPC 三张角色卡之间搬运 */
  const [moveOpen, setMoveOpen] = useState(false)
  /** 3.2.0：模板管理弹窗（三张角色卡） */
  const [showTemplate, setShowTemplate] = useState(false)
  /**
   * 可移动到的目标页签。只认「角色管理组的三张角色卡」——
   * 「其他设定」虽然也是 card 型，但它不是人物档案，字段语义对不上，不该出现在这里。
   */
  const {
    isCharTab, moveTargets, aliasTargets, cardPending, templateDef,
    canModuleCustomFields, moduleCustomState, cardGroups, fieldPermissions,
    profileFields, exportTemplate, vtab, cardAiFields, cardAiExisting,
    cardAiFillFields, acceptAiValues, nameStorageKey,
  } = useCharacterCardTemplate(tab, draft, showFill, showFillExisting)

  const detailRef = useRef<HTMLDivElement>(null)
  const defaultGroups = useMemo(
    () => cardGroups.filter((group, index) => group.isBasic || index === 0).map(group => group.id),
    [cardGroups],
  )
  const { expanded, toggle } = useDetailWorkspaceView({
    pageId: `character:${tab.id}`,
    objectId: draft?.id ?? null,
    defaultGroups,
    scrollRef: detailRef,
  })
  const statusOf = (rec: CardRecord) => {
    const k = Object.keys(rec.data).find(kk => kk.endsWith('::人物状态'))
    return k ? (rec.data[k] || '').trim() : ''
  }
  const noun = isCharTab ? '角色' : '设定'
  const nounCard = isCharTab ? '角色卡' : '设定'
  const recordsWithDraft = useMemo(
    () => (draft ? records.map(r => (r.id === draft.id ? draft : r)) : records),
    [records, draft],
  )
  const visibleRecords = hideRetired ? records.filter(r => statusOf(r) !== '已退场') : records

  const [listQuery, setListQuery] = useMasterQuery()
  const { filtered: shownRecords, isFiltering } = useMasterFilter(
    visibleRecords, listQuery, r => (isCharTab ? [r.name, ...readAliases(tab.id, r.data)].join(' ') : r.name),
  )
  const listEmptyHint = records.length === 0
    ? `点击右上角新建${noun}`
    : isFiltering
      ? '没有匹配的角色'
      : '已退场的角色已隐藏'
  /**
   * 3.2.0：迁移期间**不许落库**（方案 §3.6）。
   *
   * 🔴 静默路径（卸载 / 切页签 / 切卡）也用同一个判据：这些路径以前直接 `saveCardRecord`，
   *    迁移窗口里正好会把旧结构的草稿灌进新结构。拦掉只是「这次没自动存」，
   *    草稿仍在内存里（切页签会丢，但那是迁移场景下唯一不制造脏数据的选择）。
   */
  const saveDraftIfAllowed = useCallback(async (rec: CardRecord): Promise<boolean> => {
    const owner = draftStorageOwner
    if (!owner.current() || rec.projectId !== owner.projectId) return false
    try {
      return await withFormSave(rec.projectId, cardLeaseKey(rec.tabId), async () => {
        if (await guardTabWrite(rec.projectId, rec.tabId, 'autosave')) return false
        if (!owner.current()) return false
        const records = await getCardRecordsFor(rec.projectId, rec.tabId)
        if (!owner.current() || !records.some(record => record.id === rec.id)) return false
        await saveCardRecord(rec)
        return owner.current()
      })
    } catch { return false }
  }, [draftStorageOwner])

  /** 用户主动触发的写入：冲突要**说出来**，并把下一步做法一起给出 */
  const blockedByMigration = useCallback(async (source: TabWriteSource): Promise<boolean> => {
    const conflict = await guardTabWrite(getCurrentProjectId(), tab.id, source)
    if (!conflict) return false
    showToast(`${conflict.message}${conflict.hint}`, 'error')
    return true
  }, [tab.id])

  // AI 入口：本页签适用哪种能力（补全 / 整理 / 不接），以及模型是否已配置
  const aiCap = aiCapabilityOf(tab)
  const { ready: writingReady, blockedHint } = useWritingReady()

  // 定位到指定记录（报告跳转）：records 到位后选中它，并回报"已消费"。
  // 不写进加载流程里，是因为 focusRowId 可能在组件已经挂载后才变化（同一页签二次跳转）。
  useEffect(() => {
    if (!focusRowId) return
    if (!records.some(r => r.id === focusRowId)) return
    setActiveId(focusRowId)
    onFocusConsumed?.()
  }, [focusRowId, records, onFocusConsumed])

  // 用 ref 持有最新状态，避免切换页签时因 effect 闭包过期而丢失未保存草稿
  const draftRef = useRef(draft)
  const dirtyRef = useRef(false)
  const selectionRequest = useRef(0)
  useEffect(() => () => { selectionRequest.current++ }, [])
  const manualSave = useCardDraftSave({
    read: () => ({ value: draftRef.current, dirty: dirtyRef.current }),
    committed: value => {
      setRecords(list => list.map(record => record.id === value.id ? value : record))
      if (draftRef.current !== value) return false
      dirtyRef.current = false
      return true
    },
  })
  const tabIdRef = useRef(tab.id)
  const prevActiveRef = useRef<string | null>(null)
  useEffect(() => { draftRef.current = draft }, [draft])

  /**
   * 🔴 卸载时冲刷未保存的卡片修改。原因同 TableSheet：`App.tsx` 的「key={tab.id}」
   * 会让下面那个 [tab.id] 守卫在重挂后失效（dirtyRef 初值为 false）。
   * 注意：同页签内切卡（activeId 变化）不会重挂，那条守卫仍然有效，与此条互补。
   */
  useLayoutEffect(() => {
    setLoaded(false)
    const unregister = registerFormEditor(draftStorageOwner.projectId, cardLeaseKey(tab.id))
    return () => {
      if (dirtyRef.current && draftRef.current && draftRef.current.tabId === tab.id) void saveDraftIfAllowed(draftRef.current)
      unregister()
    }
  }, [tab.id, draftStorageOwner, saveDraftIfAllowed])

  useEffect(() => {
    tabIdRef.current = tab.id
    // 🔴 补 alive 守卫（2026-10-10 六维审计）：读写途中卸载会往已卸载组件 setState。
    //    同文件其它 effect、TavernScript 的同类 effect 都已有守卫，只有这里漏了。
    let alive = true
    void waitForAgentForm(draftStorageOwner.projectId, cardLeaseKey(tab.id)).then(() => getCardRecordsFor(draftStorageOwner.projectId, tab.id)).then(all => {
      if (!alive) return
      // 4.1.0 短篇小说合集：只读取当前篇目的角色卡（无公共层）
      const r = pieceScoped ? filterRowsInPiece(all, scopePiece) : all
      setRecords(r)
      if (r.length > 0) {
        setActiveId(r[0].id)
        setDraft(r[0])
      } else {
        setActiveId(null)
        setDraft(null)
      }
      setLoaded(true)
    })
    return () => { alive = false }
  }, [tab.id, saveDraftIfAllowed, draftStorageOwner, pieceScoped, scopePiece])

  // 外部 Agent 创建设定卡后的界面同步（3.4.3）：只刷新本栏目、且不覆盖正在编辑的草稿。
  // 执行器写入前已拒绝未保存草稿；这里仍再判一次 dirtyRef，避免任何窗口期把编辑中的卡换掉。
  useEffect(() => {
    let alive = true
    const onAgentWrite = (event: Event) => {
      const detail = (event as CustomEvent<{ projectId?: string; kind?: string; tabId?: string }>).detail
      if (!detail || detail.kind !== 'setting' || detail.tabId !== tab.id) return
      if (detail.projectId && detail.projectId !== getCurrentProjectId()) return
      if (dirtyRef.current) return
      const projectId = detail.projectId || getCurrentProjectId()
      const owner = captureOwnedOperation(projectId)
      void getCardRecordsFor(projectId, tab.id, owner).then(list => {
        if (!alive || dirtyRef.current) return
        owner.assertCurrent()
        setRecords(previous => {
          try { owner.assertCurrent() } catch { return previous }
          return alive && !dirtyRef.current ? (pieceScoped ? filterRowsInPiece(list, scopePiece) : list) : previous
        })
      })
        .catch(() => { /* 读取失败不打断编辑，手动切页签即可刷新 */ })
    }
    window.addEventListener('yfe:agent-write', onAgentWrite)
    return () => { alive = false; window.removeEventListener('yfe:agent-write', onAgentWrite) }
  }, [tab.id, pieceScoped, scopePiece])

  // 切换 active（同一页签内不同卡片）时刷新 draft；切换前先落盘上一卡未保存的修改，避免静默丢稿
  useEffect(() => {
    const prev = prevActiveRef.current
    // 仅当「确实切到了另一张仍存在的卡」才存旧卡草稿；因删除导致的切换不存档（避免复活已删卡）
    if (prev && prev !== activeId && dirtyRef.current && draftRef.current && records.some(r => r.id === prev)) {
      const done = draftRef.current
      void saveDraftIfAllowed(done)
      // 🔴 落库后必须同步刷新内存 records：否则切回来时用**库里的旧记录**回灌，
      //    刚保存的编辑在界面上又消失（数据其实已入库，但用户看到的是「白改了」，
      //    且此后 dirty 归零，再改一处保存就会把它覆盖回去）。2026-09-18 实机抓到：
      //    「切走再切回值回退、但刷新后值又在」——这个组合特征正是内存副本过期。
      setRecords(list => list.map(r => (r.id === done.id ? done : r)))
    }
    prevActiveRef.current = activeId
    if (!activeId) { setDraft(null); return }
    // 关键守卫：activeId 未变、但 records 因「其它卡增删改」而变化时，若当前草稿有未保存编辑，
    // 绝不能用库里的旧记录回灌覆盖 —— 否则用户改了半天、去删另一张卡，编辑内容就静默蒸发了。
    // （draftRef/dirtyRef 的同步 effect 声明在下方，此处读到的是上一轮渲染的值，正是我们想要的「切换前」状态）
    if (draftRef.current?.id === activeId && dirtyRef.current) return
    const rec = records.find(r => r.id === activeId)
    setDraft(rec ? { ...rec, data: { ...rec.data } } : null)
  }, [activeId, records, saveDraftIfAllowed])

  // v1.6：新增/改名走应用内 PromptModal（浏览器 prompt 在 Electron 桌面端无实现、点击无反应）
  const [namePrompt, setNamePrompt] = useState<null | { kind: 'add' | 'rename'; def?: string }>(null)

  const addCard = () => setNamePrompt({ kind: 'add' })

  /**
   * 切到另一张卡之前，先把当前卡未保存的编辑落库。
   *
   * 🔴 R8（2026-10-16 独立复核）：凡是「新建 / 导入后自动切卡」的路径都必须**显式**先走这里。
   *    不能指望下面那个切卡 effect 兜底 —— `draftRef` 的同步 effect 声明在切卡 effect **之前**，
   *    所以「同一批次设置 records + activeId + draft」一发生，`draftRef.current` 已指向新卡；
   *    切卡 effect 里那句「保存上一张」取到的其实是新卡，**旧编辑静默蒸发**
   *    （界面与隔离 IndexedDB 双确认：改完不保存就导入，切回来恢复原值）。
   *
   * @returns 是否允许继续切卡。落库失败返回 false ⇒ 调用方必须中止，保留旧草稿与选择。
   * @param silent 静默模式：不弹 toast，把「提示」交给调用方。导入路径用它 ——
   *   那里需要把失败**抛给导入弹窗**，让弹窗不关窗、保留粘贴内容，作者才能真的「重试」。
   *
   * 🔴 **调用方纪律**：本函数用**函数式** `setRecords` 同步内存副本，所以紧接着追加新卡时
   *    也必须写 `setRecords(list => [...list, rec])`。写成 `setRecords([...records, rec])`
   *    （闭包里的旧数组）会**整个覆盖**掉本次同步 —— 表现为「库里已是新值、界面还是旧值」，
   *    作者再改一处保存就把刚才的编辑写回旧值。这是 2026-10-16 自审抓出的 R8 残留。
   */
  const flushCurrentDraft = manualSave.save
  const selectCard = async (id: string, valid?: () => boolean) => {
    const request = ++selectionRequest.current, owner = captureCandidateOwner()
    if (id === draftRef.current?.id) return true
    if (portraitBusy) { showToast('正在处理立绘，请完成后再切换', 'info'); return false }
    const imageVersion = portraitRequest.current.version
    if (!await flushCurrentDraft()) return false
    if (!owner.current() || request !== selectionRequest.current) return false
    if (valid && !valid()) return false
    if (imageVersion !== portraitRequest.current.version) { showToast('切换期间立绘发生变化，请核对后再切换', 'info'); return false }
    setActiveId(id)
    return true
  }

  // AI 新增：草图 → 模型补全全部字段 → 直接建卡（key 即 `模块::字段`，与渲染一致）
  const handleFill = async (values: Record<string, string>, mode: AiModeTag = 'api') => {
    if (pieceScoped && !scopePiece) { showToast('请先新建或选择一个篇目，再添加本篇角色', 'error'); return false }
    const owner = captureCandidateOwner()
    // R8：建卡后会自动切到新卡，先把当前卡的脏草稿落库（失败则中止）
    if (await blockedByMigration('ai-writeback')) return false
    if (!owner.current()) return false
    const accepted = acceptAiValues(values)
    if (!accepted) return false
    if (!await flushCurrentDraft()) return false
    if (!owner.current()) return false
    const name = (nameStorageKey ? values[nameStorageKey] : '')?.trim() || `未命名${noun}`
    const producedKeys = Object.entries(accepted).filter(([, v]) => String(v ?? '').trim()).map(([k]) => k)
    const recData = producedKeys.length ? markAiRecord({ ...accepted }, mode, producedKeys) : { ...accepted }
    if (pieceScoped) recData[PIECE_SCOPE_KEY] = scopePiece
    const rec: CardRecord = {
      id: uid(),
      projectId: owner.projectId,
      tabId: tab.id,
      name,
      data: recData,
      order: records.length,
    }
    await saveCardRecord(rec)
    if (!owner.current()) return false
    setRecords(list => [...list, rec])
    setActiveId(rec.id)
    setDraft(rec)
    setShowFill(false)
  }

  /**
   * AI 补全（已有卡）：只补**当前这张卡**未填的字段，已填的保留 —— 与 FormSheet / 表格行同一口径。
   * 🔴 与 handleFill 的区别：那个是「AI 新增」（凭空建一张新卡），这个是「AI 补全」（在已有卡上补空白）。
   * 采用后只写回 draft（不落库），由作者核对后点保存；dirty 是 draft 与库中记录的比对，会自动亮起。
   */
  const handleFillExisting = (values: Record<string, string>, mode: AiModeTag = 'api') => {
    if (!draft) return false
    const accepted = acceptAiValues(values)
    if (!accepted) return false
    const next = { ...draft, data: { ...draft.data } }
    const applied: string[] = []
    for (const [k, v] of Object.entries(accepted)) {
      // 只补空白：生成期间作者手填的内容不覆盖（模型可能按过期空白清单返回它）
      const cur = ((next.data[k] ?? '') as string).trim()
      if (cur) continue
      if (v && v.trim()) next.data[k] = v
      if (v && v.trim()) applied.push(k)
    }
    if (applied.length) next.data = markAiFields(next.data, applied, mode)
    setDraft(next)
    setShowFillExisting(false)
  }

  const submitNamePrompt = async (v: string) => {
    const p = namePrompt
    setNamePrompt(null)
    if (!v || !p) return
    if (p.kind === 'add') {
      if (pieceScoped && !scopePiece) { showToast('请先新建或选择一个篇目，再添加本篇角色', 'error'); return }
      // R8：新建后会自动切到新卡，先把当前卡的脏草稿落库（失败则中止，不建新卡）
      if (!await flushCurrentDraft()) return
      const rec: CardRecord = {
        id: uid(), projectId: getCurrentProjectId(), tabId: tab.id, name: v,
        data: pieceScoped ? withPieceScope({}, scopePiece) : {},
        order: records.length,
      }
      await saveCardRecord(rec)
      setRecords(list => [...list, rec])
      setActiveId(rec.id)
      setDraft(rec)
    } else {
      if (!draft || v === draft.name) return
      const oldName = draft.name
      const newName = v
      const targetId = draft.id
      const applyLocalName = () => {
        const np = nameStorageKey
        const next: CardRecord = { ...draft, name: newName }
        if (np && !(draft.data[np] ?? '').trim()) next.data = { ...draft.data, [np]: newName }
        setDraft(next)
      }
      const entityKind = TAB_TO_ENTITY_KIND[tab.id] ?? 'other-card'
      await renameFlow.start({
        entityKind,
        oldName,
        newName,
        sourceId: targetId,
        sourceTabId: tab.id,
        onCommitName: async () => {
          applyLocalName()
          // 若当前卡已无其他未保存差异，同步先写库确保下游引用与主卡名一致
          const np = nameStorageKey
          const nextRec: CardRecord = { ...draft, name: newName }
          if (np && !(draft.data[np] ?? '').trim()) nextRec.data = { ...draft.data, [np]: newName }
          try {
            await saveCardRecord(nextRec)
            setRecords(list => list.map(r => (r.id === targetId ? nextRec : r)))
            setDraft(nextRec)
          } catch { /* 若写库失败保留草稿供用户手动保存 */ }
        },
        onAfterSync: async touched => {
          if (touched.includes(tab.id)) {
            const refreshedAll = await getCardRecords(tab.id)
            const refreshed = pieceScoped ? filterRowsInPiece(refreshedAll, scopePiece) : refreshedAll
            setRecords(refreshed)
            const latest = refreshed.find(r => r.id === targetId)
            if (latest) setDraft(latest)
          }
        },
      })
    }
  }

  const renameCard = () => {
    if (draft) setNamePrompt({ kind: 'rename', def: draft.name })
  }

  const removeCard = async (id: string) => {
    const rec = records.find(r => r.id === id)
    if (!rec) return
    if (!await confirmDialog({ title: `删除${nounCard}`, message: `确定删除「${rec.name}」的${nounCard}？`, danger: true })) return
    // 🔴 2.4.4 六维审计：草稿本按「记录 id」存（card::页签::记录id），卡删了草稿必须跟着走，
    //    否则孤儿草稿永久留在 settingsKV 里并随备份 / 云同步搬运
    void clearFreeDraft(`card::${tab.id}::${id}`)
    await deleteCardRecord(id)
    const next = records.filter(r => r.id !== id)
    setRecords(next)
    if (activeId === id) {
      setActiveId(next[0]?.id ?? null)
    }
  }

  /**
   * 跨页签移动（3.1.3）：把当前这张卡连同立绘搬到另一张角色卡页签。
   *
   * 三条纪律：
   *  ① **先冲刷脏草稿**再搬。否则作者刚改的两行还只在 draft 里，搬过去的是库里的旧值，
   *     而旧页签那张卡已经没了 —— 改的内容就彻底找不回来。
   *  ② 用 `planCardMove()` 现算一次（不信任弹窗传来的预览）：预览可能是几十秒前的快照。
   *  ③ 保留原 `id` 与 `createdAt`：这是同一张卡换了住址，不是新建一张。立绘字段也随 `...latest` 带过去。
   *     落库失败直接抛给弹窗（它会把原因显示在弹窗里，作者可重试，不会留下"卡在半路"的状态）。
   */
  const moveCardTo = async (to: TabDef) => {
    const cur = draftRef.current
    if (!cur) throw new Error('当前没有选中的角色卡')
    if (!await flushCurrentDraft()) {
      throw new Error(`当前${nounCard}未能保存，移动已取消 —— 请先手动保存后重试`)
    }
    const latest = draftRef.current ?? cur
    const plan = planCardMove(tab, to, latest)
    // 接在目标页签列表末尾：搬过去的卡不该插队到别人前面
    const targetRecords = await getCardRecords(to.id)
    const next: CardRecord = { ...latest, tabId: to.id, data: plan.data, order: targetRecords.length }
    await saveCardRecord(next)
    // 草稿本按「页签::记录id」存 —— 旧页签那份已经没意义，留着就是孤儿
    void clearFreeDraft(`card::${tab.id}::${next.id}`)
    const left = records.filter(r => r.id !== next.id)
    setRecords(left)
    setActiveId(left[0]?.id ?? null)
    setMoveOpen(false)
    showToast(
      plan.lost.length
        ? `「${latest.name}」已移动到「${to.name}」；${plan.lost.length} 项无对应栏位的内容已按确认丢弃`
        : `「${latest.name}」已移动到「${to.name}」，${plan.carried.length} 项已带过去`,
      plan.lost.length ? 'info' : 'success',
    )
  }

  /**
   * 批量导入（3.1.x）：把勾选的导入行转成角色卡逐条落库，然后刷新左栏并选中第一张新卡。
   *
   * 🔴 逐条串行 await（不用 forEach + void）：与 TableSheet「清空全部」同一个教训 ——
   *    并发发起且不等待会把失败静默吞掉（界面已加进来、库里其实没写进去，重开这一页就消失）。
   */
  const handleImport = async (picked: ImportRowResult[]) => {
    // 3.2.0：迁移期间整行导入会让新旧结构混在一张卡里（方案 §3.6）⇒ 抛出原因，让弹窗保留粘贴内容
    const conflict = await guardTabWrite(getCurrentProjectId(), tab.id, 'import')
    if (conflict) throw new Error(`${conflict.message}${conflict.hint}`)
    // R8：导入后会自动切到第一张新卡，先把当前卡的脏草稿落库。
    // 🔴 失败必须**抛错**，不能静默 return —— 弹窗的 apply() 只在 onAdd 抛错时才不关窗；
    //    直接 return 会让它照常 onClose()，粘贴的内容连同「重试」的机会一起没了。
    if (!await flushCurrentDraft()) {
      throw new Error('当前角色卡未能保存，导入已取消 —— 请先手动保存后重试')
    }
    if (pieceScoped && !scopePiece) throw new Error('请先新建或选择一个篇目，再导入本篇角色')
    const created = buildCardRecords(picked, tab, records, getCurrentProjectId(), uid, exportTemplate)
    if (pieceScoped) for (const rec of created) rec.data = { ...rec.data, [PIECE_SCOPE_KEY]: scopePiece }
    const okOnes: CardRecord[] = []
    let failed = 0
    let firstErr = ''
    for (const rec of created) {
      try { await saveCardRecord(rec); okOnes.push(rec) } catch (e) {
        failed++
        // 带上第一条失败原因：只报「N 张没能写入」等于让作者去猜（磁盘满？权限？IDB 异常？）
        if (!firstErr) firstErr = e instanceof Error ? e.message : String(e)
      }
    }
    if (okOnes.length) {
      setRecords(prev => [...prev, ...okOnes])
      setActiveId(okOnes[0].id)
      setDraft(okOnes[0])
    }
    showToast(
      failed
        ? `已导入 ${okOnes.length} 张，另有 ${failed} 张没能写入（${firstErr}）—— 请重试`
        : `已导入 ${okOnes.length} 张${nounCard}`,
      failed ? 'error' : 'success',
    )
  }

  /**
   * 导出本页全部卡片为 CSV（UTF-8 BOM，Excel 直接打开不乱码）。
   *
   * 🔴 用「含当前未保存草稿」的列表，而不是裸库数据 —— 与 TableSheet 的导出同一口径：
   *    作者刚改完还没保存就导出，导出的文件里看不到自己的改动，而屏幕上明明有。
   */
  const exportCsv = () => {
    if (records.length === 0) {
      showToast(`还没有${nounCard}可导出 —— 可先用「导入」批量录入，或点「新建${noun}」逐张录入`, 'info')
      return
    }
    downloadBlob(`${tab.name}.csv`, new Blob(['\uFEFF' + exportCardsCsv(tab, recordsWithDraft, exportTemplate)], { type: 'text/csv;charset=utf-8' }))
  }

  /**
   * 🔴 B7（2.4.1）：角色立绘 —— **两个位**（`portrait` / `portrait2`）。
   * 「两张」的由来（2026-09-22 老大）：右侧竖着一整列，只放一张时下边空着一块；
   * 与其留白，不如再给一个位（正装 / 便装、或两个姿态）并排铺满。
   * 走 `dirty`（整对象 JSON 比对）自动变"未保存"，无需额外标记。
   * `undefined` = 删除该位立绘（字段可选，删了就回到"没传"的状态）。
   */
  const updatePortrait = async (file: File | null, slot: 1 | 2 = 1) => {
    const targetId = draft?.id
    const targetProject = draft?.projectId
    if (!targetId) return
    if (!file) {
      setDraft(d => (d ? (slot === 2 ? { ...d, portrait2: undefined } : { ...d, portrait: undefined }) : d))
      return
    }
    const request = ++portraitRequest.current.version
    setPortraitBusy(true)
    try {
      const r = await readPortraitFile(file)
      if (request !== portraitRequest.current.version || draftRef.current?.id !== targetId || draftRef.current.projectId !== targetProject) return
      setDraft(d => (d?.id === targetId && d.projectId === targetProject ? (slot === 2 ? { ...d, portrait2: r.dataUrl } : { ...d, portrait: r.dataUrl }) : d))
      const who = slot === 2 ? '立绘 2 ' : '立绘 '
      showToast(
        r.downscaled
          ? `${who}已就绪（${Math.round(r.bytes / 1024)}KB · 为控制体积用了压缩档 ${r.quality}）`
          : `${who}已就绪（${Math.round(r.bytes / 1024)}KB）`,
        'success',
      )
    } catch (e) {
      if (request !== portraitRequest.current.version) return
      showToast(e instanceof Error ? e.message : '这张图不能用作立绘', 'error')
    } finally {
      if (request === portraitRequest.current.version) setPortraitBusy(false)
    }
  }

  const originGuard = useAiOriginGuard()
  const fieldLabelOf = (key: string) => key.replace(/^.*::/, '')

  const updateField = (path: string, value: string) => {
    if (!draft) return
    if ((draft.data[path] ?? '') !== value) {
      const origin = hasAiField(draft.data, path)
      if (origin) {
        originGuard.schedulePrompt({
          sessionKey: `character:${tab.id}:${draft.id}:${path}`,
          fieldLabel: fieldLabelOf(path),
          mode: origin,
          onConfirmRemove: () => {
            setDraft(d => (d ? { ...d, data: clearAiField(d.data, path) } : d))
          },
        })
      }
    }
    setDraft({ ...draft, data: { ...draft.data, [path]: value } })
  }

  // memo 化：避免每次渲染都对 draft 与源记录做两次完整 JSON 序列化
  const dirty = useMemo(
    () => !!draft && JSON.stringify(draft) !== JSON.stringify(records.find(r => r.id === draft.id)),
    [draft, records]
  )

  // dirty 在上方 memo 声明；dirtyRef 已在组件顶部声明，这里只做同步
  useEffect(() => { dirtyRef.current = dirty }, [dirty])

  const save = manualSave.save

  // Ctrl/Cmd+S（2.7.3：收敛到 useSaveHotkey）
  useSaveHotkey(() => void save(), dirty)

  const batch = useCardBatchActions({
    tab, ownerKey: getCurrentProjectId(), noun: nounCard,
    records, shownRecords, activeId, flushBeforeMutate: flushCurrentDraft, setRecords, setActiveId,
  })
  const renameFlow = useEntityRenameFlow()

  const directoryOwner = captureCandidateOwner()
  const onDirectoryKey = useMasterRecordNavigation(shownRecords.map(record => record.id), selectCard, directoryOwner.current)
  if (!loaded) return <LoadingState />

  return (
    <div className="page-enter h-full min-h-0 flex flex-col" data-character-workspace>
      <header className={`${PAGE_HEADER_STICKY_CLASS} mb-5 flex flex-wrap items-start justify-between gap-x-4 gap-y-2`} style={{ zIndex: Z.pageBase }}>
        <div className="min-w-[14rem] flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className={PAGE_TITLE_CLASS}>{tab.name}</h1>
            <HelpPopover title={`${tab.name} · 怎么填`} width="22rem" size={14}>{isCharTab ? `这是「${tab.name}」角色卡，按模块填写人物设定：

· 左侧列表切换 / 新建 / 删除角色；点击上方姓名可直接改名（保存后生效）。
· 键盘聚焦左侧角色后按 ↑ / ↓ 可切换；输入框方向键保持编辑用途。切换前会保存当前草稿，失败时留在原处。
· 右侧按模块（基础信息、外貌、性格……）分栏填写，长文会自动撑高输入框。
· 「人物状态」用下拉选择：未登场 / 已登场 / 已退场，便于统计登场进度。
· 字段带「示例」时可参考填法；修改后点右上「保存」或按 Ctrl+S。
· 右上「隐藏已退场」开关：开启后列表与统计隐藏「人物状态 = 已退场」的角色，角色过多时方便聚焦。`
: `这是「${tab.name}」，一条一张卡：

· 左侧列表切换 / 新建 / 删除设定；点击上方标题可直接改名（保存后生效）。
· 键盘聚焦左侧设定后按 ↑ / ↓ 可切换；输入框方向键保持编辑用途。切换前会保存当前草稿，失败时留在原处。
· 卡名就是这条设定的名字 —— 正文编辑器会把它做引用高亮，所以名字起得越具体越好。
· 右侧按字段填写，长文会自动撑高输入框；字段带「示例」时可参考填法。
· 修改后点右上「保存」或按 Ctrl+S；存不下的内容可分段，不必挤在一行里。
· 这里的内容同样会进 AI 的设定资料，模型写正文时读得到。`}</HelpPopover>
          </div>
          <p className={PAGE_DESCRIPTION_CLASS} title={tab.description}>{pageSummary(tab.description, `「${tab.name}」：左侧选择卡片，右侧按模块填写后保存。`)}</p>
        </div>
        {/* 🔴 2026-10-09 与 TableSheet 同一处修复：工具条 `shrink-0` + 标题只有 `min-w-0`
            ⇒ 窄窗口下标题被压成一条竖缝（本页需 992px，1000px 窗口只有 728px）。
            改成「放不下就折行」：左栏 flex-1 + 保底 14rem；工具条 ml-auto + 内部可折行。 */}
        <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
          <Button variant="toggle" selected={dirty}
            onClick={save}
            disabled={!dirty || manualSave.saving}
            className="font-medium hover:bg-amber/25"
            title={dirty ? '保存（Ctrl+S）' : '无未保存的改动'}
          >
            <Save size={12} /> {manualSave.saving ? '保存中…' : (dirty ? '保存' : '已保存')}
          </Button>
          <Button onClick={addCard} variant="primary" size="md" className="flex items-center">
            <Plus size={14} /> 新建{noun}
          </Button>
          {aiCap !== 'none' && (
            <>
              <Button variant="secondary" size="md" disabled={!writingReady}
                title={!writingReady ? blockedHint : `用 AI 凭空新建一张${noun}档案`}
                onClick={() => setShowFill(true)}>
                <Sparkles size={14} /> AI 新增{noun}
              </Button>
              <Button variant="secondary" size="md" disabled={!writingReady || !draft}
                title={!writingReady ? blockedHint : !draft ? '请先选中一条档案' : '只补全当前档案的空白字段'}
                onClick={() => setShowFillExisting(true)}>
                <Wand2 size={14} /> AI 补全
              </Button>
            </>
          )}
          {isCharTab && (
            <Button variant="secondary" size="md" disabled={!draft}
              title={!draft ? '请先在左侧选择角色' : '打开该角色的角色小传与重要节点事件轴'}
              onClick={() => {
                if (!draft) return
                if (onNavigateReference) onNavigateReference({ tabId: 'char-bio', label: draft.name, rowId: draft.id, sourceId: draft.id })
                else onNavigate?.('char-bio')
              }}>
              <ScrollText size={14} /> 角色小传
            </Button>
          )}
          <CharacterTools noun={noun} isCharacter={isCharTab}
            templateTitle={isTemplateTab(tab.id) ? (templateDef
              ? '模板「' + templateDef.name + '」第 ' + templateDef.revision + ' 版：编辑字段与分组、预览变更、恢复到迁移前'
              : '套用模板：固定当前结构，或从空白开始设计字段') : undefined}
            alias={!templateDef && <FieldAliasButton tabId={tab.id} tabName={tab.name} size="sm" variant="bare"
              intro="给这一页的字段起你自己看得懂的名字（每张卡用的是同一套字段）。" targets={aliasTargets} />}
            hasSelection={!!draft} canMove={moveTargets.length > 0}
            onTemplate={() => setShowTemplate(true)} onImport={() => setShowImport(true)} onExport={exportCsv}
            onMove={() => setMoveOpen(true)} />
          {canModuleCustomFields && (
            <ModuleFieldManagerButton
              tab={tab}
              config={moduleCustomState.config}
              readOnly={moduleCustomState.newerFormat}
              onSave={moduleCustomState.saveConfig}
              size="sm"
            />
          )}
          {/* 只看角色卡：非角色卡片表（世界构建的「其他设定」）没有「人物状态」字段，
              这个开关对它们点了也没有任何效果 —— 与其摆着让人困惑，不如不渲染 */}
          {isCharTab && (
            <Button variant="toggle" selected={hideRetired} aria-pressed={hideRetired}
              onClick={() => setHideRetired(v => !v)}
              className="font-medium hover:bg-amber/25"
              title="隐藏「人物状态 = 已退场」的角色，避免列表过长"
            >
              <EyeOff size={14} /> 隐藏已退场
            </Button>
          )}
          {/* AI 来源汇总胶囊：统一固定在工具栏最右侧 */}
          {draft && countAiFields(draft.data) > 0 && (
            <AiOriginSummaryPill
              count={countAiFields(draft.data)}
              onClearAll={() => confirmClearAiOrigin({
                title: '清除当前卡片全部 AI 标识',
                targetLabel: `「${draft.name}」的`,
                count: countAiFields(draft.data),
                toastText: '已清除当前卡片 AI 标识（请保存生效）',
                onConfirmed: () => setDraft(d => (d ? { ...d, data: clearAllAiOrigin(d.data) } : d)),
              })}
            />
          )}
        </div>
      </header>
      <DraftSaveFeedback state={manualSave} dirty={dirty} onRetry={() => void save()} />

      {/* 3.7.5（Q-06）：填写说明统一收进顶部「信息说明」，默认收起。
          原先挂在页面底部且 `max-h-24` 内部滚动（全站第三种做法），既占高度又要滚两处。 */}
      <PageInfoNotes tips={tab.tips} />

      {/* The App workspace supplies a definite height; header wrapping consumes real space. */}
      <MasterDetail>
        {/* 卡片列表（含搜索 + 独立滚动） */}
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
                onClick={e => { if (batch.batchMode) batch.toggle(rec.id, e.shiftKey); else void selectCard(rec.id) }}
                title={rec.name}
                className={`group cursor-pointer rounded-lg border px-3 py-2.5 transition-all duration-150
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
                  <Button variant="bare" className="min-w-0 flex-1 !justify-start" data-master-choice={rec.id} onKeyDown={event => onDirectoryKey(event, rec.id)} onClick={event => { event.stopPropagation(); if (batch.batchMode) batch.toggle(rec.id, event.shiftKey); else void selectCard(rec.id) }} aria-pressed={isActive} aria-label={'选择'+noun+'：'+current.name}>
                    {isCharTab ? <UserRound size={13} className="shrink-0" /> : <Layers size={13} className="shrink-0" />}
                    <span className="text-13 font-medium truncate">{current.name}</span>
                  </Button>
                  {isDirty && <span className="w-1.5 h-1.5 rounded-full bg-amber shrink-0" title={UNSAVED_CHANGES_HINT} />}
                  <Button variant="bare" iconOnly size="xs" title={`查看「${current.name}」在正文中的提及`} aria-label={`查看「${current.name}」在正文中的提及`}
                    onClick={e => { e.stopPropagation(); setMention({ id: current.id, name: current.name, aliases: readAliases(tab.id, current.data) }) }}
                    className="opacity-40 group-hover:opacity-100 text-ink-500 hover:text-amber transition-all">
                    <Search size={12} />
                  </Button>
                  <Button variant="icon-danger" iconOnly size="xs" title={`删除这条${nounCard}`} onClick={e => { e.stopPropagation(); removeCard(rec.id) }} className="opacity-40 group-hover:opacity-100 transition-all">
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

        <CharacterDetailPane
          tab={tab}
          noun={noun}
          isCharTab={isCharTab}
          detailRef={detailRef}
          draft={draft}
          cardGroups={cardGroups}
          expanded={expanded}
          toggle={toggle}
          profileFields={profileFields}
          fieldPermissions={fieldPermissions}
          cardPending={cardPending}
          portraitBusy={portraitBusy}
          updatePortrait={updatePortrait}
          updateField={updateField}
          renameCard={renameCard}
        />
      </MasterDetail>

      {/* 浮动保存按钮 */}
      {dirty && <SaveFab onClick={save} label={`保存「${draft?.name}」修改`} />}

      <CharacterSheetDialogs
        tab={tab}
        noun={noun}
        ctx={ctx}
        draft={draft}
        recordsWithDraft={recordsWithDraft}
        exportTemplate={exportTemplate}
        vtab={vtab}
        cardAiFields={cardAiFields}
        cardAiFillFields={cardAiFillFields}
        cardAiExisting={cardAiExisting}
        showFill={showFill}
        setShowFill={setShowFill}
        handleFill={handleFill}
        showFillExisting={showFillExisting}
        setShowFillExisting={setShowFillExisting}
        handleFillExisting={handleFillExisting}
        showImport={showImport}
        setShowImport={setShowImport}
        handleImport={handleImport}
        showTemplate={showTemplate}
        setShowTemplate={setShowTemplate}
        namePrompt={namePrompt}
        setNamePrompt={setNamePrompt}
        submitNamePrompt={submitNamePrompt}
        moveOpen={moveOpen}
        setMoveOpen={setMoveOpen}
        moveTargets={moveTargets}
        moveCardTo={moveCardTo}
        mention={mention}
        setMention={setMention}
        onNavigate={onNavigate}
        onNavigateReference={onNavigateReference}
      />
      {renameFlow.modal}
    </div>
  )
}
