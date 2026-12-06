// ============ data-v3 分域存储 · 分片 / WAL / 原子写辅助（3.8.4 · F1/F5 从 v3Store.cjs 下沉）============
//
// 只放「不持有引擎会话状态」的纯逻辑：原子写、分片装配、WAL 回放索引、清单重建、安全副本。
// WAL 会话句柄、fsync 策略与对外的 createV3Store 仍留在 v3Store.cjs。
'use strict'

const path = require('path')
const fs = require('fs')
const fsp = require('fs/promises')
const crypto = require('crypto')

const SHARD_RE = /^[A-Za-z0-9_-]{1,64}$/

let tmpSeq = 0
const tmpOf = (file) => `${file}.${process.pid}.${++tmpSeq}.tmp`

/** 原子写：tmp + rename（rename 同分区原子） */
async function writeAtomic(file, text) {
  const tmp = tmpOf(file)
  try {
    await fsp.mkdir(path.dirname(file), { recursive: true })
    // 🔴 不 fsync（与 3.8.0 的整库原子写同一档耐久性）：rename 保证「要么旧要么新」，
    //    掉电最多丢掉最后一批尚未 rename 的 op。实测 Windows 上每次 fsync ≈ 6–8ms，
    //    而这条路径是**每次敲字**都要走的 —— 加上去就把 S2 的性能收益吃光了。
    await fsp.writeFile(tmp, text, 'utf-8')
    await fsp.rename(tmp, file)
  } catch (e) {
    try { await fsp.unlink(tmp) } catch { /* 临时名唯一，残留也不会污染后续写 */ }
    throw e
  }
}

function writeAtomicSync(file, text) {
  const tmp = tmpOf(file)
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(tmp, text, 'utf-8')
    fs.renameSync(tmp, file)
  } catch (e) {
    try { fs.unlinkSync(tmp) } catch { /* 同上 */ }
    throw e
  }
}

/** 分片名：分片字段值合法就用它，否则归 `_none`（绝不用原始值拼路径） */
function shardOf(field, value, shardNone) {
  const s = String(value ?? '')
  return SHARD_RE.test(s) ? s : shardNone
}

/** revision：与整库时代同形状（`"yfe-<64 hex>"`），渲染层的格式闸不用改 */
function revisionOf(seed) {
  return `"yfe-${crypto.createHash('sha256').update(String(seed)).digest('hex')}"`
}

/** 带懒索引的 O(1) op 应用（用于 assemble WAL 批量回放；删除置 null 哨兵并统一收口） */
function applyOpIndexed(storeMap, op, byName, indexOf, dirtyStores) {
  if (!op || typeof op.s !== 'string' || !byName.has(op.s)) return
  const keyField = byName.get(op.s)?.keyPath || 'id'
  const rows = Array.isArray(storeMap[op.s]) ? storeMap[op.s] : []
  const key = String(op.k ?? '')
  if (!key) return
  const idxMap = indexOf(op.s, keyField)
  const idx = idxMap.get(key)
  if (op.t === 'del') {
    if (idx !== undefined) {
      rows[idx] = null
      idxMap.delete(key)
      dirtyStores.add(op.s)
    }
  } else if (op.t === 'put') {
    if (idx !== undefined) rows[idx] = op.v
    else {
      idxMap.set(key, rows.length)
      rows.push(op.v)
    }
  }
  storeMap[op.s] = rows
}

/**
 * 装配一份完整数据（分片 + WAL 回放）。
 * @param {object} ctx
 * @param {object} ctx.manifest
 * @param {Map<string,any>} ctx.byName
 * @param {Set<string>} ctx.sharded
 * @param {string} ctx.shardRoot
 * @param {string} ctx.walRoot
 * @param {() => string[]} ctx.listWalFiles
 */
