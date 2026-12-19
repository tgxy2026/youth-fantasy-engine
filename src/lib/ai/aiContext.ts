// ============ 全项目资料上下文 ============
//
// 作用：把当前项目的「所有设定资料」打包成一份紧凑的纯文本，作为 AI 的背景知识。
//
// 为什么要单独一层：
//   1. 模型有上下文长度上限（本地小模型尤其吃紧），必须按重要性排序 + 预算裁剪，
//      而不是把库里所有字符一股脑塞过去。
//   2. 页签是 schema 驱动的，这里也按 TABS 遍历，以后新增页签自动纳入，不用改这里。
//   3. 任一存储读取失败都不能拖垮整体——AI 只是锦上添花，拿不到资料就少带一段，
//      绝不能报错阻断作者。

import * as db from '@/lib/db'
import { TABS } from '@/lib/schema'
import { clipText } from '@/lib/editor/textClip'
import { todayKey } from '@/lib/app/date'
import { buildSemanticRecallBlock } from '@/lib/semantic/inject'
import { buildEntitySubgraphBlock } from '@/lib/ai/entitySubgraph'
import { buildKbBlock } from '@/lib/search/kbInject'
import { getTempDocs, renderTempDocs } from '@/lib/ai/tempDocs'
import { buildProjectLevelHint } from '@/lib/ai/projectLevelHint'
import { CHAPTER_RESERVE_CHARS, budgetFromWindow, planFor } from '@/lib/ai/contextLayers'
import { genreLineForAI } from '@/lib/ai/aiGenreHint'
import { getActiveProvider } from '@/lib/aiCore/session'
import { effectiveWindowOf, lookupWindow, MIN_SANE_WINDOW } from '@/lib/ai/modelCapacity'
import { renderTable, DEFAULT_TABLE_MAX_CHARS, type RenderOpts } from '@/lib/ai/tableRender'
import { segCapOf } from '@/lib/ai/segBudget'
import { createContextAssembler } from '@/lib/ai/contextAssembler'
// 3.2.0 · WQ4：发送材料清单（由装配器的真实结果生成，不在事后回读资料重算）
import { manifestFromAssembled, type MaterialManifest } from '@/lib/ai/requestBudget'
import { loadProjectIntroTexts } from '@/lib/app/projectIntroForm'
import { sectionOf } from '@/lib/ai/contextSections'
import { buildChapterDigest, findRelatedChapters, idsUpToAnchor } from '@/lib/ai/chapterContext'
import type { AiContextSnapshot } from '@/lib/ai/aiRunTypes'
import type { KbReceiptHit } from '@/lib/search/knowledgeBase'

// 3.8.0 拆分收尾：章节清单 / 正文取用 / 角色名单 / 续写素材 / 相关章节召回已下沉到 chapterContext，
// 这里原样 re-export，既有 import 路径（组件 / 测试）保持不变。
export {
  buildChapterDigest, getChapterTexts, getRecentChapterTexts,
  getContinuationSources, loadCharacterNames,
} from '@/lib/ai/chapterContext'

