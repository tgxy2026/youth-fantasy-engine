// ============ 手册内容 · 4.1.2 版本变化（2026-12-26） ============
import type { HelpArticle } from '@/lib/help/types'

export const VERSION_412_ARTICLES: HelpArticle[] = [
  {
    id: 'whats-new-412',
    revision: 1,
    title: '4.1.2：语料库加固、全站体验巡检修复与更新日志独立分组',
    summary: '排查并修复 4.1.1 遗留的语料库与浮窗问题（拆出 Node 专用辅助模块、索引与计数同步、伴写字数预算上限仅作用于伴写模式）；完成全站 1280×720 / 1440×900 前端巡检修复（项目中心、正文目录、向导、自由对话/角色卡片、关系图、表格、文案与直引号统一）；帮助中心拆分独立「更新日志」分组；六维审计将 4 处硬编码 z-index 收敛至 Z 真源。',
    aliases: ['更新说明', '4.1.2', '巡检修复', '更新日志'],
    keywords: ['4.1.2', '语料库', '伴写', '预算', '巡检', '更新日志', '项目中心', '关系图', '日历', 'z-index'],
    group: '更新日志',
    tabIds: ['material-library', 'editor', 'creative-writing'],
    availability: 'all',
    aiRequirement: 'none',
    sections: [
      {
        id: 'prose-fixes-412',
        heading: '语料库与伴写预算加固',
        body: [
          '拆出 `shared/proseLibraryNode.cjs` 承载 Node 专用路径/哈希逻辑，消除前端构建对 `node:path` / `node:crypto` 的 externalization 警告。',
          '加固 `proseLibraryStore` 的索引替换（安全备份后改名，失败不丢使用计数）、元数据同步、导入前字段校验与 `ProseLibraryDialog` 的切块查重/删除态清理/取消守卫；修复颉文姬浮窗在伴写操作条避让期间拖拽/切换永久缩高的问题。',
          '保持 `inline.maxChars` 为 `120` 不放宽，仅在伴写模式调用语料库时施加输出字数上限；其余 AI 功能（整章改写、选区改稿）不截断语料卡片正文。',
        ],
      },
      {
        id: 'frontend-audit-412',
        heading: '全站前端巡检与 P2 体验修复',
        body: [
          '布局自适应：项目中心双栏断点调整防 1280px–1440px 挤压裁切；正文目录加宽并收紧底栏；新手引导期间隐藏左下角存储浮窗并折叠说明清单；自由对话与角色卡片窄宽堆叠无裁切；关系图图例移至独立顶栏并加 `viewBox`；情节画布增加「定位起点」且编辑按钮不遮挡角标。',
          '口径与文案：统一项目中心与写作面板「最近编辑章节」排序；修复创作轨迹「最近动笔」UTC 跨日偏差；投稿广场游客模式不再误报会话失效；登录/注册页按态显隐忘记密码；统一「保存 / 保存中… / 已保存」与「字段设置」文案，规范 43 对中文直引号为「…」；帮助中心新增独立「更新日志」分组并过滤指南页「本页帮助」中的版本条目。',
          '细节打磨：新建分卷默认采用中文数字序号（如「第四卷」）；写作面板「完稿截止」改用中文 `<CalendarPicker />`；秘密表补充「高风险 / 中风险」图例；`usePageGuideHost` 等待加载态稳定后再弹导览；示范项目去重重复势力边。',
        ],
      },
      {
        id: 'six-dim-audit-412',
        heading: '六维审计收口',
        body: [
          '将 `WebUpdateBanner`（修复 `z-40` 与 `Z.dock` / `Z.sprite` 同层冲突 → `Z.banner`）、`EditorMentionPopup`、`AtlasCard`、`AdminPanel` 四处硬编码 Tailwind `z-*` 收敛至 `Z` 层级真源。',
        ],
      },
    ],
    verifiedAgainst: '4.1.2',
    reviewedAt: '2026-12-26',
    related: ['whats-new-411', 'prose-library'],
  },
]
