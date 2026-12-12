/**
 * 一键拆书 · 管线编排（B1）。
 *
 * 六个阶段：切分 → **写入正文** → 逐块抽取 → 整理草稿 → 汇总全书设定 → 整理关系。
 * 用 `lib/flow` 的状态机驱动，好处是中止 / 进度 / 产物保留都是现成的，且与「创意写作」共用同一套。
 *
 * 复用既有能力（不重造）：
 * - 抽取：`aiTasks.aiExtractSettingEntities`（按章抽「人物/势力/地点/种族/物品/术语」+ 原文证据）
 * - 判重：`settingLedger.classify`（登记表比对，确定性字符串运算）
 * - 草稿：`flow/draft.buildDraftBundle`
 * - 落库：`bookbreak/persist.persistSplitToChapters`（写卷/章 + 同步章节台账）
 * - 关系整理：`bookbreak/relations.buildRelationDrafts`（走 `lib/organizeRows`，
 *   与表格页的「AI 整理」同一套候选值注入 / 判重口径）
 *
 * 🔴 写库边界（2026-09-18 起）：
 * - **设定草稿不自动落库** —— 仍由用户勾选后经 `flow/commit` 写入；
 * - **原文结构会写库**（卷/章正文），因为老大要求「切分后立刻能在正文编辑看到框架」。
 *   它由 `persistToChapters` 开关控制，默认开；只追加、绝不覆盖已有卷章。
 *
 * ⚠️ B1 的抽取粒度是「专名清单」（name/desc/evidence），不含全字段（身份定位/外貌/境界…）。
 *    B2 会换成「两遍全字段抽取」，届时只需替换 extract 阶段的实现，draft/commit/UI 全不用改。
 */
import { aiExtractSettingEntitiesWithStatus, aiSummarizeFormSettings } from '@/lib/ai/aiTasks'
import { aiBookBreakSplitChapters } from '@/lib/aiTasks/bookBreakSplit'
import type { ExtractedEntity } from '@/lib/aiTasks/extract'
import { writerBudgetFor } from '@/lib/ai/aiWriterBudget'
import { getCurrentProjectId } from '@/lib/db'
import { storageWriteContext } from '@/lib/storage/writeOwner'
import { isCancelled, requireProviderFor } from '@/lib/ai'
import { bookBreakIdentity, bookBreakUnitKey, openBookBreakTask, type BookBreakTaskHandle } from '@/lib/bookbreak/taskStore'
import { collectKnownEntityNames, isRateLimitReason, resolveBookBreakConcurrency, runBoundedPool } from '@/lib/bookbreak/concurrency'
import { countUnits, planUnitRun, textFingerprint, type TaskHeadStatus, type UnitPlan, type UnitRunMode } from '@/lib/tasks/unitLedger'
import { buildDraftBundle, bundleOf, type EntityBatch } from '@/lib/flow/draft'
import { formDraftRows } from '@/lib/flow/formMap'
import { createFlow, firstUnfinishedStage, type StageCtx } from '@/lib/flow/pipeline'
import type { DraftBundle, DraftRow, FlowProgress, FlowStage } from '@/lib/flow/types'
import { buildFormMaterial } from '@/lib/bookbreak/formSummary'
import { persistSplitToChapters, planVolumes, type PersistResult } from '@/lib/bookbreak/persist'
import { buildRelationDrafts, type RelationDraftResult, type RelationTabOutcome } from '@/lib/bookbreak/relations'
import type { RelationMaterialLimits } from '@/lib/bookbreak/relationMaterial'
import { chunkText, splitNovelText, type RawChapter, type SplitResult } from '@/lib/bookbreak/split'
import { applyAiSplit, sampleTextForSplit } from '@/lib/bookbreak/aiSplit'
import { buildReverseOutlineDrafts } from '@/lib/bookbreak/reverseOutline'

/** 阶段声明（weight 按实测耗时给：抽取占绝大部分；写入正文是纯 IO，给 1） */
export const BOOKBREAK_STAGES: FlowStage[] = [
  { id: 'split', label: '切分原文', weight: 1 },
  { id: 'persist', label: '写入正文', weight: 1 },
  { id: 'extract', label: '逐块抽取', weight: 8 },
  { id: 'draft', label: '整理草稿', weight: 1 },
  // 末尾**汇总一次**全书级设定（表单型：作品信息 / 世界设定 / 力量体系 …）。
  // 🔴 必须放在最后：它吃的是前面抽出来的实体，而且要"整本书看完再收敛成一份档案"
  //    —— 逐章增量写表单会越写越长、还覆盖作者手改（§3 冲突 3）。
  { id: 'worldview', label: '汇总全书设定', weight: 3 },
  // 末尾**整理关系**（人物关系 / 势力关系 两张表）。
  // 🔴 必须放在最后，且不能换成"逐章抽"：关系是**两两事实**，要同时定住 A、B 两人 + 对齐
  //    已有条目 + 判有向对（A→B 与 B→A 各算一条，同对同向 + 同类型才算重复）。逐章抽只会抽出一地半截关系
  //    （原文写着「师父」——谁的师父在那一段里没有），所以必须整本看完再收一次。
  //    weight 3：它比 worldview 贵（两张表各一次调用），但比逐章抽取便宜得多。
  { id: 'relations', label: '整理关系', weight: 3 },
]

/**
 * 续跑信息 —— 中止时交回界面，界面原样存住；下次点「继续」把它传回 `resume` 即可接着跑。
 *
 * 🔴 为什么不能只靠"从某个阶段重跑"：拆书最耗时的是 `extract`（60 章书就是 60 次模型调用），
 *    而阶段内的循环没有断点 —— 从阶段头重跑等于把已抽的几十章**全部白跑一遍**，
 *    那这个功能就没有意义了。所以这里记的是**阶段内断点**（已完成多少个抽取单元 + 已抽到的批次）。
 */