export interface ProjectContextOptions {
  /**
   * 任务意图（3.2.0 · WQ4）：写进发送清单，便于事后区分"这次是为哪个功能取的资料"。
   * 缺省 `project-context`。
   */
  intent?: string
  /**
   * 总字符预算。**不传则按当前模型的上下文窗口算**（`窗口 × 0.5`，3.1.3 起）。
   *
   * 🔴 不再按项目字数分档：实测大多数用户用线上模型（32K~200K 窗口），
   *    按最保守的档给会让 AI 明明有空间却看不到设定（生成质量白掉）。
   *    只有在**读不到模型配置**时才回落到 `LAYER_PLANS[规模档].budget`。
   *    显式传值仍然优先（伴写 1200~1300、「AI 整理」的完整表等场景需要自己定）。
   */
  budget?: number
  /** 只包含这些页签（不传则按默认优先级全量） */
  onlyTabIds?: string[]
  /** 排除这些页签（例如「AI 整理」时正在整理的那张表另行单独完整给出） */
  excludeTabIds?: string[]
  /** 是否附带章节清单（卷 / 章标题 / 字数 / 摘要），默认 true */
  includeChapterList?: boolean
  /**
   * 是否注入**会随每次保存变化**的写作统计（作品体量、写作节奏摘要），默认 true。
   *
   * 🔴 3.3.5：续写（`creative/continuationPlan.ts`）传 `false`。它的预览快照要在发送前逐字比对，
   *    而这些统计值会因为作者刚敲的一个字就变（`体量：77671 → 77685`），
   *    比对必然误报「资料或模型已变化」，把功能整个挡死；对续写正文也无参考价值。
   */
  includeWriterStats?: boolean
  /**
   * 只出「骨架」：作品概览 + 章节清单，**不带任何页签资料、也不做相关章节召回**。
   * 酒馆「设定来源 = 背景设定」档用它 —— 世界规则交给作者提炼过的背景设定，
   * 这里只保留「这本书写到哪了」这条最小上下文（章节清单每章带 120 字摘要，够用且便宜）。
   */
  skeletonOnly?: boolean
  /**
   * #015：焦点章节 id。指定后，上下文会优先带入与它**相关**的章节（人物共现 + 叙事邻接），
   * 而不是把章节清单从头截断 —— 长篇时后者喂给模型的往往只有开头几章，越写到后面越失准。
   */
  focusChapterId?: string
  /** 相关章节召回条数上限，默认 8 */
  relatedChapterLimit?: number
  /**
   * 3.9.0 · Phase A2：焦点章「关联实体图谱」子图（relations / 未回收伏笔 / 物品持有）。
   * 默认在有焦点章且非 `skeletonOnly` 时开启；显式 `false` 关闭（如伴写这类极轻量档）。
   * 子图独立封顶（≤ 预算 14%），内容确定（同库态逐字可复现），真实计入 MaterialManifest。
   */
  entitySubgraph?: boolean
  /**
   * #013 语义召回：在「相关章节召回」之后**再补一段**〖语义召回〗。
   * 需要作者配好嵌入模型、且已建过索引；任一条件不满足 ⇒ 静默跳过（零副作用）。
   * 显式传 false 可关掉（留给"AI 整理"这类不需要语义召回的场合）。
   */
  semantic?: boolean
  /** 语义召回条数上限，默认 6 */
  semanticLimit?: number
  /**
   * #017 知识库：在〖语义召回〗之后再补一段〖参考资料〗（作者挂载的外部文档）。
   * 🔴 不传也算**开** —— 判定权交给「有没有已启用的资料」（作者在素材页勾选启用即视为显式开启）。
   *    为什么不加一层"必须传 true"的默认关：只要有一个调用点漏传，这功能就**静默死掉**了，
   *    而那种 bug 比"多带一段文字"难查得多。显式传 false 仍然可以关掉。
   */
  kb?: boolean
  /**
   * 是否附「本次附加文件」（AI 弹窗里一次性拖入的临时资料）。
   * 默认 true（既有调用点行为不变）；WCP 资料包**必须传 false** ——
   * 那些文件只属于当时那次对话，不属于长期设定/底包，导出后会被网页模型反复看到。
   */
  includeTempDocs?: boolean
  /** 参考资料召回条数上限，默认 4 */
  kbLimit?: number
  /**
   * 4.0 · 参考资料命中回执回调（与返回值里的 `kbRecall` 同一份数据）。
   * 调用方（运行账本 / 测试）可据此知道本次实际参考了哪几段资料；无命中时不调用。
   */
  kbReceipt?: (hits: KbReceiptHit[]) => void
  /**
   * 4.0 · 本次不带「未用」状态的灵感素材（只过滤 `灵感素材` 表里 状态=未用 的行，其余照常）。
   * 默认 false（与既有行为一致）；由续写 / 创意类入口的显式开关按会话偏好传入。
   */
  excludeUnusedIdeas?: boolean
  /**
   * 🆕 3.0.3 · 〖参考资料〗段的总长上限，默认 2400。
   * 伴写（AI 补全）的总预算只有千余字，必须传更小的值 —— 否则这一段会被预算闸**整段丢掉**，
   * 变成"接了线却依然读不到"（本轮修的就是这类静默失效）。
   */
  kbMaxChars?: number
  /**
   * 🆕 3.1.3 · 单张设定表的字符上限（默认 `min(单段上限, 1600)`）。
   *
   * 表超过它就**先减列、再减行**（见 `ai/tableDigest.ts`），而不是整段塞进装配器再被裁/被丢。
   * 传 `Number.POSITIVE_INFINITY` = 不压（"AI 整理"这类**需要看全表**的场合，
   * 以及测排序/稳定性的用例要用它把变量挡掉）。
   */
  tableMaxChars?: number
  /**
   * 是否在正文尾部附一段「（注：以下资料因长度预算未带入…）」。默认 true。
   * 酒馆模式传 false —— 它把 dropped 交给 buildSystemPrompt 生成**独立的**
   * 〖未带入的资料〗 层（结构化、位置更靠近生成点），两处一起写等于同一件事说两遍。
   * 其余 AI 功能（整理 / 校对 / 审计）不消费 dropped 数组，保持默认 true 以免丢声明。
   */
  inlineDropNote?: boolean

