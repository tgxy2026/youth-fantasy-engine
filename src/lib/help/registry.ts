// ============ 内置使用手册 · 注册表（3.3.1 · P1） ============
//
// 一份注册表，三种呈现（规划 §2.2）：页签引导（P2）、手册文章（本模块）、AI 检索片段（`search.ts`）。
// 索引**由注册表生成**，不另存一份手写清单 —— 否则文章改了索引没改，检索会指向不存在的段落。
//
// 🔴 内容与代码同版本发布：`CONTENT_VERSION` 变了，说明目录/正文/索引任一处改过，
//    缓存过的旧索引必须作废（网页版尤其容易残留旧资源，见规划 §4.4）。
import { TABS, EDITOR_TAB } from '@/lib/schema'
import type { HelpArticle, HelpGroup, HelpIndexEntry } from '@/lib/help/types'
import { START_ARTICLES } from '@/lib/help/articles/start'
import rawFaqArticles from '@/data/helpFaq.json'

const FAQ_ARTICLES = rawFaqArticles as unknown as HelpArticle[]
import { FAQ_MODEL_ARTICLES } from '@/lib/help/articles/faq-model'
import { FAQ_BOSS_ARTICLES } from '@/lib/help/articles/faq-boss'
import { SYNC_ARTICLES } from '@/lib/help/articles/sync'
import { SYNC_CONFLICT_ARTICLES } from '@/lib/help/articles/sync-conflict'
import { EDITOR_ARTICLES } from '@/lib/help/articles/editor'
import { WORLD_ARTICLES } from '@/lib/help/articles/world'
import { PLAN_ARTICLES } from '@/lib/help/articles/plan'
import { LOOK_ARTICLES } from '@/lib/help/articles/look'
import { WORLD_EXTRA_ARTICLES } from '@/lib/help/articles/world-extra'
import { TRACKING_ARTICLES } from '@/lib/help/articles/tracking'
import { TOOLS_ARTICLES } from '@/lib/help/articles/tools'
import { TOOLS_EXTRA_ARTICLES } from '@/lib/help/articles/tools-extra'
import { IMAGE_SPEC_ARTICLES } from '@/lib/help/articles/image-spec'
import { TAVERN_ARTICLES } from '@/lib/help/articles/tavern'
import { MISC_PAGE_ARTICLES } from '@/lib/help/articles/misc-pages'
import { ALL_VERSION_NOTES } from '@/lib/help/articles/version-index'
import { AGENT_BACKEND_ARTICLES } from '@/lib/help/articles/agent-backend'
import { PLOT_ARTICLES } from '@/lib/help/articles/plot'
import { ARTEFACT_ARTICLES } from '@/lib/help/articles/artefacts'
import { COMMUNITY_ARTICLES } from '@/lib/help/articles/community'
import { WCP_ARTICLES } from '@/lib/help/articles/wcp'
import { PROSE_LIBRARY_ARTICLES } from '@/lib/help/articles/prose-library'

