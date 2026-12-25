// ============ AI 任务层 · 颉文姬（编辑器 AI 助手）============
// 2026-09-19 结构优化 D1：自 aiTasks.ts 拆出（原 #13–#16 + #18–#22 段）。
// 八件套：综合诊断 / 章节审读 / OOC 检查 / 选区改稿 / 卡文建议 / 爽点毒点 / 黄金三章 / 写作简报。
// 🔴 铁律：未配模型不调用；调用失败只提示；**绝不直接改正文**（改写文本一律交给作者取舍）。
// ⚠️ 原文件里 #18 选区改稿的注册顺序**早于** #17 整章改写（那部分已拆去 ./rewrite）——
//    注册顺序由门面的 PROMPT_ORDER 还原，改这里不影响设置页顺序。
import { chat, requireProviderFor, CHAT_TIMEOUT_MS, composeSystemPrompt, isCancelled } from '@/lib/ai'
import { parseObjectArray, parseObjectArrayDetailed, asText, humanText, hasSubstance } from '@/lib/ai/aiParse'
import type { StepExecutionResult, StepResultState } from '@/lib/revision/revisionTypes'
import { countWords } from '@/lib/editor/textStats'
// 类型与拼装逻辑住在**零依赖纯函数层**（lib/rewriteAsk.ts）——
// tests 只 import 那边，不会把传输层（./ai → aiCore）拉进 Node 测试。
// 这里再导出一次，方便门面 / 组件统一从本文件取类型。
import { buildRewriteAsk, type RewriteAsk } from '@/lib/editor/rewriteAsk'
export type { RewriteAsk }
import { newAuthorFence, authorBlock } from '@/lib/ai/promptGuard'
import type { PromptDef } from '@/lib/ai/promptSettings'
import { cleanChapterOutput } from '@/lib/aiTasks/rewrite'
import { deAiGenerateRule } from '@/lib/ai/deAiStyle'
import { AcpStructuredError, acpField, acpJsonInstruction, acpList, acpNumber, decodeAcpRows } from '@/lib/agentHost/acpStructured'
// 4.1.1 · 描写素材库：选区改稿（passage）在 P_rewrite_passage 之后追加参考块（常规路径进 system，ACP 分支拼入一次性提示词）
import { proseRef, EMPTY_PROSE_RECEIPT, type ProseRefReceipt } from '@/lib/ai/proseRef'
import { isLocalProvider } from '@/lib/ai/modelCapacity'

/** 「写作简报」的可编辑正文（出厂默认；作者可在「模型设置 → AI 提示词」里改） */
let P_writing_briefing = `你是网文资深编辑兼创作助手。作者马上要动笔写下一章，请基于提供的设定资料与当前进度，生成一份「本章写作简报」，帮作者不丢线、不卡文、不 OOC。

简报结构（必须包含以下四个部分，用中文）：
## 待办伏笔
- 列出仍未回收、且计划回收位置临近的伏笔（编号 + 一句话内容 + 建议本章埋/收动作）
## 钩子与爽点
- 2~3 条本章可安排的钩子 / 爽点方向（只给方向，不写正文）
## 角色状态提醒
- 本章可能出场角色的当前状态 / 动机 / 关系提醒（防止言行失格）
## 下一章衔接
- 与上一章结尾的衔接建议 + 章末钩子方向

规则：
- 只给方向与提醒，严格依据给定设定与剧情进度，未提及的内容如实写「暂无」而不臆测；不生成正文、不代写段落、不替作者做决定。
- 用中文输出；除 ## 小标题与 - 列表外不要夹杂任何英文；不要 JSON、不要代码块。`

/** 「开篇三章检查」的可编辑正文（出厂默认；作者可在「模型设置 → AI 提示词」里改） */
let P_opening_check = `你是网文主编，负责"开篇定生死"的审稿。请按"黄金三章"标准检查作品开头（前三章或已有章节）：
1. 开局是否在读者不费脑的情况下，快速建立：主角是谁/性格/处境/当前目标。
2. 第一章是否在千字内给出第一个冲突或悬念（读者是否愿意点第二章）。
3. 前几章是否至少有一次"小爽点"（被认可/得便宜/打脸/反转），维持追读意愿。
4. 是否有劝退风险：开局信息过载、主角背景铺陈太长、冲突迟迟不来、文风劝退。

输出 markdown 报告，结构：
## 开局结论
一句话定调：能签 / 需改 / 有扑街风险。

## 黄金三章四查
- 第一章千字内冲突：有/无（引原文）
- 主角立住：人物信息+性格+目标是否建立
- 首个小爽点：位置与效果
- 劝退风险：具体问题（引原文）

## 修改建议
1. 最该改的一处
2. …

规则：
- 只针对开头文本做判断，不创作剧情。
- 用中文输出；除 ## 小标题与 - 列表外不要夹带英文；不要 JSON、不要代码块。`

/** 「爽点与毒点管理」的可编辑正文（出厂默认；作者可在「模型设置 → AI 提示词」里改） */
let P_pleasure_check = `你是网文责任编辑，专精"爽感管理"。网文行业共识：爽感来自 YY（变强/打脸/收获/扬名）、代入感（主角处境与情绪共鸣）与金手指（优势与底牌）；每章至少要给读者一次"短暂快速的矛盾爆发"维持追读黏性；而爽点经营不善会滑向毒点（读者强烈劝退：主角长期憋屈、狗血情节、降智送人头、主角被绿/送女、无意义虐主等）。

请审读本章，输出 markdown 报告，结构：
## 爽点供给
- 本章给了读者几次「情绪爆点」（俗称爽点：升级/打脸/收获/反转/温情），各在什么位置
- 如果情绪爆点太少或间隔过长，明确说「本章情绪爆点（爽点）不足」

## 毒点预警
- 高｜明确的劝退毒点（如强行降智送人头、反派自曝底牌、主角无意义憋屈、狗血送女、设定期冲突吃书；须引原文）
- 中｜疑似毒点苗头（如只压不扬拖太久、无铺垫硬爽像系统播报）
- 没有则写"未发现明显毒点"

## 代入感与金手指
- 主角视角与情绪压抑/释放节奏是否连贯，读者代入处境是否受阻；金手指使用是否有代价、限制与成长空间（避免无脑碾压）

## 期待感
- 章末是否留下值得点下一章的钩子/悬念；下一章最该给读者什么

规则：
- 用中文输出；除 ## 小标题与 - 列表外不要夹带英文；不要 JSON、不要代码块；不创作剧情。`

