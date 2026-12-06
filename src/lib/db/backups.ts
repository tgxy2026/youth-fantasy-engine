// ============ 存储层 · 自动备份 ============
// 2026-09-19 结构优化 D2：自 db.ts 拆出。
// 🔴 备份是**本地专属**数据（不参与云盘同步），见 makeCloudStoreWrapper 的短路逻辑。
import type { Project } from '@/lib/types'
import { uid } from '@/lib/app/id'
import { ops } from '@/lib/db/core'
import type { StoreOps } from '@/lib/storage/storeOps'
import { exportProject, type ProjectBundle } from '@/lib/db/projects'
import { collectDocsForSafetyBackup, type KbBundleDoc } from '@/lib/search/knowledgeBase'
import { isDemoProjectName } from '@/lib/constants'
import { currentSidecarApi } from '@/lib/storage/sidecar'
import {
  splitBundle, mergeShards, applyMediaToBundle, mediaPayloadIdOf, mediaShardForPayload, composeBackupMedia,
  type MediaShard, type MediaLink,
} from '@/lib/backup/shards'
import { applyBundleToProject as applyBundleToProjectImpl } from './backupRestore'

/**
 * 写一份备份载荷，**严格**：没真正落盘就抛错。
 *
 * 🔴 3.2.2 · 审计 C1（P1）。背景见 `createAutoBackup` 里的长注释 ——
 *    一句话：载荷写失败还继续登记元数据 = 给作者一份"看起来能恢复"的假备份。
 *
 * 走 `putStrict`（外置层实现）；IDB / 内存后端没有这个能力，但它们的 `put` 本身就会抛，
 * 所以 `?? put` 不会放宽语义。
 */
async function putPayloadStrict(payload: BackupPayload, store: StoreOps = ops): Promise<void> {
  if (store.putStrict) { await store.putStrict('backupPayloads', payload); return }
  await store.put('backupPayloads', payload)
}

// ============ 自动备份（v1.3 备份策略加固） ============
// 每个项目一份独立「备份夹」（逻辑上按 projectId 归组），删除项目不掉备份；// 三类：'auto5min'（打开项目时每 5 分钟滚动，最多保留 MAX_AUTO_BACKUPS 份）、
//       'daily'（每天首次打开自动 1 份，最多保留 MAX_DAILY_BACKUPS 份）、
//       'manual'（用户手动「立即备份」，不设上限 —— 主动留档不该被系统删掉）。
// #012：每日备份此前不限量，写一年即 365 份全量快照，便携版（单 JSON 全量写盘）会持续膨胀。
export type BackupKind = 'auto5min' | 'daily' | 'manual' | 'frozen'

/**
 * 备份**元数据**（backups store 从 C2 起只存它）。
 *
 * 🔴 为什么拆（C2 · 2.4.2）：原先元数据与整包 bundle 同条记录 ⇒ 列个备份清单就要把每份备份
 * 全文读出来（UI 还得对每份 `JSON.stringify` 一次算体积）。拆开后列表零成本，
 * 只有「恢复」与「导出单份备份」才去读 `backupPayloads`。
 */
export interface BackupMeta {
  id: string
  projectId: string
  kind: BackupKind
  label: string
  createdAt: number
  /** 载荷字节数（UTF-8 近似，写入时算一次；列表直接读，不再 stringify） */
  bytes: number
  /**
   * 🔴 以下三个字段**只有「定稿版本」（kind='frozen'）会写**，其余 kind 恒为 undefined。
   *    加**可选字段不加迁移**（与 aiAssist / aiRuns 同口径）：旧数据没有即 undefined，读取侧判存在。
   */
  /** 作者给这一版写的备注（「投稿版：改完第 12 章的节奏」这类） */
  note?: string
  /** 冻结时的**作品级指纹**（`lib/bookVersion.ts` 的 `bookFingerprint`）—— 用于判断「这一版还是不是当前稿」 */
  fingerprint?: string
  /** 冻结时的完成检查摘要（章数 / 字数等；存下来即可离线回看，不必重算） */
  stats?: FrozenStats
  /**
   * 3.1.3 逻辑分片的引用（见 `BackupShardRefs`）。
   * ⚠️ 旧备份没有这个字段 ⇒ 读取侧一律按「整包」处理（`getBackupPayload` 里有兜底）。
   */
  shards?: BackupShardRefs
}

