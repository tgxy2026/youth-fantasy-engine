/**
 * 「创意写作」会话状态 —— **模块级单例**，让长任务跨页签存活。
 *
 * 为什么需要它（实测反馈）：面板原先把状态全放在组件 `useState` 里，而 App 是
 * 「切页签即卸载组件」的渲染方式 —— 跑到一半切去「正文编辑」看两眼，回来闸门没了、
 * 断点没了、日志没了，长任务等于白跑。会话状态因此上提到模块级：
 * 组件只订阅与展示，**任务本身跑在 store 里**，与组件是否挂载无关。
 *
 * 三条设计边界：
 * - **内存全量**：闸门 Promise、运行中的 AbortController、可续跑的 bag 都在内存；
 * - **落盘轻量**：只存可序列化的部分（输入参数 / 日志 / 断点里程 / 结果摘要），
 *   写盘防抖 1s、按项目分键 —— 关软件再打开仍能看到「上次写到第 N 章」；
 *   🔴 bag（含设定草稿，可能很大）**不落盘**：续跑时前序阶段的产物本来就已经落库，
 *   跳过它们是对的（设定奠基 / 分卷大纲那两阶段的成果在数据库里，不在 bag 里）；
 * - **不反向依赖**：本文件在 lib 层，**不得 import components**（会被 importCycles 闸拦）。
 *   需要弹提示时写进 `notice`，由组件订阅后取走并 toast。
 */
import { useSyncExternalStore } from 'react'
import {
  type ChapterDraft,
  type DraftDecision,
} from '@/lib/outline/autoContinue'
import {
  runCreativeWriting,
  type CreativeAcpTask,
  type CreativeAcpText,
  type CreativeResume,
} from '@/lib/ai/aiWorkflow'
import * as db from '@/lib/db'
import {
  classifyResumeState,
  describeResumeEvidence,
  downgradeInterruptedProgress,
  isCreativeResumeShape,
  serializeResumeForPersist,
  verifyResumeEvidence,
  type ResumeClassification,
  type ResumeTriState,
} from '@/lib/creative/resumeEvidence'
import { validateResumeForStart } from '@/lib/creative/resumeValidation'
import { summarizeResult } from '@/lib/creative/resultSummary'
import { createContextLoadGate } from '@/lib/creative/loadGate'
import { CreativeCheckpointError, flushCreativeCheckpoint, persistCreativeSnapshot } from '@/lib/creative/serialPersist'
import { deAiPromptOf } from '@/lib/creative/inputHelpers'
import { AI_ASSIST_ONLY_HINT, isAiAssistOnly } from '@/lib/ai/aiModePolicy'
import { captureOwnedOperation } from '@/lib/storage/ownedOperation'
import { storageWriteContext } from '@/lib/storage/writeOwner'
import { onProjectChanged } from '@/lib/app/projectChangeBus'
import type { DraftBundle, DraftRow, FlowProgress } from '@/lib/flow/types'
import { type OutlineResult } from '@/lib/ai/aiTasks'
import { noteCandidate } from '@/lib/ai/aiRunLedger'
import { hashOf } from '@/lib/semantic/chunk'
import type { LedgerItem } from '@/lib/settings/settingLedger'

import { startCreativeLedger, settleCreativeLedger } from '@/lib/creative/runLedger'
import { installRewriteHost } from '@/lib/creative/rewriteSession'

// 3.8.0 拆分收尾：整章改写下沉到 rewriteSession（同一个模块级会话，通过宿主端口读写）
export {
  startChapterRewrite, stopChapterRewrite, applyRewrite, discardRewrite,
} from '@/lib/creative/rewriteSession'

export * from './sessionTypes'
import {
  DEFAULT_INPUTS,
  type CreativeInputs,
  type CreativeNotice,
  type CreativeResultSummary,
  type CreativeSession,
} from './sessionTypes'

/** 3.5.6：ACP 发送器工厂（界面在 ACP 就绪时注入；不落盘、不跨会话持久化）。 */
export type CreativeAcpTextFor = (task: CreativeAcpTask, signal?: AbortSignal) => CreativeAcpText | null
let creativeAcpTextFor: CreativeAcpTextFor | null = null
export function setCreativeAcpTextFor(fn: CreativeAcpTextFor | null): void {
  creativeAcpTextFor = fn
}

let snap: CreativeSession = {  hydrated: false,
  inputs: { ...DEFAULT_INPUTS },
  running: false,
  progress: null,
  summaries: {},
  log: [],
  bibleGate: null,
  outlineGate: null,
  draftAsk: null,
  candidatesAsk: null,
  candidatesSelected: [],
  result: null,
  resume: null,
  resumeNeedsReview: false,
  resumeBlockedReason: '',
  resumeState: 'resumable',
  resumeClassification: null,
  notice: null,
  lastSavedAt: 0,
  rewrite: null,
}

