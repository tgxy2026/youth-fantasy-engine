// ============ 手册内容 · 4.0.3 版本变化（2026-12-22） ============
import type { HelpArticle } from '@/lib/help/types'

export const VERSION_403_ARTICLES: HelpArticle[] = [
  {
    id: 'whats-new-403',
    revision: 1,
    title: '4.0.3：分设备零冲突云盘同步、假冲突与流量治理、层级编号全链路统一',
    summary: '新增「按设备分文件」零冲突目录同步模式（含跨设备共享墓碑与旧单文件兼容迁移）；落地轻量持久化基线、字段级三路合并、HEAD/ETag 探测与 If-Match 条件写、.bak 外迁与网盘冲突副本扫描合并；统一 UI / AI / 导入 / MCP 全部 8 处子条目层级编号规则（父级编号-NNN，补最小空号）；升级第六轮审计硬线。',
    aliases: ['更新说明', '4.0.3', '云盘同步', '分设备同步', '层级编号', '冲突副本'],
    keywords: ['4.0.3', '云盘同步', '分设备', '零冲突', 'WebDAV', 'S3', 'ETag', '层级编号', '审计硬线'],
    group: '快速开始',
    tabIds: ['dashboard', 'geography', 'nations'],
    availability: 'all',
    aiRequirement: 'none',
    sections: [
      {
        id: 'sync-device-dir-403',
        heading: '新增「分设备」零冲突目录同步模式',
        body: [
          '云盘文件同步新增第四档「分设备」模式：每台设备只写入 devices/<设备>.yfe 与 tombstones/<设备>.json，从物理上消除 OneDrive、百度网盘、坚果云与 WPS 云盘因并发写同一文件产生的冲突副本与占用报错。',
          '首次切换到分设备模式且尚未生成设备文件时，会自动兼容读取旧版单文件平滑迁入；单文件模式亦默认保留，老用户无需改动即可继续使用。',
          '同步状态栏新增「立即同步」按钮、上次同步时间、设备 ID 以及网盘冲突副本扫描与一键「合并」横幅。',
        ],
      },
      {
        id: 'sync-hardening-403',
        heading: '根治假冲突、爆流量与 .yfe 膨胀',
        body: [
          '新增轻量持久化基线哈希与成功同步后节流镜像，彻底消除「A 机写 → 关机 → B 机写 → 回 A 机重启」的假冲突；同步合并升级为语义字段级三路合并（忽略纯 updatedAt 差异、字典键级合并、每日字数按增量合并、AI 日志不报假冲突）。',
          'WebDAV / S3 轮询改用 HEAD 探测 ETag / Last-Modified，PUT 支持 If-Match 条件写且禁用 HTTP 缓存，窗口隐藏时自动降频至 60 秒；目录中转推送防抖放宽至空闲 5 秒 / 最长 30 秒，瞬态占用自动退避重试，.yfe.bak 外迁至本机 userData 目录；snapshots 设为 local-only 并限制内嵌备份体积，项目级同步补齐封面与可选 customOptions 分片（保持 protocol: 1 向后兼容）。',
        ],
      },
      {
        id: 'autocode-audit-403',
        heading: '统一层级子条目编号与第六轮审计硬线',
        body: [
          '在 autoCode.ts 中抽离共享的 nextAutoCodeForTab()：带有自引用父级列（上级 / 层级归属）且匹配到父级行（含同批刚建父级）的新增条目，统一按「父级编号-NNN」生成并优先补最小空号，顶层续号不再受子编号干扰。',
          'UI 新增子条目、AI 写回、表格与图鉴包导入、CSV 导入及全部 5 处 MCP 写入入口已全部统一，并新增审计工具第六轮 6 条云同步与编号硬线保护，自检升至 29 项。',
        ],
      },
    ],
    verifiedAgainst: '4.0.3',
    reviewedAt: '2026-12-22',
    related: ['whats-new-402', 'whats-new-401'],
  },
]
