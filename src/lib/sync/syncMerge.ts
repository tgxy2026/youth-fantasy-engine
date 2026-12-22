// 三路合并规则（从 syncCore 外抽，可单独验证）。
//
// 【为什么抽出来】syncCore.ts 同时承担加密 / 载荷结构 / rev 合并 / 空推防护 / 三路合并 / 状态机 /
//   传输调度，边界不清增加回归范围（3.5.3 规划 §P1-B）。合并规则是其中**纯逻辑**的一块：
//   不碰传输、加密、调度，也不读模块级状态，最适合先固定行为再单独验证。
//
// 🔴 行为与外抽前逐字一致：四条「删了会复活」防护、localHasContent 空库闸、两端都改本地优先 + 冲突副本。
// 🔴 运行时依赖（主键表 / 本地专属判据 / 冲突回调）通过 MergeContext 注入，而不是 import syncCore：
//    syncCore 运行时 import 本文件，本文件若再运行时 import syncCore 就凑成环（importCycles 会红）。
//    类型只 type-only import syncCore（importCycles 擦除类型边，不成环）；墓碑判据直接取叶子模块
//    syncTombstone（它不反向依赖 sync 层）。
import { isDeleted } from '@/lib/sync/syncTombstone'
import { hashSyncRecord, type BaseHashes } from '@/lib/sync/syncBaseStore'
import type { SyncRow, SyncStores, SyncConflictInfo } from '@/lib/sync/syncCore'

/**
 * 合并所需的运行时依赖（由 syncCore 用 KEY_FIELD / isLocalOnlyStore / conflictHandler 构造一次）。
 * 注入而非 import，是为了让本模块成为可单独验证的纯逻辑叶子，且不与 syncCore 形成 import 环。
 */
export interface MergeContext {
  /** 各 store 主键字段（KEY_FIELD）；缺省回退 'id'。 */
  keyField: Record<string, string>
  /** 本地专属 store 判据（isLocalOnlyStore）：云端永不参与其增删，一律以本机为准。 */
  isLocalOnly: (store: string) => boolean
  /** 冲突回调（#005）：两端都改时把云端那版交上层另存副本。须读**当前** handler，失败绝不影响主流程。 */
  onConflict?: (info: SyncConflictInfo) => void
  /**
   * 4.0.3：跨重启持久化的轻量基线哈希（store -> key -> hash）。
   * 当内存 `baseCache` 为空（重启后首轮合并）时据此准确识别「只有云端改过」，
   * 消灭 A 机 → B 机 → A 机正常接力写作时的假冲突。
   */
  baseHashes?: BaseHashes
}

/**
 * 两条记录是否「内容相同」。
 *
 * 🔴 2026-11-18 修正（补 syncMerge 单测时抓到）：原先用 `JSON.stringify` 比字符串，
 *    **键序不同就判不同**。记录从两条路径回来（应用内存构造 / 云端 JSON 解析），
 *    一旦某一侧重新组织过键序，同一份数据就会被判成「变了」→ 假冲突副本 + 反复推送。
 *    这与文件里记的 formData 主键 bug 是同一类故障（同步乒乓），只是触发条件更隐蔽。
 *
 * 改成结构比较：忽略键序、按 JSON 语义跳过 `undefined` 值（`JSON.stringify` 也丢它），
 * 数组按位置比。记录是 JSON 数据（无环），另设深度上限兜底，异常输入一律判「不同」。
 */
export function eqRecord(a: unknown, b: unknown, depth = 0): boolean {
  if (a === b) return true
  if (typeof a === 'number' && typeof b === 'number' && Number.isNaN(a) && Number.isNaN(b)) return true
  if (!a || !b) return false
  if (typeof a !== typeof b) return false
  if (depth > 24) return false // 异常输入（超深或成环）—— 宁可判不同，也不要卡死同步
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
    return a.every((v, i) => eqRecord(v, b[i], depth + 1))
  }
  if (typeof a === 'object') {
    const ao = a as Record<string, unknown>
    const bo = b as Record<string, unknown>
    const ak = Object.keys(ao).filter(k => ao[k] !== undefined)
    const bk = Object.keys(bo).filter(k => bo[k] !== undefined)
    if (ak.length !== bk.length) return false
    for (const k of ak) {
      if (!Object.prototype.hasOwnProperty.call(bo, k)) return false
      if (!eqRecord(ao[k], bo[k], depth + 1)) return false
    }
    return true
  }
  return false
}
const isPlainObj = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v)

/**
 * 两条记录在「业务语义」上是否相同：
 * 忽略顶层 `updatedAt`（只差保存时间戳、业务字段完全一致时不应产生假冲突或无意义回推）。
 */
