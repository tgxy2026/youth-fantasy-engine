import { useEffect, useLayoutEffect, useState, useCallback, useRef, useMemo } from 'react'
import { Z } from '@/lib/app/zLayer'
import type { TabDef } from '@/lib/types'
import { getFormDataFor, saveFormDataFor, getCurrentProjectId } from '@/lib/db'
import { Save, RotateCcw, Sparkles, Radar } from 'lucide-react'
import { useManualDraftSave } from '@/components/common/useManualDraftSave'
import DraftSaveFeedback from '@/components/common/DraftSaveFeedback'
import PageInfoNotes from '@/components/common/PageInfoNotes'
import { captureStorageWriteOwner } from '@/lib/storage/writeOwner'
import HelpPopover from '@/components/common/HelpPopover'
import { PAGE_DESCRIPTION_CLASS, PAGE_HEADER_STICKY_CLASS, PAGE_TITLE_CLASS, pageSummary } from '@/components/common/PageHeader'
import { isNumericPowerField } from '@/lib/schema'
import SchemaFieldGrid from '@/components/common/SchemaFieldGrid'
import { AiOriginSummaryPill, useAiOriginGuard } from '@/components/common/AiOriginBadge'
import { clearAiField, clearAllAiOrigin, countAiFields, hasAiField, markAiFields } from '@/lib/ai/aiOrigin'
import type { AiModeTag } from '@/lib/types'
import AITemplateFill from '@/components/ai/AITemplateFill'
import type { TemplateField, FillContext } from '@/lib/ai'
import { useWritingReady } from '@/lib/agentHost/useWritingReady'
import { useSaveHotkey } from '@/lib/app/useSaveHotkey'
import { aiCapabilityOf } from '@/lib/ai/aiScope'
import { confirmDialog, showToast } from '@/components/dialogs/dialogs'
import { Button } from '@/components/common/Button'
import FieldAliasButton, { moduleAliasTargets } from '@/components/sheets/FieldAliasButton'
import ModuleFieldManagerButton from '@/components/sheets/ModuleFieldManager'
import { supportsModuleCustomFields, useModuleCustomFields } from '@/lib/forms/customFields'
import StyleTools from '@/components/sheets/StyleTools'
import { SaveFab } from '@/components/common/SaveFab'
import { LoadingState } from '@/components/common/LoadingState'
import SettingDraftBox from '@/components/common/SettingDraftBox'
import { FREE_DRAFT_KEY, isInternalFieldKey } from '@/lib/world/worldSets'
import MarketRadarDialog from '@/components/dialogs/MarketRadarDialog'
// 3.3.1 · P2：首次进入页签的分步引导（讲解模式，只读不改数据）
import { usePageGuide } from '@/components/help/usePageGuide'
import GuideOverlay from '@/components/help/GuideOverlay'
import { registerSelfGuide } from '@/lib/help/selfGuideRegistry'
import { SELF_MANAGED_GUIDE_TABS } from '@/lib/help/guides'
import { registerFormEditor, waitForAgentForm } from '@/lib/agentHost/formLease'

// 力量体系是升级流的"宪法"：境界/数值类字段绝不能让 AI 凭空编造 ——
// 常量已提到 lib/schema（C10 起母子面板共用同一套锁定判据，见 POWER_NUMERIC_HINTS 注释）。

interface Props {
  tab: TabDef
}