const listeners = new Set<() => void>()
function emit() {
  for (const l of listeners) l()
}
/**
 * 只更新快照并通知界面，**不排写盘**。
 *
 * 专供 `persistNow` 回写「已保存时间」用：那里若走 `set`，就会
 * 「写盘成功 → 更新 lastSavedAt → 再次排程写盘」**无限循环**（每 1 秒写一次盘）。
 */
function emitOnly(patch: Partial<CreativeSession>) {
  snap = { ...snap, ...patch }
  emit()
}
function set(patch: Partial<CreativeSession>) {
  snap = { ...snap, ...patch }
  emit()
  schedulePersist()
}

function subscribeCreative(fn: () => void): () => void {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}
export function getCreativeSnapshot(): CreativeSession {
  return snap
}
/** 组件订阅点：切页签重挂载后拿到的就是原样状态（任务还在跑） */
export function useCreativeSession(): CreativeSession {
  return useSyncExternalStore(subscribeCreative, getCreativeSnapshot, getCreativeSnapshot)
}

// ============ 派生工具 ============

function notice(text: string, kind: CreativeNotice['kind'] = 'info') {
  set({ notice: { id: ++noticeSeq, text, kind } })
}
let noticeSeq = 0

/** 组件 toast 完把它清掉（避免同一条在切页签后被重复消费） */
export function consumeNotice() {
  if (snap.notice) set({ notice: null })
}

export function updateInputs(patch: Partial<CreativeInputs>) {
  if (!snap.hydrated || hydratedFor !== db.getCurrentProjectId() || hydratedStorageContext !== storageWriteContext()) { notice('作品或存储空间已切换，请重新读取创作记录。', 'error'); return }
  set({ inputs: { ...snap.inputs, ...patch } })
}

/**
 * 「保存」按钮：把当前输入（含一句话想法）**立即**落盘，不等那 1 秒防抖。
 *
 * 为什么需要它（老大 2026-09-20 要求）：输入框原先只有"自动防抖落盘"这一条路，
 * 作者既看不到到底存没存，也没有一个能主动确认的动作 —— 于是反馈"这个窗口没办法保存"。
 * 现在把它变成显式动作：点一下，立刻写下去，并如实回一句结果。
 */
export async function saveInputsNow() {
  const ok = await flushPersist()
  notice(ok ? '已保存' : '保存失败：请确认作品和存储已就绪', ok ? 'success' : 'error')
}

/**
 * 静默落盘当前输入（不弹 notice）—— 供**其他页签**的轻量写入用
 * （如检查工具的「全书结构配比」面板改 `structureId`）：那边没有消费 notice 的组件，
 * 走 `saveInputsNow` 的 toast 会延迟到下次打开创意写作面板才弹出来，反而莫名其妙。
 */
export async function saveInputsQuiet() {
  await flushPersist()
}

/**
 * 「清空」按钮：清空一句话想法，并立刻落盘。
 *
 * 🔴 清空后必须**立刻写盘**：若仍走 1 秒防抖，作者清完马上刷新/切页签，
 *    读回来的还是清空前的内容 —— 看起来就是"清空失效"。
 * ⚠️ 破坏性动作的二次确认在**组件层**做（store 在 lib 层，不得 import 组件里的 `confirmDialog`）。
 */
export async function clearSeed() {
  if (!snap.hydrated) { notice('创作记录尚未读入，不能清空。', 'error'); return }
  updateInputs({ seed: '' })
  await flushPersist()
  notice('想法已清空', 'info')
}

// ============ 持久化（按项目分键 · 防抖 1s） ============

const KEY_PREFIX = 'creativeSession'
let persistTimer: ReturnType<typeof setTimeout> | null = null
// ⚠️ 「当前会话属于哪个项目」由下面的 `hydratedFor` 唯一表达（2026-09-20）。
//    原先另有一个 `boundProjectId` 与它重复，且只写不读 —— 已删除，避免两套"当前项目"打架。

function keyOf(pid: string) {
  return `${KEY_PREFIX}:${pid}`
}

function schedulePersist() {
  if (persistTimer) clearTimeout(persistTimer)
  persistTimer = setTimeout(() => {
    persistTimer = null
    void persistNow()
  }, 1000)
}

/**
 * 丢掉「已排队但还没写」的落盘。
 *
 * 🔴 3.2.2 遗留修复：切项目时必须调用。`set()` 每次都会排一次 1 秒防抖，而
 * `persistNow()` 不传 pid 时读**全局当前项目** —— 切换之后这个定时器才触发，
 * 就会把「属于旧项目的状态」写进**新项目**的键里（本次修复的正是这条链）。
 * 正确做法是先把有价值的状态显式写回旧项目（`flushPersist(owner)`），再取消队列。
 */
