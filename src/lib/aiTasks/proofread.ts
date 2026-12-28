// ============ AI 任务层 · 校对（文字层 / 逻辑层） ============
// 2026-09-19 结构优化 D1：自 aiTasks.ts 拆出（原 #4 段）。
// 2026-09-20 拆分（老大要求）：原先一个 `aiProofread` 混查「错别字 / 语病 / 逻辑 / 设定矛盾 / 标点」，
//   两个代价：
//     ① **慢** —— 文字层本来不需要设定资料，却每块都带 6000 字设定，白烧 prompt 与等待时间；
//     ② **糙** —— 五类问题挤在一个提示词里，注意力被摊薄，错别字语病的检出量明显低于同类工具。
//   现在拆成两条独立任务、两条独立提示词：
//     · 文字层（`aiProofreadText`）只读本章正文 → 更快；
//     · 逻辑层（`aiProofreadLogic`）才读设定资料 → 更准。
//
// 🔴 两条硬约束（改提示词时别破）：
//   ① `quote` 必须逐字照抄原文 —— 前端靠 `text.indexOf(chunk)` 在**原文**里精确定位，
//      定位不到的条目会被直接丢弃（作者点了也改不了），见 promptGuard 的说明。
//   ② 提示词里**不写 markdown 星号**：模型会模仿输出格式，正文里就会混进 `**`。
//      要强调就用「」（本项目文案规范同此）。
import { chat, requireProviderFor, isCancelled, CHAT_TIMEOUT_MS, composeSystemPrompt } from '@/lib/ai'
import { parseObjectArray, parsePlainObject, stripCodeFence, asText } from '@/lib/ai/aiParse'
import { authorBlock, newAuthorFence } from '@/lib/ai/promptGuard'
import { stripEmphasis } from '@/lib/storage/mdLite'
import { longStream } from '@/lib/aiTasks/stream'
import type { PromptDef } from '@/lib/ai/promptSettings'
import { acpJsonInstruction, decodeAcpIssues } from '@/lib/agentHost/acpStructured'
import { isAcpCancelled } from '@/lib/agentHost/acpGate'

// ---------- 校对 · 文字层（错别字 / 语病 / 标点） ----------

/**
 * 文字层提示词。
 *
 * 判据从「宁可少报，不可误报」改成「先找出来、由作者判断」—— 2026-09-20 老大反馈：
 * 同一段文字，同类工具挑出的错别字与语病明显更多，人工核实后**确实是真错**。
 * 说明原来的判据太保守（模型把"我拿不准"直接当成了"不报"）。
 * 现在改成：读起来确实有错或高度可疑就报，犹豫的在 why 里注明「疑似」。
 * 但"不许编造"这条反而要写得更硬 —— 放宽判据最怕的就是开始瞎报，
 * 而瞎报的条目 quote 在正文里定位不到、会被系统直接丢掉，等于白烧一轮 token。
 */
