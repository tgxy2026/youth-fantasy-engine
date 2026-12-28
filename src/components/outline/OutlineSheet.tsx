import { useEffect, useState, useCallback, useMemo, useRef } from 'react'
import type { TabDef, CardRecord } from '@/lib/types'
import type { VisCtx } from '@/lib/schema'
import { filterRowsInPiece } from '@/lib/collection/scope'
import { getCardRecordsFor, saveCardRecord, deleteCardRecord, getCurrentProjectId } from '@/lib/db'
import { uid } from '@/lib/app/id'
import { captureCandidateOwner } from '@/lib/ai/candidateContext'
import { confirmDialog, showToast } from '@/components/dialogs/dialogs'
import { useMasterFilter } from '@/components/common/MasterDetail'
import { useMasterRecordNavigation } from '@/components/common/useMasterRecordNavigation'
import { useListWorkspaceView } from '@/components/common/useListWorkspaceView'
import { usePaneWorkspaceScroll } from '@/components/common/usePaneWorkspaceScroll'
import { Button } from '@/components/common/Button'
import { SaveFab } from '@/components/common/SaveFab'
import { useSaveHotkey } from '@/lib/app/useSaveHotkey'
import { useCardBatchActions } from '@/components/common/useCardBatchActions'
import { useEntityRenameFlow } from '@/components/dialogs/useEntityRenameFlow'
import { moduleAliasTargets } from '@/components/sheets/FieldAliasButton'
import { supportsModuleCustomFields, useModuleCustomFields } from '@/lib/forms/customFields'
import { useFieldDisplayLabels } from '@/lib/templates/useFieldRenames'
import { LoadingState } from '@/components/common/LoadingState'
import { registerLeaveGuard } from '@/lib/editor/leaveBarrier'
import { createRecordDraftFlusher } from '@/lib/editor/recordDraftFlush'
import type { TemplateField, FillContext } from '@/lib/ai'
import { chapterNoFromName, nextChapterNo } from '@/lib/outline/chapterNo'
import { computeOutlineWordStats } from '@/lib/outline/outlineStats'
import OutlineHeader from '@/components/outline/OutlineHeader'
import { confirmClearAiOrigin, useAiOriginGuard } from '@/components/common/AiOriginBadge'
import { clearAiField, clearAllAiOrigin, countAiFields, hasAiField, markAiFields, markAiRecord } from '@/lib/ai/aiOrigin'
import type { AiModeTag } from '@/lib/types'
import OutlineWorkspace from '@/components/outline/OutlineWorkspace'
import OutlineModals from '@/components/outline/OutlineModals'
import { useWcpInboxOpenRequest } from '@/components/wcp/useWcpInboxWatch'
import { useWritingReady } from '@/lib/agentHost/useWritingReady'
import { aiCapabilityOf } from '@/lib/ai/aiScope'
// R4a · 2.6.0：结构模板节拍对照条（只读）。模板选择的单一来源在 creativeSession，
// 与创意写作 / 检查工具「全书结构配比」共用同一份（hydrate 幂等，本页可能从未打开过创意写作）。
import { hydrateCreativeSession, useCreativeSession } from '@/lib/creative/creativeSession'
import OutlineStructureBar from '@/components/outline/OutlineStructureBar'

interface Props {
  tab: TabDef
  focusRowId?: string | null
  focusRequestId?: number
  onFocusConsumed?: () => void
  ctx?: VisCtx
}

/** 浅层比对 CardRecord 与源记录，避免每次按键对大字段与立绘做 JSON.stringify */
function isCardRecordModified(draft: CardRecord | null, source: CardRecord | undefined): boolean {
  if (!draft) return false
  if (!source) return true
  if (
    draft.name !== source.name
    || draft.order !== source.order
    || draft.tabId !== source.tabId
    || draft.projectId !== source.projectId
    || draft.portrait !== source.portrait
    || draft.portrait2 !== source.portrait2
    || draft.createdAt !== source.createdAt
  ) return true
  const a = draft.data
  const b = source.data
  if (a === b) return false
  for (const k of Object.keys(a)) if (a[k] !== b[k]) return true
  for (const k of Object.keys(b)) if (b[k] !== a[k]) return true
  return false
}

/**
 * 大纲多记录编辑页（分卷大纲 / 章节细纲）
 * 左侧目录列表：新增 / 改名 / 删除 / 复制 / 上移下移排序
 * 右侧编辑区：全宽双栏模块表单，编辑"卷名/章节号"字段时自动同步目录名
 */