function cancelScheduledPersist() {
  if (persistTimer) {
    clearTimeout(persistTimer)
    persistTimer = null
  }
}

/**
 * 落盘。`pid` 不传时读全局「当前项目」。
 *
 * 🔴 3.2.2 遗留修复（2026-10-23）：**必须能指定项目**。
 *    原先它无条件读 `db.getCurrentProjectId()`，而 App 切项目是"先判再切"——
 *    只要写盘发生在切换之后（防抖计时器的 1 秒里作者点了切换），这份会话就会被写进
 *    **新项目**的键里，原项目那边反而没了。这正是审计/实机里"填完 1 秒内就点开始会丢想法"的病灶。
 */
async function persistNow(pid?: string): Promise<boolean> {
  try {
    const target = pid ?? db.getCurrentProjectId()
    if (!target || !snap.hydrated || hydratedStorageContext !== storageWriteContext() || hydratedFor !== target) return false
    // 断点只存里程与证据，不存 bag（bag 里的产物本就已落库，续跑跳过前序阶段是对的）
    const resume = snap.resume ? serializeResumeForPersist(snap.resume) : null
    await persistCreativeSnapshot(target, keyOf(target), {
      inputs: snap.inputs,
      log: snap.log.slice(-60),
      resume,
      result: snap.result,
      progress: snap.progress
        ? {
            status: snap.progress.status,
            ratio: snap.progress.ratio,
            message: snap.progress.message,
            stages: snap.progress.stages.map(s => ({
              id: s.id, label: s.label, status: s.status, ratio: s.ratio, detail: s.detail,
            })),
          }
        : null,
      summaries: snap.summaries,
    })
    // 回写「已保存」时间 —— 🔴 必须走 emitOnly：走 set 会再排一次写盘，形成无限循环
    emitOnly({ lastSavedAt: Date.now() })
    return true
  } catch {
    /* 写盘失败不影响创作本身（切页签仍在内存里） */
    return false
  }
}

/**
 * 立即落盘，不等那 1 秒防抖。
 *
 * 「保存」按钮、「清空」都用它 —— 作者点了按钮就应当立刻写下去；
 * 若仍走防抖，那 1 秒里关软件 / 切项目，这次点击就等于没发生。
 *
 * @param pid 写到哪个项目（不传＝当前项目）。切项目途中必须显式传**原项目**，见 `persistNow` 的说明。
 */
export async function flushPersist(pid?: string): Promise<boolean> {
  if (persistTimer) {
    clearTimeout(persistTimer)
    persistTimer = null
  }
  return persistNow(pid)
}

const RUNTIME_RESET: Partial<CreativeSession> = {
  bibleGate: null, outlineGate: null, draftAsk: null, candidatesAsk: null, candidatesSelected: [],
  rewrite: null,
}

/** 结果类字段的"空"值（读不到会话时用它，而不是留着上一个项目的数据） */
const SESSION_BLANK: Partial<CreativeSession> = {
  log: [], resume: null, resumeNeedsReview: false, resumeBlockedReason: '', resumeState: 'resumable', resumeClassification: null, result: null, progress: null, summaries: {},
}

/**
 * 已经读完会话的**项目 id**（`null` = 还没读过任何项目）。
 *
 * 🔴 为什么记 id 而不是一个布尔量：原先用 `hydrateStarted: boolean`「只读一次」，
 *    于是**切项目后不会重读** —— 面板显示的还是上一个项目的想法、断点与日志，
 *    而且下一次写盘会把它原样写进**新项目**的键里（跨项目串味）。
 *    这是老大 2026-09-20 反馈「输入窗口没办法保存」的真实成因链之一：
 *    在 A 项目写的想法会在 B 项目被写回，A 那边反而看不到自己刚写的东西。
 *    记住 id 之后，切项目（面板重新挂载）会自动换成新项目的会话。
 */
let hydratedFor: string | null = null
let hydratedStorageContext = ''
const loadGate = createContextLoadGate(loadSession, () => { hydratedFor = null })

/**
 * 面板挂载时调用：读回**当前项目**的上次会话。
 * 同一个项目重复调用会被跳过（多组件挂载不会重复读）。
 */
/** 幂等触发按项目载入；返回内部 promise —— 需要「等 hydrate 完成再写盘」的调用方（如检查工具的
 *  结构配比面板改 structureId）可 await 它，避免 hydration 未完成时 persistNow 把默认快照整份写盘
 *  覆盖已存会话（六维审计 2026-09-27 P2）。既有「发射后不管」的调用方不受影响。 */
export function hydrateCreativeSession(): Promise<void> {
  const pid = db.getCurrentProjectId() ?? '', context = `${db.getProjectContextEpoch()}:${storageWriteContext()}`
  return loadGate(pid, context)
}

