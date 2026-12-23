// 云端同步核心（传输层无关）：加密 / rev 合并 / 空推防护 / 三路合并 / 状态机。
// 唯一使用方是 desktopCloudSync（File 传输，云盘文件同步）；网页版服务器同步已下线。
// 加密：载荷用内置密钥派生加密（rev 明文做版本守卫）；安全上下文走 Web Crypto AES-GCM，否则降级 XOR 混淆。
import type { StoreOps } from '@/lib/storage/storeOps'
import {
  type SyncTransport,
  type RawSyncResponse,
} from '@/lib/sync/syncTransport'
import { SAVE_DEBOUNCE_MS } from '@/lib/constants'
import { todayKey } from '@/lib/app/date'
import { clearDeleted, resetTombs } from '@/lib/sync/syncTombstone'
// 三路合并规则已外抽到叶子模块 syncMerge（可单独验证）；运行时依赖经 mergeCtx 注入，避免 import 环。
import { mergeCaches, mergeLiveAndDiskLocal, sameStores, snapshotOf, type MergeContext } from '@/lib/sync/syncMerge'
import {
  buildBaseHashes,
  buildStoresFingerprint,
  clearBaseState,
  loadBaseState,
  saveBaseState,
  type BaseHashes,
} from '@/lib/sync/syncBaseStore'

// 对象库清单/主键/本地专属判据真源在 shared/storeSchema.json（经 schemaRegistry 派生），此处 re-export。
// revisionPayloads / taskHeads / taskUnits 虽为本地专属，仍登记在 SYNC_STORES 里作对账依据。
import { SYNC_STORES, KEY_FIELD, LOCAL_ONLY_STORES, isLocalOnlyStore } from '@/lib/storage/schemaRegistry'
export { SYNC_STORES, KEY_FIELD, LOCAL_ONLY_STORES, isLocalOnlyStore }

import {
  CloudAuthError, RateLimitError, totalRecords, liveStores, takeCloudBackup,
  type SyncStores, type SyncStatus, type SyncConflictInfo,
  type CloudBackup, type CloudBackupMeta, type SyncPayload, type CloudStoreInstance,
} from '@/lib/sync/syncPayload'
export { EXCLUDED_META_KEYS, CONFLICT_KEY_PREFIX, totalRecords, isExcludedMetaKey, CloudAuthError } from '@/lib/sync/syncPayload'
export type {
  SyncRow, SyncStores, SyncStatus, SyncConflictInfo, CloudBackup, CloudBackupMeta, CloudStoreInstance,
} from '@/lib/sync/syncPayload'
import { createSyncCodec } from '@/lib/sync/syncCodec'
import { createSyncCacheStore } from '@/lib/sync/syncCacheStore'
import { seedSyncFromLocal } from '@/lib/sync/syncSeed'


// #005 冲突处理器：两端都改过同一条记录时，把云端那版交给上层另存副本
let conflictHandler: ((info: SyncConflictInfo) => void) | null = null
export function onSyncConflict(h: (info: SyncConflictInfo) => void) {
  conflictHandler = h
}

/**
 * 「从云端备份恢复」成功后的镜像钩子（由 db/core.ts 注册，避免反向 import 成环）。
 * 云模式下本机数据文件是冻结快照；恢复后若不镜像，reload 时三路合并会按「本地优先」静默撤销恢复。
 */
let cloudRestoreHandler: ((cache: SyncStores) => void | Promise<void>) | null = null

/** 注册「恢复成功后」的镜像钩子（由 `db/core.ts` 调用一次） */
export function onCloudRestored(h: (cache: SyncStores) => void | Promise<void>) {
  cloudRestoreHandler = h
}

/**
 * 「推不出去」时的兜底处理器：收到当前内存 cache，由上层负责落盘。
 * 见 createCloudStore().onFallback 与 flushNow() 的 blocked 分支。
 */
let fallbackHandler: ((cache: SyncStores) => void) | null = null