export function eqSemanticRecord(a: unknown, b: unknown): boolean {
  if (eqRecord(a, b)) return true
  if (!isPlainObj(a) || !isPlainObj(b)) return false
  const keys = new Set([...Object.keys(a), ...Object.keys(b)])
  for (const k of keys) {
    if (k === 'updatedAt') continue
    if (!eqRecord(a[k], b[k])) return false
  }
  return true
}

/** 选时间戳较新的一条（用于纯时间戳差异或只增日志） */
function pickNewerRecord(a: SyncRow, b: SyncRow): SyncRow {
  const ts = (r: SyncRow) => Number(r.updatedAt ?? r.completedAt ?? r.startedAt ?? r.createdAt ?? 0) || 0
  return ts(b) > ts(a) ? b : a
}

/**
 * 对两个平面对象做键级三路合并（用于 `data` / `settingsKV.value` 等字典）。
 * 只有**同一个键**两侧都相对基线改成不同值时，才标记 `conflicted = true`（本地优先）。
 */
function mergeDictThreeWay(
  base: Record<string, unknown> | undefined,
  server: Record<string, unknown>,
  local: Record<string, unknown>,
): { merged: Record<string, unknown>; conflicted: boolean } {
  const merged: Record<string, unknown> = {}
  let conflicted = false
  const keys = new Set([
    ...Object.keys(base || {}),
    ...Object.keys(server),
    ...Object.keys(local),
  ])
  for (const k of keys) {
    const hasB = !!base && Object.prototype.hasOwnProperty.call(base, k) && base[k] !== undefined
    const hasS = Object.prototype.hasOwnProperty.call(server, k) && server[k] !== undefined
    const hasL = Object.prototype.hasOwnProperty.call(local, k) && local[k] !== undefined
    const bv = hasB ? base![k] : undefined
    const sv = hasS ? server[k] : undefined
    const lo = hasL ? local[k] : undefined
    if (eqRecord(lo, sv)) {
      if (hasL) merged[k] = lo
      continue
    }
    if (hasB) {
      const lChanged = !eqRecord(lo, bv)
      const sChanged = !eqRecord(sv, bv)
      if (!lChanged) {
        if (hasS) merged[k] = sv
        continue
      }
      if (!sChanged) {
        if (hasL) merged[k] = lo
        continue
      }
      // 同一键两端都改了不同值：本地优先并上报冲突
      conflicted = true
      if (hasL) merged[k] = lo
      continue
    }
    // 无基线字典：单侧新增直接保留；同键异值才判冲突
    if (!hasL) {
      if (hasS) merged[k] = sv
      continue
    }
    if (!hasS) {
      merged[k] = lo
      continue
    }
    conflicted = true
    merged[k] = lo
  }
  return { merged, conflicted }
}

const DAILY_STAT_COUNTERS = new Set(['words', 'net', 'gross', 'added', 'deleted', 'wordCount', 'count', 'minutes', 'duration'])

/**
 * 语义字段级三路合并（4.0.3）。
 *   · `dailyStats`：单调计数器按增量相加 / 无基线取 max，永不报冲突；
 *   · `aiRuns` / `tavernReports`：只增日志/报告，按完成态与时间戳取较新版本，不报假冲突；
 *   · `formData` / `cardRecords` / `tableRows` / `settingsKV` / 其余对象：按字段三路合并，
 *     字典字段（`data` / `settingsKV.value`）再深入一层做键级三路合并；
 *     只有**同一语义字段**两侧改成不同值时才上报 `conflicted: true`。
 */