/** 整套内容的版本：正文、目录、索引必须同版本，否则来源引用不可信 */
// 35（2026-11-26 · 3.7.4）：新增「本地 Agent 工作区（WCP-Local）」使用篇。
// 36（2026-11-26 · 3.7.4 发布）：新增 whats-new-374，并把版本变化篇统一从
//   version-index.ts 出口 —— 手册与关于页共用一份聚合，避免两处各拼一遍时漏篇。
// 37（2026-11-26 · 3.7.5）：首页简介改读《作品信息》，作品信息篇补一段「这两个简介会出现在哪」。
// 38（2026-11-28 · 3.7.5 发布补记）：012cb3f 已把 whats-new-375 接进 version-index，
//   但漏了 +1 —— 索引内容已变而版本未变，缓存旧索引不会作废（网页版会搜不到 3.7.5 篇）。
// 39（2026-11-28 · 3.7.6）：新增 whats-new-376，接入 version-index。
// 40（2026-11-28 · 3.8.0）：新增 whats-new-380 接入 version-index，并同步快速开始与版本检查问答口径。
// 41（2026-11-30 · 3.8.1）：新增 whats-new-381（作品信息与大纲三页签补齐设定草稿箱），接入 version-index。
// 42（2026-12-02 · 3.8.2）：新增 whats-new-382（示范项目第 1–30 章正文重校与全站数据对齐），接入 version-index。
// 43（2026-12-05 · 3.8.3）：新增 whats-new-383（分域存储可靠性加固、写入防线、时钟回拨护栏与备份恢复工具），接入 version-index。
// 44（2026-12-05 · 3.8.4）：更新 agent-backend，补全 Streamable HTTP（/mcp）、HTTP+SSE（/sse）、国内 Agent 客户端模板、稳定端口/可轮换令牌及 data-v3 分域只读桥说明。
// 45（2026-12-06 · 3.8.4）：新增 whats-new-384（MCP 双传输兼容加固、cold-cas 外置、SQLite 非阻塞冷重建、宽表与画布强化及全仓结构收口），接入 version-index。
// 46（2026-12-06 · 3.8.5）：新增 whats-new-385（修复 3.8.3 升级后 snapshots 分片装配误判锁写盘及外置迁出退役闭环），接入 version-index。
// 47（2026-12-09 · 3.9.0）：新增 whats-new-390（三档预设 / @·[[ 补全 / 候选初检 / 听书 / 实战体检 / HTML 百科 / RRF 与 MCP Resources·Prompts），
//   同步快速开始、正文编辑、模型 FAQ 与外部 Agent 手册口径。
// 48（2026-12-11 · 3.9.1）：投稿广场篇补「有新投稿会提醒我吗 / 角标怎么清 / 跨设备为什么各算各的」三节，
//   新增 whats-new-391 接入 version-index。**跨两个口径一次到位**（正文改过就必须 +1，
//   否则网页版老用户缓存里的旧索引仍被认为有效，搜不到新篇）。
// 49（2026-12-12 · 3.9.2）：升级发版口径至 3.9.2，新增 whats-new-392 接入 version-index。
// 51（2026-12-13 · 3.9.3）：升级发版口径至 3.9.3，新增 whats-new-393 接入 version-index。
// 52（2026-12-13 · 3.9.4）：升级发版口径至 3.9.4，新增 whats-new-394 接入 version-index。
// 53（2026-12-13 · 3.9.5）：新增 image-spec-guide（插图规格与 AI 生图提示词）并接入注册表与检索；
//   发版口径同步到 3.9.5。
// 60（2026-12-19 · 4.0.0）：新增 whats-new-400 接入 version-index，发版口径同步至 4.0.0。
// 61（2026-12-20 · 4.0.1）：新增 whats-new-401 热修说明接入 version-index，发版口径同步至 4.0.1。
// 62（2026-12-21 · 4.0.2）：新增 whats-new-402 版本说明接入 version-index，发版口径同步至 4.0.2。
// 63（2026-12-22 · 4.0.3）：新增 whats-new-403 版本说明接入 version-index，发版口径同步至 4.0.3。
// 64（2026-12-22 · 4.0.4）：新增 whats-new-404 热修说明接入 version-index，发版口径同步至 4.0.4。
// 65（2026-12-24 · 4.0.5）：新增 whats-new-405 热修说明接入 version-index，发版口径同步至 4.0.5。
// 66（2026-12-24 · 4.0.6）：新增 whats-new-406 更新说明接入 version-index，发版口径同步至 4.0.6。
// 67（2026-12-25 · 4.1.0）：新增 whats-new-410 合集项目模式（短篇小说合集 / 散文·诗歌合集）说明接入 version-index，并同步快速开始；
//   68（同日补全）：篇目档案（状态/目标/标签/备注）与未归属设定改绑/删除入口写入说明；
//   69（同日再补）：正文定位高亮（搜索 / 校对定位 / 批注 / 提及）与跳转选中条目写入说明；
//   70（同日审计零散项）：搜索替换「.* 正则」按钮文案补齐为「.* 正则匹配」，帮助同步。
// 71（2026-12-26 · 4.1.1）：新增 prose-library（语料库使用篇）与 whats-new-411 接入 version-index，发版口径同步至 4.1.1；
//   72（同日）：功能定名「语料库」（原规划名与内置设定素材库冲突），并补充 AI 伴写（1 张 / 120 字）接入说明；
//   73（同日）：语料库从「模型设置」迁入「素材资料」页签第三段，帮助内容同步入口位置与页内直览 / 筛选说明；
//   74（同日）：语料库增强——全库查重、复制正文、导出 / 导入语料包（yfe-prose-pack）、使用次数统计与召回轻加权、编辑词表建议；
//   75（同日）：自动整理提示词与工作流优化——筛选标准 / 七类边界 / few-shot 正反例 / 输出前自检、解析失败自动重试 1 次、候选按原文顺序排序。
// 76（2026-12-26 · 4.1.2）：版本更新日志从「快速开始」拆出至独立「更新日志」分组（FE-P1-08）。
// 77（2026-12-26 · 4.1.2 发布）：新增 whats-new-412 接入 version-index。
// 78（2026-12-27 · 4.1.3 发布）：新增 whats-new-413 接入 version-index。
// 79（2026-12-27 · 4.1.4 升版）：新增 whats-new-414（系列共享库 / 酒馆 SWAP+节拍 / 对白声纹 / 番茄冲刺+打卡分享卡）接入 version-index。
// 80（2026-12-27 · 4.1.5）：新增 whats-new-415（散文·诗歌合集开放篇目+小节、最近自动备份列表去横向滚动条），同步快速开始说明。
// 81（2026-12-27 · 4.1.5 发布）：补充非主题 UI/UX 精修、编辑器边距恢复与自适应状态栏说明。
// 82（2026-12-28 · 4.1.6）：新增 whats-new-416（中长篇卷组 + 选区建角色设定/引用排除词与色标/大纲字数/跨章朗读/排版增强/分站点敏感词库/快照上限与时间轴/项目分组/每周周报/读者评审团）。
// 83（2026-12-29 · 4.1.7）：新增 whats-new-417（校对/补登/章后整理防复活、not-found 自动消项与三套内置词库扩充）。
// 84（2027-01-01 · 4.1.8）：新增 whats-new-418（全局 AI 功能模式开关：全部可用 / 仅辅助创作）。
export const CONTENT_VERSION = 84

