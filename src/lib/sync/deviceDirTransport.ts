/**
 * 按设备分文件目录同步传输层（4.0.3 新增 · 零网盘冲突模式）。
 *
 * 【为什么从物理上消除网盘冲突】
 *   第三方网盘（OneDrive / 百度网盘 / 坚果云 / WPS）没有原子 Compare-And-Swap，
 *   多台设备同时写同一个 `.yfe` 文件必然产生冲突副本或 EBUSY 抢写报错。
 *
 *   本模式改为：
 *     同步目录/
 *       devices/<deviceId>.yfe      # 每台设备只写自己的文件，永远不覆盖别人
 *       tombstones/<deviceId>.json  # 每台设备只写自己的删除墓碑，跨设备传播删除
 *
 *   拉取时读取所有设备文件（若目录里尚无设备文件、但存在旧版单文件 `青春幻想引擎-同步数据.yfe`，
 *   自动只读兼容迁入），按字段级三路合并（含跨设备墓碑时间对比）合成一份权威快照交给 `syncCore`。
 */
import { SYNC_POLL_MS, SYNC_HIDDEN_POLL_MS, CLOUD_DIR_PUSH_DEBOUNCE_MS, CLOUD_DIR_PUSH_MAX_WAIT_MS } from '@/lib/constants'
import { KEY_FIELD, isLocalOnlyStore } from '@/lib/storage/schemaRegistry'
import { webcrypto } from '@/lib/storage/webcrypto'
import { createSyncCodec } from '@/lib/sync/syncCodec'
import { mergeRecordFields, eqSemanticRecord } from '@/lib/sync/syncMerge'
import { exportTombsSnapshot, importRemoteTombs, type Tombs } from '@/lib/sync/syncTombstone'
import { takeCloudBackup, type SyncRow, type SyncStores } from '@/lib/sync/syncPayload'
import { CLOUD_FILE_NAME, type RawSyncResponse, type SyncTransport } from '@/lib/sync/syncTransport'

export interface DeviceDirEntry {
  name: string
  size: number
  mtimeMs: number
}

export interface DeviceDirFs {
  listDir(dirPath: string, subdir: 'devices' | 'tombstones'): Promise<{ ok: boolean; files: DeviceDirEntry[] }>
  readSubfile(dirPath: string, subdir: 'devices' | 'tombstones', fileName: string): Promise<{ ok: true; text: string | null } | { ok: false; reason?: string }>
  writeSubfile(dirPath: string, subdir: 'devices' | 'tombstones', fileName: string, text: string): Promise<{ ok: boolean; error?: string | null }>
  readLegacyFile?(fullPath: string): Promise<{ ok: true; text: string | null } | { ok: false; reason?: string }>
}

type ElectronDeviceDirBridge = {
  syncListDir?(dir: string, subdir: 'devices' | 'tombstones'): Promise<{ ok?: boolean; files?: DeviceDirEntry[] }>
  syncReadSubfile?(dir: string, subdir: 'devices' | 'tombstones', fileName: string): Promise<{ ok?: boolean; text?: string | null; reason?: string }>
  syncWriteSubfile?(dir: string, subdir: 'devices' | 'tombstones', fileName: string, text: string): Promise<{ ok?: boolean; error?: string | null }>
  syncRead?(p: string): Promise<{ ok?: boolean; text?: string | null; reason?: string } | string | null>
}

function defaultFs(): DeviceDirFs {
  const getBridge = (): ElectronDeviceDirBridge | null => {
    try {
      return (typeof window !== 'undefined' && (window as { electronStore?: ElectronDeviceDirBridge }).electronStore) || null
    } catch {
      return null
    }
  }
  return {
    async listDir(dirPath, subdir) {
      const b = getBridge()
      if (!b || typeof b.syncListDir !== 'function') return { ok: false, files: [] }
      const r = await b.syncListDir(dirPath, subdir)
      return { ok: r?.ok === true, files: Array.isArray(r?.files) ? r.files : [] }
    },
    async readSubfile(dirPath, subdir, fileName) {
      const b = getBridge()
      if (!b || typeof b.syncReadSubfile !== 'function') return { ok: false, reason: '桥不可用' }
      const r = await b.syncReadSubfile(dirPath, subdir, fileName)
      if (!r || r.ok !== true) return { ok: false, reason: r?.reason || '读取失败' }
      return { ok: true, text: r.text ?? null }
    },
    async writeSubfile(dirPath, subdir, fileName, text) {
      const b = getBridge()
      if (!b || typeof b.syncWriteSubfile !== 'function') return { ok: false, error: '桥不可用' }
      const r = await b.syncWriteSubfile(dirPath, subdir, fileName, text)
      return { ok: r?.ok === true, error: r?.error ?? null }
    },
    async readLegacyFile(fullPath) {
      const b = getBridge()
      if (!b || typeof b.syncRead !== 'function') return { ok: true, text: null }
      const raw = await b.syncRead(fullPath)
      if (raw && typeof raw === 'object' && 'ok' in raw) {
        return raw.ok ? { ok: true, text: raw.text ?? null } : { ok: false, reason: raw.reason }
      }
      return { ok: true, text: raw == null ? null : String(raw) }
    },
  }
}

