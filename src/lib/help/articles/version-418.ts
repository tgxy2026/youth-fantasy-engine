// ============ 手册内容 · 4.1.8 版本变化（2027-01-01） ============
import type { HelpArticle } from '@/lib/help/types'

export const VERSION_418_ARTICLES: HelpArticle[] = [
  {
    id: 'whats-new-418',
    revision: 1,
    title: '4.1.8：全局 AI 功能模式开关（全部可用 / 仅辅助创作）',
    summary: '在「模型设置」新增全局「AI 功能模式」开关，支持在「全部 AI 功能」与「仅辅助创作（禁用直接生成）」之间即时切换，统一约束 API / ACP / MCP 三种模式；禁用 10 项直接生成正文与批量文本功能，完整保留校对审读、续写方向、表单/角色卡/大纲补全、AI 助手对话、取名、灵感融合、酒馆模式、插图工坊与 WCP 等辅助能力。',
    aliases: ['更新说明', '4.1.8', 'AI 功能模式', '仅辅助创作', '禁用直接生成'],
    keywords: ['4.1.8', 'AI 功能模式', '仅辅助创作', '直接生成', 'MCP 写正文', '模型设置'],
    group: '更新日志',
    tabIds: ['model-settings', 'editor', 'creative-writing'],
    availability: 'all',
    aiRequirement: 'none',
    sections: [
      {
        id: 'ai-mode-policy-418',
        heading: '「全部 AI 功能」与「仅辅助创作」一键切换',
        body: [
          '在「模型设置 → AI 功能模式」中可随时切换「全部 AI 功能」（默认，升级零变化）与「仅辅助创作（禁用直接生成）」。切换即时生效，无需刷新页面或重启软件。',
          '「仅辅助创作」模式会在界面按钮、快捷键、会话运行时与 MCP 执行器分发层同步禁用 10 项直接生成类功能：创意写作逐章连写、创意写作设定奠基/全书大纲生成、整章改写、优化工单自动修订、颉文姬续写、颉文姬选区改稿、编辑器 AI 伴写（含快捷键）、场景节拍 AI 扩写、角色小传 AI 起草/续写正文，以及 MCP 写正文工具（yfe_create_chapter / yfe_append_chapter / yfe_replace_chapter）。',
          '校对审读、续写方向、一致性检查、设定抽取/整理、表单与角色卡/大纲补全、AI 助手对话、AI 取名、灵感融合衔接卡、情节推演画布、对话引导、酒馆模式、AI 插图工坊、WCP 网页资料包以及 MCP 读取/元数据管理等辅助创作能力均保持可用。',
        ],
      },
    ],
    verifiedAgainst: '4.1.8',
    reviewedAt: '2027-01-01',
    related: ['whats-new-417', 'whats-new-416'],
  },
]