let PROOFREAD_TEXT_SYS = `你是中文出版级的文字校对员，负责逐字逐句校对一份中文网络小说正文。
你只处理「文字本身的错误」：不评论情节、不评价文笔、不提写作建议、不做润色改写。

【必须逐句读完】
不许跳读、不许只看开头结尾、不许只挑最显眼的几处。逐字比对相邻字词，是发现错别字与
多字漏字的唯一办法。整段读起来顺不顺，要真读一遍才知道。

【检查范围】
1. 错别字
   · 同音 / 近音字：的｜地｜得、在｜再、做｜作、末｜未、已｜己、象｜像｜相、需｜须、
     帐｜账、带｜戴、以｜已、即｜既、拣｜捡、爆发｜暴发、以至｜以致 …
   · 形近字：戊｜戌｜戍、辨｜辩｜辫、己｜已｜巳、抢｜抡、第｜笫、侯｜候 …
   · 偏旁写错、生造词（把一个词的两半写混，如「犹豫」写成「犹预」）。
2. 多字 / 漏字 / 词序颠倒
   · 读到不通顺处就逐字比对：「他走进走进了房间」「把剑拔出来剑鞘」「一一年」。
3. 语病
   · 成分残缺（缺主语 / 缺谓语 / 缺宾语）、搭配不当（动词与宾语不搭、量词不合）、
     句式杂糅（一句话里塞了两套结构）、语序混乱、关联词误用（「因为…所以」与「虽然…但是」混用）、
     指代不明（他 / 她 / 它 / 这 / 那 指谁不清）、明显重复啰嗦。
4. 标点
   · 中英标点混用（半角 , . ? ! 出现在中文句子里）、引号 / 书名号 / 括号不成对、
     逗号一路连缀到段末、句末缺标点、省略号写成「。」重复或半角三点、破折号写成两个减号。
5. 专有名词「前后不一致」
   · 同一段里同一个人 / 地名 / 功法 / 势力出现两种写法（如「青岚宗」与「青岚派」混用）。

【判据 —— 先找出来，再由作者判断】
· 只要读起来确实有错或高度可疑就报，不要因为「也许是作者有意为之」而放过；
  这种犹豫的条目，在 why 里注明「疑似」并写清理由。
· 绝不许编造：不许把正确的字当成错的，不许为了凑数硬造条目。
· ⚠️ 本次没有给你设定资料，所以只报「同一段内写法不一致」这类可自查的问题，
  不要报「这个人名看起来不像中文名」这类需要外部依据的猜测。
· 区分叙述腔与角色口语：引号对话内的刻意口语、方言、倒装或情绪化断句（如「他妈的，走了。」「别，别过来……」）若贴合语境与声口，不要误判成「语病」。
· 同一处只报一次；同一类错误出现在多处，每处单独列一条，不要合并成一条。

【输出】
- 返回一个 JSON 对象，外壳固定为 {"schemaVersion":1,"issues":[…]}；没有问题时 issues 给空数组。
- issues 的每个元素必须写明 kind，二选一：
  · kind 为「replacement」：你已经能确定改成什么时才用；必须另给 replacement 字段，写「quote 对应位置改好后的完整片段」，长度尽量与 quote 接近。
  · kind 为「suggestion」：你判断确有疑问、但无法在不改作者原意的前提下直接改写时用；把说明写进 suggestion 字段，不要给 replacement。
- replacement 必须非空，且不能与 quote 完全相同；做不到就改用 suggestion。
- 每条还要有 type 与 why：元素形如 {"kind":"replacement","type":"错别字","quote":"原文片段","replacement":"改后的片段","why":"简短原因"}。
- quote 必须逐字照抄原文（含标点，6~40 字，能唯一定位），一个字都不许改、不许省略中间内容 —— 程序要靠它在正文里找到位置。
- type 只能是：错别字 / 语病 / 标点。
- 只输出这个 JSON 对象，不要解释、不要 markdown 代码块标记。`

// ---------- 校对 · 逻辑层（逻辑 / 设定矛盾） ----------

/**
 * 逻辑层提示词。
 *
 * 与文字层的分工要在提示词里写明 —— 否则模型会把"错别字"也顺手报一遍，
 * 两条任务的结果就重叠了，作者在界面上看到同一处被报两遍。
 */
