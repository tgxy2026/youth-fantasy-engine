// ============ 3.3.2 · P2 项目版本服务（存储与提交事务）============
//
// 【它是什么】把「一本作品」存成**不可变快照序列**：内容对象按哈希寻址 + manifest 指针 +
//   单调递增 revision。3.3.1 及之前的云端是**整库覆盖**（`/api/data` 一次写全部作品），
//   多设备一开就会互相踩；本模块是项目级协议的地基（协议草案见
//   `docs/归档/3.3/3.3.2-P2同步协议草案-v1-2026-10-30.md`）。
//
// 【为什么不是「直接上数据库」】这台服务器是 2C/1.7GB + 2GB swap，且现状是「备份=拷一个目录」。
//   文件 + 锁 + 原子 rename 能给出与本地事务等价的**可见性保证**（读者永远看到某个完整
//   revision），而运维成本不变。真到需要 SQL 的规模，换实现只需替换本文件。
//
// 🔴 四条从原型实测里换来的硬约束（`.workbuddy/tmp/proto-p0-t6/`，V1/V2/V3/V5）：
//   1. **提交点唯一**＝`state.json` 的那次原子替换。manifest 先写、对象先落，都只是暂存；
//      状态没换过去，读者看到的就是旧 revision（不会半提交）。
//   2. **幂等记录必须与 revision 推进同一次写入**。分开写就会出现「状态已提交、opId 没记上」
//      ⇒ 客户端重试变成二次发布（原型里靠「回执丢失 + 同 opId 重试」验证过）。
//   3. **先删后验/先占后用**在 code、锁、幂等三处同理：宁可这次失败，也不给重试留下歧义。
//   4. **对象必须流式落盘**（V4）：40 MiB 载荷全量缓冲时 RSS 峰值 +220 MiB（5.5×），
//      1.7GB 机器 5 个并发就触顶。这里的 `stageObject` 只接受流，不接受整块 Buffer。
//
// 🔴 本文件不含 HTTP、不含账号鉴权：调用方（路由层）必须先用 `accountId` 校验归属，
//    本模块只保证「同一项目内的提交是串行且原子的」。授权缺失不能被这里的锁掩盖。
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { pipeline } from 'node:stream/promises'

/** 协议版本：不兼容的改动必须升它，客户端据此拒写而不是「尽力而为」 */
export const PROTOCOL_VERSION = 1
/** 墓碑保留期（与规划 §7 的 30 天一致；过期后设备必须全量重建） */
export const TOMBSTONE_TTL_MS = 30 * 24 * 60 * 60 * 1000
/** 幂等记录保留期：要覆盖「离线很久后重试」的场景 */
export const OP_TTL_MS = 30 * 24 * 60 * 60 * 1000
/** 单对象上限：V4 结论——不做流式时的安全阈值；本模块已流式，仍保留上限防滥用 */
export const MAX_OBJECT_BYTES = 64 * 1024 * 1024
const LOCK_TIMEOUT_MS = 15_000
const LOCK_STALE_MS = 30_000

// ---------- 路径 ----------
const p = {
  objects: (root) => path.join(root, 'objects'),
  projects: (root) => path.join(root, 'projects'),
  project: (root, pid) => path.join(root, 'projects', pid),
  manifests: (root, pid) => path.join(root, 'projects', pid, 'manifests'),
  state: (root, pid) => path.join(root, 'projects', pid, 'state.json'),
  lock: (root, pid) => path.join(root, 'locks', `${pid}.lock`),
  epoch: (root) => path.join(root, 'epoch.json'),
}

function ensureDirs(root, pid) {
  fs.mkdirSync(p.objects(root), { recursive: true })
  fs.mkdirSync(p.manifests(root, pid), { recursive: true })
  fs.mkdirSync(path.join(root, 'locks'), { recursive: true })
  fs.mkdirSync(path.join(root, 'tmp'), { recursive: true })
}

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex')
const okHash = (h) => typeof h === 'string' && /^[0-9a-f]{64}$/.test(h)