/** 冻结版本带出的完成检查摘要（与 `bookVersion.BookStats` 的展示子集对齐，刻意只存展示需要的） */
export interface FrozenStats {
  volumes: number
  chapters: number
  writtenChapters: number
  totalWords: number
}

/** 备份**载荷**（backupPayloads store）。3.1.3 起一份备份 = 文字片 + 媒体片（见下） */
export interface BackupPayload {
  id: string
  projectId: string
  /**
   * 3.1.3 逻辑分片：
   *   'text'  文字片（`bundle` 里**不含任何 dataURL**）
   *   'media' 媒体片（`media.blobs` + `media.links`，按内容去重）
   *   'full'  / 缺省：旧形态整包 —— **只用于兼容读取**，新代码不再写
   */
  kind?: 'full' | 'text' | 'media'
  bundle?: ProjectBundle
  media?: MediaShard
  /**
   * 3.1.3 · R01：文字片自带的**图片归属表**（`target → ref`）。
   *
   * 🔴 为什么非要存在文字片里：媒体片按"图片内容"复用（见 `mediaPayloadIdOf`），
   *    同一个媒体片会被几十份备份共用 —— 而"哪张图属于哪个人"是**每份快照各不相同**的，
   *    塞进共用的媒体片里就必然互相覆盖（交换两张立绘后第二次备份恢复出旧归属，已复现）。
   *    归属表只有几十字节，随文字片各存一份，图片本体继续共用 ⇒ 既正确又省空间。
   *
   * 旧备份没有这个字段 ⇒ 读取侧回退到 `media.links`（见 `getBackupPayload`）。
   */
  mediaLinks?: MediaLink[]
}

/**
 * 备份元数据里的分片引用（3.1.3）。
 *
 * 🔴 为什么媒体片要单独记 id：媒体片是**内容寻址、可复用**的 —— 图片没变时，
 *    连续 10 次备份指向同一个媒体片（这正是省空间的关键）。所以 `mediaPayloadId`
 *    不等于 `id`，删备份时也必须先确认「没有其他备份还在引用它」才能真的删。
 */
export interface BackupShardRefs {
  /** 文字片载荷 id（通常等于 meta.id） */
  textPayloadId: string
  /** 媒体片载荷 id；这份备份没有图片时缺省 */
  mediaPayloadId?: string
  /** 去重后的图片张数 */
  mediaCount?: number
  /** 图片字符数合计 */
  mediaChars?: number
  /** 文字片字符数（列表里显示"文字 / 图片"拆分用） */
  textChars?: number
}

/**
 * v11 之前的老形态：元数据与 bundle 同一条。
 * ⚠️ 只用于**兼容读取**，绝不写入 —— 数据迁移见 `db/migrations.ts` 的 migrateBackupPayloads。
 */
type LegacyBackupRecord = Omit<BackupMeta, 'bytes'> & { bytes?: number; bundle?: ProjectBundle }

/** 兼容别名：界面与旧代码里的 `BackupRecord` 现即元数据（不再含 bundle） */
export type BackupRecord = BackupMeta

import {
  backupLimit, planBackupRetention, verifyBackupPayload,
  payloadBytes, withBytes, orphanPayloadIdsOf, referencedPayloadIdsOf,
} from './backupPlan'
export {
  MAX_AUTO_BACKUPS, MAX_DAILY_BACKUPS, maxAutoBackups, maxDailyBackups,
  planBackupRetention, verifyBackupPayload, orphanPayloadIdsOf, referencedPayloadIdsOf,
} from './backupPlan'
export type { RetentionItem, PayloadVerdict } from './backupPlan'