export function mergeRecordFields(
  store: string,
  base: SyncRow | undefined,
  server: SyncRow,
  local: SyncRow,
): { merged: SyncRow; conflicted: boolean } {
  if (store === 'dailyStats') {
    const merged: SyncRow = { ...server, ...local }
    for (const k of new Set([...Object.keys(base || {}), ...Object.keys(server), ...Object.keys(local)])) {
      if (!DAILY_STAT_COUNTERS.has(k)) continue
      const lv = Number(local[k])
      const sv = Number(server[k])
      if (!Number.isFinite(lv) && !Number.isFinite(sv)) continue
      const lNum = Number.isFinite(lv) ? lv : 0
      const sNum = Number.isFinite(sv) ? sv : 0
      if (base && Number.isFinite(Number(base[k]))) {
        const bNum = Number(base[k])
        merged[k] = Math.max(0, bNum + (lNum - bNum) + (sNum - bNum))
      } else {
        merged[k] = Math.max(lNum, sNum)
      }
    }
    return { merged, conflicted: false }
  }

  if (store === 'aiRuns' || store === 'tavernReports') {
    const doneStatus = (r: SyncRow) => (r.status === 'done' || r.status === 'completed' || r.status === 'ok' ? 1 : 0)
    const ld = doneStatus(local)
    const sd = doneStatus(server)
    if (sd > ld) return { merged: server, conflicted: false }
    if (ld > sd) return { merged: local, conflicted: false }
    return { merged: pickNewerRecord(local, server), conflicted: false }
  }

  const merged: SyncRow = {}
  let conflicted = false
  const keys = new Set([...Object.keys(base || {}), ...Object.keys(server), ...Object.keys(local)])
  for (const k of keys) {
    if (k === 'updatedAt') {
      const lTs = Number(local[k]) || 0
      const sTs = Number(server[k]) || 0
      const maxTs = Math.max(lTs, sTs)
      if (maxTs > 0) merged[k] = maxTs
      continue
    }
    const hasB = !!base && Object.prototype.hasOwnProperty.call(base, k) && base[k] !== undefined
    const hasS = Object.prototype.hasOwnProperty.call(server, k) && server[k] !== undefined
    const hasL = Object.prototype.hasOwnProperty.call(local, k) && local[k] !== undefined
    const bv = hasB ? base![k] : undefined
    const sv = hasS ? server[k] : undefined
    const lo = hasL ? local[k] : undefined
    if (eqRecord(lo, sv)) {
      if (hasL) merged[k] = lo
      continue
    }
    // 字典字段深入键级三路合并（cardRecords.data / tableRows.data / formData.data / settingsKV.value）
    const isNestedDict = (k === 'data' && (store === 'formData' || store === 'cardRecords' || store === 'tableRows'))
      || (k === 'value' && store === 'settingsKV')
    if (isNestedDict && isPlainObj(lo) && isPlainObj(sv) && (!hasB || isPlainObj(bv))) {
      const sub = mergeDictThreeWay(hasB ? (bv as Record<string, unknown>) : undefined, sv, lo)
      merged[k] = sub.merged
      if (sub.conflicted) conflicted = true
      continue
    }
    if (hasB) {
      const lChanged = !eqRecord(lo, bv)
      const sChanged = !eqRecord(sv, bv)
      if (!lChanged) {
        if (hasS) merged[k] = sv
        continue
      }
      if (!sChanged) {
        if (hasL) merged[k] = lo
        continue
      }
      conflicted = true
      if (hasL) merged[k] = lo
      continue
    }
    // 无基线对象：单侧独有字段保留，同字段异值才判冲突
    if (!hasL) {
      if (hasS) merged[k] = sv
      continue
    }
    if (!hasS) {
      merged[k] = lo
      continue
    }
    conflicted = true
    merged[k] = lo
  }
  return { merged, conflicted }
}

/**
 * 两个 store 快照内容是否一致。
 * 用途：三路合并后判断「是否留下了云端没有的本地改动」（是则必须立刻推回，见 backgroundPull）。
 */
export function sameStores(a: SyncStores, b: SyncStores, keyField: Record<string, string>): boolean {
  const keys = new Set([...Object.keys(a || {}), ...Object.keys(b || {})])
  for (const k of keys) {
    const av = a?.[k] ?? []
    const bv = b?.[k] ?? []
    if (av.length !== bv.length) return false
    // 🔴 2026-09-22 六维审计 P1：主键必须走主键表（keyField），不能只认 `id ?? key`。
    //    `formData` 的主键是 **tabId**，既没有 `id` 也没有 `key`，手写 `id ?? key` 会把它的每一条
    //    都映射成 `undefined`，Map 里互相覆盖只剩最后一条：formData ≥2 条时本函数**恒返回 false**
    //    ⇒ `backgroundPull` 恒判 drifted ⇒ `schedulePush`，两端都持有 formData 时会形成「收到即回推」
    //    的同步乒乓、rev 持续自增。syncCore 别处统一用 `KEY_FIELD[store] ?? 'id'`，这里同口径。
    const kf = keyField[k] ?? 'id'
    const bm = new Map<unknown, SyncRow>(bv.map(r => [(r as SyncRow)?.[kf], r] as const))
    for (const r of av) {
      const other = bm.get((r as SyncRow)?.[kf])
      if (!other || !eqRecord(r, other)) return false
    }
  }
  return true
}

export function snapshotOf(c: SyncStores): SyncStores {
  const out: SyncStores = {}
  for (const k of Object.keys(c || {})) out[k] = (c[k] || []).slice()
  return out
}

