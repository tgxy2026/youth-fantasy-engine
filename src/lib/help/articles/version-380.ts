// ============ 手册内容 · 3.8.0 版本变化（2026-11-28） ============
import type { HelpArticle } from '@/lib/help/types'

export const VERSION_380_ARTICLES: HelpArticle[] = [
  {
    id: 'whats-new-380',
    revision: 2,
    title: '3.8.0：分域与去重存储 · 四模式 AI 深化 · 后台计算下沉',
    summary: '升级 React 19 / TypeScript 6 / Vite 8 并用 Web Worker 承载长篇检索与体检；新增 data-v3 分域写盘、历史备份内容去重、本地 SQLite 秒级检索索引与系统级凭证仓；API / MCP / ACP / WCP 四种模型配置模式同步深化，兼容 3.7.x 作品无损升级。',
    aliases: ['更新说明', '新功能', '3.8.0', 'Web Worker', '分域存储', 'SQLite', 'MCP', 'ACP', 'WCP'],
    keywords: ['3.8.0', '后台线程', 'Web Worker', '分域存储', '去重', 'SQLite', 'FTS5', '凭证仓', '备用模型', 'MCP', 'ACP', 'WCP'],
    group: '快速开始',
    tabIds: ['dashboard', 'editor', 'check-tools', 'model-settings'],
    availability: 'all',
    aiRequirement: 'none',
    sections: [
      {
        id: 'worker-offload',
        heading: '大篇幅高负载计算移入后台线程',
        body: [
          '全书全文检索建索引与查询、语义索引重建前的章节切块与哈希比对、候选规模较大时的向量相似度评分、检查工具里的数据体检扫表、整书 Markdown / 平台粘贴文本拼装以及世界包指纹计算，现已通过 Web Worker 在后台线程执行。',
          '长篇（数百章、百万字级）场景下执行检索、导出或体检时，可明显减少主界面编辑区掉帧与短时卡顿。',
        ],
      },
      {
        id: 'structured-storage',
        heading: '分域分片存储、内容去重与本地 SQLite 索引',
        body: [
          '桌面与便携版启用 data-v3 分域存储，日常改稿通过增量 WAL 与空闲整理落盘，只写变动章节；历史快照与项目备份外置为内容寻址去重仓（CAS），大幅降低重复备份占用的磁盘体积。',
          '本机缓存建立可随时从正史无损重建的 SQLite（含 FTS5 分词）索引，为百章级全文检索首屏与海量 AI 运行账本分页提供毫秒级响应；便携版向量索引改用压缩二进制分片落盘。',
          '桌面与便携版凭证统一收口进独立 SecretVault 凭证仓（桌面走系统安全加密，网络请求在主进程代理注入密钥），整库导出与云端同步包不再携带明文密钥。',
        ],
      },
      {
        id: 'four-modes-upgrade',
        heading: 'API / MCP / ACP / WCP 四种模型模式深化',
        body: [
          'API 模式补充内置模型能力词典（手填 > 实测 > 词典）、400 采样参数拒绝后的交互式确认固化、三用途主模型与最多 2 档顺位备用模型（仅在限流 / 5xx / 超时 / 停滞时熔断切换，401/403/400 直接报明），并在消耗统计展示首字延迟与生成速度。',
          'MCP 模式在同一本机端口挂载标准 Streamable HTTP 端点（`/mcp`，兼容保留 stdio 桥），提供 4 档项目授权预设、主流客户端模板、握手探测与带写前快照回滚的调用审计时间线。',
          'Windows x64 桌面版 ACP 模式支持清单式外部标准 ACP CLI 适配器探测与登记，并对长任务按单次运行复用会话；WCP 模式新增工作区增量变更指纹（`CHANGELOG-DELTA.md`）与桌面 `inbox/` 主动回传监听提醒。',
        ],
      },
      {
        id: 'compat-upgrade',
        heading: '技术底座升级与老库无损迁移',
        body: [
          '完成 React 19、TypeScript 6、Vite 8 与 ESLint 10 等核心生态升级及 20 个大型源代码模块拆分。3.7.x 作品与 `.novel.json` 导入导出完全向后兼容，首次迁移时保留原 JSON 只读副本用于安全回退。',
        ],
      },
    ],
    related: ['whats-new-376'],
    actions: [{ label: '打开模型设置', tabId: 'model-settings' }, { label: '打开检查工具', tabId: 'check-tools' }],
    verifiedAgainst: '3.8.0',
    reviewedAt: '2026-11-29',
  },
]