async function loadSession(pid: string) {
  if (hydratedFor === pid) return
  hydratedFor = pid
  emitOnly({ hydrated: false })
  const owner = pid ? captureOwnedOperation(pid) : null
  let patch: Partial<CreativeSession> = { ...RUNTIME_RESET, ...SESSION_BLANK, hydrated: true }
  try {
    const saved = await db.getMeta<{
      inputs?: Partial<CreativeInputs>
      log?: string[]
      resume?: CreativeResume | null
      result?: CreativeResultSummary | null
      progress?: FlowProgress | null
      summaries?: Record<string, string>
    } | null>(keyOf(pid), null)
    if (saved) {
      // B3：断点带证据才可续跑 —— 回读书库核对章是否还在、正文是否被改过。
      const rawResume = saved.resume
      const resume = isCreativeResumeShape(rawResume) ? (rawResume as CreativeResume) : null
      // 旧记录形状都读不懂：不静默当"没有记录"删掉，保留原 meta 并明确告诉作者
      const malformed = rawResume != null && !resume
      let resumeNeedsReview = !!resume || malformed
      let resumeBlockedReason = malformed ? '旧记录的结构无法被本版识别；原数据仍保留，但不会自动续跑。' : ''
      let resumeState: ResumeTriState = malformed ? 'blocked' : 'resumable'
      let resumeClassification: ResumeClassification | null = null
      if (resume) {
        const chapters = await db.getAllChapters().catch(() => null)
        if (!chapters) {
          resumeBlockedReason = '暂时读不到书库里的章节，无法核对断点。'
          resumeState = 'blocked'
        } else {
          const verdict = verifyResumeEvidence(resume.evidence, chapters, resume.doneChapters)
          resumeClassification = classifyResumeState(verdict, resume, saved.inputs?.chapters ?? DEFAULT_INPUTS.chapters)
          resumeNeedsReview = resumeClassification.state !== 'resumable'
          resumeState = resumeClassification.state
          resumeBlockedReason = resumeClassification.state === 'resumable' ? '' : (resumeClassification.detail || describeResumeEvidence(verdict))
        }
      }
      patch = {
        ...patch,
        inputs: { ...DEFAULT_INPUTS, ...(saved.inputs ?? {}) },
        log: saved.log ?? [],
        resume,
        resumeNeedsReview,
        resumeBlockedReason,
        resumeState,
        resumeClassification,
        result: saved.result ?? null,
        progress: downgradeInterruptedProgress(saved.progress),
        summaries: saved.summaries ?? {},
      }
    } else {
      // 老库兼容：一键续写的去 AI 味儿偏好单独存过 key，迁进来
      const legacy: { enabled?: boolean; template?: string; custom?: string } = await db
        .getMeta<{ enabled?: boolean; template?: string; custom?: string }>('deAiPrefs', {})
        .catch(() => ({}))
      patch = {
        ...patch,
        inputs: {
          ...DEFAULT_INPUTS,
          ...(typeof legacy.enabled === 'boolean' ? { deAiOn: legacy.enabled } : {}),
          ...(legacy.template ? { deAiTpl: legacy.template } : {}),
          ...(typeof legacy.custom === 'string' ? { deAiCustom: legacy.custom } : {}),
        },
      }
    }
  } catch {
    try { owner?.assertCurrent() } catch { return }
    if (hydratedFor !== pid || db.getCurrentProjectId() !== pid) return
    hydratedFor = null
    emitOnly({ ...RUNTIME_RESET, ...SESSION_BLANK, inputs: { ...DEFAULT_INPUTS }, hydrated: false, notice: { id: ++noticeSeq, text: '创作记录读取失败，请检查存储后重试；原记录未覆盖。', kind: 'error' } })
    return
  }
  try { owner?.assertCurrent() } catch { return }
  if (hydratedFor !== pid || db.getCurrentProjectId() !== pid) return
  hydratedStorageContext = storageWriteContext()
  set(patch)
}

/**
 * 切项目检测：会话（输入参数 / 结果 / 断点 / 日志）都属于某个项目，切了就得**换成新项目的**。
 *
 * 🔴 2026-09-20 修正：原来只把结果类字段清零，**不动 `inputs`** ——
 *    于是切到项目 B 后面板上仍是项目 A 的想法与参数，接着一写盘就把 A 的输入
 *    写进了 B 的键（A 那边反而"丢"了）。现在改为重读新项目的会话，与「打开面板」走同一条路径。
 * 有活任务时不动（那次运行自己认的是启动时的项目）。
 */
async function bindProject() {
  await hydrateCreativeSession()
}

// ============ 运行控制（任务跑在这里，不在组件里） ============

