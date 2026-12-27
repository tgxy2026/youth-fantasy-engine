import { useEffect, useMemo, useRef, useState } from 'react'
import * as db from '@/lib/db'
import { TABS, SETTING_SUBTABS, RELATION_PAIR_TAB_IDS, tabVisible, type VisCtx, SABC, SABC_LABELS, CARD_TABLE_REF_FIELDS } from '@/lib/schema'
import type { TableRow, CardRecord, CalendarDef } from '@/lib/types'
import { Search, RefreshCw, BookMarked, ChevronDown, ChevronRight, Info, Pencil, X } from 'lucide-react'
import HelpPopover from '@/components/common/HelpPopover'
import CustomSelect from '@/components/common/CustomSelect'
import CharacterSelect from '@/components/world/CharacterSelect'
import TableRefSelect from '@/components/sheets/TableRefSelect'
import StoryDateInput from '@/components/common/StoryDateInput'
import CalendarSelect from '@/components/common/CalendarSelect'
import { useCalendarRule } from '@/lib/app/useCalendarRule'
import { createIndexedFieldWriter } from '@/lib/settings/indexedFieldWriter'
import { collectTableFields, collectTableKeys, pickKnownKeys } from '@/lib/settings/settingSearchFields'
import { resolveRowTitle } from '@/lib/settings/rowTitle'
import { candidateApplyContext } from '@/lib/ai/candidateContext'
import { registerAuxiliaryLeaveGuard, type LeaveFlushResult } from '@/lib/editor/leaveBarrier'
import { useListWorkspaceView } from '@/components/common/useListWorkspaceView'
import { useAliasRevision, sanitizeAliases, defaultLabelOf, type AliasMap } from '@/lib/settings/fieldAlias'
import { isInternalFieldKey } from '@/lib/world/worldSets'
import { loadFieldLabels } from '@/lib/templates/labels'
import { loadEffectiveSearchMeta, type EffectiveSearchMeta } from '@/lib/templates/effectiveSearchMeta'
import { filterRowsInPiece } from '@/lib/collection/scope'
import { useFieldDefinitionRevision } from '@/lib/templates/useFieldRenames'
// 卡片页签的字段键与「字段名」按钮**同源**（moduleAliasTargets）—— 各算一份必然漂移
import { moduleAliasTargets } from '@/components/sheets/FieldAliasButton'
import { Button } from '@/components/common/Button'
import { showToast } from '@/components/dialogs/dialogs'
import { cardLeaseKey, tableLeaseKey, tryRegisterFormEditor, withFormSave } from '@/lib/agentHost/formLease'

type DocKind = 'card' | 'table' | 'relation'

/** 字段（携带原表单的控件类型，保证在此编辑时与原表单一致：下拉仍是下拉） */
interface DocField {
  label: string
  /**
   * 作者自定义的**显示名**（2.7.3 字段显示名）。
   * 🔴 只用于「给人看」：展示一律 `f.alias ?? f.label`；存储键走 `dataKey`、一切按字段名的判定仍用 `label`。
   *    本页**只读展示、不提供改名入口**（改名仍去对应页签的「字段名」按钮）。
   */
  alias?: string
  value: string
  dataKey: string
  /** 'select' = 原表单里该字段是下拉选择；'characters' = 多选角色卡；'date' = 结构化故事内时间；'calendar-select' = 历法列；'tableRef' = 跨表引用（从别的设定表取值） */
  type?: 'text' | 'select' | 'characters' | 'date' | 'calendar-select' | 'tableRef'
  options?: string[]
  /** tableRef 类型携带来源表与列（multi = 多选，与角色卡同口径） */
  refTab?: string
  refCol?: string
  multi?: boolean
}

/** 角色卡里以下拉形式填写的字段（与 CharacterSheet 保持一致） */
const CARD_SELECT_FIELDS: Record<string, string[]> = {
  '人物状态': ['未登场', '已登场', '已退场'],
  // 🔴 引用 schema 的单一源，别抄一份 —— 2.2.0 加 D 档时正是这里漏改了
  '保密等级': SABC,
}

interface Doc {
  ownerContext?: string
  key: string
  kind: DocKind
  source: string       // 页签名（如"主要角色"）
  group: string        // 一级分组（角色管理/世界构建/创作管理）
  tabId: string        // 用于点击跳转到对应页签
  recordId?: string    // 卡片/表格记录 id（用于联动回写）
  subtitle?: string    // 关系网的副标题（"甲→乙"）
  title: string
  fields: DocField[]
  matchField?: { label: string; value: string }
}

interface Props {
  onNavigate?: (id: string, recordId?: string) => void
  onDraftPendingChange?: (pending: boolean) => void
  /** 可见性上下文：精简/极简项目隐藏对应标记的页签，自定义项目按启用功能集过滤 */
  ctx: VisCtx
}

const TOP_GROUPS = ['角色管理', '世界构建', '创作管理'] as const