export default function FormSheet({ tab }: Props) {
  const [data, setData] = useState<Record<string, string>>({})
  const [loaded, setLoaded] = useState(false)
  // dirty tracks the current draft, independently of any older submission receipt.
  const [dirty, setDirty] = useState(false)
  // AI 补全设定弹窗（只补空字段，已填保留）
  const [showFill, setShowFill] = useState(false)
  // AI 新增弹窗（仅「全书总纲」：起草一整份新总纲，会替换已填内容 —— 见下方 openFillNew）
  const [showFillNew, setShowFillNew] = useState(false)
  // 「AI 整理」弹窗（3.8.1：把设定草稿箱里那段话整理进上方未填字段 —— 与 showFill 的区别只是草稿已备好）
  const [showOrganize, setShowOrganize] = useState(false)
  // 市场雷达弹窗（仅「作品信息」：联网检索 + 模型归纳，给选题做参考 —— 台账 #018）
  const [showRadar, setShowRadar] = useState(false)
  /**
   * 3.8.1 · 哪些表单页挂「设定草稿箱」。
   *
   * 🔴 刻意用**显式清单**而不是「所有表单页」：
   *   · 本版只对「作品信息」与「全书总纲」定案（世界设定 / 力量体系走 WorldSetSheet，
   *     政治 / 经济 / 信仰 / 司法走 ParallelSetSheet，两边都有自己的草稿箱）；
   *   · 「写作规范」等其余表单页不在本版范围内 —— 要开就把 id 加进来，草稿箱本体与
   *     AI 整理链路都已参数化，不需要再改结构。
   */
  const withDraftBox = tab.id === 'positioning' || tab.id === 'master'
  const canCustomFields = supportsModuleCustomFields(tab)
  const customState = useModuleCustomFields(tab, canCustomFields)
  const formFields = useMemo<TemplateField[]>(
    () => [
      ...(tab.modules ?? []).flatMap(m => m.fields.map(f => ({
        key: `${m.name}::${f.name}`,
        label: f.name,
        desc: f.desc,
        example: f.example,
        locked: tab.id === 'power' && isNumericPowerField(f),
      }))),
      ...customState.activeFields.filter(f => f.aiWritable).map(f => ({
        key: f.key,
        label: f.label,
        desc: f.description ?? '',
        example: '',
      })),
    ],
    [tab, customState.activeFields],
  )

  /** 仅「作品信息」页提供市场雷达（选题阶段的功能，挂到别的表单页没有意义） */
  const isPositioning = tab.id === 'positioning'

  /**
   * 「作品信息」里已有的方向 → 市场雷达的预填。
   * 🔴 按**字段名含关键词**取（「类型赛道」/「目标平台」），不写死「模块::字段」全称 ——
   *    模块名改过一次（「作品定位」→「作品信息」），写死就会静默取空。
   */
  const radarDefaults = useMemo(() => {
    const pick = (kw: string) => {
      for (const m of tab.modules ?? []) {
        for (const f of m.fields) {
          if (!f.name.includes(kw)) continue
          const v = data[`${m.name}::${f.name}`]
          if (v && v.trim()) return v.trim()
        }
      }
      return ''
    }
    return { genre: pick('赛道'), platform: pick('平台') }
  }, [tab, data])

  // AI 入口：本页签适用哪种能力（补全 / 整理 / 不接），以及模型是否已配置
  const aiCap = aiCapabilityOf(tab)
  const { ready: writingReady, blockedHint } = useWritingReady()
  /**
   * 「全书总纲」是**单份表单**（不像分卷 / 章节那样一条一张卡），所以这里的「AI 新增」不是
   * 「新建一条」，而是「让 AI 起草一整份新总纲」—— 与「AI 补全」的差别只在**已填字段会不会被替换**
   * （补全：不动已填；新增：整体替换，故点按钮前先确认一次）。
   * 🔴 只放 `master` 一个 id：其余表单页（作品信息 / 世界设定 / 力量体系 / 写作规范）维持原样，
   *    它们没有「一整份都推倒重来」的语义。
   */
  const isOutlineMaster = tab.id === 'master'
  const fillContext: FillContext = isOutlineMaster ? 'outline-master' : 'template'

  // 用 ref 持有最新状态，避免切换页签时因 effect 闭包过期而丢失未保存草稿
  const dataRef = useRef(data)
  const dirtyRef = useRef(dirty)
  const tabIdRef = useRef(tab.id)
  /**
   * 🔴 3.2.2（审计 C3 · P1）：**本表单属于哪个项目，必须在挂载时绑定**，落库一律用它。
   *
   * 病根：`App.exitProject()` 先把全局 `currentProjectId` 清成 `''`，随后本组件卸载触发补存，
   * 而 `saveFormData()` 拼的正是那个全局值 ⇒ 草稿被写进 `::positioning` 这种**无项目归属**的键，
   * 重开原项目时最后一次修改消失（前一次的还在）。审计实测就是这个现象。
   *
   * 为什么挂载时抓就够：`App.tsx` 的主 return 用 `key={`proj-${projectId}`}`，换项目整体重挂，
   * 所以本 ref 的初值恒等于「这份表单属于谁」，与之后全局值怎么变无关。
   */
  const pidRef = useRef(getCurrentProjectId())
  const [storageOwner] = useState(() => captureStorageWriteOwner(pidRef.current))
  useEffect(() => { dataRef.current = data }, [data])
  useEffect(() => { dirtyRef.current = dirty }, [dirty])

  /**
   * 🔴 卸载时冲刷未保存修改。原因同 TableSheet：`App.tsx` 的「key={tab.id}」会让下面那个
   * [tab.id] 守卫里的 tabIdRef 初值即新 id，分支永不执行。
   */
  useLayoutEffect(() => {
    const capturedTab = tab.id
    // 捕获挂载时的归属：cleanup 执行时 ref 可能已指向新项目 / 新面板
    const owner = storageOwner
    const pid = pidRef.current
    setLoaded(false)
    const unregister = registerFormEditor(pid, capturedTab)
    return () => {
      if (dirtyRef.current && tabIdRef.current === capturedTab && owner.current()) {
        void saveFormDataFor(pid, capturedTab, dataRef.current).catch(() => {
          showToast('离开前保存表单失败，请回到原页面核对草稿', 'error')
        })
      }
      unregister()
    }
  }, [tab.id, storageOwner])

  useEffect(() => {
    tabIdRef.current = tab.id
    // 读也走显式 pid：退出项目那一瞬全局值已被清空，读全局会拿到别的书的空白表单
    let alive = true
    waitForAgentForm(pidRef.current, tab.id).then(() => getFormDataFor(pidRef.current, tab.id)).then(d => {
      if (!alive || !storageOwner.current()) return
      dataRef.current = d; dirtyRef.current = false
      setData(d)
      setLoaded(true)
      setDirty(false)
    })
    return () => { alive = false }
  }, [tab.id, storageOwner])

  const originGuard = useAiOriginGuard()
  const fieldLabelOf = (key: string) => formFields.find(f => f.key === key)?.label || key.replace(/^.*::/, '')

  /** 把一批 AI 产出的字段值合并进草稿，并记下来源模式（API / ACP / …） */
  const applyAiValues = (values: Record<string, string>, mode: AiModeTag = 'api') => {
    const next = { ...dataRef.current }
    const keys: string[] = []
    for (const [k, v] of Object.entries(values)) {
      if (v && v.trim()) { next[k] = v; keys.push(k); originGuard.resetSessionKey(`form:${tab.id}:${k}`) }
    }
    dataRef.current = keys.length ? markAiFields(next, keys, mode) : next
    if (keys.length) { dirtyRef.current = true; setData(dataRef.current); setDirty(true) }
  }

  const setField = (path: string, value: string) => {
    const prev = dataRef.current
    if (prev[path] === value) return
    const origin = hasAiField(prev, path)
    if (origin) {
      originGuard.schedulePrompt({
        sessionKey: `form:${tab.id}:${path}`,
        fieldLabel: fieldLabelOf(path),
        mode: origin,
        onConfirmRemove: () => {
          const cleaned = clearAiField(dataRef.current, path)
          dataRef.current = cleaned
          dirtyRef.current = true
          setData(cleaned)
          setDirty(true)
        },
      })
    }
    dataRef.current = { ...prev, [path]: value }
    dirtyRef.current = true
    setData(dataRef.current)
    setDirty(true)
  }

  const saveState = useManualDraftSave({
    read: () => ({ value: dataRef.current, dirty: dirtyRef.current }),
    write: value => saveFormDataFor(pidRef.current, tab.id, value),
    committed: value => {
      if (dataRef.current !== value) return false
      dirtyRef.current = false; setDirty(false)
      return true
    },
  })
  const { save, saving } = saveState

  // 离开页签前若有未保存，提示
  useEffect(() => {
    const handler = (e: BeforeUnloadEvent) => {
      if (dirty) { e.preventDefault(); e.returnValue = '' }
    }
    window.addEventListener('beforeunload', handler)
    return () => window.removeEventListener('beforeunload', handler)
  }, [dirty])

  // Ctrl/Cmd+S 触发保存（2.7.3：收敛到 useSaveHotkey —— 世界设定一类面板此前漏挂，按了没反应）
  useSaveHotkey(() => void save(), dirty)

  const clearAll = useCallback(() => {
    void (async () => {
      if (!await confirmDialog({ title: `清空「${tab.name}」`, message: `确定清空「${tab.name}」的全部填写内容？`, danger: true })) return
      dataRef.current = {}; dirtyRef.current = true
      setData(dataRef.current)
      setDirty(true)
    })()
  }, [tab.name])

  // AI 补全：模型只补空字段（existing 传入已填的），采用后逐字段写入并记 AI 来源
  const handleFill = (values: Record<string, string>, mode: AiModeTag = 'api') => {
    applyAiValues(values, mode)
    setShowFill(false)
  }

  /**
   * AI 新增（起草全份）：产出字段**整体写入**（已填的也会被替换）—— 与 handleFill 的差别就在这里。
   * 采用后同样只是进本地草稿（要再点「保存」才落库），但切走页签会自动冲刷，所以点按钮前先确认一次。
   */
  const handleFillNew = (values: Record<string, string>, mode: AiModeTag = 'api') => {
    const produced = Object.fromEntries(Object.entries(values).filter(([, v]) => v && v.trim()))
    const keys = Object.keys(produced)
    if (keys.length > 0) {
      for (const k of keys) originGuard.resetSessionKey(`form:${tab.id}:${k}`)
      dataRef.current = markAiFields({ ...dataRef.current, ...produced }, keys, mode)
      dirtyRef.current = true
      setData(dataRef.current)
      setDirty(true)
    }
    setShowFillNew(false)
  }

  /** 已填内容非空时先确认（起草全份会替换它们，且本页没有撤销） */
  const openFillNew = async () => {
    // 🔴 内部字段（设定草稿箱 `__freeDraft__`）不算「已填」——
    //    否则只在草稿箱写了一段字，也会弹「本页已填 1 项会被替换」，把作者吓退。
    const filled = Object.entries(data).filter(([k, v]) => !isInternalFieldKey(k) && v && v.trim()).length
    if (filled > 0 && !await confirmDialog({
      title: `AI 新增 · ${tab.name}`,
      message: `AI 会起草一整份新的${tab.name}，采用后本页已填的 ${filled} 项内容会被替换（没有撤销）。继续？`,
    })) return
    setShowFillNew(true)
  }

  // 渲染期派生（2026-10-04 六维审计 A5）：提到 `if (!loaded) return` **之前**（hook 不能条件调用）。
  const activeFieldKeys = useMemo(() => [
    ...(tab.modules ?? []).flatMap(m => m.fields.map(x => `${m.name}::${x.name}`)),
    ...customState.activeFields.map(x => x.key),
  ], [tab, customState.activeFields])
  const filledCount = useMemo(() => activeFieldKeys.filter(k => (data[k] ?? "").trim().length > 0).length, [activeFieldKeys, data])
  const totalFields = activeFieldKeys.length
  /**
   * 3.8.1 · 设定草稿箱：存在本页表单数据的 `__freeDraft__` 里（与「模块::字段」同一份存储，
   * 所以切页签 / 卸载前那套自动落库逻辑原样生效，不用另开一处存放）。
   * 🔴 它是内部字段：`isInternalFieldKey` 已在 AI 上下文、语义索引、设定集导出、
   *    「已填 N 项」四处统一挡掉 —— 这里只负责取文本与字数。
   */
  const freeDraft = data[FREE_DRAFT_KEY] ?? ''
  const freeDraftChars = freeDraft.trim().length
  /** 3.3.1 · P2：本页分步引导。只有「自管页」在组件内托管（其余表单页由 App 层统一托管，见 guides.ts） */
  const pageGuide = usePageGuide({ tabId: tab.id, ready: loaded, busy: dirty, enabled: SELF_MANAGED_GUIDE_TABS.has(tab.id) })
  // 🔴 2026-11-15：登记给侧栏「本页指引」—— 否则左下角写「此页无」、页头却有按钮，自相矛盾。
  const guideStartRef = useRef(pageGuide.start)
  guideStartRef.current = pageGuide.start
  useEffect(() => {
    if (!pageGuide.guide) return
    return registerSelfGuide(tab.id, () => guideStartRef.current())
  }, [pageGuide.guide, tab.id])

  if (!loaded) return <LoadingState />

  // 开书定位 / 大纲规划（章节总表为表格类型不受影响）模块并排铺开；其余表单在超宽屏才分两列
  const fullWidth = tab.group === '开书定位' || tab.group === '大纲规划'

  return (
    // 所有表单页一律 100% 宽度，跟随窗口自适应（模块列数按断点变化）
    <div className="w-full page-enter">
      {/* 头部 */}
      <header data-guide="form-header" className={`${PAGE_HEADER_STICKY_CLASS} mb-5`} style={{ zIndex: Z.pageBase }}>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h1 className={PAGE_TITLE_CLASS}>{tab.name}</h1>
              <HelpPopover title={`${tab.name} · 怎么填`} width="23rem" size={14}>
                {`${tab.description}\n\n填写要点：\n· 左侧是字段名与说明，右侧输入框直接填，内容长会自动变高；\n· 未填时下方会给出「示例：…」参考，照着改成自己的设定即可；\n· 顶部进度条显示已填 / 总项数，不必一次填满，随写随补；\n· Ctrl+S 或点「保存」落库，右下角出现浮动按钮说明还有未保存的改动；\n· 「清空」会清掉本页全部内容（不可撤销，慎用）。\n\n填完的内容会自动进入正文编辑器左侧的设定检索栏，写作时可随时速查与就地修改。`}
              </HelpPopover>
            </div>
            <p className={PAGE_DESCRIPTION_CLASS} title={tab.description}>{pageSummary(tab.description, `「${tab.name}」表单：按模块填写后保存，内容会进入正文左侧的设定检索。`)}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2 pt-1">
            {/* 2026-11-15：入口统一到左下角「本页指引」（已登记给侧栏），页头不再重复 */}
            <FieldAliasButton
              tabId={tab.id}
              tabName={tab.name}
              intro="给这一页的字段起你自己看得懂的名字。"
              targets={moduleAliasTargets(tab.modules)}
            />
            {canCustomFields && (
              <ModuleFieldManagerButton
                tab={tab}
                config={customState.config}
                readOnly={customState.newerFormat}
                onSave={customState.saveConfig}
              />
            )}
            {/* 3.3.3 · B4：写作规范页多三个工具 —— 导出 / 导入 / 按章反推。
                三者都只改**草稿**（取消即零写入），落库仍是作者按「保存」。 */}
            {tab.id === 'style' && (
              <StyleTools
                tab={tab}
                readData={() => dataRef.current}
                applyValues={(values, keys, mode = 'api') => {
                  // 🔴 一次性合并后只 setState 一次：逐字段调用 setField 会连发多次渲染，
                  //    且中途若组件卸载（切页签）会只写进去一半。
                  const next = { ...dataRef.current }
                  const applied: string[] = []
                  for (const k of keys) if (k in values) { next[k] = values[k]; applied.push(k) }
                  dataRef.current = applied.length ? markAiFields(next, applied, mode) : next
                  dirtyRef.current = true
                  setData(dataRef.current)
                  setDirty(true)
                }}
              />
            )}
            <Button onClick={clearAll} variant="bare" className="flex items-center gap-1.5 px-3.5 h-9 rounded-lg text-13 bg-ink-800/75 border border-ink-700 text-ink-400 hover:text-danger hover:border-danger/40 hover:bg-danger/10 ws-control transition-colors">
              <RotateCcw size={12} /> 清空
            </Button>
          <Button variant="toggle" selected={dirty}
            data-guide="form-save"
            onClick={save}
            disabled={!dirty || saving}
            className="font-medium hover:bg-amber/25"
            title={dirty ? '保存（Ctrl+S）' : '无未保存的改动'}
          >
            <Save size={13} /> {saving ? '提交中…' : (dirty ? '保存' : saveState.submitted ? '已提交' : '保存')}
          </Button>
          {aiCap !== 'none' && (
            <>
              {/* 「全书总纲」多一个「AI 新增」（起草全份）—— 单份表单没有「新建一条」的语义，
                  它与「AI 补全」的区别只在**已填字段会不会被替换**（见 openFillNew / handleFillNew）。 */}
              {isOutlineMaster && (
                <Button variant="secondary" onClick={() => void openFillNew()} disabled={!writingReady} className="flex items-center gap-1.5 font-medium transition-colors disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-ink-800" title={!writingReady ? blockedHint : `提供粗略想法，让 AI 起草一整份新的${tab.name}（采用后替换本页已填内容）`}>
                  <Sparkles size={12} /> AI 新增
                </Button>
              )}
              <Button variant="secondary" onClick={() => setShowFill(true)} disabled={!writingReady} className="flex items-center gap-1.5 font-medium transition-colors disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-ink-800" title={!writingReady ? blockedHint : '提供粗略设定，让 AI 补全本页未填写的字段（已填的会保留）'}>
                <Sparkles size={12} /> AI 补全
              </Button>
            </>
          )}
          {/* 市场雷达（2.8.0 · 台账 #018）：选题参考工具 —— 只查公开网络 + 模型归纳，只读不写项目数据。
              不放进 aiCap 分支：它不看「本页签是否接 AI 填写」，只看模型是否已配置（弹窗内自行判断）。 */}
          {isPositioning && (
            <Button variant="secondary" onClick={() => setShowRadar(true)} className="flex items-center gap-1.5 font-medium" title="按题材 / 平台去公开网络检索，归纳趋势与机会点（仅供参考，不代写内容）">
              <Radar size={12} /> 市场雷达
            </Button>
          )}
          {/* AI 来源汇总胶囊：统一固定在工具栏最右侧（不随各页签按钮数量左右漂移） */}
          {countAiFields(data) > 0 && (
            <AiOriginSummaryPill
              count={countAiFields(data)}
              onClearAll={() => {
                void confirmDialog({
                  title: '清除本页全部 AI 标识',
                  message: `确定移除「${tab.name}」当前 ${countAiFields(data)} 个字段的 AI 来源标识？（内容本身不会改变）`,
                  confirmText: '清除标识',
                }).then(ok => {
                  if (!ok) return
                  const cleaned = clearAllAiOrigin(dataRef.current)
                  dataRef.current = cleaned
                  dirtyRef.current = true
                  setData(cleaned)
                  setDirty(true)
                  showToast('已清除本页 AI 标识（请保存生效）', 'success')
                })
              }}
            />
          )}
          </div>
        </div>
        {/* 进度条 */}
        <div className="mt-3 flex items-center gap-3">
          <div className="flex-1 h-1 bg-ink-700/60 rounded-full overflow-hidden">
            <div
              className="h-full bg-amber/70 rounded-full transition-all duration-500"
              style={{ width: `${totalFields ? (filledCount / totalFields) * 100 : 0}%` }}
            />
          </div>
          <span className="text-10 text-ink-400 shrink-0 ws-num">{filledCount} / {totalFields} 项已填</span>
        </div>
        <DraftSaveFeedback state={saveState} dirty={dirty} onRetry={() => void save()} />
      </header>

      {/* 3.7.5（Q-06）：填写说明统一收进顶部「信息说明」，默认收起（原先挂页面底部，把表单撑长） */}
      <PageInfoNotes tips={tab.tips} />

      {/* 模块（C10：抽成 SchemaFieldGrid —— 母级表单与子世界表单共用同一份渲染，避免漂移） */}
      <div data-guide="form-fields">
        <SchemaFieldGrid
          modules={tab.modules!}
          data={data}
          onFieldChange={setField}
          twoColumn={fullWidth}
          customFields={customState.activeFields}
          tabId={tab.id}
        />
      </div>

      {/* ---------- 设定草稿箱（3.8.1 · 与世界设定页签同一块 UI，仅作品信息 / 全书总纲挂） ----------
          🔴 只在本页签接 AI 填写（aiCap === 'fill'）时给「AI 整理」入口；
             其余情况仍保留草稿箱本体 —— 落档这件事本来就不依赖模型。 */}
      {withDraftBox && (
        <SettingDraftBox
          className="mt-4"
          value={freeDraft}
          onChange={v => setField(FREE_DRAFT_KEY, v)}
          help={`还没想好上面那些字段怎么填时，先把想法堆在这儿 —— 一句话、一大段、杂乱无章都行，不做任何格式要求，框子会跟着文字一路长高。\n\n`
            + `· 这块内容「不发给 AI」：它只是你自己的落档处，不会进模型上下文、也不会进设定集导出。\n`
            + `· 想让它变成真正的设定 → 点「AI 整理到上方字段」：AI 读这段草稿，把内容整理进上面还没填的字段（已填的不动），你可以逐条改完再采用。\n`
            + `· 「${tab.name}」这一页只有一份草稿箱，随本页一起保存。\n`
            + `· 整理进字段之后，那份内容才会被 AI 读到 —— 所以「填了草稿箱但 AI 不知道」是正常的。\n`}
          onOrganize={aiCap !== 'none' ? () => setShowOrganize(true) : undefined}
          organizeDisabled={!writingReady || freeDraftChars === 0}
          organizeTitle={writingReady
            ? (freeDraftChars === 0 ? '先在草稿箱里写点什么，再让 AI 整理' : '让 AI 读这段草稿，整理进上方未填的字段')
            : blockedHint}
        />
      )}

      {/* 底部浮动保存按钮（页面很长时方便） */}
      {dirty && <SaveFab onClick={save} label="保存修改" />}

      {/* 3.3.1 · P2：本页分步引导层（讲解模式，只让作者操作卡片，背景点击不触发真实操作） */}
      {pageGuide.running && pageGuide.guide && (
        <GuideOverlay
          guide={pageGuide.guide}
          startStep={pageGuide.startStep}
          onClose={pageGuide.close}
          onDisableAuto={pageGuide.disableAuto}
        />
      )}

      {showFill && (
        <AITemplateFill
          fields={formFields}
          tabId={tab.id}
          context={fillContext}
          existing={data}
          draftScope={`form::${tab.id}`}
          title={`AI 补全 · ${tab.name}`}
          sketchPlaceholder="例如：这是一个以「灵气复苏」为背景的东方玄幻世界，主角走吞噬进化路线……"
          onSubmit={handleFill}
          onClose={() => setShowFill(false)}
        />
      )}

      {showFillNew && (
        <AITemplateFill
          fields={formFields}
          tabId={tab.id}
          context={fillContext}
          // 🔴 刻意**不传 existing** —— 这就是「起草全份」与「补全」的分界：
          //    不传 ⇒ 全部字段都由模型产出，采用时整体写入（已填的会被替换；点按钮前 openFillNew 已确认过）。
          draftScope={`form::${tab.id}`}
          title={`AI 新增 · ${tab.name}`}
          sketchPlaceholder="例如：一个废脉少年吞噬神体、逆天改命的故事，三卷走完「觉醒—复仇—封神」，反派按宗门 → 世家 → 神族逐层升级……"
          onSubmit={handleFillNew}
          onClose={() => setShowFillNew(false)}
        />
      )}

      {/* 3.8.1：AI 整理 —— 读草稿箱那段话，整理进本页未填字段（已填的不动）。
          🔴 传 initialSketch 就**不传 draftScope**：材料已经在框里了，
             再摆一个草稿本区块会变成两处同质文本（见 AITemplateFill 的 props 说明）。 */}
      {withDraftBox && showOrganize && (
        <AITemplateFill
          fields={formFields}
          tabId={tab.id}
          context={fillContext}
          existing={data}
          initialSketch={freeDraft}
          sketchLabel="待整理的草稿（来自草稿箱，可随手改）"
          title={`AI 整理 · ${tab.name}`}
          onSubmit={(values, mode = 'api') => {
            applyAiValues(values, mode)
            setShowOrganize(false)
          }}
          onClose={() => setShowOrganize(false)}
        />
      )}

      {/* 市场雷达：输入预填作品信息已有的赛道 / 平台（打开后作者仍可改） */}
      {isPositioning && (
        <MarketRadarDialog
          open={showRadar}
          onClose={() => setShowRadar(false)}
          defaultGenre={radarDefaults.genre}
          defaultPlatform={radarDefaults.platform}
        />
      )}
    </div>
  )
}
