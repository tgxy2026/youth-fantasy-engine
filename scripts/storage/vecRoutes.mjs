/**
 * 便携服务向量二进制路由（3.8.0 · Phase S4-3）
 *
 * 单独成文件原因：`scripts/portable-server.mjs` 已过 1200 行，不再继续堆积路由。
 * 路由前缀 `/api/vec/*`：
 *   GET  /api/vec/load?projectId=...   返回 raw YFEV 二进制帧（零 base64）
 *   POST /api/vec/put                  接收 raw YFEV 二进制帧批量入库
 *   GET  /api/vec/stats?projectId=...  返回 VecStats JSON
 *   GET  /api/vec/index?projectId=...  返回 { hashes, refs } JSON
 *   POST /api/vec/delByRef             { projectId, refId }
 *   POST /api/vec/clearProject         { projectId }
 */
import path from 'node:path'
import fsp from 'node:fs/promises'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { createVecBinaryStore } = require('../../shared/vecBinaryStore.cjs')

const MAGIC = Buffer.from('YFEV', 'ascii')

/** 线帧编码（127.0.0.1 回环免 gzip：浏览器零解压开销，磁盘依然是 gzip 压缩） */
export function encodeWireRows(rows) {
  const parts = []
  const hdr = Buffer.allocUnsafe(10)
  MAGIC.copy(hdr, 0)
  hdr.writeUInt8(1, 4) // version
  hdr.writeUInt8(0, 5) // flags=0 uncompressed wire
  hdr.writeUInt32LE(rows.length, 6)
  parts.push(hdr)

  for (const r of rows) {
    const vecBuf = Buffer.isBuffer(r.vec)
      ? r.vec
      : (r.vec instanceof ArrayBuffer ? Buffer.from(r.vec) : (ArrayBuffer.isView(r.vec) ? Buffer.from(r.vec.buffer, r.vec.byteOffset, r.vec.byteLength) : Buffer.alloc(0)))
    const metaBuf = Buffer.from(JSON.stringify({
      id: r.id,
      projectId: r.projectId,
      refKey: r.refKey,
      kind: r.kind,
      refId: r.refId,
      chunkIdx: r.chunkIdx,
      text: r.text,
      title: r.title,
      hash: r.hash,
      dim: r.dim,
      model: r.model,
      secret: r.secret,
      ...(r.basis ? { basis: r.basis } : {}),
      updatedAt: r.updatedAt,
    }), 'utf8')
    const lens = Buffer.allocUnsafe(8)
    lens.writeUInt32LE(metaBuf.length, 0)
    lens.writeUInt32LE(vecBuf.length, 4)
    parts.push(lens, metaBuf, vecBuf)
  }
  return Buffer.concat(parts)
}

export function decodeWireRows(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 10) throw new Error('向量线帧长度无效')
  if (!buf.subarray(0, 4).equals(MAGIC)) throw new Error('不是有效的 YFEV 向量帧')
  if (buf.readUInt8(4) !== 1) throw new Error('不支持的向量帧版本')
  const count = buf.readUInt32LE(6)
  let off = 10
  const rows = []
  for (let i = 0; i < count; i++) {
    if (off + 8 > buf.length) throw new Error('向量帧记录长度截断')
    const metaLen = buf.readUInt32LE(off)
    const vecLen = buf.readUInt32LE(off + 4)
    off += 8
    if (off + metaLen + vecLen > buf.length) throw new Error('向量帧载荷越界')
    const meta = JSON.parse(buf.subarray(off, off + metaLen).toString('utf8'))
    off += metaLen
    const vec = Buffer.from(buf.subarray(off, off + vecLen))
    off += vecLen
    rows.push({ ...meta, vec })
  }
  return rows
}

/**
 * @param {object} opts
 * @param {string} opts.blobsDir 便携 data/blobs 目录
 * @param {(res:any, code:number, body:any) => void} opts.sendJson
 * @param {(req:any, maxBytes?:number) => Promise<Buffer|null>} opts.readBody
 */
