// 桌面（Electron 安装版）存储引擎：单个 JSON 保存在 userData（经 window.electronStore IPC 读写）。
// PortableData / kind='portable-data' 是写入用户数据文件的字面量，勿改名（会破坏老文件识别）。
// 其余职责已拆至 desktopBridges / desktopAppIcon / desktopWindow / desktopNet / desktopUpdate /
// desktopDataFile / desktopWriteError / desktopSidecar / desktopIndex；此处 re-export 维持既有导入路径。
import type { StoreOps, PortableData } from '@/lib/storage/storeOps'
import { invalidateStorageContext } from '@/lib/storage/contextEpoch'
import { describeDataFileReject, describeFileVersionProblem, normalizePortableData, PORTABLE_FILE_VERSION } from '@/lib/storage/storeOps'
import { withSidecar, migrateSidecar, collectSidecarForExport, registerSidecarApi, type SidecarExportIssue } from '@/lib/storage/sidecar'
import { SAVE_DEBOUNCE_MS } from '@/lib/constants'
import { markDeleted, clearDeleted, resetTombs } from '@/lib/sync/syncTombstone'
// 导出数据文件前剥敏感 meta（AI 密钥 / 检索密钥）—— 叶子模块，不会与 sync 层成环
import { stripLocalTaskStores, stripSensitiveMeta } from '@/lib/storage/sensitiveMeta'
import { recordError } from '@/lib/app/errorLog'
import { desktopIpcApi } from './desktopIpc'
import { decideDataFileLoad } from './desktopDataFile'
import { writeFailureText } from './desktopWriteError'
import { DESKTOP_SIDECAR, sidecarProxy } from './desktopSidecar'
import { DESKTOP_KEY_PATHS } from '@/lib/storage/schemaRegistry'
// 3.8.0 · S2：分域存储（脏域追踪 → 增量 WAL → 空闲 Checkpoint）
import { createV3Glue } from '@/lib/storage/v3Glue'
import { desktopV3Endpoint } from '@/lib/storage/v3Endpoint'
// 3.8.0 · S4-2：可重建本地索引分页 / FTS5 通道
import { createDesktopIndexOps } from '@/lib/app/desktopIndex'

// 3.8.0 拆分收尾：既有 import 路径保持不变（类型 / 图标 / 全屏 / 网络 / 更新 / 读文件判定 / 外置通道）
export type {
  ElectronStoreAPI, ElectronNetAPI, ElectronWindowAPI, ElectronUpdateAPI, ElectronAppIconAPI,
  NetFetchResult, UpdateDownloadProgress, UpdateDownloadResult, AppIconPreset, AppIconResult,
} from './desktopBridges'
export {
  HAS_APP_ICON_BRIDGE, appIconSupported, listAppIconPresets, currentAppIcon, applyAppIcon, resetAppIcon,
} from './desktopAppIcon'
export { HAS_WINDOW_BRIDGE, toggleFullscreen, installFullscreenShortcuts } from './desktopWindow'
export { HAS_NET_BRIDGE, netFetch, openExternalUrl, setNetProxy } from './desktopNet'
export {
  HAS_UPDATE_BRIDGE, verifyManifestSignature, downloadInstallerPackage, cancelInstallerDownload, launchInstallerPackage,
  revealInstallerFile, quitAppForInstall, onUpdateDownloadProgress,
} from './desktopUpdate'
export { decideDataFileLoad } from './desktopDataFile'
export type { DataFileLoadResult, DataFileOutcome } from './desktopDataFile'
export { explainWriteError } from './desktopWriteError'
export { DESKTOP_SIDECAR, setDesktopSidecarApi, resetDesktopSidecarApi } from './desktopSidecar'

/** 是否为桌面（Electron 安装）版本：由 preload 是否注入 electronStore 决定 */
export const DESKTOP: boolean =
  typeof window !== 'undefined' && typeof window.electronStore === 'object' && window.electronStore !== null

function api() {
  return desktopIpcApi()
}

// 主键映射真源在 shared/storeSchema.json（桌面端视图不含 vecRows/kbDocs/kbBodies）；导出供 db/core.ts 云镜像使用。
export const KEY_PATHS: Record<string, string> = DESKTOP_KEY_PATHS

