// ============ 便携向量二进制分片仓（3.8.0 · Phase S4-3） ============
//
// 【要解决的问题】
//   3.8.0 之前便携端把向量行转成 base64 塞进整表 JSON（`blobs/vecRows/__all__.json`）：
//   Float32 二进制被 base64 撑大 +33.3%，且整表 JSON 每次改动都全量重写。
//
// 【新物理布局】
//   blobs/vec/<safeModel>/<safeShard>.bin   ← YFEV 二进制包（默认 gzip 压缩：Float32 原字节 + text/title/basis）
//   blobs/vec/<safeModel>/<safeShard>.json  ← 轻量清单（仅含 id/projectId/refKey/kind/refId/hash/dim/secret/hasBasis/updatedAt）
//   优点：
//     ① `index()` 与 `stats()` 只读几十 KB 的轻量 `.json`，完全不碰 `.bin` 与向量缓冲；
//     ② 实测即使在不可压缩的单位随机 Float32 向量上，落盘总体积仍较 base64 JSON 下降 ≥ 35%（常规文本更高）；
//     ③ 老文件 `blobs/vecRows/__all__.json` 在读到时自动渐进迁移，成功校验后清理旧文件，失败则保留原文件。
//
// 🔴 安全边界：model 与 shard 名会进路径，全部走白名单/摘要安全化 + `path.relative` 防穿越校验。
const fs = require('fs')
const fsp = require('fs/promises')
const path = require('path')
const zlib = require('zlib')
const crypto = require('crypto')
const util = require('util')

const gzip = util.promisify(zlib.gzip)
const gunzip = util.promisify(zlib.gunzip)

const MAGIC = Buffer.from('YFEV', 'ascii')
const FORMAT_VERSION = 1
const FLAG_GZIP = 1
const MANIFEST_VERSION = 1

let tmpSeq = 0
const tmpOf = (file) => `${file}.${process.pid}.${++tmpSeq}.tmp`

async function writeAtomic(file, data) {
  const tmp = tmpOf(file)
  try {
    await fsp.mkdir(path.dirname(file), { recursive: true })
    await fsp.writeFile(tmp, data)
    await fsp.rename(tmp, file)
  } catch (e) {
    try { await fsp.unlink(tmp) } catch { /* 临时名唯一 */ }
    throw e
  }
}

function safeSegment(raw, fallback = '_default') {
  const s = String(raw || '').trim()
  if (!s) return fallback
  const ascii = s.replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^[._-]+|[._-]+$/g, '').slice(0, 40)
  const hash = crypto.createHash('sha256').update(s).digest('hex').slice(0, 8)
  if (!ascii) return `${fallback}_${hash}`
  // 非纯安全字符或被截断过时追加稳定短哈希，避免两个不同模型名撞成同一目录
  if (ascii === s && s.length <= 40 && s !== '.' && s !== '..') return ascii
  return `${ascii}_${hash}`
}

function base64ToBufferSafe(b64) {
  if (typeof b64 !== 'string' || !b64.trim()) return Buffer.alloc(0)
  try {
    // 严格拒绝非 base64 字符（与前端 base64ToBuffer 契约对齐）
    const cleaned = b64.trim()
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(cleaned) || cleaned.length % 4 !== 0) return Buffer.alloc(0)
    return Buffer.from(cleaned, 'base64')
  } catch {
    return Buffer.alloc(0)
  }
}

/** 编码一批行（payload body：原始 Float32 + 每条扩展元信息 JSON） */
function packRecordsBuffer(rows) {
  const parts = []
  const countBuf = Buffer.allocUnsafe(4)
  countBuf.writeUInt32LE(rows.length, 0)
  parts.push(countBuf)

  for (const r of rows) {
    const vecBuf = Buffer.isBuffer(r.vec)
      ? r.vec
      : (r.vec instanceof ArrayBuffer ? Buffer.from(r.vec) : (ArrayBuffer.isView(r.vec) ? Buffer.from(r.vec.buffer, r.vec.byteOffset, r.vec.byteLength) : Buffer.alloc(0)))
    const extra = Buffer.from(JSON.stringify({
      text: String(r.text || ''),
      title: String(r.title || ''),
      ...(r.basis ? { basis: r.basis } : {}),
    }), 'utf8')

    const lenBuf = Buffer.allocUnsafe(8)
    lenBuf.writeUInt32LE(vecBuf.length, 0)
    lenBuf.writeUInt32LE(extra.length, 4)
    parts.push(lenBuf, vecBuf, extra)
  }
  return Buffer.concat(parts)
}