export function createVecRoutes({ blobsDir, sendJson, readBody }) {
  const vecStore = createVecBinaryStore({ blobsDir })
  const MAX_WIRE = 128 * 1024 * 1024

  async function handle(req, res, url) {
    if (!url.startsWith('/api/vec/')) return false
    const u = new URL(url, 'http://127.0.0.1')
    const route = u.pathname

    if (route === '/api/vec/load' && req.method === 'GET') {
      const pid = u.searchParams.get('projectId') || ''
      if (!pid) { sendJson(res, 400, { ok: false, error: '缺少 projectId' }); return true }
      try {
        const rows = await vecStore.load(pid)
        const wire = encodeWireRows(rows)
        res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store' })
        res.end(wire)
      } catch (e) {
        sendJson(res, 500, { ok: false, error: e instanceof Error ? e.message : String(e) })
      }
      return true
    }

    if (route === '/api/vec/put' && req.method === 'POST') {
      const buf = await readBody(req, MAX_WIRE).catch(() => null)
      if (!buf) { sendJson(res, 413, { ok: false, error: '向量载荷超过上限' }); return true }
      try {
        const rows = decodeWireRows(buf)
        await vecStore.bulkPut(rows)
        sendJson(res, 200, { ok: true, count: rows.length })
      } catch (e) {
        sendJson(res, 400, { ok: false, error: e instanceof Error ? e.message : String(e) })
      }
      return true
    }

    if (route === '/api/vec/stats' && req.method === 'GET') {
      const pid = u.searchParams.get('projectId') || ''
      if (!pid) { sendJson(res, 400, { ok: false, error: '缺少 projectId' }); return true }
      const stats = await vecStore.stats(pid)
      sendJson(res, 200, { ok: true, stats })
      return true
    }

    if (route === '/api/vec/index' && req.method === 'GET') {
      const pid = u.searchParams.get('projectId') || ''
      if (!pid) { sendJson(res, 400, { ok: false, error: '缺少 projectId' }); return true }
      const idx = await vecStore.index(pid)
      sendJson(res, 200, { ok: true, ...idx })
      return true
    }

    if (route === '/api/vec/delByRef' && req.method === 'POST') {
      const buf = await readBody(req, 1024 * 1024).catch(() => null)
      if (!buf) { sendJson(res, 413, { ok: false, error: '请求体过大' }); return true }
      let body
      try { body = JSON.parse(buf.toString('utf8')) } catch { sendJson(res, 400, { ok: false, error: 'JSON 无效' }); return true }
      await vecStore.delByRef(String(body?.projectId || ''), String(body?.refId || ''))
      sendJson(res, 200, { ok: true })
      return true
    }

    if (route === '/api/vec/clearProject' && req.method === 'POST') {
      const buf = await readBody(req, 1024 * 1024).catch(() => null)
      if (!buf) { sendJson(res, 413, { ok: false, error: '请求体过大' }); return true }
      let body
      try { body = JSON.parse(buf.toString('utf8')) } catch { sendJson(res, 400, { ok: false, error: 'JSON 无效' }); return true }
      await vecStore.clearProject(String(body?.projectId || ''))
      sendJson(res, 200, { ok: true })
      return true
    }

    if (route === '/api/vec/clearAll' && req.method === 'POST') {
      await vecStore.clearShards()
      try { await fsp.unlink(vecStore.legacyFile) } catch { /* ignore */ }
      sendJson(res, 200, { ok: true })
      return true
    }

    sendJson(res, 405, { ok: false, error: 'method not allowed' })
    return true
  }

  /** 将二进制分片仓聚合为传统 `vecRows/__all__` JSON 文本（仅在 `__all__.json` 不存在且二进制仓非空时返回） */
  async function synthesizedLegacyText() {
    const rows = await vecStore.loadAll()
    if (!rows.length) return null
    return JSON.stringify(rows.map(vecStore.rowToLegacyStored))
  }

  return {
    vecStore,
    handle,
    synthesizedLegacyText,
    clearShards: () => vecStore.clearShards(),
    hasAny: () => vecStore.hasAny(),
    pathResolveCheck: path.basename(blobsDir),
  }
}
