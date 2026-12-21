// ============ 手册内容 · 4.0.2 版本变化（2026-12-21） ============
import type { HelpArticle } from '@/lib/help/types'

export const VERSION_402_ARTICLES: HelpArticle[] = [
  {
    id: 'whats-new-402',
    revision: 1,
    title: '4.0.2：AI 来源标识、统一实体改名级联预览、批量操作与 MCP 写能力补齐',
    summary: '全站结构化页签与正文编辑器新增 AI 生成来源标识（API / ACP / MCP / WCP）；推出「旧名 → 新名」影响面预览与确认级联替换统一机制；表格、卡片与章节树支持批量删除与批量操作；补齐 MCP 批量录入、清空替换格子、删行删地标等写接口，并完成全仓代码去重精简与全量审计。',
    aliases: ['更新说明', '4.0.2', 'AI 标识', '实体改名', '批量删除', 'MCP 删行'],
    keywords: ['4.0.2', 'AI来源标识', '级联改名', '批量操作', 'MCP', 'WCP', '清标', '代码精简'],
    group: '快速开始',
    tabIds: ['dashboard', 'char-main', 'geography-map'],
    availability: 'all',
    aiRequirement: 'none',
    sections: [
      {
        id: 'ai-origin-402',
        heading: 'AI 生成内容来源标识（结构化字段与正文片段）',
        body: [
          '通过 API / ACP / MCP / WCP 四种模式自动生成的表单字段、角色卡、大纲卡、表格行与正文片段，都会自动记录来源标识并展示醒目的徽章或行内淡底虚线提示。',
          '结构化页签手动修改带标识字段时弹窗确认是否移除标识，页头汇总胶囊支持一键清标；正文编辑器修改到 AI 片段时自动移除对应标识、无需二次确认。',
        ],
      },
      {
        id: 'entity-rename-batch-402',
        heading: '统一实体改名级联预览与全页签批量操作',
        body: [
          '角色卡、国家势力、地理风物、地图、种族、物品、历史事件、名词术语与历法改名时，统一弹出「实体改名同步替换预览」弹窗，按结构化引用列、自由文本与正文草稿分组勾选同步，支持多选精确拆词与队列处理。',
          '表格类页签（默认隐藏、一键开启批量模式）、卡片类页签与章节树补齐批量删除与常用批量操作；表单类页签文本框改为随内容自适应展开。',
        ],
      },
      {
        id: 'mcp-hardening-402',
        heading: 'MCP 实机创作体验补齐与全仓架构精简',
        body: [
          '补齐 `yfe_delete_table_row`、`yfe_delete_map_place`、批量创建与格子 `replace` 全量替换/清空能力；放宽地图比例尺枚举并修复默认地图缺 `updatedAt` 与跨图父子校验问题；补齐实体改名预览与执行工具。',
          '完成跨子系统架构去重（写入守卫、AI 合并、协议驱动主干、扮演引擎/起草与编辑器停靠外壳）及选择性注释精简，净减 1,100+ 行，全量审计自检通过。',
        ],
      },
    ],
    verifiedAgainst: '4.0.2',
    reviewedAt: '2026-12-21',
    related: ['whats-new-401', 'whats-new-400'],
  },
]
