/**
 * 「一键拆书」页签面板。
 *
 * 流水线：贴/导入原文 → 开始拆解（切分 → **写入正文** → 逐块抽取 → 整理草稿 →
 * 汇总全书设定 → 整理关系，可中止）→ 审阅草稿并勾选写入。
 *
 * 写库边界：**原文结构会写进正文编辑**（卷/章，可用下方开关关掉）；
 * **设定草稿不自动落库**，仍由用户在这一步勾选后写入。
 *
 * 🔴 2.6.3 · 跨页签任务存活：**任务本体跑在 `lib/aiTaskCenter` 的模块级 store 里**，
 *    本组件只是「提交 + 订阅 + 展示」的壳。
 *    原先运行态（running / progress / bundle / resume / summaries / persistInfo）全在本组件
 *    `useState` 里，而 `App.tsx` 是「切页签即卸载组件」——切去别的页签整理设定，
 *    拆书的结果就写进了已卸载组件的 setState，白烧一次额度还拿不到东西。
 *    现在切页签不影响任务，回到本页结果与断点原样都在。
 */
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import AIDataSourceNote from '@/components/ai/AIDataSourceNote'
import { Button } from '@/components/common/Button'
import DraftReviewPanel from '@/components/editor/DraftReviewPanel'
import HelpPopover from '@/components/common/HelpPopover'
import { PAGE_DESCRIPTION_CLASS, PAGE_HEADER_BLOCK_CLASS, PAGE_TITLE_CLASS } from '@/components/common/PageHeader'
import NewProjectAdvice from '@/components/app/NewProjectAdvice'
import BookBreakInputSections from '@/components/bookbreak/BookBreakInputSections'
import BookBreakRunBar from '@/components/bookbreak/BookBreakRunBar'
import { confirmDialog, showToast } from '@/components/dialogs/dialogs'
import { loadActiveId, loadProviders, type AIProvider } from '@/lib/ai'
import { adviseImport, type ImportAdvice } from '@/lib/bookbreak/recommend'
import BookAnalysisDialog from '@/components/bookbreak/BookAnalysisDialog'
import { runBookBreak, initialBookBreakResume, bookBreakResumeIssue, bookBreakResumeOwnerCurrent, bookBreakExtractIdentity, type BookBreakResume, type BookBreakFailedUnit, type BookBreakUnitSummary } from '@/lib/bookbreak/run'
import { runComputeTask } from '@/lib/workers/computeBridge'
import { discardBookBreakTask, modelTagOf, previewBookBreakTask, type BookBreakTaskPreview } from '@/lib/bookbreak/taskStore'
import { candidateApplyContext } from '@/lib/ai/candidateContext'
import { getStorageContextEpoch, subscribeStorageContext } from '@/lib/storage/contextEpoch'
import { readStringPref, writeStringPref, usePersistedBool } from '@/lib/settings/uiPrefs'
import type { RelationTabOutcome } from '@/lib/bookbreak/relations'
import {
  DEFAULT_RELATION_LIMITS, getRelationLimits,
  resetRelationLimits, saveRelationLimits, type RelationMaterialLimits,
} from '@/lib/bookbreak/relationMaterial'
import type { SplitResult } from '@/lib/bookbreak/split'
import { planVolumes } from '@/lib/bookbreak/persist'
import type { PersistResult } from '@/lib/bookbreak/persist'
import { isDocxFileName, isLegacyDocFileName, readDocxText } from '@/lib/storage/docxImport'
import WorkflowTimeline from '@/components/tools/WorkflowTimeline'
import type { DraftBundle, DraftRow, FlowProgress } from '@/lib/flow/types'
import { adviseCapacity, type CapacityAdvice } from '@/lib/ai/modelCapacity'
import { getTavernSettings } from '@/lib/tavern/settings'
import { useAIReady } from '@/lib/ai/useAIReady'
import { useAcpWriting } from '@/lib/agentHost/useAcpWriting'
import { acpGateMessage, acpGatedText } from '@/lib/agentHost/acpGate'
import { longTaskReuseKey } from '@/lib/agentHost/acpRegistry'
import { dismissTask, markTaskSeen, startTask, useAiTask } from '@/lib/ai/aiTaskCenter'

const MAX_FILE_BYTES = 20 * 1024 * 1024

/** 本页签在任务中心里的身份（`ownerTab` 需与 `TABS` 里的页签 id 一致，指示器靠它跳回来） */
const OWNER_TAB = 'bookbreak'
const TASK_KIND = 'bookbreak'