/**
 * 本次运行认的**项目 id**（`null` = 当前没有任务在跑）。
 *
 * 🔴 2026-10-23 · 3.2.2：修「创意写作跨项目串任务」。
 *    任务里的读与写全走 `db.*`（隐式取当前项目），而切项目会立刻改掉那个单例 ——
 *    所以要在这里记下**开跑那一刻**的项目，切项目时据此判断"跑的是不是这个项目"。
 *    不记的话，A 的产出会带着 B 的 projectId 落库（实测链路：切项目 → currentProjectId 改
 *    → `createChapterAfter` 动态取 pid → `saveChapter` 写进 B）。
 */
let runProjectId: string | null = null

let abortCtl: AbortController | null = null
let gateResolve: ((v: unknown) => void) | null = null
let draftResolve: ((v: DraftDecision) => void) | null = null
let candsResolve: ((v: LedgerItem[] | null) => void) | null = null
let summariesAcc: Record<string, string> = {}

function appendLog(line: string) {
  set({ log: [...snap.log, line] })
}

/** 抓「刚完成那一刻」的阶段 detail 当产物摘要（下一阶段一开跑就会把它覆盖掉） */
function captureSummaries(p: FlowProgress) {
  let changed = false
  for (const s of p.stages) {
    if (s.status === 'done' && s.detail && !summariesAcc[s.id]) {
      summariesAcc = { ...summariesAcc, [s.id]: s.detail.replace(/…$/, '') }
      changed = true
    }
  }
  return changed ? { ...summariesAcc } : null
}