/** 这套内容核对时对应的软件版本 */
export const SUPPORTED_APP_VERSION = '4.1.8'

/** 全部文章。顺序即同一分组内的展示顺序 */
export const HELP_ARTICLES: HelpArticle[] = [
  ...START_ARTICLES,
  ...ALL_VERSION_NOTES,
  ...WCP_ARTICLES,
  ...PROSE_LIBRARY_ARTICLES,
  ...EDITOR_ARTICLES,
  ...COMMUNITY_ARTICLES,
  ...PLAN_ARTICLES,
  ...WORLD_ARTICLES,
  ...WORLD_EXTRA_ARTICLES,
  ...LOOK_ARTICLES,
  ...TRACKING_ARTICLES,
  ...TOOLS_ARTICLES,
  ...TOOLS_EXTRA_ARTICLES,
  ...IMAGE_SPEC_ARTICLES,
  ...TAVERN_ARTICLES,
  ...MISC_PAGE_ARTICLES,
  ...PLOT_ARTICLES,
  ...ARTEFACT_ARTICLES,
  ...FAQ_ARTICLES,
  ...FAQ_MODEL_ARTICLES,
  ...AGENT_BACKEND_ARTICLES,
  ...FAQ_BOSS_ARTICLES,
  ...SYNC_ARTICLES,
  ...SYNC_CONFLICT_ARTICLES,
]

