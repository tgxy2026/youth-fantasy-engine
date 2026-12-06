// ============ 备份 · 纯规划 / 校验 / 载荷辅助 ============
//
// 3.8.4 · 第 14 批 F1/F5：自 `db/backups.ts` 抽出，只放**不碰存储**的纯函数与常量。
// 🔴 `backups.ts` 仍从本模块 re-export 这些名字，既有 `@/lib/db/backups` 导入路径不变。
import { WEB } from '@/lib/app/platform'
import type { ProjectBundle } from '@/lib/db/projects'
import type { MediaShard } from '@/lib/backup/shards'
import type { BackupKind, BackupMeta, BackupPayload } from '@/lib/db/backups'

/** 5 分钟自动备份滚动保留上限（#012：60 → 30） */
export const MAX_AUTO_BACKUPS = 30
/** 每日自动备份保留上限（#012：原先不限量 → 30，约一个月） */
export const MAX_DAILY_BACKUPS = 30

/**
 * 网页版专用档位（WEB-02 衍生议题：云端备份**计入 200 MB 账号配额**）。
 *
 * 【为什么必须分开】每份备份是**整包全量快照**，重复内容占 99%。按桌面档位算一笔账：
 *   一个 100 万字项目约 3 MB 文本 ⇒ 自动 30 份 + 每日 30 份 ≈ **180 MB**，
 *   而配额总共 200 MB —— 等于用户自己的书只占 3 MB，其余全被备份历史吃掉，
 *   写到第 60 份时就会被「存储空间不足」挡住，而他还一部书都没写完。
 * 网页版收紧为 10 + 7（约 51 MB）：既保住「最近改动能找回」，又不挤占创作空间。
 * 桌面版 / 便携版是**本机存储**、磁盘宽裕，维持 30 + 30 不变（常量即桌面档位）。
 */
const WEB_MAX_AUTO_BACKUPS = 10
const WEB_MAX_DAILY_BACKUPS = 7

/** 当前平台的自动备份保留份数（网页版走收紧档） */
export function maxAutoBackups(): number {
  return WEB ? WEB_MAX_AUTO_BACKUPS : MAX_AUTO_BACKUPS
}
/** 当前平台的每日备份保留份数 */
export function maxDailyBackups(): number {
  return WEB ? WEB_MAX_DAILY_BACKUPS : MAX_DAILY_BACKUPS
}

/** 保留上限查表：手动备份为 0，表示不限制 */
export function backupLimit(kind: BackupKind): number {
  if (kind === 'auto5min') return maxAutoBackups()
  if (kind === 'daily') return maxDailyBackups()
  // manual / frozen：作者主动留档，永不自动删
  return 0
}

/**
 * 保留策略（纯函数，3.6.2 · W3 抽出）：算「该淘汰哪几份」。
 *
 * 🔴 为什么必须抽出来：原来的写法是就地截断（`all` 数组直接切掉尾巴）—— 那段语义藏在
 *    `createAutoBackup` 末尾三行里，既无法单测，也无法复用给「清理/体检」；
 *    更要紧的是它的正确性只靠"恰好按 createdAt 倒序排过"这个隐含前提撑着。
 *    抽成纯函数后，**排序与淘汰规则可以被断言**，而不是靠读代码相信。
 *
 * 口径：
 *   · `limit <= 0`（手动 / 定稿）⇒ **一份都不删**；
 *   · 否则按 `createdAt` 倒序保留前 `limit` 份，其余全部淘汰（淘汰最旧）；
 *   · 同一毫秒的多份备份用 `id` 升序做 tie-breaker —— 保证**结果确定**。
 *     不这么做时，同时间戳的顺序取决于 `sort` 实现，同一份数据两次运行可能删掉不同的备份。
 *
 * @returns 需要删除的备份 id（顺序：最旧 → 较新；调用方逐个删即可）
 */
export interface RetentionItem { id: string; createdAt: number }

export function planBackupRetention(items: readonly RetentionItem[], limit: number): string[] {
  if (!Number.isFinite(limit) || limit <= 0) return []
  const sorted = [...items].sort((a, b) => {
    const byTime = (b.createdAt || 0) - (a.createdAt || 0)
    if (byTime !== 0) return byTime
    // 同时间戳：id 升序 ⇒ 保留"id 较小"的那些，删除"id 较大"的（纯粹为了确定性）
    return String(a.id).localeCompare(String(b.id))
  })
  return sorted.slice(limit).map(i => i.id).reverse()
}

/**
 * 备份载荷结构校验（纯函数，3.6.2 · W3）。
 *
 * 🔴 为什么恢复前必须先验：`restoreBackup` 的写入是"先写新、再删旧"，中途失败通常还能收拾；
 *    但**结构本身不完整**（缺 stores、bundle 被截断、空对象）时，它会一路写出一份残缺项目，
 *    最后才在某个 `bundle.volumes.length` 上炸掉 —— 那时原数据已经被大量新记录覆盖了。
 *    所以要在**任何写入之前**判死，并给出人能读懂的原因。
 *
 * 判据只做"结构是否够用"，不校验业务语义（版本兼容由迁移层负责）：
 *   · media 片：只要有 `media.blobs` 数组；
 *   · text / full / 缺省（旧整包）：`bundle` 存在且 `project` 是对象、
 *     `volumes / chapters / tableRows / cardRecords` 四个数组都在
 *     —— 缺任何一个，`applyBundleToProject` 都会在循环里抛（`undefined.length`）。
 */