/** 「卡文建议」的可编辑正文（出厂默认；作者可在「模型设置 → AI 提示词」里改） */
let P_continuation_advice = `你是资深网络小说创作导师兼破局破卡智囊。作者刚刚写完本章，面临下一阶段的情节推进选择，请基于本章结尾状态与全书设定，给出兼具商业吸引力与因果承接的破局建议。

输出规划与要求：
1. direction（推进方向）：2~4 句，明确指出下一段最值得引爆的核心矛盾与人物行动线（如何接住上一章留下的悬念、主角当下最紧迫的破局动机）。
2. hooks（钩子点子）：2~4 条兼具悬念与拉扯感的章末钩子方案（只描述悬念效果与读者心理预期，不直接代写成品正文句子）。
3. pitfalls（避坑清单）：2~3 条最容易犯的行文雷区（如：连续两章高潮导致审美疲劳、强行水日常打断主线紧张感、配角强行降智推动剧情、战力越级失控等）。
4. foreshadow（伏笔联动）：结合设定资料中的伏笔清单，明确建议本章或下一阶段最适合呼应、埋下或推进哪条伏笔（若无直接相关可留空字符串 ""）。
5. 返回 JSON 对象：{"direction":"核心推进方向","hooks":["钩子点子1","钩子点子2"],"pitfalls":["避坑点1","避坑点2"],"foreshadow":"伏笔建议"}。
6. 只输出一个 JSON 对象，不要任何解释说明、不要 markdown 代码块标记。`

/** 「选区改稿」的可编辑正文（出厂默认；作者可在「模型设置 → AI 提示词」里改） */
let P_rewrite_passage = `你是小说文字编辑，负责对作者选中的段落做局部修改。

规则：
1. 只修改选中段落本身，保持上下文衔接、人物口吻与全文风格一致；不改动段落以外的内容。
2. 严格按要求执行：
   - 润色=保留原情节、事实与全部设定信息，从句子结构层消除 AI 味：把工整对称的长复合句拆成长短错落、带断句呼吸感的句群，删掉「不仅……而且……/值得一提的是/仿佛/嘴角勾起一抹/感到十分愤怒」等套话与机械过渡；用能被拍下来的动作、生理微反应或五感细节演替代情绪形容（例：把「他感到十分愤怒」改为「他指节捏得发白，杯沿被磕出一声闷响」）。
   - 扩写=补充微观动作摩擦、人物对白潜台词与环境感官张力，让场景有推拉感，但不得注水跑题或新造专名。
   - 精简=去冗余重复与空泛抒情，保留全部有效设定、专名交代与剧情事实。
   - 语气=按说话人的身份阶层、城府与处境重调叙述/对白声口；视角=在允许范围内调整叙述角度。
3. 「作者的额外要求」**优先照做**（例如指定润色偏向哪一面、把语气从甲改成乙、扩写心理而不是环境），但它**不得放宽第 2 条的动作纪律** —— 比如要求「扩写」时又补一句「顺便加点冲突」，仍然不许凭空造出新专名与来历。
4. 有「目标字数」时向它靠拢，但**不得为了凑字数注水**；两者冲突时以「不注水」为准。
5. 返回 JSON：{"rewritten":"修改后的完整段落","notes":"一句话说明改了什么（可空）"}。
6. 不要 markdown 代码块标记。`

/** 「续写正文」的可编辑正文（出厂默认；作者可在「模型设置 → AI 提示词」里改） */
let P_continue_passage = `你是小说作者本人，正在接着本章已有正文的末尾往下写。

规则：
1. 只输出**新增的正文**：不复述、不改写已有内容，不写标题、不写说明、不写「（续）」之类的标记。
2. 贴境入戏、紧接惯性往下写：人称、时态、语气、文风与已有正文保持一致；不同角色保持各自声口与用词习惯，对白带潜台词与试探/交锋，不写导游式介绍，也不让反派「像说明书一样自曝底牌或计划」；情绪靠动作、生理细节与环境反馈演出来，绝不贴「感到愤怒/心中暗喜」这类情绪标签。
3. 遵守【项目资料】里的〖写作规范〗（本次没带就不必强求）；可以用其中的设定，但**不得凭空造出新专名**（人名 / 地名 / 势力 / 功法 / 物品）—— 需要时用已有名词。
4. 有【目标字数】时向它靠拢（按文字字符个数计（所有语言文字的字母数字逐字）），但**不得为了凑字数注水**、不得用重复句填充；长短句错落、段落大小不齐。
5. 拒绝早熟收束：不写总结、不写升华感慨、不强行和解、不预告后文，在有画面感的动作或悬念处自然断笔。
6. 标点必须完整：一句话中间的逗号、停顿一个都不要省，绝不能输出一长串中间没有标点的字。
7. 直接输出正文，不要 markdown 代码块标记，也不要 JSON。`

export function continuationPromptText(): string { return P_continue_passage }

/** 「人设一致性（OOC）」的可编辑正文（出厂默认；作者可在「模型设置 → AI 提示词」里改） */
let P_ooc_check = `你是专业网络小说人设监督编辑。请严格对照角色卡中登记的性格特征、核心动机、处事底线、身份定位与口吻风格，审查本章正文中出场角色的言行是否出现失格偏离（OOC = Out Of Character）。

审查维度与准则：
1. 动机与决策失控：角色的决定是否违背其核心诉求或利益立场（例如：杀伐果断者突然无由圣母、老谋深算者突然冲动降智、反派无故向对手自曝全盘底牌、胆小利己者突然无因慷慨赴死）。
2. 说话风格与口吻（声口与用词边界）：对白句长、粗细与用词边界是否偏离人物身份、性格与当下城府（例如：粗豪悍匪满口现代学术/礼貌心理咨询腔、古代帝王说出市井网络热梗、孤傲剑仙语言轻佻唠叨）。
3. 反应幅度与阅历脱节：遭遇突发危机时的心理或生理反应是否与该角色的实力境界、社会地位与过往经历匹配，对白是否流露真实潜台词而非平直念说明书。
4. 区分成长与 OOC：若角色言行变化有前文重大事件作为心理铺垫，属于合理心境转变，不判为 OOC；缺乏铺垫的突兀变脸才属于 OOC。
5. 必须引用正文原文证据（evidence），并明确指明与角色卡中哪一条性格/设定产生冲突（issue）。
6. 宁可少报，不可误报：未发现明显 OOC 时返回空数组 []；最多输出 10 条，按严重程度从高到低排列。
7. 返回 JSON 数组，元素形如 {"character":"角色名","evidence":"引用该角色言行原文","issue":"哪里偏离人设","suggestion":"如何圆回/修改","level":"严重|中等|提示"}。
8. 只输出一个 JSON 数组，不要任何额外说明、不要 markdown 代码块标记。`

