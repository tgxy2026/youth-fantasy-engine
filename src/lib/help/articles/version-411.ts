// ============ 手册内容 · 4.1.1 版本变化（2026-12-26） ============
import type { HelpArticle } from '@/lib/help/types'

export const VERSION_411_ARTICLES: HelpArticle[] = [
  {
    id: 'whats-new-411',
    revision: 1,
    title: '4.1.1：语料库（收藏描写卡，写作时按动作参考）',
    summary: '模型设置新增「语料库」：卡片与索引只放引擎外的本地目录；自动整理只用本地模型摘原句 + 标注 + 去专名建议，程序校验后要人工通过才入库；整章润色 / 扩写 / 改写、选区改稿与 AI 伴写按动作召回参考，结果面板给回执与重合告警。',
    aliases: ['更新说明', '4.1.1', '语料库', '素材卡', '描写卡'],
    keywords: ['4.1.1', '语料库', '素材卡', '描写', '摘录', '去专名', '召回', '重合告警', '伴写'],
    group: '快速开始',
    tabIds: ['model-settings', 'editor', 'creative-writing'],
    availability: 'desktop',
    aiRequirement: 'none',
    sections: [
      {
        id: 'prose-library-411',
        heading: '入口与边界',
        body: [
          '「模型设置 → 语料库」设置卡（仅 Electron 桌面版显示）：总开关默认关；选择引擎以外的本地目录存放卡片；每轮最多卡数 1–5、字数上限 200–800；「仅本地模型使用」默认开。',
          '卡片与索引只在所选目录的 cards / inbox / data / trash 里，不进仓库、不进作品数据、不进 .yfe 导出、不走云同步；全局设置只存 ai.proseLibrary 五个字段。',
        ],
      },
      {
        id: 'prose-organize-411',
        heading: '自动整理与审核',
        body: [
          '「整理」页粘贴文本或选 txt / md 文件，按约 1500 字切块，只用本地模型摘候选（原句 + 标注 + 去专名替换表，不改写原文）；程序逐条校验连续性 / 替换词 / 枚举 / 字数 / 查重后存为草稿。',
          '「审核」页逐张「通过并入库」「弃用」或改标题与正文后再入库；卡片可启用 / 停用 / 编辑 / 删除（移入语料库 trash）。',
        ],
      },
      {
        id: 'prose-write-411',
        heading: '写作接入与回执',
        body: [
          '接入整章改写的润色 / 扩写 / 改写三档、颉文姬选区改稿与 AI 伴写（伴写 1 张 / ≤120 字，不显示面板回执）；精简与续写不接。召回 250ms 超时、连续失败 2 次熔断 30s，失败就不带素材照常写作。',
          '结果面板显示「已用语料库：N 张 / M 字《…》」；结果与素材卡连续重合 12 个汉字以上时给黄色告警（只提示、不拦截）。',
        ],
      },
    ],
    verifiedAgainst: '4.1.1',
    reviewedAt: '2026-12-26',
    related: ['prose-library', 'whats-new-410'],
  },
]