export interface DesktopState {
  connected: boolean
  fileName: string
  dirty: boolean
  saving: boolean
  lastSavedAt: number
  lastError: string
  dataPath: string
  /** 数据文件是否已改到自定义位置（区别于默认的 userData 目录） */
  isCustomPath: boolean
  /** 🔴 写盘已锁定：数据文件读取失败/损坏/为空，为免覆盖真实数据而暂停写入 */
  writeLocked: boolean
  /** 锁定的原因（给作者看的原话，界面据此常驻提示） */
  writeLockReason: string
  /** 🔴 数据已被另一处更新：本窗口已暂停保存，需导出留档后重新打开 */
  saveConflict: boolean
}

let data: PortableData = { app: 'youth-fantasy-engine', kind: 'portable-data', fileVersion: 1, savedAt: 0, stores: {} }
let inited = false
let saveTimer: ReturnType<typeof setTimeout> | null = null
let saving = false
let dirty = false
/** 写入序号：await 期间若用户继续修改（writeSeq 递增），写完后不清空 dirty 而续排下一次。 */
let writeSeq = 0
let savedSeq = 0
let lastSavedAt = 0
let lastError = ''
let dataFilePath = ''
let isCustomPath = false
/** 写盘锁定：数据文件读取失败/损坏时置位，锁期间拒绝一切落盘以防空库覆盖真实文件。 */
let writeLocked = false
/** 锁定的原因（界面常驻提示用） */
let writeLockReason = ''
/**
 * 🔴 3.8.2：写入冲突（另一窗口/另一台设备已更新同一数据目录）。
 * 冲突后 runtime 会冻结写入，本窗口必须引导「导出留档 → 重新打开」，不能继续假装保存。
 */
let saveConflict = false
const CONFLICT_TEXT = '数据已在另一处更新（可能同时开了另一个窗口，或另一台设备在写同一目录）：为避免覆盖，本窗口已暂停保存。请点右侧「导出全部数据」留档，再重新打开本页。'
/**
 * 分域存储胶水（3.8.0 · S2）。`active()` 为真表示本次数据来自 `data-v3`：
 * 日常写盘只追加 WAL，整库 JSON 不再参与写入。未启用 = 老库整文件模式（行为与 3.8.0 一致）。
 */
/**
 * 「下一次落盘必须是整库替换」标记。
 * 🔴 导入数据文件 / 换数据目录之后必须置位：这两个动作替换的是**全部数据**，
 *   增量 WAL 表达不了「把不存在的记录也删掉」，只发几个 op 会让旧分片原样留在磁盘上。
 */
let v3FullReplace = false

const v3 = createV3Glue({
  endpoint: desktopV3Endpoint(),
  rowsOf: (store) => Object.values((data.stores[store] ?? {}) as Record<string, Record<string, unknown>>),
  onError: (msg) => { lastError = msg; emit() },
})

const listeners = new Set<() => void>()

/** 订阅状态变化（保存完成 / 出错），返回取消订阅函数 */
export function subscribeDesktop(fn: () => void): () => void {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}

function emit() { listeners.forEach(fn => fn()) }

export function getDesktopState(): DesktopState {
  return {
    connected: inited, fileName: '本地数据文件', dirty, saving,
    lastSavedAt, lastError, dataPath: dataFilePath, isCustomPath,
    writeLocked, writeLockReason, saveConflict,
  }
}

/**
 * 解锁并继续用当前（空/残缺）数据写盘。
 *
 * 🔴 **破坏性操作**：解锁后下一次落盘会用内存里的数据覆盖磁盘上的原文件。
 * 界面必须先把这个后果说清楚、并让作者二次确认，才可以调用它。
 */
export function unlockDesktopWrite(): void {
  writeLocked = false
  writeLockReason = ''
  lastError = ''
  emit()
}

/** 等待本地数据文件就绪（避免云恢复在 initDesktopStore 完成前以空快照短路墓碑闸）。 */
const readyGate = (() => {
  let resolve!: () => void
  const p = new Promise<void>(r => { resolve = r })
  return { p, resolve }
})()
/** 等待本地数据文件加载完成；返回 false 表示超时（不等于就绪，调用方应自行放弃危险动作）。 */
export function desktopStoreReady(timeoutMs = 10000): Promise<boolean> {
  if (!DESKTOP || inited) return Promise.resolve(true)
  return Promise.race([
    readyGate.p.then(() => true),
    new Promise<boolean>(r => { setTimeout(() => r(false), timeoutMs) }),
  ])
}