export async function startCreativeRun(opts: { fromScratch?: boolean; forceCheckpoint?: boolean } = {}) {
  if (snap.running) return
  if (isAiAssistOnly()) { notice(AI_ASSIST_ONLY_HINT, 'info'); return }
  const project = db.getCurrentProjectId(), epoch = db.getProjectContextEpoch(), context = storageWriteContext()
  await bindProject()
  if (db.getCurrentProjectId() !== project || db.getProjectContextEpoch() !== epoch || storageWriteContext() !== context) return
  if (!snap.hydrated) return
  // 加载后作者仍可能编辑章节或参数，开跑前重新核验，不能沿用过期的通过结果。
  const checkedResume = opts.fromScratch ? null : snap.resume
  if (checkedResume) {
    const pid = db.getCurrentProjectId()
    const inputs = snap.inputs
    const owner = captureOwnedOperation(pid ?? '')
    const { reason, parameters, classification } = await validateResumeForStart(
      checkedResume, inputs.chapters, owner, inputs.target, { allowReviewOverride: opts.forceCheckpoint }
    )
    if (db.getCurrentProjectId() !== pid || snap.resume !== checkedResume || snap.inputs !== inputs || snap.running) return
    try { owner.assertCurrent() } catch { notice('作品或存储空间已切换，请重新核对断点。', 'error'); return }
    if (reason) {
      if (!parameters) {
        set({
          resumeNeedsReview: true,
          resumeBlockedReason: reason,
          resumeState: classification.state,
          resumeClassification: classification,
        })
      }
      notice(reason, 'error')
      return
    }
    // B-04：满章断点（最后一章写完与整次收尾之间）直接收尾，不再发请求
    if (checkedResume && checkedResume.doneChapters >= checkedResume.totalChapters) {
      set({ resume: null, resumeNeedsReview: false, resumeBlockedReason: '', resumeState: 'resumable', resumeClassification: null }); notice('上次记录显示章数已写满，无需继续；已按当前记录收尾。', 'info'); return
    }
    if (snap.resumeNeedsReview) set({ resumeNeedsReview: false, resumeBlockedReason: '', resumeState: 'resumable' })
  }
  // 🔴 绑定本次运行的项目（切项目时据此判断，见 abortRunIfProjectChanged）
  runProjectId = db.getCurrentProjectId() ?? ''
  const inp = snap.inputs
  // ⚠️ 「库里还没有大纲时必须先写一句话想法」这条校验放在**面板**做（它读得到项目现状，
  //    能把按钮直接禁用并写明原因）。这里不拦：编排器会给出同样的中文提示，
  //    而在 store 里凭一个静态开关拦，容易和自动判定的真实起点不一致。
  const useResume = opts.fromScratch ? null : snap.resume
  if (opts.fromScratch) set({ resume: null, resumeNeedsReview: false, resumeBlockedReason: '', resumeState: 'resumable', resumeClassification: null })
  /** 本次是否交回了续跑信息（用局部变量判定：setState 异步，闭包里的 resume 还是旧值） */
  let gotResume: CreativeResume | null = null
  const ctl = new AbortController()
  abortCtl = ctl
  summariesAcc = {}
  set({
    running: true, result: null, log: [], progress: null, summaries: {},
    bibleGate: null, outlineGate: null, draftAsk: null, candidatesAsk: null, candidatesSelected: [],
  })
  // 3.0 · W1-1c：开跑建运行账本（旁路，失败静默）
  const ledger = await startCreativeLedger(inp.target)
  try {
    const res = await runCreativeWriting(
      // 🔴 不再传起点：编排器读项目库自己判定（有卷大纲/细纲 → 接着写，否则从零）
      {
        seed: inp.seed, intent: inp.intent,
        // 3.6.0 · C：任务级快照（启动后再改选择不影响本次请求）
        ...(inp.referenceIds?.length ? { referenceIds: [...inp.referenceIds] } : {}),
      },
      {
        target: inp.target,
        volumes: inp.volumes,
        chaptersPerVolume: inp.chaptersPerVolume,
        chapters: inp.chapters,
        targetWords: inp.words,
        strategy: inp.strategy,
        deAi: { enabled: inp.deAiOn, prompt: deAiPromptOf(inp) },
        useOutline: inp.useOutline,
        topUpLast: inp.topUpLast,
        structureId: inp.structureId,
        ...(inp.beatMode ? { beatMode: true } : {}),
        ...(inp.oocPrecheck ? { oocPrecheck: true } : {}),
        ...(inp.inspirations?.length ? { inspirations: inp.inspirations } : {}),
        signal: ctl.signal,
        // 3.2.0 · WQ7：**显式归属**。建了账本就把 run id 交给下游，
        // 调用账按 taskId 精确入账 —— 不再靠"最近创建的那个任务"猜。
        ...(ledger
          ? {
            request: {
              scope: 'project' as const,
              projectId: db.getCurrentProjectId() ?? '',
              taskId: ledger.id,
              taskType: 'creative',
            },
          }
          : {}),
        ...(useResume ? { resume: useResume } : {}),
        // 3.5.6：ACP 就绪时整条流水线（设定奠基 / 大纲 / 连写）走 Agent，不要求 API 模型。
        ...(creativeAcpTextFor ? { acpTextFor: creativeAcpTextFor } : {}),
        onResume: r => {
          gotResume = r
          set({ resume: r, resumeNeedsReview: false, resumeBlockedReason: '', resumeState: 'resumable' })
        },
        /** B-04 / 3.3.5 · A2：每章检查点立即写盘；写入失败时回滚内存 resume 到上一轮落盘状态，避免内存脏断点冒充已保存 */
        onCheckpoint: async r => {
          const pid = runProjectId
          if (!pid || db.getCurrentProjectId() !== pid) throw new CreativeCheckpointError()
          const prevResume = snap.resume
          set({ resume: r, resumeNeedsReview: false, resumeBlockedReason: '', resumeState: 'resumable' })
          cancelScheduledPersist()
          const persisted = await persistNow(pid)
          const flushed = persisted && await flushCreativeCheckpoint(pid)
          const safe = flushed && db.getCurrentProjectId() === pid && runProjectId === pid
          if (!safe) {
            set({
              resume: prevResume,
              resumeNeedsReview: true,
              resumeState: 'review-needed',
              resumeBlockedReason: '检查点保存至磁盘时失败（可能存储空间不足、网络断开或写入冲突）。已安全暂停连写；已落库章节已保留。',
            })
            throw new CreativeCheckpointError()
          }
        },
        onProgress: p => {
          const next = captureSummaries(p)
          set(next ? { progress: p, summaries: next } : { progress: p })
        },
        // 闸门：把 Promise 挂在这里等 —— 组件只负责显示与 resolve，切页签不影响它
        onBibleGate: (bundle: DraftBundle) =>
          new Promise<DraftRow[] | null>(resolve => {
            gateResolve = (v: unknown) => {
              const picked = Array.isArray(v) ? (v as DraftRow[]) : null
              // 3.2.0 · W3：设定草稿也是一批候选 —— 勾了几条算采纳，一条没勾算丢弃。
              // 🔴 只记条数/指纹：草稿可能在作者手里被改过，记内容反而会与库里不一致。
              noteCandidate(ledger?.id, {
                target: 'settings:bible',
                count: bundle.rows.length,
                fingerprint: hashOf(bundle.rows.map(r => r.name).join('\u0000')),
                state: picked && picked.length > 0 ? 'adopted' : 'discarded',
              })
              resolve(picked)
            }
            set({ bibleGate: bundle })
          }),
        onOutlineGate: (outline: OutlineResult) =>
          new Promise<boolean>(resolve => {
            gateResolve = (v: unknown) => {
              const ok = v === true
              // 3.2.0 · W3：大纲是"一批章节候选"—— 采纳与否都留痕，作者事后能看到当时否掉了什么
              noteCandidate(ledger?.id, {
                target: 'outline',
                count: Math.max(1, outline.chapters.length),
                fingerprint: hashOf(outline.chapters.map(c => c.title ?? '').join('\u0000')),
                state: ok ? 'adopted' : 'discarded',
              })
              resolve(ok)
            }
            set({ outlineGate: outline })
          }),
        onChapterSaved: ch => appendLog(`✅ 第${ch.no}章 ${ch.title}`),
        /**
         * 🔴 逐章日志必须接出来（2026-09-19 复现用例抓到）：`runAutoContinue` 把**失败原因**
         *    全部交给这个回调，原先没接 ⇒ 「一章都没写出来」时，界面上只有一句绿色的
         *    「创作完成：写了 0 章」，模型为什么失败一个字都看不到。老大真实数据里那条
         *    会话的 `log` 是空数组，罪魁就是这个黑洞。
         */
        onRunLog: line => appendLog(line),
        ...(inp.reviewEach
          ? {
              onChapterDraft: (d: ChapterDraft) =>
                new Promise<DraftDecision>(resolve => {
                  draftResolve = resolve
                  set({ draftAsk: { d } })
                }),
            }
          : {}),
        // strategy='confirm' 时才会被调用（见 autoContinue 的 extractAndCommitSettings）
        onSettingsCandidates: (cands: LedgerItem[]) =>
          new Promise<LedgerItem[] | null>(resolve => {
            candsResolve = resolve
            set({
              candidatesAsk: { cands },
              candidatesSelected: cands.filter(c => c.status === 'new').map(c => c.key),
            })
          }),
      },
    )
    if (!res) {
      // 有续跑信息 = 被中止（可以接着写）；没有 = 在闸门处主动放弃，别再劝他继续
      notice(
        gotResume
          ? '已中止 —— 可点「继续写作」接着写，已写完的章不会重写'
          : '已中止，未留下半成品',
        'info',
      )
      await settleCreativeLedger(ledger, null)
      return
    }
    set({ result: summarizeResult(res), resume: null, resumeNeedsReview: false, resumeBlockedReason: '', resumeState: 'resumable', resumeClassification: null })
    // 🔴 「一章都没写出来」不能再报成功（2026-09-19）：原先无论写了几章都弹绿色
    //    「创作完成：写了 N 章」，N=0 时作者会以为"跑完了、就是没内容"，而真正的原因
    //    （模型超时 / 未配置）就躺在日志里没人看。分开报，并把「去看日志」写进文案。
    if (res.outlineOnly) {
      notice('大纲已保存 —— 按你的选择，没有写正文', 'success')
    } else if (res.chapters.length === 0) {
      notice('一章都没写出来 —— 请看下方「运行日志」里的失败原因（常见：模型超时 / 返回异常）', 'error')
    } else {
      notice(`创作完成：写了 ${res.chapters.length} 章`, 'success')
    }
    await settleCreativeLedger(ledger, res)
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    if (/放弃/.test(msg)) notice('已放弃本次创作（未写入任何数据）', 'info')
    else notice('创作失败：' + msg, 'error')
    await settleCreativeLedger(ledger, null, e)
  } finally {
    abortCtl = null
    gateResolve = null
    draftResolve = null
    candsResolve = null
    runProjectId = null
    set({ running: false, bibleGate: null, outlineGate: null, draftAsk: null, candidatesAsk: null })
  }
}