export type PayloadVerdict = { ok: true } | { ok: false; reason: string }

export function verifyBackupPayload(raw: unknown): PayloadVerdict {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, reason: '载荷不是对象' }
  const p = raw as Partial<BackupPayload>
  if (!p.id || typeof p.id !== 'string') return { ok: false, reason: '载荷缺少 id' }
  if (!p.projectId || typeof p.projectId !== 'string') return { ok: false, reason: '载荷缺少所属项目' }

  if (p.kind === 'media') {
    if (!p.media || typeof p.media !== 'object') return { ok: false, reason: '媒体片缺少内容' }
    if (!Array.isArray((p.media as MediaShard).blobs)) return { ok: false, reason: '媒体片缺少图片列表' }
    return { ok: true }
  }

  const b = p.bundle
  if (!b || typeof b !== 'object') return { ok: false, reason: '载荷缺少数据包' }
  if (!b.project || typeof b.project !== 'object') return { ok: false, reason: '数据包缺少项目信息' }
  for (const key of ['volumes', 'chapters', 'tableRows', 'cardRecords'] as const) {
    if (!Array.isArray((b as unknown as Record<string, unknown>)[key])) {
      return { ok: false, reason: `数据包缺少「${key}」` }
    }
  }
  return { ok: true }
}

/** 载荷字节数（与旧 UI 的 `JSON.stringify(bundle).length` 同口径，保持数字可比） */
export function payloadBytes(bundle: ProjectBundle): number {
  return JSON.stringify(bundle).length
}

/** v11 之前的老形态：元数据与 bundle 同一条。只用于兼容读取，绝不写入。 */
type LegacyBackupRecord = Omit<BackupMeta, 'bytes'> & { bytes?: number; bundle?: ProjectBundle }

/** 老记录补 bytes（未迁移的库里列表仍要显示体积）；已带 bytes 的原样返回 */
export function withBytes(rec: BackupMeta | LegacyBackupRecord): BackupMeta {
  const b = (rec as LegacyBackupRecord).bytes
  const bytes = typeof b === 'number' ? b : ((rec as LegacyBackupRecord).bundle ? payloadBytes((rec as LegacyBackupRecord).bundle!) : 0)
  // 剥掉 legacy 的 bundle —— 元数据出库就只该是元数据，防止调用方误用整包。
  // 🔴 但 frozen 的 note / fingerprint / stats 必须**原样带出** —— 这里若只挑老字段重建，
  //    定稿元信息会在列表里静默丢失（正是「重建对象」这类写法最容易踩的坑）。
  return {
    id: rec.id, projectId: rec.projectId, kind: rec.kind, label: rec.label, createdAt: rec.createdAt, bytes,
    ...(rec.note ? { note: rec.note } : {}),
    ...(rec.fingerprint ? { fingerprint: rec.fingerprint } : {}),
    ...(rec.stats ? { stats: rec.stats } : {}),
  }
}

/**
 * 孤儿**载荷**判定（纯函数，可单测）：磁盘上有文件、但列表里已没有任何备份引用它。
 *
 * 🔴 为什么会有孤儿：创建备份是「先写载荷、后写元数据」（见 createAutoBackup 的注释）。
 *    若两步之间被打断（断电、U 盘拔插、服务中断），载荷文件留下了而元数据没写进去
 *    ⇒ 列表里**没有任何痕迹**，却实打实占着磁盘，且没有任何入口能再找到它。
 *    删除路径已修正为先删载荷（见 deleteBackup），故孤儿只剩这一条来源。
 *
 * 🔴 3.1.3 起 `referencedIds` **不再只是 meta.id**：分片后一份备份可能引用
 *    `textPayloadId` 与共享的 `mediaPayloadId`（一个媒体片被多份备份共用）。
 *    只拿 meta.id 比对会把媒体片全部误判成孤儿 —— 那等于把别人的图片删了。
 *
 * @param payloadIds     磁盘上实际存在的载荷 id
 * @param referencedIds  所有备份引用到的载荷 id（meta.id + 各片 id）
 */
export function orphanPayloadIdsOf(payloadIds: string[], referencedIds: string[]): string[] {
  const known = new Set((referencedIds ?? []).map(String))
  return (payloadIds ?? []).map(String).filter(id => !known.has(id))
}

/** 一份备份元数据引用到的全部载荷 id（旧整包=自身 id；分片=文字片 + 可选媒体片） */
export function referencedPayloadIdsOf(meta: BackupMeta | LegacyBackupRecord): string[] {
  const shards = (meta as BackupMeta).shards
  return [
    String(meta.id),
    ...(shards?.textPayloadId ? [shards.textPayloadId] : []),
    ...(shards?.mediaPayloadId ? [shards.mediaPayloadId] : []),
  ]
}