let PROOFREAD_LOGIC_SYS = `你是中文网络小说的一致性审校员，负责检查上下文逻辑与既有设定的冲突。
你不处理错别字、语病、标点（那是另一道校对的事），只判「讲不讲得通、跟设定冲不冲突」。

【必须逐句读完】，并把本段内部的前后文与给出的设定资料放在一起对照。

【检查范围】
1. 前后矛盾：同一件事、同一个人的年龄 / 伤势 / 境界 / 位置 / 已知信息在本段内互相冲突。
2. 时间与空间错乱：白天黑夜颠倒、季节对不上、两地距离或行程不可能、路线对不上。
3. 设定矛盾：与设定资料冲突 —— 姓名、称谓（师父 / 师叔 / 长老）、境界层级、势力归属、
   器物来历与能力上限、已发生事件的时间与结果。
4. 器物、伤势与知情边界：已损毁或交出的器物无交代复现、重伤状态突然无交代痊愈、能力忽然失效或生效无因果；人物提前知晓尚未发生或超出信息渠道的秘密（穿帮）。
5. 行为动机断裂与强行降智：人物做了与他的处境、性格城府或已知信息明显不符的事（例如反派无缘由向主角自曝底牌、老谋深算者无因掉以轻心放走死敌），且文中没有任何交代。

【判据】
· 输出前自检一遍：只报能指着具体文字与给定设定说清冲突点的问题，绝不编造或臆测。
· 与设定资料冲突时，why 里要写明「与设定资料的哪一条冲突」，并引用其内容。
· 同一处只报一次；多处要分别列条。

【输出】
- 返回一个 JSON 对象，外壳固定为 {"schemaVersion":1,"issues":[…]}；没有问题时 issues 给空数组。
- issues 的每个元素必须写明 kind，二选一：
  · kind 为「replacement」：只有「替换掉这段引文就能消除矛盾、且不会改坏情节」时才用；必须另给 replacement 字段，写改好后的完整片段。
  · kind 为「suggestion」：无法在不改情节的前提下改好时用 —— 把「建议怎么改」写进 suggestion 字段。它只是一句话建议，程序不会拿它替换正文，所以不要给 replacement，也不要把建议写进 replacement。
- 每条还要有 type 与 why：元素形如 {"kind":"suggestion","type":"逻辑","quote":"原文片段","suggestion":"解释人物改变决定的原因","why":"本段缺少动机过渡"}。
- quote 必须逐字照抄原文（含标点，6~40 字，能唯一定位），一个字都不许改。
- type 只能是：逻辑 / 设定矛盾。
- 只输出这个 JSON 对象，不要解释、不要 markdown 代码块标记。`

/**
 * 校对结果的两种性质 —— 3.2.3 · R1 的根因就在这里。
 *
 * 旧协议只有一个 `fix` 字段：模型能直接改写时它是替换文本，改不动时它被提示词允许写成
 * 「一句修改建议」，而界面不看区别、一律拿 `fix` 去替换正文 ⇒ **建议句被当成正文写进去**。
 * 现在按性质显式分开：只有 `replacement` 能进替换函数，`suggestion` 只展示/复制。
 */
export type ProofKind = 'suggestion' | 'replacement'

interface ProofIssueBase {
  /** 问题类型（错别字 / 语病 / 标点 / 逻辑 / 设定矛盾…） */
  type: string
  /** 原文片段（逐字引用，前端据此定位） */
  quote: string
  /** 简短原因 */
  why: string
  /** 前端定位到的正文下标；undefined 表示未能精确定位或定位已失效 */
  at?: number
  /** 正文变动导致该条失效：仍展示，但禁止替换（3.2.3 · R1） */
  stale?: boolean
}

/** 建议类：只能看、只能复制，**不许**替换正文 */
export interface ProofreadSuggestion extends ProofIssueBase {
  kind: 'suggestion'
  /** 建议内容（可能是操作说明，不是可直接替换的文本） */
  suggestion: string
}

/** 替换类：`fix` 是改好后的完整片段，可以替换 */
export interface ProofreadReplacement extends ProofIssueBase {
  kind: 'replacement'
  fix: string
}

export type ProofreadIssue = ProofreadSuggestion | ProofreadReplacement

/** 是否可以直接替换正文（界面按钮的判据，不要各处自己写 `!!iss.fix`） */
export function isReplaceable(issue: ProofreadIssue): issue is ProofreadReplacement {
  return issue.kind === 'replacement'
}

/** 结果里最多列出几个「协议问题」样例，避免把整篇回复塞进界面 */
const PROTOCOL_SAMPLE_LIMIT = 3

/**
 * 一条模型原始条目 → 内部判别联合。
 *
 * 兼容旧格式（历史结果、以及仍按旧协议输出的模型）：
 *   · 缺 `kind` ⇒ 一律按**建议**处理 —— 不靠关键词猜「这看起来像能替换的」；
 *   · `fix` / `建议` / `suggestion` / `replacement` 都是候选文本，但只有 kind=replacement 才进替换位。
 */