/**
 * 创建一次全量自动备份。
 *
 * ⚠️ 2026-10-12 全量审计：原注释写「默认上限由调用方保证」与实现不符 —— 上限其实由**本函数末尾**
 *    的滚动淘汰执行（`backupLimit(kind)`，元数据与载荷一起删）；手动备份 limit=0 ⇒ 不淘汰。
 *
 * 🔴 2026-10-03 老大定案：**示范项目不参与任何备份行为**。
 *    拦截放在**这一层**（而不是各个调用点）是因为所有备份路径 —— 每日 / 5 分钟自动 / 手动 ——
 *    都从这里过，将来新增入口也不会漏。示范项目是「创建示范项目」一键生成的演示数据、随时能重建，
 *    为它每 5 分钟存一份全量纯属浪费磁盘（还会把备份列表塞满）。
 *    ⚠️ 复制示范项目出来的副本名字不同 ⇒ 按普通项目对待，会正常备份（这是对的）。
 * @returns 备份元信息；**示范项目返回 null**（什么也没写）。
 */
export async function createAutoBackup(projectId: string, kind: BackupKind, label?: string, opts?: { protectKnowledgeBase?: boolean; store?: StoreOps }): Promise<BackupMeta | null> {
  const store = opts?.store ?? ops
  const proj = await store.get<Project>('projects', projectId).catch((e) => {
    // 🔴 读失败**不能静默**（2026-10-12 全量审计 P2）：静默按「不是示范项目」继续，万一它
    //    正是示范项目，就会白写一份全量备份（还占掉一个淘汰名额）。口径同 kbInBackupOf。
    console.warn('[db] 判定是否示范项目时读项目失败，本次按普通项目备份：', e)
    return undefined
  })
  if (isDemoProjectName(proj?.name)) return null
  // 🔴 自动备份**不带**章节快照（2.4.0 · A3）：它是每 5 分钟一次的高频全量，
  //    快照随它走会把本地存储迅速撑大。要带走快照的是「手动导出备份」，那条路径走默认值。
  // 🔴 自动备份**也不带**参考资料（2.8.0 · #017）：同一条理由 —— 长文档单篇可达 40 万字，
  //    每 5 分钟重写一遍等于让数据文件持续膨胀。作者勾的「随包走」开关只作用于**手动导出**。
  const bundle = await exportProject(projectId, { includeSnapshots: false, includeKnowledgeBase: false }, store)
  if (opts?.protectKnowledgeBase) bundle.knowledgeBase = await collectDocsForSafetyBackup(projectId)
  /**
   * 3.1.3 逻辑分片（主人 2026-10-18 拍板）：
   *   文字片（`textBundle`，已剔除所有 dataURL）+ 媒体片（按内容去重）。
   *   🔴 为什么要分：一份备份原本是整包 —— 30 张立绘会被 60 份备份各复制一遍；
   *      分成两片之后，**图片没变就复用同一个媒体片**，60 份备份只占一份图。
   */
  const { shards, manifest } = splitBundle(bundle)
  /**
   * 🔴 文字片必须由**分片结果**合并而来（`shards` 里图片已被剥离），
   *    不能用 `applyMediaToBundle(bundle, 空媒体片)` —— 那只是"不写回图"，
   *    原 bundle 里已经剥掉？没有：它返回的仍是原 bundle，图一张没少（实测踩过）。
   */
  const textBundle: ProjectBundle = {
    // 先铺原 bundle（保住 app / version / exportedAt 这些"包封皮"字段），再用无图分片覆盖数据部分
    ...bundle,
    ...mergeShards({ ...shards, media: { blobs: [], links: [] } }),
  }
  const now = Date.now()
  const id = uid()
  const textBytes = payloadBytes(textBundle)
  // 媒体片 id = 项目 + 「图片 ref 集合」的哈希 ⇒ 内容相同即同一片（跨备份自动复用）
  // 🔴 刻意**不含** links：理由见 mediaPayloadIdOf 的 R01 注释。归属表走下面的 mediaLinks。
  const mediaId = manifest.mediaCount > 0
    ? mediaPayloadIdOf(projectId, shards.media.blobs.map(b => b.ref))
    : undefined
  const mediaLinks = shards.media.links
  const meta: BackupMeta = {
    id,
    projectId,
    kind,
    label: label ?? (kind === 'daily' ? `每日自动备份` : `自动备份`),
    createdAt: now,
    // bytes 仍表示「恢复这份备份所需的总体积」（含图片），不是实际新增占用 —— 界面另有拆分显示
    bytes: textBytes + manifest.mediaChars,
    shards: {
      textPayloadId: id,
      ...(mediaId
        ? { mediaPayloadId: mediaId, mediaCount: manifest.mediaCount, mediaChars: manifest.mediaChars }
        : {}),
      textChars: textBytes,
    },
  }
  // 先写载荷再写元数据：元数据是「列表看得见的东西」，载荷缺失时列表会立刻暴露（而不是留一份空壳）
  // 🔴 mediaLinks 随本次文字快照落盘 ⇒ 每份备份各记各的归属，改归属不会污染别的备份。
  // 🔴 3.2.2（审计 C1 · P1）：载荷写必须**严格**（`putStrict`）——失败就抛，下面一行不会执行。
  //    原先走 `put`：外置写失败只打一条告警然后正常返回，`await` 顺利过关 ⇒ 照样登记元数据
  //    ⇒ 列表里多出一份「没有载荷、可点恢复」的假备份，等作者真去恢复才提示"载荷缺失"。
  //    只加一个 await 或改注释都不解决问题：**登记方必须拿到可判断的成败**。
  await putPayloadStrict({
    id, projectId, kind: 'text', bundle: textBundle, mediaLinks,
  } satisfies BackupPayload, store)
  if (mediaId) {
    // 🔴 同一份图片集合已存在就**直接复用、不重写** —— 这是分片省空间的实际落点。
    //    复用判定只看 id（由内容哈希得出），不比对内容：同 id 即同图集。
    // 🔴 写进去的媒体片**不带** links（mediaShardForPayload）—— 共用片里存归属表就是 R01 的病根。
    const existing = await store.get<BackupPayload>('backupPayloads', mediaId)
    if (!existing) {
      await putPayloadStrict({
        id: mediaId, projectId, kind: 'media', media: mediaShardForPayload(shards.media.blobs),
      } satisfies BackupPayload, store)
    }
  }
  await store.put('backups', meta)
  if (opts?.protectKnowledgeBase) {
    const verified = await getBackupPayload(id, store)
    if (!verified || JSON.stringify(verified.knowledgeBase) !== JSON.stringify(bundle.knowledgeBase)) {
      throw new Error('覆盖前参考资料备份回读不一致，已停止覆盖。')
    }
  }
  // 滚动淘汰：超过该类型上限则删除最早的（元数据与载荷一起删，避免留下孤儿载荷）。手动备份（limit=0）不淘汰。
  // 🔴 3.6.2 · W3：淘汰规则改走 `planBackupRetention` 纯函数。
  //    原先是就地截断 —— 规则藏在三行里、无法单测，且正确性依赖"恰好已排序"这一隐含前提。
  //    ⚠️ 别把它改回就地截断：`tests/backupRetention.test.ts` 有一条源码闸盯着这里。
  const limit = backupLimit(kind)
  if (limit > 0) {
    const candidates = (await store.getAll<BackupMeta>('backups'))
      .filter(b => b.projectId === projectId && b.kind === kind)
    for (const dropId of planBackupRetention(candidates, limit)) {
      await deleteBackup(dropId, store)
    }
  }
  return meta
}

