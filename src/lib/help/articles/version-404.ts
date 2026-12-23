// ============ 手册内容 · 4.0.4 版本变化（2026-12-22） ============
import type { HelpArticle } from '@/lib/help/types'

export const VERSION_404_ARTICLES: HelpArticle[] = [
  {
    id: 'whats-new-404',
    revision: 1,
    title: '4.0.4（热修）：修复云端同步冲突误显「排队中」、自动同步开关文案不一致与 WebDAV 拉取回推 / 刷新提示',
    summary: '修复官方「云端同步」面板把真实冲突/阻塞误显示成「排队中」、底部「自动同步已开启」与按钮「开启」状态矛盾，以及 WebDAV / 目录 / S3 同步初始化拉取后无意义回推、路径斜杠导致基线哈希失配与拉取新数据缺少界面刷新提示的问题。',
    aliases: ['更新说明', '4.0.4', '排队中', '有冲突', 'WebDAV', '自动同步'],
    keywords: ['4.0.4', '热修', '云端同步', '排队中', '冲突', 'WebDAV', '刷新提示', 'slotKey'],
    group: '快速开始',
    tabIds: ['dashboard'],
    availability: 'all',
    aiRequirement: 'none',
    sections: [
      {
        id: 'cloud-sync-panel-404',
        heading: '修复官方「云端同步」状态与开关显示',
        body: [
          'resolveDisplayState() 接入真实决策态 decisionAction：当本机与云端各有改动时外层按钮与页头准确显示「有冲突」，云端被删除/回滚/消失时显示「已暂停」，仅远端有新版待拉取且无冲突时显示「云端有新版」，不再统一误显为黄色「排队中」。',
          '底部自动同步行统一改为显示当前作品的「本书自动同步已开启 / 已关闭」，与右侧按钮状态完全一致；若单书已开启但全局后台轮询暂未运行，会明确标注「（后台暂未运行）」。',
        ],
      },
      {
        id: 'webdav-sync-404',
        heading: '修复 WebDAV / S3 / 目录同步拉取回推、基线键规范化与刷新提示',
        body: [
          'ensureInit() 合并远端快照后若与云端完全一致，立即记录已同步内容指纹，避免随后点「立即同步」把刚拉取的数据无意义再推回云端。',
          'WebDAV 与 S3 的持久化基线 slotKey 规范化首尾斜杠与空白字符，防止不同设备因 URL 末尾有无「/」导致基线哈希失配。',
          '后台拉取或初始化合并到远端新数据时派发 yfe:sync-data-updated 事件，同步栏弹出「云端已拉取新数据，刷新后生效」及一键「立即刷新」按钮（不强行重载以免打断未保存编辑）；手动点击「立即同步」成功后立即镜像回本机数据文件，不再等待 4 秒节流。',
        ],
      },
      {
        id: 'custom-model-presets-404',
        heading: '独立「自定义模型」入口并扩充热门本地引擎预设',
        body: [
          '模型配置底部由两按钮扩展为「添加本地模型」「添加联网模型」「自定义模型」三按钮，并将「自定义」从联网预设列表中拆出。',
          '编辑表单新增「所属类型（本地模型 / 联网模型）」切换：自定义配置同时支持本地免密钥引擎与远程联网接口；若填写本机或局域网地址而仍标记为联网，会给出「切换为本地模型」一键提示。',
          '本地预设新增 Basalt、Strata、llama.cpp、vLLM、SGLang、KoboldCpp、Xinference、MLX LM、TabbyAPI，覆盖主流本地推理引擎。',
        ],
      },
    ],
    verifiedAgainst: '4.0.4',
    reviewedAt: '2026-12-22',
    related: ['whats-new-403', 'whats-new-402'],
  },
]
