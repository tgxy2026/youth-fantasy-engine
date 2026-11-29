/**
 * 向量二进制线帧编解码器（`YFEV` v1；浏览器与 Node 共用，零 base64 膨胀；3.8.0 · Phase S4-3）
 *
 * 线格式（与 `scripts/storage/vecRoutes.mjs` 逐字节对称）：
 *   [0..3]  'YFEV'
 *   [4]     version = 1
 *   [5]     flags = 0
 *   [6..9]  recordCount (uint32 LE)
 *   per record:
 *     [0..3] metaJsonBytesLen (uint32 LE)
 *     [4..7] vecRawBytesLen (uint32 LE)
 *     [metaJsonUtf8]
 *     [vecRawBytes]
 *
 * 🔴 `vec` 还原必须使用 `.slice().buffer` 切出独立非共享 ArrayBuffer（避免底层大 Buffer 串写）。
 */
import type { VecBasis, VecKind, VecRow } from '@/lib/semantic/store'

const MAGIC = [0x59, 0x46, 0x45, 0x56] // 'YFEV'
const encoder = new TextEncoder()
const decoder = new TextDecoder()

interface WireMeta {
  id: string
  projectId: string
  refKey: string
  kind: VecKind
  refId: string
  chunkIdx: number
  text: string
  title: string
  hash: string
  dim: number
  model: string
  secret: boolean
  basis?: VecBasis
  updatedAt: number
}

function toExactUint8(buf: ArrayBuffer): Uint8Array {
  if (ArrayBuffer.isView(buf)) {
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
  }
  return new Uint8Array(buf)
}

export function encodeVecWire(rows: readonly VecRow[]): Uint8Array {
  const encoded: { meta: Uint8Array; vec: Uint8Array }[] = []
  let total = 10
  for (const r of rows) {
    const metaObj: WireMeta = {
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
    }
    const meta = encoder.encode(JSON.stringify(metaObj))
    const vec = toExactUint8(r.vec)
    encoded.push({ meta, vec })
    total += 8 + meta.byteLength + vec.byteLength
  }

  const out = new Uint8Array(total)
  const view = new DataView(out.buffer)
  out.set(MAGIC, 0)
  out[4] = 1
  out[5] = 0
  view.setUint32(6, encoded.length, true)

  let off = 10
  for (const item of encoded) {
    view.setUint32(off, item.meta.byteLength, true)
    view.setUint32(off + 4, item.vec.byteLength, true)
    off += 8
    out.set(item.meta, off)
    off += item.meta.byteLength
    out.set(item.vec, off)
    off += item.vec.byteLength
  }
  return out
}

export function decodeVecWire(raw: ArrayBuffer | Uint8Array): VecRow[] {
  const bytes = raw instanceof Uint8Array ? raw : new Uint8Array(raw)
  if (bytes.byteLength < 10) throw new Error('向量二进制数据不完整')
  for (let i = 0; i < 4; i++) {
    if (bytes[i] !== MAGIC[i]) throw new Error('不是有效的 YFEV 向量二进制包')
  }
  if (bytes[4] !== 1) throw new Error(`不支持的向量二进制版本（v${bytes[4]}）`)
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const count = view.getUint32(6, true)

  let off = 10
  const out: VecRow[] = []
  for (let i = 0; i < count; i++) {
    if (off + 8 > bytes.byteLength) throw new Error('向量二进制包头长度截断')
    const metaLen = view.getUint32(off, true)
    const vecLen = view.getUint32(off + 4, true)
    off += 8
    if (off + metaLen + vecLen > bytes.byteLength) throw new Error('向量二进制包正文越界')
    const meta = JSON.parse(decoder.decode(bytes.subarray(off, off + metaLen))) as WireMeta
    off += metaLen
    const vecCopy = bytes.slice(off, off + vecLen).buffer
    off += vecLen
    out.push({ ...meta, vec: vecCopy })
  }
  return out
}

async function pipeCompressionStream(
  stream: CompressionStream | DecompressionStream,
  input: Uint8Array,
): Promise<Uint8Array> {
  // 先挂起 readable 消费再 write/close，避免载荷超过内部水位线时发生背压死锁
  const outPromise = new Response(stream.readable).arrayBuffer()
  const writer = stream.writable.getWriter()
  await writer.write(input as unknown as BufferSource)
  await writer.close()
  return new Uint8Array(await outPromise)
}

/** 可选 gzip 压缩封装（供 `.yfevec` 随行包导入导出使用；无 CompressionStream 环境自动无压缩透传） */
export async function compressYfeVec(wire: Uint8Array): Promise<Uint8Array> {
  if (typeof CompressionStream !== 'function') return wire
  return pipeCompressionStream(new CompressionStream('gzip'), wire)
}

export async function decompressYfeVec(raw: ArrayBuffer | Uint8Array): Promise<Uint8Array> {
  const bytes = raw instanceof Uint8Array ? raw : new Uint8Array(raw)
  // gzip 魔数 0x1f 0x8b
  if (bytes.byteLength >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) {
    if (typeof DecompressionStream !== 'function') throw new Error('当前环境不支持解压 gzip 向量包')
    return pipeCompressionStream(new DecompressionStream('gzip'), bytes)
  }
  return bytes
}
