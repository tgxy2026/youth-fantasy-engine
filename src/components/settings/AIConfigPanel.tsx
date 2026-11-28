/**
 * AI 模型配置（**全局**）—— 挂在「工作面板 → 模型设置」最上边，紧随其下是「联网检索」。
 *
 * 【为什么从弹窗改成页面上的独立面板】
 * 它原本是藏在「AI 辅助规划」卡片右上角一个「模型设置」按钮后面的弹窗，和对话窗口挤在同一张卡里。
 * 两件事其实完全不同：**配模型**是全局的一次性设置，**对话**是随手用的工具；挤在一起的结果是
 * 想改模型得先找到那个对话卡片、点开右上角的小按钮（老大 2026-09-15 要求拆分）。
 * 拆开之后：模型配置 + 联网检索这两件「配置」并肩放在页面最上边，下面才是真正干活的三个功能。
 *
 * 【为什么自包含、改完即存】
 * 它原先活在弹窗里，由父组件的 onClose 负责「关掉后刷新」。现在它是页面上的独立卡片，
 * 必须自己读写、自己落库 —— 保存即生效，没有「确定 / 取消」这一层。
 * 模型配置变动会影响全应用的 AI 就绪状态，所以每次落库后调一次 `onChange?.()`
 * 让上层通知「AI 辅助规划」重新读一遍活动模型（否则它手里还是旧的那份）。
 */
import { useCallback, useEffect, useState } from 'react'
import {
  Cpu, Globe, Loader2, CheckCircle2, FlaskConical,
  Pencil, Trash2,
} from 'lucide-react'
import { Button } from '@/components/common/Button'
import HelpPopover from '@/components/common/HelpPopover'
import AgentBridgeSetup from '@/components/settings/AgentBridgeSetup'
import EmbeddingIndexPanel from '@/components/settings/EmbeddingIndexPanel'
import AcpSemanticNotice from '@/components/settings/AcpSemanticNotice'
import ModelCapabilityPanel from '@/components/settings/ModelCapabilityPanel'
import { confirmDialog, showToast } from '@/components/dialogs/dialogs'
import { syncTuningWithModel } from '@/lib/tavern/settings'
import AcpSettings from './AcpSettings'
import WcpSettingsPanel from './WcpSettingsPanel'
import AIDisabledNotice from '@/components/ai/AIDisabledNotice'
import { syncWriterBudgetToModel } from '@/lib/ai/aiWriterBudget'
import {
  type AIProvider, type AITestResult, type PlatformPreset,
  LOCAL_PRESETS, ONLINE_PRESETS, LOCAL_OPENAI_PRESETS, providerFromPreset,
  listOllamaModels, listModelsFor, testProvider,
  loadProviders, saveProviders, loadActiveId, saveActiveId, typeLabel,
  TASK_ROLES, ROLE_LABEL, ROLE_HINT, DEFAULT_ROUTING, loadRouting, saveRouting, rolesOf,
  type TaskRole, type RoutingMap,
  loadAiTimeoutSec, saveAiTimeoutSec, AI_TIMEOUT_DEFAULT_SEC,
  LOCAL_MODEL_DISABLED, WEB_LOCAL_MODEL_NOTICE, WEB_LOCAL_MODEL_BADGE,
  isLocalModelBlocked, usableProviders, protocolOf, protocolSwitchPatch,
  webProtocolCorsNote, webProtocolCorsBadge,
  type WireProtocol,
} from '@/lib/ai'
import { WEB } from '@/lib/app/platform'
import {
  cancelConnectionModeSwitch, connectionModeStatus, recoverConnectionMode, switchConnectionMode,
  type ConnectionModeStatus,
} from '@/lib/agentHost/modeBridge'
import { checkContextWindow } from '@/lib/ai/modelCapacity'
import { TestResultBar } from '@/components/settings/AIConfigFields'
import { AIProviderEditForm } from '@/components/settings/AIProviderEditForm'
import { AITimeoutSection } from '@/components/settings/AITimeoutSection'

/**
 * 编辑表单 / 列表区的统一宽度：页面很宽，铺满会显得松散难读。
 *
 * 🔴 2026-10-12 主人反馈「内容全挤在左边、右侧完全空白」：原先这里只给了 `max-w-3xl`，
 *    在宽屏下（实测 section 1289px）右侧留下 **440px 死区**。
 *    现改为**列表态两栏**：左栏放「模型列表 + 添加 + 语义检索」（需要宽度的内容），
 *    右栏放「AI 用途路由 + 请求超时」（定宽表单，本来就窄）。
 *    窄屏自动回落单栏（`xl:` 断点），高度随内容自适应（不写死高度 ⇒ 配 N 个模型时自然变高）。
 *
 *    编辑表单仍用 `max-w-3xl` 单栏 —— 表单是逐项纵向走查的，拉两栏反而打断视线。
 */
const BODY = 'max-w-3xl'

/** 列表态两栏：左「列表/添加」（自适应，minmax(0,1fr) 防长模型名撑破）｜右「路由/超时」（定宽 20rem） */
/**
 * 模型配置页的两栏栅格（3.7.5 · Q-02 复核后收窄）。
 *
 * 原值 `xl:grid-cols-[minmax(0,1fr)_20rem]`：左栏 1fr 在宽屏**没有上限** ——
 * 1920 宽下左栏能到 1500px，两个「添加…模型」按钮被拉成一米长；右栏又死钉 20rem（320px），
 * 「AI 用途路由」三格下拉与超时输入被挤。现改为：左栏给 1.6 份额且右栏随屏宽在 19–27rem 之间浮动，
 * 宽屏下右栏不再是"永远 320px"，窄屏（<1280）仍回退单栏。
 */
const LIST_GRID = 'grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_minmax(19rem,23rem)] 2xl:grid-cols-[minmax(0,1.6fr)_minmax(21rem,27rem)] gap-x-6 gap-y-5 items-start'
const MODE_LABELS = { api: 'API 模式', agent: 'MCP 模式', acp: 'ACP 模式' } as const
type Mode = keyof typeof MODE_LABELS