export default function OutlineSheet({ tab, focusRowId, focusRequestId, onFocusConsumed, ctx }: Props) {
  // 4.1.0 短篇小说合集：章节细纲卡片按当前篇目严格过滤（无公共层）
  const pieceScoped = ctx?.collection === 'short-story'
  const scopePiece = (ctx?.collectionPieceId ?? '').trim()
  const isVolume = tab.id === 'volume-outline'
  const noun = isVolume ? '分卷' : '章节'
  // 编辑该字段时自动同步目录列表名
  const nameKey = isVolume ? '一、本卷定位::卷名' : '一、本章定位::章节号/标题'

  // 左栏搜索（A+C 的 C 项）：与 CharacterSheet 同口径
  const listView = useListWorkspaceView(getCurrentProjectId(), tab.id)
  const { query: listQuery, setQuery: setListQuery, choose: chooseRecord, remember: rememberList, isCurrent, ownerKey } = listView
  const explicitTarget = useRef(focusRowId)
  explicitTarget.current = focusRowId

  /** 本页签的补全语境 —— 决定发哪条系统提示词（分卷大纲 / 章节细纲各一条；见 lib/ai.ts 的 FillContext） */
  const fillContext: FillContext = isVolume ? 'outline-volume' : 'outline-chapter'
  // AI 入口：本页签适用哪种能力（补全 / 整理 / 不接），以及模型是否已配置
  const aiCap = aiCapabilityOf(tab)
  const { ready: writingReady, blockedHint } = useWritingReady()
  /** AI 补全用的字段模板（key = `模块名::字段名`，与落库的键同名） */
  const cardFields = useMemo<TemplateField[]>(
    () => (tab.modules ?? []).flatMap(m => m.fields.map(f => ({
      key: `${m.name}::${f.name}`,
      label: f.name,
      desc: f.desc,
      example: f.example,
    }))),
    // 🔴 同 CharacterSheet：读 tab.modules 就得依赖 tab 本身，只写 tab.id 会在字段结构变化时沿用旧字段表
    [tab],
  )

  const [records, setRecords] = useState<CardRecord[]>([])
  const [activeId, setActiveId] = useState<string | null>(null)
  const [loadedOwner, setLoadedOwner] = useState<string | null>(null)
  const loaded = loadedOwner === ownerKey
  const [loadError, setLoadError] = useState<string | null>(null)
  const recordsOwner = useRef(ownerKey)
  const [draft, setDraft] = useState<CardRecord | null>(null)
  const listScrollRef = useRef<HTMLDivElement>(null)
  const detailScrollRef = useRef<HTMLDivElement>(null)
  const captureScroll = usePaneWorkspaceScroll({ pageId: tab.id, ownerKey, generation: listView.generation,
    ready: loaded, query: listQuery, selectedId: activeId, objectId: draft?.id ?? null,
    targetId: focusRowId ?? null, requestId: focusRequestId, listRef: listScrollRef, detailRef: detailScrollRef, isCurrent })
  // 🔴 用 ref 持有最新草稿：下面「切换卡片」的 effect 里读到的是**切换前**的那一份 —— 正是要落库的。
  //    （与 CharacterSheet 的切卡守卫同型。审计 2026-09-18 P1-3：原先直接 setDraft(新卡)，
  //      未保存的编辑静默消失，SaveFab 也一并消失、界面上没有任何提示。）
  // 🔴🔴 同步 effect **必须声明在下方**（「切换 active 时落库旧草稿」那个 effect 之后）：
  //    React 按**声明顺序**执行 effect。写在这里的话，新建 / 复制 / AI 新增这类
  //    「setActiveId + setDraft 在同一批次里发生」的操作会先把它刷成新卡，
  //    切换 effect 再去读就拿到**新草稿**、而不是要落库的旧草稿 ⇒ 旧卡未保存的编辑静默蒸发。
  //    2026-10-18 独立复核：此处注释原写「同步 effect 声明在下方」，实际却写在上方 —— 注释与实现相反。
  const draftRef = useRef(draft)
  const prevActiveRef = useRef<string | null>(null)
  const [saved, setSaved] = useState(false)
  const [saveErrorId, setSaveErrorId] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const savedTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(savedTimer.current), [])
  const [tplOpen, setTplOpen] = useState(false)
  const [reloadKey, setReloadKey] = useState(0)
  // AI 新增弹窗（凭空建一条新大纲）／AI 补全弹窗（在**当前这一条**上补空白，已填的保留）
  const [showFillNew, setShowFillNew] = useState(false)
  const [showFillExisting, setShowFillExisting] = useState(false)
  // 3.8.1：AI 整理（把这张卡的设定草稿箱整理进上方未填字段；与补全的区别只是草稿已备好）
  const [showOrganize, setShowOrganize] = useState(false)
  /** 3.7.3 · WCP 大纲/细纲推演：导出完整包 / 粘回细纲文本（只复制，不自动覆盖已有细纲） */
  const [wcpOpen, setWcpOpen] = useState(false)
  const [wcpImportOpen, setWcpImportOpen] = useState(false)
  useWcpInboxOpenRequest(setWcpImportOpen)

  /** 字段显示名（2.7.3）：只改界面上这行字，取值仍走「模块名::字段名」存储键 */
  const aliasTargets = useMemo(() => moduleAliasTargets(tab.modules), [tab])
  const canCustomFields = supportsModuleCustomFields(tab)
  const customState = useModuleCustomFields(tab, canCustomFields)
  const activeFieldKeys = useMemo(() => [
    ...(tab.modules ?? []).flatMap(m => m.fields.map(f => `${m.name}::${f.name}`)),
    ...customState.activeFields.map(f => f.key),
  ], [tab, customState.activeFields])
  const aliasKeys = useMemo(() => aliasTargets.map(t => t.key), [aliasTargets])
  const aliasLabels = useFieldDisplayLabels(tab.id, aliasKeys)

  // ---- R4a · 2.6.0 结构模板节拍对照（章节细纲页只读展示） ----
  useEffect(() => { hydrateCreativeSession() }, [])
  const structureId = useCreativeSession().inputs.structureId

  // 左栏按名称筛选（A+C 的 C 项）
  const { filtered: shownRecords, isFiltering } = useMasterFilter(records, listQuery, r => r.name)

  useEffect(() => {
    let cancelled = false
    // A new backend/identity must never flush a previous owner's stale draft into its store.
    if (recordsOwner.current !== ownerKey) {
      dirtyRef.current = false; draftRef.current = null; prevActiveRef.current = null
      recordsOwner.current = ownerKey
    }
    setLoadError(null)
    getCardRecordsFor(getCurrentProjectId(), tab.id).then(all => {
      if (cancelled || !isCurrent()) return
      const r = pieceScoped ? filterRowsInPiece(all, scopePiece) : all
      const selected = chooseRecord(r, explicitTarget.current)
      if (explicitTarget.current && r.some(record => record.id === explicitTarget.current)) setListQuery('')
      setRecords(r)
      setActiveId(selected)
      setDraft(current => current?.id === selected && dirtyRef.current ? current : r.find(record => record.id === selected) ?? null)
      setLoadedOwner(ownerKey)
    }).catch(() => {
      if (!cancelled && isCurrent()) setLoadError(ownerKey)
    })
    return () => { cancelled = true }
  }, [tab.id, reloadKey, ownerKey, chooseRecord, isCurrent, setListQuery, pieceScoped, scopePiece])

  useEffect(() => { if (loaded) rememberList(activeId) }, [loaded, activeId, rememberList])

  // 切换 active 时刷新 draft —— 切换前先把上一张未保存的草稿落库（不然编辑静默蒸发）
  useEffect(() => {
    const prev = prevActiveRef.current
    // 仅当「确实切到了另一张仍存在的卡」才存旧草稿；因删除导致的切换不存档（免得把已删的卡复活）
    if (prev && prev !== activeId && dirtyRef.current && draftRef.current && records.some(r => r.id === prev)) {
      const done = draftRef.current
      // 🔴 失败必须出声（本项目「绝不静默」口径）：`void` 掉的话写盘失败会被吞，
      //    作者以为切走时自动存上了，重开项目编辑却没了 —— 这正是独立复核要核对的失败路径。
      void saveCardRecord(done).catch(() => {
        showToast('切换前自动保存上一份编辑失败，请回到那一张手动保存一次', 'error')
      })
      // 🔴 落库后必须同步刷新内存 records：否则切回来时用**库里的旧记录**回灌，
      //    刚保存的编辑在界面上又消失（数据其实已入库，但用户看到的是「白改了」，
      //    且此后 dirty 归零，再改一处保存就会把它覆盖回去）。2026-09-18 实机抓到：
      //    「切走再切回值回退、但刷新后值又在」——这个组合特征正是内存副本过期。
      setRecords(list => list.map(r => (r.id === done.id ? done : r)))
    }
    prevActiveRef.current = activeId
    if (!activeId) { setDraft(null); return }
    // 关键守卫：activeId 没变、但 records 因「其它卡增删改」而变化时，若当前草稿有未保存编辑，
    // 绝不能用库里的旧记录回灌覆盖（否则改了半天、顺手去删另一张卡，编辑就没了）。
    // draftRef / dirtyRef 的同步 effect 声明在下方，此处读到的是上一轮渲染的值 —— 正是「切换前」状态。
    if (draftRef.current?.id === activeId && dirtyRef.current) return
    const rec = records.find(r => r.id === activeId)
    setDraft(rec ? { ...rec, data: { ...rec.data } } : null)
  }, [activeId, records])
  // 🔴 draftRef 同步刻意排在**上面那个 effect 之后**（理由见声明处的长注释）
  useEffect(() => { draftRef.current = draft }, [draft])

  // v1.6：新增/改名走应用内 PromptModal（浏览器 prompt 在 Electron 桌面端无实现、点击无反应）
  const [namePrompt, setNamePrompt] = useState<null | { kind: 'add' | 'rename'; def?: string }>(null)

  const addRecord = () => {
    const defaultName = isVolume ? `第${records.length + 1}卷` : `第${nextChapterNo(records)}章`
    setNamePrompt({ kind: 'add', def: defaultName })
  }

  const submitNamePrompt = async (v: string) => {
    const p = namePrompt
    setNamePrompt(null)
    if (!v || !p) return
    if (p.kind === 'add') {
      if (pieceScoped && !scopePiece) { showToast('请先新建或选择一个篇目，再添加本篇细纲', 'error'); return }
      // 倒序：新建卡片 order 取当前最小 order −1，使其始终排在最上方（创建时间倒序）
      const newOrder = records.length ? Math.min(...records.map(r => r.order)) - 1 : 0
      const rec: CardRecord = {
        id: uid(), projectId: getCurrentProjectId(), tabId: tab.id,
        name: v.trim(),
        data: { [nameKey]: v.trim(), ...(pieceScoped ? { __workId: scopePiece } : {}) },
        order: newOrder,
      }
      // 🔴 写库失败就**不切换选择、不替换草稿**：否则界面上多出一条库里根本没有的卡
      //    （刷新即消失），而作者此刻的原编辑还挂在旧草稿上（运行契约 draft.failure）。
      try {
        await saveCardRecord(rec)
      } catch {
        showToast(`新建${noun}失败，改动没有保存 —— 请重试`, 'error')
        return
      }
      setRecords([rec, ...records])
      // 🔴 2026-10-19 全量审计（draft.switch）：新建后要切到新卡，必须走 `switchTo` ——
      //    它会**先冲刷旧草稿、写盘失败就不切**。原先这里直接 `setActiveId` 再靠切换 effect 补存，
      //    一旦补存失败，作者已经站在新卡上、旧编辑被顶掉，只剩一句 toast（与角色卡 R8 同类）。
      //    落库顺序保持：先 `saveCardRecord(rec)`（新卡进库）→ 进列表 → 冲刷成功才切过去。
      if (!(await switchTo(rec.id, `「${rec.name}」已建好（在列表最上方），但当前这张的改动没能保存 —— 已留在原处，先手动保存一次再切`))) return
      setDraft(rec)
    } else {
      if (!draft || v.trim() === draft.name) return
      const oldName = draft.name
      const newName = v.trim()
      const targetId = draft.id
      await renameFlow.start({
        entityKind: 'other-card',
        oldName,
        newName,
        sourceId: targetId,
        sourceTabId: tab.id,
        onCommitName: () => {
          setDraft({ ...draft, name: newName, data: { ...draft.data, [nameKey]: newName } })
          setSaved(false)
        },
        onAfterSync: async touched => {
          if (touched.includes(tab.id)) {
            const refreshedAll = await getCardRecordsFor(getCurrentProjectId(), tab.id)
            const refreshed = pieceScoped ? filterRowsInPiece(refreshedAll, scopePiece) : refreshedAll
            setRecords(refreshed)
            const latest = refreshed.find(r => r.id === targetId)
            if (latest) setDraft(latest)
          }
        },
      })
    }
  }

  const renameRecord = () => {
    if (draft) setNamePrompt({ kind: 'rename', def: draft.name })
  }

  const duplicateRecord = async () => {
    if (!draft) return
    if (pieceScoped && !scopePiece) { showToast('请先新建或选择一个篇目', 'error'); return }
    const name = `${draft.name}（副本）`
    // 复制的卡片同样排在最上方（倒序）
    const newOrder = records.length ? Math.min(...records.map(r => r.order)) - 1 : 0
    const rec: CardRecord = {
      id: uid(), projectId: getCurrentProjectId(), tabId: tab.id,
      name, data: { ...draft.data, [nameKey]: name, ...(pieceScoped ? { __workId: scopePiece } : {}) }, order: newOrder,
    }
    // 与「新建」同口径：落库失败不切换选择，避免界面出现一条刷新即消失的幽灵卡
    try {
      await saveCardRecord(rec)
    } catch {
      showToast('复制失败，改动没有保存 —— 请重试', 'error')
      return
    }
    setRecords([rec, ...records])
    // 与新建同口径（2026-10-19 审计）：复制出副本后要切过去，先冲刷旧草稿、失败不切
    if (!(await switchTo(rec.id, `副本「${name}」已建好，但当前这张的改动没能保存 —— 已留在原处，先手动保存一次再切`))) return
    setDraft(rec)
  }

  const removeRecord = async (id: string) => {
    const rec = records.find(r => r.id === id)
    if (!rec) return
    // C-8 · 2.6.0：弹窗用页签实名（章节细纲 / 分卷大纲）——原来拼「${noun}大纲」会在细纲页写出「章节大纲」
    if (!await confirmDialog({ title: `删除${tab.name}`, message: `确定删除「${rec.name}」的这份${tab.name}？`, danger: true })) return
    try {
      await deleteCardRecord(id)
    } catch (e) {
      showToast(`删除失败：${e instanceof Error ? e.message : String(e)}`, 'error')
      return
    }
    const next = records.filter(r => r.id !== id)
    setRecords(next)
    if (activeId === id) setActiveId(next[0]?.id ?? null)
  }

  /** 上移/下移：交换 order 并持久化 */
  const moveRecord = async (id: string, dir: -1 | 1) => {
    const idx = records.findIndex(r => r.id === id)
    const target = idx + dir
    if (idx < 0 || target < 0 || target >= records.length) return
    const next = [...records]
    const a = { ...next[idx], order: next[target].order }
    const b = { ...next[target], order: next[idx].order }
    next[idx] = a; next[target] = b
    // 按 order 重排，保证列表顺序与 order 一致（手动上移/下移后视觉立即移动）
    setRecords(next.sort((a, b) => a.order - b.order))
    // 排序已先落到界面上（视觉立即移动），故写库失败不回滚、但**必须出声**，
    //    否则 order 的库内值与界面不一致，作者无从察觉。
    try {
      await saveCardRecord(a)
      await saveCardRecord(b)
    } catch {
      showToast('排序没能写入，请再拖一次（界面顺序可能与库内不一致）', 'error')
    }
    // 若 draft 被移动，同步其 order
    setDraft(d => (d && (d.id === a.id || d.id === b.id) ? next.find(r => r.id === d.id)! : d))
  }

  const originGuard = useAiOriginGuard()
  const fieldLabelOf = (key: string) => cardFields.find(f => f.key === key)?.label || key.replace(/^.*::/, '')

  const updateField = (path: string, value: string) => {
    if (!draft) return
    if ((draft.data[path] ?? '') !== value) {
      const origin = hasAiField(draft.data, path)
      if (origin) {
        originGuard.schedulePrompt({
          sessionKey: `outline:${tab.id}:${draft.id}:${path}`,
          fieldLabel: fieldLabelOf(path),
          mode: origin,
          onConfirmRemove: () => {
            setDraft(d => (d ? { ...d, data: clearAiField(d.data, path) } : d))
            setSaved(false)
          },
        })
      }
    }
    const next: CardRecord = { ...draft, data: { ...draft.data, [path]: value } }
    // 编辑名称字段时同步目录名
    if (path === nameKey && value.trim()) next.name = value.trim()
    setDraft(next)
    setSaved(false)
  }

  /**
   * AI 新增：草图 → 模型补全全部字段 → 直接建一条新大纲（与 CharacterSheet 的「AI 新增」同口径）。
   * 🔴 新条目排在目录**最上方**（order = 当前最小 order − 1），与本页「新建{分卷/章节}」一致
   *    （本页是创建时间倒序）。名称取本页的名称字段，取不到才用「未命名」。
   */
  const handleFillNew = async (values: Record<string, string>, mode: AiModeTag = 'api') => {
    const owner = captureCandidateOwner()
    if (!owner.current()) return false
    const name = (values[nameKey] ?? '').trim() || `未命名${noun}`
    const newOrder = records.length ? Math.min(...records.map(r => r.order)) - 1 : 0
    const producedKeys = Object.entries(values).filter(([, v]) => v && v.trim()).map(([k]) => k)
    const rec: CardRecord = {
      id: uid(), projectId: owner.projectId, tabId: tab.id,
      name, data: producedKeys.length ? markAiRecord({ ...values }, mode, producedKeys) : { ...values }, order: newOrder,
    }
    // 同口径：落库失败就不切换选择、也不关弹窗（作者还能改完再提交一次）
    try {
      await saveCardRecord(rec)
    } catch {
      if (owner.current()) showToast(`AI 新增${noun}失败，改动没有保存 —— 请重试`, 'error')
      return false
    }
    if (!owner.current()) return false
    setRecords([rec, ...records])
    // 与「新建」同口径（2026-10-19 审计）：切到 AI 新条目之前先冲刷旧草稿，失败就留在原处
    if (!(await switchTo(rec.id, `「${rec.name}」已建好（在列表最上方），但当前这张的改动没能保存 —— 已留在原处，先手动保存一次再切`))) {
      if (!owner.current()) return false
      setShowFillNew(false)   // 新条目已入库，留着弹窗再提交会建出第二张
      return
    }
    if (!owner.current()) return false
    setDraft(rec)
    setShowFillNew(false)
  }

  /**
   * AI 补全（已有条目）：只补**当前这一条**未填的字段，已填的保留 —— 与角色卡 / 表单页同一口径。
   * 🔴 与 handleFillNew 的区别：那个是「AI 新增」（凭空建一条），这个是「AI 补全」（在已有条目上补空白）。
   * 采用后只写回 draft（不落库），由作者核对后点保存；dirty 是 draft 与库中记录的比对，会自动亮起。
   */
  /** 合并 AI 产出的非空字段进当前卡草稿，并记下本次字段的 AI 来源 */
  const mergeAiValues = (base: CardRecord, values: Record<string, string>, mode: AiModeTag): CardRecord => {
    const next: CardRecord = { ...base, data: { ...base.data } }
    const applied: string[] = []
    for (const [k, v] of Object.entries(values)) if (v && v.trim()) next.data[k] = v
    for (const [k, v] of Object.entries(values)) if (v && v.trim()) applied.push(k)
    if (applied.length) next.data = markAiFields(next.data, applied, mode)
    return next
  }

  const handleFillExisting = (values: Record<string, string>, mode: AiModeTag = 'api') => {
    if (!draft) return false
    const next = mergeAiValues(draft, values, mode)
    setDraft(next)
    setShowFillExisting(false)
  }

  const handleOrganize = (values: Record<string, string>, mode: AiModeTag = 'api') => {
    if (!draft) return
    const next = mergeAiValues(draft, values, mode)
    setDraft(next)
    setShowOrganize(false)
  }

  // 浅层比对字段，避免每次按键对整条记录（含立绘）做两次 JSON 序列化
  const dirty = useMemo(
    () => isCardRecordModified(draft, draft ? records.find(r => r.id === draft.id) : undefined),
    [draft, records],
  )

  // 🔴 与上面那个切换守卫配对：声明顺序在它之后，所以守卫里读到的是「上一轮」的脏标记（切换前状态）
  const dirtyRef = useRef(false)
  useEffect(() => { dirtyRef.current = dirty }, [dirty])

  const flushDraft = useMemo(() => createRecordDraftFlusher<CardRecord>({
    current: isCurrent,
    read: () => ({ record: draftRef.current, dirty: dirtyRef.current }),
    write: async record => {
      try { await saveCardRecord(record) }
      catch (error) {
        if (isCurrent()) setSaveErrorId(record.id)
        throw error
      }
    },
    saved: current => {
      setSaveErrorId(previous => previous === current.id ? null : previous)
      setRecords(list => list.map(record => record.id === current.id ? current : record))
      if (draftRef.current === current) dirtyRef.current = false
    },
  }), [isCurrent])
  useEffect(() => {
    registerLeaveGuard({ isDirty: () => dirtyRef.current, flush: flushDraft })
    return () => registerLeaveGuard(null)
  }, [flushDraft])

  /**
   * 切换当前卡片（运行契约 draft.failure）：
   *   🔴 **先冲刷旧草稿、成功才真的换选择** —— 写盘失败就留在原地并出声。
   *     原先是「先切过去，再由 effect 补存旧草稿」：一旦那次补存失败，界面已经在新卡上，
   *     旧编辑既没入库、也从 draft 里被顶掉了 ⇒ 作者看到的只有「白改了」，且无从察觉
   *     （2026-10-18 独立复核：draft.failure 契约）。
   */
  const switchPending = useRef({ ownerKey, busy: false })
  const switchTo = useCallback(async (id: string | null, failHint?: string, valid?: () => boolean) => {
    if (!isCurrent()) return false
    if (switchPending.current.ownerKey !== ownerKey) switchPending.current = { ownerKey, busy: false }
    const pending = switchPending.current
    if (pending.busy) return false
    pending.busy = true
    try {
      const cur = draftRef.current
      if (cur && cur.id !== id && records.some(record => record.id === cur.id)) {
        for (let attempt = 0; attempt < 3 && dirtyRef.current; attempt++) {
          const result = await flushDraft()
          if (!result.ok) {
            if (isCurrent()) showToast(failHint ?? '上一张的改动没能保存，已留在原处 —— 请手动保存一次再切换', 'error')
            return false
          }
        }
        if (dirtyRef.current) {
          showToast('切换期间仍有新修改，已留在当前大纲，请稍后重试', 'info')
          return false
        }
      }
      if (!isCurrent() || (valid && !valid())) return false
      captureScroll()
      setActiveId(id)
      return true
    } finally {
      if (switchPending.current === pending) pending.busy = false
    }
  }, [records, isCurrent, flushDraft, ownerKey, captureScroll])

  useEffect(() => {
    if (!loaded || !focusRowId || !records.some(record => record.id === focusRowId)) return
    void switchTo(focusRowId).then(switched => {
      if (switched && isCurrent()) { setListQuery(''); onFocusConsumed?.() }
    })
  }, [focusRowId, records, onFocusConsumed, switchTo, loaded, setListQuery, isCurrent])

  const save = useCallback(async () => {
    if (!draft || !dirty) return
    setSaving(true)
    try {
      const result = await flushDraft()
      if (!result.ok) throw result.error
      setSaved(!dirtyRef.current)
      savedTimer.current = setTimeout(() => setSaved(false), 1500)
    } catch (e) {
      showToast('保存失败：' + (e instanceof Error ? e.message : String(e)), 'error')
    } finally {
      setSaving(false)
    }
  }, [draft, dirty, flushDraft])

  // Ctrl/Cmd+S（2.7.3：收敛到 useSaveHotkey）
  useSaveHotkey(() => void save(), dirty)

  const batch = useCardBatchActions({
    tab, ownerKey, noun: tab.name, records, shownRecords, activeId,
    flushBeforeMutate: async () => {
      if (!dirtyRef.current) return true
      const result = await flushDraft()
      return result.ok
    },
    setRecords, setActiveId,
  })
  const renameFlow = useEntityRenameFlow()

  const onDirectoryKey = useMasterRecordNavigation(shownRecords.map(record => record.id), (id, valid) => switchTo(id, undefined, valid), isCurrent)
  if (loadError === ownerKey) return <section role="alert" className="rounded-lg border border-danger/30 bg-ink-850 p-5">
    <h2 className="text-15 font-semibold text-ink-100">大纲目录暂时无法读取</h2>
    <p className="mt-2 text-13 text-ink-400">原有资料没有被覆盖，可以重试读取。</p>
    <Button className="mt-3" onClick={() => setReloadKey(value => value + 1)}>重试读取大纲</Button>
  </section>
  if (!loaded) return <LoadingState />

  const filledCount = draft ? activeFieldKeys.filter(k => (draft.data[k] ?? "").trim().length > 0).length : 0
  const totalFields = activeFieldKeys.length
  const outlineStats = computeOutlineWordStats(records, draft)
  /** 细纲卡名形如「第12章 听雪」；推演包只需要章号，取不到按 0 处理 */
  const outlineChapterNo = draft ? chapterNoFromName(draft.name) : 0

  return (
    <div data-outline-workspace className="w-full page-enter h-full min-h-0 flex flex-col">
      {/* 头部 */}
      <OutlineHeader
        tab={tab}
        noun={noun}
        recordCount={records.length}
        totalWords={outlineStats.totalWords}
        activeWords={outlineStats.activeWords}
        saved={saved}
        dirty={dirty}
        saving={saving}
        draft={draft}
        filledCount={filledCount}
        totalFields={totalFields}
        aiOriginCount={draft ? countAiFields(draft.data) : 0}
        onClearAiOrigin={draft ? () => confirmClearAiOrigin({
          title: '清除当前卡片全部 AI 标识',
          targetLabel: `「${draft.name}」的`,
          count: countAiFields(draft.data),
          toastText: '已清除当前卡片 AI 标识（请保存生效）',
          onConfirmed: () => {
            setDraft(d => (d ? { ...d, data: clearAllAiOrigin(d.data) } : d))
            setSaved(false)
          },
        }) : undefined}
        aliasTargets={aliasTargets}
        canCustomFields={canCustomFields}
        customState={customState}
        aiCap={aiCap}
        writingReady={writingReady}
        blockedHint={blockedHint}
        onSave={save}
        onOpenTemplates={() => setTplOpen(true)}
        onOpenWcp={() => setWcpOpen(true)}
        onAdd={addRecord}
        onFillNew={() => setShowFillNew(true)}
        onFillExisting={() => setShowFillExisting(true)}
      />

      {dirty && saveErrorId === draft?.id && <section data-outline-save-failure role="alert"
        className="mb-3 shrink-0 rounded-lg border border-danger/40 bg-surface-panel px-3 py-2 text-12 text-ink-100">
        <p className="font-medium text-danger">本次大纲修改未能提交保存</p>
        <p className="mt-1">请保留当前页面，先查看存储状态并处理问题，再重试保存；不要直接刷新或关闭。</p>
        <Button variant="secondary" className="mt-2" disabled={saving} onClick={() => void save()}>重试保存当前大纲</Button>
      </section>}

      <OutlineStructureBar
        isVolume={isVolume}
        structureId={structureId}
        records={records}
        draft={draft}
      />

      <OutlineWorkspace
        tab={tab}
        isVolume={isVolume}
        noun={noun}
        nameKey={nameKey}
        listScrollRef={listScrollRef}
        detailScrollRef={detailScrollRef}
        listQuery={listQuery}
        setListQuery={setListQuery}
        isFiltering={isFiltering}
        shownRecords={shownRecords}
        recordCount={records.length}
        activeId={activeId}
        dirty={dirty}
        onSelect={id => void switchTo(id)}
        onDirectoryKey={onDirectoryKey}
        onMove={(id, dir) => void moveRecord(id, dir)}
        onRemove={id => void removeRecord(id)}
        draft={draft}
        aliasLabels={aliasLabels}
        customState={customState}
        updateField={updateField}
        onRename={renameRecord}
        onDuplicate={() => void duplicateRecord()}
        writingReady={writingReady}
        blockedHint={blockedHint}
        onOrganize={() => setShowOrganize(true)}
        batch={batch}
      />

      {/* 浮动保存按钮 */}
      {dirty && <SaveFab onClick={save} label={`保存「${draft?.name}」修改`} />}

      <OutlineModals
        tab={tab}
        isVolume={isVolume}
        noun={noun}
        cardFields={cardFields}
        fillContext={fillContext}
        draft={draft}
        templateOpen={tplOpen}
        onTemplateApplied={() => setReloadKey(k => k + 1)}
        onCloseTemplates={() => setTplOpen(false)}
        showFillNew={showFillNew}
        showFillExisting={showFillExisting}
        showOrganize={showOrganize}
        onFillNew={handleFillNew}
        onFillExisting={handleFillExisting}
        onOrganize={handleOrganize}
        onCloseFillNew={() => setShowFillNew(false)}
        onCloseFillExisting={() => setShowFillExisting(false)}
        onCloseOrganize={() => setShowOrganize(false)}
        wcpOpen={wcpOpen}
        onCloseWcp={() => setWcpOpen(false)}
        onOpenWcpImport={() => setWcpImportOpen(true)}
        wcpImportOpen={wcpImportOpen}
        onCloseWcpImport={() => setWcpImportOpen(false)}
        outlineChapterNo={outlineChapterNo}
        namePrompt={namePrompt}
        onSubmitName={submitNamePrompt}
        onCancelName={() => setNamePrompt(null)}
      />
      {renameFlow.modal}
    </div>
  )
}
