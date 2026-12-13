// ============ 手册内容 · 3.9.4 版本变化（2026-12-13） ============
import type { HelpArticle } from '@/lib/help/types'

export const VERSION_394_ARTICLES: HelpArticle[] = [
  {
    id: 'whats-new-394',
    revision: 1,
    title: '3.9.4：主题化长文本悬停详情浮层与广场闪烁修复',
    summary: '表格与图鉴中的截断长文本悬停改用适配全 9 套主题的浮层显示全文与校验提示，并修复桌面端社区横幅重挂导致的界面闪烁死循环。',
    aliases: ['更新说明', '3.9.4', '悬停详情', '浮层', '白底黑字', '长文本'],
    keywords: ['3.9.4', '悬停', '详情浮层', '主题适配', '单元格', '截断', '缩放', '闪烁'],
    group: '快速开始',
    tabIds: ['editor', 'dashboard', 'guide'],
    availability: 'all',
    aiRequirement: 'none',
    sections: [
      {
        id: 'hover-detail-394',
        heading: '主题化长文本悬停详情浮层',
        body: [
          '设定表格单元格（含横向窗口外轻量单元格）、自定义/跨表/角色选择下拉触发框以及图鉴卡片中被裁切的标题与摘要，不再调用浏览器原生的白底黑字 `title` 气泡，改为全局单例悬停详情浮层。',
          '浮层复用 `.yfe-surface-4-soft`、主题描边与文字颜色令牌，自动适配深色、浅色护眼与纯黑白等全部 9 套主题及界面缩放；仅当文本确实被裁切或带有提示文案时在悬停 320ms 后展示，编辑当前格或滚动/改缩放时自动收起，不打断输入。',
        ],
      },
      {
        id: 'flicker-fix-394',
        heading: '桌面端账号横幅防重挂闪烁修复',
        body: [
          '修复桌面端在未登录或切换状态时，社区引导横幅反复挂载导致重新广播账号事件并打回加载态的无限闪烁问题，同时区分「网络恢复」与「账号未变」刷新策略。',
        ],
      },
      {
        id: 'upgrade-394',
        heading: '零风险升级与数据兼容',
        body: [
          '3.9.4 不改变任何数据存储结构与备份格式，覆盖安装桌面版 / 替换便携版并保留 `data/` / 刷新网页版即可无缝续用。',
        ],
      },
    ],
    related: ['whats-new-393', 'whats-new-392'],
    actions: [
      { label: '打开正文编辑', tabId: 'editor' },
      { label: '打开使用指南', tabId: 'guide' },
    ],
    verifiedAgainst: '3.9.4',
    reviewedAt: '2026-12-13',
  },
]