function assembleData({ manifest, byName, sharded, shardRoot, walRoot, listWalFiles }) {
  const out = {
    app: manifest.meta?.app || 'youth-fantasy-engine',
    kind: manifest.meta?.kind || 'portable-data',
    fileVersion: Number(manifest.meta?.fileVersion) || 2,
    savedAt: Number(manifest.savedAt) || 0,
    stores: {},
  }
  const isShardedRead = (name, entry) => {
    if (entry && typeof entry.sharded === 'boolean') return entry.sharded
    if (sharded.has(name)) return true
    const def = byName.get(name)
    return Array.isArray(def?.indexes) && def.indexes.includes('projectId')
  }
  for (const name of Object.keys(manifest.stores || {})) {
    if (!byName.has(name)) continue
    const entry = manifest.stores[name] || {}
    const rows = []
    if (isShardedRead(name, entry)) {
      const d = path.join(shardRoot, name)
      let files = []
      try { files = fs.readdirSync(d).filter(f => f.endsWith('.json')) } catch { files = [] }
      for (const f of files) {
        const shard = f.slice(0, -5)
        if (!SHARD_RE.test(shard)) continue
        const parsed = JSON.parse(fs.readFileSync(path.join(d, f), 'utf-8'))
        if (Array.isArray(parsed?.rows)) rows.push(...parsed.rows)
      }
    } else {
      try {
        const parsed = JSON.parse(fs.readFileSync(path.join(shardRoot, `${name}.json`), 'utf-8'))
        if (Array.isArray(parsed?.rows)) rows.push(...parsed.rows)
      } catch { /* 该表还没写过 */ }
    }
    out.stores[name] = rows
    // entry 仅用于判空，不参与装配（分片文件才是真源）
    void entry
  }
  // ---- WAL 回放（按文件名的起始序号排序；跨文件顺序必须稳定）----
  // 建惰性主键下标索引 + 延迟清除，避免大表回放 W 条 WAL 退化成 O(W·N)。
  const walIndexByStore = new Map()
  const walDirtyStores = new Set()
  const walIndexOf = (storeName, keyField) => {
    let idxMap = walIndexByStore.get(storeName)
    if (!idxMap) {
      idxMap = new Map()
      const arr = Array.isArray(out.stores[storeName]) ? out.stores[storeName] : []
      for (let i = 0; i < arr.length; i++) {
        const r = arr[i]
        if (r && r[keyField] != null) idxMap.set(String(r[keyField]), i)
      }
      walIndexByStore.set(storeName, idxMap)
    }
    return idxMap
  }
  for (const file of listWalFiles()) {
    let text = ''
    try { text = fs.readFileSync(path.join(walRoot, file), 'utf-8') } catch { continue }
    for (const line of text.split('\n')) {
      if (!line.trim()) continue
      let op
      try { op = JSON.parse(line) } catch { continue /* 截断/半截行：跳过，绝不整体失败 */ }
      applyOpIndexed(out.stores, op, byName, walIndexOf, walDirtyStores)
    }
  }
  for (const storeName of walDirtyStores) {
    if (Array.isArray(out.stores[storeName])) {
      out.stores[storeName] = out.stores[storeName].filter(Boolean)
    }
  }
  return out
}

/**
 * 把整库数据摊成待写分片计划（升级 / 整库替换共用）。
 * @returns {{nextStores: Record<string,{sharded:boolean,count:number,updatedAt:number}>, files:Array<{file:string,text:string}>, shardCount:number}}
 */