/** 原子写小文件（state / manifest）：tmp + fsync + rename */
function writeAtomic(file, data) {
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`
  const fd = fs.openSync(tmp, 'w')
  try {
    fs.writeSync(fd, data)
    fs.fsyncSync(fd)
  } finally {
    fs.closeSync(fd)
  }
  fs.renameSync(tmp, file)
}

function readJSON(file, def) {
  let text
  try { text = fs.readFileSync(file, 'utf8') } catch (error) {
    if (error?.code === 'ENOENT') return def
    const failure = new Error('PROJECT_DATA_READ_FAILED')
    failure.code = 'PROJECT_DATA_READ_FAILED'
    throw failure
  }
  try {
    const value = JSON.parse(text)
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('invalid object')
    return value
  } catch {
    const failure = new Error('PROJECT_DATA_INVALID')
    failure.code = 'PROJECT_DATA_INVALID'
    throw failure
  }
}

// ---------- 锁 ----------
export function acquireProjectLock(root, pid) {
  const file = p.lock(root, pid)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const deadline = Date.now() + LOCK_TIMEOUT_MS
  for (;;) {
    try {
      const fd = fs.openSync(file, 'wx')
      fs.writeSync(fd, `${process.pid}@${Date.now()}`)
      fs.closeSync(fd)
      return {
        release() { try { fs.unlinkSync(file) } catch { /* 已被清理 */ } },
      }
    } catch (e) {
      if (!e || e.code !== 'EEXIST') throw e
      try {
        const st = fs.statSync(file)
        // 持有者崩溃后锁文件会留下：超过陈旧阈值就回收，否则永远卡死
        if (Date.now() - st.mtimeMs > LOCK_STALE_MS) { fs.unlinkSync(file); continue }
      } catch { /* 竞争中被删，直接重试 */ }
      if (Date.now() > deadline) throw new Error('LOCK_TIMEOUT')
      const until = Date.now() + 5 + Math.floor(Math.random() * 10)
      while (Date.now() < until) { /* 短自旋 */ }
    }
  }
}

// ---------- 世代 ----------
export function readEpoch(root) {
  const value = readJSON(p.epoch(root), { epoch: 1 }).epoch
  if (!Number.isSafeInteger(value) || value < 1) throw Object.assign(new Error('PROJECT_DATA_INVALID'), { code: 'PROJECT_DATA_INVALID' })
  return value
}

/** 提升数据世代（迁移/恢复用）：旧基线在新世代全部失效，客户端必须全量重建 */
export function bumpEpoch(root, reason = '') {
  const cur = readEpoch(root)
  const next = cur + 1
  writeAtomic(p.epoch(root), JSON.stringify({ epoch: next, at: Date.now(), reason }))
  return next
}

// ---------- 对象 ----------
/**
 * 流式暂存内容对象。
 *
 * @param {object} o
 * @param {string} o.root
 * @param {string} o.pid 项目 id（仅用于目录组织与上限统计，内容本身全局去重）
 * @param {string} o.hash 客户端声明的 sha256（hex）
 * @param {import('node:stream').Readable|AsyncIterable<Uint8Array>} o.stream
 * @returns {Promise<{ ok: true, hash: string, bytes: number, reused: boolean }
 *                  | { ok: false, code: 'HASH_MISMATCH'|'TOO_LARGE'|'NO_STREAM', bytes?: number }>}
 */
export async function stageObject({ root, pid, hash, stream }) {
  if (!okHash(hash)) return { ok: false, code: 'HASH_MISMATCH' }
  if (!stream) return { ok: false, code: 'NO_STREAM' }
  ensureDirs(root, pid)
  const target = path.join(p.objects(root), `${hash}.bin`)
  // 同内容已存在就不必重传（内容寻址的天然去重）——但**不校验调用方账号**，
  // 归属校验在路由层：否则 A 账号可以用「猜哈希」探测 B 的内容是否存在。
  if (fs.existsSync(target)) {
    const st = fs.statSync(target)
    return { ok: true, hash, bytes: st.size, reused: true }
  }
  const tmp = path.join(root, 'tmp', `${hash}.${process.pid}.${Date.now()}.part`)
  const h = crypto.createHash('sha256')
  let bytes = 0
  let tooLarge = false
  const counter = new (await import('node:stream')).Transform({
    transform(chunk, _enc, cb) {
      bytes += chunk.length
      if (bytes > MAX_OBJECT_BYTES) { tooLarge = true; cb(new Error('TOO_LARGE')); return }
      h.update(chunk)
      cb(null, chunk)
    },
  })
  try {
    await pipeline(stream, counter, fs.createWriteStream(tmp))
  } catch (e) {
    try { fs.unlinkSync(tmp) } catch { /* ignore */ }
    if (tooLarge) return { ok: false, code: 'TOO_LARGE', bytes }
    throw e
  }
  const actual = h.digest('hex')
  if (actual !== hash) {
    // 哈希不符＝传输损坏或被篡改：删掉暂存，绝不让它进对象库
    try { fs.unlinkSync(tmp) } catch { /* ignore */ }
    return { ok: false, code: 'HASH_MISMATCH', bytes }
  }
  fs.renameSync(tmp, target)
  return { ok: true, hash, bytes, reused: false }
}

export function objectPath(root, hash) {
  return path.join(p.objects(root), `${hash}.bin`)
}

export function hasObject(root, hash) {
  return okHash(hash) && fs.existsSync(objectPath(root, hash))
}

// ---------- 状态 ----------
function readState(root, pid, accountId) {
  const st = readJSON(p.state(root, pid), null)
  if (st) {
    if (!Number.isSafeInteger(st.revision) || st.revision < 0 || !Number.isSafeInteger(st.epoch) || st.epoch < 1 ||
      (st.accountId != null && typeof st.accountId !== 'string') ||
      (st.tombs != null && !Array.isArray(st.tombs)) ||
      (st.ops != null && (typeof st.ops !== 'object' || Array.isArray(st.ops)))) {
      throw Object.assign(new Error('PROJECT_DATA_INVALID'), { code: 'PROJECT_DATA_INVALID' })
    }
    if (st.revision > 0) {
      const current = readManifest(root, pid, st.revision)
      if (!current) throw Object.assign(new Error('PROJECT_DATA_MISSING'), { code: 'PROJECT_DATA_MISSING' })
      if (current.protocol !== PROTOCOL_VERSION || current.revision !== st.revision ||
        typeof st.snapshotId !== 'string' || !st.snapshotId || current.snapshotId !== st.snapshotId ||
        Boolean(current.deleted) !== Boolean(st.deletedAt)) {
        throw Object.assign(new Error('PROJECT_DATA_INVALID'), { code: 'PROJECT_DATA_INVALID' })
      }
    }
    return st
  }
  let names
  try { names = fs.readdirSync(p.manifests(root, pid)) } catch (error) {
    if (error?.code !== 'ENOENT') throw Object.assign(new Error('PROJECT_DATA_READ_FAILED'), { code: 'PROJECT_DATA_READ_FAILED' })
    names = []
  }
  if (names.some(name => /^\d+\.json$/.test(name))) {
    throw Object.assign(new Error('PROJECT_DATA_MISSING'), { code: 'PROJECT_DATA_MISSING' })
  }
  return { protocol: PROTOCOL_VERSION, accountId, revision: 0, snapshotId: '', epoch: readEpoch(root), tombs: [], ops: {} }
}

/** 读取项目对外状态（不含幂等表细节） */
export function getProjectState(root, pid, accountId) {
  const st = readState(root, pid, accountId)
  return {
    revision: st.revision,
    snapshotId: st.snapshotId,
    epoch: st.epoch,
    tombstoneCount: (st.tombs || []).length,
    // 回收站标记：客户端据此区分"云端没有这本"与"云端把它放进了回收站"
    deleted: !!st.deletedAt,
    deletedAt: st.deletedAt || 0,
  }
}

export function readManifest(root, pid, rev) {
  const file = path.join(p.manifests(root, pid), `${rev}.json`)
  const manifest = readJSON(file, null)
  if (manifest && (manifest.protocol !== PROTOCOL_VERSION || manifest.revision !== rev ||
    typeof manifest.snapshotId !== 'string' || !manifest.snapshotId ||
    (manifest.objects != null && !Array.isArray(manifest.objects)) ||
    (manifest.assets != null && !Array.isArray(manifest.assets)))) {
    throw Object.assign(new Error('PROJECT_DATA_INVALID'), { code: 'PROJECT_DATA_INVALID' })
  }
  return manifest
}

/** 当前有效墓碑（已按 TTL 清理） */
export function effectiveTombstones(root, pid, now = Date.now()) {
  const st = readState(root, pid, '')
  return (st.tombs || []).filter((t) => now - (t.deletedAt || 0) <= TOMBSTONE_TTL_MS)
}

/**
 * 提交一次快照。
 *
 * 调用前提：manifest 里列出的所有 `objects[].hash` 都已 `stageObject` 成功。
 *
 * @returns {{ ok: true, revision: number, snapshotId: string, replayed?: boolean }
 *          | { ok: false, code: string, revision?: number, missing?: string[] }}
 */
export function commitProjectSnapshot({ root, pid, accountId, opId, baseRevision, manifest, now = Date.now() }) {
  if (!pid || !accountId || !opId) return { ok: false, code: 'BAD_REQUEST' }
  if (!manifest || manifest.protocol !== PROTOCOL_VERSION) return { ok: false, code: 'PROTOCOL_UNSUPPORTED' }
  ensureDirs(root, pid)
  const lock = acquireProjectLock(root, pid)
  try {
    const st = readState(root, pid, accountId)

    // 归属：同一云端作品只能被一个账号写（路由层也校验，这里是第二道）
    if (st.accountId && st.accountId !== accountId) return { ok: false, code: 'FORBIDDEN' }

    // 幂等：同一 opId 必须返回**当时**的结果，不能重新发布
    const seen = st.ops?.[opId]
    if (seen) return { ok: true, revision: seen.revision, snapshotId: seen.snapshotId, replayed: true }

    // 世代：服务器从备份恢复/迁移后，旧基线一律失效
    const epoch = readEpoch(root)
    if (st.epoch !== epoch) return { ok: false, code: 'EPOCH_STALE', revision: st.revision }

    if (Number(baseRevision) !== st.revision) {
      return { ok: false, code: 'BASELINE_MISMATCH', revision: st.revision }
    }

    // 对象齐备性：缺一个就不提交（避免发布出「manifest 指向不存在内容」的版本）
    const missing = []
    for (const o of manifest.objects || []) if (!hasObject(root, o.hash)) missing.push(o.hash)
    for (const a of manifest.assets || []) if (!hasObject(root, a.hash)) missing.push(a.hash)
    if (missing.length) return { ok: false, code: 'OBJECT_MISSING', missing }

    const nextRev = st.revision + 1
    const snapshotId = sha256(Buffer.from(JSON.stringify({
      protocol: PROTOCOL_VERSION, pid, revision: nextRev, objects: manifest.objects || [], assets: manifest.assets || [],
    }), 'utf8'))

    // 1) manifest 先落（此前任何失败都只留下无害的孤儿文件）
    writeAtomic(path.join(p.manifests(root, pid), `${nextRev}.json`), JSON.stringify({ ...manifest, revision: nextRev, snapshotId }))

    // 2) 墓碑并入（不是替换）：新提交只带「本次删了谁」，历史墓碑要继续有效
    const merged = mergeTombstones(st.tombs || [], manifest.tombstones || [], now)

    // 3) 幂等表：保留期内有效，超出按时间清理
    const ops = pruneOps(st.ops || {}, now)
    ops[opId] = { revision: nextRev, snapshotId, at: now }

    // 4) **提交点**：一次写入同时推进 revision 与幂等记录
    const next = {
      protocol: PROTOCOL_VERSION, accountId, revision: nextRev, snapshotId,
      epoch, tombs: merged, ops,
    }
    writeAtomic(p.state(root, pid), JSON.stringify(next))
    // 发布之后顺手清历史：清理失败**不能**影响本次提交（提交已经生效了）
    try { pruneRevisions(root, pid, { now }) } catch { /* 清理是维护动作，不影响提交结果 */ }
    return { ok: true, revision: nextRev, snapshotId }
  } finally {
    lock.release()
  }
}

function pruneOps(ops, now) {
  const out = {}
  for (const [k, v] of Object.entries(ops)) {
    if (v && now - (v.at || 0) <= OP_TTL_MS) out[k] = v
  }
  return out
}

function mergeTombstones(oldList, newList, now) {
  const key = (t) => `${t.kind}:${t.id}`
  const map = new Map()
  for (const t of oldList) {
    if (now - (t.deletedAt || 0) > TOMBSTONE_TTL_MS) continue // 过期墓碑不再参与
    map.set(key(t), t)
  }
  for (const t of newList) {
    if (!t || !t.kind || !t.id) continue
    const prev = map.get(key(t))
    // 同一条被删两次取**更早**的删除时间：复活判定要保守，不能因为重复上传把时间往后推
    if (!prev || (t.deletedAt || 0) < (prev.deletedAt || 0)) map.set(key(t), { kind: t.kind, id: t.id, deletedAt: t.deletedAt || now })
  }
  return [...map.values()]
}

/**
 * 删除整个云端作品：写覆盖式墓碑（不是直接删目录）。
 *
 * 🔴 为什么保留目录：离线设备回来时会带着旧 revision，直接删目录会让它「看起来云端没这本」
 *    从而自动重建一份 —— 那正是「删了复活」。保留 state + 墓碑，设备才会被判成「基线过期」。
 */
export function deleteProject({ root, pid, accountId, opId, now = Date.now(), tombKinds = ['project'] }) {
  if (!pid || !accountId || !opId) return { ok: false, code: 'BAD_REQUEST' }
  ensureDirs(root, pid)
  const lock = acquireProjectLock(root, pid)
  try {
    const st = readState(root, pid, accountId)
    if (st.accountId && st.accountId !== accountId) return { ok: false, code: 'FORBIDDEN' }
    const seen = st.ops?.[opId]
    if (seen) return { ok: true, revision: seen.revision, snapshotId: seen.snapshotId, replayed: true }
    const epoch = readEpoch(root)
    if (st.epoch !== epoch) return { ok: false, code: 'EPOCH_STALE', revision: st.revision }
    const nextRev = st.revision + 1
    const snapshotId = sha256(Buffer.from(`deleted:${pid}:${nextRev}`, 'utf8'))
    writeAtomic(path.join(p.manifests(root, pid), `${nextRev}.json`), JSON.stringify({
      protocol: PROTOCOL_VERSION, deleted: true, revision: nextRev, snapshotId,
    }))
    const ops = pruneOps(st.ops || {}, now)
    ops[opId] = { revision: nextRev, snapshotId, at: now }
    const tombs = mergeTombstones(st.tombs || [], tombKinds.map((kind) => ({ kind, id: pid, deletedAt: now })), now)
    writeAtomic(p.state(root, pid), JSON.stringify({
      protocol: PROTOCOL_VERSION, accountId, revision: nextRev, snapshotId,
      epoch, tombs, ops, deletedAt: now,
    }))
    return { ok: true, revision: nextRev, snapshotId }
  } finally {
    lock.release()
  }
}

/**
 * 从回收站恢复一本云端作品。
 *
 * 【恢复成什么】删除只写了一条 `deleted:true` 的 manifest，**没有销毁内容版本**。
 * 所以恢复 = 找到删除前的最后一个内容版本，把它复制成一个**新 revision**（新 snapshotId），
 * 并清掉项目级墓碑与 `deletedAt`。
 *
 * 🔴 必须产生新 revision，不能把删除版直接删掉「退回去」：
 *   离线设备手里可能还握着删除版的 revision，凭空倒退会让它判成"云端回滚"，
 *   或者更糟 —— 用旧基线提交成功，把别人的版本盖掉。
 * 🔴 只清 `kind==='project'` 的墓碑：记录级墓碑（删掉的章节等）是事实，恢复整本书不等于撤销它们。
 * 🔴 找不到内容版就如实失败（`NO_CONTENT_TO_RESTORE`），不假装恢复出一本空书。
 */
export function restoreProject({ root, pid, accountId, opId, now = Date.now() }) {
  if (!pid || !accountId || !opId) return { ok: false, code: 'BAD_REQUEST' }
  ensureDirs(root, pid)
  const lock = acquireProjectLock(root, pid)
  try {
    const st = readState(root, pid, accountId)
    if (st.accountId && st.accountId !== accountId) return { ok: false, code: 'FORBIDDEN' }

    // 幂等：同一 opId 返回当时的结果
    const seen = st.ops?.[opId]
    if (seen) return { ok: true, revision: seen.revision, snapshotId: seen.snapshotId, replayed: true }

    if (!st.deletedAt) return { ok: false, code: 'NOT_DELETED' }

    const epoch = readEpoch(root)
    if (st.epoch !== epoch) return { ok: false, code: 'EPOCH_STALE', revision: st.revision }

    // 删除版是当前 revision；往下找第一个内容版本
    let content = null
    let contentRev = 0
    for (let rev = st.revision - 1; rev >= 1; rev--) {
      const m = readManifest(root, pid, rev)
      if (m && !m.deleted) { content = m; contentRev = rev; break }
    }
    if (!content) return { ok: false, code: 'NO_CONTENT_TO_RESTORE', revision: st.revision }

    const nextRev = st.revision + 1
    const snapshotId = sha256(Buffer.from(`restored:${pid}:${nextRev}:${contentRev}`, 'utf8'))
    writeAtomic(path.join(p.manifests(root, pid), `${nextRev}.json`), JSON.stringify({
      ...content,
      revision: nextRev,
      snapshotId,
      deleted: false,
      restoredFrom: contentRev,
    }))

    const ops = pruneOps(st.ops || {}, now)
    ops[opId] = { revision: nextRev, snapshotId, at: now }
    const tombs = (st.tombs || []).filter((t) => !(t.kind === 'project' && String(t.id) === String(pid)))

    writeAtomic(p.state(root, pid), JSON.stringify({
      protocol: PROTOCOL_VERSION, accountId,
      revision: nextRev, snapshotId,
      epoch, tombs, ops, deletedAt: 0,
    }))
    return { ok: true, revision: nextRev, snapshotId, restoredFrom: contentRev }
  } finally {
    lock.release()
  }
}

/** 统计目录字节（purge 时告诉用户"释放了多少元数据/清单占用"） */
function dirBytes(dir) {
  let n = 0
  let ents = []
  try { ents = fs.readdirSync(dir, { withFileTypes: true }) } catch { return 0 }
  for (const ent of ents) {
    const f = path.join(dir, ent.name)
    if (ent.isDirectory()) n += dirBytes(f)
    else { try { n += fs.statSync(f).size } catch { /* 刚被清掉 */ } }
  }
  return n
}

/**
 * 彻底删除一本云端作品（回收站里的"永久删除"）。
 *
 * 🔴 只允许**已进回收站**的作品（`deletedAt` 非 0）：绕过回收站直接物理删，会让
 *    离线设备手里的旧基线既没有墓碑、也没有版本可比对 —— 那正是"删了复活"的温床。
 * 🔴 **不删共享对象库**：内容寻址对象可能仍被其他项目/其他版本引用。项目目录（manifest/state）
 *    删掉后，对象交给 `object-gc` 按引用与宽限期回收 —— 在这里顺手删＝赌命。
 * 🔴 删除后索引条目一并移除（由路由层做，因为索引不在本模块）。配额随之释放，
 *    但磁盘空间要等 GC；界面文案必须说清这两件事不是同一时刻。
 */
export function purgeProject({ root, pid, accountId, updateIndex }) {
  if (!pid || !accountId) return { ok: false, code: 'BAD_REQUEST' }
  const lock = acquireProjectLock(root, pid)
  try {
    const st = readState(root, pid, accountId)
    if (st.accountId && st.accountId !== accountId) return { ok: false, code: 'FORBIDDEN' }
    if (!st.deletedAt) return { ok: false, code: 'NOT_DELETED' }
    if (typeof updateIndex !== 'function') return { ok: false, code: 'INDEX_UPDATE_REQUIRED' }
    const dir = p.project(root, pid)
    const removedBytes = dirBytes(dir)
    const pendingRoot = path.join(root, 'purge-pending')
    const pending = path.join(pendingRoot, pid)
    fs.mkdirSync(pendingRoot, { recursive: true })
    if (fs.existsSync(pending)) throw Object.assign(new Error('PROJECT_DATA_RECOVERY_REQUIRED'), { code: 'PROJECT_DATA_RECOVERY_REQUIRED' })
    try { fs.renameSync(dir, pending) } catch (e) {
      return { ok: false, code: 'DELETE_FAILED', error: e && e.message ? String(e.message) : '删除失败' }
    }
    try { updateIndex() } catch (error) {
      try { fs.renameSync(pending, dir) } catch {
        throw Object.assign(new Error('PROJECT_DATA_RECOVERY_REQUIRED'), { code: 'PROJECT_DATA_RECOVERY_REQUIRED' })
      }
      throw error
    }
    try { fs.rmSync(pending, { recursive: true, force: true }) } catch { /* 保留隔离目录供核对 */ }
    return { ok: true, removedBytes }
  } finally {
    lock.release()
  }
}

/** 统计用：对象库总字节（配额校验用；不做全量扫描时由调用方缓存） */
export function objectsBytes(root) {
  let total = 0
  const dir = p.objects(root)
  let names = []
  try { names = fs.readdirSync(dir) } catch { return 0 }
  for (const n of names) {
    try { total += fs.statSync(path.join(dir, n)).size } catch { /* ignore */ }
  }
  return total
}

// ---------- 历史版本（P2-5）----------
/**
 * 每个项目**无条件保留**的最新版本数。
 * 🔴 高频自动同步下不能只靠时间窗口：20 秒一版时，30 天能堆出几千版、数 GB 对象。
 *    条数封顶负责兜底，按天保留负责给作者留可回看的节点。
 */
export const REVISION_KEEP = 20
/** 在「最近 KEEP 版」之外，再按自然日保留每天最新一版，保留天数。 */
export const REVISION_DAILY_KEEP_DAYS = 30

/**
 * 列出该项目的版本（新→旧）。
 * @returns {{ revision: number, deleted: boolean, at: number }[]}
 */
export function listRevisions(root, pid) {
  const dir = p.manifests(root, pid)
  let names = []
  try { names = fs.readdirSync(dir) } catch { return [] }
  const revs = names
    .map((n) => /^(\d+)\.json$/.exec(n))
    .filter(Boolean)
    .map((m) => Number(m[1]))
    .sort((a, b) => b - a)
  return revs.map((rev) => {
    const m = readManifest(root, pid, rev)
    // 🔴 `at` 取**文件 mtime**，不取 manifest 里的 `createdAt`：
    //    后者是客户端填的，一个乱填的值就能让清理逻辑判错（把别人的历史当"很旧"删掉）。
    let at = 0
    try { at = fs.statSync(path.join(dir, `${rev}.json`)).mtimeMs } catch { /* 刚被清理 */ }
    return { revision: rev, deleted: !!(m && m.deleted), at }
  })
}

/**
 * 收集一个项目**所有保留版本**引用的对象（按哈希去重，按磁盘真实字节计）。
 *
 * 🔴 配额必须看这里，而不是只看当前 revision：历史版本仍可被读取/恢复，
 *    它们的对象也确实占着盘。只算当前快照会让 4 KB 的“已用”对应几 GB 的磁盘。
 * 🔴 任何 manifest 读不出来就拒绝统计（抛错），不能静默少算后放行超配额提交。
 */
export function collectProjectObjects(root, pid) {
  const dir = p.manifests(root, pid)
  let names = []
  try { names = fs.readdirSync(dir) } catch (error) {
    if (error?.code === 'ENOENT') return { objects: [], bytes: 0 }
    throw Object.assign(new Error('PROJECT_DATA_READ_FAILED'), { code: 'PROJECT_DATA_READ_FAILED' })
  }
  const seen = new Map()
  for (const name of names) {
    const match = /^(\d+)\.json$/.exec(name)
    if (!match) continue
    const manifest = readManifest(root, pid, Number(match[1]))
    if (!manifest) throw Object.assign(new Error('PROJECT_DATA_INVALID'), { code: 'PROJECT_DATA_INVALID' })
    for (const o of [...(manifest.objects || []), ...(manifest.assets || [])]) {
      if (!o || !okHash(o.hash)) throw Object.assign(new Error('PROJECT_DATA_INVALID'), { code: 'PROJECT_DATA_INVALID' })
      if (seen.has(o.hash)) continue
      let bytes = 0
      try { bytes = fs.statSync(objectPath(root, o.hash)).size } catch { bytes = Number(o.bytes) || 0 }
      seen.set(o.hash, bytes)
    }
  }
  const objects = [...seen.entries()].map(([hash, bytes]) => ({ hash, bytes }))
  return { objects, bytes: objects.reduce((n, o) => n + o.bytes, 0) }
}

/** 删掉指向已裁掉版本的幂等记录，避免重放一个 manifest 已不存在的 revision。 */
function pruneOpsForMissingRevisions(root, pid) {
  const state = readJSON(p.state(root, pid), null)
  if (!state || !state.ops || typeof state.ops !== 'object') return 0
  const remaining = new Set(listRevisions(root, pid).map((r) => r.revision))
  let removed = 0
  for (const [opId, value] of Object.entries(state.ops)) {
    if (value && remaining.has(value.revision)) continue
    delete state.ops[opId]
    removed++
  }
  if (removed) writeAtomic(p.state(root, pid), JSON.stringify(state))
  return removed
}

/**
 * 清理历史版本。
 *
 * 保留规则：
 *   1. **最新一版永远保留**；
 *   2. 最近 `keep` 版无条件保留；
 *   3. 最近 `dailyDays` 天内，每天保留最新一版。
 *
 * 🔴 旧实现要求「超出 KEEP 条 **且** 超过 30 天」才删：高频自动同步下，
 *    30 天内就能堆出几千版、数 GB 对象，而 30 天后如果作者不再提交，
 *    清理函数根本不会被调用（它只挂在提交之后）。所以条数封顶必须独立于时间。
 * 🔴 只删 manifest，不删对象：对象可能仍被其他保留版本引用，交给 `objectGc` 扫完再回收。
 */
export function pruneRevisions(root, pid, {
  keep = REVISION_KEEP, dailyDays = REVISION_DAILY_KEEP_DAYS, now = Date.now(), dryRun = false,
} = {}) {
  const all = listRevisions(root, pid)
  if (all.length <= 1) return { removed: 0, kept: all.length, opsRemoved: 0 }
  const keepSet = new Set()
  for (let i = 0; i < all.length && i < Math.max(0, keep); i++) keepSet.add(all[i].revision)
  const dailyMs = Math.max(0, dailyDays) * 24 * 60 * 60 * 1000
  if (dailyMs > 0) {
    const seenDays = new Set()
    for (const r of all) {
      if (!r.at || now - r.at > dailyMs) continue
      const day = new Date(r.at).toISOString().slice(0, 10)
      if (seenDays.has(day)) continue
      seenDays.add(day)
      keepSet.add(r.revision)
    }
  }
  keepSet.add(all[0].revision)
  let removed = 0
  for (const r of all) {
    if (keepSet.has(r.revision)) continue
    if (dryRun) { removed++; continue }
    try {
      fs.unlinkSync(path.join(p.manifests(root, pid), `${r.revision}.json`))
      removed++
    } catch { /* 已被别的进程清掉 */ }
  }
  const opsRemoved = dryRun || !removed ? 0 : pruneOpsForMissingRevisions(root, pid)
  return { removed, kept: all.length - removed, opsRemoved }
}

/**
 * 对账号下所有项目执行历史裁剪。调用方必须已经持有账号写锁。
 * 单个项目失败只记录，不阻断其他项目；对象回收仍由 `objectGc` 单独负责。
 */
export function pruneAllRevisions(accountRoot, opts = {}) {
  const dir = p.projects(accountRoot)
  let entries = []
  try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch (error) {
    if (error?.code === 'ENOENT') return { projects: 0, removed: 0, opsRemoved: 0, errors: [] }
    throw Object.assign(new Error('PROJECT_DATA_READ_FAILED'), { code: 'PROJECT_DATA_READ_FAILED' })
  }
  let projects = 0, removed = 0, opsRemoved = 0
  const errors = []
  for (const entry of entries) {
    if (!entry.isDirectory() || !/^[A-Za-z0-9_-]+$/.test(entry.name)) continue
    projects++
    let lock
    try { lock = acquireProjectLock(accountRoot, entry.name) } catch (error) {
      errors.push({ pid: entry.name, error: error?.message ? String(error.message) : String(error) })
      continue
    }
    try {
      const result = pruneRevisions(accountRoot, entry.name, opts)
      removed += result.removed
      opsRemoved += result.opsRemoved
    } catch (error) {
      errors.push({ pid: entry.name, error: error?.message ? String(error.message) : String(error) })
    } finally {
      lock.release()
    }
  }
  return { projects, removed, opsRemoved, errors }
}