function toIssue(item: Record<string, unknown>): { issue?: ProofreadIssue; invalid?: string } {
  const quote = asText(item.quote ?? item['原文'] ?? item.text)
  const type = asText(item.type ?? item['类型']) || '其他'
  const why = asText(item.why ?? item['原因'] ?? item.reason)
  const rawKind = asText(item.kind ?? item['性质']).trim().toLowerCase()
  const fixText = asText(item.replacement ?? item.fix ?? item['改后'] ?? item['建议'] ?? item.suggestion)
  if (!quote || quote.length < 2) return { invalid: '缺少可用引文（quote）' }

  if (!rawKind) {
    // 旧协议：没有 kind。历史 `fix` 的全部按建议展示，绝不自动解锁替换。
    return { issue: { kind: 'suggestion', type, quote, why, suggestion: fixText } }
  }
  if (rawKind === 'suggestion' || rawKind === '建议') {
    return { issue: { kind: 'suggestion', type, quote, why, suggestion: fixText } }
  }
  if (rawKind === 'replacement' || rawKind === '替换') {
    // 声明可替换但没给文本 / 与原文相同 ⇒ 降级为建议，而不是丢掉这条（作者仍看得到问题）
    if (!fixText.trim()) return { issue: { kind: 'suggestion', type, quote, why, suggestion: '（模型未给出替换文本，请按原因自行修改）' } }
    if (fixText === quote) return { issue: { kind: 'suggestion', type, quote, why, suggestion: '（模型给出的替换文本与原文相同，未做替换）' } }
    return { issue: { kind: 'replacement', type, quote, why, fix: fixText } }
  }
  return { invalid: `未知的 kind：「${rawKind}」` }
}

export interface ProofreadParseOutcome {
  /** 结构合法的条目 */
  issues: ProofreadIssue[]
  /** 整段回复无法解析成约定结构（含拒答、空回复、错外壳） */
  unparsed: boolean
  /** 条目级协议问题描述（逐条，最多保留若干样例） */
  protocolIssues: string[]
}

/**
 * 解析一块校对的模型回复。
 *
 * 新协议是对象外壳 `{schemaVersion, issues:[…]}`；旧协议的顶层数组仍然收 ——
 * 历史结果要能回看，但**没有 kind 的一律按建议展示**，不能因为「它以前能替换」就继续替换。
 */
export function parseProofreadReply(raw: string): ProofreadParseOutcome {
  const text = stripCodeFence(String(raw ?? '')).trim()
  if (!text) return { issues: [], unparsed: true, protocolIssues: [] }
  let items: Record<string, unknown>[] | null = null
  if (text.startsWith('{')) {
    const obj = parsePlainObject(text)
    if (obj && Array.isArray(obj.issues)) items = obj.issues as Record<string, unknown>[]
  } else if (text.startsWith('[')) {
    items = parseObjectArray(text)
  } else {
    // 模型偶尔会先写一句话再给 JSON：交给宽松解析再试一次
    const obj = parsePlainObject(text)
    if (obj && Array.isArray(obj.issues)) items = obj.issues as Record<string, unknown>[]
    else items = parseObjectArray(text)
    if (!items.length) items = null
  }
  if (!items) return { issues: [], unparsed: true, protocolIssues: [] }
  return mapProofreadItems(items)
}

/** 逐条把对象映射成问题（两种外壳共用同一套条目语义）。 */
function mapProofreadItems(items: Record<string, unknown>[]): ProofreadParseOutcome {
  const issues: ProofreadIssue[] = []
  const protocolIssues: string[] = []
  for (const item of items) {
    if (!item || typeof item !== 'object') { protocolIssues.push('条目不是对象'); continue }
    const { issue, invalid } = toIssue(item)
    if (issue) issues.push(issue)
    else if (invalid) protocolIssues.push(invalid)
  }
  return { issues, unparsed: false, protocolIssues: protocolIssues.slice(0, PROTOCOL_SAMPLE_LIMIT) }
}

/** 单块最多认多少条问题（一块正文 2200~3500 字，超过这个量基本是 Agent 在瞎报）。 */
const ACP_ISSUE_LIMIT = 60

/**
 * 3.5.5 · ACP 单块校对回复的**严格**解析。
 *
 * 与 API 侧 `parseProofreadReply` 的差别只在「外壳」：
 *   · 结构不合格（截断、散文、条目不是对象、条目超量）⇒ 整块记 `unparsed`，
 *     界面会显示「第 N 块没读懂」，**不会**当成「这块没问题」；
 *   · 条目字段语义（kind / quote / replacement 的降级规则）仍交给 `mapProofreadItems`，
 *     保证同一条结果在 API 与 ACP 下展示一致。
 */