/** 栏目展示顺序（与规划 §4.2 的目录一致，不按字母排 —— 这是给作者看的动线） */
export const HELP_GROUPS: HelpGroup[] = [
  '快速开始',
  '工作面板与正文',
  '开书定位与大纲',
  '角色与世界',
  '创作与维护',
  '灵感工具',
  '酒馆模式',
  '模型与 AI',
  '数据与界面',
  '更新日志',
  '常见问题与任务教程',
]

/** 全部真实页签 id（含正文编辑；不含动态分卷页 `chapter-vol-*`） */
export const ALL_TAB_IDS: string[] = [...TABS.map(tab => tab.id), EDITOR_TAB.id]

const byId = new Map<string, HelpArticle>()
for (const article of HELP_ARTICLES) byId.set(article.id, article)

/** 取一篇文章；找不到返回 null（不抛错 —— 失效引用要让界面自己说明，而不是白屏） */
export function getHelpArticle(id: string): HelpArticle | null {
  return byId.get(id) ?? null
}

/** 按分组取文章（保持注册表顺序） */
export function helpArticlesInGroup(group: HelpGroup): HelpArticle[] {
  return HELP_ARTICLES.filter(article => article.group === group)
}

/** 与某个页签关联的文章：手册里的「本页帮助」与引导的「查看完整手册」都用它 */
export function helpArticlesForTab(tabId: string): HelpArticle[] {
  return HELP_ARTICLES.filter(article => article.tabIds.includes(tabId))
}

/**
 * 手册已覆盖的页签集合。
 * 🔴 用途是**如实显示覆盖度**：「这个页签还没有手册」必须能看出来，
 *    不能因为文章少就说手册完整（规划 §10.1 要求逐页映射）。
 */
export function coveredTabIds(): Set<string> {
  const covered = new Set<string>()
  for (const article of HELP_ARTICLES) for (const tabId of article.tabIds) covered.add(tabId)
  return covered
}

/** 还没有手册文章的页签（按注册表顺序，便于维护时逐条补） */
export function tabsWithoutHelp(): string[] {
  const covered = coveredTabIds()
  return ALL_TAB_IDS.filter(tabId => !covered.has(tabId))
}

/** 由文章生成段落级索引；每段一条，保留来源与加权所需的元信息 */
export function buildHelpIndex(articles: HelpArticle[]): HelpIndexEntry[] {
  const entries: HelpIndexEntry[] = []
  for (const article of articles) {
    const titleText = [article.title, ...article.aliases].join(' ')
    const keywordText = article.keywords.join(' ')
    for (const section of article.sections) {
      entries.push({
        articleId: article.id,
        articleTitle: article.title,
        sectionId: section.id,
        heading: section.heading,
        text: section.body.join('\n'),
        titleText,
        keywordText,
        group: article.group,
        tabIds: [...article.tabIds],
        contentVersion: CONTENT_VERSION,
      })
    }
  }
  return entries
}

/** 索引：随注册表构建一次，检索直接用它（不重复计算） */
export const HELP_INDEX: HelpIndexEntry[] = buildHelpIndex(HELP_ARTICLES)

// 一次加载里的目录、正文与索引必须保持一致。
// 🔴 「资源首次加载就混入旧构建」这一层**不在本函数里**：它发生在模块之外
//    （旧 HTML + 新 chunk），只能靠跨模块的构建标识发现 —— 见 `lib/help/buildInfo.ts`。
const initialArticles = JSON.stringify(HELP_ARTICLES)
const initialGroups = JSON.stringify(HELP_GROUPS)
const initialIndex = JSON.stringify(HELP_INDEX)