  // ===== 酒馆模式（方案 §4.2）：以下三项只加参数，不传即完全维持原行为 =====
  /**
   * 视角档位。
   * · 'character-view' —— 角色视角：只带角色的「常识」（世界观 / 角色 / 关系 / 名词），
   *   **排除作者侧资料**（全书总纲、分卷大纲、章节细纲、伏笔追踪、爽点节奏、支线剧情、灵感素材…），
   *   并进一步隐藏常识表内的**作者侧字段**（结局归宿 / 隐藏设定 / 演变轨迹 / 关系终点…，见
   *   AUTHOR_SIDE_FIELDS）—— 只排页签不够：常识表里混着未来向列，会照样把结局递到演员手里。
   *   理由：那些是作者侧资料，带进去等于剧透，AI 会变成「知道结局的演员」，
   *   「测试角色真实反应」这个目的直接归零。
   * · 'director-view' —— 导演视角：作者侧资料照带，但**锚点仍然生效**（只看截至锚点的大纲与伏笔）。
   */
  viewMode?: 'character-view' | 'director-view'
  /**
   * 叙事锚点（章节 id）。指定后，章节清单与相关章节召回**只保留锚点章及之前的** ——
   * 之后再发生的事，此刻的角色不可能知道。
   */
  anchorChapterId?: string
  /**
   * 知情者过滤：`secrets`（知情权限）只带入「该角色是知情者」的条目。
   * 与「扮演设定的知识边界」互补 —— secrets 管事实边界，扮演设定管认知范围。
   */
  knowerName?: string
}

export interface ProjectContextResult {
  /** 拼好的上下文文本（可能为空串，表示项目还没填任何资料） */
  text: string
  /** 实际带入的段落名，供 UI 展示「已带入：世界设定 / 主要角色 …」 */
  sections: string[]
  /** 因预算不足被丢弃的段落名 */
  dropped: string[]
  chars: number
  /**
   * 本次装配的**发送材料清单**（3.2.0 · WQ4）：
   * 每段进了多少、是裁剪还是丢弃、为什么；连同预算与耗时一起交给调用方。
   * 🔴 只在真正装配完成后才有；`skeletonOnly` 等轻量路径同样会给（清单不会凭空变大）。
   */
  manifest?: MaterialManifest
  /** 4.0 · 参考资料命中回执（仅当本次真的召回到片段时才有） */
  kbRecall?: KbReceiptHit[]
}

/**
 * 上下文段落优先级：越靠前越先塞进预算。
 * 依据：世界观与主角设定是一致性的根，其次是结构性大纲，最后才是运营台账。
 * 刻意排除 progress（写作进度）——纯码字流水，对模型是纯噪音。
 *
 * 2026-09-17 审计修正两处：
 *  · `style`（写作规范）由第 23 位前移 —— 它是"每次生成都要遵守的约束"，体积小却直接决定文风是否一致；
 *    排在末尾等于"长篇后期预算一紧就先丢它"，代价最大、收益最小。原注释把它归进"运营台账"是一处误判。
 *  · `faction-rels`（势力关系）补入 —— 原先**不在本表**，只能靠下方 for 循环"兜底追加"到最末，
 *    结果是明明有数据却几乎带不进去（AI 判断势力格局正需要它）。
 *  🔴 凡新增资料型页签，务必登记进本表 —— 兜底机制只保证"不丢数据"，不保证"进得了预算"。
 */
const PRIORITY: string[] = [
  'positioning',      // 作品信息
  'worldbase',        // 世界设定
  'power',            // 力量体系
  // 制度页签（2026-10-02 · 2.7.1 §8.4）：紧贴世界设定/力量体系 —— 它们是「这个世界怎么运转」，
  // 与前三者同属"开书定位"层的顶层档案，比角色/势力更该先占预算。
  'politics',         // 政治架构
  'economy',          // 经济基础
  'belief',           // 宗教信仰
  'justice',          // 司法制度
  'master',           // 全书总纲
  'char-main',        // 主要角色
  'relations',        // 人物关系
  'char-secondary',   // 次要角色
  'style',            // 写作规范
  'terms',            // 名词术语
  'nations',          // 国家势力
  'faction-rels',     // 势力关系
  'geography',        // 地理风物
  'races',            // 种族生物
  'items',            // 物品资源
  'history',          // 历史事件
  'misc-settings',    // 其他设定（世界构建的兜底页，2026-09-20 新增；当晚由表格改卡片型）
  'volume-outline',   // 分卷大纲
  'chapter-master',   // 章节总表
  'chapter-outline',  // 章节细纲
  'foreshadow',       // 伏笔追踪
  'timeline',         // 时间脉络
  'subplots',         // 支线剧情
  'secrets',          // 知情权限
  'hookpoints',       // 爽点节奏
  'char-npc',         // NPC 角色卡
  'changelog',        // 设定变更
  'ideas',            // 灵感素材
]

/**
 * 作者侧资料：写的是「故事将如何发展」，不是「角色此刻知道什么」。
 * 酒馆模式的「角色视角」下必须排除 —— 参见 ProjectContextOptions.viewMode 的说明。
 */
const AUTHOR_SIDE_TABS = [
  'master',            // 全书总纲
  'volume-outline',    // 分卷大纲
  'chapter-outline',   // 章节细纲
  'chapter-master',    // 章节总表
  'foreshadow',        // 伏笔追踪
  'hookpoints',        // 爽点节奏
  'subplots',          // 支线剧情
  'ideas',             // 灵感素材
  'style',             // 写作规范（作者规范，非角色认知）
  'changelog',         // 设定变更（作者侧台账）
]