/** 列出某项目的全部备份元数据（按时间倒序）—— **不读载荷** */
export async function listBackups(projectId: string, store: StoreOps = ops): Promise<BackupMeta[]> {
  const all = await store.getAll<BackupMeta | LegacyBackupRecord>('backups')
  return all
    .filter(b => b.projectId === projectId)
    .map(withBytes)
    .sort((a, b) => b.createdAt - a.createdAt)
}

// ============ 作品版本冻结（3.0 · W3-1 · §10.3 #7）============
//
// 「定稿快照」不新建表 —— 它就是一份 kind='frozen' 的备份：复用 applyBundleToProject（恢复）、
// buildBackupFile（外置导出）、deleteBackup（双表删除）。这正是 §10.3 #7「与既有备份/导出共用
// StoreOps 数据契约」的字面要求；自建一套 300 行的 id 重映射恢复逻辑纯属重复劳动。

/** 冻结一版的输入（纯数据，不含 bundle） */
export interface FrozenVersionInput {
  /** 版本名（作者可改；留空则按时间自动命名） */
  name: string
  /** 备注（可空） */
  note?: string
  /** 冻结时的作品级指纹（`bookVersion.bookFingerprint`） */
  fingerprint: string
  /** 完成检查摘要 */
  stats: FrozenStats
}