interface ParsedEnvelope {
  rev: number
  version?: string
  ts: number
  enc: string
}

function parseEnvelope(text: string): ParsedEnvelope | null {
  try {
    const o = JSON.parse(text)
    if (!o || typeof o !== 'object' || Array.isArray(o)) return null
    if (typeof o.enc !== 'string' || !o.enc) return null
    const rev = o.rev === undefined ? 0 : Number(o.rev)
    if (!Number.isSafeInteger(rev) || rev < 0) return null
    return {
      rev,
      version: typeof o.version === 'string' ? o.version : undefined,
      ts: typeof o.ts === 'number' && Number.isFinite(o.ts) ? o.ts : 0,
      enc: o.enc,
    }
  } catch {
    return null
  }
}

function recordTs(r: SyncRow): number {
  return Number(r.updatedAt ?? r.completedAt ?? r.startedAt ?? r.createdAt ?? 0) || 0
}

/**
 * 确定性合并多台设备快照（配合跨设备墓碑表）：
 *   · 某条记录被任意设备删除，且删除时间晚于该记录自身的修改时间 → 删除生效；
 *   · 同一记录存在于多台设备时：按时间戳较新者为主，并调用字段级合并保住互不重叠的修改；
 *   · 本地专属 store 不参与跨设备合并。
 */
export function mergeDeviceSnapshots(
  snapshots: { deviceId: string; ts: number; stores: SyncStores }[],
  sharedTombs: Tombs,
): SyncStores {
  const ordered = snapshots.slice().sort((a, b) => a.ts - b.ts || (a.deviceId < b.deviceId ? -1 : 1))
  const out: SyncStores = {}
  const storeNames = new Set<string>()
  for (const snap of ordered) {
    for (const s of Object.keys(snap.stores || {})) {
      if (!isLocalOnlyStore(s)) storeNames.add(s)
    }
  }
  for (const s of storeNames) {
    const kf = KEY_FIELD[s] ?? 'id'
    const byKey = new Map<string, { row: SyncRow; snapTs: number }>()
    for (const snap of ordered) {
      const rows = snap.stores[s]
      if (!Array.isArray(rows)) continue
      for (const row of rows) {
        if (!row || typeof row !== 'object') continue
        const rawKey = (row as SyncRow)[kf]
        if (rawKey === undefined || rawKey === null) continue
        const k = String(rawKey)
        const prev = byKey.get(k)
        if (!prev) {
          byKey.set(k, { row, snapTs: snap.ts })
          continue
        }
        if (eqSemanticRecord(prev.row, row)) {
          if (recordTs(row) > recordTs(prev.row)) byKey.set(k, { row, snapTs: snap.ts })
          continue
        }
        const localIsNewer = (recordTs(row) || snap.ts) >= (recordTs(prev.row) || prev.snapTs)
        const merged = mergeRecordFields(
          s,
          undefined,
          localIsNewer ? prev.row : row,
          localIsNewer ? row : prev.row,
        )
        byKey.set(k, { row: merged.merged, snapTs: Math.max(prev.snapTs, snap.ts) })
      }
    }
    const storeTombs = s === 'meta' ? {} : (sharedTombs[s] || {})
    const arr: SyncRow[] = []
    for (const [k, item] of byKey) {
      const delAt = storeTombs[k]
      if (typeof delAt === 'number' && delAt >= (recordTs(item.row) || item.snapTs)) continue
      arr.push(item.row)
    }
    out[s] = arr
  }
  return out
}