/**
 * 「保密等级」= 信息档位（定义见 schema 的字段说明）：在此决定**条目**进上下文预算的先后。
 * 数值越小越先塞：S 必带 → A 优先 → B 常规 → C 最先丢，**D 永不进**（见 isPrunedForAI）。
 *
 * 🔴 它同时是「可见性」的依据（角色视角排除 S 级），但那一步在渲染层做，不在这里 ——
 *   本文件里它只管顺序与 D 档剔除；角色视角的 S 级剔除落在**渲染层**（`RenderOpts.hideSecretRows`
 *   → `isSecretRow`，见 sectionOf / renderCards / renderTable / renderActiveSubSets），
 *   两件事分开放，免得日后改一处忘另一处。
 * 🔴 未填 / 未知值一律按中性（= B 档）。**绝不能当 C** —— 否则历史数据会因为当年没标等级
 *   而被排到最后优先丢弃，等于用一个新功能把老项目的数据静默降级。
 */
// 保密等级的三件事（可见性 / 预算顺序 / D 级剔除）已抽到 `ai/secrecy.ts` ——
// aiContext 贴着 1200 行结构闸。下面 re-export 保持既有 import 路径可用。
export { isPrunedForAI, isSecretRow } from '@/lib/ai/secrecy'

// 单元格字符上限（含 LONG_FIELDS 名单）已抽到 `ai/fieldCap.ts` —— aiContext 贴着 1200 行结构闸。

/**
 * 纯系统调度元数据：**不往提示词里写**。
 *
 * 「保密等级」的使命是"排预算顺序 + 决定可见性"，这两件事在装配层就完成了；
 * 渲染成裸字母（S/A/B/C）喂给模型毫无意义 —— 模型无法解释它，还会被诱导去追问，
 * 纯噪音且白占 token（长篇下这一列的累积量不小）。
 * 它仍然完整参与排序（见 rankOf）与将来的行过滤，只是不出现在提示词里。
 */
export { SYSTEM_META_FIELDS } from '@/lib/ai/tableRender'

/**
 * 写作节奏摘要（2.9.1）。
 *
 * 数据源＝`dailyStats`（编辑器保存章节时自动记录的**净增量**），不是《写作进度》的手工登记 ——
 * 前者是产量数字的权威口径（见写作面板的「近 7 日产量」卡），后者只记作者自己填的计划完成情况。
 *
 * 🔴 只输出**聚合统计**、绝不逐日罗列：模型需要的是「多久没写、节奏稳不稳」，
 *    逐日流水账既占预算，又容易被当成需要复述的内容。
 * 窗口 30 天：够看出断更与节奏，又不会长到失真。
 */
async function buildPaceDigest(): Promise<string> {
  const stats = await db.getDailyStats()
  if (!stats.length) return ''
  const map = new Map(stats.map(s => [s.date, s.words]))
  const WINDOW = 30
  const today = new Date()
  const keys: string[] = []
  for (let i = WINDOW - 1; i >= 0; i--) {
    const d = new Date(today)
    d.setDate(d.getDate() - i)
    keys.push(todayKey(d))
  }
  const wordsOf = (k: string) => map.get(k) ?? 0
  const activeDays = keys.filter(k => wordsOf(k) > 0).length
  const total = keys.reduce((s, k) => s + wordsOf(k), 0)
  if (!activeDays && !total) return ''
  // 连续码字（从今天或昨天往前数；今天还没写则不打断）
  let streak = 0
  {
    const cur = new Date(today)
    if (wordsOf(todayKey(cur)) === 0) cur.setDate(cur.getDate() - 1)
    for (;;) {
      if (wordsOf(todayKey(cur)) > 0) { streak++; cur.setDate(cur.getDate() - 1) } else break
    }
  }
  // 窗口内最长断更 + 最近一次有产出的日子距今几天
  let longestGap = 0, run = 0
  for (const k of keys) {
    if (wordsOf(k) > 0) run = 0
    else { run++; longestGap = Math.max(longestGap, run) }
  }
  let sinceLast = -1
  for (let i = 0; i < WINDOW; i++) {
    const k = keys[WINDOW - 1 - i]
    if (wordsOf(k) > 0) { sinceLast = i; break }
  }
  return [
    `近 ${WINDOW} 日：有 ${activeDays} 天在写，合计 ${total} 字，活跃日均 ${Math.round(total / Math.max(1, activeDays))} 字`,
    `连续码字 ${streak} 天；窗口内最长断更 ${longestGap} 天`,
    sinceLast >= 0 ? `最近一次码字：${sinceLast === 0 ? '今天' : `${sinceLast} 天前`}` : `近 ${WINDOW} 日没有码字记录`,
  ].join('\n')
}

function clip(s: string, n: number): string {
  return clipText(s, n, true) // 压空白再截断 —— 见 lib/textClip.ts
}

/**
 * 打包当前项目的全部设定资料。
 * 按 PRIORITY 顺序累加，超预算的段落被丢弃并记录在 dropped 里（UI 可提示作者）。
 */
