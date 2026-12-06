// 云端同步核心（传输层无关）：加密 / 载荷结构 / rev 合并 / #030 空推防护 / 三路合并 / 状态机。
// 由 createCloudStore(transport) 产出一个完整的云端 StoreOps 实例。
//
// 设计要点：
//  - 本文件不关心「字节怎么落地」——那是 SyncTransport 的职责（HTTP / 本地文件）。
//  - 当前唯一使用方是 desktopCloudSync（File 传输，由云盘客户端搬运，无需服务器）。
//    ⚠️ 2026-09-15：网页版服务器同步（serverStore）已随「只做桌面版」的决定下线，
//      跨设备同步的唯一途径是**云盘文件**。本核心本身无平台假设，故原样保留。
//  - 加密：载荷用内置密钥派生加密（rev 保持明文以便做版本守卫）。
//    安全上下文(HTTPS/localhost)走 Web Crypto AES-GCM（真加密）；非安全上下文降级为 XOR 混淆。
import type { StoreOps } from '@/lib/storage/storeOps'
import {
  type SyncTransport,
  type RawSyncResponse,
} from '@/lib/sync/syncTransport'
import { SAVE_DEBOUNCE_MS } from '@/lib/constants'
import { todayKey } from '@/lib/app/date'
import { clearDeleted, resetTombs } from '@/lib/sync/syncTombstone'
// 三路合并规则已外抽到叶子模块 syncMerge（可单独验证）；运行时依赖经 mergeCtx 注入，避免 import 环。
import { mergeCaches, sameStores, snapshotOf, type MergeContext } from '@/lib/sync/syncMerge'

// 3.8.0 · S1-1：对象库清单 / 主键 / 本地专属判据的唯一真源已上移到
// `shared/storeSchema.json`（经 `storage/schemaRegistry` 派生）。这里 re-export 保持既有导入路径。
// 🔴 revisionPayloads / taskHeads / taskUnits 虽为本地专属，仍登记在 SYNC_STORES 里作为对账依据 ——
//    该口径已写进 JSON 的 syncPolicy 与 registry 的过滤规则，别再在调用点各写一份。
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
 * 「从云端备份恢复」**成功之后**的处理器：收到恢复结果，由上层镜像回本机数据文件。
 *
 * 🔴 为什么必须有它（2026-10-10 六维审计 P1）：云模式下本机数据文件是「开启同步那一刻的冻结快照」，
 *    会话内的编辑只进内存 cache。恢复完不镜像 ⇒ 界面随即 reload、`ensureInit` 会拿**冻结的旧文件**
 *    当三路合并的「本地那一份」，而 `baseCache` 启动即空 ⇒ 走「两端都改 → 本地优先」分支
 *    ⇒ **恢复被自己静默撤销**（界面还报「已从备份恢复」）。
 *
 * ⚠️ 走注册回调而不是本文件直接 import：`db/core.ts` 已经 import 本文件，反向 import 会成环
 *    （与上面的 conflictHandler、以及 desktopCloudSync 的 fallbackHandler 同一模式）。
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

