// ============ 手册内容 · 灵感工具 ============
//
// 事实来源（2026-10-29 人工核对）：`schemaTabs/part3.ts` 里灵感启发 / 一键拆书 / 创意写作 /
// 检查工具 / 素材资料的 description，以及创意写作「两阶段流水线」的起点判定与续排规则。
// 🔴 创意写作最容易被误解成「一键成书」—— 这里必须写清它是分批、可中止、断点续跑。
import type { HelpArticle } from '@/lib/help/types'

export const TOOLS_ARTICLES: HelpArticle[] = [
  {
    id: 'tools-inspire',
    revision: 1,
    title: '灵感启发：取名与脑暴',
    summary: '随机取名不用模型；AI 辅助规划是对话式脑暴，结论要自己落地到设定表。',
    aliases: ['取名', '起名', '脑暴', '随机名字'],
    keywords: ['灵感启发', '取名', '名字', '门派', '功法', '地名', '脑暴', '对话'],
    group: '灵感工具',
    tabIds: ['inspire-tools'],
    availability: 'all',
    aiRequirement: 'none',
    sections: [
      {
        id: 'generator',
        heading: '随机取名：不需要模型',
        body: [
          '人名 / 门派 / 功法 / 地名等类别的随机生成器，点一下出一批，挑中意的复制走即可。它不写入任何项目数据。',
        ],
      },
      {
        id: 'ai',
        heading: 'AI 辅助规划：对话式脑暴',
        body: [
          '多轮对话讨论剧情 / 人物 / 世界观 / 一致性自查（需模型）。它给的是**建议**，不会自动写进设定表 —— 觉得有用就自己回表登记。',
          '灵感窗口顶部支持按项目独立自选模型，不会改动全局默认模型配置（所选模型不可用时会直接提示报错，不静默回退）。这里的对话与创作无关的软件答疑是两件事：问「这个功能怎么用」请到「使用指南」里的手册检索。',
        ],
      },
      {
        id: 'voice',
        heading: '语音灵感（可选）',
        body: [
          '灵感夹与随手记可点「语音」录音转文字：必须显式开始 / 结束，上限 120 秒或 10MB。',
          '需先在「模型设置 → 语音转写」填服务地址、Key 与模型名（仅 OpenAI 兼容接口，不内置预设）。音频只发往该服务，本应用不留存、不进备份/云同步/诊断信息；转写文本先放进输入框，核对后再保存。',
        ],
      },
    ],
    related: ['start-without-ai'],
    actions: [{ label: '打开灵感启发', tabId: 'inspire-tools' }],
    verifiedAgainst: '3.9.3',
    reviewedAt: '2026-12-13',
  },
  {
    id: 'tools-bookbreak',
    revision: 1,
    title: '一键拆书：把别人的书拆成设定草稿',
    summary: '粘原文 → 逐章抽人物/势力/地点/术语 → 勾选后写入自己的项目表，不会直接覆盖。',
    aliases: ['拆书', '拆解', '扒设定'],
    keywords: ['拆书', '一键拆书', '抽取', '人物', '势力', '地点', '术语', '草稿', '导入'],
    group: '灵感工具',
    tabIds: ['bookbreak'],
    availability: 'all',
    aiRequirement: 'model',
    prerequisites: ['已配置可用模型（原文会发给你当前选定的模型）'],
    sections: [
      {
        id: 'flow',
        heading: '三步走',
        body: [
          '粘贴或导入整本小说原文 → AI 逐章抽出人物 / 势力 / 地点 / 种族 / 物品 / 术语 → 整理成草稿，你勾选后再写入项目设定表。',
          '写入是「你勾选之后」才发生的；草稿不勾选就等于没发生，不会悄悄改你的库。',
        ],
      },
      {
        id: 'privacy',
        heading: '原文去哪了',
        body: [
          '原文会发送至所选模型的接口地址。模型服务在本机时由本机处理；局域网或联网服务会收到原文。请只导入你有权处理的作品。',
        ],
      },
    ],
    related: ['tools-creative-writing'],
    actions: [{ label: '打开一键拆书', tabId: 'bookbreak' }],
    verifiedAgainst: '3.3.1',
    reviewedAt: '2026-10-29',
  },
  {
    id: 'tools-creative-writing',
    revision: 1,
    title: '创意写作：先排大纲，再生成正文',
    summary: '两阶段流水线，分批跑、可随时中止、断点续跑；起点由 AI 按项目现状判定。',
    aliases: ['批量写作', '一键成书', '流水线', '自动写'],
    keywords: ['创意写作', '大纲规划', '生成正文', '分批', '续跑', '中止', '断点', '补登', '继续写作', '正文已改', '缺章'],
    group: '灵感工具',
    tabIds: ['creative-writing'],
    availability: 'all',
    aiRequirement: 'model',
    prerequisites: ['已配置可用模型；建议先填好世界设定与全书总纲'],
    sections: [
      {
        id: 'two-stage',
        heading: '两个阶段分开跑',
        body: [
          '· 只做大纲规划：按「本批几卷 × 每卷几章」分批把分卷大纲与章节细纲排完。库里还没有时先做设定奠基、从第 1 卷第 1 章起排；已有则接着往下排。',
          '· 只生成正文：按大纲逐章写，从正文最后一章 + 1 接着写。开写新章前若最后一章明显欠字，会先把它补到目标字数（只补最后一章，历史章不动）。',
          '短篇可以选「大纲 + 正文」一次跑完。起点由 AI 按项目现状自动判定，不需要你手选。',
        ],
      },
      {
        id: 'resume',
        heading: '没排满的卷会优先补齐',
        body: [
          '例：规划每卷 10 章，只排到第 21 章 → 下一批先补第 22-30 章，不另开新卷；该卷卷大纲若还只有骨架会一并补上。',
          '每章写完都会抽取本章设定并按所选策略补登（默认「只新增，不动已登记」），另做字数校准。长任务跑起来可以切页签，不会中断。',
          '它不是「一次点完就等成书」：分批跑、可随时中止、断点续跑，成果要自己读一遍。',
        ],
      },
      {
        id: 'after-interrupt',
        heading: '跑到一半关掉了：断点记到哪一章',
        body: [
          '每写完一章都会立刻记一份断点（哪几章已落库、每章正文的指纹）。中途关窗或断电后重开，创意写作页会显示「上次中止在：…」，点「继续写作」只补剩下的章，已经写好的不会重写。',
          '若重开看到「上次没跑完（已中断）：进度只作记录，草稿不在磁盘上」，说明上次停在等你确认草稿那一步 —— 草稿本身只在内存里，关掉就没了，进度条只作记录，重新开始即可。',
          '继续之前会核对断点：已写章节的正文被改过会提示「正文已改」并拒绝续跑；已写章节被删掉会提示「缺章」。这是为了避免续跑时把写好的内容覆盖掉。',
        ],
      },
    ],
    related: ['tools-bookbreak', 'outline-guide'],
    actions: [{ label: '打开创意写作', tabId: 'creative-writing' }],
    verifiedAgainst: '3.3.3',
    reviewedAt: '2026-11-01',
  },
  {
    id: 'tools-check',
    revision: 1,
    title: '检查工具：敏感词、一致性与数据体检',
    summary: '三件事合成一页：发布前的敏感词、AI 深度自查、以及项目数据本身的体检。',
    aliases: ['检查', '敏感词', '一致性检查', '数据体检'],
    keywords: ['检查工具', '敏感词', '一致性', '自查', '数据体检', '冲突'],
    group: '灵感工具',
    tabIds: ['check-tools'],
    availability: 'all',
    aiRequirement: 'none',
    sections: [
      {
        id: 'modules',
        heading: '三块内容',
        body: [
          '· 敏感词检测：逐章查命中词，命中列表可跳转到章节处理（发布前跑一遍）。',
          '· AI 一致性深度自查：跨章节检查设定冲突、时间线问题（需模型）。',
          '· 数据体检：查项目数据本身的问题（孤立记录、引用失效等），不需要模型。',
        ],
      },
      {
        id: 'reading',
        heading: '结论怎么读',
        body: [
          '检查结果是「提示」，不是判决：AI 自查会有误报，数据体检报的多是结构问题。逐条判断后再改，不要一键全改。',
        ],
      },
      {
        id: 'pace-report',
        heading: '逐章曲线与投稿体检',
        body: [
          '「节奏与章末钩子」顶部有全书逐章曲线：字数、对话占比、平均段长、距上个爽点，全部本地计算，可切换指标；爽点按登记强度打点。只摆事实，不合成总分、不做名次。',
          '页头「投稿体检」汇总已跑过的结论（开篇 / 平台 / 正文事实 / 待办），注明来源与时间；没跑过的项写「未跑」，不会替你补跑。可复制 JSON。',
        ],
      },
    ],
    related: ['editor-tools', 'tracking-changelog'],
    actions: [{ label: '打开检查工具', tabId: 'check-tools' }],
    verifiedAgainst: '3.3.1',
    reviewedAt: '2026-10-29',
  },
  {
    id: 'tools-material',
    revision: 1,
    title: '素材资料：只读的写作参考库',
    summary: '内置的参考素材（人物设计等），供阅读借鉴，不支持编辑。',
    aliases: ['素材库', '参考素材', '人物设计'],
    keywords: ['素材', '素材资料', '参考', '只读', '人物设计'],
    group: '灵感工具',
    tabIds: ['material-library'],
    availability: 'all',
    aiRequirement: 'none',
    sections: [
      {
        id: 'how',
        heading: '怎么用',
        body: [
          '内置只读素材库：翻到有用的段落自己复制走，再改写成自己的东西。它不能编辑、也不会写入项目数据。',
          '要存自己攒的素材，用「创作管理 → 灵感素材」（那是你的表，可编辑、可被 AI 读到）。',
        ],
      },
    ],
    related: ['tracking-ideas'],
    actions: [{ label: '打开素材资料', tabId: 'material-library' }],
    verifiedAgainst: '3.3.1',
    reviewedAt: '2026-10-29',
  },
]