function planShardWrites({ data, shardRoot, byName, persisted, sharded, shardField, shardNone }) {
  const nextStores = {}
  const files = []
  let shardCount = 0
  const isShardedWrite = (name) => {
    if (sharded.has(name)) return true
    const def = byName?.get(name)
    return Array.isArray(def?.indexes) && def.indexes.includes(shardField)
  }
  for (const [name, rowsRaw] of Object.entries(data.stores)) {
    const rows = Array.isArray(rowsRaw) ? rowsRaw : Object.values(rowsRaw || {})
    // 🔴 外置表（backupPayloads / snapshots / revisionPayloads）只要老库里还有未迁出数据，就要登记进来并按原分片形态写入
    if (!persisted.has(name) && !rows.length) continue
    const useSharded = isShardedWrite(name)
    nextStores[name] = { sharded: useSharded, count: rows.length, updatedAt: Date.now() }
    if (useSharded) {
      const buckets = new Map()
      for (const r of rows) {
        const shard = shardOf(shardField, r?.[shardField], shardNone)
        if (!buckets.has(shard)) buckets.set(shard, [])
        buckets.get(shard).push(r)
      }
      // 有行却全落 _none 也要写（否则装配时会以为这表是空的）
      if (!buckets.size && rows.length) buckets.set(shardNone, rows)
      for (const [shard, list] of buckets) {
        files.push({
          file: path.join(shardRoot, name, `${shard}.json`),
          text: JSON.stringify({ v: 1, store: name, shard, rows: list }),
        })
        shardCount++
      }
    } else if (rows.length) {
      files.push({
        file: path.join(shardRoot, `${name}.json`),
        text: JSON.stringify({ v: 1, store: name, rows }),
      })
      shardCount++
    }
  }
  return { nextStores, files, shardCount }
}

function buildManifest(data, nextStores, shardCount) {
  return {
    version: 3,
    createdAt: Date.now(),
    savedAt: Number(data.savedAt) || Date.now(),
    revision: revisionOf(`write|${Date.now()}|${shardCount}`),
    walCovered: 0,
    walSeq: 0,
    meta: { app: data.app || 'youth-fantasy-engine', kind: 'portable-data', fileVersion: 2 },
    stores: nextStores,
  }
}

/**
 * 从分片目录重建清单（3.8.2 自愈）。只处理「清单为空」；只认 storeSchema 里走 v3 的表。
 */
function rebuildManifestData({ manifest, shardRoot, byName, persisted, sharded }) {
  const storesMap = {}
  let recovered = 0
  let entries = []
  try { entries = fs.readdirSync(shardRoot) } catch { entries = [] }
  for (const entry of entries) {
    const abs = path.join(shardRoot, entry)
    let st
    try { st = fs.statSync(abs) } catch { continue }
    if (st.isFile()) {
      if (!entry.endsWith('.json')) continue
      const name = entry.slice(0, -5)
      if (!byName.has(name)) continue
      try {
        const parsed = JSON.parse(fs.readFileSync(abs, 'utf-8'))
        if (!Array.isArray(parsed?.rows)) continue
        if (!persisted.has(name) && parsed.rows.length === 0) continue
        storesMap[name] = { sharded: false, count: parsed.rows.length, updatedAt: Date.now() }
        recovered += parsed.rows.length
      } catch { /* 单个分片损坏：跳过，其余照救 */ }
    } else if (st.isDirectory()) {
      const name = entry
      const def = byName.get(name)
      const isSchemaSharded = sharded.has(name) || (Array.isArray(def?.indexes) && def.indexes.includes('projectId'))
      if (!def || !isSchemaSharded) continue
      let files = []
      try { files = fs.readdirSync(abs).filter(f => f.endsWith('.json')) } catch { continue }
      let count = 0
      for (const f of files) {
        const shard = f.slice(0, -5)
        if (!SHARD_RE.test(shard)) continue
        try {
          const parsed = JSON.parse(fs.readFileSync(path.join(abs, f), 'utf-8'))
          if (Array.isArray(parsed?.rows)) count += parsed.rows.length
        } catch { /* 同上 */ }
      }
      if (!persisted.has(name) && count === 0) continue
      storesMap[name] = { sharded: true, count, updatedAt: Date.now() }
      recovered += count
    }
  }
  if (!Object.keys(storesMap).length) {
    return { ok: false, error: '分片目录没有可恢复的数据', stores: 0, recovered: 0 }
  }
  const meta = manifest?.meta || { app: 'youth-fantasy-engine', kind: 'portable-data', fileVersion: 2 }
  return {
    ok: true,
    next: {
      ...(manifest || {}),
      version: 3,
      createdAt: Number(manifest?.createdAt) || Date.now(),
      savedAt: Number(manifest?.savedAt) || Date.now(),
      revision: revisionOf(`heal|${Date.now()}|${recovered}`),
      walCovered: Number(manifest?.walCovered) || 0,
      walSeq: Number(manifest?.walSeq) || 0,
      meta,
      stores: storesMap,
    },
    stores: Object.keys(storesMap).length,
    recovered,
  }
}