/** 启动时读取本地数据文件（首次使用不存在视作空库）；读取失败或损坏时必须锁定写盘。 */
export async function initDesktopStore(): Promise<void> {
  if (!DESKTOP || inited) return
  const lock = (why: string, msg: string) => {
    writeLocked = true
    writeLockReason = why
    lastError = msg
  }
  let loaded = false
  try {
    const r = await api().load()
    dataFilePath = r.path
    try {
      isCustomPath = (await api().isCustomPath()) === true
    } catch {
      isCustomPath = false
    }
    // 🔴 判定收进纯函数 `decideDataFileLoad`（3.0 · W3-3 · §11.1 L4）：六条分支（读失败 /
    //    首次使用 / 空文件 / 非本软件格式 / JSON 损坏 / 正常）逐条可测，这里只施加副作用。
    //    三条经验教训（missing 未知的处置 / 解析成功≠本软件文件 / 读不出来一律锁）见该函数注释。
    const outcome = decideDataFileLoad(r)
    if (outcome.kind === 'lock') {
      lock(outcome.reason, outcome.error)
    } else if (outcome.kind === 'ready') {
      data = outcome.data
      lastSavedAt = data.savedAt || Date.now()
      loaded = true
      saveConflict = false
      // 🔴 只有主进程真的把数据摊成了 data-v3 才启用增量写盘；否则保持整库 JSON 老路径
      if (r.v3 === true) v3.start(typeof r.revision === 'string' ? r.revision : null)
    }
    // outcome.kind === 'empty'（首次使用，文件还不存在）：空库启动属正常，可以写
  } catch (e) {
    lock(
      '读取数据文件时发生异常',
      `读取数据文件异常：${e instanceof Error ? e.message : String(e)}。为免覆盖原文件，已暂停写入。`,
    )
  } finally {
    inited = true
    readyGate.resolve() // 放行所有「等数据文件就绪」的启动逻辑（见 desktopStoreReady）
    emit()
  }
  // 老库迁移须在 inited = true 之后，否则 flushDesktop 会因 !inited 直接跳过
  if (loaded && !writeLocked) await migrateDesktopSidecar()
}

/**
 * 把主 JSON 里残留的外置数据迁到独立文件（老库升级，**幂等**）。
 *
 * 🔴 锁写盘期间**绝不迁**：那时内存里是空库/残缺数据，迁出去的是空壳，
 *    而老的主 JSON 随后会被覆盖 —— 那就是真丢稿，比不迁移糟得多。
 */
export async function migrateDesktopSidecar(): Promise<void> {
  if (writeLocked) return
  try {
    const r = await migrateSidecar(
      data,
      desktopStore,
      DESKTOP_SIDECAR,
      async () => {
        data.fileVersion = PORTABLE_FILE_VERSION
        return flushDesktop()
      },
      (store, list) => {
        if (!v3.active()) return
        const kp = KEY_PATHS[store] ?? 'id'
        for (const row of list) {
          const k = String((row as Record<string, unknown> | null | undefined)?.[kp] ?? '')
          if (k) v3.noteDel(store, k, row)
        }
      },
    )
    const total = Object.values(r.moved).reduce((a, b) => a + b, 0)
    if (total > 0) {
      if (r.ok && v3.active()) await v3.checkpointNow()
      console.log(`[desktop] 已把 ${total} 条大块数据迁出为独立文件：`, r.moved)
    }
    if (r.failed.length) lastError = `部分大块数据迁移失败（下次启动会重试）：${r.failed.join('；')}`
  } catch (e) {
    lastError = '大块数据迁移失败：' + (e instanceof Error ? e.message : String(e))
  }
}

/** 数据变更后安排一次防抖写盘（SAVE_DEBOUNCE_MS 内的连续修改合并为一次写入） */
function scheduleSave() {
  writeSeq++
  dirty = true
  if (saveTimer != null) clearTimeout(saveTimer)
  saveTimer = setTimeout(() => { saveTimer = null; void flushDesktop() }, SAVE_DEBOUNCE_MS)
  emit()
}