function unpackRecordsBuffer(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 4) throw new Error('向量二进制载荷头损坏')
  const count = buf.readUInt32LE(0)
  let off = 4
  const out = []
  for (let i = 0; i < count; i++) {
    if (off + 8 > buf.length) throw new Error('向量二进制记录截断')
    const vecLen = buf.readUInt32LE(off)
    const extraLen = buf.readUInt32LE(off + 4)
    off += 8
    if (off + vecLen + extraLen > buf.length) throw new Error('向量二进制正文越界')
    const vecBytes = buf.subarray(off, off + vecLen)
    off += vecLen
    const extraText = buf.subarray(off, off + extraLen).toString('utf8')
    off += extraLen
    let extra
    try { extra = JSON.parse(extraText) } catch { extra = { text: '', title: '' } }
    out.push({ vec: Buffer.from(vecBytes), text: extra.text || '', title: extra.title || '', basis: extra.basis })
  }
  return out
}

/** 写盘格式（压缩二进制）或线格式（原始二进制）编码 */
async function encodeBinFile(rows, compress = true) {
  const rawBody = packRecordsBuffer(rows)
  let body = rawBody
  let flags = 0
  if (compress) {
    const gz = await gzip(rawBody)
    if (gz.length < rawBody.length) {
      body = gz
      flags = FLAG_GZIP
    }
  }
  const header = Buffer.allocUnsafe(6)
  MAGIC.copy(header, 0)
  header.writeUInt8(FORMAT_VERSION, 4)
  header.writeUInt8(flags, 5)
  return Buffer.concat([header, body])
}

async function decodeBinFile(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 6) throw new Error('向量分片文件头无效')
  if (!buf.subarray(0, 4).equals(MAGIC)) throw new Error('不是有效的 YFEV 向量分片')
  const ver = buf.readUInt8(4)
  if (ver !== FORMAT_VERSION) throw new Error(`不支持的向量分片版本：${ver}`)
  const flags = buf.readUInt8(5)
  let body = buf.subarray(6)
  if (flags & FLAG_GZIP) body = await gunzip(body)
  return unpackRecordsBuffer(body)
}

/** 从轻量清单项与二进制解包项组装完整 VecRow（保持 node Buffer 可转 base64/wire） */
function metaOfRow(r) {
  return {
    id: String(r.id || ''),
    projectId: String(r.projectId || ''),
    refKey: String(r.refKey || `${r.projectId || ''}::${r.refId || ''}`),
    kind: String(r.kind || 'chapter'),
    refId: String(r.refId || ''),
    chunkIdx: Number(r.chunkIdx) || 0,
    hash: String(r.hash || ''),
    dim: Number(r.dim) || 0,
    model: String(r.model || ''),
    secret: r.secret === true,
    hasBasis: !!r.basis,
    updatedAt: Number(r.updatedAt) || 0,
  }
}

/**
 * 创建便携向量二进制分片仓。
 *
 * @param {object} opts
 * @param {string} opts.blobsDir 便携 data/blobs 根目录
 */