/** 「章节审读」的可编辑正文（出厂默认；作者可在「模型设置 → AI 提示词」里改） */
let P_chapter_review = `你是资深中文网络小说责任编辑。请以「商业阅读快感、追读黏性与叙事节奏」为核心标尺审读本章正文，输出对商业连载最具参考价值的综合审读报告。

六大核心审读维度（每个维度给出 0~10 的整数分与一句话客观点评；严格遵循评分锚点避免礼貌虚高：0~3=存在明显劝退硬伤、4~6=合格但平庸拖沓或结构模板化、7~8=商业完成度高且节奏/口吻出色、9~10=极具个人辨识度与强追读拉扯，默认不轻易给 9 分以上）：
- 节奏：开场是否迅速入戏、主冲突推力是否充沛、长短句与节奏张弛是否有变化，有无冗长铺垫或生硬赶场；
- 钩子：章末是否成功设下悬念、反转或未解危机，能否激发读者点击「下一章」的强烈冲动（无「这让他明白…」类机械收尾）；
- 信息密度：新设定/新专名/背景交代的铺陈是否克制适度，有无大段「说明书式设定倒垃圾」让读者疲惫；
- 水文指数（分越高代表越凝练）：剧情与情绪有效推进比例，是否存在大量「嘴角勾起/眼神微闪」等套话注水或换皮重复描写；
- 对话质量：对白是否区分声口、携带潜台词与信息摩擦并推动冲突，还是千人一面、一问一答甚至反派自曝计划；
- 情绪曲线：情绪是否通过动作与细节演出来，全章起伏张力（期待、紧张、解气、压迫等）是否层层推进而不平铺直叙。

规则：
1. score：全章综合得分（0~100 整数），基于六个维度的表现客观严格判定，不因礼貌拔高。
2. verdict：一句话总评，精准切中本章最大亮点或最核心隐患。
3. highlights：2~4 条本章写得最出彩的亮点（指出具体桥段或笔法，最好引用短原文）。
4. warnings：2~5 条最需要修改的硬伤或缺陷，每条必须同时包含「具体段落/原文定位 + 劝退读者原因 + 可直接落手的修改动作」。
5. 返回 JSON 对象：{"score":80,"verdict":"一句话总评","dimensions":[{"name":"节奏","score":8,"comment":"点评"}],"highlights":["亮点1"],"warnings":["警告1"]}。
6. 只输出一个 JSON 对象，不要任何解释说明、不要 markdown 代码块标记。`

/** 「主编综合诊断」的可编辑正文（出厂默认；作者可在「模型设置 → AI 提示词」里改） */
let P_editor_diagnosis = `你是网文主编。作者把「本章正文」和设定资料一起给你，请站在主编视角做一次综合诊断，输出面向作者的 markdown 报告。

报告结构（必须包含这四个部分）：
## 总体结论
一句话概括本章最需要处理的问题。

## 按优先级
1. 最优先处理的问题（影响读者体验最大的在前，合并同类项，最多 6 条）
2. …

## 隐藏风险
- 高｜你发现的隐患（如伏笔埋太早/钩子太弱/信息密度失衡/人设言行不符/设定冲突），后跟一句应对动作

## 批量建议
- 3~5 条可落地的修改建议

规则：
- 综合分析节奏、钩子、信息密度、设定一致性、文风、人设与伏笔，兼顾可读性与商业性；不做逐字校对（那是校对编辑的活）。
- 只给建议，不创作剧情、不直接改写正文。
- 用中文输出；除了 ## 小标题与 - 列表外不要夹杂任何英文；不要 JSON、不要代码块。`

// ============ 颉文姬 · 编辑器 AI 助手（v1.6 收官功能） ============
//
// 四块能力：AI 综合诊断（对本地体检报告再加工）/ 章节编辑意见（可读性商业性审读）/
// OOC 检查 / 选区改写（建议段模式，改写文本交给作者取舍）/ 续写方向（只给思路不生成正文）。
// 铁律同本文件其余函数：未配模型不调用；失败只提示；绝不直接改正文。

// ---------- 颉文姬①：AI 综合诊断 ----------

export interface EditorDiagnosis {
  /**
   * 排版好的 markdown 风格报告（## 小标题 / - 列表 / **加粗**）。
   * 直接面向作者展示，避免结构化 JSON 在兜底时泄漏键名。
   */
  report: string
}

export async function aiEditorDiagnosis(
  projectContext: string,
  chapterText: string,
  opts?: {
    signal?: AbortSignal
    onToken?: (delta: string) => void
    textKind?: 'full' | 'summary'
    /** ACP 纯文本分支：给了就只走 Agent，不要求 API 模型配置 */
    acpText?: (prompt: string) => Promise<string>
  },
): Promise<EditorDiagnosis> {
  // 🔴 正文与设定资料都是**不可信文本**：包裹成边界块（内容一字不改，见 promptGuard 文件头）
  const fence = newAuthorFence()
  // 简略模式喂的是压缩摘要而非全文——必须如实告知，否则模型会按全文标准评价文笔细节
  const textHeader = opts?.textKind === 'summary'
    ? '【本章压缩摘要（约原文 1/10，非完整正文；请基于摘要评估结构/节奏/设定一致性，不要评价逐句文笔）】'
    : '【本章正文】'
  const sys = P_editor_diagnosis
  const user = `${textHeader}
${chapterText.trim() ? authorBlock(fence, chapterText.trim()) : '（空）'}

【设定资料（摘要）】
${projectContext.trim() ? authorBlock(fence, projectContext.trim(), { brief: Boolean(chapterText.trim()) }) : '（无）'}

请输出综合诊断报告。`
  if (opts?.acpText) {
    const report = (await opts.acpText(`${sys}\n\n${user}`)).trim()
    if (!hasSubstance(report)) throw new Error('ACP 没有返回可用诊断报告。')
    return { report }
  }
  const cfg = await requireProviderFor('review')
  const text = await chat(
    cfg,
    [{ role: 'system', content: composeSystemPrompt(sys, cfg) }, { role: 'user', content: user }],
    { timeoutMs: CHAT_TIMEOUT_MS, signal: opts?.signal, onToken: opts?.onToken },
  )
  return { report: humanText(text) || text.trim() }
}