/**
 * 冻结一个作品版本（定稿快照）。
 *
 * 🔴 与 `createAutoBackup` 的三点不同：
 *   ① **带章节快照**（自动备份为省体积刻意不带）—— 定稿要能连历史版本一起还原；
 *   ② **不拦截示范项目** —— 自动备份拦截是因为「高频全量。」；冻结是作者主动动作，该允许；
 *   ③ **永不淘汰**（`backupLimit('frozen')` = 0）—— 作者主动留档不该被系统删掉。
 * 参考资料仍按作者的 `kbInBackup` 开关走（`exportProject` 默认值，不越权打包大文件）。
 */
export async function createFrozenVersion(projectId: string, input: FrozenVersionInput): Promise<BackupMeta> {
  const bundle = await exportProject(projectId)
  const now = Date.now()
  const id = uid()
  const name = input.name.trim()
  const note = input.note?.trim()
  const meta: BackupMeta = {
    id,
    projectId,
    kind: 'frozen',
    label: name || `定稿 ${new Date(now).toLocaleString('zh-CN')}`,
    createdAt: now,
    bytes: payloadBytes(bundle),
    fingerprint: input.fingerprint,
    stats: input.stats,
    ...(note ? { note } : {}),
  }
  // 先写载荷再写元数据（同 createAutoBackup：列表能立刻暴露载荷缺失，而不是留一份空壳）
  // 🔴 同样必须严格（3.2.2 · C1）：冻结版是作者主动留的档，写失败却登记成"已冻结"最伤人。
  await putPayloadStrict({ id, projectId, bundle } satisfies BackupPayload)
  await ops.put('backups', meta)
  return meta
}

/** 列出某项目的全部定稿版本（按时间倒序）—— **不读载荷** */
export async function listFrozenVersions(projectId: string): Promise<BackupMeta[]> {
  const all = await ops.getAll<BackupMeta | LegacyBackupRecord>('backups')
  return all
    .filter(b => b.projectId === projectId && b.kind === 'frozen')
    .map(withBytes)
    .sort((a, b) => b.createdAt - a.createdAt)
}

/**
 * 读取某份备份的载荷（恢复 / 导出单份备份时才调用）。找不到返回 undefined。
 *
 * 3.1.3：这份函数是**唯一的读取入口** —— 文字片 + 媒体片在这里拼回完整 bundle，
 * 于是 `restoreBackup` / `buildBackupFile` / 备份文件解析全都不用改（旧整包也照样能读）。
 */
export async function getBackupPayload(id: string, store: StoreOps = ops): Promise<ProjectBundle | undefined> {
  const meta = await store.get<BackupMeta>('backups', id)
  const refs = meta?.shards
  const textId = refs?.textPayloadId ?? id
  const p = await store.get<BackupPayload>('backupPayloads', textId)
  if (!p) {
    // 兼容：尚未迁移的老库里，bundle 仍躺在 backups 记录里
    const legacy = await store.get<LegacyBackupRecord>('backups', id)
    return legacy?.bundle
  }
  // 旧形态整包（kind 缺省或 'full'）
  if (p.kind !== 'text') return p.bundle
  if (!p.bundle) return undefined
  if (!refs?.mediaPayloadId) return p.bundle
  const mediaRec = await store.get<BackupPayload>('backupPayloads', refs.mediaPayloadId)
  // 媒体片丢了：**文字照常恢复**（图片缺省）—— 这比"整份备份都恢复不了"对作者更有用
  if (!mediaRec?.media) return p.bundle
  // 🔴 归属表优先取本份快照自带的；旧备份回退到媒体片 links（理由见 composeBackupMedia）
  return applyMediaToBundle(p.bundle, composeBackupMedia(mediaRec.media as MediaShard, p.mediaLinks))
}

/**
 * 媒体片的引用检查：没有别的备份还在用它，才可以删。
 * 低频操作（只在删备份 / 清理孤儿时跑），直接扫一遍元数据即可。
 */
