// ============ 手册内容 · 4.1.3 版本变化（2026-12-27） ============
import type { HelpArticle } from '@/lib/help/types'

export const VERSION_413_ARTICLES: HelpArticle[] = [
  {
    id: 'whats-new-413',
    revision: 1,
    title: '4.1.3：冷启动首屏减负 48.7%、全局 Esc 返回、命令面板快捷指令与品牌图标重绘',
    summary: '完成系统性冷启动减负（首屏 JS 体积由 2,731.4 KB 压至 1,400.7 KB，下降 48.7%）、核心热路径与语料库 16 路并发读盘提速、后台轮询可见性收敛与服务端 JSON gzip 压缩；新增项目内全局 Esc 安全返回、命令面板 `>` 快捷指令、诊断信息内存与首屏耗时指标；重绘「展卷星羽」品牌图标并统一左上角徽章视觉；达成全仓 `src/` 零超 800 行源码文件。',
    aliases: ['更新说明', '4.1.3', '性能优化', '冷启动', '快捷指令', '品牌图标'],
    keywords: ['4.1.3', '冷启动', '性能', 'Esc', '语料库', '并发', '命令面板', '诊断', '展卷星羽', '品牌图标'],
    group: '更新日志',
    tabIds: ['editor', 'material-library', 'dashboard'],
    availability: 'all',
    aiRequirement: 'none',
    sections: [
      {
        id: 'boot-perf-413',
        heading: '系统性冷启动减负与全链路性能提速',
        body: [
          '冷启动首屏瘦身：解耦 `App` 与重型业务域（`aiTasks`、`wcp-core`、`creativeSession`、`guides/registry`、`agentHost/host`、插图工坊、老板键遮罩）的静态依赖，收敛 Vite 8 / Rolldown 拆包边界并新增首屏静态依赖守卫，唯一冷启动预加载 JS 体积由 `2,731.4 KB` 降至 `1,400.7 KB`（**−48.7%**），构建零警告零提示。',
          '算法与大库提速：投稿预检与行文指纹套路词检测升级为 Aho-Corasick 单趟线性扫描；语料库目录遍历与读盘升级为 **16 路有界并发池**（保持严格确定性顺序），并优化查重剪枝、重合滚动 DP、语义向量余弦热路径、灵感查重二元组预计算、章节平铺分桶与数据体检外键记忆化。',
          '后台低耗与传输优化：统一 6 处高频轮询接入可见性感知定时器（切后台自动暂停、回前台即时补刷）；服务端 ≥2 KB JSON 响应自动启用 gzip 压缩；`WorkspaceSidebar` 接入 `React.memo` 隔离无效重绘；无状态单测接入有界并发池使全量回归提速约 2 倍。',
        ],
      },
      {
        id: 'ux-upgrade-413',
        heading: '交互体验、命令面板与语料库打磨',
        body: [
          '全局 `Esc` 快捷返回：项目内任意页签按 `Esc` 可安全触发返回项目管理首页（遵循离页保存屏障，并支持图鉴详情二级 `Esc` 先关详情）。',
          '命令面板快捷指令：`Ctrl/Cmd + K` 新增 `>` / `＞` 纯指令模式与普通搜索顶部快捷跳转推荐，支持键盘 `↑/↓/Enter` 一键直达正文、写作面板、语料库、模型设置、检查工具、一键拆书与使用指南，并自动按项目可见性过滤。',
          '语料库整理体验：整理页补充建议单次字数范围（1,000–4,500 字），摘录来源拆分为「作品名称」与「作者 / 笔名」双输入框；审核页清晰展示去专名替换明细与已入库正文预览，支持重叠前缀保护并将人工编辑写回草稿。',
          '诊断信息增强：「复制诊断信息」与「保存诊断包」新增隐私安全的 JS 堆内存与首屏耗时指标（非 Chromium 环境自动降级为 null，严守零正文/零密钥/零路径红线）。',
        ],
      },
      {
        id: 'brand-arch-413',
        heading: '「展卷星羽」品牌图标重绘与零超 800 行架构收口',
        body: [
          '品牌视觉焕新：重绘 `BrandMark` 为「展卷星羽」（展开书卷 + 斜扬羽笔 + 四芒幻想星光），全程 `currentColor` 自适应全部 9 套预设与自定义主题，并统一项目管理页与项目详情页左上角圆角渐变徽章样式。',
          '架构可维护性收口：拆分 `ProseLibraryDialog`、`ExportFormatDialog` 及最后 5 个超 800 行文件（`jieWenJi.ts`、`useNovelEditorModel.ts`、`NovelEditor.tsx`、`TableSheet.tsx`、`CharacterSheet.tsx`），达成全仓 `src/` **零超 800 行** `.ts/.tsx` 源码文件。',
        ],
      },
    ],
    verifiedAgainst: '4.1.3',
    reviewedAt: '2026-12-27',
    related: ['whats-new-412', 'prose-library'],
  },
]