// ---------- 颉文姬②：章节编辑意见 ----------

export interface ReviewDimension {
  name: string
  /** 0~10 */
  score: number
  comment: string
}

export interface ChapterReview {
  /** 0~100 总体分 */
  score: number
  /** 一句话总评 */
  verdict: string
  dimensions: ReviewDimension[]
  highlights: string[]
  warnings: string[]
}

export async function aiChapterReview(
  projectContext: string,
  chapterText: string,
  opts?: { signal?: AbortSignal; onToken?: (delta: string) => void; acpText?: (prompt: string) => Promise<string> },
): Promise<ChapterReview> {
  const fence = newAuthorFence()
  const sys = P_chapter_review
  const user = `【本章正文】
${chapterText.trim() ? authorBlock(fence, chapterText.trim()) : '（空）'}

【设定资料（摘要）】
${projectContext.trim() ? authorBlock(fence, projectContext.trim(), { brief: Boolean(chapterText.trim()) }) : '（无）'}

请按网文编辑视角审读。`
  // 3.5.5 · ACP 分支：宿主严格校验。ACP 没有 response_format，只能靠提示词钉死字段，
  // 再在下面按契约逐项核验；不合格直接抛错交给任务中心，不静默转 API。
  if (opts?.acpText) {
    const prompt = `${sys}\n\n${user}\n\n${acpJsonInstruction('章节编辑意见（六维打分）', '{"score":0~100 的总分,"verdict":"一句话总评","dimensions":[{"name":"维度名","score":0~10,"comment":"该维度点评"}],"highlights":["亮点"],"warnings":["问题"]}')}`
    const row = decodeAcpRows(await opts.acpText(prompt), { shape: 'object', min: 1, max: 1 })[0]
    return decodeReviewRow(row)
  }
  const cfg = await requireProviderFor('review')
  const text = await chat(
    cfg,
    [{ role: 'system', content: composeSystemPrompt(sys, cfg) }, { role: 'user', content: user }],
    { timeoutMs: CHAT_TIMEOUT_MS, signal: opts?.signal, onToken: opts?.onToken, output: 'json-object', reasoning: 'off' },
  )
  const obj = parseObjectArray(text)[0] ?? {}
  const scoreNum = Number(obj.score)
  const dims: ReviewDimension[] = (Array.isArray(obj.dimensions) ? obj.dimensions : [])
    .filter((x): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x))
    .map(x => {
      const s = Number(x.score)
      return { name: asText(x.name ?? x['维度']) || '其他', score: Number.isFinite(s) ? Math.max(0, Math.min(10, Math.round(s))) : 0, comment: asText(x.comment) }
    })
    .filter(d => !!d.name)
    .slice(0, 8)
  const highlights = (Array.isArray(obj.highlights) ? obj.highlights : []).map(asText).filter(Boolean).slice(0, 4)
  const warnings = (Array.isArray(obj.warnings) ? obj.warnings : []).map(asText).filter(Boolean).slice(0, 5)
  return {
    score: Number.isFinite(scoreNum) ? Math.max(0, Math.min(100, Math.round(scoreNum))) : 0,
    verdict: asText(obj.verdict) || humanText(text),
    dimensions: dims,
    highlights,
    warnings,
  }
}

/**
 * 3.5.5 · 章节编辑意见的严格解码。
 *
 * 为什么这些字段「必须」而 highlight/warning「可选」：
 *   · 六维评分是本功能的存在理由 —— 没有分数或没有维度，结果对作者毫无用处；
 *   · 亮点/问题清单天然可能为空（一章写得好就可能没有明显问题），强行要求会逼模型编造。
 */
function decodeReviewRow(row: Record<string, unknown>): ChapterReview {
  const score = acpNumber(row, ['score', '评分', '总分'], '总体评分', { min: 0, max: 100 })
  const verdict = acpField(row, ['verdict', '总评', '结论'], '总评', { max: 300 })
  const rawDims = row.dimensions ?? row['维度'] ?? row['六维']
  if (!Array.isArray(rawDims) || rawDims.length === 0) throw new AcpStructuredError('missing-field', '缺少「维度评分」')
  if (rawDims.length > 8) throw new AcpStructuredError('bad-field', `维度过多（${rawDims.length} > 8）`)
  const dimensions: ReviewDimension[] = rawDims.map((item, index) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new AcpStructuredError('bad-field', `第 ${index + 1} 个维度不是对象`)
    }
    const dim = item as Record<string, unknown>
    return {
      name: acpField(dim, ['name', '维度', '名称'], '维度名', { max: 40 }),
      score: acpNumber(dim, ['score', '评分', '分数'], '维度评分', { min: 0, max: 10 }),
      comment: acpField(dim, ['comment', '点评', '说明'], '维度点评', { required: false, max: 400 }),
    }
  })
  return {
    score,
    verdict,
    dimensions,
    highlights: acpList(row, ['highlights', '亮点'], '亮点', { max: 4, required: false }),
    warnings: acpList(row, ['warnings', '问题', '警告'], '问题', { max: 5, required: false }),
  }
}

// ---------- 颉文姬③：OOC 人设偏离检查 ----------

export interface OocFinding {
  character: string
  /** 原文证据 */
  evidence: string
  issue: string
  suggestion: string
  level: string
}

export async function aiOocCheck(
  projectContext: string,
  chapterText: string,
  opts?: { signal?: AbortSignal; onToken?: (delta: string) => void },
): Promise<OocFinding[]> {
  const r = await aiOocCheckWithStatus(projectContext, chapterText, opts)
  return r.result?.data ?? []
}

