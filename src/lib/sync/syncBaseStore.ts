/**
 * 同步轻量持久化基线（4.0.3 新增）。
 *
 * 【解决什么痛点】
 *   过去 `baseCache` 只活在内存，重启后恒为空对象 `{}`；而云模式下本机数据文件在
 *   开启同步后停留在冻结快照。于是正常的「A 机写 → 关机 → B 机写 → 回 A 机重启」
 *   会被误判成「两端都改过」→ 制造大量假冲突，甚至让 A 机旧稿覆盖 B 机新稿。
 *
 * 【设计取舍】
 *   只持久化每条记录的**规范化内容哈希**（FNV-1a 双 32 位 → 16 位十六进制，忽略键序与纯 `updatedAt`），
 *   加上 `rev` / `version` / `lastSyncedAt`。几千条记录也只有几十 KB，零异步开销、
 *   可直接落进 `localStorage`（不同同步槽位按 key 隔离，互不污染）。
 */
import type { SyncRow, SyncStores } from '@/lib/sync/syncPayload'

const BASE_KEY_PREFIX = 'yfe-sync-base::'
const BASE_VERSION = 1

export type BaseHashes = Record<string, Record<string, string>>

export interface PersistedBaseState {
  v: number
  rev: number
  remoteVersion?: string
  lastSyncedAt: number
  hashes: BaseHashes
}

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v)

/**
 * 稳定序列化（忽略对象键序、跳过 `undefined` 值；可选跳过顶层 `updatedAt`）。
 * 用于哈希计算与推送去重，确保键序变化不会制造无意义 diff。
 */
export function stableSerialize(value: unknown, skipTopUpdatedAt = false, depth = 0): string {
  if (depth > 24) return '"[depth]"'
  if (value === null || value === undefined) return 'null'
  const t = typeof value
  if (t === 'number') return Number.isFinite(value) ? String(value) : 'null'
  if (t === 'boolean' || t === 'string') return JSON.stringify(value)
  if (Array.isArray(value)) {
    return '[' + value.map(item => stableSerialize(item, false, depth + 1)).join(',') + ']'
  }
  if (t === 'object') {
    const rec = value as Record<string, unknown>
    const keys = Object.keys(rec)
      .filter(k => rec[k] !== undefined && !(skipTopUpdatedAt && depth === 0 && k === 'updatedAt'))
      .sort()
    return '{' + keys.map(k => JSON.stringify(k) + ':' + stableSerialize(rec[k], false, depth + 1)).join(',') + '}'
  }
  return 'null'
}

/**
 * 同步、零依赖的双 32 位 FNV-1a 哈希（16 位 hex）。
 * 只用于本机变更比对与去重（非密码学用途），比每次序列化后跑 WebCrypto 快得多。
 */
export function fastHash(text: string): string {
  let h1 = 0x811c9dc5 >>> 0
  let h2 = 0x9e3779b9 >>> 0
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    h1 ^= c
    h1 = Math.imul(h1, 0x01000193) >>> 0
    h2 ^= (c + i) & 0xffff
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0
  }
  return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0')
}

/** 计算单条记录的语义哈希（忽略键序与顶层 `updatedAt`） */
export function hashSyncRecord(record: unknown): string {
  return fastHash(stableSerialize(record, true, 0))
}

/** 生成整个快照的轻量哈希表（store -> key -> hash） */
export function buildBaseHashes(stores: SyncStores, keyField: Record<string, string>): BaseHashes {
  const out: BaseHashes = {}
  for (const s of Object.keys(stores || {})) {
    const rows = stores[s]
    if (!Array.isArray(rows) || !rows.length) continue
    const kf = keyField[s] ?? 'id'
    const map: Record<string, string> = {}
    for (const r of rows) {
      if (!r || typeof r !== 'object') continue
      const k = (r as SyncRow)[kf]
      if (k === undefined || k === null) continue
      map[String(k)] = hashSyncRecord(r)
    }
    if (Object.keys(map).length) out[s] = map
  }
  return out
}

/** 生成整库内容指纹（推送前去重用：无实质变更时不重加密、不重写网盘文件） */
export function buildStoresFingerprint(stores: SyncStores, keyField: Record<string, string>): string {
  const hashes = buildBaseHashes(stores, keyField)
  const parts: string[] = []
  for (const s of Object.keys(hashes).sort()) {
    const map = hashes[s]
    const entries = Object.keys(map).sort().map(k => `${k}=${map[k]}`).join(',')
    parts.push(`${s}:{${entries}}`)
  }
  return fastHash(parts.join('|'))
}

function storageKey(slotKey: string): string {
  return BASE_KEY_PREFIX + (slotKey || 'default')
}

export function loadBaseState(slotKey: string): PersistedBaseState | null {
  try {
    if (typeof localStorage === 'undefined') return null
    const raw = localStorage.getItem(storageKey(slotKey))
    if (!raw) return null
    const o: unknown = JSON.parse(raw)
    if (!isPlainObject(o) || o.v !== BASE_VERSION || !isPlainObject(o.hashes)) return null
    const rev = typeof o.rev === 'number' && Number.isSafeInteger(o.rev) && o.rev >= 0 ? o.rev : 0
    const lastSyncedAt = typeof o.lastSyncedAt === 'number' && Number.isFinite(o.lastSyncedAt) ? o.lastSyncedAt : 0
    const remoteVersion = typeof o.remoteVersion === 'string' ? o.remoteVersion : undefined
    const hashes: BaseHashes = {}
    for (const s of Object.keys(o.hashes)) {
      const m = o.hashes[s]
      if (!isPlainObject(m)) continue
      const inner: Record<string, string> = {}
      for (const k of Object.keys(m)) {
        if (typeof m[k] === 'string') inner[k] = m[k] as string
      }
      hashes[s] = inner
    }
    return { v: BASE_VERSION, rev, remoteVersion, lastSyncedAt, hashes }
  } catch {
    return null
  }
}

export function saveBaseState(slotKey: string, state: Omit<PersistedBaseState, 'v'>): void {
  try {
    if (typeof localStorage === 'undefined') return
    const payload: PersistedBaseState = {
      v: BASE_VERSION,
      rev: state.rev,
      remoteVersion: state.remoteVersion,
      lastSyncedAt: state.lastSyncedAt,
      hashes: state.hashes,
    }
    localStorage.setItem(storageKey(slotKey), JSON.stringify(payload))
  } catch (e) {
    console.warn('[sync] 持久化基线哈希失败（仅影响跨重启冲突识别，不影响数据本身）：', e)
  }
}

export function clearBaseState(slotKey: string): void {
  try {
    if (typeof localStorage === 'undefined') return
    localStorage.removeItem(storageKey(slotKey))
  } catch {
    /* 忽略 */
  }
}
