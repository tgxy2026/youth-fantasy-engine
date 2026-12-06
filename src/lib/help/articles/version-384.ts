// ============ 手册内容 · 3.8.4 版本变化（2026-12-06） ============
import type { HelpArticle } from '@/lib/help/types'

export const VERSION_384_ARTICLES: HelpArticle[] = [
  {
    id: 'whats-new-384',
    revision: 1,
    title: '3.8.4：MCP 双传输兼容加固 · cold-cas 外置与非阻塞 FTS5 · 宽表与画布强化',
    summary: '本版在 3.8.3 存储防线基础上打通 MCP 双端点兼容（Streamable HTTP + HTTP+SSE）、将历史快照与修订载荷全面外置入 CAS、实现本地 SQLite 索引分批非阻塞冷重建与多表 FTS5 直连检索，并补齐表格宽表横向窗口、图鉴渐进挂载、情节画布内联编辑撤销与全仓模块化收口。向后兼容旧库，直接覆盖安装即可。',
    aliases: ['更新说明', '新功能', '3.8.4', 'MCP', 'SSE', 'FTS5', '宽表窗口', '情节画布编辑'],
    keywords: ['3.8.4', 'Streamable HTTP', 'SSE', 'snapshots', 'indexStore', 'FullTextSearch', 'AtlasView', 'PlotCanvas'],
    group: '快速开始',
    tabIds: ['dashboard', 'model-settings', 'plot-canvas', 'editor'],
    availability: 'all',
    aiRequirement: 'none',
    sections: [
      {
        id: 'mcp-compat-384',
        heading: 'MCP 双端点传输（/mcp + /sse）与第三方客户端兼容',
        body: [
          '本地 MCP 宿主在同一回环端口同时提供标准 Streamable HTTP（/mcp）与遗留 HTTP+SSE（/sse + /messages），支持协议多版本协商、会话容错重建、稳定端口优先绑定与跨重启稳定令牌（支持面板主动轮换），并内置 Trae IDE、Cherry Studio、CodeBuddy / WorkBuddy、通义灵码 / Qoder 等配置模板。',
          '离线/便携只读数据桥（yfe-readonly.mjs）现可直接拼装 data-v3 分域存储目录，无旧版单文件也能正常只读检索。',
        ],
      },
      {
        id: 'storage-fts-384',
        heading: '历史载荷全量 CAS 外置、并发串行加固与 SQLite 非阻塞冷重建',
        body: [
          'snapshots 与 revisionPayloads 纳入与备份载荷一致的 per-id 内容寻址外置存储（old-data 无损迁出），casStore 新增损坏清单守卫，遇到残损清单会中止误清扫与误覆盖；同时严格串行化高频并发保存期间的 flush 与检查点写入，便携端服务重连按逻辑快照校验以消除 v2→v3 迁移后的误报 409 冲突，桌面/便携端出现写入异常时自动展开「界面与数据」浮层并亮红点提醒。',
          '本地 SQLite FTS5 索引的首次重建与修订追平改为按批让出事件循环，支持并发防重入与失败退避；Ctrl+K 全文检索在桌面端与便携端优先直连原生 FTS5（章节 / 设定卡 / 表格多表检索），Web 端自动平滑回退。',
        ],
      },
      {
        id: 'perf-and-ui-384',
        heading: '宽表/图鉴大列表提速、画布内联编辑与复杂页引导升级',
        body: [
          '表格页新增宽表横向列窗口与行级记忆化优化，图鉴卡片墙接入首屏分批与触底渐进挂载，降低大量自定义列或海量词条下的页面卡顿与重排开销；审校与轨迹导出改为按需加载快照。',
          '情节推演画布（PlotCanvas）支持双击或按钮进入卡片标题/要点内联编辑（同卡内切换焦点保留编辑态，Esc 取消、Enter 提交）及会话级单步撤销；同步升级复杂交互页与酒馆各页签专页引导。',
        ],
      },
    ],
    related: ['whats-new-383', 'whats-new-380', 'agent-backend'],
    actions: [
      { label: '打开模型设置', tabId: 'model-settings' },
      { label: '打开情节推演', tabId: 'plot-canvas' },
    ],
    verifiedAgainst: '3.8.4',
    reviewedAt: '2026-12-06',
  },
]