export default function AIConfigPanel({ onChange }: { onChange?: () => void }) {
  const [connectionView, setConnectionView] = useState<Mode>('api')
  /**
   * 3.7.3 · WCP 第 4 模式：**纯本地视图态**。
   *
   * 🔴 不要改成 `switchConnectionMode('wcp')`，也不要把 'wcp' 塞进 `Mode`：
   *    WCP 不占宿主三模式（API / MCP / ACP）的互斥租约，`modeTransition.ts` 零修改。
   * 🔴 `modeStatus` 的 3 秒轮询只覆盖 `connectionView`；本 state 不受影响 ——
   *    即使宿主处于 switching / blocked，WCP 页签仍可点可用（规划 D6 / R1）。
   */
  const [wcpView, setWcpView] = useState(false)
  /** 3.4.3：模式真源来自宿主；页签只是它的显示，不再用页面 state 冒充模式。 */
  const [modeStatus, setModeStatus] = useState<ConnectionModeStatus | null>(null)
  const [switchId, setSwitchId] = useState<string | null>(null)
  const [recoverConfirmed, setRecoverConfirmed] = useState(false)
  const [recovering, setRecovering] = useState(false)

  useEffect(() => {
    let active = true
    const load = () => {
      void connectionModeStatus().then(status => { if (active) setModeStatus(status) }).catch(() => undefined)
    }
    load()
    const timer = setInterval(load, 3000)
    return () => { active = false; clearInterval(timer) }
  }, [])

  // 只在稳定状态同步页签：切换中保留用户选择的目标页，避免界面来回跳。
  // 🔴 2026-11-15：不可用（blocked）时也要落回**上次用的那个模式**的页面。
  //   典型场景 = ACP 未断开就退出应用，下次启动被遗留锁挡成 blocked：
  //   以前会静默显示 API 页，用户看不到 ACP 区与安全恢复入口，误以为模式被重置。
  //   `lastMode` 只用于落位，不代表模式可用（此时 `mode` 仍为 null，控件全部禁用）。
  useEffect(() => {
    if (modeStatus?.phase === 'stable' && modeStatus.mode) setConnectionView(modeStatus.mode)
    else if (modeStatus?.phase === 'blocked' && modeStatus.lastMode) setConnectionView(modeStatus.lastMode)
  }, [modeStatus?.phase, modeStatus?.mode, modeStatus?.lastMode])

  const requestMode = async (to: Mode) => {
    if (!modeStatus) return
    if (modeStatus.phase === 'blocked') {
      showToast(modeStatus.reason || '连接模式不可用，请先按提示安全恢复', 'error')
      return
    }
    if (modeStatus.phase === 'stable' && modeStatus.mode === to) { setConnectionView(to); return }
    if (switchId) return
    const transitionId = `ui-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    setSwitchId(transitionId)
    setConnectionView(to)
    const result = await switchConnectionMode(to, transitionId)
    setSwitchId(null)
    const next = result.status ?? await connectionModeStatus()
    setModeStatus(next)
    if (!result.ok) showToast(result.error ?? '模式切换未完成', 'error')
    else showToast(`已切换到 ${MODE_LABELS[to]}`, 'success')
  }

  const cancelSwitch = async () => {
    if (!switchId) return
    const accepted = await cancelConnectionModeSwitch(switchId)
    showToast(accepted ? '已请求取消切换' : '切换正在提交或已结束，请查看当前状态', 'info')
  }

  const recoverMode = async () => {
    if (!recoverConfirmed) {
      showToast('请先勾选「没有其他引擎实例和任务在运行」再恢复', 'error')
      return
    }
    setRecovering(true)
    try {
      const result = await recoverConnectionMode(modeStatus?.lock?.pid ?? null)
      if (!result.ok) {
        // 🔴 2026-11-15：恢复失败不能只丢一句原始报错 —— 用户会反复点同一个按钮。
        //   进程/运行标记相关的失败给「先确认没有残留 Agent 进程」，其余给「完全退出重开」。
        const msg = result.error ?? '安全恢复失败'
        const hint = /进程|运行标记|pending/i.test(msg)
          ? '　请确认没有残留的 Agent 进程后再试，或完全退出应用后重新打开。'
          : '　可完全退出应用后重新打开再试。'
        showToast(msg + hint, 'error')
        return
      }
      setModeStatus(result.status ?? await connectionModeStatus())
      setConnectionView('api')
      setRecoverConfirmed(false)
      showToast('已恢复到 API 模式；Agent 连接保持停用', 'success')
    } finally { setRecovering(false) }
  }
  const [providers, setProviders] = useState<AIProvider[]>([])
  /** 3.3.1 · P9：网页版里本机模型不可用 —— 用途下拉与嵌入选择只看这份 */
  const usable = usableProviders(providers)
  const [activeId, setActiveId] = useState<string | null>(null)
  const [editing, setEditing] = useState<AIProvider | null>(null)
  const [ollamaModels, setOllamaModels] = useState<string[]>([])
  const [openaiModels, setOpenaiModels] = useState<string[]>([])
  const [fetchingOpenAI, setFetchingOpenAI] = useState(false)
  /**
   * 模型清单的**筛选关键词**（2.9.2 · ①）。
   * 为什么需要：中转站的可用模型常有几百项，原生 select 的「键入前缀跳转」根本不够用。
   * 🔴 两处列表各一份 state —— 作者在端点与 Ollama 之间来回切时，互不干扰。
   */
  const [ollamaFilter, setOllamaFilter] = useState('')
  const [openaiFilter, setOpenaiFilter] = useState('')
  const [testing, setTesting] = useState(false)
  const [editResult, setEditResult] = useState<AITestResult | null>(null)
  const [saving, setSaving] = useState(false)
  /** 列表页：正在测试的模型 id（全局单测，避免多个大模型同时抢显存） */
  const [testingId, setTestingId] = useState<string | null>(null)
  /** 列表页：添加模型的平台选择态——none 显示两个大按钮；local/online 显示对应平台预设 */
  const [pickMode, setPickMode] = useState<'none' | 'local' | 'online'>('none')
  /** 列表页：各模型最近一次测试结果 */
  const [rowResults, setRowResults] = useState<Record<string, AITestResult>>({})
  /** AI 用途路由（2.8.0 · #014）：三格留空 = 全部跟随当前模型 */
  const [routing, setRouting] = useState<RoutingMap>({ ...DEFAULT_ROUTING })
  /** 「请求超时」（秒 · 2.9.0）：全局设置，与模型配置同层（超时是模型的属性，不随小说项目走） */
  const [timeoutSec, setTimeoutSec] = useState(AI_TIMEOUT_DEFAULT_SEC)

  const fail = (msg: string): AITestResult => ({ ok: false, latencyMs: 0, loadMs: 0, reply: '', error: msg })

  const refresh = useCallback(async () => {
    const list = await loadProviders()
    const aid = await loadActiveId()
    const rt = await loadRouting()
    setProviders(list)
    setActiveId(list.some(p => p.id === aid) ? aid : (list[0]?.id ?? null))
    setRouting(rt)
    setTimeoutSec(await loadAiTimeoutSec())
  }, [])

  useEffect(() => { refresh() }, [refresh])

  /**
   * 换过模型后，把酒馆模式的「上下文预算 + 记忆档」同步成新模型的推荐值。
   *
   * 🔴🔴 2026-10-04（2.8.0 补）：**必须 await 到落盘之后，调用方才能触发界面刷新（`onChange`）**。
   *    原先这里 fire-and-forget 地与 `onChange()` 并发：额度面板在写盘**之前**就重读了设置，
   *    读到的是**上一个模型**的基准，而推荐值已按新模型算好 —— 于是界面出现
   *    「自动填的数是上一个模型的、推荐值反而是当前模型的」这种**看着像反了**的倒挂，
   *    且「采用推荐值」按钮一直亮着（因为 base !== rec）。数值本身没错，是读写竞态。
   *
   * 为什么两条链路**串行**而不是 Promise.all：它们读写**同一份**酒馆设置
   *    （酒馆那条还会把窗口写回 `numCtx`），并发会互相覆盖；串行后正文那条也能读到同步后的状态。
   *
   * 其余安全性仍由 sync 自己保证：按**模型指纹**判定，"没换模型"时什么都不做
   *   （同模型下用户手调的值不会被改回去），异常也已吞掉；「额度跟随模型自动调整」可关闭。
   */
  const syncTavernTuning = async (): Promise<void> => {
    // 两条链路各按自己的口径算，但**只弹一条** toast —— 换一次模型连弹两条太吵（2.8.0）
    const tav = await syncTuningWithModel()
    const w = await syncWriterBudgetToModel()
    const parts: string[] = []
    if (tav.changed) parts.push('酒馆额度（上下文预算 / 记忆档 / 固定开销）')
    if (w.changed) parts.push(`正文写作基准 ${w.base} 字`)
    if (parts.length) showToast(`已按新模型套用：${parts.join('；')}`, 'success')
  }

  /**
   * 改「请求超时」：落库并**立即生效**，不需要重载。
   * 原理：AI 层的 `CHAT_TIMEOUT_MS` 是模块级 `let`，`saveAiTimeoutSec` 内部调 setter 改写它；
   * ES module 的 import 是活绑定 ⇒ `aiTasks/**` 那些调用点下一次请求就用上新值。
   */
  const changeTimeout = async (sec: number) => {
    setTimeoutSec(await saveAiTimeoutSec(sec))
  }

  const persist = async (list: AIProvider[], aid: string | null) => {
    await saveProviders(list)
    if (aid !== null) await saveActiveId(aid)
    setProviders(list)
    setActiveId(aid)
    // 🔴 先落盘、再刷新：编辑 provider 时可能改过 model / 上下文窗口（两者都在指纹里）。
    //    若先 onChange，额度面板会读到写盘前的旧基准（详见 syncTavernTuning 的注释）。
    await syncTavernTuning()
    onChange?.()
  }

  const setActive = async (id: string) => {
    await saveActiveId(id)
    setActiveId(id)
    // 🔴 先落盘、再刷新（同上）：否则额度面板显示的是上一个模型的基准
    await syncTavernTuning()
    onChange?.()
  }

  /**
   * 改某一用途的路由（2.8.0 · #014）。
   * 🔴 与「换模型」同一套时序：**先落盘、再刷新界面**，否则额度面板会读到写盘前的旧基准。
   *    「创作」用途直接决定正文写作额度的口径（见 `aiWriterBudget.currentModelAdvice`），
   *    改完顺带同步一次正文基准；审校 / 整理不参与正文额度，无需同步。
   */
  const changeRouting = async (role: TaskRole, id: string) => {
    const next: RoutingMap = { ...routing, [role]: id }
    setRouting(next)
    await saveRouting(next)
    if (role === 'create') {
      const w = await syncWriterBudgetToModel()
      if (w.changed) showToast(`正文写作基准已按「创作」模型调整为 ${w.base} 字`, 'success')
    }
    onChange?.()
  }

  /** 配置变动后旧测试结论即失效，清掉避免误导 */
  const dropResult = (id: string) => {
    setRowResults(prev => {
      if (!(id in prev)) return prev
      const next = { ...prev }
      delete next[id]
      return next
    })
  }

  const removeProvider = async (id: string) => {
    if (!await confirmDialog({ title: '删除模型配置', message: '确定删除该模型配置？', danger: true })) return
    const next = providers.filter(p => p.id !== id)
    const nextActive = activeId === id ? (next[0]?.id ?? null) : activeId
    try {
      await persist(next, nextActive)
      dropResult(id)
    } catch (e) {
      // 🔴 写盘失败不得静默（2026-10-10 六维审计 P1）
      showToast('删除模型配置失败：' + (e instanceof Error ? e.message : String(e)), 'error')
    }
  }

  /** 由平台预设开始新增一条模型配置（未保存） */
  const startAddPreset = (p: PlatformPreset) => {
    setEditResult(null)
    setEditing(providerFromPreset(p))
    setPickMode('none')
  }

  const fetchModels = async (baseUrl: string) => {
    try {
      const models = await listOllamaModels(baseUrl)
      setOllamaModels(models)
      if (models.length === 0) {
        setEditResult(fail('Ollama 已连接，但本机还没有任何模型：请先执行 ollama pull <模型名> 拉取。'))
        return
      }
      setEditResult(null)
      if (editing && !editing.model) setEditing({ ...editing, model: models[0] })
    } catch (e) {
      setEditResult(fail(e instanceof Error ? e.message : String(e)))
    }
  }

  /** 3.4.2：按线协议拉取可用模型清单（Ollama / OpenAI / Anthropic / Gemini / Responses 各自端点）。失败只报原因，不破坏手动填写。 */
  const fetchModelsForProtocol = async () => {
    if (!editing) return
    setFetchingOpenAI(true)
    try {
      const models = await listModelsFor(editing)
      setOpenaiModels(models)
      if (models.length === 0) {
        setEditResult(fail('端点已连通，但模型列表为空：请核对该接口地址是否正确，或手动填写模型名。'))
        return
      }
      setEditResult(null)
      if (!editing.model) setEditing({ ...editing, model: models[0] })
    } catch (e) {
      setEditResult(fail(e instanceof Error ? e.message : String(e)))
    } finally {
      setFetchingOpenAI(false)
    }
  }

  /** 编辑态：测试当前草稿配置（未保存也能测） */
  const runTest = async () => {
    if (!editing) return
    setTesting(true)
    setEditResult(null)
    setEditResult(await testProvider(editing))
    setTesting(false)
  }

  /** 列表态：测试某个已保存的模型配置 */
  const runRowTest = async (p: AIProvider) => {
    setTestingId(p.id)
    dropResult(p.id)
    const r = await testProvider(p)
    setRowResults(prev => ({ ...prev, [p.id]: r }))
    setTestingId(null)
  }

  const saveEdit = async () => {
    if (!editing) return
    if (!editing.name.trim()) { setEditResult(fail('请填写显示名称。')); return }
    if (!editing.model.trim()) { setEditResult(fail('请选择 / 填写模型名称。')); return }
    // 🔴 上下文窗口**必填**（2026-10-04）：额度、记忆档、酒馆窗口全按它推算，
    //    没有它整个预算体系就只能瞎猜。校验与提示文案统一走 modelCapacity（单一真源）。
    const winCheck = checkContextWindow(editing.contextWindow)
    if (!winCheck.ok) { setEditResult(fail(winCheck.error ?? '请填写上下文窗口（tokens）。')); return }
    setSaving(true)
    const exists = providers.some(p => p.id === editing.id)
    const next = exists ? providers.map(p => p.id === editing.id ? editing : p) : [...providers, editing]
    const nextActive = activeId ?? (!exists ? editing.id : activeId)
    try {
      await persist(next, nextActive)
      dropResult(editing.id)
      setEditing(null)
      setEditResult(null)
    } catch (e) {
      // 🔴 写盘失败必须复位 saving，否则保存键永久 disabled（2026-10-10 六维审计 P1）
      setEditResult(fail(e instanceof Error ? e.message : String(e)))
    } finally {
      setSaving(false)
    }
  }

  /**
   * 3.4.2 · 手动切换**线协议**（自定义端点也能声明）。
   *
   * 🔴 为什么要有这个入口：预设里已带协议，但「自定义」只能填 baseUrl ——
   *    想接自建 Anthropic 兼容网关、远程 Ollama、或官方原生端点时必须能显式选协议，
   *    否则只能继承上一个预设的协议（静默错配：地址是 A 家、协议还是 B 家）。
   *
   * 切换后清空两边的模型清单与上次测试结果 —— 它们属于**上一个端点**，留着会误导。
   */
  const applyProtocolSwitch = (next: WireProtocol) => {
    setEditing(prev => (prev ? { ...prev, ...protocolSwitchPatch(next, prev) } : prev))
    setOllamaModels([])
    setOpenaiModels([])
    setEditResult(null)
  }

  /** 编辑态（openai 类型）平台预设下拉：本地 / 联网各自只列本组 */
  const presetList =
    editing && protocolOf(editing) !== 'ollama'
      ? editing.local
        ? [...LOCAL_OPENAI_PRESETS, { label: '自定义', baseUrl: '' }]
        : ONLINE_PRESETS
      : LOCAL_PRESETS

  const configurationPanel = (
    <section className="rounded-lg border border-ink-700 bg-ink-850/30">
      <div className="shrink-0 px-4 py-3 border-b border-ink-700">
        <div className="flex items-center gap-1.5">
          <h2 className="text-14 font-semibold text-ink-100">{wcpView ? 'WCP 模式 · 网页资料包' : connectionView === 'agent' ? 'Agent 连接' : connectionView === 'acp' ? 'ACP 连接' : '模型配置'}</h2>
          <HelpPopover title="模型配置怎么用" width="24rem" size={14}>
            <p>全应用共用这一份模型配置 —— AI 辅助规划、逐章连写（创意写作）、取名、校对、设定补全都按这里选中的「当前」模型走；下方「AI 用途路由」还能给创作 / 审校 / 整理三类任务分别指定模型，留空即跟随当前模型；酒馆模式默认也跟随它，但可在酒馆「控制面板」里单独指定（含「整理记忆用的模型」）。桌面安装版切到 ACP 模式后，这些入口改由「ACP 连接」里的 Agent 处理，本节配置不参与。</p>
            <p className="mt-1.5">两类平台：</p>
            <ul className="list-disc pl-4 space-y-1">
              <li><b>本地模型</b>：Ollama / LM Studio 等，跑在你自己机器（或局域网内你自己的机器）上，一般免密钥、不需要联网；请求只发给这个地址，不经过任何第三方。</li>
              <li><b>联网模型</b>：硅基流动 / DeepSeek / 通义 / 智谱 等，需要 API 密钥，只有填了才发出请求。</li>
            </ul>
            <p className="mt-1.5">
              每行都有「测试」：会真实发起一次最小对话，确认这个配置能不能用（本地大模型首次调用要加载进显存，
              等几十秒是正常的）。密钥只存在本机数据文件里、不随云盘同步；发起请求时会随该请求发给对应的模型服务商。
            </p>
            <p className="mt-1.5">
              手动写作、填写设定和整理大纲无需配置模型。
            </p>
            <p className="mt-1.5">
              切到 <b>MCP 模式</b>或 <b>ACP 模式</b>后，引擎配置的 API 请求会暂停（含模型测试、嵌入、模型清单和联网检索）；
              切回 <b>API 模式</b>即恢复。切换不会改动模型配置与密钥。
            </p>
            <p className="mt-1.5">
              每条配置都要填「上下文窗口（tokens）」—— 酒馆的上下文预算、记忆档、正文写作额度都按它推算。
              <b>1K = 1024 tokens</b>：模型标称 128K 就填 131072、96K 填 98304。
              填错的后果不是报错，而是所有推荐值一起偏大或偏小，所以这一栏不让留空。
            </p>
          </HelpPopover>
        </div>
        {connectionView === 'api' && <p className="mt-0.5 text-11 text-ink-500 leading-relaxed">
          「当前」模型是 API 模式的默认模型，按用途指定的模型优先。新增或编辑模型时请在表单中保存。
          每条配置必填「上下文窗口（tokens）」（1K = 1024）—— 额度与记忆档都按它推算。
        </p>}
      </div>

      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 pt-3">
        <span className="text-11 text-ink-500">运行模式</span>
        <div role="radiogroup" aria-label="运行模式" className="inline-flex items-center gap-1.5">
          {(modeStatus?.supportedModes ?? (WEB ? ['api'] : ['api', 'agent']) as Mode[]).map(mode =>
          <Button
            key={mode}
            variant="toggle"
            size="sm"
            selected={!wcpView && connectionView === mode}
            role="radio"
            aria-checked={!wcpView && connectionView === mode}
            onClick={() => { setWcpView(false); void requestMode(mode) }}
            disabled={!!switchId || modeStatus?.phase !== 'stable'}
            data-connection-mode-tab={mode}
          >{MODE_LABELS[mode]}</Button>)}
          {/* 3.7.3 · WCP 第 4 模式：独立本地视图态 —— 不调 switchConnectionMode，
              不受 modeStatus 轮询 / blocked 锁影响；toggle 令牌与其余模式 100% 一致。 */}
          <Button
            variant="toggle"
            size="sm"
            selected={wcpView}
            role="radio"
            aria-checked={wcpView}
            onClick={() => setWcpView(true)}
            data-connection-mode-tab="wcp"
          >WCP 模式</Button>
        </div>
        {modeStatus && <span className={`ml-auto inline-flex items-center gap-1.5 text-11 ${modeStatus.phase === 'stable' ? 'text-ink-500' : 'text-amber'}`}>
          <span className={`h-1.5 w-1.5 rounded-full ${modeStatus.phase === 'switching' ? 'bg-amber animate-pulse' : modeStatus.phase === 'blocked' ? 'bg-amber' : 'bg-emerald-400'}`} />
          {modeStatus.phase === 'switching' ? '切换中' : modeStatus.phase === 'blocked' ? '不可用' : '已生效'}
        </span>}
      </div>
      {!wcpView && !(connectionView === 'acp' && modeStatus?.phase === 'stable' && modeStatus.mode === 'acp') && <div className="px-4 pt-2.5" data-connection-mode-state={modeStatus?.phase ?? 'loading'}>
        {modeStatus === null ? <p className="text-11 text-ink-500">正在读取连接模式…</p> : modeStatus.phase === 'switching' ? (
          <div className="rounded-lg border border-amber/30 bg-amber/[0.07] px-3 py-2.5">
            <p className="flex items-center gap-2 text-12 text-amber">
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-amber" />
              正在切换到 {MODE_LABELS[connectionView]}
            </p>
            <p className="mt-1 text-11 text-ink-400 leading-relaxed">等待在途任务结束（API {modeStatus.active.api}、MCP {modeStatus.active.agent}{modeStatus.supportedModes?.includes('acp') ? `、ACP ${modeStatus.active.acp}` : ''}）。</p>
            <Button size="sm" variant="secondary" className="mt-2" onClick={() => void cancelSwitch()} disabled={!switchId}>取消等待</Button>
          </div>
        ) : modeStatus.phase === 'blocked' ? (
          <div className="rounded-lg border border-amber/30 bg-amber/[0.07] px-3 py-2.5 text-11 leading-relaxed">
            <p className="text-12 font-medium text-amber">连接模式不可用：{modeStatus.reason || '状态未确认'}</p>
            {modeStatus.lock && <p className="mt-1 text-ink-400">检测到宿主锁：PID {modeStatus.lock.pid ?? '未知（记录损坏）'}{modeStatus.lock.alive === true ? '（进程仍在运行）' : modeStatus.lock.alive === false ? '（进程已退出）' : ''}</p>}
            {modeStatus.canRecover ? <>
              <p className="mt-1 text-ink-400">安全恢复会释放遗留锁、停用未确认的 Agent 连接、把不可信模式记录留档，并固定回到 API 模式；不会删除作品数据或 Agent 请求账本。</p>
              <label className="mt-2 flex items-center gap-2 text-ink-300">
                <input type="checkbox" checked={recoverConfirmed} onChange={e => setRecoverConfirmed(e.target.checked)} />
                我已确认没有其他引擎实例和未结束的任务在运行
              </label>
              <Button size="sm" variant="secondary" className="mt-2" onClick={() => void recoverMode()} disabled={recovering || !recoverConfirmed}>
                {recovering ? '恢复中…' : '安全恢复到 API 模式'}
              </Button>
            </> : <p className="mt-1 text-ink-500">当前环境没有可恢复的本机模式服务。</p>}
          </div>
        ) : (
          <div className="rounded-lg border border-ink-700 yfe-surface-3 px-3 py-2.5" data-connection-mode={modeStatus.mode ?? undefined}>
            <p className="flex items-center gap-2 text-12 text-ink-100">
              <span className={`h-1.5 w-1.5 rounded-full ${modeStatus.mode === 'agent' ? 'bg-amber' : 'bg-emerald-400'}`} />
              {modeStatus.mode && MODE_LABELS[modeStatus.mode]}
            </p>
            <p className="mt-1 text-11 text-ink-400 leading-relaxed">
              {modeStatus.mode === 'agent' ? '仅允许已授权的 MCP 工具调用。'
                : modeStatus.mode === 'acp' ? '写作请求由所选 ACP Agent 处理。'
                  : '允许引擎内置模型的 API 请求。'}
            </p>
          </div>
        )}
      </div>}
      {wcpView ? <div className="p-4">
        <WcpSettingsPanel
          backendMode={modeStatus?.mode ?? null}
          backendPhase={modeStatus?.phase ?? 'loading'}
        />
      </div> : connectionView === 'agent' ? <div className="p-4">
        {WEB ? <p className="text-11 text-ink-500">网页版不能使用本机 Agent 桥。</p> : <AgentBridgeSetup />}
      </div> : connectionView === 'acp' ? <div className="p-4 space-y-3">
        <AcpSettings
          showActiveMode={modeStatus?.phase === 'stable' && modeStatus.mode === 'acp'}
          disabled={modeStatus?.phase !== 'stable' || modeStatus.mode !== 'acp' || !!switchId}
        />
        {/* 🔴 3.5.5：ACP 模式下「模型配置」整块（含语义检索面板）不渲染，
            所以降级提示必须单独挂在这里 —— 否则它只存在于一个用户永远看不到的位置。 */}
        <AcpSemanticNotice />
      </div> : <div className="p-4">
        {/* 🔴 列表态**不套 BODY**：`max-w-3xl`(≈768px) 会把两栏一起卡在左半边，
            右侧仍是死区（实测两栏总宽只有 794px，section 有 1289px）。
            编辑态是逐项纵向表单，才需要收窄到易读行宽。 */}
        <div className={editing === null ? '' : BODY}>
          {editing === null ? (
            /* 列表态两栏：xs–lg 单栏堆叠，xl+ 左「列表/添加/语义检索」右「路由/超时」。
               高度不写死 ⇒ 配置 N 个模型时左栏自然变长（自适应要求）。 */
            <div className={LIST_GRID}>
              {/* 🔴 3.3.1 · P9：网页版统一禁用本机模型。说明放在列表最上方：
                  作者可能带着从桌面版同步来的本机配置进来，先告诉他「为什么这些不能用」。 */}
              {providers.some(p => isLocalModelBlocked(p)) && (
                <div data-local-model-notice className="xl:col-span-2 mb-3 rounded-lg border border-amber/30 bg-amber/10 px-3 py-2 text-11 text-amber/90 leading-relaxed">
                  {WEB_LOCAL_MODEL_NOTICE}
                </div>
              )}
              {/* ---- 左栏：模型列表 + 添加 + 语义检索（需宽度的内容）---- */}
              <div>
                {providers.length === 0 ? (
                  <div className="text-12 text-ink-500 mb-3">还没有任何模型，先添加一个：</div>
                ) : (
                  <p className="text-11 text-ink-500 mb-2.5 leading-relaxed">
                    配置好模型后点该行「测试」，会真实发起一次最小对话来验证是否能正常调用。
                    <span className="text-ink-600">本地大参数模型首次调用需加载进显存，可能等待数十秒，属正常现象。</span>
                  </p>
                )}
                <div className="space-y-2 mb-4">
                  {providers.map(p => (
                    <div key={p.id} className="rounded-lg bg-ink-800 border border-ink-700">
                      <div className="flex items-center gap-2 px-3 py-2">
                        <span className={`shrink-0 px-1.5 py-0.5 rounded text-10 ${protocolOf(p) === 'ollama' || p.local ? 'bg-success/15 text-success' : 'bg-info/15 text-info'}`}>
                          {typeLabel(p)}
                        </span>
                        {/* 🔴 3.3.1 · P9：网页版里这条配置不会被任何功能使用（判据在 aiCore/localModelAccess） */}
                        {isLocalModelBlocked(p) && (
                          <span className="shrink-0 px-1.5 py-0.5 rounded text-10 bg-amber/15 text-amber"
                            title={WEB_LOCAL_MODEL_NOTICE}>
                            {WEB_LOCAL_MODEL_BADGE}
                          </span>
                        )}
                        {/* 3.4.2 · D-3：网页形态下该协议没拿到 CORS 通过结论 ⇒ 行上也要看得见，
                            不能只在编辑表单里说（列表才是作者一眼扫过的地方）。被 P9 禁掉的配置不重复标。 */}
                        {!isLocalModelBlocked(p) && webProtocolCorsBadge(protocolOf(p)) && (
                          <span className="shrink-0 px-1.5 py-0.5 rounded text-10 bg-amber/15 text-amber"
                            title={webProtocolCorsNote(WEB, protocolOf(p))}>
                            {webProtocolCorsBadge(protocolOf(p))}
                          </span>
                        )}
                        <div className="min-w-0 flex-1">
                          <div className="text-12 text-ink-100 truncate">{p.name}</div>
                          <div className="text-11 text-ink-500 font-mono truncate">{p.model || '（未设置模型）'}</div>
                        </div>
                        {/* 用途徽标（2.8.0 · #014）：一眼看出这条配置被哪些用途指定了 */}
                        {rolesOf(routing, p.id).map(r => (
                          <span
                            key={r}
                            className="shrink-0 px-1.5 py-0.5 rounded text-10 bg-info/15 text-info"
                            title={`被「${ROLE_LABEL[r]}」用途指定 —— ${ROLE_HINT[r]}`}
                          >
                            {ROLE_LABEL[r]}
                          </span>
                        ))}
                        {!checkContextWindow(p.contextWindow).ok && (
                          <span
                            className="shrink-0 px-1.5 py-0.5 rounded text-10 bg-amber/15 text-amber"
                            title="这条配置还没填「上下文窗口」—— 额度与记忆档会按保守值估算。点右侧铅笔补填（1K = 1024 tokens）。"
                          >
                            未填窗口
                          </span>
                        )}
                        {activeId === p.id ? (
                          <span className="shrink-0 flex items-center gap-1 text-11 text-success"><CheckCircle2 size={12} /> 当前</span>
                        ) : (
                          <Button variant="bare" onClick={() => setActive(p.id)}
                            disabled={isLocalModelBlocked(p)}
                            title={isLocalModelBlocked(p) ? WEB_LOCAL_MODEL_NOTICE : '把它设为全应用当前使用的模型'}
                            className="shrink-0 text-11 px-2 py-1 rounded bg-ink-700 text-ink-200 hover:bg-ink-600 disabled:opacity-40 disabled:cursor-not-allowed">设为当前</Button>
                        )}
                        <Button variant="bare"
                          onClick={() => runRowTest(p)}
                          disabled={testingId !== null || isLocalModelBlocked(p)}
                          title={isLocalModelBlocked(p) ? WEB_LOCAL_MODEL_NOTICE
                            : testingId !== null ? '有测试正在进行中，请稍候' : '发起一次最小对话，验证该模型能否正常调用'}
                          className="shrink-0 flex items-center gap-1 text-11 px-2 py-1 rounded bg-ink-700 text-ink-200 hover:bg-ink-600 disabled:opacity-40 disabled:cursor-not-allowed"
                        >
                          {testingId === p.id ? <Loader2 size={11} className="animate-spin" /> : <FlaskConical size={11} />}
                          {testingId === p.id ? '测试中…' : '测试'}
                        </Button>
                        <Button variant="bare" iconOnly size="xs" onClick={() => { setEditResult(null); setEditing(p) }} title="编辑" className="shrink-0 text-ink-500 hover:text-amber"><Pencil size={12} /></Button>
                        {/* 🔴 2026-09-22 六维审计 P2：原来没传 size ⇒ `icon-danger` 走 ICON_SIZE.sm = h-8(32px)，
                            与同排的编辑键（`iconOnly size="xs"` = h-6/24px）**差 8px**，违反「同排同 size」。
                            补 `iconOnly size="xs"` 对齐；顺带去掉 `p-1`（ICON_SIZE 已定宽高，再加 padding 只会挤压图标）。 */}
                        {/* 🔴 2026-09-22 六维审计 P2：原来没传 size ⇒ `icon-danger` 走 ICON_SIZE.sm = h-8(32px)，
                            与同排的编辑键（`iconOnly size="xs"` = h-6/24px）**差 8px**，违反「同排同 size」。
                            补 `iconOnly size="xs"` 对齐；顺带去掉 `p-1`（ICON_SIZE 已定宽高，再加 padding 只会挤压图标）。 */}
                        <Button variant="icon-danger" iconOnly size="xs" onClick={() => removeProvider(p.id)} title="删除" className="shrink-0"><Trash2 size={12} /></Button>
                      </div>
                      {testingId === p.id && (
                        <div className="px-3 pb-2 text-11 text-ink-400 flex items-center gap-1.5">
                          <Loader2 size={11} className="animate-spin text-amber" /> 正在调用「{p.model}」，本地大模型可能需要数十秒…
                        </div>
                      )}
                      {testingId !== p.id && rowResults[p.id] && (
                        <div className="px-3 pb-2"><TestResultBar r={rowResults[p.id]} /></div>
                      )}
                    </div>
                  ))}
                </div>
                <div className="flex gap-2">
                  <Button variant="bare" onClick={() => setPickMode('local')}
                    disabled={LOCAL_MODEL_DISABLED}
                    aria-describedby={LOCAL_MODEL_DISABLED ? 'local-model-blocked' : undefined}
                    className="flex-1 flex items-center justify-center gap-1.5 px-3 py-2 bg-success/10 text-success border border-success/25 rounded-lg text-12 hover:bg-success/20 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                    title={LOCAL_MODEL_DISABLED ? WEB_LOCAL_MODEL_NOTICE : 'Ollama 与本地 OpenAI 兼容服务（LM Studio / LocalAI 等），跑在本机，一般免密钥、免联网'}>
                    <Cpu size={13} /> 添加本地模型
                  </Button>
                  <Button variant="bare" onClick={() => setPickMode('online')} className="flex-1 flex items-center justify-center gap-1.5 px-3 py-2 bg-info/10 text-info border border-info/25 rounded-lg text-12 hover:bg-info/20 transition-colors" title="联网平台（硅基流动 / DeepSeek / 通义 / 智谱 等），需填 API 密钥">
                    <Globe size={13} /> 添加联网模型
                  </Button>
                </div>
                <ModelCapabilityPanel providers={providers} activeId={activeId} />
                {LOCAL_MODEL_DISABLED && (
                  <p id="local-model-blocked" className="mt-2 text-11 text-amber/90 leading-relaxed" data-local-model-blocked>
                    {WEB_LOCAL_MODEL_NOTICE}
                  </p>
                )}
                {pickMode !== 'none' && (
                  <div className="mt-3 rounded-lg border border-ink-700 bg-ink-800/40 p-3">
                    <div className="flex items-center gap-2 mb-2.5">
                      <span className="text-12 font-medium text-ink-200">
                        {pickMode === 'local' ? '选择本地平台' : '选择联网平台'}
                      </span>
                      <Button variant="secondary" size="sm" onClick={() => setPickMode('none')} className="ml-auto">返回</Button>
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      {(pickMode === 'local' ? LOCAL_PRESETS : ONLINE_PRESETS).map(p => (
                        <Button variant="secondary" key={p.label} onClick={() => startAddPreset(p)} className="flex items-center gap-1.5 px-3 py-2 rounded-lg border-ink-700 hover:text-success hover:border-success/40 transition-colors text-left">
                          {pickMode === 'local'
                            ? <Cpu size={12} className="text-success shrink-0" />
                            : <Globe size={12} className="text-info shrink-0" />}
                          <span className="truncate">{p.label}</span>
                        </Button>
                      ))}
                    </div>
                    <p className="text-11 text-ink-500 mt-2 leading-relaxed">
                      {pickMode === 'local'
                        ? '本地平台运行在本机 / 局域网，一般免密钥、无需联网；Ollama 需先「ollama pull」拉取模型。'
                        : '联网平台需要 API 密钥，按预设填好接口地址后填入密钥与模型名即可。'}
                    </p>
                  </div>
                )}

                {/* 语义检索（2.8.0 · 台账 #013）：嵌入模型 + 向量索引状态。
                    与「AI 用途路由」同属**模型能力的分配** —— 走同一份 providers，
                    只是换个用途（向量化而非对话）；故并列放在「模型配置」块内，不另开页签。
                    左栏收尾（宽度需求大，跟列表同栏）。 */}
                <EmbeddingIndexPanel providers={usable} />
            </div>

            {/* ---- 右栏：定宽分配表单（用途路由 / 请求超时）---- */}
            <div>
              {/* AI 用途路由（2.8.0 · #014）：三类任务各指定模型，留空 = 跟随当前模型。
                  刻意放在模型列表旁边 —— 它是「模型配置」的延伸（同一份 providers 的分配），
                  不另开页签（新增页签要四处同步，得不偿失）。
                  🔴 2026-10-12 移到右栏：三格下拉本就窄，放左栏会与 440px 死区一起显空。 */}
              {/* 右栏首块不加上边框：单栏堆叠时它上方是左栏尾（语义检索已有上边框），
                  双线叠在一起会显得脏；两栏并列时更需要「并列声明」而非「延续」的视觉。 */}
              <div>
                <div className="flex items-center gap-1.5 mb-1">
                  <h3 className="text-12 font-semibold text-ink-200">AI 用途路由</h3>
                  <HelpPopover title="AI 用途路由怎么用" width="23rem" size={13}>
                    <p>给不同用途的 AI 任务分别指定模型：<b>创作</b>写好正文、<b>审校</b>材料读得多、<b>整理</b>调用最频繁。</p>
                    <p className="mt-1.5">三格全部留空 ⇒ 所有功能都跟随上面的「当前模型」，与你从没设过它时完全一样。</p>
                    <p className="mt-1.5">指定的模型被删除、或没填全配置 ⇒ 自动回落到当前模型，不会报错。</p>
                    <p className="mt-1.5">典型用法：正文用质量最好的模型，「整理」指向一个便宜 / 快的模型，几十次整理调用就不必都占用主力模型。</p>
                  </HelpPopover>
                </div>
                <p className="text-11 text-ink-500 mb-2.5 leading-relaxed">
                  留空即跟随当前模型。悬停每一项可看它在管哪些功能。
                </p>
                <div className="space-y-2">
                  {TASK_ROLES.map(role => {
                    // 指向已删除 / 被本形态禁用的模型时，按「跟随当前模型」显示 —— 与真实解析一致（回落）
                    const val = usable.some(p => p.id === routing[role]) ? routing[role] : ''
                    return (
                      <div key={role} className="flex items-center gap-2">
                        <span className="w-14 shrink-0 text-12 text-ink-300">{ROLE_LABEL[role]}</span>
                        <select
                          className="min-w-0 flex-1 bg-ink-800 border border-ink-700 rounded-lg text-ink-100 text-12 px-3 py-1.5 outline-none focus:border-amber/40"
                          value={val}
                          onChange={e => void changeRouting(role, e.target.value)}
                          title={ROLE_HINT[role]}
                        >
                          <option value="">（跟随当前模型）</option>
                          {usable.map(p => (
                            <option key={p.id} value={p.id}>{p.name} · {p.model || '未设模型'}</option>
                          ))}
                        </select>
                      </div>
                    )
                  })}
                </div>
              </div>

              <AITimeoutSection timeoutSec={timeoutSec} changeTimeout={changeTimeout} />

            </div>
            </div>
          ) : (
            <AIProviderEditForm
              editing={editing}
              setEditing={setEditing}
              applyProtocolSwitch={applyProtocolSwitch}
              ollamaModels={ollamaModels}
              ollamaFilter={ollamaFilter}
              setOllamaFilter={setOllamaFilter}
              fetchModels={fetchModels}
              presetList={presetList}
              fetchingOpenAI={fetchingOpenAI}
              fetchModelsForProtocol={fetchModelsForProtocol}
              openaiModels={openaiModels}
              openaiFilter={openaiFilter}
              setOpenaiFilter={setOpenaiFilter}
              testing={testing}
              editResult={editResult}
              saving={saving}
              saveEdit={saveEdit}
              runTest={runTest}
              onCancel={() => { setEditing(null); setEditResult(null); setPickMode('none') }}
            />
          )}
        </div>
      </div>}
    </section>
  )
  const showApiNotice = !wcpView && (WEB || (!switchId && !recovering && modeStatus?.phase === 'stable' && modeStatus.mode === 'api'))
  return (
    <>
      <AIDisabledNotice apiMode={showApiNotice} />
      {configurationPanel}
    </>
  )
}