export interface BookBreakResume {
  /** 状态机已完成的阶段产物（续跑时预置，前序阶段不必重跑） */
  bag: Record<string, unknown>
  /** 从哪个阶段继续（中止时正在跑的那个） */
  from: string
  /** 已完成的抽取单元数 —— `extract` 就从这个下标之后接着跑 */
  doneUnits: number
  /** 上次切分出的单元总数：**用来防止"改了原文还续跑"**（单元数对不上就不给续，避免抽出的内容错位） */
  totalUnits: number
  /** 已抽到的批次（按章合并过的） */
  batches: EntityBatch[]
  /** 给界面显示的一行说明 */
  label: string
  /** 原文与配置只留在当前进程的任务内存中，不落入偏好或书库。 */
  sourceText?: string
  resumeKey?: string
  projectId?: string
  storageKey?: string
  failedUnits?: BookBreakFailedUnit[]
}

export interface BookBreakFailedUnit {
  unit: number
  chapterTitle: string
  /** 有限失败原因码（如 `parse-invalid` / `timeout`）；不含原始异常与请求内容 */
  reason?: string
}

export interface BookBreakOptions {
  /** 最多处理多少章 / 块（默认 60，见 split.ts） */
  maxChunks?: number
  /** 单个抽取单元的字符上限（默认 4000）：超出的章节会细分再抽 */
  maxUnitChars?: number
  /** 抽取单元数上限（默认 120）：防止超长篇把模型跑到天亮 */
  maxUnits?: number
  /** 兜底分块的块大小（token） */
  chunkTokens?: number
  /** 2.6.1 · R2：作者填的「章节标题示例」（一行一条）。非空且本地正则没认出章节时，
   *  先走 AI 边界识别（aiTasks/bookBreakSplit）；识别失败回退本地结果，绝不阻塞拆书 */
  titleSamples?: string
  /**
   * 是否把切分结果写入正文编辑的卷/章（**默认 true**）。
   * 关掉即退化成旧行为：只抽设定、不动正文。
   */
  persistToChapters?: boolean
  /** 无卷结构时用的卷名（默认「导入原文」） */
  volumeTitle?: string
  /**
   * 末尾是否汇总**全书级设定**（表单型：作品信息 / 世界设定 / 力量体系 …，**默认 true**）。
   * 它比逐章抽取多一次模型调用（几十秒），但这是需求里点名要覆盖的四类之一；
   * 不想要就在面板上关掉。
   */
  summarizeForms?: boolean
  /**
   * 末尾是否**整理关系**（人物关系 / 势力关系 两张表，**默认 true**）。
   *
   * 为什么默认开：关系是作者最难手工补的一块 —— 逐章抽取天然产不出来（见 `relations.ts`
   * 与 BOOKBREAK_STAGES 里的说明），而这两张表又是防「关系失忆 / 泄密穿帮」的底座。
   * 代价要如实说：**两张表各一次模型调用**，比逐章抽取便宜但多等一会儿；不想要就关掉。
   */
  organizeRelations?: boolean
  /**
   * 「整理关系」的材料上限（界面可调；缺省用推荐值）。
   * 参数与每项的推荐理由见 `relationMaterial.ts` —— 材料太小时关系召回会掉，
   * 太大时又会撞模型窗口（静默截断），所以给作者一个显式的旋钮。
   */
  relationMaterial?: Partial<RelationMaterialLimits>
  /** 中止信号（界面的「中止」按钮接它） */
  signal?: AbortSignal
  /**
   * 模型/提示来源的短标识（如「服务商名/模型名」），只记在任务头里供核对，**不含端点与密钥**。
   */
  modelTag?: string
  /** 「只重试失败单元」（3.3.3 · A4）：已成功的照常复用，本次只对 failed 单元再发一次请求。 */
  retryFailed?: boolean
  /** 「从头重跑」：先清本任务私有产物，所有单元重新抽（不沿用任何旧结果）。 */
  freshStart?: boolean
  /** 3.9.2 · W1-1：云端抽取期望并发度（1–3，ACP 或本地端点自动锁 1） */
  concurrency?: number
  /** 3.9.2 · W1-3：试跑前 N 个未完成单元（保留全本单元台账以便后续无缝续跑） */
  dryRunUnits?: number
  /** 3.9.2 · W1-2：同步逆向生成章节细纲草稿（默认关，统一进 DraftBundle 经确认落库） */
  extractOutlines?: boolean
  /** 进度回调 */
  onProgress?: (p: FlowProgress) => void
  /** 每抽完一个单元回调一次（界面即时显示抽到了什么） */
  onBatch?: (b: EntityBatch) => void
  /**
   * 续跑：把上次中止时拿到的 `BookBreakResume` 原样传回来。
   * 前序阶段会据此预置产物、`extract` 从已完成的单元之后接着跑。
   */
  resume?: BookBreakResume
  /** 中止时回头交一份续跑信息（界面存住即可显示「继续」） */
  onResume?: (r: BookBreakResume) => void
  /**
   * 3.5.6 · ACP 分支（可选）：给了就只走 Agent —— 章节识别、逐章抽取、设定表汇总、
   * 关系整理四处全部走这一条通道，**不需要 API 模型配置**。
   * 判据与本地校验一律不变：AI 报的行逐字回原文核对、实体字段/枚举校验、引文必须逐字命中。
   */
  acpText?: (prompt: string, call?: { signal?: AbortSignal }) => Promise<string>
}

