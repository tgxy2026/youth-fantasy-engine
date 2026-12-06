// ============ 手册内容 · 3.8.5 版本变化（2026-12-06） ============
import type { HelpArticle } from '@/lib/help/types'

export const VERSION_385_ARTICLES: HelpArticle[] = [
  {
    id: 'whats-new-385',
    revision: 1,
    title: '3.8.5：修复 3.8.3 升级后历史快照分片误判锁写盘及外置迁出退役闭环',
    summary: '紧急热修补丁：修复从 3.8.0–3.8.3 升级至 3.8.4 时因 snapshots 已外置但旧 data-v3 仍以项目分片目录保存导致的启动误报「snapshots（清单 N 行 / 实际 0 行）」锁写盘问题；并完善迁入 CAS 后的无损退役清理，老版本直接覆盖安装即可自动读取并迁出，原有快照零丢失。',
    aliases: ['更新说明', '3.8.5', '热修', 'snapshots', '分片缺失', 'data-v3'],
    keywords: ['3.8.5', 'snapshots', 'cold-cas', 'integrityCheck', 'migrateSidecar', 'data-v3'],
    group: '快速开始',
    tabIds: ['dashboard', 'editor'],
    availability: 'all',
    aiRequirement: 'none',
    sections: [
      {
        id: 'snapshots-upgrade-fix-385',
        heading: '兼容装配旧分片目录，彻底解除 3.8.3 → 3.8.4 升级误锁',
        body: [
          '在 3.8.3 中历史快照（snapshots）存放在 data-v3/shards/snapshots/<项目ID>.json，而 3.8.4 将 snapshots 改为外置 CAS 存储后，v3 读取装配误按未分片单文件读取，触发启动完整性校验报「snapshots（清单 N 行 / 实际 0 行）」并锁定写盘。',
          '3.8.5 现优先依据清单记录的 sharded 形态及 schema 索引装配尚未迁出的外置分片表（同步覆盖空清单重建场景），此前触发锁盘的老用户磁盘分片丝毫未损，覆盖安装 3.8.5 后启动即可正常加载全部项目与历史快照。',
        ],
      },
      {
        id: 'sidecar-retire-385',
        heading: '外置迁出后同步退役 data-v3 旧分片与清单项',
        body: [
          '在桌面端与便携端完成 migrateSidecar 全量写入 CAS blobs/ 并验证成功后，自动向 data-v3 提交删除与即时 checkpoint，清空旧 shards/snapshots 目录与 manifest 对应条目，避免后续每次启动重复迁移或产生清单统计偏差。',
        ],
      },
    ],
    related: ['whats-new-384', 'whats-new-383', 'whats-new-380'],
    actions: [
      { label: '打开写作面板', tabId: 'dashboard' },
    ],
    verifiedAgainst: '3.8.5',
    reviewedAt: '2026-12-06',
  },
]