/** 中止：同时**解除所有挂起的弹窗 Promise**，否则编排器会永远 await、按钮一直转圈 */
export function stopCreativeRun() {
  abortCtl?.abort()
  if (draftResolve) {
    draftResolve('abort')
    draftResolve = null
    set({ draftAsk: null })
  }
  if (candsResolve) {
    candsResolve(null)
    candsResolve = null
    set({ candidatesAsk: null, candidatesSelected: [] })
  }
  if (gateResolve) {
    gateResolve(null)
    gateResolve = null
    set({ bibleGate: null, outlineGate: null })
  }
}

/**
 * 切项目 / 退出项目**之前**调用：正在跑的任务不属于 `nextPid` 就立刻停止。
 *
 * @param nextPid 即将切换到的项目 id（退出项目传 `''`）
 * @returns 是否真的中止了任务
 *
 * 🔴 为什么必须"停"而不是"继续跑、只是写回原项目"：
 *   落库全走 `db.*`（隐式取当前项目），要让它写回原项目得给整条链路加显式 pid 参数（B 档），
 *   改动面太大；而**写错项目是不可逆的数据事故** —— 切项目时停止，并说明已落库内容仍保留。
 *
 * 🔴 为什么传 `nextPid` 而不是比较"当前项目"：
 *   App 里是"先判再切"，若比较当前项目，切换前它和启动项目**必然相等** ⇒ 永远不触发。
 *   传目标项目才没有时间窗（切换瞬间不会漏掉一章写入）。
 */