export interface BookBreakResult {
  split: SplitResult
  /** 原文写入正文的结果（开关关闭或没有可写内容时为 null） */
  persist: PersistResult | null
  batches: EntityBatch[]
  /** 未成功抽取的单元；空结果与请求失败必须分开。 */
  failedUnits: BookBreakFailedUnit[]
  bundle: DraftBundle
  /**
   * 末尾汇总出的**全书级设定**草稿行（每张表单一行；关闭汇总或模型没产出时为空）。
   * 它们**同时已并入 `bundle.rows`**（界面统一勾选/落库）—— 这里单列一份是给面板做文案用
   * （如「另汇总了 3 张表的全书设定」），不参与落库判断，别当成"还没并入"。
   */
  formRows: DraftRow[]
  /**
   * 末尾整理出的**关系草稿行**（人物关系 / 势力关系；关闭或没整理出东西时为空）。
   * 与 `formRows` 同理：**同时也已并入 `bundle.rows`**，这里单列只为面板文案。
   */
  relationRows: DraftRow[]
  /** 关系整理逐表结果（哪张表整理出几条、有没有失败）——面板据此如实交代 */
  relationTabs: RelationTabOutcome[]
  /**
   * 关系整理实际用掉的材料字数（已按上限收口）。
   * 面板要显示它 —— 作者刚调过材料上限，跑完总得看见"调完是多少字"，否则不知道有没有被截断。
   */
  relationMaterialChars: number
  /**
   * 单元台账的本次账目（3.3.3 · P1）。`attached=false` 表示存储不可用、本次进度不会留存 ——
   * 界面必须如实说明，不能显示成"可续跑"。
   */
  /** 整理出的章节细纲草稿行（关闭或试跑时为空；同时已并入 `bundle.rows`） */
  outlineRows?: DraftRow[]
  unitSummary: BookBreakUnitSummary
}

export interface BookBreakUnitSummary {
  attached: boolean
  /** 直接复用已成功结果的单元数 */
  reused: number
  /** 本次实际发起模型请求的单元数 */
  rerun: number
  /** 台账里的旧结果与当前原文/参数对不上、被判过期的单元数 */
  stale: number
  succeeded: number
  total: number
  failed: number
}

const DEFAULT_MAX_UNIT_CHARS = 4000
const DEFAULT_MAX_UNITS = 120

/** 不包含密钥，按原项目、存储及实际控制项绑定断点。 */
export function bookBreakResumeKey(opts: BookBreakOptions): string {
  const limits = opts.relationMaterial
  return JSON.stringify([
    getCurrentProjectId(), storageWriteContext(), opts.maxChunks ?? null, opts.maxUnitChars ?? null,
    opts.maxUnits ?? null, opts.chunkTokens ?? null, opts.titleSamples ?? '', opts.volumeTitle ?? '',
    opts.persistToChapters ?? true, opts.summarizeForms ?? true, opts.organizeRelations ?? true,
    ...(opts.extractOutlines ? [true] : []),
    limits ? [limits.perType ?? null, limits.perEntityChars ?? null, limits.rawHeadChars ?? null, limits.maxChars ?? null, limits.maxRows ?? null] : null,
  ])
}

/** 在装入旧阶段产物之前校验，失效时由作者决定是否从头重跑。 */
export function bookBreakResumeIssue(raw: string, opts: BookBreakOptions, resume: BookBreakResume): string {
  if (typeof resume.sourceText !== 'string' || typeof resume.resumeKey !== 'string') return '旧断点缺少原文或项目校验信息，请选择从头重跑。'
  if (resume.sourceText !== raw) return '原文已变化，不能沿用旧断点。请核对后选择从头重跑。'
  if (resume.resumeKey !== bookBreakResumeKey(opts)) return '项目、存储或拆书参数已变化，不能沿用旧断点。请核对后选择从头重跑。'
  if (!bookBreakResumeOwnerCurrent(resume)) return '断点不属于当前项目或存储空间，请回到原项目核对。'
  if (!Number.isInteger(resume.doneUnits) || resume.doneUnits < 0 || resume.doneUnits > resume.totalUnits) return '断点的处理进度不完整，请核对后选择从头重跑。'
  if (resume.doneUnits > 0) {
    const split = resume.bag?.split as SplitResult | undefined
    if (!split || !Array.isArray(split.chapters)) return '断点缺少原始切分结果，请核对后选择从头重跑。'
    const actual = expandUnits(split.chapters, opts.maxUnitChars ?? DEFAULT_MAX_UNIT_CHARS, opts.maxUnits ?? DEFAULT_MAX_UNITS).units.length
    if (actual !== resume.totalUnits) return '断点与原始切分结果不一致，请核对后选择从头重跑。'
  }
  return ''
}

export function bookBreakResumeOwnerCurrent(resume: BookBreakResume): boolean {
  return !!resume.projectId && resume.projectId === getCurrentProjectId() && resume.storageKey === storageWriteContext()
}

export function initialBookBreakResume(raw: string, opts: BookBreakOptions): BookBreakResume {
  return { bag: {}, from: 'split', doneUnits: 0, totalUnits: 0, batches: [], label: '尚未开始抽取',
    sourceText: raw, resumeKey: bookBreakResumeKey(opts), projectId: getCurrentProjectId(), storageKey: storageWriteContext(), failedUnits: [] }
}

/** 造一个中止错误：让 `flow` 把本阶段记为 cancelled（而不是"失败"） */
function abortError(): Error {
  const e = new Error('已中止')
  e.name = 'AbortError'
  return e
}

/**
 * 拆书任务身份（界面与管线共用**同一个函数**）。
 *
 * 🔴 为什么必须共用：界面若自己拼一份配置（比如漏了默认的 maxUnitChars），
 *    算出的任务 id 与管线写入的完全不同 ⇒ 重启后永远找不到历史进度，
 *    而且失败方式是"看起来没有记录"，没有任何报错。
 */