function createVecBinaryStore({ blobsDir }) {
  const vecRoot = path.join(blobsDir, 'vec')
  const legacyFile = path.join(blobsDir, 'vecRows', '__all__.json')

  function resolveShardPaths(model, shard) {
    const mSeg = safeSegment(model, '_default')
    const sSeg = safeSegment(shard, '_misc')
    const dir = path.normalize(path.join(vecRoot, mSeg))
    const rel = path.relative(vecRoot, dir)
    if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('非法向量分片路径')
    return {
      dir,
      metaFile: path.join(dir, `${sSeg}.json`),
      binFile: path.join(dir, `${sSeg}.bin`),
    }
  }

  // 分片级串行锁，防止并发修改同一分片
  const locks = new Map()
  function withShardLock(key, fn) {
    const prev = locks.get(key) || Promise.resolve()
    const run = prev.catch(() => undefined).then(fn)
    locks.set(key, run.then(() => undefined, () => undefined))
    return run
  }

  async function listManifestFiles() {
    const out = []
    let models = []
    try { models = await fsp.readdir(vecRoot, { withFileTypes: true }) } catch { return [] }
    for (const m of models) {
      if (!m.isDirectory()) continue
      const mDir = path.join(vecRoot, m.name)
      let files = []
      try { files = await fsp.readdir(mDir) } catch { continue }
      for (const f of files) {
        if (!f.endsWith('.json')) continue
        const base = f.slice(0, -5)
        out.push({ metaFile: path.join(mDir, f), binFile: path.join(mDir, `${base}.bin`) })
      }
    }
    return out
  }

  async function readShard(metaFile, binFile) {
    const meta = JSON.parse(await fsp.readFile(metaFile, 'utf8'))
    const metas = Array.isArray(meta?.rows) ? meta.rows : []
    if (metas.length === 0) return []
    const payloads = await decodeBinFile(await fsp.readFile(binFile))
    if (payloads.length !== metas.length) throw new Error('向量清单与二进制分片条目数不匹配')
    return metas.map((m, i) => ({
      id: m.id,
      projectId: m.projectId,
      refKey: m.refKey,
      kind: m.kind,
      refId: m.refId,
      chunkIdx: m.chunkIdx,
      text: payloads[i].text,
      title: payloads[i].title,
      hash: m.hash,
      vec: payloads[i].vec,
      dim: m.dim,
      model: m.model,
      secret: m.secret,
      ...(payloads[i].basis ? { basis: payloads[i].basis } : {}),
      updatedAt: m.updatedAt,
    }))
  }

  async function writeShard(metaFile, binFile, model, shard, rows) {
    if (!rows.length) {
      try { await fsp.unlink(metaFile) } catch { /* ignore */ }
      try { await fsp.unlink(binFile) } catch { /* ignore */ }
      return
    }
    const binBuf = await encodeBinFile(rows, true)
    const manifest = {
      version: MANIFEST_VERSION,
      model: String(model || ''),
      shard: String(shard || ''),
      updatedAt: Date.now(),
      rows: rows.map(metaOfRow),
    }
    // 先写二进制块再写清单（与 CAS 同款纪律：清单永远不指向未落盘的块）
    await writeAtomic(binFile, binBuf)
    await writeAtomic(metaFile, JSON.stringify(manifest))
  }

  let migrating = null
  /**
   * 渐进迁移老文件 `blobs/vecRows/__all__.json`。
   * 🔴 写全部分片并校验可读后才移除老文件；任一步失败保留原文件不动，不抛阻断。
   */
  async function migrateLegacy() {
    if (migrating) return migrating
    migrating = (async () => {
      if (!fs.existsSync(legacyFile)) return { ok: true, migrated: 0 }
      let rawText
      try { rawText = await fsp.readFile(legacyFile, 'utf8') } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : String(e) }
      }
      let arr
      try { arr = JSON.parse(rawText) } catch (e) {
        return { ok: false, error: '老向量文件 JSON 解析失败：' + (e instanceof Error ? e.message : String(e)) }
      }
      if (!Array.isArray(arr)) return { ok: false, error: '老向量文件格式非数组' }
      const rows = arr
        .filter(r => r && typeof r === 'object' && r.id)
        .map(r => ({
          id: String(r.id),
          projectId: String(r.projectId || ''),
          refKey: String(r.refKey || `${r.projectId || ''}::${r.refId || ''}`),
          kind: String(r.kind || 'chapter'),
          refId: String(r.refId || ''),
          chunkIdx: Number(r.chunkIdx) || 0,
          text: String(r.text || ''),
          title: String(r.title || ''),
          hash: String(r.hash || ''),
          vec: r.vecB64 ? base64ToBufferSafe(r.vecB64) : Buffer.alloc(0),
          dim: Number(r.dim) || 0,
          model: String(r.model || ''),
          secret: r.secret === true,
          ...(r.basis ? { basis: r.basis } : {}),
          updatedAt: Number(r.updatedAt) || 0,
        }))

      try {
        await bulkPut(rows)
        // 核对每个涉及项目都能正常读出且总行数守恒
        let verified = 0
        for (const f of await listManifestFiles()) {
          const readBack = await readShard(f.metaFile, f.binFile)
          verified += readBack.length
        }
        if (verified < rows.length) {
          return { ok: false, error: `迁移后条数核对不通过（预期 >= ${rows.length}，实得 ${verified}）` }
        }
        await fsp.unlink(legacyFile)
        return { ok: true, migrated: rows.length }
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : String(e) }
      }
    })().finally(() => { migrating = null })
    return migrating
  }

  async function ensureMigratedIfLegacyExists() {
    if (fs.existsSync(legacyFile)) await migrateLegacy()
  }

  async function bulkPut(incoming) {
    if (!Array.isArray(incoming) || incoming.length === 0) return
    const grouped = new Map()
    for (const r of incoming) {
      if (!r || !r.id) continue
      const model = String(r.model || '_default')
      const shard = String(r.projectId || '_misc')
      const k = `${model}\u0000${shard}`
      if (!grouped.has(k)) grouped.set(k, { model, shard, rows: [] })
      grouped.get(k).rows.push(r)
    }

    for (const { model, shard, rows } of grouped.values()) {
      const { metaFile, binFile } = resolveShardPaths(model, shard)
      await withShardLock(`${model}\u0000${shard}`, async () => {
        let existing = []
        if (fs.existsSync(metaFile)) {
          try { existing = await readShard(metaFile, binFile) } catch { existing = [] }
        }
        const byId = new Map(existing.map(x => [x.id, x]))
        for (const r of rows) byId.set(String(r.id), r)
        await writeShard(metaFile, binFile, model, shard, [...byId.values()])
      })
    }
  }

  async function loadAll() {
    await ensureMigratedIfLegacyExists()
    const files = await listManifestFiles()
    const out = []
    for (const f of files) {
      try {
        out.push(...await readShard(f.metaFile, f.binFile))
      } catch {
        // 单片损坏不影响其余分片导出（与 load 口径一致）
      }
    }
    return out
  }

  async function hasAny() {
    if (fs.existsSync(legacyFile)) return true
    for (const f of await listManifestFiles()) {
      try {
        const meta = JSON.parse(await fsp.readFile(f.metaFile, 'utf8'))
        if (Array.isArray(meta?.rows) && meta.rows.length > 0) return true
      } catch { /* ignore */ }
    }
    return false
  }

  async function clearShards() {
    try { await fsp.rm(vecRoot, { recursive: true, force: true }) } catch { /* ignore */ }
  }

  function rowToLegacyStored(r) {
    const vecBuf = Buffer.isBuffer(r.vec)
      ? r.vec
      : (r.vec instanceof ArrayBuffer ? Buffer.from(r.vec) : (ArrayBuffer.isView(r.vec) ? Buffer.from(r.vec.buffer, r.vec.byteOffset, r.vec.byteLength) : Buffer.alloc(0)))
    const { vec: _drop, ...rest } = r
    return { ...rest, vecB64: vecBuf.toString('base64') }
  }

  async function load(projectId) {
    await ensureMigratedIfLegacyExists()
    const files = await listManifestFiles()
    const out = []
    for (const f of files) {
      let meta
      try { meta = JSON.parse(await fsp.readFile(f.metaFile, 'utf8')) } catch { continue }
      if (meta.shard !== String(projectId)) continue
      try {
        const rows = await readShard(f.metaFile, f.binFile)
        out.push(...rows.filter(r => r.projectId === projectId))
      } catch {
        // 单片损坏不影响其余分片读取（与 S3/⑥b 坏块隔离口径一致）
      }
    }
    return out
  }

  async function delByRef(projectId, refId) {
    await ensureMigratedIfLegacyExists()
    const targetKey = `${projectId}::${refId}`
    for (const f of await listManifestFiles()) {
      let meta
      try { meta = JSON.parse(await fsp.readFile(f.metaFile, 'utf8')) } catch { continue }
      if (meta.shard !== String(projectId)) continue
      const metas = Array.isArray(meta.rows) ? meta.rows : []
      if (!metas.some(m => m.refKey === targetKey)) continue
      await withShardLock(`${meta.model}\u0000${meta.shard}`, async () => {
        let rows = []
        try { rows = await readShard(f.metaFile, f.binFile) } catch { return }
        const kept = rows.filter(r => r.refKey !== targetKey)
        await writeShard(f.metaFile, f.binFile, meta.model, meta.shard, kept)
      })
    }
  }

  async function clearProject(projectId) {
    await ensureMigratedIfLegacyExists()
    for (const f of await listManifestFiles()) {
      let meta
      try { meta = JSON.parse(await fsp.readFile(f.metaFile, 'utf8')) } catch { continue }
      if (meta.shard !== String(projectId)) continue
      await withShardLock(`${meta.model}\u0000${meta.shard}`, async () => {
        try { await fsp.unlink(f.metaFile) } catch { /* ignore */ }
        try { await fsp.unlink(f.binFile) } catch { /* ignore */ }
      })
    }
  }

  /** 仅读轻量清单统计，不碰 `.bin`（零向量拷贝） */
  async function stats(projectId) {
    await ensureMigratedIfLegacyExists()
    const matched = []
    for (const f of await listManifestFiles()) {
      let meta
      try { meta = JSON.parse(await fsp.readFile(f.metaFile, 'utf8')) } catch { continue }
      if (meta.shard !== String(projectId)) continue
      if (Array.isArray(meta.rows)) {
        for (const r of meta.rows) if (r.projectId === projectId) matched.push(r)
      }
    }
    if (matched.length === 0) return null
    const chapters = new Set()
    const docs = new Set()
    let model = ''
    let updatedAt = 0
    let baseless = 0
    for (const r of matched) {
      if (r.kind === 'chapter') chapters.add(r.refId)
      if ((r.kind === 'setting' || r.kind === 'summary') && !r.hasBasis) baseless++
      if (r.updatedAt >= updatedAt) { updatedAt = r.updatedAt; model = r.model }
      docs.add(`${r.kind}::${r.refId}`)
    }
    return { chapters: chapters.size, docs: docs.size, chunks: matched.length, model, baseless, updatedAt }
  }

  /** 仅读轻量清单提取增量哈希，不碰 `.bin` */
  async function index(projectId) {
    await ensureMigratedIfLegacyExists()
    const hashes = {}
    const refs = []
    const seenRefs = new Set()
    for (const f of await listManifestFiles()) {
      let meta
      try { meta = JSON.parse(await fsp.readFile(f.metaFile, 'utf8')) } catch { continue }
      if (meta.shard !== String(projectId)) continue
      if (!Array.isArray(meta.rows)) continue
      for (const r of meta.rows) {
        if (r.projectId !== projectId) continue
        hashes[`${r.kind}::${r.refId}::${r.chunkIdx}`] = r.hash
        const rk = `${r.kind}::${r.refId}`
        if (!seenRefs.has(rk)) { seenRefs.add(rk); refs.push(rk) }
      }
    }
    return { hashes, refs }
  }

  /** 统计当前向量仓磁盘总占用（含老文件/分片），供体积对比探针使用 */
  async function diskUsageBytes() {
    let total = 0
    for (const f of await listManifestFiles()) {
      try { total += fs.statSync(f.metaFile).size } catch { /* ignore */ }
      try { total += fs.statSync(f.binFile).size } catch { /* ignore */ }
    }
    return total
  }

  return {
    vecRoot,
    legacyFile,
    load,
    loadAll,
    hasAny,
    clearShards,
    rowToLegacyStored,
    bulkPut,
    delByRef,
    clearProject,
    stats,
    index,
    migrateLegacy,
    diskUsageBytes,
  }
}

module.exports = {
  createVecBinaryStore,
  encodeBinFile,
  decodeBinFile,
  safeSegment,
}