function parseAcpProofreadChunk(raw: string, sink: string[]): ProofreadParseOutcome {
  try {
    const rows = decodeAcpIssues(raw, ACP_ISSUE_LIMIT)
    const mapped = mapProofreadItems(rows)
    if (mapped.protocolIssues.length) sink.push(...mapped.protocolIssues)
    return mapped
  } catch (error) {
    const reason = error instanceof Error ? error.message : '未知原因'
    sink.push(`本块结果不合格：${reason}`)
    return { issues: [], unparsed: true, protocolIssues: [] }
  }
}

/**
 * 按段落切块，尽量贴近目标长度且不切断句子。
 * 关键：保留原文的每一个字符（含原始换行个数），使切出的块都是【原文的精确子串】，
 * 这样下面用 text.indexOf(chunk, offset) 定位才可靠——
 * 旧版把多空行压成单换行再重拼，导致 chunk 与原文对不上、at 定位漂移（隐患）。
 */
function chunkText(text: string, target = 2200): string[] {
  // 用捕获分组把「文本段 + 紧随其后的换行分隔段」交替切出，拼接即可无损还原原文
  const parts = text.split(/(\n+)/)
  // 每段 = 文本 + 其后的换行符（结尾段无换行则补空串）
  const paras: string[] = []
  for (let i = 0; i < parts.length; i += 2) {
    paras.push(parts[i] + (i + 1 < parts.length ? parts[i + 1] : ''))
  }
  const out: string[] = []
  let buf = ''
  for (const p of paras) {
    // 纯空行：直接并入当前块，不单独成块
    if (!p.trim()) { buf += p; continue }
    if (buf && buf.length + p.length > target) { out.push(buf); buf = '' }
    if (p.trim().length > target * 1.6) {
      // 超长段落再按句末标点切，避免把一句话拦腰斩断
      const sents = p.split(/(?<=[。！？…”])/)
      for (const s of sents) {
        if (buf && buf.length + s.length > target) { out.push(buf); buf = '' }
        buf += s
      }
    } else {
      buf += p
    }
  }
  if (buf.trim()) out.push(buf)
  return out
}

export interface ProofreadOptions {
  /** 设定资料上下文（仅逻辑层用；文字层传了也不会读，见下方 runProofread） */
  context?: string
  /** 进度回调（已完成块 / 总块数） */
  onProgress?: (done: number, total: number) => void
  signal?: AbortSignal
  /** 最多校对多少块，防止一章几万字把本地模型跑到天亮 */
  maxChunks?: number
  /** 流式回调：提供时逐块可见模型原始输出 */
  onToken?: (delta: string) => void
  /**
   * 3.5.5 · ACP 分支：给了就只走 Agent，不要求 API 模型配置。
   * 🔴 每个分块各调用一次（一次 Agent 回合一块），调用方负责确认与外发范围文案。
   */
  acpText?: (prompt: string) => Promise<string>
}

export interface ProofreadResult {
  issues: ProofreadIssue[]
  /** 实际校对的字符数 */
  scanned: number
  /** 因超出块数上限未校对的字符数 */
  skipped: number
  /**
   * 🔴 3.2.2 · 审计 A2（P1）：**失败要能和"查过了、没问题"区分开**。
   *
   * 现场：隔离端点全部返回 401，界面仍显示「共 0 处 · 已校对 0 字」+ 绿色
   * 「未发现逻辑矛盾或设定冲突 ✓」+「已完成」通知 —— 一次完全没跑成的校对被报成通过。
   * 根因是 `runProofread` 把单块异常 `continue` 掉，返回里没有任何失败痕迹。
   *
   * 语义：
   *   · `failedChunks` > 0 ⇒ 有块没校对成功，**不能**说"未发现问题"；
   *   · `cancelled` ⇒ 用户主动中止，也不是"查过了"；
   *   · 只有 `scanned > 0 && failedChunks === 0 && !cancelled` 才是真正的"校对完成且无问题"。
   */
  failedChunks: number
  /** 本次一共切了多少块（用于"3/5 块已完成"这类范围说明） */
  totalChunks: number
  /** 用户取消（AbortSignal）导致提前结束 */
  cancelled: boolean
  /**
   * 🔴 3.2.3 · R1：模型返回协议不合法（整块解析不了）的段数。
   * 有值就不能说"未发现问题" —— 那一段的内容我们根本没读懂。
   */
  unparsedChunks: number
  /** 条目级协议问题样例（未知 kind、条目不是对象等），用于界面如实提示 */
  protocolIssues: string[]
  /** 引文在正文里定位不到、被忽略的条数（作者看到的条数会比模型报的少，要说清） */
  unlocated: number
  /** 4.1.7：本轮校对中已由作者通过「替换此条」确认处理的条数（随任务结果持久化） */
  resolved?: number
}