export function bookBreakExtractIdentity(raw: string, opts: Pick<BookBreakOptions, 'maxChunks' | 'maxUnitChars' | 'maxUnits' | 'chunkTokens' | 'titleSamples'> = {}) {
  return bookBreakIdentity(raw, {
    ...(opts.maxChunks !== undefined ? { maxChunks: opts.maxChunks } : {}),
    ...(opts.chunkTokens !== undefined ? { chunkTokens: opts.chunkTokens } : {}),
    maxUnitChars: opts.maxUnitChars ?? DEFAULT_MAX_UNIT_CHARS,
    maxUnits: opts.maxUnits ?? DEFAULT_MAX_UNITS,
    ...(opts.titleSamples ? { titleSamples: opts.titleSamples } : {}),
  })
}

/** 一个抽取单元：章标题 + 该单元文本 + 所属章序号 */
interface Unit {
  chapterTitle: string
  chapterIndex: number
  text: string
}

/** 把章节展开为抽取单元：超长章节按段落边界细分（避免单次输入超本地窗口被静默截断） */
function expandUnits(chapters: RawChapter[], maxUnitChars: number, maxUnits: number): { units: Unit[]; truncated: boolean } {
  const units: Unit[] = []
  let truncated = false
  for (const ch of chapters) {
    if (units.length >= maxUnits) { truncated = true; break }
    if (ch.text.length <= maxUnitChars) {
      units.push({ chapterTitle: ch.title, chapterIndex: ch.index, text: ch.text })
      continue
    }
    for (const c of chunkText(ch.text, { chunkTokens: maxUnitChars })) {
      if (units.length >= maxUnits) { truncated = true; break }
      units.push({ chapterTitle: ch.title, chapterIndex: ch.index, text: c.text })
    }
    if (truncated) break
  }
  return { units, truncated }
}

/**
 * 续跑判定（纯函数，便于单测）：这次该从第几个抽取单元开始、要用哪些已有批次。
 *
 * 三种结果：
 * - `fresh`       首次运行（没有断点）→ 从头跑，无种子批次
 * - `resume`      断点有效 → 从 `doneUnits` 之后接着跑，装回上次抽好的批次
 * - `invalidated` 🔴 **断点失效**：上次抽了 N 块、这次切出来的单元数却不是 N —— 说明**原文改过了**。
 *                 继续按旧下标接下去会让抽出的内容与章节整体错位，所以**从零重抽**（宁慢勿错）。
 *
 * 🔴 返回的种子批次是**深拷贝**：直接交出 `resume.batches` 的引用会让抽取过程污染界面存的那份断点，
 *    下次续跑就带着上一次的中间态（表现在"越续越乱"）。
 */
export function planResume(
  unitsLen: number,
  resume?: BookBreakResume,
): { start: number; seedBatches: EntityBatch[]; reason: 'fresh' | 'resume' | 'invalidated' } {
  if (!resume || resume.doneUnits <= 0) return { start: 0, seedBatches: [], reason: 'fresh' }
  if (resume.totalUnits !== unitsLen) return { start: 0, seedBatches: [], reason: 'invalidated' }
  return {
    start: Math.min(resume.doneUnits, unitsLen),
    seedBatches: (resume.batches ?? []).map(b => ({ ...b, entities: [...b.entities] })),
    reason: 'resume',
  }
}

/**
 * 跑完整拆书管线。
 * @returns 结果；**返回 null 表示被中止**（此时不产出草稿，调用方据此提示）
 */