export function createCloudStore(initialTransport: SyncTransport): CloudStoreInstance {
  let code = ''
  let codec = createSyncCodec(code)
  let cache: SyncStores = {}
  let rev = 0
  let remoteVersion: string | undefined
  let pushTimer: ReturnType<typeof setTimeout> | null = null
  let pushing = false
  let pendingPush = false
  /** 已排队的推送链：保证任意两次推送**串行**执行（见 pushNow 的说明） */
  let pushChain: Promise<unknown> = Promise.resolve()
  let initPromise: Promise<void> | null = null
  let transport: SyncTransport = initialTransport

  let authFailed = false
  let transientUnavailable = false
  /**
   * 目录代际号：每次 `configure()`（换目录 / 重开同步）递增。
   * 🔴 用来丢弃「换目录期间在途的那次 push」的回写（2026-09-19 六维审计 P1-11）：
   *    它拿的是**旧目录**的 rev，写回来会让新目录的基线虚高，`backgroundPull` 的
   *    `remoteRev <= rev` 于是永久挡住拉取 —— 跨设备同步静默停摆，界面上看不出来。
   */
  let epoch = 0
  let rateLimitedUntil = 0
  let syncStatus: SyncStatus = 'idle'

  let cloudBackup: CloudBackup | null = null
  let baseCache: SyncStores = {}
  /** 「读本地库快照」的注入回调，见 CloudStoreInstance.onLocalSnapshot */
  let localSnapshotProvider: (() => Promise<SyncStores>) | null = null

  /**
   * 三路合并里「本地那一份」的**唯一来源**（L2 收口 · 2026-10-10 六维审计遗留项）。
   *
   * 为什么必须收口：`mergeCaches` 的第三路 `local` 决定两件事 ——
   *   ① `localHasContent`（能否把「本地没有这条」读成「本机删掉了它」）；
   *   ② 各 store 的 `lo` 取值。
   * 而云模式下**内存 cache 在首次 `ensureInit` 完成之前是空的**（启动瞬间）。
   * 只看它会得出 `localHasContent = false`、把整条墓碑闸短路 —— 正是「删了会复活 / 幽灵项目」那条链。
   * `localSnapshotProvider`（db 层注入）读的是磁盘上真正的本机库，才是那个窗口期里可信的「本地」。
   *
   * 返回 `null` ＝「注册了回调但读取失败」⇒ **本机状态未知**。调用方一律按「中止本次合并」处理
   * （绝不退化成空 cache 硬合），与 `ensureInit` 既有的 P2 处置同口径。
   * 未注册回调时退回内存 `cache`（保守侧：不误删云端，与收口前的行为一致）。
   */
  async function localForMerge(): Promise<SyncStores | null> {
    if (!localSnapshotProvider) return cache
    try {
      return await localSnapshotProvider()
    } catch {
      return null
    }
  }

  /**
   * 认领新基线（推送成功后调用）。
   * 墓碑不在这里维护 —— 它记录的是「删除事件」，由 store.put / store.del 各自维护。
   */
  function adoptBaseline() {
    baseCache = snapshotOf(cache)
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
            // 🔴 「读本机快照失败」必须在**推进 rev 之前**就中止本次拉取（2026-09-20 六维审计 P2）：
            //    ① 退化成 null ⇒ `local = cache`（启动时是空的）⇒ localHasContent=false
            //       ⇒ 墓碑闸被短路 —— 正是 P0 那条幽灵项目链路；
            //    ② 更不能"推进 rev 但不合并"：那样下次推送会拿**旧 cache** 当基线覆盖云端（丢数据）。
            //    本机状态未知时唯一安全的动作是：状态置 error、什么都不动、等下次远端变化再拉。
            // 🔴 L2 收口：本机那一份统一走 `localForMerge`（与 backgroundPull / 409 合并同源）。
            //    返回 null ＝注册了回调但读失败 ⇒ 本机状态未知，必须在**推进 rev 之前**中止本次拉取。
            let localSnapPre: SyncStores | null = null
            if (resp.enc) {
              localSnapPre = await localForMerge()
              if (localSnapPre === null) {
                setStatus('error')
                return
              }
            }
            rev = Number(resp.rev) || 0
            remoteVersion = resp.version
            if (resp.enc) {
              const serverCache = await codec.decryptObj(resp.enc)
              cloudBackup = takeCloudBackup(serverCache) ?? cloudBackup
              // 🔴 不能写成 `cache = serverCache` 直接整体替换（2026-09-19 老大实测）：
              //    那样等于把内存数据整片换成云端那一版 —— 启动后界面会先显示**旧状态**，
              //    本地早已删掉的记录也会被云端那份顺手带回来。
              //    改走同一套三路合并，并且把**本地库**当成 `local` 路：云模式下内存 cache
              //    此刻通常是空的，只看它无法区分"本机删了这条"和"还没拉下来"，
              //    而这两种判反的代价并不对称（误判成删除会丢云端数据，误判成新增会让删掉的项目复活）。
              // 本机实况已在上面取过一次（失败就在这里之前中止了）—— 复用，不再重复调用
              cache = mergeCaches(baseCache, serverCache, localSnapPre ?? cache, mergeCtx)
            } else if (totalRecords(liveStores(baseCache)) > 0) {
              // 🔴 2.4.4 六维审计 P1：200 + 空载荷（.yfe 被网盘客户端截断/缺失时 parseRev 会当成空库）
              //    绝不能把 cache/baseCache 清成空 —— 中途自愈路径（tryRecoverFromTransient 重入
              //    ensureInit）没有启动路径那道 totalRecords 空库守卫：清空后 adoptBaseline 会把
              //    baseCache 一并归零，空推守卫随之失效，未推送改动全部蒸发、空载荷成为云端新基线。
              //    「另一端合法清空」会被那端的空推守卫拦下，走不到这里 ⇒ enc 为空且本机有基线
              //    只可能是异常，按读失败处理（走下面的 catch：状态 offline、cache 原样保留）。
              throw new Error('sync pull returned empty payload while local baseline is non-empty')
            } else {
              cache = {}
            }
            authFailed = false
            transientUnavailable = false
            // 🔴 自愈成功要把状态拨回 'ok'（2026-09-19 六维审计 P2-5）：`ensureInit` 是闩锁自愈的
            //    唯一通道，只清标志不报状态时界面会一直显示「离线」—— 而 `backgroundPull` 只在
            //    「远端有更新」时才置 ok，无更新时直接 return，永远轮不到它复位。
            setStatus('ok')
            adoptBaseline()
            return
          }
          if (r === 0) throw new Error('sync pull network error')
          throw new Error('sync pull failed ' + r)
        } catch {
          transientUnavailable = true
          setStatus('offline')
          initPromise = null
          /**
           * 🔴 拉取失败**不要清空 cache**（P1，2026-09-21 六维审计）。
           *
           *    清空只应发生在「本次会话从未成功拉取过」时 —— 而那种情况下 cache 本来就是空的，
           *    所以这里的清空动作**只对"曾经拉取成功过"的情况生效**，恰好是最不该清的那种：
           *    随后 `fallbackHandler(snapshotOf(cache))` 会拿到**空快照**，
           *    于是 `mirrorCloudCacheToLocal({}, false)` 什么都不写 ——
           *    兜底链条（闩锁期把 cache 镜像回本地、保住未推送的改动）被上游这一步无声抵消。
           *
           *    保留旧 cache 是更安全的一侧：本项目的红线是「绝不返回空库，否则 push 覆盖云端」。
           */
          return
        }
      })()
    }
    return initPromise
  }

  /**
   * 🔴 闩锁自愈：`transientUnavailable` 曾经是一条**单向闩锁**。
   *
   * 置位之后（网盘客户端占用同步目录 / 网络瞬断 → pull 抛错或非 200）：
   *   · `backgroundPull` 开头直接 return —— 拉取被自己挡住了；
   *   · 唯一能复位它的 `ensureInit` 又被 `initPromise` 记忆化，正常使用中不再执行；
   *   · 于是只剩 `configure()`（换目录 / 重开同步）一条路。
   * 后果：包装层（`isCloudUnavailable()`）会**一直**把读写切在本地库上，
   * 而关窗兜底的镜像又拿陈旧的 cache 去覆盖本地新记录 —— 静默回滚、磁盘不可逆丢失（审计 P0-2）。
   *
   * 这里给一条明确的恢复通道：清掉记忆化的 init，重跑一次拉取，成功即解锁。
   * 失败时**保持闩锁**（除 `initPromise` 外什么都不动），不会产生额外副作用。
   */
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
    // 🔴 拉取失败时必须**抛**，不能返回 `{rev:0, stores:{}}`（2026-09-19 六维审计 P1-7）：
    //    那个空快照与「云端确实是空库」在返回值上完全一样，调用方只能猜 ——
    //    db.ts 猜成「空库」→ 清掉「已开启」标记 → 同步被**静默关掉**（界面上看不出来）。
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
    // 🔴 2026-10-02 六维审计 P2：这条路径直接给 cache 赋值，**绕过了 put / bulkPut 的 clearDeleted** ——
    //    本机删过（有墓碑）、而备份里还留着的那条记录，恢复后会在下一次 backgroundPull 的三路合并里
    //    被判「本机删过」而 continue 丢弃 → drifted 回推 → **恢复被静默撤销**（与墓碑家族同根）。
    //    恢复本就是从检查点整体回滚（作者显式动作），语义上等于「把这些记录请回来」⇒ 一并清墓碑。
    for (const [store, rows] of Object.entries(restored)) {
      const kf = KEY_FIELD[store] ?? 'id'
      clearDeleted(store, rows.map(r => r?.[kf]))
    }
    adoptBaseline()
    // 🔴 3.0.4 起 pushNow 多了一条**抛错**路径：409 且拿不到云端载荷（`!resp.enc`）时，
    //    它不敢再重试（怕覆盖云端数据），改为 setStatus('error') + throw。
    //    这里必须兜住 —— 本函数承诺的是「返回 true/false」，抛出去会让
    //    `restoreFromCloudBackup()` 的调用方（desktopCloudSync / UI）吃到未捕获异常，
    //    界面既看不到「恢复失败」，也可能中断后续流程。对恢复来说结论与 conflict 完全一致：
    //    **云端没落地 ⇒ 如实报 false**。
    let r: { conflict?: boolean } | null = null
    try {
      r = await pushNow(() => rev)
    } catch {
      setStatus('error')
      return false
    }
    // 🔴 pushNow 在重试耗尽时是**返回** `{conflict:true}` 而不是抛（2026-09-20 六维审计 P2）：
    //    忽略它 ⇒ 函数照旧 `return true` ⇒ 界面报「已从备份恢复」，而云端其实一个字都没变，
    //    下次拉取又会把 cache 覆盖回去 —— 作者以为恢复成功了，白忙一场。
    if (r?.conflict) {
      setStatus('error')
      return false
    }
    // 🔴 恢复成功后把结果**镜像回本机数据文件**（2026-10-10 六维审计 P1）：
    //    不镜像的话，界面接着 reload、三路合并会拿「冻结的旧本机文件」当本地那一份、
    //    按「本地优先」把恢复结果盖回去 —— 恢复被静默撤销。实现由 db 层注册（避免反向 import 成环）。
    await cloudRestoreHandler?.(restored)
    return true
  }

  /** 用本地数据播种（仅当远端为空时调用）。 */
  async function seedFromLocal(getAll: (store: string) => Promise<unknown[]>) {
    await seedSyncFromLocal({
      getAll,
      setCache: (next) => { cache = next },
      pushNow: (baseRev) => pushNow(baseRev),
      setStatus,
    })
  }
  /**
   * 轮询发现远端更新时主动拉取并三路合并（文件模式跨设备同步的核心）。
   *
   * 🔴 **返回值参与 latch**：返回 `false` = 本次没处理成功 ⇒
   *    `transport.startWatch` 不会推进已见 rev，下一轮轮询仍会判定 changed 并再次回调。
   *    （3.1.1 第四轮审计：此前 latch 在回调之前更新、异常又被空 catch 吞掉 ⇒
   *     那批远端改动**永久收不到**，而注释却写着「下次轮询重试」。）
   *    返回 `true` = 已处理或已确认无需处理（例如远端无新变更），可以推进 latch。
   */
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
        cache = mergeCaches(baseCache, serverCache, local, mergeCtx)
        rev = remoteRev
        remoteVersion = resp.version
        // 🔴 先判断合并结果与云端是否一致（不一致 = 本地有改动被保下来了），**再**认领新基线。
        //    顺序反过来的话，这批本地改动会被写进 baseCache，下次合并时被判成「本地未改」
        //    而静默采用云端版本 —— 改动无声消失，且走的是常规分支、不产生冲突副本。
        const drifted = !sameStores(cache, serverCache, KEY_FIELD)
        adoptBaseline()
        if (drifted) schedulePush()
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
  async function pushNowRaw(baseRev: number, depth = 0): Promise<{ conflict?: boolean }> {
    // 记下这次 push 属于哪一代目录（见 epoch 的说明）
    const myEpoch = epoch
    const uploadCache: SyncPayload = liveStores(cache)
    // #027：防整库清空——本地缓存为空但存在已知良好基线时，绝不能用空库覆盖云端。
    // 🔴 用**记录总数**判（见 totalRecords 的说明），键数判法会被「12 个空数组」骗过去。
    if (totalRecords(uploadCache) === 0 && totalRecords(liveStores(baseCache)) > 0) {
      setStatus('error')
      throw new Error('refuse empty push: 本地缓存为空但基线非空，已阻止空推覆盖云端')
    }
    if (!cloudBackup || cloudBackup.day !== todayKey()) {
      cloudBackup = { day: todayKey(), ts: Date.now(), data: liveStores(cache) }
    }
    uploadCache.__cloudBackup = cloudBackup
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
          // 🔴 云端那版**解不开**时必须停下来：继续重试会用本地 cache 以 serverRev 覆盖它，
          //    而加密载荷只有云端那一份 —— 覆盖之后连 .corrupt 都没留，那版彻底消失。
          //    （原先把它当成「云端没内容」继续合并推送，是最危险的一条静默路径。）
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
        cache = mergeCaches(baseCache, serverCache, local, mergeCtx)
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
      adoptBaseline()
      setStatus('ok')
      return { conflict: false }
    }
    setStatus('error')
    throw new Error('sync push failed ' + r)
  }

  /**
   * 推送（**串行化入口**）。`baseRev` 可传函数 —— 排队期间 `rev` 可能已被前一次推送推进，
   * 执行时才取值，才不会拿着过期基线去撞 409。
   *
   * 🔴 为什么必须在**最底层**串行：`FileTransport.push` 是「读 rev → 写 baseRev+1」的
   *    **非原子序列**，两次同 baseRev 的并发写会互相覆盖、rev 不推进（两边都回 200），
   *    其中一份内容静默消失（审计 P1-7）。
   *    防抖路径（flushNow）本来有 `pushing` 守卫，但 `restoreFromCloudBackup` /
   *    `seedFromLocal` 是直接 `await pushNow()` 的、绕过了它；收口到这里之后，
   *    以后新增的推送入口也自动受保护。
   *    ⚠️ 409 重试必须调用 `pushNowRaw` —— 走 `pushNow` 会排到自己后面，直接死锁。
   */
  function pushNow(baseRev: number | (() => number)): Promise<{ conflict?: boolean }> {
    const run = () => pushNowRaw(typeof baseRev === 'function' ? baseRev() : baseRev)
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
      // 🔴 推不出去的时刻：把内存 cache 交上层做本地兜底。
      //    云模式下这批改动只存在于内存 —— 关窗兜底写的是 desktopStore（不经过它），两边都没有。
      //    只在异常路径触发，不影响「云模式下普通 store 不写本地」的常态约定。
      //    ⚠️ 兜底方**必须按「只补缺失」写**，不能整体覆盖：闩锁期包装层已把读写切到本地库，
      //       用户的新编辑正躺在那里，而这里的 cache 是闩锁前的旧数据（见 db/core.ts 的镜像函数）。
      try { fallbackHandler?.(snapshotOf(cache)) } catch { /* 兜底失败不影响主流程 */ }
      return
    }
    if (pushTimer) { clearTimeout(pushTimer); pushTimer = null }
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
    if (pushTimer) clearTimeout(pushTimer)
    pushTimer = setTimeout(() => {
      pushTimer = null
      void flushNow()
    }, SAVE_DEBOUNCE_MS)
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
      rev = 0
      remoteVersion = undefined
      initPromise = null
      authFailed = false
      transientUnavailable = false
      rateLimitedUntil = 0
      baseCache = {}
      // 关闭同步（code 传空）→ 忘掉「曾存在过」历史，下次开启视为全新云端；
      // 换目录则**保留** —— 同一批项目的 id 不变，保留才能继续识别「本地删除」。
      // 关闭同步（code 传空）→ 忘掉删除记忆，下次开启视为全新云端；
      // 换目录则**保留** —— 同一批记录的 id 不变，保留才能继续挡住已删记录的复活。
      if (!c) resetTombs()
      // 🔴 审计 2026-09-18（P2-1）：换目录时必须清掉**待执行的防抖推送**。旧计时器会在
      //    transport 已指向新目录之后才触发，而此刻 cache 已被清空 → 它会把一份空载荷
      //    当成「rev=0 的第一份」推上去（新目录凭空多出 rev=1），并把本该走
      //    「空则播种」的流程推进 409 冲突分支。
      // 🔴 同日换目录（P2-2）：cloudBackup 属于**上一个目录**；day 相同时 pushNow 里
      //    「day 变了才重建」的判断不成立 → 旧目录的备份被写进新目录载荷，
      //    作者点「从备份恢复」还会把旧目录的内容回灌进来。必须一起清掉。
      if (pushTimer) { clearTimeout(pushTimer); pushTimer = null }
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
  }
}