/**
 * 校对的公共执行体：分块串行送模型（本地模型并发只会互相抢显存），
 * 每块结果就地在原文里定位，定位不到的条目直接丢弃——避免给作者一堆点不动的提示。
 *
 * @param withContext 是否把设定资料带进提示词。**文字层传 false**：这是本次拆分的主要收益，
 *   既能省掉每块 6000 字的设定注入（更快），也让模型不受设定内容干扰、专注于文字本身。
 */
async function runProofread(
  text: string,
  sys: string,
  opts: ProofreadOptions,
  withContext: boolean,
  chunkTarget: number,
): Promise<ProofreadResult> {
  // ACP 分支不要求 API 模型配置 —— 只有走 chat 时才需要 provider
  const cfg = opts.acpText ? null : await requireProviderFor('review')
  const all = chunkText(text, chunkTarget)
  const maxChunks = opts.maxChunks ?? 8
  const chunks = all.slice(0, maxChunks)
  const skipped = all.slice(maxChunks).reduce((s, c) => s + c.length, 0)

  const issues: ProofreadIssue[] = []
  const seen = new Set<string>()
  let scanned = 0
  let offset = 0
  // 失败/取消的记账（审计 A2）：没有这两个计数，界面无法区分「查过且没问题」与「根本没跑成」
  let failedChunks = 0
  let cancelled = false
  // 🔴 3.2.3 · R1：协议层也要记账 —— 解析不了、kind 非法都被当成"0 问题"的话，
  //    「未发现 ✓」就会在模型胡言乱语时错误亮起。
  let unparsedChunks = 0
  let unlocated = 0
  const protocolIssues: string[] = []

  for (let i = 0; i < chunks.length; i++) {
    const chunk = chunks[i]
    // 本块在全文中的起点（分块只做了空白归并，用 indexOf 足够可靠）
    const base = text.indexOf(chunk, offset)
    const chunkStart = base >= 0 ? base : offset
    offset = chunkStart + chunk.length

    const user = [
      withContext
        // 逻辑层才给设定资料。文字层刻意省略整段 —— 见 runProofread 的说明
        ? `【设定资料】\n${opts.context?.trim() || '（无设定资料，请只做本段内部的前后一致性判断）'}\n`
        : '',
      `【待校对正文】\n${authorBlock(newAuthorFence(), chunk)}`,
      '',
      '请返回问题清单的 JSON 数组。',
    ].filter(Boolean).join('\n')

    let reply = ''
    try {
      if (opts.acpText) {
        // ACP 没有 response_format：把协议写进提示词，再在下面严格核验。
        // quote 必须逐字可定位这条约束**必须重复强调** —— 它是整条校对链能落地的前提。
        const acpPrompt = `${sys}\n\n${user}\n\n${acpJsonInstruction('校对问题清单', '[{"kind":"replacement 或 suggestion","type":"错别字 / 语病 / 标点 / 逻辑 / 设定","quote":"从本段正文逐字照抄的片段（不得改写、不得加省略号）","why":"问题原因","replacement":"kind=replacement 时的改后文本，其余留空"}]（本段没有问题就返回 []）')}`
        reply = await opts.acpText(acpPrompt)
      } else {
        reply = await chat(
          cfg!,
          [
            { role: 'system', content: composeSystemPrompt(sys, cfg!) },
            { role: 'user', content: user },
          ],
          { timeoutMs: CHAT_TIMEOUT_MS, signal: opts.signal, onToken: longStream(opts.onToken), output: 'json-object', reasoning: 'off' },
        )
      }
    } catch (e) {
      if (isCancelled(e) || isAcpCancelled(e)) { cancelled = true; break }
      // 单块失败不整轮报废，继续下一块 —— 但**必须记账**，否则"全部失败"会被上层当成"无问题"
      failedChunks++
      console.warn(`[proofread] 第 ${i + 1}/${chunks.length} 块校对失败（已跳过，稍后在结果里如实告知作者）：`, e)
      opts.onProgress?.(i + 1, chunks.length)
      continue
    }

    scanned += chunk.length
    const parsed = opts.acpText ? parseAcpProofreadChunk(reply, protocolIssues) : parseProofreadReply(reply)
    if (parsed.unparsed) {
      // 🔴 3.2.3 · R1：解析不了**不等于**没有发现问题。旧实现把它当空数组 ⇒ 界面亮绿「未发现 ✓」。
      unparsedChunks++
      console.warn(`[proofread] 第 ${i + 1}/${chunks.length} 块返回无法解析（已如实记账，不会当作"没有问题"）：`, reply.slice(0, 200))
      opts.onProgress?.(i + 1, chunks.length)
      continue
    }
    if (parsed.protocolIssues.length) protocolIssues.push(...parsed.protocolIssues)
    for (const issue of parsed.issues) {
      const quote = issue.quote
      // 必须能在原文里定位：替换类定位不到就改不了；建议类定位不到也没法指出位置。
      // 🔴 模型有时给引文自行加了 markdown 强调（**…**）：先原样定位，不行再剥一次
      //    （否则 quote 定位不到 → 这条问题被静默丢掉，白烧一轮 token）。
      let q = quote
      let rel = chunk.indexOf(q)
      if (rel < 0) {
        const clean = stripEmphasis(quote)
        if (clean && clean !== quote && clean.length >= 2 && chunk.indexOf(clean) >= 0) {
          q = clean
          rel = chunk.indexOf(clean)
        }
      }
      if (rel < 0) { unlocated++; continue }
      const at = chunkStart + rel
      const dedup = `${at}::${q}`
      if (seen.has(dedup)) continue
      seen.add(dedup)
      issues.push({ ...issue, quote: q, at })
    }
    opts.onProgress?.(i + 1, chunks.length)
  }

  issues.sort((a, b) => (a.at ?? 0) - (b.at ?? 0))
  return { issues, scanned, skipped, failedChunks, totalChunks: chunks.length, cancelled, unparsedChunks, protocolIssues: protocolIssues.slice(0, 5), unlocated }
}