/**
 * 拆书任务的**结果载荷**（只在内存里）。
 *
 * ⚠️ 这里装的是"跑完之后界面要显示的东西"——它是**任务产物**，不是输入参数；
 *    输入参数（原文 / 开关 / 材料上限）由发起时的闭包捕获，跑的过程中不再读组件状态
 *    （组件很可能已经卸载了）。
 */
interface BookBreakTaskResult {
  split: SplitResult
  /** 抽取批次（只用到条数统计，不深依赖其形状） */
  batches: { entities: unknown[] }[]
  failedUnits: BookBreakFailedUnit[]
  bundle: DraftBundle
  formRows: DraftRow[]
  relationRows: DraftRow[]
  relationTabs: RelationTabOutcome[]
  relationMaterialChars: number
  persist: PersistResult | null
  /** 各阶段的产物摘要（`FlowProgress.stages[].detail` 会被下一阶段覆盖，产物摘要得自己留） */
  summaries: Record<string, string>
  /** 完成时的一句话交代（提示文案，含"请审阅后写入"这类下一步指引） */
  doneText: string
  doneKind: 'success' | 'info'
  /** 中止时的一句话交代（如"已写入的正文卷章保留在正文编辑里"） */
  abortText: string
  /** 3.3.3 · P1：本次单元台账账目（复用/重跑/过期/成功数）；`attached=false` 表示本次进度不落盘 */
  unitSummary: BookBreakUnitSummary
}

const fmtNum = (n: number) => n.toLocaleString('zh-CN')

/** 稳定的空值常量：无结果时复用同一引用，避免下游 useMemo / 依赖数组每帧白跑 */
const EMPTY_ROWS: DraftRow[] = []
const EMPTY_TABS: RelationTabOutcome[] = []
const EMPTY_SUMMARIES: Record<string, string> = {}

export default function BookBreakPanel() {
  useSyncExternalStore(subscribeStorageContext, getStorageContextEpoch)
  return <BookBreakWorkspace key={candidateApplyContext()} />
}