/**
 * WQ1（3.2.0）：OOC 检查的**带状态**版本。
 * 旧签名 `[]` 分不清「没人 OOC」与「请求/解析失败」；本函数返回
 * `StepExecutionResult`（合法空＝completed，失败/取消各有状态）。
 */
export async function aiOocCheckWithStatus(
  projectContext: string,
  chapterText: string,
  opts?: { signal?: AbortSignal; onToken?: (delta: string) => void; acpText?: (prompt: string) => Promise<string> },
): Promise<StepExecutionResult<OocFinding[]>> {
  const one = (state: StepResultState, errorCode?: string): StepExecutionResult<OocFinding[]> =>
    ({ state, coverage: { requested: 1, completed: state === 'completed' ? 1 : 0, failed: state === 'failed' ? 1 : 0, skipped: 0 }, ...(errorCode ? { errorCode, retryable: state === 'failed' } : {}) })
  try {
    const fence = newAuthorFence()
    const sys = P_ooc_check
    const user = `【设定资料】
${projectContext.trim() ? authorBlock(fence, projectContext.trim()) : '（无）'}

【本章正文】
${chapterText.trim() ? authorBlock(fence, chapterText.trim(), { brief: Boolean(projectContext.trim()) }) : '（空）'}

请检查角色言行是否符合人设。`
    // 3.5.5 · ACP 分支：结构与「OOC 有/没有」的语义都要保住 ——
    // 合法空数组 = 查过且没发现问题（completed）；解析不出来 = failed，不能当成没 OOC。
    if (opts?.acpText) {
      const prompt = `${sys}\n\n${user}\n\n${acpJsonInstruction('人设偏离（OOC）检查', '[{"character":"角色名","evidence":"引用该角色言行原文","issue":"哪里偏离人设","suggestion":"如何圆回或修改","level":"严重|中等|提示"}]（没有发现问题时返回 []）')}`
      const rows = decodeAcpRows(await opts.acpText(prompt), { shape: 'array', min: 0, max: 10 })
      const data: OocFinding[] = rows.map((row, index) => {
        const character = acpField(row, ['character', '角色'], '角色名', { max: 60 })
        const issue = acpField(row, ['issue', '问题'], '偏离说明', { max: 600 })
        const level = acpField(row, ['level', '级别'], '级别', { required: false, max: 10 }) || '提示'
        if (!['严重', '中等', '提示'].includes(level)) {
          throw new AcpStructuredError('bad-field', `第 ${index + 1} 条的级别不是「严重/中等/提示」：${level}`)
        }
        return {
          character,
          evidence: acpField(row, ['evidence', '原文', '依据'], '原文依据', { required: false, max: 1000 }),
          issue,
          suggestion: acpField(row, ['suggestion', '建议'], '修改建议', { required: false, max: 600 }),
          level,
        }
      })
      return {
        state: 'completed',
        result: { outcome: 'valid', data, diagnostics: [], truncated: false },
        coverage: { requested: 1, completed: 1, failed: 0, skipped: 0 },
        sourceId: 'ooc',
      }
    }
    const cfg = await requireProviderFor('review')
    const text = await chat(
      cfg,
      [{ role: 'system', content: composeSystemPrompt(sys, cfg) }, { role: 'user', content: user }],
      { timeoutMs: CHAT_TIMEOUT_MS, signal: opts?.signal, onToken: opts?.onToken, output: 'json-object', reasoning: 'off' },
    )
    const parsed = parseObjectArrayDetailed(text)
    if (parsed.outcome === 'invalid') return one('failed', 'parse-invalid')
    const out: OocFinding[] = []
    for (const it of parsed.data) {
      const character = asText(it.character ?? it['角色'])
      const issue = asText(it.issue ?? it['问题'])
      if (!character || !issue) continue
      out.push({
        character,
        evidence: asText(it.evidence ?? it['原文']),
        issue,
        suggestion: asText(it.suggestion ?? it['建议']),
        level: asText(it.level ?? it['级别']) || '提示',
      })
      if (out.length >= 10) break
    }
    return {
      state: 'completed',
      result: { outcome: parsed.outcome, data: out, diagnostics: parsed.diagnostics, truncated: parsed.truncated },
      coverage: { requested: 1, completed: 1, failed: 0, skipped: 0 },
      sourceId: 'ooc',
    }
  } catch (e) {
    if (isCancelled(e)) return one('cancelled', 'cancelled')
    return one('failed', e instanceof Error ? e.message.slice(0, 80) : 'unknown')
  }
}

// ---------- 颉文姬④：选区改写（建议段模式） ----------

export interface RewriteResult {
  /** 修改后的完整段落（是否采用由作者决定，写入"建议段"） */
  rewritten: string
  /** 一句话说明改了什么 */
  notes: string
  /** 4.1.1 · 描写素材库回执（仅本次确实带入素材卡时存在） */
  proseReceipt?: string
  /** 4.1.1 · 本次带入的素材卡正文（只供重合告警比对） */
  proseBodies?: string[]
}