/**
 * 判定表（导出以便单测锁住）：正在跑的任务是否**属于** `nextPid`。
 *
 * `!active` 或 `runPid === null` 都返回 true（= 不冲突）—— 后者是**保守选择**：
 * 老状态没有绑定项目时不打断，宁可少停一次，也不要误杀一次正在正常跑的任务。
 */
export function runBelongsTo(runPid: string | null, active: boolean, nextPid: string): boolean {
  if (!active) return true
  if (runPid === null) return true
  return runPid === nextPid
}

export function abortRunIfProjectChanged(nextPid: string): boolean {
  const active = snap.running || Boolean(snap.rewrite?.running)

  /**
   * 🔴 3.2.2 遗留修复（2026-10-23）：**先落盘，再判断要不要停**。
   *
   * 病灶：想法（seed / intent / 目标 / 策略）走 1 秒防抖写盘，而 `persistNow()` 原先读全局
   * "当前项目"。作者填完想法 1 秒内切项目 ⇒ 防抖在**切换之后**才触发 ⇒ 这份想法被写进
   * **新项目**的键，原项目里反而没有（实机遗留第 2 条）。
   * 修法：切项目**之前**把未落盘的草稿显式写回**它所属的项目**——
   * 归属取 `runProjectId`（本次运行认的项目）或 `hydratedFor`（当前会话读的是谁）。
   *
   * ⚠️ 与"有没有任务在跑"无关：没在跑也要落 —— 那时丢的是想法，比丢进度更常见。
   */
  const owner = runProjectId ?? hydratedFor
  if (owner && owner !== nextPid) void flushPersist(owner)

  if (!active) { runProjectId = null; return false }
  // 同项目重开（App 允许：被中止的任务可「继续」）⇒ 不动
  if (runBelongsTo(runProjectId, active, nextPid)) return false
  // 复用停止逻辑：它会一并 resolve 掉三个挂起的弹窗 Promise，否则编排器永远 await
  stopCreativeRun()
  /**
   * 🔴 除了 running，结果类字段也必须清（`SESSION_BLANK`）。
   * 理由：那些字段属于**上一个项目**。只清 running 的话，切到 B 的当下 B 面板会显示
   * A 的「已中止 · 继续写作」，要等刷新才消失（实机遗留第 1 条：内存态短暂跨项目）。
   * 清除是安全的：A 的会话已在上面落盘，回到 A 会重新 hydrate，断点照样能「继续」。
   */
  set({
    running: false,
    rewrite: snap.rewrite ? { ...snap.rewrite, running: false } : null,
    ...SESSION_BLANK,
  })
  notice('项目已切换，本次创意写作已停止。已写入原项目的内容会保留，未完成的部分已停止。', 'info')
  runProjectId = null
  // 🔴 最后**必须**取消上面 set() 排下的落盘：1 秒后全局 pid 已换成新项目，
  //    那个定时器会把"清空后的会话"写进新项目的键 —— 等于用空壳覆盖 B 自己的会话。
  cancelScheduledPersist()
  return true
}

onProjectChanged(nextPid => { abortRunIfProjectChanged(nextPid) })

/** 闸门决策：把作者的选择交回编排器 */
export function resolveGate(v: unknown) {
  const r = gateResolve
  gateResolve = null
  set({ bibleGate: null, outlineGate: null })
  r?.(v)
}

export function decideDraft(v: DraftDecision) {
  const r = draftResolve
  draftResolve = null
  set({ draftAsk: null })
  r?.(v)
}

export function toggleCandidate(key: string, on: boolean) {
  const cur = new Set(snap.candidatesSelected)
  if (on) cur.add(key)
  else cur.delete(key)
  set({ candidatesSelected: [...cur] })
}

export function applyCandidates(list: LedgerItem[] | null) {
  const r = candsResolve
  candsResolve = null
  set({ candidatesAsk: null, candidatesSelected: [] })
  r?.(list)
}

/** 清掉结果卡片与日志（作者想重开一轮时用；不影响已落库的数据） */
export function clearCreativeSession() {
  set({ result: null, log: [], progress: null, summaries: {}, resume: null, resumeNeedsReview: false, resumeBlockedReason: '', resumeState: 'resumable', resumeClassification: null })
}

// ============ 整章改写宿主装配（3.8.0 拆分收尾） ============
// 改写链路与本文件共享同一份模块级快照；这里把端口装进去，避免 lib 层反向 import 造成循环依赖。
installRewriteHost({
  getSnap: () => snap,
  set,
  notice,
  bindProject,
  getAcpTextFor: () => creativeAcpTextFor,
  getRunProjectId: () => runProjectId,
  setRunProjectId: id => { runProjectId = id },
})
