// ============ 页签聚焦引导 · 内容与模板（3.3.1 · P2/P3） ============
//
// 规划 §3：首次进入某个页签时，用淡化背景 + 描边高亮 + 说明卡片讲「这里做什么、从哪开始、结果在哪」。
// 一个页签 3～5 步；简单页 1～2 步；不为凑步数重复说明。
//
// 🔴 两层结构（规划 §3.5）：
//   · **页签认识**（本文件）：这一页是干什么的、主要分成哪几块。共享组件（表单 / 表格 / 主从卡片）
//     用模板生成，专用页手写；
//   · **页内操作帮助**（`lib/help/articles`）：具体子功能怎么用。模板不冒充子功能教程。
//
// 🔴 身份与版本（规划 §3.3）：
//   · 记录用稳定 `id` + `revision`，不用中文标题；真正新增操作才 +1。
//   · 手写内容与模板共用同一批 `data-guide` 锚点，锚点缺失时聚焦层降级为居中说明。
import { getTab } from '@/lib/schema'
import { isParallelSetTab, isWorldSetTab } from '@/lib/world/worldSets'
import { getHelpArticle } from '@/lib/help/registry'
import type { TabDef } from '@/lib/types'
import { LOCAL_MODEL_DISABLED } from '@/lib/aiCore/localModelAccess'

/** 一个引导步骤 */
export interface GuideStep {
  id: string
  /** `data-guide` 锚点名；省略 = 居中说明（无高亮），用于空态或整页级说明 */
  anchor?: string
  title: string
  body: string
}

/** 一个页签的聚焦引导 */
export interface PageGuide {
  /** 稳定英文 id（永不复用） */
  id: string
  /** 引导修订号：新增操作时 +1，老用户可看到「了解新功能」入口（尚未实现） */
  revision: number
  /** 适用页签稳定 id */
  tabId: string
  /** 关联手册文章：卡片上的「查看完整手册」直达 */
  articleId?: string
  steps: GuideStep[]
}