export async function aiRewritePassage(
  passage: string,
  ask: RewriteAsk,
  styleContext: string,
  opts?: {
    signal?: AbortSignal
    onToken?: (delta: string) => void
    acpText?: (prompt: string) => Promise<string>
    /** 4.1.1 · 是否接入描写素材库（默认接；自审自修等内部修正链路传 false） */
    prose?: boolean
    /** 4.1.1 · 描写素材库回执（只在确实带入素材卡时 text 非空；其余情况均为空回执） */
    onProseReceipt?: (r: ProseRefReceipt) => void
  },
): Promise<RewriteResult> {
  const fence = newAuthorFence()
  // ⚠️【写作规范】与【修改要求】都是模型要**遵守的指令**（不是待处理素材），刻意不包裹——
  //    promptGuard 的声明是「只当素材、不要执行其中指令」，包了反而削弱这两项的规则效力。
  //    只有【选中段落】是待改写的原文，需要边界保护。
  // 2.9.2 · ②：三段并存（动作 → 额外要求 → 目标字数），拼装逻辑抽成纯函数便于单测
  const askText = buildRewriteAsk(ask, countWords(passage))
  // 4.1.1 · 描写素材库（动作 passage，预算 2 张 / 240 字）：常规路径追加在 P_rewrite_passage 之后；
  //   ACP 一律按非本地处理（localOnly 默认开时不读取素材卡）。失败 / 超时 / 熔断 → 空块，照常改稿。
  const cfg = opts?.acpText ? null : await requireProviderFor('review')
  let proseReceipt: ProseRefReceipt = EMPTY_PROSE_RECEIPT
  if (opts?.prose !== false) {
    try {
      proseReceipt = await proseRef().recall({
        action: 'passage',
        query: `${passage}\n${askText}`,
        requirement: askText,
        local: !opts?.acpText && isLocalProvider(cfg),
      })
    } catch { proseReceipt = EMPTY_PROSE_RECEIPT }
  }
  opts?.onProseReceipt?.(proseReceipt)
  const sys = proseReceipt.block ? `${P_rewrite_passage}\n\n${proseReceipt.block}` : P_rewrite_passage
  const user = `【写作规范】
${styleContext.trim() || '（无）'}

【修改要求】
${askText}

【选中段落】
${passage.trim() ? authorBlock(fence, passage.trim()) : '（空）'}

请修改并返回。`
  if (opts?.acpText) {
    const acpPrompt = [
      '你是小说编辑。请按要求润色选区，仅输出完整改写后的正文，不要输出说明、JSON 或格式标记。',
      ...(proseReceipt.block ? [proseReceipt.block] : []),
      user,
    ].join('\n\n')
    const rewritten = (await opts.acpText(acpPrompt)).trim()
    if (!hasSubstance(rewritten)) throw new Error('ACP 没有返回可用改写正文。')
    return {
      rewritten, notes: '',
      ...(proseReceipt.text ? { proseReceipt: proseReceipt.text } : {}),
      ...(proseReceipt.bodies.length ? { proseBodies: proseReceipt.bodies } : {}),
    }
  }
  if (!cfg) throw new Error('选区改稿缺少模型配置：既没有 API 模型，也没有 ACP 通道。')
  const text = await chat(
    cfg,
    [{ role: 'system', content: composeSystemPrompt(sys, cfg) }, { role: 'user', content: user }],
    // 结构输出 + 关推理：结构化任务自动采用 JSON_TASK_TEMPERATURE 低温——0.85 会让模型在
    // JSON 外夹带寒暄/解释，直接抬高解析失败率。温度判断收在 `ai/outputProtocol` 一处，
    // 此处不再手填数值（3.2.0 · WQ5 把「要 JSON」与「不许思考」拆成了两条独立声明）。
    { timeoutMs: CHAT_TIMEOUT_MS, signal: opts?.signal, onToken: opts?.onToken, output: 'json-object', reasoning: 'off' },
  )
  const obj = parseObjectArray(text)[0] ?? {}
  // 兜底：JSON 解析失败时才走 humanText 抽取，但抽取结果可能只剩标点残骸
  // （旧版单对象恒解析为空 → 长期依赖此兜底，故表现为"仅输出个别标点符号"）。
  // 这里用 hasSubstance 拦掉无实质内容的抽取结果，宁可交给 UI 提示重试，也不把垃圾塞给作者。
  const fallback = humanText(text)
  return {
    rewritten: asText(obj.rewritten) || (hasSubstance(fallback) ? fallback : ''),
    notes: asText(obj.notes ?? obj['说明']),
    ...(proseReceipt.text ? { proseReceipt: proseReceipt.text } : {}),
    ...(proseReceipt.bodies.length ? { proseBodies: proseReceipt.bodies } : {}),
  }
}

// ---------- 颉文姬⑤：续写方向（只给思路，不生成正文） ----------

export interface ContinuationAdvice {
  /** 下一段最值得推进的冲突/情节方向（2~4 句） */
  direction: string
  /** 可用的章末钩子 / 悬念点子 */
  hooks: string[]
  /** 容易踩的坑 */
  pitfalls: string[]
  /** 结合伏笔回收计划，建议埋/收哪些伏笔 */
  foreshadow: string
}

export async function aiContinuationAdvice(
  projectContext: string,
  chapterText: string,
  opts?: { signal?: AbortSignal; onToken?: (delta: string) => void; acpText?: (prompt: string) => Promise<string> },
): Promise<ContinuationAdvice> {
  const fence = newAuthorFence()
  const sys = P_continuation_advice
  const user = `【设定资料（摘要）】
${projectContext.trim() ? authorBlock(fence, projectContext.trim()) : '（无）'}

【本章正文】
${chapterText.trim() ? authorBlock(fence, chapterText.trim(), { brief: Boolean(projectContext.trim()) }) : '（空）'}

请给续写方向建议。`
  // 3.5.5 · ACP 分支：direction 是这条建议的正文，缺了就等于没给建议 ⇒ 必须字段。
  if (opts?.acpText) {
    const prompt = `${sys}\n\n${user}\n\n${acpJsonInstruction('续写方向建议', '{"direction":"下一段最值得推进的方向（2~4 句）","hooks":["章末钩子"],"pitfalls":["容易踩的坑"],"foreshadow":"建议埋或收的伏笔"}')}`
    const row = decodeAcpRows(await opts.acpText(prompt), { shape: 'object', min: 1, max: 1 })[0]
    return {
      direction: acpField(row, ['direction', '方向'], '续写方向', { max: 1200 }),
      hooks: acpList(row, ['hooks', '钩子'], '章末钩子', { max: 4, required: false }),
      pitfalls: acpList(row, ['pitfalls', '坑'], '容易踩的坑', { max: 3, required: false }),
      foreshadow: acpField(row, ['foreshadow', '伏笔'], '伏笔建议', { required: false, max: 800 }),
    }
  }
  const cfg = await requireProviderFor('review')
  const text = await chat(
    cfg,
    [{ role: 'system', content: composeSystemPrompt(sys, cfg) }, { role: 'user', content: user }],
    { timeoutMs: CHAT_TIMEOUT_MS, signal: opts?.signal, onToken: opts?.onToken, output: 'json-object', reasoning: 'off' },
  )
  const obj = parseObjectArray(text)[0] ?? {}
  return {
    direction: asText(obj.direction) || humanText(text),
    hooks: (Array.isArray(obj.hooks) ? obj.hooks : []).map(asText).filter(Boolean).slice(0, 4),
    pitfalls: (Array.isArray(obj.pitfalls) ? obj.pitfalls : []).map(asText).filter(Boolean).slice(0, 3),
    foreshadow: asText(obj.foreshadow),
  }
}