/**
 * 瞬断恢复时合成「本地那一份」：
 *   · 推失败前已写入内存 `liveCache` 的改动（含更新已有记录 —— `mirrorCloudCacheToLocal(cache, false)` 不会覆盖磁盘）；
 *   · 不可用期间包装层直接写入磁盘 `disk` 的离线改动/新增/删除。
 * 任一侧相对基线 `base` 改动时采用改动侧；两侧均相对基线改动时以较后的离线 `disk` 侧为准；
 * 命中墓碑（`isDeleted`）的记录一律尊重删除。
 */
export function mergeLiveAndDiskLocal(
  base: SyncStores,
  disk: SyncStores,
  liveCache: SyncStores,
  ctx: Pick<MergeContext, 'keyField' | 'isLocalOnly'>,
): SyncStores {
  const out: SyncStores = {}
  const stores = new Set([
    ...Object.keys(base || {}),
    ...Object.keys(disk || {}),
    ...Object.keys(liveCache || {}),
  ])
  for (const s of stores) {
    if (ctx.isLocalOnly(s)) {
      out[s] = (disk && disk[s]) || (liveCache && liveCache[s]) || []
      continue
    }
    const kf = ctx.keyField[s] ?? 'id'
    const bMap = new Map<unknown, SyncRow>()
    const dMap = new Map<unknown, SyncRow>()
    const cMap = new Map<unknown, SyncRow>()
    for (const r of (base && base[s]) || []) if (r && r[kf] !== undefined) bMap.set(r[kf], r)
    for (const r of (disk && disk[s]) || []) if (r && r[kf] !== undefined) dMap.set(r[kf], r)
    for (const r of (liveCache && liveCache[s]) || []) if (r && r[kf] !== undefined) cMap.set(r[kf], r)

    const arr: SyncRow[] = []
    for (const k of new Set([...dMap.keys(), ...cMap.keys()])) {
      const b = bMap.get(k)
      const d = dMap.get(k)
      const c = cMap.get(k)
      if (isDeleted(s, k)) continue
      if (c === undefined) {
        if (d !== undefined) arr.push(d)
        continue
      }
      if (d === undefined) {
        arr.push(c)
        continue
      }
      if (eqRecord(c, d)) {
        arr.push(c)
        continue
      }
      const cacheChanged = b === undefined || !eqRecord(c, b)
      const diskChanged = b === undefined || !eqRecord(d, b)
      if (cacheChanged && !diskChanged) arr.push(c)
      else arr.push(d)
    }
    out[s] = arr
  }
  return out
}

/**
 * 三路合并（base 基线 / server 云端 / local 本地）。
 * 与旧版「一律本地覆盖」的区别：只有云端改时采用云端；两端都改时才以本地为准，
 * 并把云端那版交给冲突回调另存副本，用户可比对照恢复（#005）。
 */