function BookBreakWorkspace() {
  // 🔴 未配置模型且没有 ACP 连接时**预先禁用**「开始抽取」（2026-09-20 六维审计 F1，3.5.6 补 ACP）。
  //    判据与真实调用一致：拆书链路（章节识别 / 逐章抽取 / 设定汇总 / 关系整理）
  //    要么走 API 模型，要么走 ACP 通道。选文件 / 预览分章是纯本地步骤，仍照常可用。
  const { ready: aiReady } = useAIReady()
  // 3.5.6：ACP 就绪时整条拆书链路（章节识别 / 逐章抽取 / 设定汇总 / 关系整理）走 Agent，
  // 不再要求 API 模型；未就绪仍走 API 路径。整本只确认一次。
  const acpWriting = useAcpWriting()
  const writingReady = aiReady || !!acpWriting?.ready
  // 订阅任务中心（切页签重挂载后，任务与结果原样还在 —— 本组件不持有运行态）
  const taskSnapshot = useAiTask<BookBreakTaskResult, FlowProgress>(OWNER_TAB, TASK_KIND)
  const taskCheckpoint = (taskSnapshot?.resume ?? null) as BookBreakResume | null
  const ownerChanged = !!taskCheckpoint && !bookBreakResumeOwnerCurrent(taskCheckpoint)
  const task = ownerChanged ? null : taskSnapshot
  const running = task?.status === 'running'
  const progress = task?.progress ?? null
  const bundle = task?.result?.bundle ?? null
  const formRows = task?.result?.formRows ?? EMPTY_ROWS
  const relationRows = task?.result?.relationRows ?? EMPTY_ROWS
  const relationTabs = task?.result?.relationTabs ?? EMPTY_TABS
  const relationChars = task?.result?.relationMaterialChars ?? 0
  const persistInfo = task?.result?.persist ?? null
  const summaries = task?.result?.summaries ?? EMPTY_SUMMARIES
  /** 中断后拿到的续跑断点（沿用原语义：显示「继续抽取」按钮） */
  const resume = task?.status === 'done' ? null : (task?.resume ?? null) as BookBreakResume | null
  /**
   * 3.3.3 · P1：本机拆书记录的**只读预览**（历史进度）。
   * 🔴 只在界面显示"本机留有进度"，不 claim、不写任何东西；点「继续抽取」时才真正接管。
   */
  const [ledger, setLedger] = useState<BookBreakTaskPreview | null>(null)
  /** 只记「服务商名/模型名」，写进任务头供事后核对（不含端点与密钥） */
  const [activeModel, setActiveModel] = useState('')
  /**
   * 3.3.3 · P1：台账口径的剩余与失败数。
   * 🔴 「剩余」不含失败：失败单元默认**不自动重试**（那是另一次付费），
   *    所以主按钮的 N 只数 pending / interrupted / cancelled。
   */
  const ledgerCounts = ledger?.counts ?? null
  const ledgerRemaining = ledgerCounts ? ledgerCounts.pending + ledgerCounts.interrupted + ledgerCounts.cancelled : 0
  const ledgerFailed = ledgerCounts?.failed ?? 0
  const ledgerHasProgress = !!ledgerCounts && (ledgerCounts.succeeded > 0 || ledgerCounts.failed > 0)
  /** 失败清单优先用本次跑出来的（最新），否则用台账里留存的（重启后也能查到位置） */
  const failedUnits: BookBreakFailedUnit[] = task?.result?.failedUnits?.length
    ? task.result.failedUnits
    : (ledger?.units.filter(u => u.status === 'failed').map(u => ({
        unit: u.index + 1,
        chapterTitle: u.chapterTitle,
        ...(u.failure ? { reason: u.failure } : {}),
      })) ?? [])
  /** 丢弃本机记录：只清任务私有产物，不碰已经写进书库的正文/设定 */
  const onDiscardLedger = async () => {
    if (!ledger) return
    try {
      await discardBookBreakTask(ledger.head.id)
      setLedger(null)
      showToast('已清理本机的拆书记录（已写入书库的正文与设定不受影响）', 'success')
    } catch (e) {
      showToast(e instanceof Error ? e.message : '清理失败', 'error')
    }
  }
  // 供下面那两个 effect 用的原始量：**只依赖原始值**，不依赖 task 对象本身
  // （task 的引用每次 store 变更都会换，直接当依赖会让 effect 无谓重跑）
  const taskId = task?.id ?? ''
  const taskStatus = task?.status
  const taskUnread = task?.unread ?? false

  // 结果被看到即清「未查看」标记（指示器上的「待查看 N」据此收敛）
  useEffect(() => {
    if (taskId && taskStatus === 'done' && taskUnread) markTaskSeen(taskId)
  }, [taskId, taskStatus, taskUnread])

  const [raw, setRaw] = useState(() => task && taskCheckpoint && bookBreakResumeOwnerCurrent(taskCheckpoint) ? taskCheckpoint.sourceText ?? '' : '')
  // 3.6.0 · B：作品分析（只分析）弹窗
  const [analysisOpen, setAnalysisOpen] = useState(false)
  const [startError, setStartError] = useState('')
  const [preview, setPreview] = useState<SplitResult | null>(null)
  // 2.6.1 · R2：章节标题示例 —— 填了且本地规则认不出章节时，拆书先用 AI 按示例识别边界（run.ts 阶段 1）
  const [titleSamples, setTitleSamples] = useState(() => readStringPref('bookbreak-title-samples') ?? '')
  /** 是否把原文写进正文编辑（老大 2026-09-18 需求：切分后立刻形成卷/章框架）。默认开。 */
  const [writeToChapters, setWriteToChapters] = usePersistedBool('bookbreak-write-to-chapters', true)
  const [summarizeForms, setSummarizeForms] = usePersistedBool('bookbreak-summarize-forms', true)
  /** 末尾是否整理关系（人物关系 / 势力关系，两张表各一次调用）。默认开：关系是逐章抽取产不出来的那块。 */
  const [organizeRelations, setOrganizeRelations] = usePersistedBool('bookbreak-organize-relations', true)
  const [extractOutlines, setExtractOutlines] = usePersistedBool('bookbreak-extract-outlines', false)
  /** 「整理关系」的材料上限（持久保存；见 lib/bookbreak/relationMaterial.ts 里每项为什么） */
  const [limits, setLimits] = useState<RelationMaterialLimits>(DEFAULT_RELATION_LIMITS)
  const [showLimits, setShowLimits] = useState(false)
  const [cap, setCap] = useState<CapacityAdvice | null>(null)
  const fileRef = useRef<HTMLInputElement | null>(null)

  // 切分预览防抖：粘贴几十万字时放到 compute Worker 线程，不阻塞主线程输入
  useEffect(() => {
    let cancelled = false
    const t = setTimeout(() => {
      if (raw.trim().length < 100) {
        setPreview(null)
        return
      }
      void runComputeTask('bookbreak:previewSplit', { raw })
        .then(res => { if (!cancelled) setPreview(res) })
        .catch(() => { if (!cancelled) setPreview(null) })
    }, 350)
    return () => {
      cancelled = true
      clearTimeout(t)
    }
  }, [raw])

  /**
   * 3.3.3 · P1：按「当前原文 + 抽取配置」算任务身份，再把本机留下的拆书记录读出来。
   *
   * 🔴 为什么必须先有原文才查：台账**不存原文**（那是第二份书稿）。重启后作者要重新
   *    导入同一份原文，这里才有指纹可对 —— 对上了才显示"本机留有一份进度"。
   *    对不上（改了原文 / 换了参数）就是另一个任务，旧记录不会冒充可续跑。
   */
  useEffect(() => {
    if (!raw.trim()) { setLedger(null); return }
    let alive = true
    // 粘贴几万字时不必每敲一个键就查一次库
    const t = setTimeout(() => {
      const identity = bookBreakExtractIdentity(raw, { ...(titleSamples.trim() ? { titleSamples } : {}) })
      previewBookBreakTask(identity)
        .then(p => { if (alive) setLedger(p) })
        .catch(() => { if (alive) setLedger(null) })
    }, 400)
    return () => { alive = false; clearTimeout(t) }
  }, [raw, titleSamples, taskStatus])

  // 材料上限：从全局 meta 读（读不到就用推荐值 —— 绝不因读设置失败挡住拆书）
  useEffect(() => { getRelationLimits().then(setLimits).catch(() => {}) }, [])

  // 模型能力（只读一次）：拿它把「预计调用次数」换算成耗时与推荐导入量。
  // 🔴 推荐口径见 recommend.ts 顶部注释 —— 拆书是逐章抽，导入量不撞窗口，受限的是调用次数与耗时。
  useEffect(() => {
    void (async () => {
      try {
        const [providers, activeId, tav] = await Promise.all([
          loadProviders().catch(() => [] as AIProvider[]),
          loadActiveId().catch(() => null),
          getTavernSettings().catch(() => null),
        ])
        const p = providers.find(x => x.id === activeId) ?? null
        setCap(adviseCapacity(p, { numCtx: tav?.common.numCtx ?? 32768, contextBudget: tav?.common.contextBudget ?? 24000 }))
        // 只记「服务商名/模型名」进任务头，供事后核对；不含端点与密钥
        setActiveModel(modelTagOf(p ? { name: p.name, model: p.model } : null))
      } catch { /* 拿不到模型信息就不显示推荐，不影响拆书本身 */ }
    })()
  }, [])

  const advice: ImportAdvice | null = useMemo(
    () => (preview && cap ? adviseImport(preview, cap) : null),
    [preview, cap],
  )
  /** 开跑前预览「会建成几卷几章」——与落库走的是同一个纯函数，不会与结果不一致 */
  const plan = useMemo(
    () => (preview && writeToChapters ? planVolumes(preview) : null),
    [preview, writeToChapters],
  )

  const onFile = async (f: File) => {
    // .doc（旧二进制）要单独劝退：不然会以「不是有效 docx」这种看不出所以然的理由失败
    if (isLegacyDocFileName(f.name)) {
      showToast('.doc 是旧版格式，请在 Word 里「另存为」.docx 或 .txt 后再导入', 'error')
      return
    }
    if (f.size > MAX_FILE_BYTES) { showToast('文件超过 20MB，请先拆成若干份再导入', 'error'); return }
    try {
      if (isDocxFileName(f.name)) {
        // 🔴 .docx 是 zip 包（里面是 XHTML 式的 XML），不能当纯文本读；走手写解析（C9）
        const { text, paragraphs, skipped } = await readDocxText(await f.arrayBuffer())
        if (!text.trim()) { showToast('这个 .docx 里没抽到正文（可能整篇都在文本框或图片里）', 'error'); return }
        setRaw(text)
        showToast(
          `已导入 ${f.name}（${paragraphs.toLocaleString()} 段 / ${text.length.toLocaleString()} 字）`
          + (skipped.length ? `　未读取：${skipped.join('、')}` : ''),
          'success',
        )
        return
      }
      const text = await f.text()
      setRaw(text)
      showToast(`已导入 ${f.name}（${text.length.toLocaleString()} 字）`, 'success')
    } catch (e) {
      // 解析失败必须把原因说出来（.doc / epub / 损坏包各有各的说法，别只说「失败」）
      showToast(e instanceof Error ? e.message : '读取文件失败', 'error')
    }
  }

  /**
   * 开始 / 继续抽取 / 只重试失败。
   *
   * 🔴 输入参数在这里**快照**进闭包：任务跑在 store 里，跑的过程中组件可能已经卸载，
   *    绝不能在 `run` 里读组件 state（那时拿到的是过期 / 已卸载的值）。
   *
   * 三种入口（3.3.3 · A4）：
   * · normal 「继续抽取（只补剩余）」—— 复用已成功单元；**失败单元不自动重试**。
   * · retry  「只重试失败单元」—— 只有作者点这个按钮才会对失败单元再发请求。
   * · fresh  「从头重跑」—— 先清本任务私有产物，所有单元重新抽。
   */
  const start = (mode: 'normal' | 'retry' | 'fresh' | 'dry-run' = 'normal') => {
    if (!raw.trim()) { showToast('请先粘贴或导入原文', 'info'); return }
    const rawText = raw
    const isDryRun = mode === 'dry-run'
    const persistToChapters = isDryRun ? false : writeToChapters
    const formsOn = isDryRun ? false : summarizeForms
    const relationsOn = isDryRun ? false : organizeRelations
    const outlinesOn = isDryRun ? false : extractOutlines
    const samples = titleSamples
    const material = limits
    const fromScratch = mode === 'fresh'
    const retryOnly = mode === 'retry'
    // 有台账时以台账为准（它按单元键判定，比"已完成 N 块"精确）。
    // 台账不可用（存储故障）或本次是降级模式时，仍旧走内存断点。
    const useResume = (fromScratch || retryOnly || isDryRun || !!ledger) ? null : resume
    const settings = { persistToChapters, summarizeForms: formsOn, organizeRelations: relationsOn,
      ...(outlinesOn ? { extractOutlines: true } : {}),
      ...(samples.trim() ? { titleSamples: samples } : {}), relationMaterial: material }
    // ACP 只按「当前代次 + 接收方」快照进闭包：跑的过程中切 Agent / 停用连接，
    // 闸门会在发送前与落地后各校验一次代次，旧代次直接拒绝（与续跑判据无关）。
    const acp = acpWriting?.ready ? { generation: acpWriting.generation, name: acpWriting.name } : null
    if (useResume) {
      const issue = bookBreakResumeIssue(rawText, settings, useResume)
      if (issue) { setStartError(issue); return }
    }
    setStartError('')

    startTask<BookBreakTaskResult, FlowProgress>({
      ownerTab: OWNER_TAB,
      kind: TASK_KIND,
      title: '一键拆书',
      // 拆书产物最终会写进正文（勾了 persistToChapters 时）与设定草稿 ——
      // 与别的写这两处的任务撞上时，任务中心会轻提示一次（真并行的必然代价，见 3-1）
      writes: ['chapters', 'settings'],
      run: async ctx => {
        // 把原始输入留在任务内存，切页重挂后可继续；不会写入偏好或数据库。
        ctx.setResume(useResume ?? initialBookBreakResume(rawText, settings))
        const res = await runBookBreak(rawText, {
          signal: ctx.signal,
          onProgress: p => ctx.progress(p),
          ...settings,
          // 3.5.6：ACP 就绪时四处 AI 调用共用这一个发送器（整本只确认一次，取消沿用任务中心）
          ...(acp ? {
            acpText: acpGatedText({
              task: 'bookbreak',
              generation: acp.generation,
              title: '发送原文与抽取结果至 ACP Agent',
              message: acpGateMessage(acp.name, '本次导入的原文采样、逐章正文与抽取结果', '识别章节、抽取设定与整理关系'),
              agentName: acp.name,
              ask: confirmDialog,
              askOnce: true,
              signal: ctx.signal,
              reuseKey: longTaskReuseKey('bookbreak'),
            }),
          } : {}),
          ...(retryOnly ? { retryFailed: true } : {}),
          ...(fromScratch ? { freshStart: true } : {}),
          ...(isDryRun ? { dryRunUnits: 3 } : {}),
          ...(activeModel ? { modelTag: activeModel } : {}),
          // 续跑：把上次的断点原样传回（阶段内断点 + 已完成阶段的产物）
          ...(useResume ? { resume: useResume } : {}),
          onResume: r => ctx.setResume(r),
        })
        // `null` = 被中止（run.ts 的约定）。抛一个 AbortError，让任务中心如实记为「已中止」
        // 而不是「完成但没结果」。
        if (!res) {
          const e = new Error('已中止')
          e.name = 'AbortError'
          throw e
        }
        // 阶段产物摘要：让跑完之后也看得见每一步做了什么（否则 detail 会被下一阶段覆盖）
        const sum: Record<string, string> = {
          split: `识别到 ${res.split.chapters.length} ${res.split.mode === 'chapters' ? '章' : '块'} · ${fmtNum(res.split.stats.chars)} 字`,
          extract: res.batches.length
            ? `从 ${res.batches.length} 个批次抽到 ${res.batches.reduce((n, b) => n + b.entities.length, 0)} 条实体${res.failedUnits.length ? `；${res.failedUnits.length} 个单元未成功` : ''}`
            : res.failedUnits.length ? `${res.failedUnits.length} 个单元未成功，不能判断是否没有实体` : '没有抽到实体',
          // ⚠️ 扣掉全书设定那几行：它们是"汇总"出来的，不是逐章"整理"出来的，
          //    算进这里会让作者以为抽到了更多条目
          draft: `整理出 ${Math.max(0, res.bundle.stats.total - res.formRows.length)} 条草稿`,
          ...(formsOn
            ? { worldview: res.formRows.length ? `汇总出 ${res.formRows.length} 张表的全书设定` : '没汇总出可用的全书设定' }
            : {}),
          // 关系整理逐表交代（含失败原因）：失败了却只字不提，作者会以为"这本书没有关系"
          ...(relationsOn && res.relationTabs.length
            ? {
                // 带上材料字数：作者刚在面板上调过上限，跑完总得看见"调完是多少字"
                relations: `材料 ${fmtNum(res.relationMaterialChars)} 字 · ` + res.relationTabs
                  .map(t => {
                    if (t.note) return `《${t.tabName}》失败：${t.note}`
                    const discard = t.dropped + t.unproven
                    return `《${t.tabName}》${t.count} 条${discard ? `（丢弃 ${discard} 条：名字不在名单里或给不出原文依据）` : ''}`
                  })
                  .join(' · '),
              }
            : {}),
        }
        if (res.persist) {
          sum.persist = res.persist.alreadyImported
            ? '已导入过，跳过写入'
            : res.persist.aborted
              ? `写入中止：已写入 ${res.persist.chaptersCreated} 章`
              : `写入 ${res.persist.volumes.length} 卷 ${res.persist.chaptersCreated} 章 · ${fmtNum(res.persist.words)} 字`
        }
        // 3.3.3 · P1：台账账目要说清"哪些是复用的、哪些是这次真跑的"，否则作者无法判断这次花了多少调用
        sum.ledger = res.unitSummary.attached
          ? (res.unitSummary.reused
            ? `单元台账：复用 ${res.unitSummary.reused} 个 · 本次重跑 ${res.unitSummary.rerun} 个${res.unitSummary.stale ? ` · 过期重算 ${res.unitSummary.stale} 个` : ''}`
            : `单元台账：本次抽了 ${res.unitSummary.rerun} 个单元`)
          : '本次进度未落盘（存储不可用），重启后不能接着跑'
        const parts: string[] = []
        if (res.persist) {
          parts.push(res.persist.alreadyImported
            ? '正文已导入过，跳过'
            : `正文：${res.persist.volumes.length} 卷 ${res.persist.chaptersCreated} 章`)
        }
        parts.push(res.bundle.stats.total > 0 ? `设定草稿 ${res.bundle.stats.total} 条` : '未抽到可登记的实体')
        if (res.failedUnits.length) parts.push(`${res.failedUnits.length} 个抽取单元未成功，请回看`)
        return {
          split: res.split,
          batches: res.batches,
          failedUnits: res.failedUnits,
          bundle: res.bundle,
          formRows: res.formRows,
          relationRows: res.relationRows,
          relationTabs: res.relationTabs,
          relationMaterialChars: res.relationMaterialChars,
          persist: res.persist,
          summaries: sum,
          doneText: parts.join(' · ') + (res.bundle.stats.total > 0 ? '，请审阅后写入' : '')
            + (res.unitSummary.attached ? '' : '（存储不可用，本次进度不会留存）'),
          doneKind: res.bundle.stats.total > 0 && !res.failedUnits.length ? 'success' : 'info',
          // 🔴 中止时要如实说明：写入正文发生在抽取之前，中止时正文可能**已经写进去一部分**
          abortText:
            (persistToChapters
              ? '已中止：设定草稿未产出；已写入的正文卷章保留在「正文编辑」里'
              : '已中止，未写入任何数据')
            + (res.unitSummary.attached
              ? `；本机已留存 ${res.unitSummary.succeeded}/${res.unitSummary.total} 个单元结果，下次点「继续抽取」只补剩余`
              : '；存储不可用，本次进度未留存，重跑需从头开始'),
          unitSummary: res.unitSummary,
        }
      },
      notify: ({ status, result }) => {
        if (status === 'done' && result) return { text: `拆书完成 —— ${result.doneText}`, kind: result.doneKind }
        if (status === 'failed') return { text: '拆书未完成，请回到页面核对断点，并检查网络和模型配置。', kind: 'error' }
        if (status === 'aborted') return { text: '已中止：可点「继续抽取」接着跑', kind: 'info' }
        return null
      },
    })
  }

  return (
    <div data-guide="page-header" className="w-full">
      {analysisOpen && <BookAnalysisDialog onClose={() => setAnalysisOpen(false)} />}
      <div className={`${PAGE_HEADER_BLOCK_CLASS} mb-4`}>
        <div className="flex flex-wrap items-center gap-2">
        <h1 className={PAGE_TITLE_CLASS}>一键拆书</h1>
        {/* 3.6.0 · B：只分析（外部参考作品 / 先摸清写法再决定拆不拆）—— 不写正文与设定 */}
        <Button variant="secondary" size="sm" className="ml-auto order-last gap-1.5"
          onClick={() => setAnalysisOpen(true)}
          title="只分析写法：产出分析卡，不改正文、不建设定、不建关系（适合外部参考作品）">
          作品分析（只分析）
        </Button>
        <HelpPopover title="一键拆书怎么用" pin>
          <div className="space-y-1.5 text-11 leading-relaxed text-ink-300">
            <p>粘贴或导入一整本小说原文（文件支持 <b>.txt / .md / .docx</b>，上限 20MB；.docx 内的批注、脚注、图片、公式读不到，导入时会如实告诉你），AI 会<b>先按识别出的结构把原文写进「正文编辑」</b>（卷 / 章），再逐章抽取其中的<b>人物 / 势力 / 地点 / 种族 / 物品 / 术语</b>，并尽量补全各类的设定字段（身份定位、外貌特征、实力境界、功法技能、类别、剧情作用…），整理成草稿供你勾选。</p>
            <p>抽出的每条都带<b>原文引用</b>与<b>置信度</b>，并会与项目里已有的设定比对：已登记过的标为「疑似已有」、默认不勾选。</p>
            <p>同一实体在不同章节抽出的字段若出现<b>互相矛盾</b>的值（如境界一处是「废脉」、一处是「淬体一重」），会标为「冲突」并把两边的值都列出来，由你决定留哪个 —— 系统不替你猜。人物性格、外貌、人际关系这类可以累积的字段不做冲突判定，只取更完整的一份。</p>
            <p>两处写库要分清：<b>原文结构会直接写进正文编辑</b>（只追加、不动已有卷章，可用下方开关关掉）；<b>设定草稿不会自动落库</b>，要你点「写入项目」才写，且已有同名条目默认分毫不动。</p>
            <p>末尾还会做两件收尾的事（都可在下方开关关掉）：<b>汇总全书级设定</b>（作品信息 / 世界设定 / 力量体系…），以及<b>整理人物关系 / 势力关系</b>。关系之所以不逐章抽，是因为它是「两两事实」——原文写着「师父」，未必写清是谁的师父，逐章抽只会落一地的半截关系；放到末尾整本看完、对齐已有条目后一次收敛；并且按「有向对」处理 —— A→B 与 B→A 各算一条（视角不同），同一对还能并存多种关系类型。整理出的关系与实体草稿在同一个列表里勾选、一次写入。</p>
            <p className="text-ink-500">流程：切分 → 写入正文 → 逐章抽取 → 整理草稿 → 汇总全书设定 → 整理关系 → 你审阅 → 写入。建议先用 5~10 万字试跑一轮，确认质量后再上整本。</p>
            <AIDataSourceNote feature="bookbreak" compact />
          </div>
        </HelpPopover>
        </div>
        <p className={PAGE_DESCRIPTION_CLASS}>粘贴整本原文，拆成卷章并抽取人物、势力、地点等设定。</p>
      </div>

      <NewProjectAdvice kind="bookbreak" />

      <BookBreakInputSections
        raw={raw}
        setRaw={setRaw}
        preview={preview}
        advice={advice}
        plan={plan}
        running={running}
        fileRef={fileRef}
        onFile={onFile}
        onClear={() => {
          // 清空原文与预览；顺手把已结束的拆书结果记录也撤掉（结果 UI 随之消失）。
          // 🔴 只撤「已结束」的记录 —— 运行中的不允许撤（dismissTask 会拒绝）。
          setRaw(""); setPreview(null)
          if (task && task.status !== "running") dismissTask(task.id)
        }}
        titleSamples={titleSamples}
        setTitleSamples={v => { setTitleSamples(v); writeStringPref("bookbreak-title-samples", v) }}
        writeToChapters={writeToChapters}
        setWriteToChapters={setWriteToChapters}
        summarizeForms={summarizeForms}
        setSummarizeForms={setSummarizeForms}
        organizeRelations={organizeRelations}
        setOrganizeRelations={setOrganizeRelations}
        extractOutlines={extractOutlines}
        setExtractOutlines={setExtractOutlines}
        limits={limits}
        setLimits={setLimits}
        showLimits={showLimits}
        setShowLimits={setShowLimits}
        saveRelationLimits={saveRelationLimits}
        resetRelationLimits={resetRelationLimits}
      />

      <BookBreakRunBar
        ownerChanged={ownerChanged} running={running} raw={raw}
        writingReady={writingReady} acpReady={!!acpWriting}
        ledgerCounts={ledgerCounts} ledgerRemaining={ledgerRemaining}
        ledgerFailed={ledgerFailed} ledgerHasProgress={ledgerHasProgress}
        ledger={ledger} resume={resume}
        task={task} progress={progress}
        startError={startError} previewCount={preview?.chapters.length ?? 0} start={start}
        onDiscardLedger={onDiscardLedger}
      />
      {!running && ledgerCounts && (
        <div className="mt-1 text-11 leading-relaxed text-ink-400">
          本机留有这份书的拆书记录：<b className="text-ink-300">已成功 {ledgerCounts.succeeded}/{ledgerCounts.total}</b>
          {ledgerFailed > 0 ? ` · 失败 ${ledgerFailed}` : ''}
          {ledgerCounts.interrupted > 0 ? ` · 中断 ${ledgerCounts.interrupted}` : ''}
          。已成功的单元不会重跑；
          <span className="text-ink-500">失败单元只在点「只重试失败单元」时才重跑（重跑会产生新的模型调用）。重启后请先导入同一份原文，本页才会认出这条记录。</span>
        </div>
      )}
      {!running && !ledgerCounts && resume && (
        <div className="mt-1 text-11 leading-relaxed text-ink-400">
          {task?.status === 'failed' ? '上次失败在' : '上次中止在'}：{resume.label}。点「继续抽取」会从这里接着跑，<b className="text-ink-300">已处理的单元不会重跑</b>；
          <span className="text-ink-500">原文、项目、存储或参数改变后，须由你选择从头重跑。先前失败的单元不会在续跑时自动重试。</span>
        </div>
      )}

      {/* 进度：节点时间线（跑完保留，事后能看到每一步做了什么、花了多久） */}
      <WorkflowTimeline progress={progress} running={running} summaries={summaries} className="mt-2" />
      {!running && failedUnits.length > 0 && (
        <details className="mt-3 rounded border border-amber/30 bg-amber/5 px-3 py-2 text-11 text-amber" role="group">
          <summary className="cursor-pointer">{failedUnits.length} 个抽取单元未成功，查看位置</summary>
          <p className="mt-1">已生成的草稿可继续审阅。请检查网络或模型配置；可手动补充、点「只重试失败单元」再试一次，或从头重跑。</p>
          <ul className="mt-1 list-disc pl-5">
            {failedUnits.map(unit => (
              <li key={unit.unit}>第 {unit.unit} 个单元：{unit.chapterTitle}{unit.reason ? <span className="text-ink-500">（{unit.reason}）</span> : null}</li>
            ))}
          </ul>
        </details>
      )}

      {/* 审阅 */}
      {persistInfo && (
        <div className="mt-3 rounded border border-ink-700 bg-ink-900/40 px-3 py-2 text-11 leading-relaxed text-ink-300">
          {persistInfo.alreadyImported ? (
            <>原文结构<b className="text-ink-100">已导入过</b>（同名卷 + 同章标题），本次跳过写入正文 —— 避免把同一本书复制成两份。</>
          ) : (
            <>
              已写入正文：<b className="text-ink-100">{persistInfo.volumes.map(v => `《${v.title}》${v.chapters} 章`).join('、')}</b>
              ，共 {fmtNum(persistInfo.words)} 字{persistInfo.aborted && <span className="text-amber">（中途中止，仅写入一部分）</span>}。
              可到「正文写作」查看。
            </>
          )}
        </div>
      )}

      {bundle && (
        <div className="mt-5">
          <div className="mb-2 flex flex-wrap items-baseline gap-x-2">
            <span className="text-13 text-ink-100">审阅草稿</span>
            {formRows.length > 0 && (
              <span className="text-11 text-ink-400">
                含末尾汇总的 {formRows.length} 张「全书设定」—— 已填过的字段不会被覆盖，只补空。
              </span>
            )}
            {relationRows.length > 0 && (
              <span className="text-11 text-ink-400">
                含末尾整理的 {relationRows.length} 条关系（人物关系 / 势力关系）—— 依据 {fmtNum(relationChars)} 字的材料，
                已与已有条目比对过（有向对 + 关系类型：同对同向 + 同类型才算重复，A→B 与 B→A 各算一条）。
              </span>
            )}
            {relationTabs.some(t => t.note) && (
              <span className="text-11 text-amber">
                {relationTabs.filter(t => t.note).map(t => `《${t.tabName}》整理失败：${t.note}`).join('；')}
                —— 可到该表用「AI 整理」自行指定章节重试。
              </span>
            )}
          </div>
          <DraftReviewPanel bundle={bundle} />
        </div>
      )}
    </div>
  )
}