export function mergeTombMaps(maps: Tombs[]): Tombs {
  const out: Tombs = {}
  for (const m of maps) {
    if (!m || typeof m !== 'object') continue
    for (const store of Object.keys(m)) {
      const src = m[store]
      if (!src || typeof src !== 'object' || Array.isArray(src)) continue
      const dst = out[store] ?? (out[store] = {})
      for (const k of Object.keys(src)) {
        const t = src[k]
        if (typeof t === 'number' && Number.isFinite(t) && (!Object.prototype.hasOwnProperty.call(dst, k) || t > dst[k])) {
          dst[k] = t
        }
      }
    }
  }
  return out
}

/** 构造安全的设备文件名（只保留字母数字短横线） */
function safeDeviceFile(deviceId: string): string {
  const clean = String(deviceId || 'dev').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40) || 'dev'
  return clean
}

export function createDeviceDirTransport(
  dirPath: string,
  deviceId: string,
  fs: DeviceDirFs = defaultFs(),
): SyncTransport {
  const myId = safeDeviceFile(deviceId)
  const myDeviceFile = `${myId}.yfe`
  const myTombFile = `${myId}.json`
  let code = ''
  let watchTimer: ReturnType<typeof setTimeout> | null = null
  let watchActive = false
  let visListener: (() => void) | null = null
  let lastOtherFingerprint = ''
  let hasSeenDir = false
  let myRev = 0

  function otherFingerprint(devFiles: DeviceDirEntry[], tombFiles: DeviceDirEntry[]): string {
    const devs = devFiles
      .filter(f => f.name !== myDeviceFile)
      .map(f => `d:${f.name}:${f.size}:${Math.round(f.mtimeMs)}`)
      .sort()
    const tombs = tombFiles
      .filter(f => f.name !== myTombFile)
      .map(f => `t:${f.name}:${f.size}:${Math.round(f.mtimeMs)}`)
      .sort()
    return [...devs, ...tombs].join('|')
  }

  return {
    mode: 'file',
    slotKey: `dir-device::${dirPath}`,
    pushDebounceMs: CLOUD_DIR_PUSH_DEBOUNCE_MS,
    pushMaxWaitMs: CLOUD_DIR_PUSH_MAX_WAIT_MS,
    setCode(c: string) {
      code = c
      lastOtherFingerprint = ''
      hasSeenDir = false
    },
    async pull(): Promise<RawSyncResponse> {
      const codec = createSyncCodec(code)
      const [devList, tombList] = await Promise.all([
        fs.listDir(dirPath, 'devices'),
        fs.listDir(dirPath, 'tombstones'),
      ])
      if (!devList.ok) return { status: 0 }

      const tombMaps: Tombs[] = [exportTombsSnapshot()]
      if (tombList.ok) {
        for (const tf of tombList.files) {
          if (!tf.name.endsWith('.json')) continue
          const tr = await fs.readSubfile(dirPath, 'tombstones', tf.name)
          if (!tr.ok || !tr.text) continue
          try {
            const parsed = JSON.parse(tr.text) as Tombs
            if (parsed && typeof parsed === 'object') tombMaps.push(parsed)
          } catch { /* 忽略单个损坏墓碑文件，不阻断其它设备同步 */ }
        }
      }
      const mergedTombs = mergeTombMaps(tombMaps)
      importRemoteTombs(mergedTombs)

      const snapshots: { deviceId: string; ts: number; stores: SyncStores }[] = []
      let maxRev = 0
      const versionParts: string[] = []
      let readableCount = 0
      let hadError = false
      let backup: unknown = null

      for (const df of devList.files) {
        if (!df.name.endsWith('.yfe')) continue
        const r = await fs.readSubfile(dirPath, 'devices', df.name)
        if (!r.ok) { hadError = true; continue }
        if (!r.text) continue
        const env = parseEnvelope(r.text)
        if (!env) continue
        try {
          const decoded = await codec.decryptObj(env.enc)
          const b = takeCloudBackup(decoded)
          if (b) backup = b
          snapshots.push({ deviceId: df.name, ts: env.ts || df.mtimeMs || 0, stores: decoded })
          if (df.name === myDeviceFile) myRev = Math.max(myRev, env.rev)
          if (env.rev > maxRev) maxRev = env.rev
          versionParts.push(`${df.name}:${env.rev}:${env.version || ''}`)
          readableCount++
        } catch {
          hadError = true
        }
      }

      // 若尚未有任何设备文件，尝试只读兼容旧版单文件 `青春幻想引擎-同步数据.yfe`（平滑迁移）
      if (readableCount === 0 && !hadError && fs.readLegacyFile) {
        const legacy = await fs.readLegacyFile(`${dirPath}/${CLOUD_FILE_NAME}`)
        if (!legacy.ok) return { status: 0 }
        if (legacy.text) {
          const env = parseEnvelope(legacy.text)
          if (env) {
            try {
              const decoded = await codec.decryptObj(env.enc)
              const b = takeCloudBackup(decoded)
              if (b) backup = b
              snapshots.push({ deviceId: 'legacy', ts: env.ts || 0, stores: decoded })
              maxRev = Math.max(maxRev, env.rev)
              versionParts.push(`legacy:${env.rev}:${env.version || ''}`)
              readableCount++
            } catch {
              return { status: 0 }
            }
          }
        }
      }

      if (readableCount === 0 && hadError) return { status: 0 }
      if (readableCount === 0) {
        lastOtherFingerprint = otherFingerprint(devList.files, tombList.ok ? tombList.files : [])
        hasSeenDir = true
        return { status: 200, rev: 0, enc: null }
      }

      const merged = mergeDeviceSnapshots(snapshots, mergedTombs)
      const combinedPayload = backup ? { ...merged, __cloudBackup: backup } : merged
      const enc = await codec.encryptObj(combinedPayload)
      lastOtherFingerprint = otherFingerprint(devList.files, tombList.ok ? tombList.files : [])
      hasSeenDir = true
      return {
        status: 200,
        rev: Math.max(1, maxRev),
        version: versionParts.sort().join('|'),
        enc,
      }
    },
    async push(baseRev: number, enc: string): Promise<RawSyncResponse> {
      const nextRev = Math.max(myRev, baseRev) + 1
      const bytes = webcrypto().getRandomValues(new Uint8Array(12))
      const nextVersion = `${Date.now().toString(36)}-${[...bytes].map(b => b.toString(16).padStart(2, '0')).join('')}`
      const envelope = JSON.stringify({ rev: nextRev, version: nextVersion, deviceId: myId, ts: Date.now(), enc })
      const wroteDev = await fs.writeSubfile(dirPath, 'devices', myDeviceFile, envelope)
      if (!wroteDev.ok) return { status: 0 }
      // 同步本机墓碑（失败不影响主快照落盘）
      const tombs = exportTombsSnapshot()
      if (Object.keys(tombs).length > 0) {
        await fs.writeSubfile(dirPath, 'tombstones', myTombFile, JSON.stringify(tombs)).catch(() => {})
      }
      myRev = nextRev
      return { status: 200, rev: nextRev, version: nextVersion }
    },
    startWatch(onRemoteChange: () => void | boolean | Promise<void | boolean>) {
      this.stopWatch()
      watchActive = true
      const isHidden = () => typeof document !== 'undefined' && document.visibilityState === 'hidden'
      const pollOnce = async () => {
        if (!watchActive) return
        const [devList, tombList] = await Promise.all([
          fs.listDir(dirPath, 'devices'),
          fs.listDir(dirPath, 'tombstones'),
        ])
        if (devList.ok) {
          const fp = otherFingerprint(devList.files, tombList.ok ? tombList.files : [])
          if (hasSeenDir && fp !== lastOtherFingerprint) {
            const done = await onRemoteChange()
            if (done === false) {
              scheduleNext()
              return
            }
          }
          lastOtherFingerprint = fp
          hasSeenDir = true
        }
        scheduleNext()
      }
      const scheduleNext = () => {
        if (!watchActive) return
        if (watchTimer) clearTimeout(watchTimer)
        watchTimer = setTimeout(() => { void pollOnce() }, isHidden() ? SYNC_HIDDEN_POLL_MS : SYNC_POLL_MS)
      }
      if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
        visListener = () => {
          if (!isHidden() && watchActive) {
            if (watchTimer) clearTimeout(watchTimer)
            void pollOnce()
          }
        }
        document.addEventListener('visibilitychange', visListener)
      }
      scheduleNext()
    },
    stopWatch() {
      watchActive = false
      if (watchTimer) {
        clearTimeout(watchTimer)
        watchTimer = null
      }
      if (visListener && typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
        document.removeEventListener('visibilitychange', visListener)
      }
      visListener = null
    },
  }
}