/**
 * 校对 · 文字层：错别字 / 语病 / 标点。
 * **不读设定资料** —— 每块 prompt 更短，出结果更快；也避免了"用设定内容去猜专名是不是写错"这类误报。
 */
export function aiProofreadText(text: string, opts: ProofreadOptions = {}): Promise<ProofreadResult> {
  return runProofread(text, PROOFREAD_TEXT_SYS, opts, false, 2200)
}

/**
 * 校对 · 逻辑层：逻辑矛盾 / 设定冲突。
 * 会读设定资料（`opts.context`），块也切得更大 —— 判前后矛盾需要更宽的视野。
 */
export function aiProofreadLogic(text: string, opts: ProofreadOptions = {}): Promise<ProofreadResult> {
  return runProofread(text, PROOFREAD_LOGIC_SYS, opts, true, 3500)
}

/**
 * 本域可编辑提示词（就地声明在上方）。
 * 🔴 **注册顺序由门面 `PROMPT_ORDER` 决定 = 设置页显示顺序**，数组内的先后不影响界面。
 */
export const PROOFREAD_PROMPTS: PromptDef[] = [
  {
    meta: {
      id: 'proofread-text',
      group: '编辑与审校',
      name: '文字校对（错别字 / 语病 / 标点）',
      note: '逐字逐句找文字层面的错误；只读本章正文，不读设定资料。',
    },
    read: () => PROOFREAD_TEXT_SYS,
    write: t => { PROOFREAD_TEXT_SYS = t },
  },
  {
    meta: {
      id: 'proofread-logic',
      group: '编辑与审校',
      name: '逻辑与设定审校',
      note: '查前后矛盾与设定冲突；会读项目设定资料。',
    },
    read: () => PROOFREAD_LOGIC_SYS,
    write: t => { PROOFREAD_LOGIC_SYS = t },
  },
]