export function isHelpContentConsistent(): boolean {
  return JSON.stringify(HELP_ARTICLES) === initialArticles
    && JSON.stringify(HELP_GROUPS) === initialGroups
    && JSON.stringify(HELP_INDEX) === initialIndex
    && JSON.stringify(buildHelpIndex(HELP_ARTICLES)) === initialIndex
    && HELP_ARTICLES.every(article => HELP_GROUPS.includes(article.group))
    // 索引自带的版本必须与当前内容版本一致：不一致说明索引是旧构建产出的快照
    && HELP_INDEX.every(entry => entry.contentVersion === CONTENT_VERSION)
}

export interface HelpContentIssue {
  /** 相关文章（全局问题为空） */
  articleId?: string
  problem: string
}

/**
 * 内容自检：结构层面的硬错误。
 *
 * 🔴 只查「一定能判对」的事（id 重复、页签不存在、引用悬空、段落空、日期格式），
 *    不查「内容写得对不对」—— 那要靠人工核对与 `verifiedAgainst`，代码判不了。
 */
export function checkHelpContent(articles: HelpArticle[] = HELP_ARTICLES): HelpContentIssue[] {
  const issues: HelpContentIssue[] = []
  const seenIds = new Set<string>()
  const validTabs = new Set(ALL_TAB_IDS)
  const articleIds = new Set(articles.map(article => article.id))
  for (const article of articles) {
    if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(article.id)) issues.push({ articleId: article.id, problem: 'id 必须是英文小写连字符' })
    if (seenIds.has(article.id)) issues.push({ articleId: article.id, problem: 'id 重复' })
    seenIds.add(article.id)
    if (!article.title.trim()) issues.push({ articleId: article.id, problem: '缺少标题' })
    if (!article.summary.trim()) issues.push({ articleId: article.id, problem: '缺少一句话说明' })
    if (!Number.isInteger(article.revision) || article.revision < 1) issues.push({ articleId: article.id, problem: 'revision 必须是正整数' })
    if (!/^\d{4}-\d{2}-\d{2}$/.test(article.reviewedAt)) issues.push({ articleId: article.id, problem: 'reviewedAt 必须是 YYYY-MM-DD' })
    if (!article.verifiedAgainst) issues.push({ articleId: article.id, problem: '缺少 verifiedAgainst（核对时的软件版本）' })
    if (article.sections.length === 0) issues.push({ articleId: article.id, problem: '没有正文段落' })
    const sectionIds = new Set<string>()
    for (const section of article.sections) {
      if (!section.id.trim()) issues.push({ articleId: article.id, problem: `段落 "${section.heading}" 缺 id` })
      if (sectionIds.has(section.id)) issues.push({ articleId: article.id, problem: `段落 id 重复：${section.id}` })
      sectionIds.add(section.id)
      if (!section.heading.trim()) issues.push({ articleId: article.id, problem: '段落缺标题' })
      if (section.body.length === 0 || section.body.every(text => !text.trim())) {
        issues.push({ articleId: article.id, problem: `段落 "${section.heading}" 没有正文` })
      }
    }
    if (article.tabIds.length === 0) issues.push({ articleId: article.id, problem: '没有关联页签' })
    for (const tabId of article.tabIds) {
      if (!validTabs.has(tabId)) issues.push({ articleId: article.id, problem: `页签不存在：${tabId}` })
    }
    for (const action of article.actions ?? []) {
      if (!validTabs.has(action.tabId)) issues.push({ articleId: article.id, problem: `动作目标页签不存在：${action.tabId}` })
      if (!action.label.trim()) issues.push({ articleId: article.id, problem: '动作缺标签' })
    }
    for (const related of article.related ?? []) {
      // 相关文章只在**本批内容**内校验：允许跨文件引用，但不允许指向不存在的 id
      if (!articleIds.has(related)) issues.push({ articleId: article.id, problem: `相关文章不存在：${related}` })
    }
  }
  return issues
}