/** 分域库最后一次写入的时间：savedAt 与 manifest / shard / WAL 文件 mtime 的最大值 */
function latestWriteTimeOf({ savedAt, manifestFile, shardRoot, walRoot }) {
  let t = Number(savedAt) || 0
  const bump = (p) => { try { t = Math.max(t, fs.statSync(p).mtimeMs) } catch { /* 不存在 */ } }
  bump(manifestFile)
  const scanDir = (d, depth) => {
    let entries = []
    try { entries = fs.readdirSync(d, { withFileTypes: true }) } catch { return }
    for (const ent of entries) {
      const abs = path.join(d, ent.name)
      if (ent.isFile()) bump(abs)
      else if (ent.isDirectory() && depth > 0) scanDir(abs, depth - 1)
    }
  }
  scanDir(shardRoot, 1)
  scanDir(walRoot, 0)
  return t
}

/** 安全副本：只保留最近 keep 份 */
function pruneSafety(safetyRoot, keep) {
  try {
    const files = fs.readdirSync(safetyRoot).filter(f => f.endsWith('.json')).sort()
    for (const f of files.slice(0, Math.max(0, files.length - keep))) {
      try { fs.unlinkSync(path.join(safetyRoot, f)) } catch { /* 下次再收 */ }
    }
  } catch { /* 目录还没有 */ }
}

function snapshotFileName(safetyRoot) {
  return path.join(safetyRoot, `${new Date().toISOString().replace(/[:.]/g, '-')}.json`)
}

async function writeSafetyCopy({ readAll, safetyRoot, keep }) {
  const r = readAll()
  if (r.error || !r.text) return { ok: false, error: r.error || '当前数据无法装配，未做替换' }
  try {
    const file = snapshotFileName(safetyRoot)
    await writeAtomic(file, r.text)
    pruneSafety(safetyRoot, keep)
    return { ok: true, file }
  } catch (e) {
    return { ok: false, error: String(e?.message ?? e) }
  }
}

function writeSafetyCopySync({ readAll, safetyRoot, keep }) {
  const r = readAll()
  if (r.error || !r.text) return { ok: false, error: r.error || '当前数据无法装配，未做替换' }
  try {
    const file = snapshotFileName(safetyRoot)
    writeAtomicSync(file, r.text)
    pruneSafety(safetyRoot, keep)
    return { ok: true, file }
  } catch (e) {
    return { ok: false, error: String(e?.message ?? e) }
  }
}

/** 统计分片文件数（info 诊断用） */
function countShardFiles(shardRoot) {
  let shardFiles = 0
  try {
    for (const name of fs.readdirSync(shardRoot)) {
      const p = path.join(shardRoot, name)
      const st = fs.statSync(p)
      if (st.isFile()) shardFiles++
      else shardFiles += fs.readdirSync(p).filter(f => f.endsWith('.json')).length
    }
  } catch { /* 还没建 */ }
  return shardFiles
}

/**
 * 首次升级 / 整库替换：把 PortableData 摊成分片并写清单（异步）。
 * 空库默认拒绝；force 时先清空 shards/wal。
 */
