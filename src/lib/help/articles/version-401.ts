// ============ 手册内容 · 4.0.1 版本变化（2026-12-20） ============
import type { HelpArticle } from '@/lib/help/types'

export const VERSION_401_ARTICLES: HelpArticle[] = [
  {
    id: 'whats-new-401',
    revision: 1,
    title: '4.0.1（热修）：修复含图作品备份与删前备份外置载荷失败及 Toast 遮挡',
    summary: '紧急修复桌面版 / 便携版中含图片非示范作品触发每日备份、自动备份与删前自动备份报「外置载荷读取失败」的问题；同步修复提示条遮挡顶部按钮与文字透底，并补齐暗色地图比例尺衬底。',
    aliases: ['更新说明', '4.0.1', '热修', '外置载荷读取失败', '每日备份失败', '删除前自动备份失败'],
    keywords: ['4.0.1', '热修', '备份', '外置载荷', '媒体分片', 'Toast', '比例尺', '性能基线'],
    group: '快速开始',
    tabIds: ['dashboard', 'geography-map'],
    availability: 'all',
    aiRequirement: 'none',
    sections: [
      {
        id: 'hotfix-blob-id-401',
        heading: '修复含图作品备份与删前备份失败（P0）',
        body: [
          '媒体分片 ID（`media-<projectId>-m<hash>.<len>`）包含安全英文点号且长 UUID 下可超过 64 位，此前桌面端与便携端三处外置 ID 白名单拦截了 `.` 与超长 ID，导致含封面/立绘/图鉴的非示范作品在每日备份、5 分钟自动备份、手动备份、定稿冻结与删除前自动备份时报「外置载荷读取失败」。',
          '现已统一放行安全单个内部点号并扩至 96 位（仍严格拦截 `..`、首尾 `.`、斜杠与超长），并在桌面通道透传主进程真实错误详情；用户既有书稿与图片不受影响，覆盖升级即恢复。',
        ],
      },
      {
        id: 'toast-map-perf-401',
        heading: '提示条遮挡修复、地图比例尺衬底与性能基线收紧',
        body: [
          '全局 Toast 提示条从 `top-5` 下移至 `top-14` 以避开项目中心顶部主按钮，背景改为不透明磨砂底色防止底层文字透出。',
          '地图编辑左下角比例尺增加半透明衬底，提升深浅 6 套制图风格与 9 套主题组合下的对比度；长篇性能基线测试按最新百万字实测收紧阈值。',
        ],
      },
    ],
    verifiedAgainst: '4.0.1',
    reviewedAt: '2026-12-20',
    related: ['whats-new-400', 'world-misc-engine-map'],
  },
]