/** 立即写盘（手动保存 / 导入后调用） */
export async function flushDesktop(): Promise<boolean> {
  if (!inited || saving) return false
  if (writeLocked) return false // 🔴 锁定期绝不落盘（见 writeLocked 说明）
  saving = true
  // 写盘开始时的版本号：await 期间若又发生修改（writeSeq 递增），成功后不能清 dirty
  const seqAtStart = writeSeq
  emit()
  try {
    if (v3.active() && !v3FullReplace) {
      // 🔴 只写本批 op（几十字节）：整库 stringify 已彻底退出日常写盘路径
      const r = await v3.flush()
      if (!r.ok) {
        if (r.conflict) { saveConflict = true; lastError = CONFLICT_TEXT }
        else lastError = writeFailureText(r.error)
        return false
      }
      saveConflict = false
      savedSeq = seqAtStart
      dirty = writeSeq !== savedSeq
      lastSavedAt = Date.now()
      lastError = ''
      v3.scheduleCheckpoint()
      return true
    }
    data.savedAt = Date.now()
    const r = await api().save(JSON.stringify(data))
    if (!r.ok) {
      lastError = writeFailureText(r.error)
      return false
    }
    saveConflict = false
    if (v3FullReplace) {
      // 整库替换完成：旧 runtime 的版本与脏分片都属于上一份数据
      v3FullReplace = false
      v3.reset()
      v3.start(typeof r.revision === 'string' ? r.revision : null)
    }
    savedSeq = seqAtStart
    dirty = writeSeq !== savedSeq
    lastSavedAt = Date.now()
    lastError = ''
    return true
  } finally {
    saving = false
    emit()
    if (dirty) scheduleSave()
  }
}

/** 解读同步写盘的三态返回值（ok / ok:false / undefined）；undefined 视作失败以防静默丢 dirty。 */
export function interpretSaveSyncResult(
  r: { ok: boolean; error: string | null } | undefined,
): { ok: boolean; error?: string } {
  if (!r) return { ok: false, error: 'IPC 未返回值' }
  if (r.ok === false) return { ok: false, error: r.error ?? '未知错误' }
  return { ok: true }
}

/** 窗口关闭前同步写盘（beforeunload 中调用，阻塞式保证写入完成） */
export function flushDesktopSync(): boolean {
  if (!DESKTOP || !inited || (!dirty && !saving)) return true
  if (writeLocked) return true // 🔴 锁定期绝不落盘（锁由作者显式解除，不应把窗口困死）
  if (v3.active()) {
    // 🔴 关窗只同步刷 WAL（毫秒级）：这是「关窗 Flush ≤ 50ms」的实现方式
    const r = v3.flushSync()
    if (!r.ok) {
      if (r.conflict) { saveConflict = true; lastError = CONFLICT_TEXT }
      else lastError = writeFailureText(r.error)
      emit()
      return false
    }
    saveConflict = false
    savedSeq = writeSeq
    dirty = writeSeq !== savedSeq
    return true
  }
  data.savedAt = Date.now()
  try {
    // 🔴 判定走 interpretSaveSyncResult（三态都算清）—— 失败时**必须保留 dirty**，
    //    否则关窗前的最后一次编辑就没了。
    const verdict = interpretSaveSyncResult(api().saveSync(JSON.stringify(data)))
    if (!verdict.ok) {
      /**
       * 🔴 失败分支必须是 `return`（保留 dirty，供下次启动补救），不能继续往下清 dirty。
       * 文案里带可操作说明（只读/无权限/磁盘满）—— 原先只把 EPERM 原样抛给作者，看不懂。
       */
      lastError = writeFailureText(verdict.error)
      emit() // 🔴 窗口随后就关了，不广播的话这次失败谁都看不到
      return false
    }
    savedSeq = writeSeq
    dirty = writeSeq !== savedSeq
    return true
  } catch (e) {
    // 🔴 同样保留 dirty；但必须落一条痕 —— 关窗路径上的失败若完全静默，
    //    作者只会得到「我最后那几段到底存没存」的永久疑问。
    lastError = '关窗前写盘失败：' + (e instanceof Error ? e.message : String(e))
    recordError('window', e) // kind 只有 render / window / unhandled；关窗路径归 window
    emit()
    return false
  }
}