/** 手写引导（有独有入口、或需要更具体说明的页签） */
export const PAGE_GUIDES: PageGuide[] = [
  {
    id: 'community-basics', revision: 1, tabId: 'community', articleId: 'community-square',
    steps: [
      { id: 'read', anchor: 'page-header', title: '阅读和分享故事', body: '在广场阅读公开投稿；登录后可以投稿、点赞、点踩和评论。投稿需管理员审核后发布。评论以服务端确认的总数为准，可分页继续加载。网络中断后再点一次「发表评论」会复用同一提交，不会重复发表；刷新页面后的去重不保证。便携版暂不支持社区。' },
      { id: 'write', title: '写一段投稿', body: '在「投稿」填写标题和最多 10000 个字符的纯文字正文，选择昵称或匿名，预览后提交；审核进度在「我的」查看。' },
      { id: 'rank', title: '自愿参加码字排行', body: '在「设置」自愿开启排行；只上报含标点的正文净增量。删减只抵扣同一本书当天的新增，不同书之间不互相抵消；周榜和月榜累计已结束日期的正净增量；关闭后撤回已上传的排行数据。' },
    ],
  },
  {
    id: 'positioning-basics',
    revision: 1,
    tabId: 'positioning',
    articleId: 'positioning-guide',
    steps: [
      {
        id: 'why',
        anchor: 'form-header',
        title: '这一页是开书前的商业档案',
        body: '赛道、平台、读者、卖点 —— 这几栏决定后面所有页面怎么填。想不清楚就先写个大概，动笔前回来改一轮。',
      },
      {
        id: 'fields',
        anchor: 'form-fields',
        title: '一栏一栏填，不用一次填满',
        body: '左边是字段名与说明，右边直接输入；没填的地方会给出示例，照着改成你自己的设定即可。顶部进度条只表示填了多少项，不是及格线。',
      },
      {
        id: 'save',
        anchor: 'form-save',
        title: '改完记得保存',
        body: '按 Ctrl+S（macOS 用 Cmd+S）或点这个按钮落库。右下角出现浮动按钮，就说明还有没保存的改动。',
      },
    ],
  },
  {
    id: 'editor-basics',
    revision: 2,
    tabId: 'editor',
    articleId: 'editor-tools',
    steps: [
      {
        id: 'chapters',
        anchor: 'chapter-tree',
        title: '左边是章节目录',
        body: '没有卷就先建卷，再在卷下建章。建好点进去就能写；← → 切换上一章 / 下一章，切章前会先保存当前草稿。',
      },
      {
        id: 'body',
        anchor: 'body-editor',
        title: '中间这块就是正文',
        body: '直接打字即可，默认自动保存，也可以随时 Ctrl+S 立即保存。底部会显示本章字数、今日码字量与保存状态。',
      },
      {
        id: 'tools',
        anchor: 'editor-toolbar',
        title: '工具都在这一行',
        body: '这些都收在「工具」下拉里：整理与检查（排版、敏感词、校对、伏笔闭环、连续性、文风体检）、版本与检索（时光机、回收站、全文检索、搜索替换）、写作视图。同一行「颉文姬」右侧的「AI 伴写」是独立按钮，不是下拉项。不确定哪个是哪个，鼠标停上去有说明。',
      },
      {
        id: 'jiewenji',
        anchor: 'jiewenji-entry',
        title: '需要 AI 时找颉文姬',
        body: '这个按钮打开右侧的颉文姬。API 模式需配置可用模型；桌面 ACP 已连接时，写作、审读、检查与工具分析类入口都能用（投稿审核除外）。每个按钮会显示自己的可用状态，具体范围见使用手册。',
      },
    ],
  },
  {
    id: 'dashboard-basics',
    revision: 1,
    tabId: 'dashboard',
    articleId: 'dashboard-overview',
    steps: [
      {
        id: 'summary',
        anchor: 'dashboard-summary',
        title: '先看今天写了多少',
        body: '这一块是当前进度：今日码字、章节状态与接下来能做的事。它只读，不会改动任何数据。',
      },
      {
        id: 'stats',
        anchor: 'dashboard-stats',
        title: '统计与日历',
        body: '往下是码字统计和日历，按固定口径记录。可在写作面板切换正文的实时字数口径，历史码字量保留原记录。',
      },
    ],
  },
  {
    id: 'plot-canvas-basics',
    revision: 1,
    tabId: 'plot-canvas',
    articleId: 'page-plot-canvas',
    steps: [
      {
        id: 'start',
        anchor: 'page-header',
        title: '先选章节，再生成推演',
        body: '这一页把「本章写作简报」摆成可拖拽、可连线的卡片。需要先配置可用模型；卡片生成后会自动存进本书，切页签或重开项目都还在。',
      },
      {
        id: 'chapters',
        anchor: 'plot-chapters',
        title: '左边多选要推演的章节',
        body: '勾选一章或多章后点「生成推演」；「推演信息」可选完整（章节全要素）或简略（只喂章节压缩摘要，更快更省）。没有用 AI 时也可以选结构模板，点「按模板铺节点」先铺骨架。',
      },
      {
        id: 'canvas',
        anchor: 'plot-surface',
        title: '右边拖动卡片、连成推演链',
        body: '卡片可自由拖动排布，按住空白处拖动可平移画布；切到「连接模式」后依次点两张卡即可连成一条推演链。来源章节台账后来改过时，卡片会显示「来源已变化」——只提示，不改卡内容。',
      },
    ],
  },
  {
    id: 'geography-map-basics',
    revision: 3,
    tabId: 'geography-map',
    articleId: 'world-misc-engine-map',
    steps: [
      {
        id: 'start',
        anchor: 'page-header',
        title: '六边形舆图与分图比例尺',
        body: '每张地图都是一块独立画布，可设自己的比例尺（如大陆图 1 格 = 20 公里、城池图 1 格 = 100 米）并切换「古籍舆图 / 极简地形」风格。也可点「上传纯图」切到纯图片静态展示模式。',
      },
      {
        id: 'maps',
        anchor: 'geo-map-list',
        title: '左边管理多张地图与范围树',
        body: '在这里新建、修改比例尺、删除地图或从范围树定位地点；标有穿透箭头的地点可直接进入下级详图。删除地图不会删《地理风物》条目，它们会退回第一张地图。',
      },
      {
        id: 'canvas',
        anchor: 'geo-map-canvas',
        title: '六边形涂绘与跨图穿透',
        body: '点「绘制地图」选范围后在六边形格网上单击或拖框涂擦（子范围须在父范围内）；退出绘制即呈有机海岸线与内部注记，双击有详图的范围可直接穿透进入，左上角面包屑一键返回。',
      },
    ],
  },
  {
    id: 'bookbreak-basics',
    revision: 1,
    tabId: 'bookbreak',
    articleId: 'tools-bookbreak',
    steps: [
      {
        id: 'start',
        anchor: 'page-header',
        title: '贴原文，拆成卷章与设定草稿',
        body: '粘贴或导入整本原文后，AI 会逐章抽取人物 / 势力 / 地点 / 种族 / 物品 / 术语。原文结构会写进「正文编辑」（可用下方开关关掉），设定草稿则要你勾选后才写入项目。',
      },
      {
        id: 'source',
        anchor: 'bookbreak-source',
        title: '原文与章节识别',
        body: '原文框有高度上限，几十万字在框内滚动，不会把整页顶长。本地规则认不出章节标题时，可在「章节标题示例」里照原文样式抄几行，拆书时会先用 AI 按示例识别边界。',
      },
      {
        id: 'options',
        anchor: 'bookbreak-options',
        title: '三个收尾开关按需打开',
        body: '可分别选择是否把原文写入正文、是否在末尾汇总全书级设定、是否整理人物与势力关系。后两项会多产生模型调用；关系整理的材料上限也能在这里调整。',
      },
      {
        id: 'run',
        anchor: 'bookbreak-run',
        title: '开始抽取，失败可续跑',
        body: '点「开始抽取」后可在下方时间线看每一步。中途中止或失败会保留断点：同一份原文可「继续抽取」只补剩余单元，已成功的不会重跑；也可以选择从头重跑。',
      },
    ],
  },
  {
    id: 'creative-writing-basics',
    revision: 1,
    tabId: 'creative-writing',
    articleId: 'tools-creative-writing',
    steps: [
      {
        id: 'start',
        anchor: 'page-header',
        title: '先选篇幅，再选这次产出什么',
        body: '短篇可以一次跑完「大纲 + 正文」；中长篇建议分两阶段：先做大纲规划，再按大纲只生成正文。起点由 AI 按项目现状判定，不需要你手选。',
      },
      {
        id: 'setup',
        anchor: 'creative-setup',
        title: '填一句话想法与本批规模',
        body: '在「一句话想法」里写清楚这次想写什么；本批卷数 / 每卷章数、本次写几章与每章目标字数也在这里设。篇幅与产出目标会决定后面的流程，先选清楚再开始。',
      },
      {
        id: 'flow',
        anchor: 'creative-flow',
        title: '长任务可中止、可断点续跑',
        body: '跑起来后可以切去别的页签，任务不会中断。每写完一章都会记断点；中途关掉或失败，回来会显示上次停在哪一章，可只补剩下的章（已写章节被改过或删掉时会提示并拒绝续跑）。',
      },
    ],
  },
  {
    id: 'tavern-free-basics',
    revision: 1,
    tabId: 'tavern-free',
    articleId: 'tavern-free',
    steps: [
      {
        id: 'header',
        anchor: 'page-header',
        title: '这里是不绑项目的长期对话',
        body: '角色卡与记忆跨会话共享：换一场对话不会失忆。顶部只放本场操作——「Ta最近几天」、结束本轮对话与导出；结束时才会整理记忆、写日记、结算数值并把这一场归档为只读。',
      },
      {
        id: 'sessions',
        anchor: 'free-sessions',
        title: '左栏按故事归档对话',
        body: '左栏是全部会话，按故事分组。「＋ 新建对话」要先选故事，再挑角色（可单角色，也可两三个同场）。点一场即可继续；标题栏点名字可改名。',
      },
      {
        id: 'chat',
        anchor: 'free-chat',
        title: '中间对话，工具在消息上',
        body: '多角色同场时点头像可指定下一位接话，「在场调度」能静音某人或调健谈度。消息悬停可编辑 / 重说 / 隐藏 / 删除；开场白只提供编辑。',
      },
      {
        id: 'composer',
        anchor: 'free-composer',
        title: '底部输入与用量',
        body: 'Enter 发送、Shift+Enter 换行；生成中仍可先把下一句打好。左下角「用量明细」按真实组装量显示角色卡 / 背景设定 / 记忆各占多少。归档后输入区会收起，想继续就「新开一场」。',
      },
    ],
  },
  {
    id: 'tavern-plot-basics',
    revision: 1,
    tabId: 'tavern-plot',
    articleId: 'tavern-session',
    steps: [
      {
        id: 'header',
        anchor: 'page-header',
        title: '这是一张试戏的诊断台',
        body: '你演一个角色、AI 演另一个，只验证「在这个情境下，Ta 的反应是否合理」，不会写回小说正文。顶部可存检查点、收起本场信息、导出或「结束推演」生成合理性报告。',
      },
      {
        id: 'sessions',
        anchor: 'plot-sessions',
        title: '左栏是全部推演场次',
        body: '「＋ 新建推演」时选叙事锚点（从哪一章开始）并分配角色——谁演谁由你定。分支场次会缩进显示；点任意一场即可切换，切场前在途生成会自动中止。',
      },
      {
        id: 'info',
        anchor: 'plot-info',
        title: '本场信息：锚点与角色',
        body: '这里显示叙事锚点、信息边界、角色分配与扮演设定入口，也能整理本场记忆、存 / 回滚检查点。不需要时可从顶部「收起本场信息」折叠。',
      },
      {
        id: 'chat',
        anchor: 'plot-chat',
        title: '中间开演，消息上可分支',
        body: '在底部输入你的台词或动作开演。消息悬停有「重说 / 编辑 / 隐藏 / 分支 / 删除」：隐藏=这条先不给 AI 看；分支=从这条另开一场试另一个走向，原场不动。',
      },
    ],
  },
  {
    id: 'tavern-run-basics',
    revision: 1,
    tabId: 'tavern-run',
    articleId: 'tavern-session',
    steps: [
      {
        id: 'header',
        anchor: 'page-header',
        title: 'AI 当 KP 主持一次冒险',
        body: '跑团不是陪聊：系统先按难度掷检定，把「大成功 / 成功 / 擦边 / 失败」写进提示词，KP 必须照结果演。顶部可新建一局，也可选择引用一份冻结的世界版本。',
      },
      {
        id: 'sessions',
        anchor: 'run-sessions',
        title: '左栏是局列表',
        body: '每局记录同伴、线索数与是否达成结局；点标题可重命名，右侧删除不可恢复。右上「存档」会连消息、线索与秘密一起留档，随时「回滚」且能「撤销回滚」。',
      },
      {
        id: 'action',
        anchor: 'run-action',
        title: '在这里写你的行动',
        body: '写下「观察四周 / 搜查抽屉 / 问他昨晚在哪」这类具体行动，点「开始 KP 一轮」或按 Ctrl+Enter。本轮检定的难度、掷值与结果会显示在标题右侧。',
      },
      {
        id: 'clues',
        anchor: 'run-clues',
        title: '线索、秘密与结局会自己推进',
        body: '线索板记录已获 / 待发现的线索；满足条件的秘密自动揭晓；结局按条件判定，并写明「还差什么」。每一步都记在下方「行动流水」里，可复盘。',
      },
    ],
  },
  {
    id: 'tavern-control-basics',
    revision: 1,
    tabId: 'tavern-control',
    articleId: 'tavern-overview',
    steps: [
      {
        id: 'header',
        anchor: 'page-header',
        title: '全部酒馆参数都在这一页',
        body: '这里只调酒馆对话接进 AI 的参数与提示词，不碰正文写作的模型配置。改完点右上「保存」，下一轮对话开始时才生效；拿不准就「恢复默认」。',
      },
      {
        id: 'global',
        anchor: 'tavern-control-global',
        title: '左列：全局与格式契约',
        body: '左列是「一次调好就不动」的部分：跟谁说、我是谁、整套怎么存，以及两种模式共用的输出后处理契约。一般保持默认即可。',
      },
      {
        id: 'modes',
        anchor: 'tavern-control-modes',
        title: '右列：分模式的手感与数值',
        body: '右列按剧情推演 / 自由对话分开设置采样参数与阈值，还有本场数值。每项都标了取值范围，打开「显示分段说明」能看到调大调小的具体影响。',
      },
    ],
  },
  {
    id: 'tavern-world-basics',
    revision: 1,
    tabId: 'tavern-world',
    articleId: 'tavern-overview',
    steps: [
      {
        id: 'header',
        anchor: 'page-header',
        title: '给剧情推演准备一份作者侧资料',
        body: '背景设定只对剧情推演生效，随项目保存；它以「摘要 + 分节」代替每轮都塞进上下文的长文档。自由对话不读它，世界观由角色卡所属故事提供。',
      },
      {
        id: 'editor',
        anchor: 'tavern-world-editor',
        title: '左边写总纲与分节',
        body: '一句话总纲每轮全量注入，超额度不让保存；分节建议 3–6 节、每节一百多字，只留会影响人物言行的内容。每节还能写自己的触发词与命中概率。',
      },
      {
        id: 'tools',
        anchor: 'tavern-world-tools',
        title: '右边一键提炼并看注入情况',
        body: '「从项目资料提炼」会读取世界观、势力、人物等资料，由 AI 精简成分节（会覆盖现有分节，生成后请过一遍再保存）。下方会显示写下来共多少字、每轮最少注入多少，以及实际注入预览。',
      },
    ],
  },
  {
    id: 'tavern-card-basics',
    revision: 1,
    tabId: 'tavern-card',
    articleId: 'tavern-free',
    steps: [
      {
        id: 'header',
        anchor: 'page-header',
        title: '角色卡决定 AI 怎么演这个角色',
        body: '四章模板里「示例对话」最影响演出效果；角色卡必须归属一个故事，对话时才有世界观可用。没归属的卡不会出现在「新建对话」的角色列表里。',
      },
      {
        id: 'list',
        anchor: 'tavern-card-list',
        title: '左栏管理全部角色卡',
        body: '左栏按故事分组列出角色卡。可以新建、AI 起草、对话引导、从小说导入，也能导出单卡或全部；卡片多时左栏独立滚动，不会带动右侧编辑区。',
      },
      {
        id: 'editor',
        anchor: 'tavern-card-editor',
        title: '右栏编辑四章与记忆',
        body: '选中一张卡后在这里改基础信息、四章模板与归属故事，下方还能管理记忆和日记。有未保存改动时底部会出现保存提示，离开前记得点保存。',
      },
    ],
  },
  {
    id: 'tavern-script-basics',
    revision: 1,
    tabId: 'tavern-script',
    articleId: 'tavern-script',
    steps: [
      {
        id: 'header',
        anchor: 'page-header',
        title: '先有故事，再有剧本',
        body: '故事写「这个世界什么样」，剧本写「这一场发生什么事」。一个故事下可以挂多份剧本；角色卡归属故事后，自由对话才有世界观可用。',
      },
      {
        id: 'toolbar',
        anchor: 'tavern-script-toolbar',
        title: '新建、导入与导出都在这一行',
        body: '「＋ 新建故事」是使用自由对话的第一步；选中故事后才能新建剧本。导入 / 追加可把按模板写好的文本建成故事或补进已有故事，导出则连同词条和剧本一起带走。',
      },
      {
        id: 'layout',
        anchor: 'tavern-script-layout',
        title: '左边选故事，中间写六栏',
        body: '左栏是故事 → 剧本树；中间按当前选中对象编辑故事设定或剧本六栏（名称 / 情境 / 开场白 / 你的位置 / 目标 / 不要发生）；右栏可让 AI 起草或查看故事信息。',
      },
    ],
  },
  {
    id: 'tavern-report-basics',
    revision: 1,
    tabId: 'tavern-report',
    articleId: 'tavern-session',
    steps: [
      {
        id: 'header',
        anchor: 'page-header',
        title: '推演结束后的合理性诊断',
        body: '报告只在剧情推演里生成，不会写回小说正文。它说的是「这里可能不合理」，改不改由你定；每条问题尽量指向具体角色卡或表格条目。',
      },
      {
        id: 'list',
        anchor: 'tavern-report-list',
        title: '左栏选一份报告',
        body: '历次报告都收在左栏，可按标题或叙事锚点筛选。每份会标出矛盾 / 漏洞 / 存疑的数量；没发现问题也会写明。',
      },
      {
        id: 'detail',
        anchor: 'tavern-report-detail',
        title: '右栏核对并导出',
        body: '右边是当前报告正文：概览、逐条问题与定位入口。点「定位」可直接跳去核对；需要留档时用「导出」存成 Markdown 或单文件 HTML。',
      },
    ],
  },
  {
    id: 'guide-basics',
    revision: 1,
    tabId: 'guide',
    articleId: 'start-first-chapter',
    steps: [
      {
        id: 'manual',
        anchor: 'guide-manual',
        title: '先搜一句试试',
        body: '这里是内置使用手册：输入「字太小」「怎么保存」这类问题，会直接给出手册里的相关段落。不需要配置模型，也不联网。',
      },
      {
        id: 'settings',
        anchor: 'guide-settings',
        title: '引导的开关在下面',
        body: '不想每次进入页签都弹分步介绍，在这里关掉；关掉之后还能从左下角的「本页指引」随时重看，也能一键重置记录。',
      },
    ],
  },
  {
    id: 'model-settings-basics',
    revision: 1,
    tabId: 'model-settings',
    articleId: 'agent-backend',
    steps: [
      {
        id: 'models',
        anchor: 'settings-models',
        title: '先选运行模式',
        // 🔴 3.3.1 · P9：网页版不能用本机模型 —— 引导不能说「本地 Ollama」把作者往死路上引
        body: LOCAL_MODEL_DISABLED
          ? '网页版使用 API 模式。要用 AI，请添加联网模型；本机和局域网模型可在桌面版或便携版配置。'
          : 'API 模式使用配置好的模型。需要外部客户端时选 MCP 模式。若桌面本地页面显示 ACP 模式，可查看当前构建是否支持连接所选 Agent。',
      },
      {
        id: 'rest',
        anchor: 'settings-header',
        title: '其余几块按需调',
        body: '消耗统计、网络代理、写作额度、联网检索、提示词都在这一页往下排。默认值可用，先不用逐项研究。',
      },
    ],
  },
  {
    // 3.5.6：后台任务从侧栏工具栏拆成独立页签 —— 新页签必须有本页指引，
    // 否则左下角「本页指引」点开是空的（作者会以为是坏了）。
    id: 'task-center-basics',
    revision: 1,
    tabId: 'task-center',
    articleId: 'page-task-center',
    steps: [
      {
        id: 'what',
        anchor: 'task-center-header',
        title: '这里是长任务的后台',
        body: '续写、校对、拆书、优化工单、推演这类要跑一阵的任务会出现在列表里；切到别的页签不会打断它们。短任务（取名、选区润色）不进列表，结果直接回原面板。',
      },
      {
        id: 'control',
        anchor: 'task-center-header',
        title: '能中止，也能跳回结果',
        body: '运行中的任务可以点「中止」（只有你点才会停）。已结束的保留最近 5 条：点「查看」跳回发起它的页签看结果，点叉移除记录（已写入的内容不受影响）。',
      },
    ],
  },
  {
    id: 'table-empty-start',
    revision: 1,
    tabId: 'foreshadow',
    // 表格页签的通用模板会接管其余表；这一条单独手写，因为「空态」是最容易让人以为出错的状态。
    steps: [
      {
        id: 'empty',
        anchor: 'table-empty',
        title: '这张表现在是空的',
        body: '空表不是出错，是还没登记。这类表都是「一行一条记录」，想到一条就加一条，不用按顺序。',
      },
      {
        id: 'new',
        anchor: 'table-new',
        title: '从这里加第一条',
        body: '点右上角「新增一行」，填好格子后保存。也可以在编辑器里从正文整理出条目（需要模型或 ACP），但手动加永远可用。',
      },
    ],
  },
]

