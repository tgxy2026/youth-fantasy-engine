// ============ 手册内容 · 3.8.3 版本变化（2026-12-05） ============
import type { HelpArticle } from '@/lib/help/types'

export const VERSION_383_ARTICLES: HelpArticle[] = [
  {
    id: 'whats-new-383',
    revision: 1,
    title: '3.8.3：分域存储可靠性加固 · 写入防线与时钟护栏 · 备份恢复工具',
    summary: '围绕桌面端与网页端作品落盘安全进行系统性加固：拦截空索引与残片误覆盖、建立分片完整性校验与并发冲突冻结、引入系统时钟回拨/未来时间护栏、提供删前/替换前/关窗安全兜底，并新增 CAS 备份恢复脚本与桌面端「安全副本」入口。零数据格式破坏，3.4.x–3.8.2 用户直接覆盖安装即可。',
    aliases: ['更新说明', '新功能', '3.8.3', '分域存储', '写入防线', '时钟护栏', '备份恢复', '安全副本'],
    keywords: ['3.8.3', 'data-v3', 'WAL', 'DATA_CONFLICT', 'recover:backups', 'blobs', '安全副本', '网盘同步'],
    group: '快速开始',
    tabIds: ['dashboard', 'model-settings'],
    availability: 'all',
    aiRequirement: 'none',
    sections: [
      {
        id: 'storage-write-guards',
        heading: '分域存储写入防线、完整性校验与 WAL 耐久',
        body: [
          'data-v3 存储引擎禁止空索引或空 store 覆盖既有项目库；已知持久化表自动注册，未登记的未知表直接拒绝写入；当 manifest 为空时仅在分片目录完全为空（shardFiles === 0）的情况下允许从旧版强制重建，存在残余分片但不可读时锁定写入止损。',
          '新增分片完整性校验（integrityCheck）：manifest 记录条目数大于 0 而分片缺失时立即锁写；执行全量替换、旧版导入或便携版覆盖迁移前先生成 safety 安全副本，关闭窗口同步写盘失败时弹出离开/强关确认，WAL 每 5 秒或 4 MB 及关库时执行 fsync，并设 64 MB 单会话上限。',
        ],
      },
      {
        id: 'conflict-and-clock-guard',
        heading: '冲突冻结、时钟回拨护栏与网盘目录提示',
        body: [
          '检测到旧版存在更新时间戳或运行期数据冲突（DATA_CONFLICT）时冻结运行时写入、保留待刷盘操作并展示冲突横幅，冲突态下禁止导入数据或迁移存储位置；独立纯函数守卫（legacyClockGuard）发现时间戳超前超过 5 分钟时判为可疑时钟并锁写止损，不盲目选边。',
          '删除项目前强制自动备份（失败即中止删库）并支持孤儿目录以副本形式安全恢复；识别常见网盘同步目录并给出风险提示，开启云同步时禁止切换本地存储位置，迁移存储位置时清理残留目录避免新旧混杂。',
        ],
      },
      {
        id: 'backup-recovery-tools',
        heading: 'CAS 备份恢复脚本与安全副本入口',
        body: [
          '新增命令行恢复工具（npm run recover:backups，对应 scripts/repair/recover-backups.mjs），支持只读扫描 blobs/ 内容寻址备份按作品导出可导入包（加 --all 导出全部快照）及 recover-report.json，并拒绝写入原数据目录；导出包可通过应用内「项目中心 → 导入项目」单本导入。',
          '桌面端顶部数据状态面板新增「安全副本」快捷按钮，一键直达 data-v3/safety 安全快照目录；网页端在导入项目包前自动触发当前项目导出备份，降低误覆盖风险。',
        ],
      },
    ],
    related: ['whats-new-382', 'whats-new-380'],
    actions: [
      { label: '打开项目中心', tabId: 'dashboard' },
    ],
    verifiedAgainst: '3.8.3',
    reviewedAt: '2026-12-05',
  },
]