async function gcMediaPayload(mediaId: string, store: StoreOps = ops): Promise<void> {
  try {
    const metas = await store.getAll<BackupMeta>('backups')
    if (metas.some(m => m.shards?.mediaPayloadId === mediaId)) return
    await store.del('backupPayloads', mediaId)
  } catch (e) {
    // 清理失败不致命：只留下一个无人引用的媒体片，下次清理会再扫到
    console.warn('[db] 清理媒体片失败（不影响本次删除）：', e)
  }
}


/**
 * 删除一份备份：**元数据与载荷一起删**（只删一边就是孤儿载荷，白占空间）。
 *
 * 🔴 顺序必须是**先载荷、后元数据**（2026-10-11 反转，原为元数据在前）：
 *    创建时是「先载荷、后元数据」（见 createAutoBackup 的注释：元数据是看得见的东西，
 *    载荷缺失会在列表里立刻暴露）。删除应当与之**对称地反过来** —— 若中途被打断：
 *      · 先删载荷 ⇒ 元数据还在 ⇒ 列表里躺着一条「恢复不了」的备份，**看得见**，作者能处理；
 *      · 先删元数据（旧写法）⇒ 载荷文件留在磁盘上、列表里却**没有任何痕迹**
 *        ⇒ 静默占着空间，且没有任何入口能再找到它（真正的孤儿）。
 *    在载荷还是整库 JSON 里的一行时，这个差别无足轻重；挪成独立文件后就成了磁盘垃圾。
 */
export async function deleteBackup(id: string, store: StoreOps = ops) {
  const meta = await store.get<BackupMeta>('backups', id)
  const textId = meta?.shards?.textPayloadId ?? id
  const mediaId = meta?.shards?.mediaPayloadId
  await store.del('backupPayloads', textId)
  await store.del('backups', id)
  // 3.1.3：媒体片可能被其他备份共用 ⇒ 删完元数据后再确认一次"确实没人引用了"才删
  if (mediaId) await gcMediaPayload(mediaId, store)
  // 3.8.4 · P0：自动淘汰与手动删备份也会释放清单；防抖触发 CAS 悬空块清理，避免块长期滞留磁盘。
  if (store === ops) scheduleUnusedChunkSweep()
}

/** 孤儿备份：备份记录存在但其项目已被删除（删除项目时按约定保留备份，导致此类记录积累） */
export async function listOrphanBackups(): Promise<BackupMeta[]> {
  const [all, projs] = await Promise.all([ops.getAll<BackupMeta | LegacyBackupRecord>('backups'), ops.getAll<{ id: string }>('projects')])
  const pids = new Set(projs.map(p => p.id))
  return all.filter(b => !pids.has(b.projectId)).map(withBytes).sort((a, b) => b.createdAt - a.createdAt)
}

/** 删除全部孤儿备份，返回删除条数 */
export async function deleteOrphanBackups(): Promise<number> {
  const orphans = await listOrphanBackups()
  for (const o of orphans) await deleteBackup(o.id)
  return orphans.length
}

/**
 * 列出孤儿载荷 id（磁盘有、列表无）。
 * 🔴 只**列出**不删除：这些文件可能是作者手动放进去的、也可能是迁移中断的残留，
 *    删错了不可逆 —— 交给作者在界面上确认后再清（与「清理孤儿备份」同一条交互口径）。
 */
export async function listOrphanPayloadIds(): Promise<string[]> {
  const api = currentSidecarApi()
  if (!api) return [] // 无外置通道（纯浏览器 dev / 尚未接入）⇒ 不存在孤儿一说
  const [ids, metas] = await Promise.all([
    api.listIds('backupPayloads').catch(() => [] as string[]),
    ops.getAll<BackupMeta | LegacyBackupRecord>('backups').catch(() => [] as BackupMeta[]),
  ])
  return orphanPayloadIdsOf(ids, metas.flatMap(m => referencedPayloadIdsOf(m)))
}

/** 删除全部孤儿载荷，返回删除条数 */
export async function deleteOrphanPayloads(): Promise<number> {
  const ids = await listOrphanPayloadIds()
  for (const id of ids) await ops.del('backupPayloads', id)
  // 3.8.0 · S3：清单删完，那些只被它们引用的数据块就成了悬空块 —— 走两阶段回收
  await sweepUnusedChunks()
  return ids.length
}