export default function SettingSearch({ onNavigate, onDraftPendingChange, ctx }: Props) {
  const projectId = db.getCurrentProjectId(), context = candidateApplyContext()
  // 4.1.0 合集：短篇小说合集下按当前篇目过滤索引（普通项目 / 散文合集不启用）
  const collectionKind = ctx.collection
  const collectionPieceId = ctx.collectionPieceId
  const workspace = useListWorkspaceView(projectId, 'setting-search')
  const isViewCurrent = workspace.isCurrent
  const current = useMemo(() => () => isViewCurrent() && context === candidateApplyContext(), [isViewCurrent, context])
  const writeField = useMemo(() => createIndexedFieldWriter(projectId, current), [projectId, current])
  const [index, setDocs] = useState<Doc[]>([])
  const docs = useMemo(() => index.filter(doc => doc.ownerContext === context), [index, context])
  const [query, setQuery] = useState('')
  const [topGroup, setTopGroup] = useState<typeof TOP_GROUPS[number]>('角色管理')
  const [activeSub, setActiveSub] = useState<string>('all')
  const [loadedContext, setLoadedContext] = useState('')
  const loaded = loadedContext === context
  const [indexError, setIndexError] = useState('')
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [reloadKey, setReloadKey] = useState(0)
  const indexRevision = useRef(0)
  const indexStale = useRef(true)
  /** 别名版本号：任何页签改了字段显示名 → +1 ⇒ 重建索引（否则检索里还印着旧字段名） */
  const aliasRev = useAliasRevision()
  /** 轻量定义（改名 / 含义确认）变更 → 重建索引，否则检索里还印着旧字段名 */
  const defRev = useFieldDefinitionRevision()
  const [editing, setEditing] = useState<{ key: string; dataKey: string } | null>(null)
  const editTarget = useRef<{ doc: Doc; field: DocField } | null>(null)
  const fieldSwitch = useRef(0)
  const [draft, storeDraft] = useState('')
  const draftRef = useRef(draft), editEpoch = useRef(0)
  draftRef.current = draft
  const setDraft = (value: string) => {
    draftRef.current = value; storeDraft(value)
    onDraftPendingChange?.(!!editTarget.current && (value !== editTarget.current.field.value || jobs.current.size > 0))
  }
  const jobs = useRef(new Set<Promise<unknown>>())
  const [savingField, setSavingField] = useState(false)
  /**
   * 内联改字段的**失败说明**（UX08）。空串＝没有失败。
   * 🔴 不能用一个一闪而过的 toast 顶：作者在这儿改的是设定正文，失败必须留在原地可读、可重试。
   */
  const [fieldError, setFieldError] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)
  const editLease = useRef<(() => void) | null>(null)
  const releaseEditLease = () => { editLease.current?.(); editLease.current = null }
  const closeEditing = () => { releaseEditLease(); fieldSwitch.current++; editTarget.current = null; editEpoch.current++; setEditing(null); setFieldError(''); onDraftPendingChange?.(false) }
  const pendingNotice = useRef(onDraftPendingChange)
  pendingNotice.current = onDraftPendingChange
  useEffect(() => {
    editLease.current?.(); editLease.current = null
    editTarget.current = null; fieldSwitch.current++; editEpoch.current++; setEditing(null); setFieldError(''); setSavingField(false); jobs.current.clear()
    pendingNotice.current?.(false)
  }, [context])
  useEffect(() => () => { editLease.current?.(); editLease.current = null }, [])
  const fieldDirty = useMemo(() => () => !!editTarget.current && (draftRef.current !== editTarget.current.field.value || jobs.current.size > 0), [])
  const flushField = useRef<() => Promise<LeaveFlushResult>>(async () => ({ ok: true }))
  useEffect(() => registerAuxiliaryLeaveGuard({
    isDirty: () => current() && fieldDirty(),
    flush: () => flushField.current(),
  }), [current, fieldDirty])

  // 自定义项目按启用功能集过滤页签可见性；完整项目全量可搜（历史遗留的精简/极简类型已废弃移除）
  const hiddenTabs = useMemo(
    () => new Set(TABS.filter(t => !tabVisible(t.id, ctx)).map(t => t.id)),
    [ctx]
  )
  /**
   * 🔴 索引重建 effect 的依赖要用这个**内容字符串**，不能直接依赖 hiddenTabs：
   * Set 是每次 memo 重算都新建的对象，而 ctx 来自上层、引用稳定性无从保证 ——
   * 直接依赖会形成「effect 重跑 → setDocs → 重渲染 → 新 Set → 再重跑」的循环。
   * 拼成逗号串后按值比较，可见性真的变了才重建（此前只挂 [reloadKey]，
   * 项目形态变化时索引会停留在旧可见集上）。
   */
  const hiddenTabsKey = useMemo(() => [...hiddenTabs].sort().join(','), [hiddenTabs])

  // 一级页签：若某分组下已无任何已启用子页签，则隐藏该分组
  const visibleTopGroups = useMemo(
    () => TOP_GROUPS.filter(g => (SETTING_SUBTABS[g] ?? []).some(id => !hiddenTabs.has(id))),
    [hiddenTabs]
  )
  // 当前选中的一级页签若已不可见（如项目形态切换导致），回退到第一个可见分组
  const activeTop = visibleTopGroups.includes(topGroup) ? topGroup : (visibleTopGroups[0] ?? '角色管理')

  // 历法配置（项目级，历史事件 / 时间脉络「历法」列的下拉来源）
  const [calendars, setCalendars] = useState<CalendarDef[]>([{ name: '灵历', value: 0 }])
  // 历法规则（一年几个月 / 每月几天）：这里改设定也要按它出月/日候选，否则与表格页口径不一致
  const { rule: calendarRule } = useCalendarRule()
  useEffect(() => {
    let alive = true
    db.getSettingFor<CalendarDef[]>(projectId, 'calendars', []).then(v => { if (alive && current() && v && v.length > 0) setCalendars(v) }).catch(() => {})
    return () => { alive = false }
  }, [projectId, current])

  useEffect(() => {
    if (editing) return
    let cancelled = false
    const revision = indexRevision.current
    indexStale.current = true
    setLoadedContext('')
    setIndexError('')
    ;(async () => {
      const [allTableRows, allCardRecords] = await Promise.all([
        db.getAllProjectTableRows(),
        db.getAllProjectCards(),
      ])
      if (cancelled || !current()) return
      // 4.1.0 短篇小说合集：设定检索只读当前篇目（无公共层；未选篇目为空）
      const pieceScoped = collectionKind === 'short-story'
      const pieceId = (collectionPieceId ?? '').trim()
      const tableRows = pieceScoped ? filterRowsInPiece(allTableRows, pieceId) : allTableRows
      const cardRecords = pieceScoped ? filterRowsInPiece(allCardRecords, pieceId) : allCardRecords
      // 显示名：与 AI 上下文同一口径（采用模板 > 轻量定义 > 别名 > 原名），
      // 一次并发读齐本页用得到的页签，供下面逐字段取名字。
      const aliasOf = new Map<string, AliasMap>()
      /** 当前有效字段（与表格 / 图鉴同口径）；读取失败时为空，回退旧行为 */
      const metaOf = new Map<string, EffectiveSearchMeta>()
      await Promise.all(
        TABS.filter(t => !hiddenTabs.has(t.id)).map(async t => {
          const [labels, meta] = await Promise.all([loadFieldLabels(t), loadEffectiveSearchMeta(t)])
          if (meta) metaOf.set(t.id, meta)
          // 图鉴自定义字段的显示名只在 meta 里；有 meta 时以它为准（仍保留 loadFieldLabels 作回退）
          aliasOf.set(t.id, meta?.labels ?? labels)
        }),
      )
      if (cancelled || !current()) return
      const out: Doc[] = []
      // 表单型：每个已填字段一条（不进入本检索，检索聚焦人物/世界/创作）
      // 表格型 + 卡片型：人物关系按人物汇总（见下方分组逻辑）
      // 卡片型（角色卡）：每张卡一条
      for (const tab of TABS) {
        if (hiddenTabs.has(tab.id)) continue
        if (tab.type === 'card' && (tab.group === '角色管理' || tab.group === '世界构建' || tab.group === '创作管理')) {
          const recs: CardRecord[] = cardRecords.filter(r => r.tabId === tab.id)
          // 卡片字段键（`模块名::字段名`）与「字段名」按钮同源，清洗后 key 即「生效的显示名」
          const clean = sanitizeAliases(
            moduleAliasTargets(tab.modules).map(t => t.key),
            aliasOf.get(tab.id) ?? {},
          )
          const known = metaOf.get(tab.id)
          for (const rec of recs) {
            // 角色卡需要过滤："未登场"的角色不显示
            // （人物状态字段可能位于不同模块下，如"一、基础信息::人物状态"或"NPC档案::人物状态"，统一按字段名查找）
            if (tab.group === '角色管理') {
              const status = Object.entries(rec.data).find(([k]) => k.endsWith('::人物状态'))?.[1]
              if (status === '未登场') continue
            }
            out.push({
              key: `card-${rec.id}`,
              kind: 'card',
              source: tab.name,
              group: tab.group,
              tabId: tab.id,
              recordId: rec.id,
              title: rec.name,
              fields: Object.entries(rec.data)
                // 🔴 3.8.1：设定草稿箱（`__` 前缀内部字段）不是设定内容，不进检索列表
                .filter(([k, v]) => !isInternalFieldKey(k) && v && v.trim() && (!known || known.keys.has(k)))
                .map(([k, v]) => {
                  // 🔴 显示名的默认值走单一真源 `defaultLabelOf`（取**最后**一段 `::`）——
                  //    别在这里自己 split('::')[1]：键含多段 `::` 时两者会取到不同的段。
                  const label = defaultLabelOf(k)
                  const alias = (known?.labels ?? clean)[k]
                  const opts = CARD_SELECT_FIELDS[label]
                  const ref = CARD_TABLE_REF_FIELDS[label]
                  if (ref) return { label, alias, value: v, dataKey: k, type: 'tableRef' as const, refTab: ref.tabId, refCol: ref.col, multi: ref.multi }
                  return opts
                    ? { label, alias, value: v, dataKey: k, type: 'select' as const, options: opts }
                    : { label, alias, value: v, dataKey: k }
                }),
            })
          }
        }
      }
      // 表格型
      for (const tab of TABS) {
        if (hiddenTabs.has(tab.id)) continue
        if (tab.type !== 'table') continue
        if (tab.group !== '角色管理' && tab.group !== '世界构建' && tab.group !== '创作管理') continue
        if (tab.id === 'relations') continue // 人物关系走下方"按人物汇总"逻辑
        const rows: TableRow[] = tableRows.filter(r => r.tabId === tab.id)
        const colNames = tab.columns?.map(c => c.name) ?? []
        // 🔴 3.6.1：字段清单 = schema 列 ∪ 记录里真实存在的键。
        //    图鉴视图新增的自定义字段、采用模板后的字段都只活在 `row.data` 里，
        //    只按 schema 枚举会让它们在设定检索里"消失"（作者看到的正是"改了没同步"）。
        const allKeys = pickKnownKeys(
          collectTableKeys(rows.map(r => r.data), colNames),
          metaOf.get(tab.id)?.keys,
        )
        // 键名 → 作者自定义显示名（与表头「字段名」按钮同一份存储）
        const clean = sanitizeAliases(allKeys, aliasOf.get(tab.id) ?? {})
        const labels = metaOf.get(tab.id)?.labels ?? clean
        // 列定义索引：用于让编辑时沿用原表格的控件类型（select 列仍走下拉）
        const colMap = new Map((tab.columns ?? []).map(c => [c.name, c]))
        const isPair = RELATION_PAIR_TAB_IDS.has(tab.id)
        const subtitleCol = tab.subtitleCol
        for (const r of rows) {
          // === 过滤：伏笔总表，状态 == '已回收' 的不显示 ===
          if (tab.id === 'foreshadow') {
            const status = r.data['状态']
            if (status === '已回收') continue
          }
          const filled = Object.entries(r.data).filter(([, v]) => v && v.trim())
          if (filled.length === 0) continue
          /**
           * 主标题：统一取名口径（3.7.6）。
           * 原来只认 `tab.displayCol`，值为空就回退「第一个非空」—— 新增行最先写入的是自动编号，
           * 于是标题变成 R0001；名字写在自定义字段时又完全看不见。见 `lib/settings/rowTitle`。
           */
          const displayVal = resolveRowTitle(tab, r.data, { labels, keys: allKeys })
          // 副标题：subtitleCol 指定列（关系网默认甲→乙）
          let subtitle: string | undefined
          if (isPair && r.data['人物A'] && r.data['人物B']) {
            subtitle = `${r.data['人物A']} → ${r.data['人物B']}`
          } else if (subtitleCol && r.data[subtitleCol] && r.data[subtitleCol] !== displayVal) {
            subtitle = r.data[subtitleCol]
          }
          out.push({
            key: `table-${r.id}`,
            kind: 'table',
            source: tab.name,
            group: tab.group,
            tabId: tab.id,
            recordId: r.id,
            subtitle,
            title: displayVal || '（未命名）',
            fields: collectTableFields({
              data: r.data,
              keys: allKeys,
              columnOf: n => colMap.get(n),
              labels,
            }),
          })
        }
      }
      // ============ 人物关系：按人物汇总 ============
      // 每位人物一条记录（标题=人物名），展开后二级列表显示其全部人物关系；
      // 人物A 与人物B 各自汇总，某人物不存在时（仅出现在关系表中）也会自动生成条目。
      // 精简/极简项目隐藏「人物关系」页签时，其数据也不进入检索索引
      if (!hiddenTabs.has('relations')) {
        const relRows = tableRows.filter(r => r.tabId === 'relations')
        const byChar = new Map<string, { other: string; type: string; detail: string }[]>()
        for (const r of relRows) {
          const a = (r.data['人物A'] ?? '').trim()
          const b = (r.data['人物B'] ?? '').trim()
          if (!a && !b) continue
          const type = r.data['关系类型'] ?? ''
          const detail = ['关系现状', '知情度（互相知道什么）', '演变轨迹（按卷）', '关系终点']
            .map(k => r.data[k]).filter(Boolean).join('；')
          const add = (name: string, other: string) => {
            const item = { other: other || '（未填写对方）', type, detail }
            const arr = byChar.get(name)
            arr ? arr.push(item) : byChar.set(name, [item])
          }
          if (a) add(a, b)
          if (b && b !== a) add(b, a)
        }
        const grouped = [...byChar.entries()]
          .sort((x, y) => y[1].length - x[1].length || x[0].localeCompare(y[0], 'zh'))
        for (const [name, rels] of grouped) {
          out.push({
            key: `rel-${name}`,
            kind: 'relation',
            source: '角色关系',
            group: '角色管理',
            tabId: 'relations',
            title: name,
            subtitle: `${rels.length} 条角色关系`,
            fields: rels.map(rel => ({
              label: `${rel.other}${rel.type ? `（${rel.type}）` : ''}`,
              value: rel.detail || '（暂无详情）',
              dataKey: '',
            })),
          })
        }
      }
      if (cancelled || !current() || revision !== indexRevision.current) return
      setDocs(out.map(doc => ({ ...doc, ownerContext: context })))
      indexStale.current = false
      setLoadedContext(context)
    })().catch(() => { if (!cancelled && current()) setIndexError('暂时无法读取设定索引。请检查存储连接后重试，不会修改原有设定。') })
    return () => { cancelled = true }
    // hiddenTabs 的内容变化由 hiddenTabsKey 等价代表（见其定义处说明）；
    // 直接依赖 hiddenTabs 这个 Set 会因引用每次重建把 effect 拖进循环，故刻意不加。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reloadKey, hiddenTabsKey, aliasRev, defRev, context, current, editing, collectionKind, collectionPieceId])

  useEffect(() => {
    const onAgentWrite = (event: Event) => {
      const detail = (event as CustomEvent<{ projectId?: string; kind?: string }>).detail
      if (!detail || detail.projectId !== projectId || (detail.kind !== 'setting' && detail.kind !== 'table')) return
      indexRevision.current++
      indexStale.current = true
      setReloadKey(value => value + 1)
    }
    window.addEventListener('yfe:agent-write', onAgentWrite)
    return () => window.removeEventListener('yfe:agent-write', onAgentWrite)
  }, [projectId])

  /**
   * 3.6.1：回到本窗口 / 本标签页时重建索引。
   *
   * 同一窗口切页签会重挂本组件、自然重读；但网页版可能同时开着两个标签（一边改设定、一边写正文），
   * 桌面版也可能在别的窗口里改过。聚焦时补齐一次，避免"改了但检索页还是旧的"。
   * 🔴 正在编辑时不打断（同一口径：编辑态不重建索引）。
   */
  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState !== 'visible' || editing) return
      indexRevision.current++
      indexStale.current = true
      setReloadKey(value => value + 1)
    }
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [editing])

  // 切换一级页签时，把二级筛选重置为 'all'
  useEffect(() => { setActiveSub('all') }, [topGroup])

  // 当前一级页签下的二级子项
  const subOptions = useMemo(() => {
    const subs = (SETTING_SUBTABS[activeTop] ?? []).filter(id => !hiddenTabs.has(id))
    const labels = subs.map(id => TABS.find(t => t.id === id)?.name ?? id)
    return [{ id: 'all', name: '全部' }, ...subs.map((id, i) => ({ id, name: labels[i] }))]
    // activeTop 已含 topGroup 的全部信息（它 = 可见分组兜底后的值，见上方定义），
    // 故只依赖 activeTop + hiddenTabs：topGroup 指向的分组被隐藏时会回退到第一个可见分组，
    // 此时二级项必须跟着换 —— 这正是 activeTop 存在的意义。
  }, [hiddenTabs, activeTop])

  // 当前可见的 docs
  const visibleDocs = useMemo(() => {
    return docs.filter(d => d.group === activeTop)
  }, [docs, activeTop])

  const q = query.trim().toLowerCase()
  const results = useMemo(() => {
    let list = visibleDocs
    if (activeSub !== 'all') list = list.filter(d => d.tabId === activeSub)
    if (!q) {
      const priority = ['主要角色', '次要角色', 'NPC角色', '角色关系', '国家势力', '伏笔追踪', '名词术语']
      return [...list].sort((a, b) => {
        const pa = priority.indexOf(a.source), pb = priority.indexOf(b.source)
        return (pa === -1 ? 99 : pa) - (pb === -1 ? 99 : pb)
      }).slice(0, 20)
    }
    return list
      .map(d => {
        if (d.title.toLowerCase().includes(q)) {
          return { d, rank: 0, match: d.title }
        }
        if (d.subtitle && d.subtitle.toLowerCase().includes(q)) {
          return { d, rank: 0, match: d.subtitle }
        }
        const hit = d.fields.find(f =>
          f.value.toLowerCase().includes(q) ||
          f.label.toLowerCase().includes(q) ||
          (f.alias ?? '').toLowerCase().includes(q))
        if (hit) return { d, rank: 1, match: `${hit.alias ?? hit.label}：${hit.value}` }
        return null
      })
      .filter((x): x is { d: Doc; rank: number; match: string } => x !== null)
      .sort((a, b) => a.rank - b.rank)
      .slice(0, 50)
      .map(x => ({ ...x.d, matchField: { label: '', value: x.match } }))
  }, [visibleDocs, q, activeSub])

  const toggle = (key: string) => {
    const next = new Set(expanded)
    if (next.has(key)) next.delete(key); else next.add(key)
    setExpanded(next)
  }

  /**
   * 在设定检索区内直接编辑某字段，保存后回写到对应设定表（角色卡 / 表格）。
   * 🔴 UX08：这里必须把「页面提交」和「存储确认」分开——
   *    · 原上下文里的接口提交成功、且没有新输入时，才刷新并收起编辑器；最终写入仍看存储栏；
   *    · 失败**留在原地**（草稿不丢、界面不刷新成旧值），给出可读原因让作者重试；
   *    · 目标记录已不存在时**不能**当成功：原实现 `if (rec) {...}` 落空后照样刷新+收起，
   *      作者以为改好了，实际一个字都没写进去（2026-10-27 实测确认）。
   */
  const saveField = async (doc: Doc, field: DocField, val: string) => {
    if (doc.kind === 'relation' || !doc.recordId || !current() || doc.ownerContext !== context) return false
    const epoch = editEpoch.current
    setSavingField(true)
    pendingNotice.current?.(true)
    setFieldError('')
    const job = writeField({ kind: doc.kind, tabId: doc.tabId, recordId: doc.recordId, dataKey: field.dataKey, value: val })
    const leaseKey = doc.kind === 'card' ? cardLeaseKey(doc.tabId) : tableLeaseKey(doc.tabId)
    const tracked = withFormSave(projectId, leaseKey, () => job)
    if (jobs.current.has(job)) {
      const outcome = await tracked
      return outcome.ok && current() && epoch === editEpoch.current && draftRef.current === val
    }
    jobs.current.add(job)
    const outcome = await tracked
    jobs.current.delete(job)
    if (!current()) return false
    setSavingField(jobs.current.size > 0)
    if (epoch !== editEpoch.current || draftRef.current !== val) { pendingNotice.current?.(fieldDirty()); return false }
    if (outcome.ok) { releaseEditLease(); editTarget.current = null; setReloadKey(k => k + 1); setEditing(null) }
    else setFieldError(outcome.message)
    pendingNotice.current?.(fieldDirty())
    return outcome.ok
  }
  flushField.current = async () => {
    const target = editTarget.current
    if (!target || !fieldDirty()) return { ok: true }
    if (await saveField(target.doc, target.field, draftRef.current)) return { ok: true }
    if (current() && editTarget.current === target) {
      setTopGroup(target.doc.group as typeof TOP_GROUPS[number]); setActiveSub('all'); setQuery('')
      setExpanded(values => new Set([...values, target.doc.key]))
    }
    return { ok: false, scope: 'record', error: '设定修改尚未确认提交，请保留输入并重试。' }
  }
  const openField = async (doc: Doc, field: DocField) => {
    if (indexStale.current) { showToast('设定正在刷新，请稍后再编辑', 'info'); return }
    const request = ++fieldSwitch.current
    if (fieldDirty() && !(await flushField.current()).ok) return
    if (!current() || request !== fieldSwitch.current) return
    releaseEditLease()
    const leaseKey = doc.kind === 'card' ? cardLeaseKey(doc.tabId) : tableLeaseKey(doc.tabId)
    const lease = tryRegisterFormEditor(projectId, leaseKey)
    if (!lease) { showToast('Agent 正在修改该栏目，请稍后再编辑', 'info'); return }
    editLease.current = lease
    editEpoch.current++; editTarget.current = { doc, field }
    setEditing({ key: doc.key, dataKey: field.dataKey }); setDraft(field.value); setFieldError('')
  }

  const totalForGroup = useMemo(() => {
    const map: Record<string, number> = {}
    for (const g of TOP_GROUPS) map[g] = 0
    for (const d of docs) if (map[d.group] !== undefined) map[d.group]++
    return map
  }, [docs])

  return (
    <div data-setting-search="" className="flex flex-col h-full border-r border-ink-700 bg-ink-900 min-w-0"
      onKeyDownCapture={event => {
        if (!editing || event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229) return
        if (!(event.ctrlKey || event.metaKey) || event.altKey || event.key.toLowerCase() !== 's') return
        event.preventDefault()
        if (!event.repeat) void flushField.current()
      }}>
      {/* 头部搜索 */}
      <div className="px-3 pt-3 pb-2 border-b border-ink-700 shrink-0">
        <div className="flex items-center gap-1.5">
          <Search size={13} className="text-amber shrink-0" />
          <span className="text-12 font-semibold text-ink-200 flex-1">设定检索</span>
          <HelpPopover title="设定检索与联动编辑" width="23rem" side="right">
            {'左侧是全书设定的实时速查索引，按角色 / 世界 / 创作三大类组织。\n\n· 输入关键词检索本组设定（角色名、伏笔、境界、地名…）；\n· 展开任意一条可查看全部字段，点字段右侧的 ✎ 就地修改，自动同步回对应角色卡 / 设定表，不必跳页重填；\n· 字段名显示的是你自定义的显示名（在对应页签点「字段名」改），这里只读不改；\n· 原表单里是下拉选择的字段（人物状态、伏笔状态、重要程度…），在这里同样是下拉，选项可增删改，选中即保存；\n· 角色类的多选字段（如《知情权限》的「知情者」）在这里同样从已创建角色卡中多选、不可手填，与设定表完全一致；\n· 真实日期字段（写作进度、读者反馈等）点开弹出月历选择；故事内时间（某年某月某日）用结构化下拉填写，避免时间轴排序错乱；\n· 纯文本字段改完点「保存」生效；\n· 「→ 跳转到」 直达该设定所在页签做大改；\n· 右上旋转箭头可重建索引（在别处新填的内容没出现时点一下）。\n\n注：已回收的伏笔、未登场的角色不进入索引，避免刷屏。'}
          </HelpPopover>
          <Button variant="bare" iconOnly size="xs"
            onClick={() => setReloadKey(k => k + 1)}
            disabled={!!editing || savingField}
            className="text-ink-500 hover:text-amber transition-colors"
            title="重新加载设定数据"
          >
            <RefreshCw size={12} className={loaded ? '' : 'animate-spin'} />
          </Button>
        </div>
        <div className="relative mt-2">
          <input
            ref={inputRef}
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder="搜角色名 / 伏笔 / 境界 / 地名…"
            className="w-full !pl-7 text-12"
          />
          <Search size={11} className="absolute left-2 top-1/2 -translate-y-1/2 text-ink-500 pointer-events-none" />
        </div>
        {/* 一级页签：角色管理 / 世界构建 / 创作管理（无可见子项的自动隐藏） */}
        <div className="flex gap-1 mt-2">
          {visibleTopGroups.map(g => (
            <Button variant="bare"
              key={g} data-setting-group={g}
              onClick={() => setTopGroup(g)}
              className={`flex-1 min-w-0 flex items-center justify-center gap-1 whitespace-nowrap px-1.5 py-1 rounded-md text-11 border transition-colors
                ${activeTop === g
                  ? 'bg-amber/15 text-amber border-amber/30 font-medium'
                  : 'text-ink-400 border-ink-700 hover:border-ink-500'}`}
            >
              <span>{g}</span>
              <span className="text-10 text-ink-500 ws-num">{totalForGroup[g] ?? 0}</span>
            </Button>
          ))}
        </div>
        {/* 二级子项筛选 */}
        <div className="flex flex-wrap gap-1 mt-1.5">
          {subOptions.map(s => (
            <Button variant="bare"
              key={s.id}
              onClick={() => setActiveSub(s.id)}
              className={`px-1.5 py-0.5 rounded text-11 border transition-colors
                ${activeSub === s.id
                  ? 'bg-ink-700 text-ink-100 border-ink-500'
                  : 'text-ink-500 border-ink-700 hover:text-ink-300'}`}
            >
              {s.name}
            </Button>
          ))}
        </div>
      </div>

      {/* 结果列表 */}
      <div className="flex-1 overflow-y-auto px-2 py-2">
        {indexError ? (
          <div role="alert" className="space-y-2 px-2 py-4 text-11 text-danger">
            <p>{indexError}</p><Button variant="secondary" size="xs" onClick={() => setReloadKey(k => k + 1)}>重试读取设定</Button>
          </div>
        ) : !loaded ? (
          <div className="text-center py-10 text-11 text-ink-500">加载设定索引…</div>
        ) : results.length === 0 ? (
          <div className="text-center py-10 text-11 text-ink-500 leading-relaxed">
            {q ? `没有匹配「${query}」的设定` : `${activeTop} 暂无已填设定`}<br />
            <span className="text-11 text-ink-600">在左侧各页签填写后，点右上角刷新按钮重建索引</span>
          </div>
        ) : (
          <>
            {!q && (
              <div className="flex items-start gap-1.5 px-1.5 pb-2 mb-1 text-11 text-ink-500 border-b border-ink-700/60">
                <Info size={11} className="mt-0.5 shrink-0" />
                <span>高频速查预览 · 输入关键词检索本组 {visibleDocs.length} 条设定</span>
              </div>
            )}
            <div className="divide-y divide-ink-700/50">
              {results.map(doc => {
                const open = expanded.has(doc.key)
                const snippet = doc.matchField?.value ?? doc.subtitle ?? doc.fields[0]?.value ?? ''
                return (
                  <div key={doc.key} data-setting-doc={doc.key} className={`transition-colors ${open ? 'bg-ink-800/35 rounded-md my-0.5' : 'hover:bg-ink-800/40'}`}>
                    <Button variant="bare"
                      onClick={() => toggle(doc.key)}
                      className="w-full text-left !justify-start px-2 py-2"
                    >
                      <div className="w-full flex flex-col items-start text-left">
                        <div className="flex items-center gap-1.5 w-full">
                          {open ? <ChevronDown size={12} className="text-ink-500 shrink-0" /> : <ChevronRight size={12} className="text-ink-500 shrink-0" />}
                          <span className="text-12 font-medium text-ink-100 truncate flex-1">{doc.title}</span>
                          <span className="text-11 text-ink-500 shrink-0">{doc.source}</span>
                        </div>
                        {!open && doc.subtitle && (
                          <div className="text-11 text-amber/80 mt-0.5 pl-4 truncate w-full">{doc.subtitle}</div>
                        )}
                        {!open && !doc.subtitle && snippet && (
                          <div className="text-11 text-ink-500 mt-0.5 truncate pl-4 w-full">{snippet}</div>
                        )}
                      </div>
                    </Button>
                    {open && (
                      <div className="px-3 pb-2.5 pt-0.5 space-y-1.5">
                        {doc.subtitle && (
                          <div className="text-11 text-amber/80 pb-1 border-b border-ink-700/50">{doc.subtitle}</div>
                        )}
                        {doc.fields.map(f => {
                          const isEditing = editing?.key === doc.key && editing.dataKey === f.dataKey
                          return (
                            <div key={f.dataKey} data-setting-field={f.dataKey}>
                              <div className="flex items-center gap-1">
                                {f.label && <div className="text-11 text-amber/80">{f.alias ?? f.label}</div>}
                                {doc.kind !== 'relation' && !isEditing && (
                                  <Button variant="bare" iconOnly size="xs"
                                    onClick={() => { void openField(doc, f) }}
                                    aria-label={`编辑${f.alias ?? f.label}`}
                                    className="ml-auto text-ink-600 hover:text-amber transition-colors shrink-0"
                                    title="在此直接修改并同步到设定表"
                                  >
                                    <Pencil size={10} />
                                  </Button>
                                )}
                              </div>
                                  {isEditing ? (
                                <div className="mt-0.5">
                                  {/* 下拉字段：沿用原表单/表格的下拉控件（可增删改选项），选中即回写 */}
                                  {f.type === 'tableRef' ? (
                                    /* 跨表引用：从来源设定表取值，禁止手动输入，与原表一致 */
                                    <div className="mt-0.5">
                                      <TableRefSelect
                                        refTabId={f.refTab!}
                                        refCol={f.refCol!}
                                        multi={f.multi}
                                        value={draft}
                                        onChange={v => { setDraft(v); saveField(doc, f, v) }}
                                        placeholder={`选择${f.alias ?? f.label}`}
                                      />
                                    </div>
                                  ) : f.type === 'select' && f.options ? (
                                    <div className="flex items-center gap-1">
                                      <div className="flex-1 min-w-0 bg-ink-900 border border-amber/40 rounded">
                                        {doc.kind === 'table' ? (
                                        <CustomSelect
                                          tabId={doc.tabId}
                                          colName={f.dataKey}
                                          options={f.options}
                                          value={draft}
                                          onChange={v => { setDraft(v); saveField(doc, f, v) }}
                                          labelMap={f.label === '保密等级' ? SABC_LABELS : undefined}
                                          fixedOptions={f.label === '保密等级'}
                                        />
                                        ) : (
                                          <select
                                            value={draft}
                                            autoFocus
                                            onChange={e => { setDraft(e.target.value); saveField(doc, f, e.target.value) }}
                                            className="w-full !py-1 !px-1.5 text-11 !bg-transparent !border-0"
                                          >
                                            {f.options.map(o => <option key={o} value={o}>{SABC_LABELS[o] ?? o}</option>)}
                                          </select>
                                        )}
                                      </div>
                                      <Button variant="icon-muted" onClick={closeEditing} className="p-1 shrink-0" title="收起编辑（已发出的提交会继续处理）"><X size={11} /></Button>
                                    </div>
                                  ) : f.type === 'characters' ? (
                                    /* 多选角色：从已创建角色卡中选择，禁止手动输入，与原表一致 */
                                    <div className="mt-0.5">
                                      <CharacterSelect
                                        multi
                                        value={draft}
                                        onChange={v => { setDraft(v); saveField(doc, f, v) }}
                                        placeholder="选择角色（可多选）"
                                        ctx={ctx}
                                      />
                                    </div>
                                  ) : f.type === 'date' ? (
                                    /* 故事内时间：结构化 某年某月某日 输入，与原表一致（月/日候选按项目历法规则） */
                                    <div className="mt-0.5">
                                      <StoryDateInput
                                        value={draft}
                                        rule={calendarRule}
                                        onChange={v => { setDraft(v); saveField(doc, f, v) }}
                                      />
                                    </div>
                                  ) : f.type === 'calendar-select' ? (
                                    /* 历法列：只从项目级历法配置里选；新增/改名/删除都在时间轴页头的「历法规则」弹窗 */
                                    <div className="mt-0.5">
                                      <CalendarSelect
                                        value={draft}
                                        onChange={v => { setDraft(v); saveField(doc, f, v) }}
                                        calendars={calendars}
                                      />
                                    </div>
                                  ) : (
                                    <textarea
                                      value={draft}
                                      autoFocus
                                      onChange={e => setDraft(e.target.value)}
                                      className="w-full !py-1 !px-1.5 text-11 bg-ink-900 border border-amber/40 rounded resize-y min-h-[48px]"
                                    />
                                  )}
                                  {fieldError && (
                                    <div role="status" className="mt-1 text-11 text-danger leading-relaxed">{fieldError}</div>
                                  )}
                                  {f.type === 'select' || f.type === 'characters' || f.type === 'date' || f.type === 'calendar-select' || f.type === 'tableRef' ? (
                                    <>
                                    <div className="mt-1 text-11 text-ink-500">{savingField ? '正在提交修改…' : `改动即提交到「${doc.source}」，最终写入状态请查看存储栏。`}</div>
                                    {fieldError && <Button variant="secondary" size="xs" disabled={savingField} onClick={() => saveField(doc, f, draft)}>重试提交</Button>}
                                    </>
                                  ) : (
                                    <div className="flex gap-1.5 mt-1">
                                      <Button variant="primary" size="xs" disabled={savingField} onClick={() => saveField(doc, f, draft)}>保存</Button>
                                      <Button variant="secondary" size="xs"
                                        onClick={closeEditing}
                                      >取消</Button>
                                    </div>
                                  )}
                                </div>
                              ) : (
                                <div className="text-11 text-ink-300 leading-relaxed whitespace-pre-wrap">{f.label === '保密等级' && SABC_LABELS[f.value] ? SABC_LABELS[f.value] : f.value}</div>
                              )}
                            </div>
                          )
                        })}
                        {doc.fields.length === 0 && <div className="text-11 text-ink-500">（暂无内容）</div>}
                        {onNavigate && (
                          <Button variant="bare"
                            onClick={() => onNavigate(doc.tabId, doc.recordId)}
                            className="text-11 text-ink-500 hover:text-amber transition-colors mt-1"
                          >
                            → 跳转到「{doc.source}」
                          </Button>
                        )}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          </>
        )}
      </div>

      {/* 底部：去填写 */}
      {/* 🔴 底部状态条统一 h-10：与编辑器状态条（NovelEditor）/ 侧栏左下角把手（Sidebar）
          三条上边框横线对齐（2.5.2 UI 修复，以本条为基准统一高度） */}
      <div className="h-10 px-3 flex items-center border-t border-ink-700 shrink-0">
        <Button variant="bare"
          onClick={() => onNavigate?.('guide')}
          className="flex items-center gap-1.5 text-11 text-ink-500 hover:text-amber transition-colors"
        >
          <BookMarked size={10} /> 设定不齐？查看填写指南
        </Button>
      </div>
    </div>
  )
}