// ============ 三路合并规则（已外抽到 syncMerge.ts，可单独验证）============
// 运行时依赖在此构造一次：主键表 / 本地专属判据是常量；冲突回调用闭包**延迟读取**当前 conflictHandler
// （onSyncConflict 可重新赋值，不能捕获旧值）。合并算法本身见 syncMerge.mergeCaches，行为逐字不变。
const mergeCtx: MergeContext = {
  keyField: KEY_FIELD,
  isLocalOnly: isLocalOnlyStore,
  onConflict: (info) => conflictHandler?.(info),
}

// ============ 云端 StoreOps 实例工厂（传输层无关）============
const MAX_CONFLICT_RETRY = 5
const STATUS_EVENT = 'yfe:sync-status'
const DATA_UPDATED_EVENT = 'yfe:sync-data-updated'
/**
 * 嵌入 `.yfe` 的云端每日备份 `__cloudBackup` 体积上限（JSON 字符数）。
 * 超过此阈值时跳过内嵌第二份全量副本，避免大库翻倍后经 AES-GCM base64 膨胀突破传输/云盘上限（electron/remoteSync.cjs MAX_BYTES = 64MB）。
 * 本机自动备份（backups/backupPayloads）不受影响。
 */
export const CLOUD_BACKUP_MAX_JSON_CHARS = 12 * 1024 * 1024