/**
 * 最近一次装配结果（模块级）。
 * 🔴 用途：§10.3 #2「上下文查看」—— 让运行账本记下「本次任务实际带了什么」。
 *    长任务在本项目里是**串行互斥**的（见 creativeSession「与创作互斥」），故「最近一次」
 *    即「本次任务那次」；调用方仍应按 `at` 与任务起始时刻比对，避免张冠李戴。
 */
let lastAssembly: AiContextSnapshot | null = null

/** 读最近一次装配结果（供账本记录；调用方自行按 `at` 判归属） */
export function lastContextAssembly(): AiContextSnapshot | null {
  return lastAssembly
}



/**
 * 默认上下文预算：**按当前模型的上下文窗口算**（3.1.3）。
 *
 * `窗口 × 0.5`（1 token ≈ 1 中文字符，一半给资料、一半给提示词与回复）。
 * 读不到模型配置（没配 / 单测环境 / 读失败）⇒ 回落项目规模档。
 *
 * 🔴 用**动态 import**：`aiCore/session` 是配置层，`aiContext` 是装配层，
 *    静态互相引用会把「读配置」拖进每次纯装配的调用链，也让单测更容易炸。
 */
/** 读取当前活动模型（仅在一次装配中查一次，同时用于预算推算与清单来源标注） */
async function readActiveProviderSafe() {
  try { return await getActiveProvider() }
  catch { return null }
}

/** 推算预算：优先复用已读出的活动模型（零重复查询），不传则按兜底读一次 */
async function resolveContextBudgetFromProvider(fallback: number, preloaded?: Awaited<ReturnType<typeof getActiveProvider>> | null): Promise<number> {
  try {
    const p = preloaded !== undefined ? preloaded : await getActiveProvider()
    if (!p) return fallback
    return budgetFromWindow(effectiveWindowOf(p))
  } catch {
    return fallback
  }
}

function windowInfoOf(p: Awaited<ReturnType<typeof getActiveProvider>>): { window: number; source: 'user' | 'preset' | 'fallback' } | null {
  if (!p) return null
  const source: 'user' | 'preset' | 'fallback' = (typeof p.contextWindow === 'number' && p.contextWindow >= MIN_SANE_WINDOW)
    ? 'user'
    : (lookupWindow(p.model) ? 'preset' : 'fallback')
  return { window: effectiveWindowOf(p), source }
}