let unusedSweepTimer: ReturnType<typeof setTimeout> | null = null

function scheduleUnusedChunkSweep(): void {
  if (unusedSweepTimer) clearTimeout(unusedSweepTimer)
  unusedSweepTimer = setTimeout(() => {
    unusedSweepTimer = null
    void sweepUnusedChunks().catch(() => {})
  }, 1500)
  ;(unusedSweepTimer as { unref?: () => void }).unref?.()
}

/**
 * 回收不再被任何备份引用的内容块（S3 · 两阶段）。
 *
 * 🔴 为什么必须两阶段：第一阶段（plan）只盘点、不删；第二阶段（run）会**重新标记一次**再删，
 *    这样「盘点之后刚落盘的新备份」不会因为拿了旧清单而被误删。
 * 🔴 宽限期（默认 24h）挡住的是「块刚写完、清单还没落盘」这段真正危险的窗口 ——
 *    少了它，并发下就是不可逆丢稿。
 */
export async function sweepUnusedChunks(opts?: { graceMs?: number }): Promise<{
  supported: boolean
  deleted: number
  freed: number
  skipped: number
}> {
  const api = currentSidecarApi()
  if (!api?.gcPlan || !api.gcRun) return { supported: false, deleted: 0, freed: 0, skipped: 0 }
  const plan = await api.gcPlan(opts).catch(() => null)
  if (!plan?.ok || !plan.releasable?.length) return { supported: true, deleted: 0, freed: 0, skipped: 0 }
  const run = await api.gcRun(plan.releasable, opts).catch(() => null)
  if (!run?.ok) return { supported: true, deleted: 0, freed: 0, skipped: 0 }
  return { supported: true, deleted: run.deleted, freed: run.freed, skipped: run.skipped }
}

export interface RestoreOptions {
  /** 是否跳过预备份（仅在调用方已经自行完成可靠预备份时使用，如 projectPullApply） */
  skipPreBackup?: boolean
  /** 显式预备份说明标签 */
  preBackupLabel?: string
  /** 跳过内部备份时，由调用者提供已回读的资料安全备份。 */
  expectedKnowledgeBase?: KbBundleDoc[]
  /** 预备份和覆盖范围读取完成后、首次覆盖写入前检查调用方状态。 */
  beforeApply?: (context: { preBackupId?: string }) => void | Promise<void>
  /** 恢复独立参考资料时检查调用方上下文；失效时停止后续副作用。 */
  assertDuringApply?: () => void
}

export interface RestoreOutcome {
  ok: boolean
  targetProjectId: string
  preBackupId?: string
  preBackupLabel?: string
  restoredVolumes: number
  restoredChapters: number
  knowledgeBase?: {
    attempted: boolean
    ok: boolean
    count?: number
    error?: string
  }
}

/**
 * 将一份项目数据包「覆盖写回」到目标项目（恢复历史版本用）。
 * 保留目标项目 id，但用备份包的内容替换其全部数据（卷/章/表/卡/表单/统计/设置），
 * 并将书名、封面、类型、简介同步为备份当时的快照。
 * 🔴 3.3.5 · D2：还原前强制执行自动「预备份」，杜绝破坏性覆盖；返回结构化结果。
 */