export function mergeCaches(
  base: SyncStores,
  server: SyncStores,
  local: SyncStores,
  ctx: MergeContext,
): SyncStores {
  const out: SyncStores = {}
  const stores = new Set([
    ...Object.keys(base || {}),
    ...Object.keys(server || {}),
    ...Object.keys(local || {}),
  ])
  /**
   * 「本地这份快照算不算一份有内容的库」。
   * 只有它非空时，才能把"本地没有这条记录"读成"本机删掉了它" —— 若整库为空
   * （新设备首同步 / 启动瞬间 cache 尚未建立），那只说明"还没拉下来"，必须采用云端。
   * 缺了这道闸，新设备首次同步会把云端数据整片丢掉。
   */
  const localHasContent = Object.keys(local || {}).some((k) => ((local || {})[k] || []).length > 0)

  for (const s of stores) {
    // #026：本地专属 store（backups / backupPayloads）云端永不参与其增删，一律以本机为准
    if (ctx.isLocalOnly(s)) {
      out[s] = (local && local[s]) || []
      continue
    }
    const kf = ctx.keyField[s] ?? 'id'
    const bMap = new Map<unknown, SyncRow>()
    const sMap = new Map<unknown, SyncRow>()
    const lMap = new Map<unknown, SyncRow>()
    for (const r of (base && base[s]) || []) if (r && r[kf] !== undefined) bMap.set(r[kf], r)
    for (const r of (server && server[s]) || []) if (r && r[kf] !== undefined) sMap.set(r[kf], r)
    for (const r of (local && local[s]) || []) if (r && r[kf] !== undefined) lMap.set(r[kf], r)

    const arr: SyncRow[] = []
    for (const k of new Set([...bMap.keys(), ...sMap.keys(), ...lMap.keys()])) {
      const b = bMap.get(k)
      const sv = sMap.get(k)
      const lo = lMap.get(k)
      const note = (localV: unknown, serverV: unknown) => {
        try {
          ctx.onConflict?.({ store: s, key: k, local: localV, server: serverV, at: Date.now() })
        } catch {
          /* 冲突处理失败绝不影响主同步流程 */
        }
      }

      const bHash = b === undefined ? ctx.baseHashes?.[s]?.[String(k)] : undefined

      // —— 本地没有这条记录 ——
      if (lo === undefined) {
        if (sv === undefined) continue // 两端皆无
        // 🔴 必须同时守住 localHasContent：当整库本地快照为空（如清库重开/漏注册本地读回调），
        //    即使残留持久化 baseHashes 也绝不能把整片云端数据误判为「全部被本地删除」。
        if (b === undefined && (bHash === undefined || !localHasContent)) {
          /**
           * 基线快照里也没有它 —— 「谁删的」只能靠**墓碑**（本机明确的删除记忆）来判断。
           * ⚠️ 必须同时满足 `localHasContent`（见其说明）—— 否则会丢掉整库云端数据。
           */
          if (localHasContent && isDeleted(s, k)) {
            continue // 本机删过 + 本地没有 + 云端有 → 尊重删除，不采用云端
          }
          arr.push(sv) // 没删过 + 云端有 → 另一端新增（或本地尚未拉取），采用云端
          continue
        }
        const serverUnchanged = b !== undefined
          ? eqSemanticRecord(sv, b)
          : hashSyncRecord(sv) === bHash
        if (!serverUnchanged) {
          // 🔴 云端改过、而本机删过它（2026-09-23 六维审计）：这一支原先无条件采用云端，
          //    与上面那支（本地删过 + 本地没有 + 云端有）**不对称**，是第三条「删了会复活」路径 ——
          //    尊重删除，但把云端的改动记进冲突，作者在冲突面板里仍能捞回来。
          if (localHasContent && isDeleted(s, k)) {
            note(null, sv)
            continue
          }
          arr.push(sv)
          note(null, sv)
        }
        continue // 云端未改 → 尊重本地删除
      }

      // —— 云端没有这条记录 ——
      if (sv === undefined) {
        const localUnchanged = b !== undefined
          ? eqSemanticRecord(lo, b)
          : (bHash !== undefined && hashSyncRecord(lo) === bHash)
        /**
         * 🔴 这一支同样要查墓碑（P0，2026-09-21 六维审计）—— 原先它完全没有墓碑判断，
         *    与上一支（本地没有、云端有）**不对称**，于是留下第二条「删了会复活」的路径。
         */
        if (localHasContent && isDeleted(s, k) && ((b === undefined && bHash === undefined) || localUnchanged)) continue
        if ((b !== undefined || bHash !== undefined) && localUnchanged) continue
        arr.push(lo)
        continue
      }

      if (eqRecord(lo, sv)) {
        /**
         * 🔴 两端一致也要查墓碑（2026-10-01 六维审计 P0）—— 这是「删了会复活」的**第四条**路径。
         */
        if (localHasContent && isDeleted(s, k)) continue // 本机删过 → 尊重删除，两端一致也不采用
        arr.push(lo) // 两端一致
        continue
      }
      // 4.0.3：业务字段完全相同、仅 updatedAt 不同 ⇒ 静默取时间戳较新者，零假冲突
      if (eqSemanticRecord(lo, sv)) {
        if (localHasContent && isDeleted(s, k)) continue
        arr.push(pickNewerRecord(lo, sv))
        continue
      }
      const hasBase = b !== undefined || bHash !== undefined
      const localChanged = b !== undefined
        ? !eqSemanticRecord(lo, b)
        : (bHash !== undefined ? hashSyncRecord(lo) !== bHash : true)
      const serverChanged = b !== undefined
        ? !eqSemanticRecord(sv, b)
        : (bHash !== undefined ? hashSyncRecord(sv) !== bHash : true)
      if (hasBase && !localChanged) {
        arr.push(sv) // 只有云端改 → 采用云端
        continue
      }
      if (hasBase && !serverChanged) {
        arr.push(lo) // 只有本地改 → 采用本地
        continue
      }
      // 两端都改且语义不同 → 先做字段级三路合并（不同字段/dailyStats/aiRuns 静默合并），
      // 只有同一个语义字段两侧改成不同值时才记入冲突副本（本地优先）。
      const mergedRes = mergeRecordFields(s, b, sv, lo)
      arr.push(mergedRes.merged)
      if (mergedRes.conflicted) note(lo, sv)
    }
    out[s] = arr
  }
  return out
}