export async function buildProjectContext(opts: ProjectContextOptions = {}): Promise<ProjectContextResult> {
  const t0 = Date.now()
  const pid = db.getCurrentProjectId()
  // 合并顶部独立读库：项目统计、活动模型与锚点白名单并行一次取回（避免首尾重复读取）
  const [projStats, activeProvider, anchorAllow] = await Promise.all([
    db.getProjectStats(pid).catch(() => ({ chapters: 0, words: 0, volumes: 0 })),
    readActiveProviderSafe(),
    opts.anchorChapterId ? idsUpToAnchor(opts.anchorChapterId) : Promise.resolve(null),
  ])
  const resolveContextBudget = (fallback: number) => resolveContextBudgetFromProvider(fallback, activeProvider)
  // 3.0 · W1-2 规模门（§10.3 #2）：预算与召回数**按项目体量**取档，不再写死 12000 ——
  //    长篇（百万字）时那点预算只够塞开头几章，模型看到的「前文」永远是第 1 章。
  // 🔴 小项目（< 10 万字）档位与改造前**逐字一致**（budget 12000 / related 8）—— 中短篇手感零变化。
  const plan = planFor(projStats.words)
  const budget = opts.budget ?? await resolveContextBudget(plan.budget)
  // skeletonOnly：页签一个都不带（下面 for 循环里的 only 命中判定于是全部不通过），
  // 而「作品概览」在循环之前无条件 push、「章节清单」由 includeChapterList 单独控制 → 两块都留着。
  const only = opts.skeletonOnly
    ? new Set<string>()
    : (opts.onlyTabIds ? new Set(opts.onlyTabIds) : null)
  const exclude = new Set(opts.excludeTabIds ?? [])
  // 酒馆模式 · 角色视角：排除作者侧资料（带进去 = 剧透，详见 viewMode 说明）
  if (opts.viewMode === 'character-view') {
    for (const id of AUTHOR_SIDE_TABS) exclude.add(id)
  }

  /**
   * 章节清单要**先算再装配** —— 预留额度按它的真实长度定（见下方 reserve）。
   *
   * 3.1.3 · R3（主人 2026-10-18 拍板 A+B）：short 档预算 12000 → 16000，
   * 同时给清单独占一块预留。两件事必须一起做：
   *   · 只抬预算不预留 ⇒ 贪心装载照样把空间吃光，清单位次太靠后，实测 32000 时仍进不来；
   *   · 只预留不抬预算 ⇒ 得从设定段里硬扣，人物关系被裁、丢弃反而变多（实测净损）。
   */
  const chapterDigest = opts.includeChapterList === false
    ? ''
    : await buildChapterDigest(plan.digestChapters, opts.anchorChapterId).catch(() => '')

  /**
   * 预留 = 清单实际长度（上限 `CHAPTER_RESERVE_CHARS`）。
   * 🔴 别改成固定比例：清单只有 800 字时留 3600 会白白浪费，把「写作规范 / 势力关系」
   *    这类小段挤出去（这正是"修一个问题造一个问题"）。清单为空时预留为 0。
   */
  const reserve = chapterDigest ? Math.min(chapterDigest.length + 40, CHAPTER_RESERVE_CHARS) : 0

  /**
   * 装配器：负责「放不放得下 / 放不下怎么裁 / 如何如实申报」。
   * 实现与实测数据见 `lib/ai/contextAssembler.ts` 与 `lib/ai/segBudget.ts`。
   */
  const asm = createContextAssembler(budget, { inlineDropNote: opts.inlineDropNote, reserve })
  const push = asm.push

  // 🆕 3.0.3 · 项目级查询文本（书名 + 简介）—— 供**没有焦点章**的调用点
  //   （AI 助手 / 灵感创作 / AI 伴写…）做〖参考资料〗召回的降级 query。
  //   参考资料是作者**全项目共用**的素材，不该因为某个功能没有"当前写到哪"就一段都读不到。
  let projectLevelQuery = ''

  // 🆕 3.0.3 · 本次附加文件（AI 弹窗「附加文件」的一次性资料，不落库、不进索引）。
  // 🔴 放在**整条序列的最前面**（还在「作品概览」之前）：它是作者**显式**递进来的东西，
  //    优先级应当高于一切自动装配的资料。实测踩过：若放在各类"召回"之后，只要有设定段
  //    先占满预算，附件就会把后者**挤出**预算闸（`push` 超限即丢）——而显式给的东西
  //    被静默丢掉，比参考资料没进来严重得多。
  //    机制与生命周期纪律见 `lib/ai/tempDocs.ts`（独立模块：aiContext 已贴着 1200 行结构闸）。
  if (opts.includeTempDocs !== false && getTempDocs().length > 0 && !opts.skeletonOnly) {
    // 作者显式递进来的东西整块进，不参与单段裁剪
    push('本次附加文件', renderTempDocs(getTempDocs()), { whole: true })
  }

  // 头部：稳定作品身份（书名 / 类型 / 简介）置于前缀首部以最大化 LLM Prompt Cache 命中；
  // 高频随保存变化的「体量」与「写作节奏」统一下沉到动态尾部（ordered 设定块之后）。
  let dynamicVolumeLine = ''
  try {
    const proj = await db.getProject(pid)
    if (proj) {
      const introText = await loadProjectIntroTexts([{ id: pid, intro: proj.intro }])
        .then(map => map[pid] ?? '')
        .catch(() => proj.intro ?? '')
      const [genreLine, levelHint] = await Promise.all([
        genreLineForAI(proj.genre),
        buildProjectLevelHint(),
      ])
      const head = [
        `书名：${proj.name}`,
        genreLine,
        introText ? `简介：${clip(introText, 200)}` : '',
      ]
        .filter(Boolean)
        .join('\n')
      push('作品概览', head)
      if (opts.includeWriterStats !== false) {
        dynamicVolumeLine = `体量：${projStats.volumes} 卷 / ${projStats.chapters} 章 / ${projStats.words} 字`
      }
      projectLevelQuery = [
        proj.name,
        introText ? clip(introText, 200) : '',
      ]
        .filter(Boolean)
        .join('\n')
        .concat('\n', levelHint)
    }
  } catch {
    // 拿不到项目信息也照常往下走
  }

  const byId = new Map(TABS.map(t => [t.id, t]))
  const ordered = PRIORITY.filter(id => byId.has(id))
  // 兜底：schema 里新增但没写进 PRIORITY 的页签，追加在末尾（除 progress）
  for (const t of TABS) {
    if (t.type !== 'form' && t.type !== 'card' && t.type !== 'table') continue
    if (t.id === 'progress' || ordered.includes(t.id)) continue
    ordered.push(t.id)
  }

  // 角色视角下再过滤一层「作者侧字段」（段落级排除管不到表内的未来向列，见 AUTHOR_SIDE_FIELDS 说明）
  /**
   * 单表上限跟预算走（三档都要兜住，别用固定值）：
   *   · 小预算（伴写 1300，segCap 2000）—— 至少给 1600，否则一张表就吃光额度；
   *   · short 档 16000 —— 约 1920（≈ 表头 + 10 条摘要），八张表约 1.5 万刚好装得下；
   *   · 大预算（epic 48000 / 测试用的 20 万）—— 按 12% 放大，别把本来就宽裕的场景压瘦。
   * 上限再夹一道 segCap（单段上限），保证不会单表突破装配层预算。
   */
  const tableMaxChars = opts.tableMaxChars
    ?? Math.min(segCapOf(budget), Math.max(DEFAULT_TABLE_MAX_CHARS, Math.floor(budget * 0.12)))
  const renderOpts: RenderOpts = {
    hideAuthorFields: opts.viewMode === 'character-view',
    excludeUnusedIdeas: opts.excludeUnusedIdeas === true,
    // S 级（绝密 / 剧透）在角色视角下整行剔除 —— 见 RenderOpts.hideSecretRows 的说明
    hideSecretRows: opts.viewMode === 'character-view',
    tableMaxChars,
  }

  /**
   * 单遍装载（3.1.3 定稿）：先并发读取各页签内容，再严格按 PRIORITY 顺序写入装配器，
   * 确保输出逐字节稳定且大幅缩短多表 IDB/IPC 串行等待。
   */
  const activeTabIds = ordered.filter(id => (!only || only.has(id)) && !exclude.has(id))
  const wantEntitySubgraph = opts.entitySubgraph ?? (!!opts.focusChapterId && !opts.skeletonOnly)
  const wantRelated = !!opts.focusChapterId && !opts.skeletonOnly
  const wantSemantic = Boolean(opts.semantic !== false && opts.focusChapterId && !opts.skeletonOnly)
  const wantKb = opts.kb !== false && !opts.skeletonOnly

  let kbRecall: KbReceiptHit[] | undefined
  // 页签加载与五路后置召回全部并行触发，随后严格按原先后顺序 push
  const [tabBodies, paceDigestRes, subgraphRes, relatedRes, semanticRes, kbRes] = await Promise.all([
    Promise.all(activeTabIds.map(async id => {
      const tab = byId.get(id)!
      // 章节总表按卷建表后，行分散在 chapter-vol-* 各表，需合并所有卷台账再渲染
      const body = id === 'chapter-master'
        ? renderTable(tab, await db.getAllChapterLedgerRows(), renderOpts)
        : await sectionOf(tab, opts.knowerName, renderOpts)
      return { name: tab.name, body }
    })),
    opts.includeWriterStats !== false
      ? buildPaceDigest().catch(() => '')
      : Promise.resolve(''),
    wantEntitySubgraph && opts.focusChapterId
      ? buildEntitySubgraphBlock({
        projectId: pid,
        focusChapterId: opts.focusChapterId,
        budget,
        viewMode: opts.viewMode,
        knowerName: opts.knowerName,
        allowChapterIds: anchorAllow,
      }).catch(() => '')
      : Promise.resolve(''),
    wantRelated && opts.focusChapterId
      ? findRelatedChapters(opts.focusChapterId, opts.relatedChapterLimit ?? plan.relatedChapters).catch(() => [])
      : Promise.resolve([]),
    wantSemantic && opts.focusChapterId
      ? buildSemanticRecallBlock({
        projectId: pid,
        focusChapterId: opts.focusChapterId,
        hideSecretRows: opts.viewMode === 'character-view',
        allowChapterIds: anchorAllow,
        // 角色视角：FTS5 路同样要剔除作者侧未来向页签（与 sectionOf 的页签排除同口径）
        denyTabIds: opts.viewMode === 'character-view' ? new Set(AUTHOR_SIDE_TABS) : null,
        limit: opts.semanticLimit,
      }).catch(() => '')
      : Promise.resolve(''),
    wantKb
      ? buildKbBlock({
        focusChapterId: opts.focusChapterId,
        fallbackQuery: projectLevelQuery,
        limit: opts.kbLimit,
        maxChars: opts.kbMaxChars,
        onReceipt: hits => {
          kbRecall = hits
        },
      }).catch(() => '')
      : Promise.resolve(''),
  ])

  for (const { name, body } of tabBodies) {
    push(name, body)
  }

  // 动态写作状态（体量 + 写作节奏）：置于稳定设定前缀之后，确保静态世界/角色/术语前缀字节稳定、可命中缓存
  if (opts.includeWriterStats !== false) {
    const paceParts = [dynamicVolumeLine, paceDigestRes].filter(Boolean).join('\n')
    if (paceParts) push('写作节奏', paceParts)
  }

  // 3.9.0 · Phase A2：焦点章「关联实体图谱」
  if (subgraphRes) push('关联实体图谱', subgraphRes)

  // #015：相关章节召回
  if (wantRelated && relatedRes.length > 0) {
    // 锚点生效时，锚点之后的章节不进召回（否则等于把「未来」喂给此刻的角色）
    const related = anchorAllow ? relatedRes.filter(c => anchorAllow.has(c.id)) : relatedRes
    if (related.length > 0) {
      const relLines: string[] = [
        `（与当前章节关联度最高的 ${related.length} 章，含人物共现与叙事邻接，供判断前后文一致性）`,
      ]
      for (const c of related) {
        const sum = c.summary?.trim() ? ` — ${clip(c.summary, 120)}` : ''
        const snippet = c.content?.trim() ? '\n' + clip(c.content, 500) : ''
        relLines.push(`◆ ${c.title || '未命名章节'}（${c.wordCount || 0}字·${c.status}）${sum}${snippet}`)
      }
      push('相关章节召回', relLines.join('\n'))
    }
  }

  // #013 语义召回
  if (semanticRes) push('语义召回', semanticRes)

  // #017 知识库参考资料
  if (kbRecall?.length) {
    try { opts.kbReceipt?.(kbRecall) } catch { /* 回执是旁路 */ }
  }
  if (kbRes) push('参考资料', kbRes)

  if (chapterDigest) {
    // 它是「写到哪了」的唯一来源 ⇒ 允许动用预留额度，否则永远排不到
    push('章节清单', chapterDigest, { reserved: true })
  }

  // 收尾：被丢弃 / 被裁剪的段落都在文末如实声明（否则模型会把残缺当全集）
  const built = asm.build()
  // 3.2.0 · WQ4：发送材料清单 —— 由**装配的真实结果**生成（每段进了多少 / 裁剪还是丢弃 / 为什么），
  // 连预算与实际窗口一起交回调用方；名单不在事后回读资料重算（那会把"后来改过的"记成"当时发过的"）。
  const win = windowInfoOf(activeProvider)
  const manifest = manifestFromAssembled(built, {
    intent: opts.intent ?? 'project-context',
    ...(win ? { window: win.window, windowSource: win.source } : {}),
    assembleMs: Date.now() - t0,
  })
  // 3.0 · W1-2c：记下本次装配（供运行账本「上下文查看」）；清单随后一起记 ——
  // 🔴 先算清单再赋值：否则账本里存的是"没有清单"的旧快照，作者永远看不到未带入原因。
  lastAssembly = {
    at: Date.now(), sections: built.sections, dropped: built.dropped, trimmed: built.trimmed,
    chars: built.chars, budget, manifest,
    ...(kbRecall?.length ? { kbRecall } : {}),
  }
  return {
    text: built.text, sections: built.sections, dropped: built.dropped, chars: built.chars, manifest,
    ...(kbRecall?.length ? { kbRecall } : {}),
  }
}