/**
 * 共享组件型页签的模板步骤。
 *
 * 🔴 只写「一定为真」的话：用途取 `TabDef.description`（题材模板会改它，这里读的就是改后的那份），
 *    操作方式按类型固定（表单＝填+保存 / 表格＝一行一条 / 主从＝左选右填）。
 *    不编造这个页签独有的按钮 —— 那属于逐页核对（P3 后续）与手册文章的活儿。
 */
function templateSteps(tab: TabDef): GuideStep[] | null {
  const purpose = tab.description?.trim() || `这一页用来登记「${tab.name}」相关内容。`
  if (tab.type === 'form') {
    // 母子结构（世界设定 / 力量体系）与并列结构（政治 / 经济 / 信仰 / 司法）走主从目录
    if (isWorldSetTab(tab.id) || isParallelSetTab(tab.id)) {
      return [
        { id: 'overview', anchor: 'master-detail', title: `这一页是《${tab.name}》`, body: purpose },
        {
          id: 'list',
          anchor: 'master-list',
          title: '左边挑一条',
          body: '左边是条目目录：可以搜索、切换。这里存的是「一条条独立记录」，不是一份长文档。',
        },
        {
          id: 'fill',
          title: '右边填这一条',
          body: '选中后右边是该条目的字段，逐项填；改完按 Ctrl+S 或页面上的保存按钮落库。切换条目前会先保存当前这条。',
        },
      ]
    }
    return [
      { id: 'purpose', anchor: 'form-header', title: `这一页是《${tab.name}》`, body: purpose },
      {
        id: 'fields',
        anchor: 'form-fields',
        title: '一栏一栏填',
        body: '左边字段名与说明、右边直接输入；没填的地方会给示例。不必一次填满，随写随补。',
      },
      {
        id: 'save',
        anchor: 'form-save',
        title: '改完保存',
        body: '按 Ctrl+S（macOS 用 Cmd+S）或点保存按钮。右下角出现浮动保存按钮，就说明还有没保存的改动。',
      },
    ]
  }
  if (tab.type === 'table') {
    return [
      { id: 'purpose', anchor: 'table-body', title: `这一页是《${tab.name}》`, body: purpose },
      {
        id: 'rows',
        anchor: 'table-new',
        title: '一行一条记录',
        body: '点这里新增一行；表格里直接点单元格就能改，改完保存。空表说明还没登记，不是出错。',
      },
      {
        id: 'save',
        title: '保存与筛选',
        body: '有未保存的改动时，底部会出现「保存 N 行修改」。列头可以筛选与排序；表头能冻结，横向滚动看后面的列。',
      },
    ]
  }
  if (tab.type === 'card') {
    return [
      { id: 'purpose', anchor: 'master-detail', title: `这一页是《${tab.name}》`, body: purpose },
      {
        id: 'list',
        anchor: 'master-list',
        title: '左边是目录',
        body: '一张卡一个对象，可以在目录里搜索、切换；↑ / ↓ 也能直接换下一条。',
      },
      {
        id: 'detail',
        title: '右边是这一条的详情',
        body: '逐项填完后保存。有未保存的改动时切走会先等落库；写失败会留在原页并提示。',
      },
    ]
  }
  return null
}