/** 打开安全副本目录（3.8.2：导入/整库替换前自动生成的救援文件所在处） */
export async function openSafetyDir(): Promise<{ ok: boolean; error?: string }> {
  if (!DESKTOP) return { ok: false, error: '仅桌面版支持打开安全副本目录' }
  try {
    const r = await api().openSafetyDir?.()
    if (!r) return { ok: false, error: '当前版本不支持该操作' }
    return r.ok ? { ok: true } : { ok: false, error: r.error ?? '打开失败' }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
}

/**
 * 导出全部数据为便携版数据文件（保存到 U 盘等任意位置，便携版可直接打开使用）。
 *
 * 🔴 2026-10-13：导出的副本**不含** AI 密钥 / 检索密钥（`strippedSecrets` 是剥掉的键名，
 *    供 UI 如实告知）。换机导入后需要重填一次模型配置 —— 这是刻意的安全取舍。
 */
export async function exportDesktopData(): Promise<{
  ok: boolean
  path?: string
  cancelled?: boolean
  error?: string
  /** 被剥掉的敏感 meta 键名（空数组 = 本机没有需要剥的） */
  strippedSecrets?: string[]
  /**
   * 读不出来、因此**没被带进导出包**的外置数据（3.2.2 · 审计 C1）。
   * 有值就说明这次是「部分导出」—— 界面不许再写"完整副本"。
   */
  missingSidecar?: SidecarExportIssue[]
}> {
  if (!DESKTOP || !inited) return { ok: false, error: '当前版本不支持导出数据文件（仅桌面版可用）' }
  // 🔴 锁写盘期间内存里是空库/残缺数据 —— 导出会造出一个**看起来正常**的空备份，
  //    用户拿它当保险反而把真数据的位置占了（提示语说好了「原文件不会被改动」）。
  if (writeLocked) {
    const msg = '数据文件读取失败期间不导出（内存里是空库/残缺数据）：请先按顶部红条提示备份原文件，或解除锁定后再导出'
    lastError = msg
    emit()
    return { ok: false, error: msg }
  }
  // 内联外置数据且不改内存中的 data.savedAt（导出是纯读操作）
  const collected = await collectSidecarForExport(desktopStore, DESKTOP_SIDECAR)
  const inline = collected.data
  // 导出前剥除敏感 meta（AI/检索密钥，返回新对象不动内存 data）
  const { stores, removed } = stripSensitiveMeta({ ...data.stores, ...inline })
  const snapshot = { ...data, savedAt: Date.now(), stores: stripLocalTaskStores(stores) }
  try {
    const p = await api().exportFile(JSON.stringify(snapshot))
    // 🔴 2026-10-07 六维审计 P2：取消与失败**必须分开返回** —— 混成一个 null 会让
    //    「用户点了取消」和「真的出错了」在界面上长得一模一样（口径与 exportPdfDocument 对齐）。
    if (!p) return { ok: false, cancelled: true }
    // 回传完整性（missingSidecar 非空时 UI 须提示「部分导出」）
    return {
      ok: true, path: p, strippedSecrets: removed,
      ...(collected.complete ? {} : { missingSidecar: collected.issues }),
    }
  } catch (e) {
    const msg = '导出失败：' + (e instanceof Error ? e.message : String(e))
    lastError = msg
    emit()
    return { ok: false, error: msg }
  }
}

/**
 * 把一段 HTML 存成 PDF（**桌面版专属**；便携版是单文件 HTML、跑在浏览器里，没有主进程调不了）。
 *
 * 失败与取消**必须分开返回**：取消是正常操作，失败要说清原因 ——
 * 混成一个 null 会让「用户点了取消」和「真的出错了」在界面上长得一模一样。
 */
export async function exportPdfDocument(
  html: string, defaultName: string,
): Promise<{ ok: boolean; path?: string; cancelled?: boolean; error?: string }> {
  if (!DESKTOP || !window.electronStore?.exportPdf) {
    return { ok: false, error: '当前版本不支持直接存 PDF（仅桌面版可用）' }
  }
  try {
    const p = await window.electronStore.exportPdf(html, defaultName)
    if (!p) return { ok: false, cancelled: true }
    return { ok: true, path: p }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
}

/** 从便携版数据文件导入：校验并替换本机全部数据。成功后应刷新页面重新加载 */
export async function importDesktopData(): Promise<{ ok: boolean; cancelled?: boolean; error?: string }> {
  if (!DESKTOP || !inited) return { ok: false, error: '桌面存储未就绪' }
  // 🔴 3.8.2：冲突态下内存这份可能基于旧版本，拿它去替换/迁移会把旧内容写进新地方
  if (saveConflict) return { ok: false, error: '当前存在写入冲突：请先导出留档并重新打开本页，再执行导入' }
  let text: string | null = null
  try {
    text = await api().importFile()
  } catch (e) {
    return { ok: false, error: '读取所选文件失败：' + (e instanceof Error ? e.message : String(e)) }
  }
  if (text == null) return { ok: false, cancelled: true }
  if (!text.trim()) return { ok: false, error: '所选文件是空文件' }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return { ok: false, error: '数据文件已损坏（JSON 解析失败）' }
  }
  const o = parsed as PortableData
  if (o.app !== 'youth-fantasy-engine' || o.kind !== 'portable-data') {
    // OPT-011：拿错文件时给指路（单本书备份 ⇒ 去项目中心导入），别只甩一句格式不对
    const guide = describeDataFileReject(parsed)
    return { ok: false, error: guide ?? '这不是有效的青春幻想引擎数据文件（请选择本软件导出的 .json 数据文件）' }
  }
  // 🔴 格式版本闸必须在 `data = ...` 之前（理由同便携版：替换后再拒绝就晚了）
  const versionProblem = describeFileVersionProblem(parsed)
  if (versionProblem) return { ok: false, error: `${versionProblem}；已取消导入，本机数据未改动。` }
  const imported = normalizePortableData(parsed)
  // 🔴 3.8.2：空库不是「一份可用的备份」—— 导入它会把本机全部分片清空（replaceAll force），
  //    且在旧逻辑里还会留下空索引，让之后所有保存被静默丢弃。这里直接拒绝。
  if (!Object.keys(imported.stores || {}).length) {
    return { ok: false, error: '所选数据文件是空库（没有任何项目与设定），已取消导入，本机数据未改动。' }
  }
  // 🔴 3.8.2 深查：老库模式（v3 未接管）没有 replaceAll 的自动快照，必须在替换前单独留一份；
  //    v3 模式由引擎在 replaceAll 里写 safety 副本，失败会中止替换。
  if (!v3.active()) {
    try {
      const snap = await api().safetySnapshot?.()
      if (snap && !snap.ok) {
        return { ok: false, error: `导入前安全副本创建失败，已取消导入：${snap.error ?? '未知错误'}` }
      }
    } catch (e) {
      return { ok: false, error: `导入前安全副本创建失败，已取消导入：${e instanceof Error ? e.message : String(e)}` }
    }
  }
  data = { ...imported, stores: stripLocalTaskStores(imported.stores) }
  invalidateStorageContext()
  dirty = true
  // 导入 = 整库替换：下一次落盘必须重写全部分片
  if (v3.active()) v3FullReplace = true
  // 🔴 导入一个**校验通过**的数据文件正是「锁写盘」的恢复手段：锁着 flushDesktop 直接返回 false，
  //    导入的数据根本落不了盘（用户只会看到「写入本地数据失败」，莫名其妙）。
  //    用户是拿合法文件主动覆盖，这份数据就是他要的 —— 显式解锁。
  if (writeLocked) unlockDesktopWrite()
  // 🔴 导入 = 用这份文件**替换**本机全部数据 ⇒ 旧的删除记忆必须一并作废：
  //    否则「导入前删过、而这份文件里恰好又有同 id 的记录」会被旧墓碑挡住 —— 记录明明导进来了，
  //    却永远复活不了（删得掉、进不来的死记录）。与 `syncCore` 换云端时的 resetTombs 同口径。
  resetTombs()
  // 导入的文件里外置数据是**内联**的 ⇒ 拆开落盘（与老库升级同一条路径，幂等）
  await migrateDesktopSidecar()
  const ok = await flushDesktop()
  return ok ? { ok: true } : { ok: false, error: lastError || '写入本地数据失败' }
}

/** 在资源管理器中显示本地数据文件（手动备份用） */
export async function revealDesktopDataFile(): Promise<void> {
  if (DESKTOP) await api().revealDataFile()
}

/**
 * 本机数据文件的完整路径（拿不到返回 null）。
 * 用于「别把云盘同步目录选成数据文件所在目录」这类互斥校验：
 * 明文库（含 apiKey）与加密 .yfe 混在一个目录，会被网盘客户端一起传上去，两边还会互相覆盖。
 */
export async function getDesktopDataFilePath(): Promise<string | null> {
  if (!DESKTOP) return null
  try {
    const p = await api().dataPath()
    return typeof p === 'string' && p ? p : null
  } catch {
    return null
  }
}

/** 选择数据文件的新存放位置（返回完整文件路径，取消返回 null） */
export async function chooseDesktopDataDir(): Promise<string | null> {
  if (!DESKTOP) return null
  try {
    return await api().chooseDataDir()
  } catch {
    return null
  }
}

/**
 * 把数据文件迁到新位置并立即生效。
 *
 * 目标已存在数据文件时「改用那份」（adopted=true）——这正是第二台设备的标准用法：
 * 把位置指到同一个云盘目录，直接接管另一台设备同步过来的数据，而不是覆盖它。
 *
 * 调用方在成功后应重新加载应用（location.reload()）让新路径生效。
 */
export async function relocateDesktopDataFile(
  target: string,
): Promise<{ ok: boolean; path: string; adopted: boolean; copied: number; error?: string }> {
  if (!DESKTOP || !inited) return { ok: false, path: '', adopted: false, copied: 0, error: '桌面存储未就绪' }
  if (saveConflict) return { ok: false, path: '', adopted: false, copied: 0, error: '当前存在写入冲突：请先导出留档并重新打开本页，再更改数据位置' }
  // 🔴 锁定期换位置＝把「空库/残缺数据」写成新位置的一份有效文件（原文件虽保留，
  //    但用户会以为数据搬过去了）。要换就先按顶部红条显式解除锁定。
  if (writeLocked) {
    return { ok: false, path: '', adopted: false, copied: 0, error: '数据文件读取失败期间不能更换存放位置：请先按顶部红条处理原文件，或解除锁定后再试' }
  }
  await flushDesktop() // 先把内存数据落盘，避免带着未保存改动换位置
  data.savedAt = Date.now()
  const r = await api().setDataPath(target, JSON.stringify(data))
  if (!r.ok) return { ok: false, path: '', adopted: false, copied: 0, error: r.error ?? '未知错误' }
  dataFilePath = r.path
  isCustomPath = true
  invalidateStorageContext()
  // 新位置的清单版本与内存里的不同：重建运行时，避免下一次写盘拿旧 revision 撞冲突
  // 🔴 3.8.2：目标可能是「还没有 v3 的空库」—— 这时必须关掉运行时走整库路径，
  //    否则 appendOps 会撞上 "data-v3 尚未初始化"，每次保存都报错。
  if (r.v3 === true && typeof r.revision === 'string') {
    if (v3.active()) v3.reset()
    v3.start(r.revision)
  } else {
    if (v3.active()) v3.dispose()
    v3FullReplace = false
  }
  return { ok: true, path: r.path, adopted: r.adopted, copied: r.copied ?? 0 }
}

/** 恢复默认存放位置（userData 目录）。原位置的数据文件不会被删除。 */
export async function resetDesktopDataPath(): Promise<{ ok: boolean; path: string; adopted: boolean; copied: number; error?: string }> {
  if (!DESKTOP || !inited) return { ok: false, path: '', adopted: false, copied: 0, error: '桌面存储未就绪' }
  if (saveConflict) return { ok: false, path: '', adopted: false, copied: 0, error: '当前存在写入冲突：请先导出留档并重新打开本页，再恢复默认位置' }
  // 同 relocateDesktopDataFile：锁定期不落盘
  if (writeLocked) {
    return { ok: false, path: '', adopted: false, copied: 0, error: '数据文件读取失败期间不能恢复默认位置：请先按顶部红条处理原文件，或解除锁定后再试' }
  }
  await flushDesktop()
  data.savedAt = Date.now()
  const r = await api().resetDataPath(JSON.stringify(data))
  if (!r.ok) return { ok: false, path: '', adopted: false, copied: 0, error: r.error ?? '未知错误' }
  dataFilePath = r.path
  isCustomPath = false
  invalidateStorageContext()
  if (r.v3 === true && typeof r.revision === 'string') {
    if (v3.active()) v3.reset()
    v3.start(r.revision)
  } else {
    if (v3.active()) v3.dispose()
    v3FullReplace = false
  }
  return { ok: true, path: r.path, adopted: r.adopted, copied: r.copied ?? 0 }
}

/** 原生的（未外置）桌面存储原语实现（内存数据 + 防抖写回本地数据文件） */
const baseDesktopStore: StoreOps = {
  async getAll<T>(store: string): Promise<T[]> {
    return Object.values((data.stores[store] ?? {}) as Record<string, T>)
  },
  async get<T>(store: string, key: string): Promise<T | undefined> {
    return (data.stores[store] ?? {})[key] as T | undefined
  },
  async put(store: string, value: unknown): Promise<void> {
    if (writeLocked) return
    const kp = KEY_PATHS[store] ?? 'id'
    const key = String((value as Record<string, unknown>)[kp])
    const st = data.stores[store] ?? (data.stores[store] = {})
    st[key] = value
    v3.notePut(store, key, value)
    // 🔴 写回同 key → 清墓碑（允许「删掉之后又重建」）
    clearDeleted(store, [key])
    scheduleSave()
  },
  async del(store: string, key: string): Promise<void> {
    if (writeLocked) return
    const st = data.stores[store]
    const had = !!st && key in st
    const prev = had && st ? st[key] : undefined
    if (had && st) delete st[key]
    // 删除也要进 WAL：否则 WAL 回放会把这条记录又「带回来」
    v3.noteDel(store, key, prev)
    // 无论本地此刻是否有该记录，非 meta 一律记墓碑，防关闭同步或闩锁期删除在合并时复活
    if (store !== 'meta') { markDeleted(store, [key]); scheduleSave() }
    else if (had) scheduleSave()
  },
  async getAllByIndex<T>(store: string, indexName: string, value: unknown): Promise<T[]> {
    const all = Object.values((data.stores[store] ?? {}) as Record<string, Record<string, unknown>>)
    return all.filter(r => r[indexName] === value) as T[]
  },
  async bulkPut(store: string, values: unknown[]): Promise<void> {
    if (writeLocked || !values.length) return
    const kp = KEY_PATHS[store] ?? 'id'
    for (const v of values) {
      const key = String((v as Record<string, unknown>)[kp])
      const st = data.stores[store] ?? (data.stores[store] = {})
      st[key] = v
      v3.notePut(store, key, v)
    }
    clearDeleted(store, values.map((v) => String((v as Record<string, unknown>)[kp])))
    scheduleSave()
  },
  async bulkDel(store: string, keys: (string | number)[]): Promise<void> {
    if (writeLocked || !keys.length) return
    const st = data.stores[store]
    let changed = false
    if (st) {
      for (const k of keys) {
        if (k in st) {
          v3.noteDel(store, String(k), st[k])
          delete st[k]
          changed = true
        }
      }
    }
    // 🔴 同 `del`：墓碑不以「本地真删到了东西」为前提 ——
    //    云端闩锁期批量删「只在云端的记录」同样要留痕，否则整批删除被静默吞掉。
    if (store !== 'meta') { markDeleted(store, keys); scheduleSave() }
    else if (changed) scheduleSave()
  },
  ...createDesktopIndexOps({
    isV3Active: () => v3.active(),
    flushPending: async () => { if (v3.active() && !v3FullReplace) await v3.flush() },
  }),
}

/**
 * 桌面版 StoreOps = 原生后端 + 外置路由（backupPayloads 走独立文件）。
 * 🔴 外置写失败要**看得见**：静默失败会让「备份列表在、恢复时说载荷缺失」，
 *    作者无从判断是没存还是丢了 ⇒ 接到 lastError，与写盘失败同一条反馈通道。
 */
export const desktopStore: StoreOps = withSidecar(
  baseDesktopStore,
  sidecarProxy,
  DESKTOP_SIDECAR,
  (msg) => { lastError = msg; emit() },
)
// 登记通道：业务层要「列外置 id」做孤儿对账（与便携版互斥，故共用一个槽位无冲突）。
// 🔴 同样必须**只在桌面模式下登记**（见 fileBackend 同款注释：无条件登记会被后加载者顶掉）。
if (DESKTOP) registerSidecarApi(sidecarProxy)

/** 当前桌面安装的只读桥路径；旧版或非桌面环境返回空。 */
export async function agentBridgeScriptPath(): Promise<string> {
  if (!DESKTOP || !window.electronStore?.bridgeScriptPath) return ''
  try { return await window.electronStore.bridgeScriptPath() } catch { return '' }
}

/** 返回桌面当前实际数据文件路径；读取失败时不冒充成功。 */
export async function agentBridgeDataPath(): Promise<string> {
  if (!DESKTOP || !window.electronStore?.dataPath) return ''
  try { return await window.electronStore.dataPath() } catch { return '' }
}