export async function runBookBreak(raw: string, opts: BookBreakOptions = {}): Promise<BookBreakResult | null> {
  const resumeKey = bookBreakResumeKey(opts)
  const projectId = getCurrentProjectId(), storageKey = storageWriteContext()
  if (opts.resume) {
    const issue = bookBreakResumeIssue(raw, opts, opts.resume)
    if (issue) throw new Error(issue)
  }
  const maxUnitChars = opts.maxUnitChars ?? DEFAULT_MAX_UNIT_CHARS
  const maxUnits = opts.maxUnits ?? DEFAULT_MAX_UNITS
  /** 本次拆书归属的项目：全程固定，避免中途切书后草稿按另一本书的模板落点 */
  const pid = getCurrentProjectId()
  /** 阶段内断点：已完成多少个抽取单元（extract 每处理完一个就更新） */
  let doneUnits = opts.resume?.doneUnits ?? 0
  /** 本次切分出的单元总数 —— 中止时交回界面，用于"改了原文就别续跑"的校验 */
  let totalUnits = 0
  /** 已抽到的批次。跨阶段保留：中止时它就是续跑的起点（阶段没跑完时 bag 里是没有它的） */
  let partialBatches: EntityBatch[] = (opts.resume?.batches ?? []).map(b => ({ ...b, entities: [...b.entities] }))
  let failedUnits: BookBreakFailedUnit[] = (opts.resume?.failedUnits ?? []).map(unit => ({ ...unit }))
  /** 单元台账句柄（存储不可用时为 null：本次只在内存里跑，不留断点） */
  let ledgerHandle: BookBreakTaskHandle | null = null
  /**
   * 🔴 读句柄必须走这个函数：`ledgerHandle` 只在 extract 闭包里被赋值，TS 的控制流分析
   *    在闭包外会把它一直窄化成 `null`（直接 `if (ledgerHandle)` 会得到 never）。
   */
  const currentLedger = (): BookBreakTaskHandle | null => ledgerHandle
  /** 本次台账账目（界面据此如实说明"复用了几块、重跑了几块"） */
  let unitSummary: BookBreakUnitSummary = {
    attached: false, reused: 0, rerun: 0, stale: 0, succeeded: 0, total: 0, failed: 0,
  }

  const flow = createFlow(BOOKBREAK_STAGES, {
    ...(opts.onProgress ? { onProgress: opts.onProgress } : {}),
    ...(opts.signal ? { signal: opts.signal } : {}),
    // 续跑：把上次已完成阶段的产物预置进 bag，那些阶段就不必重跑
    ...(opts.resume?.bag ? { bag: opts.resume.bag } : {}),
  })

  flow.on('split', async (ctx: StageCtx) => {
    const r = splitNovelText(raw, {
      ...(opts.maxChunks !== undefined ? { maxChunks: opts.maxChunks } : {}),
      ...(opts.chunkTokens !== undefined ? { chunkTokens: opts.chunkTokens } : {}),
    })
    // 2.6.1 · R2：本地正则没认出章节 + 作者填了标题示例 → 先走 AI 边界识别（拍板：示例优先于字数兜底）。
    // AI 报的行在 aiSplit.applyAiSplit 里逐字回原文核对，命中 <2 整体弃用 —— 失败就保持本地字数兜底结果。
    const samples = (opts.titleSamples ?? '').split('\n').map(s => s.trim()).filter(Boolean)
    if (r.mode === 'chunks' && samples.length > 0) {
      ctx.report(1, '本地规则未识别到章节，按示例用 AI 识别章节边界…')
      try {
        // 🔴 `onToken` 同时就是**流式开关**（与下面 extract / worldview 两处同口径）：
        //    不传 ⇒ 这个请求走非流式，而它吃的是整篇原文采样，很容易撞 180s 总超时墙。
        //    顺手把已收字节报到节点时间线上，避免进度卡在一行不动。
        let splitGot = 0
        let splitReported = 0
        // 🔴 采样上限**读预算表**（2026-10-10 六维审计 P2）：原先这里恒用 aiSplit 里的出厂
        //    7500 字，而 `WRITER_BUDGET_KINDS['bookbreak-split']` 登记的 0.75 系数无人读取 ——
        //    作者把基准调大（接云端大窗口）时拆书采样不会跟着放大，登记值纯属摆设。
        const splitBudget = await writerBudgetFor('bookbreak-split')
        const aiLines = await aiBookBreakSplitChapters({
          sampleText: sampleTextForSplit(raw, splitBudget),
          samples,
          ...(opts.signal ? { signal: opts.signal } : {}),
          ...(opts.acpText ? { acpText: opts.acpText } : {}),
          onToken: d => {
            splitGot += d.length
            if (splitGot - splitReported < 120 && splitGot < 4096) return
            splitReported = splitGot
            ctx.report(1, `AI 按示例识别章节边界… 已收到 ${splitGot} 字`)
          },
        })
        const aiRes = applyAiSplit(raw, aiLines, opts.maxChunks !== undefined ? Math.max(1, opts.maxChunks) : 60)
        if (aiRes) {
          ctx.report(1, `AI 按示例识别到 ${aiRes.chapters.length} 章`)
          return aiRes
        }
        ctx.report(1, 'AI 识别结果与原文核对未通过，保持按字数分块处理')
      } catch (e) {
        if (isCancelled(e)) throw e
        // AI 切分失败不挡拆书 —— 字数兜底的结果已经在手上，如实上报原因即可
        ctx.report(1, `AI 识别失败（${e instanceof Error ? e.message.slice(0, 60) : '未知原因'}），保持按字数分块处理`)
      }
    }
    ctx.report(1, r.mode === 'chapters' ? `识别到 ${r.chapters.length} 章` : `未识别到章节，按 ${r.chapters.length} 块处理`)
    return r
  })

  // ② 写入正文：把原文结构同步进「正文编辑」（老大要求"切分后立刻看到卷/章框架"）。
  //    纯 IO、不调模型，所以放在抽取之前 —— 用户马上能在正文编辑里翻着看，
  //    而不是等几十分钟抽完才见到东西。
  flow.on('persist', async (ctx: StageCtx) => {
    const sp = ctx.bag.split as SplitResult
    if (opts.persistToChapters === false) {
      ctx.report(1, '已关闭「写入正文」，跳过')
      return null
    }
    const plan = planVolumes(sp, opts.volumeTitle !== undefined ? { volumeTitle: opts.volumeTitle } : {})
    if (!plan.chapterCount) { ctx.report(1, '没有可写入的正文'); return null }
    const total = plan.chapterCount
    ctx.report(0.05, `准备写入 ${plan.volumes.length} 卷 / ${total} 章…`)
    const r = await persistSplitToChapters(sp, {
      ...(opts.volumeTitle !== undefined ? { volumeTitle: opts.volumeTitle } : {}),
      ...(opts.signal ? { signal: opts.signal } : {}),
      onProgress: (done, n) => ctx.report(done / Math.max(1, n), `已写入 ${done}/${n} 章`),
    })
    if (r.alreadyImported) { ctx.report(1, '检测到已导入过同一本书，已跳过（避免重复建卷）'); return r }
    ctx.report(1, r.aborted ? `已写入 ${r.chaptersCreated} 章（中止）` : `已写入 ${r.volumes.length} 卷 ${r.chaptersCreated} 章`)
    return r
  })

  flow.on('extract', async (ctx: StageCtx) => {
    const sp = ctx.bag.split as SplitResult
    const { units, truncated } = expandUnits(sp.chapters, maxUnitChars, maxUnits)
    totalUnits = units.length

    // ── 单元台账（3.3.3 · P1 / A4 + B3）────────────────────────────────────────
    // 身份 = 原文指纹 + 抽取配置 + 协议版本。原文或参数一变就是另一个任务，旧结果不会被错用。
    const identity = bookBreakExtractIdentity(raw, {
      ...(opts.maxChunks !== undefined ? { maxChunks: opts.maxChunks } : {}),
      ...(opts.chunkTokens !== undefined ? { chunkTokens: opts.chunkTokens } : {}),
      maxUnitChars,
      maxUnits,
      ...(opts.titleSamples ? { titleSamples: opts.titleSamples } : {}),
    })
    const mode: UnitRunMode = opts.freshStart ? 'fresh' : opts.retryFailed ? 'retry-failed' : 'resume'
    if (!ledgerHandle) {
      // 🔴 存储不可用时返回 null（只降级为"本次不留断点"）；配额超限会抛错让任务停下。
      ledgerHandle = await openBookBreakTask({
        identity,
        totalUnits,
        modelTag: opts.modelTag ?? '',
        label: `0/${totalUnits}`,
        ...(opts.freshStart ? { freshStart: true } : {}),
      })
    }

    const descriptors = units.map((u, i) => ({
      index: i,
      textFingerprint: textFingerprint(u.text),
      chapterTitle: u.chapterTitle,
    }))
    const plan: UnitPlan | null = ledgerHandle
      ? planUnitRun({ units: descriptors, existing: await ledgerHandle.units(), identity, mode })
      : null

    // 旧的内存断点仍在（降级模式 / 兼容）。有台账时**以台账为准**：它按单元键判定，比"已完成 N 块"精确。
    const legacy = planResume(units.length, opts.resume)
    const start = plan ? 0 : legacy.start
    if (!plan) {
      if (legacy.reason !== 'resume') { doneUnits = 0; partialBatches = []; failedUnits = [] }
    }

    // 同章被细分成多块时，合并进同一个 EntityBatch（章标题/章号一致）
    const perChapter = new Map<number, EntityBatch>()
    let knownNamesCache: string[] = []
    let knownNamesDirty = true
    const sortedBatches = () => [...perChapter.values()].sort((a, b) => a.index - b.index)
    const pushEntities = (chapterIndex: number, title: string, entities: ExtractedEntity[]) => {
      if (!entities.length) return
      const b = perChapter.get(chapterIndex)
      if (b) b.entities.push(...entities)
      else perChapter.set(chapterIndex, { source: title, index: chapterIndex, entities: [...entities] })
      if (knownNamesCache.length < 80) knownNamesDirty = true
      opts.onBatch?.(perChapter.get(chapterIndex) as EntityBatch)
    }

    if (plan && ledgerHandle) {
      // 已成功单元直接装回（**不调模型**）；它们的章内顺序与原文一致，所以合并结果与一次跑完等价
      const known = new Map((await ledgerHandle.units()).map(u => [u.index, u]))
      for (const idx of plan.reuse) {
        const rec = known.get(idx)
        if (!rec || !Array.isArray(rec.result)) continue
        pushEntities(units[idx].chapterIndex, units[idx].chapterTitle, rec.result as ExtractedEntity[])
      }
      if (plan.reuse.length) {
        ctx.report(plan.reuse.length / Math.max(1, units.length), `复用 ${plan.reuse.length}/${units.length} 个已成功单元，本次补 ${plan.run.length} 个`)
      }
      if (plan.stale.length) {
        ctx.report(plan.reuse.length / Math.max(1, units.length), `有 ${plan.stale.length} 个旧结果与当前原文/参数不一致，已作废重跑`)
      }
    } else {
      for (const b of legacy.seedBatches) perChapter.set(b.index, b)
    }
    let entityCount = [...perChapter.values()].reduce((n, b) => n + b.entities.length, 0)
    const rawRunList = plan ? plan.run : Array.from({ length: Math.max(0, units.length - start) }, (_, k) => start + k)
    const dryCap = opts.dryRunUnits && opts.dryRunUnits > 0 ? Math.trunc(opts.dryRunUnits) : 0
    const runList = dryCap > 0 ? rawRunList.slice(0, dryCap) : rawRunList
    if (start > 0) {
      ctx.report(start / Math.max(1, units.length), `续跑：已完成 ${start}/${units.length} 块，从第 ${start + 1} 块接着抽`)
    }

    const utilityProvider = opts.acpText ? null : await requireProviderFor('utility').catch(() => null)
    const concurrency = resolveBookBreakConcurrency({
      acp: Boolean(opts.acpText),
      ...(utilityProvider?.baseUrl ? { baseUrl: utilityProvider.baseUrl } : {}),
      ...(opts.concurrency !== undefined ? { requested: opts.concurrency } : {}),
    })

    let ledgerChain: Promise<void> = Promise.resolve()
    const enqueueLedger = <R,>(fn: () => Promise<R>): Promise<R> => {
      const p = ledgerChain.then(fn, fn)
      ledgerChain = p.then(() => undefined, () => undefined)
      return p
    }

    /** 本次真正写成功的单元数（台账口径；不含复用） */
    let settledThisRun = 0
    let finishedInBatch = 0

    try {
      await runBoundedPool(runList, concurrency, async i => {
      if (ctx.signal.aborted) return
      const u = units[i]
      const meta = { index: i, key: bookBreakUnitKey(identity, i, u.text), chapterTitle: u.chapterTitle }
      ctx.report(
        (plan ? plan.reuse.length + finishedInBatch : i) / Math.max(1, units.length),
        `${u.chapterTitle}（${i + 1}/${units.length}${concurrency > 1 ? ` · ${concurrency}并发` : ''}）`,
      )
      if (ledgerHandle) await enqueueLedger(() => ledgerHandle!.beginUnit(meta))
      let got = 0
      let reported = 0
      if (knownNamesDirty && knownNamesCache.length < 80) {
        knownNamesCache = collectKnownEntityNames(perChapter.values())
        knownNamesDirty = false
      }
      const step = await aiExtractSettingEntitiesWithStatus(u.text, u.chapterTitle, {
        signal: ctx.signal,
        ...(opts.acpText ? { acpText: opts.acpText } : {}),
        ...(knownNamesCache.length ? { knownNames: knownNamesCache } : {}),
        onToken: d => {
          got += d.length
          if (got - reported < 120 && got < 4096) return
          reported = got
          ctx.report(
            ((plan ? plan.reuse.length + finishedInBatch : i) + 0.5) / Math.max(1, units.length),
            `${u.chapterTitle}（${i + 1}/${units.length}）· 已收到 ${got} 字`,
          )
        },
      })
      if (step.state === 'cancelled') {
        if (ledgerHandle) await enqueueLedger(() => ledgerHandle!.cancelUnit(meta))
        throw abortError()
      }
      finishedInBatch++
      if (step.state !== 'completed') {
        const reason = step.errorCode ?? step.state
        if (ledgerHandle) await enqueueLedger(() => ledgerHandle!.failUnit(meta, reason))
        failedUnits.push({ unit: i + 1, chapterTitle: u.chapterTitle, reason })
        return { rateLimited: isRateLimitReason(reason) }
      }
      const entities = step.result?.data ?? []
      if (ledgerHandle) await enqueueLedger(() => ledgerHandle!.settleUnit(meta, entities))
      settledThisRun++
      entityCount += entities.length
      pushEntities(u.chapterIndex, u.chapterTitle, entities)
      doneUnits = plan ? (plan.reuse.length + settledThisRun) : (settledThisRun + start)
      }, ctx.signal)
    } finally {
      partialBatches = sortedBatches()
    }
    if (ctx.signal.aborted) throw abortError()

    const batches = partialBatches
    if (ledgerHandle && plan) {
      const records = await ledgerHandle.units()
      const counts = countUnits(records, units.length)
      // 失败清单以**台账**为准：这样重试后已成功的单元不会继续挂在"未成功"里
      failedUnits = records
        .filter(u => u.status === 'failed')
        .map(u => ({ unit: u.index + 1, chapterTitle: u.chapterTitle, ...(u.failure ? { reason: u.failure } : {}) }))
      doneUnits = counts.succeeded
      unitSummary = {
        attached: true,
        reused: plan.reuse.length,
        rerun: runList.length,
        stale: plan.stale.length,
        succeeded: counts.succeeded,
        total: units.length,
        failed: counts.failed,
      }
    } else {
      unitSummary = {
        attached: false,
        reused: 0,
        rerun: runList.length,
        stale: 0,
        succeeded: Math.max(0, doneUnits),
        total: units.length,
        failed: failedUnits.length,
      }
    }
    const note = truncated ? `（已达到上限 ${maxUnits} 块，剩余未处理）` : ''
    const reuseNote = unitSummary.reused ? `，复用 ${unitSummary.reused} 个已成功单元` : ''
    const failNote = failedUnits.length ? `，${failedUnits.length} 个单元未成功` : ''
    ctx.report(1, `${start > 0 ? '续跑后' : ''}共抽到 ${entityCount} 条实体${reuseNote}${failNote}${note}`)
    return batches
  })

  flow.on('draft', async (ctx: StageCtx) => {
    const batches = (ctx.bag.extract as EntityBatch[]) ?? []
    ctx.report(0.2)
    const bundle = await buildDraftBundle(batches, { rawText: raw, ...(pid ? { pid } : {}) })
    ctx.report(1, `整理出 ${bundle.stats.total} 条草稿`)
    return bundle
  })

  // ⑤ 汇总全书级设定（表单型）：吃前面抽出的实体 + 开篇样本，末尾**一次**收敛成一份档案。
  //    产出与条目型草稿同构的 DraftRow（每张表一行）→ 复用同一套勾选 / 预览 / 落库界面，
  //    作者不必"在 A 处确认条目、再到 B 处确认世界观"。
  flow.on('worldview', async (ctx: StageCtx) => {
    if (opts.summarizeForms === false) { ctx.report(1, '已关闭「汇总全书级设定」，跳过'); return null }
    const batches = (ctx.bag.extract as EntityBatch[]) ?? []
    const material = buildFormMaterial(batches, raw)
    if (!material.trim()) { ctx.report(1, '没有可用于汇总的材料，跳过'); return null }
    ctx.report(0.15, '汇总全书级设定…')
    let got = 0
    let reported = 0
    const values = await aiSummarizeFormSettings(material, {
      role: 'review',
      ...(opts.signal ? { signal: opts.signal } : {}),
      ...(opts.acpText ? { acpText: opts.acpText } : {}),
      // 收字回调同时就是**流式开关**（不传会撞 180s 总超时墙）
      onToken: d => {
        got += d.length
        if (got - reported < 400 && got < 8192) return
        reported = got
        ctx.report(0.6, `汇总全书级设定… 已收到 ${got} 字`)
      },
    })
    const rows = formDraftRows(values)
    ctx.report(1, rows.length ? `汇总出 ${rows.length} 张表的全书设定` : '模型没有产出可用的全书级设定')
    return rows
  })

  // ⑥ 整理关系（人物关系 / 势力关系）：**逐章抽取产不出来的那一块**，末尾一次收敛。
  //    产出的行与其它草稿同构 → 并进同一份 bundle，作者在一个界面里勾选、一次落库。
  flow.on('relations', async (ctx: StageCtx) => {
    if (opts.organizeRelations === false) { ctx.report(1, '已关闭「整理关系」，跳过'); return null }
    const batches = (ctx.bag.extract as EntityBatch[]) ?? []
    if (!batches.length) { ctx.report(1, '没有可依据的实体，跳过'); return null }
    ctx.report(0.05, '整理人物关系与势力关系…')
    const r = await buildRelationDrafts({
      batches,
      rawText: raw,
      ...(opts.relationMaterial ? { limits: opts.relationMaterial } : {}),
      ...(opts.signal ? { signal: opts.signal } : {}),
      ...(opts.acpText ? { acpText: opts.acpText } : {}),
      onProgress: (ratio, detail) => ctx.report(ratio, detail),
    })
    const failed = r.perTab.filter(t => t.note)
    const dropped = r.perTab.reduce((n, t) => n + t.dropped, 0)
    const unproven = r.perTab.reduce((n, t) => n + t.unproven, 0)
    // 失败要如实说，并给出**可走的路**：表格页的「AI 整理」还能再补（那边可以自己指定章节）
    const note = failed.length ? `；${failed.map(t => `《${t.tabName}》失败`).join('、')}（可到该表用「AI 整理」重试）` : ''
    const dnote = dropped + unproven > 0
      ? `；另有 ${dropped + unproven} 条被丢掉（名字不在角色卡 / 势力名单里，或给不出原文依据 —— 多半是模型把势力、地点当成了人物，或凭空编了关系）`
      : ''
    ctx.report(1, r.rows.length ? `整理出 ${r.rows.length} 条关系${dnote}${note}` : `没有可新增的关系${dnote}${note}`)
    return r
  })

  const res = await flow.run(opts.resume?.from)

  // 🔴 这里必须经过 `currentLedger()`：直接读 `ledgerHandle` 会被 TS 窄化成 `null`（见其声明处）。
  const activeLedger = currentLedger()
  if (activeLedger) {
    try {
      const records = await activeLedger.units()
      const counts = countUnits(records, totalUnits)
      unitSummary = {
        ...unitSummary, attached: true,
        succeeded: counts.succeeded, total: totalUnits, failed: counts.failed,
      }
      const allOk = totalUnits > 0 && counts.succeeded === totalUnits
      const status: TaskHeadStatus = res.status === 'done' && allOk
        ? 'done'
        : (res.status === 'cancelled' ? 'interrupted' : 'pending')
      const label = totalUnits
        ? `已成功 ${counts.succeeded}/${totalUnits}${counts.failed ? ` · 失败 ${counts.failed}` : ''}${counts.cancelled ? ` · 已取消 ${counts.cancelled}` : ''}`
        : '未切分出抽取单元'
      await activeLedger.finish(status, label)
    } catch (e) {
      // 执行权已被另一个窗口接管：结果照常返回，但**不写终态**（那边按自己的进度收尾）
      console.warn('[bookbreak] 任务终态未写入（执行权已转移）：', e)
    }
  }

  if (res.status === 'cancelled' || res.status === 'error') {
    // 交回续跑信息：已完成到哪个阶段 + **阶段内断点**（已抽完多少块、已抽到哪些批次）
    opts.onResume?.({
      bag: res.bag,
      from: firstUnfinishedStage(res.progress),
      doneUnits,
      totalUnits,
      batches: partialBatches,
      label: totalUnits ? `已完成 ${doneUnits}/${totalUnits} 个抽取单元` : '已完成部分阶段',
      sourceText: raw,
      resumeKey,
      projectId,
      storageKey,
      failedUnits,
    })
    if (res.status === 'cancelled') return null
    throw new Error(res.error ?? '拆书失败')
  }

  const base = res.bag.draft as DraftBundle
  const formRows = (res.bag.worldview as DraftRow[] | null) ?? []
  const relationRes = (res.bag.relations as RelationDraftResult | null) ?? null
  const relationRows = relationRes?.rows ?? []
  const splitRes = res.bag.split as SplitResult
  let outlineRows: DraftRow[] = []
  if (opts.extractOutlines && !opts.dryRunUnits && splitRes.chapters.length && !opts.signal?.aborted) {
    outlineRows = await buildReverseOutlineDrafts({
      units: splitRes.chapters.map(ch => ({ index: ch.index, title: ch.title, text: ch.text })),
      ...(opts.signal ? { signal: opts.signal } : {}),
      ...(opts.acpText ? { acpText: opts.acpText } : {}),
    })
  }
  const merged = [...base.rows, ...formRows, ...relationRows, ...outlineRows]
  return {
    split: splitRes,
    persist: (res.bag.persist as PersistResult | null) ?? null,
    batches: (res.bag.extract as EntityBatch[]) ?? [],
    failedUnits,
    // 汇总出的表单行与整理出的关系行**并进同一份 bundle**：作者在一个界面里勾选、确认、落库。
    // 顺序＝界面分组顺序：实体 → 全书设定表单 → 人物关系/势力关系 → 章节细纲。
    bundle: merged.length === base.rows.length ? base : bundleOf(merged),
    formRows,
    relationRows,
    outlineRows,
    relationTabs: relationRes?.perTab ?? [],
    relationMaterialChars: relationRes?.materialChars ?? 0,
    unitSummary,
  }
}

/**
 * 只做切分（供界面「预览切分」按钮用）—— 不消耗任何模型调用。
 * 让用户在真正开抽之前先看「识别到几章、多少字」，避免粘错文本白跑一轮。
 */
export function previewSplit(raw: string, opts: { maxChunks?: number } = {}): SplitResult {
  return splitNovelText(raw, opts)
}

/** 估算抽取调用次数（界面在开抽前告诉用户"要跑 N 次"，避免过程中莫名等待） */
export function estimateCalls(sp: SplitResult, maxUnitChars = DEFAULT_MAX_UNIT_CHARS, maxUnits = DEFAULT_MAX_UNITS): number {
  let n = 0
  for (const ch of sp.chapters) n += Math.max(1, Math.ceil(ch.text.length / maxUnitChars))
  return Math.min(n, maxUnits)
}