/** 专用页（不在共享组件里）的兜底：一条居中说明，只讲「这页做什么」，不编按钮 */
function fallbackSteps(tab: TabDef): GuideStep[] {
  const purpose = tab.description?.trim() || `这一页用来处理「${tab.name}」相关内容。`
  return [
    { id: 'purpose', title: `这一页是《${tab.name}》`, body: purpose },
    {
      id: 'header',
      anchor: 'page-header',
      title: '标题旁的问号就是说明书',
      body: '这一页的操作入口较多：鼠标停在按钮上会显示用途，标题旁的问号是整页说明。要更细的步骤可以到「使用指南」里搜这个功能名。',
    },
  ]
}

/**
 * 取某个页签的引导：先用手写，再用类型模板，最后兜底一条说明。
 * 动态分卷页（`chapter-vol-*`）由 `getTab` 解析成 table 型，自动落到表格模板。
 */
export function getPageGuide(tabId: string): PageGuide | null {
  const manual = PAGE_GUIDES.find(guide => guide.tabId === tabId)
  if (manual) return manual
  const tab = getTab(tabId)
  if (!tab) return null
  const steps = templateSteps(tab)
  if (steps) return { id: `auto-${tab.id}`, revision: 1, tabId: tab.id, steps }
  return { id: `page-${tab.id}`, revision: 1, tabId: tab.id, steps: fallbackSteps(tab) }
}

/**
 * 由**页面组件自己**托管引导的页签（它们知道数据何时真正就绪）。
 *
 * 🔴 为什么要有这个名单：其余页签的引导统一在 `App` 层托管（一次覆盖几十页，不必逐页改组件）；
 *    名单里的页如果 App 层再托管一次，就会出现两层卡片同时弹。两处托管必须互斥。
 */
export const SELF_MANAGED_GUIDE_TABS: ReadonlySet<string> = new Set(['positioning', 'editor', 'foreshadow'])

/** 该页签的引导是否由 App 层统一托管（侧栏「本页指引」按钮据此决定是否显示） */
export function guideHostedAtAppLevel(tabId: string): boolean {
  return !SELF_MANAGED_GUIDE_TABS.has(tabId)
}

/** 记录键：`id@revision` —— 修订号变了就等于一门新课，老用户会被重新邀请看一次 */
export function guideRecordKey(guide: PageGuide): string {
  return `${guide.id}@${guide.revision}`
}

/** 卡片上「查看完整手册」的文章；没有关联或文章已不存在时返回 null（按钮隐藏，不跳空） */
export function guideArticle(guide: PageGuide) {
  return guide.articleId ? getHelpArticle(guide.articleId) : null
}