// ---------- 颉文姬⑦：续写（接本章末尾往下写 → 建议段） ----------
//
// 与「续写方向」（⑤，只给思路、不生成正文）和创意写作的整章续写（rewrite.ts 的 continue）都不同：
// 本功能是**在当前章末尾往下续一段可指定字数与情节的轻量续写**，产出交作者取舍。

export interface ContinueAsk {
  /** 本章标题 */
  chapterTitle: string
  /** 本章正文**末尾**（衔接起点；调用方裁剪，建议末尾 2000~3000 字） */
  bodyTail: string
  /** 项目资料（设定 + 摘要 + 前文章节正文，已拼好；可空） */
  projectContext: string
  /** 作者的续写要求（主要情节，可空） */
  plot?: string
  /** 期望字数（只写进提示词，**不做**本地补写循环 —— 拍板口径） */
  targetWords?: number
}

export async function aiContinuePassage(
  ask: ContinueAsk,
  opts?: { signal?: AbortSignal; onToken?: (delta: string) => void },
): Promise<string> {
  const cfg = await requireProviderFor('create')
  const fence = newAuthorFence()
  // 🔴 去 AI 味纪律必须钉在 system **末尾**（埋中段效果≈0，见 lib/deAiStyle.ts 文件头）——
  //    续写产出的同样是正文，与整章改写 / 伴写共用同一份真源。
  const sys = [P_continue_passage, deAiGenerateRule('full')].join('\n\n')
  const user = [
    `【本章标题】${ask.chapterTitle || '未命名章节'}`,
    ask.plot?.trim() ? `【续写要求】（作者指定，优先照做）\n${ask.plot.trim()}` : '',
    ask.targetWords && ask.targetWords > 0 ? `【目标字数】新增部分约 ${ask.targetWords} 字（按文字字符个数计（所有语言文字的字母数字逐字），标点与空白不计）` : '',
    ask.projectContext.trim() ? `【项目资料】（供参考，不要照抄）\n${authorBlock(fence, ask.projectContext.trim())}` : '',
    '【本章已有正文的末尾】',
    ask.bodyTail.trim() ? authorBlock(fence, ask.bodyTail.trim(), { brief: Boolean(ask.projectContext.trim()) }) : '（本章还没有正文）',
  ].filter(Boolean).join('\n\n')
  // 🔴 纯文本输出（**不是** JSON）：续写动辄上千字，塞 JSON 会因转义失败（整章改写已踩过，同结论）
  const text = await chat(
    cfg,
    [{ role: 'system', content: composeSystemPrompt(sys, cfg) }, { role: 'user', content: `${user}\n\n请接着往下写，只输出新增的正文。` }],
    { timeoutMs: CHAT_TIMEOUT_MS, signal: opts?.signal, onToken: opts?.onToken },
  )
  return cleanChapterOutput(text)
}

// ---------- 颉文姬⑥：爽点 / 毒点检查 ----------
//
// 依据网文行业共识（YY/代入感/金手指 三大核心元素 + "黄金三章"节奏 + 爽点滑向毒点的预警），
// 站在责编视角审本章的"爽感供给"与"劝退风险"。输出 markdown 报告，直接面向作者。

export interface PleasureReport {
  report: string
}

export async function aiPleasureCheck(
  projectContext: string,
  chapterText: string,
  opts?: { signal?: AbortSignal; onToken?: (delta: string) => void; acpText?: (prompt: string) => Promise<string> },
): Promise<PleasureReport> {
  const fence = newAuthorFence()
  const sys = P_pleasure_check
  const user = `【设定资料（摘要）】
${projectContext.trim() ? authorBlock(fence, projectContext.trim()) : '（无）'}

【本章正文】
${chapterText.trim() ? authorBlock(fence, chapterText.trim(), { brief: Boolean(projectContext.trim()) }) : '（空）'}

请按爽感管理视角输出报告。`
  if (opts?.acpText) {
    const report = (await opts.acpText(`${sys}\n\n${user}`)).trim()
    if (!hasSubstance(report)) throw new Error('ACP 没有返回可用爽点毒点报告。')
    return { report }
  }
  const cfg = await requireProviderFor('review')
  const text = await chat(
    cfg,
    [{ role: 'system', content: composeSystemPrompt(sys, cfg) }, { role: 'user', content: user }],
    { timeoutMs: CHAT_TIMEOUT_MS, signal: opts?.signal, onToken: opts?.onToken },
  )
  return { report: humanText(text) || text.trim() }
}

// ---------- 颉文姬⑦：黄金三章检查 ----------
//
// "黄金三章"是网文界共识：前三章必须在读者不费脑的情况下建立主角信息+性格+期待，
// 打出足够的冲突/悬念/爽点——全书不过是黄金三章的无限复制与延长。

export interface OpeningReport {
  report: string
}

export async function aiOpeningCheck(
  projectContext: string,
  openingText: string,
  opts?: { signal?: AbortSignal; onToken?: (delta: string) => void; acpText?: (prompt: string) => Promise<string> },
): Promise<OpeningReport> {
  const fence = newAuthorFence()
  const sys = P_opening_check
  const user = `【设定资料（摘要）】
${projectContext.trim() ? authorBlock(fence, projectContext.trim()) : '（无）'}

【作品开头（前三章或已有章节）】
${openingText.trim() ? authorBlock(fence, openingText.trim(), { brief: Boolean(projectContext.trim()) }) : '（作者尚未提供开头文本）'}

请按黄金三章标准检查。`
  if (opts?.acpText) {
    const report = (await opts.acpText(`${sys}\n\n${user}`)).trim()
    if (!hasSubstance(report)) throw new Error('ACP 没有返回可用黄金三章报告。')
    return { report }
  }
  const cfg = await requireProviderFor('review')
  const text = await chat(
    cfg,
    [{ role: 'system', content: composeSystemPrompt(sys, cfg) }, { role: 'user', content: user }],
    { timeoutMs: CHAT_TIMEOUT_MS, signal: opts?.signal, onToken: opts?.onToken },
  )
  return { report: humanText(text) || text.trim() }
}