async function writeAllShardsAsync({
  data, opts = {}, shardRoot, walRoot, manifestFile, byName, persisted, sharded,
  shardField, shardNone, exists, closeSession, resetWalEnd, invalidateActive, currentRevision,
}) {
  if (!data || data.kind !== 'portable-data' || !data.stores || typeof data.stores !== 'object') {
    return { ok: false, error: '老库缺少 kind="portable-data" 或 stores' }
  }
  const storeNames = Object.keys(data.stores)
  if (!storeNames.length && !opts.allowEmpty) {
    return { ok: false, rejected: 'empty', error: '拒绝用空库建立分域索引（空索引会让之后所有保存被静默丢弃）' }
  }
  if (exists() && !opts.force) return { ok: true, shards: 0 } // 幂等：已有 v3 就不覆盖
  try {
    if (opts.force) {
      // 整库替换：旧分片与旧 WAL 全部作废（它们属于被替换掉的那份数据）
      closeSession()
      resetWalEnd()
      await fsp.rm(shardRoot, { recursive: true, force: true })
      await fsp.rm(walRoot, { recursive: true, force: true })
      invalidateActive()
    }
    const { nextStores, files, shardCount } = planShardWrites({
      data, shardRoot, byName, persisted, sharded, shardField, shardNone,
    })
    for (const f of files) await writeAtomic(f.file, f.text)
    const manifest = buildManifest(data, nextStores, shardCount)
    // 🔴 清单最后写：中途失败时 `exists()` 仍为 false，下次启动会重跑迁移（分片会被覆盖成同一份，幂等）
    await writeAtomic(manifestFile, JSON.stringify(manifest, null, 2))
    invalidateActive()
    return { ok: true, shards: shardCount, revision: currentRevision() }
  } catch (e) {
    return { ok: false, error: String(e?.message ?? e) }
  }
}

/** 同步整库替换（关窗路径兜底）。调用方负责安全副本；这里只做破坏性写入。 */
function replaceAllSyncImpl({
  input, opts = {}, shardRoot, walRoot, manifestFile, byName, persisted, sharded,
  shardField, shardNone, exists, closeSession, resetWalEnd, invalidateActive, currentRevision,
}) {
  let data
  try { data = typeof input === 'string' ? JSON.parse(input) : input } catch { return { ok: false, error: '数据不是有效 JSON' } }
  if (!data || data.kind !== 'portable-data' || !data.stores || typeof data.stores !== 'object') {
    return { ok: false, error: '数据缺少 kind="portable-data" 或 stores' }
  }
  // 与 writeAllShards 同一条红线：空库不得覆盖已有分片（force 会先 rm shards/wal，覆盖即不可逆）
  if (!Object.keys(data.stores).length && !opts.allowEmpty) {
    return { ok: false, rejected: 'empty', error: '拒绝用空库覆盖分域存储（会清空全部项目）' }
  }
  if (Object.keys(data.stores).length && exists()) {
    const snap = opts.writeSafetySnapshotSync()
    if (!snap.ok) return { ok: false, error: `替换前安全副本写入失败，已取消替换：${snap.error}` }
  }
  try {
    closeSession()
    resetWalEnd()
    try { fs.rmSync(shardRoot, { recursive: true, force: true }) } catch { /* 不存在 */ }
    try { fs.rmSync(walRoot, { recursive: true, force: true }) } catch { /* 不存在 */ }
    const { nextStores, files, shardCount } = planShardWrites({
      data, shardRoot, byName, persisted, sharded, shardField, shardNone,
    })
    for (const f of files) writeAtomicSync(f.file, f.text)
    const manifest = buildManifest(data, nextStores, shardCount)
    writeAtomicSync(manifestFile, JSON.stringify(manifest, null, 2))
    invalidateActive()
    return { ok: true, shards: shardCount, revision: currentRevision() }
  } catch (e) {
    return { ok: false, error: String(e?.message ?? e) }
  }
}

module.exports = {
  SHARD_RE, writeAtomic, writeAtomicSync, shardOf, revisionOf, applyOpIndexed,
  assembleData, planShardWrites, buildManifest, rebuildManifestData, latestWriteTimeOf,
  pruneSafety, snapshotFileName, countShardFiles, writeAllShardsAsync, replaceAllSyncImpl,
  writeSafetyCopy, writeSafetyCopySync,
}