/**
 * 伴写专用「相关设定切片」——**刻意极短且只取四类**。
 *
 * 为什么另开一个函数、而不复用 buildProjectContext 的默认口径：
 *   伴写是"停笔即出"的低打扰场景，端到端延迟直接决定手感（27B 实测已 3.3s）。
 *   默认口径下，2000 预算会被**章节清单（目录）**和"相关章节召回"吃掉大半 ——
 *   可伴写已经拿到了光标前正文，再给卷/章目录纯属重复，真正的设定反而挤不进来。
 * 故此处：① 关掉章节清单；② 只带这四类 ——
 *   作品信息（是不是这本书）/ 世界设定 / 主要角色（身份称谓别写错）/ 名词术语（专名别漂移）。
 *   《写作规范》由调用方单独摘取（只取 3 个字段，比整表带过来更省更准），故不在此重复。
 */
/**
 * AI 伴写（inline ghost）的设定简报。
 *
 * 🔴 预算 900 → **1300**（3.0.3）：原先 900 只够装 4 个设定页，而本轮要给伴写接上〖参考资料〗
 *    （作者挂载的素材）—— 400 字上限 + 段头在 900 里根本挤不下，会被预算闸**整段丢掉**
 *    （就是"接了线却读不到"）。多出的 400 字对伴写影响很小：它只输出 40~110 token，
 *    且上下文有 `ghostCtxCache` 缓存、并非每句话都重新装配。
 *    ⚠️ **别顺手把预算开大"多带点东西"** —— 当初从 2000 降到 900，正是因为章节目录吃光预算、
 *    真正该给的设定反而挤不进来（见 `useNovelEditorGhost.ts` 的注释）。
 *
 * 🔴 传 `focusChapterId` 是**为了让〖参考资料〗用"当前章正文"做召回 query**（比书名准得多）。
 *    但必须同时关掉两段随焦点章而来的召回，否则会把预算吃光：
 *    · `relatedChapterLimit: 0` ⇒ 〖相关章节召回〗不产出（伴写已有光标前正文，不需要它）；
 *    · `semantic: false`        ⇒ 〖语义召回〗不发请求（同理由，且它是全书片段、更贵）。
 */
export async function buildInlineBriefing(
  opts: { budget?: number; focusChapterId?: string } = {},
): Promise<string> {
  try {
    const r = await buildProjectContext({
      budget: opts.budget ?? 1300,
      onlyTabIds: ['positioning', 'worldbase', 'char-main', 'terms'],
      includeChapterList: false,
      focusChapterId: opts.focusChapterId,
      relatedChapterLimit: 0,
      semantic: false,
      // 伴写是最轻的一档：不额外跑实体子图（省一次多表读取，端到端延迟优先）
      entitySubgraph: false,
      // 伴写是"最轻的一档"：参考资料只取 1 条、段长限 400，别把设定挤出去
      kbLimit: 1,
      kbMaxChars: 400,
    })
    return r.text
  } catch {
    return '' // 拿不到设定就少带一段，绝不阻断伴写
  }
}
