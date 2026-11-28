// ============ 手册内容 · 3.8.0 版本变化（2026-11-28） ============
import type { HelpArticle } from '@/lib/help/types'

export const VERSION_380_ARTICLES: HelpArticle[] = [
  {
    id: 'whats-new-380',
    revision: 1,
    title: '3.8.0：底层底座升级 · 后台线程算力下沉 · 异步存储读写',
    summary: '升级 React 19、TypeScript 6、Vite 8 等基础架构并将大篇幅全文检索、语义切块比对、数据体检与整书导出计算移至 Web Worker 后台线程；不改变任何作品数据格式，旧版作品直接覆盖使用。',
    aliases: ['更新说明', '新功能', '3.8.0', 'Web Worker', '后台线程', '性能'],
    keywords: ['3.8.0', '后台线程', 'Web Worker', '全文检索', '数据体检', '导出', '异步存储', '流畅'],
    group: '快速开始',
    tabIds: ['dashboard', 'editor', 'check-tools'],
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
        id: 'async-and-recovery',
        heading: '桌面端存储异步化与网页资源加载恢复',
        body: [
          '桌面版后台存储分片读写作（payload 读写与清单）改为异步文件操作，避免在磁盘忙时阻塞主进程响应；关闭软件时的即时同步落盘仍保留同步兜底。',
          '前端构建改用 Rolldown 分包并保留独立 Worker 产物；网页版发版切换期间如遇到旧页面动态脚本加载失败，触发一次节流自动刷新以恢复当前版本资源。',
        ],
      },
      {
        id: 'compat-upgrade',
        heading: '技术底座升级与数据零破坏',
        body: [
          '完成 React 19、TypeScript 6、Vite 8 与 ESLint 10 等核心生态升级及大型源代码模块拆分。作品的 IndexedDB、云端同步与便携版 JSON/blobs 存储格式没有任何变化，3.7.x 作品可直接升级打开。',
        ],
      },
    ],
    related: ['whats-new-376'],
    actions: [{ label: '打开检查工具', tabId: 'check-tools' }],
    verifiedAgainst: '3.8.0',
    reviewedAt: '2026-11-28',
  },
]