export async function restoreBackup(id: string, opts?: RestoreOptions, ownerStore?: StoreOps): Promise<RestoreOutcome> {
  const store = ownerStore ?? ops
  const rec = await store.get<BackupMeta>('backups', id)
  if (!rec) throw new Error('备份不存在')
  /**
   * 🔴 3.6.2 · W3：**任何写入之前**先验载荷结构。
   *
   * 为什么不能等到 `applyBundleToProject` 里自然炸：那条路径是"先写新、再删旧"，
   * 结构不完整时它会写出一批残缺记录，才在 `bundle.volumes.length` 之类的地方抛错 ——
   * 此时原数据已被大量新记录覆盖，用户看到的是"恢复失败，但书也乱了"。
   * 验在前面的代价只是一次 get，收益是失败时**原数据一个字节都没动**。
   *
   * ⚠️ 老库兼容：v11 之前载荷与元数据同条，`backupPayloads` 里没有记录 —— 此时 `raw` 为
   *    undefined，跳过这项校验（结构由 `getBackupPayload` 的 legacy 分支兜底）。
   */
  const textId = rec.shards?.textPayloadId ?? id
  const raw = await store.get<BackupPayload>('backupPayloads', textId)
  if (raw) {
    const verdict = verifyBackupPayload(raw)
    if (!verdict.ok) {
      throw new Error(`这份备份的结构不完整（${verdict.reason}），已停止恢复；你原有的数据没有被改动`)
    }
  }
  const bundle = await getBackupPayload(id, store)
  // 元数据还在、载荷没了（被外部清理过 / 写到一半断电）：必须明确报错，不能"恢复成功"却什么都没恢复
  if (!bundle) throw new Error('这份备份的数据已经找不到了（元数据仍在，载荷缺失），无法恢复')
  return await applyBundleToProject(rec.projectId, bundle, opts, store)
}

// ============ 备份外置（C2 · 2.4.2）============
//
// 目的：自动备份只活在软件自己的数据文件里（本机、单点）。把某一份备份**导成磁盘上的独立文件**，
// 就能丢进云盘 / 移动硬盘，换机或数据文件损坏时还有一条独立退路。
// ⚠️ 与「迁移包」的分工：迁移包导的是**当前项目**（用于换机搬运）；备份文件导的是**某一份历史备份**。

/** 备份外置文件的格式标记（解析时据此识别，避免把迁移包当备份文件吃进来） */
const BACKUP_FILE_KIND = 'yfe-backup'
export const BACKUP_FILE_VERSION = 1

export interface BackupFile {
  kind: typeof BACKUP_FILE_KIND
  version: number
  exportedAt: number
  meta: Omit<BackupMeta, 'bytes'>
  bundle: ProjectBundle
}

/** 把某份备份打包成外置文件的内容（含元数据 + 载荷）。备份或载荷缺失时返回 null。 */
export async function buildBackupFile(id: string): Promise<{ filename: string; content: string } | null> {
  const rec = await ops.get<BackupMeta>('backups', id)
  const bundle = await getBackupPayload(id)
  if (!rec || !bundle) return null
  const file: BackupFile = {
    kind: BACKUP_FILE_KIND,
    version: BACKUP_FILE_VERSION,
    exportedAt: Date.now(),
    meta: { id: rec.id, projectId: rec.projectId, kind: rec.kind, label: rec.label, createdAt: rec.createdAt },
    bundle,
  }
  const stamp = new Date(rec.createdAt).toISOString().slice(0, 19).replace(/[:T]/g, '-')
  const name = bundle.project?.name ?? '未命名'
  return { filename: `青春幻想引擎-备份-${name}-${stamp}.json`, content: JSON.stringify(file, null, 2) }
}

/** 解析外置备份文件；格式不符（如迁移包）抛出可读错误。 */
export function parseBackupFile(text: string): BackupFile {
  const parsed = JSON.parse(text) as Partial<BackupFile> & { project?: unknown }
  if (parsed?.kind !== BACKUP_FILE_KIND || !parsed.bundle?.project) {
    throw new Error('这不是备份文件（可能选到了迁移包 —— 迁移包请用「导入迁移包」）')
  }
  return parsed as BackupFile
}

/** 把外置备份文件里的数据包覆盖写回**当前项目**（file 恢复入口用；区别于导入迁移包=新建项目） */
export async function restoreBundleToProject(projectId: string, bundle: ProjectBundle, opts?: RestoreOptions): Promise<RestoreOutcome> {
  return await applyBundleToProject(projectId, bundle, opts)
}

async function applyBundleToProject(targetPid: string, bundle: ProjectBundle, opts?: RestoreOptions, store: StoreOps = ops): Promise<RestoreOutcome> {
  // 🔴 依赖注入而不是反向 import backups：恢复模块需要「建预备份 / 删 / 读载荷」，
  //    而本文件又要调用恢复模块；直接互相 import 会成环（tests/importCycles 会报红）。
  return await applyBundleToProjectImpl(targetPid, bundle, opts, store, {
    createAutoBackup, deleteBackup, getBackupPayload,
  })
}