export function createCloudStore(initialTransport: SyncTransport): CloudStoreInstance {
  let code = ''
  let codec = createSyncCodec(code)
  let cache: SyncStores = {}
  let rev = 0
  let remoteVersion: string | undefined
  let pushTimer: ReturnType<typeof setTimeout> | null = null
  let pushMaxWaitTimer: ReturnType<typeof setTimeout> | null = null
  let pushing = false
  let pendingPush = false
  /** 已排队的推送链：保证任意两次推送**串行**执行（见 pushNow 的说明） */
  let pushChain: Promise<unknown> = Promise.resolve()
  let initPromise: Promise<void> | null = null
  let transport: SyncTransport = initialTransport
  let baseSlotKey = ''

  let authFailed = false
  let transientUnavailable = false
  /** 目录代际号：每次 configure() 递增，丢弃换目录期间旧在途 push 的回写以防新目录基线虚高。 */
  let epoch = 0
  let rateLimitedUntil = 0
  let syncStatus: SyncStatus = 'idle'
  let lastSyncedAt = 0
  let lastPushedFingerprint = ''

  let cloudBackup: CloudBackup | null = null
  let baseCache: SyncStores = {}
  let persistedBaseHashes: BaseHashes | undefined
  /** 本次会话是否已完成首次 cache 初始化（区别「启动瞬间空 cache」与「运行中含未镜像编辑的在线 cache」） */
  let hasLiveCache = false
  /** 「读本地库快照」的注入回调，见 CloudStoreInstance.onLocalSnapshot */
  let localSnapshotProvider: (() => Promise<SyncStores>) | null = null
  /** 「成功同步后镜像回本机数据文件」的注入回调（由 db/core.ts 注册，节流执行；立即同步可传 immediate） */
  let syncedMirrorHandler: ((cache: SyncStores, opts?: { immediate?: boolean }) => void) | null = null

  const activeMergeCtx = (): MergeContext => ({
    ...mergeCtx,
    baseHashes: persistedBaseHashes,
  })

  /**
   * 三路合并「本地那一份」的唯一来源：
   *   · 启动瞬间内存 cache 尚未初始化（`!hasLiveCache`）→ 读磁盘本机库，以免短路墓碑闸；
   *   · 瞬断恢复（`hasLiveCache && includeDisk`）→ 合并在线 `cache` 与磁盘离线改动，防静默回滚；
   *   · 正常运行时 `backgroundPull` / `409 冲突重试` → 直接用在线 `cache`（冻结磁盘文件不含新编辑）。
   * 返回 null 表示回调读取失败（本机状态未知），调用方必须中止合并而非退回空 cache。
   */
  async function localForMerge(opts: { includeDisk?: boolean } = {}): Promise<SyncStores | null> {
    if (hasLiveCache && !opts.includeDisk) return cache
    if (!localSnapshotProvider) return cache
    try {
      const disk = await localSnapshotProvider()
      if (hasLiveCache && opts.includeDisk) {
        return mergeLiveAndDiskLocal(baseCache, disk, cache, mergeCtx)
      }
      return disk
    } catch {
      return null
    }
  }

  /**
   * 认领新基线（推送或拉取合并成功后调用），并持久化轻量哈希以消灭跨重启假冲突。
   * 墓碑不在这里维护 —— 它记录的是「删除事件」，由 store.put / store.del 各自维护。
   */
  function adoptBaseline(opts: { markSynced?: boolean; mirrorLocal?: boolean; syncedFingerprint?: string } = {}) {
    baseCache = snapshotOf(cache)
    const live = liveStores(cache)
    persistedBaseHashes = buildBaseHashes(live, KEY_FIELD)
    if (opts.syncedFingerprint !== undefined) {
      lastPushedFingerprint = opts.syncedFingerprint
    }
    if (opts.markSynced) {
      lastSyncedAt = Date.now()
    }
    if (baseSlotKey && Object.keys(persistedBaseHashes).length > 0) {
      saveBaseState(baseSlotKey, {
        rev,
        remoteVersion,
        lastSyncedAt,
        hashes: persistedBaseHashes,
      })
    }
    if (opts.mirrorLocal && syncedMirrorHandler) {
      try { syncedMirrorHandler(snapshotOf(cache)) } catch { /* 镜像失败不影响同步主流程 */ }
    }
  }

  function clearPushTimers() {
    if (pushTimer) { clearTimeout(pushTimer); pushTimer = null }
    if (pushMaxWaitTimer) { clearTimeout(pushMaxWaitTimer); pushMaxWaitTimer = null }
  }

  function setStatus(s: SyncStatus) {
    if (syncStatus === s) return
    syncStatus = s
    if (typeof window !== 'undefined') {
      try {
        window.dispatchEvent(new CustomEvent(STATUS_EVENT, { detail: s }))
      } catch { /* 忽略事件派发失败 */ }
    }
  }

  function emitDataUpdated(source: 'init' | 'pull') {
    if (typeof window !== 'undefined') {
      try {
        window.dispatchEvent(new CustomEvent(DATA_UPDATED_EVENT, { detail: { source } }))
      } catch { /* 忽略事件派发失败 */ }
    }
  }

  async function ensureInit() {
    if (!initPromise) {
      initPromise = (async () => {
        try {
          const resp: RawSyncResponse = await transport.pull()
          const r = resp.status
          if (r === 401) {
            authFailed = true
            setStatus('auth-failed')
            cache = {}
            rev = 0
            remoteVersion = undefined
            return
          }
          if (r === 429) {
            const sec = 600
            rateLimitedUntil = Date.now() + sec * 1000
            setStatus('rate-limited')
            return
          }
          if (r === 200) {
            // 本机状态未知（localForMerge 返回 null）必须在推进 rev 之前中止，并置不可用/清 initPromise，
            // 防止 initPromise 永久停在「空 cache、rev=0、看似已初始化」的危险状态
            let localSnapPre: SyncStores | null = null
            if (resp.enc) {
              localSnapPre = await localForMerge({ includeDisk: true })
              if (localSnapPre === null) {
                transientUnavailable = true
                setStatus('error')
                initPromise = null
                return
              }
            }
            let nextCache: SyncStores
            let nextBackup = cloudBackup
            let syncedFp = ''
            let remoteUpdated = false
            if (resp.enc) {
              const serverCache = await codec.decryptObj(resp.enc)
              nextBackup = takeCloudBackup(serverCache) ?? nextBackup
              // 走三路合并（复用上面取过的本机快照）而非直接替换，防止本地已删记录复活或覆盖未同步改动
              nextCache = mergeCaches(baseCache, serverCache, localSnapPre ?? cache, activeMergeCtx())
              // 4.0.4：若合并结果与云端完全一致，记录已同步指纹，防止随后 syncNow()/flushNow() 无意义把数据再推回云端
              const drifted = !sameStores(nextCache, serverCache, KEY_FIELD)
              syncedFp = drifted ? '' : buildStoresFingerprint(liveStores(nextCache), KEY_FIELD)
              remoteUpdated = !sameStores(localSnapPre ?? {}, nextCache, KEY_FIELD)
            } else if (totalRecords(liveStores(baseCache)) > 0) {
              // 200 + 空载荷且本机基线非空只可能是云端文件异常/截断；按失败处理，绝不清空 cache/baseCache
              throw new Error('sync pull returned empty payload while local baseline is non-empty')
            } else {
              nextCache = {}
            }
            // 解密与合并都成功后才提交 rev / remoteVersion / cache，避免失败时污染基线元数据
            rev = Number(resp.rev) || 0
            remoteVersion = resp.version
            cloudBackup = nextBackup
            cache = nextCache
            hasLiveCache = true
            authFailed = false
            transientUnavailable = false
            // 自愈成功需复位 'ok'（backgroundPull 仅在远端有更新时才置 ok）
            setStatus('ok')
            adoptBaseline({ markSynced: !!resp.enc, mirrorLocal: !!resp.enc && totalRecords(liveStores(nextCache)) > 0, syncedFingerprint: syncedFp })
            if (remoteUpdated) emitDataUpdated('init')
            return
          }
          if (r === 0) throw new Error('sync pull network error')
          throw new Error('sync pull failed ' + r)
        } catch {
          transientUnavailable = true
          setStatus('offline')
          initPromise = null
          // 拉取失败不清空 cache：保留旧 cache 以免 fallbackHandler 拿到空快照（红线：绝不空推覆盖云端）
          return
        }
      })()
    }
    return initPromise
  }

  /** 闩锁自愈：清除记忆化的 init 重拉一次，成功即解除 transientUnavailable；失败时保持原闩锁状态。 */
  async function tryRecoverFromTransient(): Promise<boolean> {
    if (!transientUnavailable) return !authFailed
    if (authFailed) return false
    initPromise = null
    try {
      await ensureInit()
    } catch {
      /* ensureInit 自身会吞异常并置 offline，这里只关心最终状态 */
    }
    return !transientUnavailable && !authFailed
  }

  /** 拉取当前快照（init 之后）。码无效时抛 CloudAuthError，而非返回空快照。 */
  async function pullSnapshot(): Promise<{ rev: number; stores: SyncStores }> {
    await ensureInit()
    if (authFailed) throw new CloudAuthError()
    // 失败必须抛错而非返回空快照，否则调用方会误判「云端为空库」并静默关闭同步
    if (transientUnavailable) throw new Error('云端暂不可用（网盘未就绪 / 同步目录被占用）')
    return { rev, stores: cache }
  }

  /** 云端每日备份元信息（用于 UI 展示「最近一份备份日期」）。无则返回 null。 */
  function getCloudBackupMeta(): CloudBackupMeta | null {
    return cloudBackup ? { day: cloudBackup.day, ts: cloudBackup.ts } : null
  }

  /** 从云端每日备份恢复：回滚到该检查点并重新上传同步。 */
  async function restoreFromCloudBackup(): Promise<boolean> {
    if (!cloudBackup) return false
    const restored = liveStores(cloudBackup.data)
    // #027：备份为空时拒绝回滚——否则会把空备份当最新状态推上去，反而清空整库。
    if (totalRecords(restored) === 0) return false
    cache = restored
    // 直接赋值绕过了 put/bulkPut，需显式清墓碑，防恢复出的记录在下次三路合并里被误删
    for (const [store, rows] of Object.entries(restored)) {
      const kf = KEY_FIELD[store] ?? 'id'
      clearDeleted(store, rows.map(r => r?.[kf]))
    }
    adoptBaseline()
    lastPushedFingerprint = '' // 强制推送回滚后的快照
    // pushNow 在 409 无载荷时抛错、重试耗尽时返回 {conflict:true}；两者对恢复均视为失败（false）
    let r: { conflict?: boolean } | null = null
    try {
      r = await pushNow(() => rev, { force: true })
    } catch {
      setStatus('error')
      return false
    }
    if (r?.conflict) {
      setStatus('error')
      return false
    }
    // 镜像回本机数据文件，防止 reload 后三路合并按「本地优先」静默撤销恢复
    await cloudRestoreHandler?.(restored)
    return true
  }

  /** 用本地数据播种（仅当远端为空时调用）。 */
  async function seedFromLocal(getAll: (store: string) => Promise<unknown[]>) {
    await seedSyncFromLocal({
      getAll,
      setCache: (next) => { cache = next; hasLiveCache = true },
      pushNow: (baseRev) => pushNow(baseRev),
      setStatus,
    })
  }
  /** 轮询发现远端更新时拉取并三路合并；返回 false 时 transport 不推进已见 rev，下轮继续重试。 */
  async function backgroundPull(): Promise<boolean> {
    if (!code || authFailed) return true
    // 🔴 闩锁期要**真的尝试**一次拉取 —— 这是唯一的自愈入口（详见 tryRecoverFromTransient）。
    //    以前这里直接 return，导致标志一旦置位就再没有人能把它清掉。
    if (transientUnavailable && !(await tryRecoverFromTransient())) return false
    try {
      const resp: RawSyncResponse = await transport.pull()
      if (resp.status !== 200) return false // 网络 / 鉴权类失败 ⇒ 下轮重试
      const remoteRev = resp.rev ?? 0
      const remoteVersionChanged = resp.version !== remoteVersion
      if (remoteRev < rev || (remoteRev === rev && !remoteVersionChanged)) return true // 确认无新变更
      if (resp.enc) {
        const serverCache = await codec.decryptObj(resp.enc)
        cloudBackup = takeCloudBackup(serverCache) ?? cloudBackup
        // 🔴 L2 收口：本地那一份必须走 `localForMerge` —— 首次 ensureInit 之前内存 cache 是空的，
        //    只看它会判 `localHasContent=false`、把墓碑闸短路（幽灵项目链路）。
        //    本机状态未知（null）⇒ 中止本次拉取且**不推进 rev**，留给下次轮询重试。
        const local = await localForMerge()
        if (local === null) return false
        const prevCache = snapshotOf(cache)
        cache = mergeCaches(baseCache, serverCache, local, activeMergeCtx())
        hasLiveCache = true
        rev = remoteRev
        remoteVersion = resp.version
        // 必须先判 drifted 再 adoptBaseline，否则本地被保住的改动会被误吞为「未改」
        const drifted = !sameStores(cache, serverCache, KEY_FIELD)
        const serverFp = drifted ? '' : buildStoresFingerprint(liveStores(cache), KEY_FIELD)
        adoptBaseline({ markSynced: true, mirrorLocal: !drifted, syncedFingerprint: serverFp })
        if (drifted) schedulePush()
        if (!sameStores(prevCache, cache, KEY_FIELD)) emitDataUpdated('pull')
        setStatus('ok')
      }
      return true
    } catch (e) {
      // 🔴 绝不静默：此前这里只有一个空 catch，界面停在「已同步」而那批远端改动永远收不到。
      console.warn('[sync] backgroundPull 失败，本轮未推进 rev，下轮轮询将重试：', e)
      return false
    }
  }

  // 推送（带 rev 守卫）。冲突(409)时合并云端版本（本地优先）后用最新 rev 重试。
  async function pushNowRaw(baseRev: number, depth = 0, force = false): Promise<{ conflict?: boolean }> {
    // 记下这次 push 属于哪一代目录（见 epoch 的说明）
    const myEpoch = epoch
    const uploadCache: SyncPayload = liveStores(cache)
    // #027：防整库清空——本地缓存为空但存在已知良好基线时，绝不能用空库覆盖云端。
    // 🔴 用**记录总数**判（见 totalRecords 的说明），键数判法会被「12 个空数组」骗过去。
    if (totalRecords(uploadCache) === 0 && totalRecords(liveStores(baseCache)) > 0) {
      setStatus('error')
      throw new Error('refuse empty push: 本地缓存为空但基线非空，已阻止空推覆盖云端')
    }
    // 4.0.3：推送去重 —— 内容指纹与上次已确认同步版本完全一致时跳过加密与写盘（减少网盘流量与抢锁）
    const currentFp = buildStoresFingerprint(uploadCache, KEY_FIELD)
    if (!force && depth === 0 && rev > 0 && lastPushedFingerprint && currentFp === lastPushedFingerprint) {
      setStatus('ok')
      return { conflict: false }
    }
    const uploadJsonLen = JSON.stringify(uploadCache).length
    if (uploadJsonLen <= CLOUD_BACKUP_MAX_JSON_CHARS) {
      if (!cloudBackup || cloudBackup.day !== todayKey()) {
        cloudBackup = { day: todayKey(), ts: Date.now(), data: liveStores(cache) }
      }
      uploadCache.__cloudBackup = cloudBackup
    } else {
      cloudBackup = null
      console.warn(`[sync] 数据体积较大（${uploadJsonLen} chars > ${CLOUD_BACKUP_MAX_JSON_CHARS}），本次跳过内嵌 __cloudBackup 每日备份以避免突破云端/传输 64MB 上限（本地自动备份不受影响）`)
    }
    const enc = await codec.encryptObj(uploadCache)
    let resp: RawSyncResponse
    try {
      resp = await transport.push(baseRev, enc, remoteVersion)
    } catch {
      transientUnavailable = true
      setStatus('offline')
      throw new Error('sync push network error')
    }
    const r = resp.status
    if (r === 409) {
      const serverRev = resp.rev ?? baseRev
      if (serverRev > 0 && !resp.enc) {
        setStatus('error')
        throw new Error('sync conflict payload missing: 已停止重试以免覆盖云端数据')
      }
      let serverCache: SyncStores | null = null
      if (resp.enc) {
        try {
          serverCache = await codec.decryptObj(resp.enc)
          cloudBackup = takeCloudBackup(serverCache) ?? cloudBackup
        } catch {
          // 云端解不开时必须停手，否则重试会永久覆盖云端加密载荷
          setStatus('error')
          throw new Error('sync conflict payload undecryptable: 已停止重试以免覆盖云端数据')
        }
      }
      if (serverCache) {
        // 🔴 L2 收口：同源。本机状态未知 ⇒ 停手报错，绝不拿空 cache 硬合
        //    （那会把云端整片当「本地没见过」而采用，本地改动全丢）。
        const local = await localForMerge()
        if (local === null) {
          setStatus('error')
          throw new Error('sync conflict merge aborted: 本机状态读取失败，已停止重试以免误合丢数据')
        }
        cache = mergeCaches(baseCache, serverCache, local, activeMergeCtx())
      }
      rev = serverRev
      remoteVersion = resp.version
      if (depth < MAX_CONFLICT_RETRY) {
        return pushNowRaw(serverRev, depth + 1)
      }
      return { conflict: true }
    }
    if (r === 401) {
      authFailed = true
      setStatus('auth-failed')
      throw new CloudAuthError()
    }
    if (r === 429) {
      const sec = 600
      rateLimitedUntil = Date.now() + sec * 1000
      setStatus('rate-limited')
      throw new RateLimitError(sec)
    }
    if (r === 413) {
      setStatus('too-large')
      throw new Error('sync payload too large')
    }
    if (r === 422) {
      setStatus('error')
      throw new Error('server refused empty push')
    }
    if (r === 0) {
      transientUnavailable = true
      setStatus('offline')
      throw new Error('sync push network error')
    }
    if (r === 200) {
      // 🔴 换目录期间在途的那次 push 不回写（2026-09-19 六维审计 P1-11）：它拿的是**旧目录**
      //    的 rev，写回来会让新目录基线虚高 → `backgroundPull` 的 `remoteRev <= rev` 永久挡住
      //    拉取。丢弃结果即可，新一轮 push 会重新建立基线。
      if (myEpoch !== epoch) return { conflict: false }
      rev = resp.rev ?? baseRev + 1
      remoteVersion = resp.version
      adoptBaseline({ markSynced: true, mirrorLocal: true, syncedFingerprint: currentFp })
      setStatus('ok')
      return { conflict: false }
    }
    setStatus('error')
    throw new Error('sync push failed ' + r)
  }

  /**
   * 推送（串行化入口）：FileTransport.push 非原子，并发同 baseRev 写会互相覆盖丢数据。
   * baseRev 支持函数以便执行时取最新 rev；409 重试须走 pushNowRaw，走 pushNow 会死锁。
   */
  function pushNow(baseRev: number | (() => number), opts?: { force?: boolean }): Promise<{ conflict?: boolean }> {
    const run = () => pushNowRaw(typeof baseRev === 'function' ? baseRev() : baseRev, 0, opts?.force === true)
    const next = pushChain.then(run, run)
    pushChain = next.catch(() => { /* 失败不阻断后续排队 */ })
    return next
  }

  async function flushNow(): Promise<void> {
    if (!code) return
    await ensureInit()
    // 🔴 闩锁期先试一次自愈（清掉记忆化的 init 再拉一次）。成功就落到下面的正常推送路径 ——
    //    只靠 fallbackHandler 兜底的话，标志永远清不掉：本地库会一直顶替云端，
    //    而下面的镜像又会用陈旧的 cache 覆盖本地的新记录（P0-2 静默回滚）。
    if (transientUnavailable && !authFailed) await tryRecoverFromTransient()
    if (authFailed || transientUnavailable) {
      // 推不出去时交上层做「只补缺失」本地兜底（不可整体覆盖，闩锁期用户新编辑在本地库）
      try { fallbackHandler?.(snapshotOf(cache)) } catch { /* 兜底失败不影响主流程 */ }
      return
    }
    clearPushTimers()
    if (pushing) { pendingPush = true; return }
    pushing = true
    setStatus('syncing')
    try {
      const r = await pushNow(() => rev)
      // 🔴 pushNow 在重试耗尽时**返回** {conflict:true} 而不抛 —— 不处理的话状态会一直停在
      //    'syncing'（界面转圈，实际一条都没传上去）。
      if (r?.conflict) setStatus('error')
    } catch (e) {
      if (!(e instanceof CloudAuthError) && !transientUnavailable) setStatus('error')
    } finally {
      pushing = false
      if (pendingPush) { pendingPush = false; schedulePush() }
    }
  }

  function schedulePush() {
    if (!code) return
    const idleMs = transport.pushDebounceMs ?? SAVE_DEBOUNCE_MS
    const maxWaitMs = transport.pushMaxWaitMs ?? 0
    if (pushTimer) clearTimeout(pushTimer)
    pushTimer = setTimeout(() => {
      clearPushTimers()
      void flushNow()
    }, idleMs)
    if (maxWaitMs > idleMs && !pushMaxWaitTimer) {
      pushMaxWaitTimer = setTimeout(() => {
        clearPushTimers()
        void flushNow()
      }, maxWaitMs)
    }
  }

  const store: StoreOps = createSyncCacheStore({
    ensureInit,
    getCache: () => cache,
    schedulePush,
  })

  /** 卸载落盘的监听只注册一次 —— 旧实现每次 configure 都加 3 个且从不注销，反复开关同步会不断累积 */
  let unloadArmed = false
  function armUnloadFlush() {
    if (typeof window === 'undefined' || unloadArmed) return
    unloadArmed = true
    const onHide = () => { if (document.visibilityState === 'hidden') void flushNow() }
    window.addEventListener('pagehide', () => void flushNow())
    window.addEventListener('beforeunload', () => void flushNow())
    document.addEventListener('visibilitychange', onHide)
  }

  return {
    store,
    configure(c: string) {
      code = c
      codec = createSyncCodec(c)
      epoch++ // 换目录 → 作废在途 push 的回写（见 epoch 的说明）
      cache = {}
      hasLiveCache = false
      rev = 0
      remoteVersion = undefined
      initPromise = null
      authFailed = false
      transientUnavailable = false
      rateLimitedUntil = 0
      baseCache = {}
      // 换目录时按 transport.slotKey 隔离持久化基线哈希；无 slotKey 时退回按密钥隔离
      const prevBaseSlotKey = baseSlotKey
      baseSlotKey = c ? (transport.slotKey || `k-${c}`) : ''
      const savedBase = baseSlotKey ? loadBaseState(baseSlotKey) : null
      persistedBaseHashes = savedBase?.hashes
      lastSyncedAt = savedBase?.lastSyncedAt ?? 0
      lastPushedFingerprint = ''
      // 关闭同步（传空）清墓碑与当前槽位持久化基线；换目录保留墓碑以继续识别本地删除
      if (!c) {
        resetTombs()
        if (prevBaseSlotKey) clearBaseState(prevBaseSlotKey)
      }
      // 换目录必清防抖计时器与旧目录 cloudBackup，防空推或跨目录备份污染
      clearPushTimers()
      pendingPush = false
      cloudBackup = null
      setStatus('idle')
      transport.setCode(c)
      // 🔴 返回值要传出去：`false` 让轮询下轮继续重试（详见 backgroundPull 的注释）
      if (c) transport.startWatch(() => backgroundPull())
      else transport.stopWatch()
      if (c) armUnloadFlush()
    },
    setTransport(t: SyncTransport) {
      if (transport) transport.stopWatch()
      transport = t
      if (code) transport.setCode(code)
    },
    pullSnapshot,
    seedFromLocal,
    getStatus: () => syncStatus,
    isCloudUnavailable: () => authFailed || transientUnavailable || Date.now() < rateLimitedUntil,
    isCloudAuthFailed: () => authFailed,
    getCloudBackupMeta,
    restoreFromCloudBackup,
    backgroundPull,
    onSyncConflict: (h) => onSyncConflict(h),
    onFallback: (h) => { fallbackHandler = h },
    onLocalSnapshot: (h) => { localSnapshotProvider = h },
    armUnloadFlush,
    flushNow,
    getCacheSnapshot: () => snapshotOf(cache),
    getLastSyncedAt: () => lastSyncedAt,
    onSyncedMirror(h) { syncedMirrorHandler = h },
    async syncNow(): Promise<boolean> {
      if (!code || authFailed) return false
      await ensureInit()
      if (transientUnavailable && !authFailed) await tryRecoverFromTransient()
      if (authFailed || transientUnavailable) return false
      const pulled = await backgroundPull()
      if (!pulled) return false
      await flushNow()
      const ok = !transientUnavailable && !authFailed && syncStatus !== 'error'
      // 4.0.4：手动「立即同步」成功后立刻镜像回本机数据文件，不等 4s 节流（防立即关窗留旧盘）
      if (ok && syncedMirrorHandler && totalRecords(liveStores(cache)) > 0) {
        try { syncedMirrorHandler(snapshotOf(cache), { immediate: true }) } catch { /* 镜像失败不影响同步结论 */ }
      }
      return ok
    },
    async mergeExternalEnc(enc: string): Promise<{ ok: boolean; merged: boolean; reason?: string }> {
      if (!code) return { ok: false, merged: false, reason: '同步未开启' }
      try {
        await ensureInit()
        let cipher = enc
        try {
          const parsed = JSON.parse(enc) as { enc?: string }
          if (parsed && typeof parsed.enc === 'string') cipher = parsed.enc
        } catch { /* 非外层 JSON 包装时直接按密文尝试 */ }
        const other = await codec.decryptObj(cipher)
        takeCloudBackup(other)
        const local = await localForMerge()
        if (local === null) return { ok: false, merged: false, reason: '读取本机数据失败' }
        const before = snapshotOf(cache)
        const next = mergeCaches(baseCache, other, local, activeMergeCtx())
        const changed = !sameStores(before, next, KEY_FIELD)
        if (changed) {
          cache = next
          hasLiveCache = true
          lastPushedFingerprint = ''
          schedulePush()
        }
        return { ok: true, merged: changed }
      } catch (e) {
        return { ok: false, merged: false, reason: e instanceof Error ? e.message : '冲突副本无法解密或解析' }
      }
    },
  }
}