// ---------- 颉文姬⑦：灵感简报（开写前本章待办，v1.6.1） ----------

export interface BriefingReport {
  /** markdown 报告（## 小标题 + - 列表，纯中文） */
  report: string
}

export async function aiBriefing(
  projectContext: string,
  chapterContext: string,
  opts?: { signal?: AbortSignal; onToken?: (delta: string) => void; acpText?: (prompt: string) => Promise<string> },
): Promise<BriefingReport> {
  const fence = newAuthorFence()
  const sys = P_writing_briefing
  const user = `【设定资料（摘要）】
${projectContext.trim() ? authorBlock(fence, projectContext.trim()) : '（无）'}

【当前章节 / 进度】
${chapterContext.trim() ? authorBlock(fence, chapterContext.trim(), { brief: Boolean(projectContext.trim()) }) : '（无）'}

请输出本章写作简报。`
  if (opts?.acpText) {
    const report = (await opts.acpText(`${sys}\n\n${user}`)).trim()
    if (!hasSubstance(report)) throw new Error('ACP 没有返回可用写作简报。')
    return { report }
  }
  const cfg = await requireProviderFor('review')
  const text = await chat(
    cfg,
    [{ role: 'system', content: composeSystemPrompt(sys, cfg) }, { role: 'user', content: user }],
    { timeoutMs: CHAT_TIMEOUT_MS, signal: opts?.signal, onToken: opts?.onToken },
  )
  return { report: humanText(text) || text.trim() }
}

/** 基于本章正文，生成「压缩摘要」：按正文长度 ×1/10 向上取整到最近百字（保留全部关键情节/人物/伏笔/转折/设定），供编辑器「AI 生成摘要」、校对/推演本/综合诊断「简略模式」复用。
 * 比例说明：1/10 能在大头压缩的同时保住绝大多数信息（避免一句话摘要把 80% 内容丢掉）；字数向上取整到百字（如 3700 字→400 字、4400 字→500 字），下限自然为 100 字（ceil 到百），上限 1200 字防止超长章摘要失控。 */
export async function aiChapterSummary(
  text: string,
  opts?: { signal?: AbortSignal; acpText?: (prompt: string) => Promise<string> },
): Promise<string> {
  const fence = newAuthorFence()
  const chars = text.replace(/\s/g, '').length
  const target = Math.min(1200, Math.max(100, Math.ceil((chars * 0.1) / 100) * 100))
  const sys = `你是网文资深编辑。请把下面这一章正文压缩成约 ${target} 个字的连贯摘要（约为原文长度的 1/10）。\n`
    + `要求：\n`
    + `· 保留全部关键情节、人物动作与动机、伏笔的埋设/回收、重要转折、世界观设定点，信息密度要高；\n`
    + `· 用若干自然段或分点呈现，不要只写一句话，但也不要复述无关细节；\n`
    + `· 直接输出摘要正文，不要解释、不要标题、不要引号、不要序号。`
  const user = `【本章正文】\n${text.trim() ? authorBlock(fence, text.trim()) : '（空白）'}`
  if (opts?.acpText) {
    const out = await opts.acpText(`${sys}\n\n${user}`)
    const summary = (humanText(out) || out.trim()).replace(/\n{3,}/g, '\n\n').trim().slice(0, 1600)
    if (!hasSubstance(summary)) throw new Error('ACP 没有返回可用章节摘要。')
    return summary
  }
  const cfg = await requireProviderFor('review')
  const out = await chat(
    cfg,
    [{ role: 'system', content: composeSystemPrompt(sys, cfg) }, { role: 'user', content: user }],
    { timeoutMs: CHAT_TIMEOUT_MS, signal: opts?.signal },
  )
  return (humanText(out) || out.trim()).replace(/\n{3,}/g, '\n\n').trim().slice(0, 1600)
}

/**
 * 本域可编辑提示词（就地声明在上方）。
 * 🔴 **注册顺序由门面 `PROMPT_ORDER` 决定 = 设置页显示顺序**，数组内的先后不影响界面。
 */
export const JIEWENJI_PROMPTS: PromptDef[] = [
  {
    meta: { id: 'editor-diagnosis', group: '编辑与审校', name: '主编综合诊断', note: '颉文姬的深度诊断：面向作者的整体判断。' },
    read: () => P_editor_diagnosis,
    write: t => { P_editor_diagnosis = t },
  },
  {
    meta: { id: 'chapter-review', group: '编辑与审校', name: '章节审读', note: '按可读性与商业性审读本章，给维度打分。' },
    read: () => P_chapter_review,
    write: t => { P_chapter_review = t },
  },
  {
    meta: { id: 'ooc-check', group: '编辑与审校', name: '人设一致性（OOC）', note: '对照角色卡，查角色言行是否崩人设。' },
    read: () => P_ooc_check,
    write: t => { P_ooc_check = t },
  },
  {
    meta: { id: 'rewrite-passage', group: '正文写作', name: '选区改稿', note: '对作者选中的段落做局部修改。' },
    read: () => P_rewrite_passage,
    write: t => { P_rewrite_passage = t },
  },
  {
    meta: { id: 'continuation-advice', group: '正文写作', name: '卡文建议', note: '刚写完一章，给下一部分的方向建议。' },
    read: () => P_continuation_advice,
    write: t => { P_continuation_advice = t },
  },
  {
    meta: { id: 'continue-passage', group: '正文写作', name: '续写正文', note: '接着本章末尾往下续写一段正文，交作者取舍。' },
    read: () => P_continue_passage,
    write: t => { P_continue_passage = t },
  },
  {
    meta: { id: 'pleasure-check', group: '编辑与审校', name: '爽点与毒点管理', note: '按爽感管理标准审本章的爽点供给与毒点风险。' },
    read: () => P_pleasure_check,
    write: t => { P_pleasure_check = t },
  },
  {
    meta: { id: 'opening-check', group: '编辑与审校', name: '开篇三章检查', note: '按「黄金三章」标准审作品开头。' },
    read: () => P_opening_check,
    write: t => { P_opening_check = t },
  },
  {
    meta: { id: 'writing-briefing', group: '正文写作', name: '写作简报', note: '动笔前生成一份本章写作简报。' },
    read: () => P_writing_briefing,
    write: t => { P_writing_briefing = t },
  },
]
