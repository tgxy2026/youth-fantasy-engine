/**
 * 零依赖 ZIP 只读解析器（4.0.6 · T1.2 从 docxImport.ts 抽出复用给 epubImport.ts）
 *
 * 仅依赖浏览器 / Node 标准 API（DataView、TextDecoder、DecompressionStream）。
 * 含防 zip bomb 总解压字节上限与加密条目检测。
 */

const dec = new TextDecoder('utf-8')

const EOCD_SIG = 0x06054b50
const CEN_SIG = 0x02014b50
const LOC_SIG = 0x04034b50

/** 默认单条目解压上限（32 MB） */
export const DEFAULT_MAX_ENTRY_BYTES = 32 * 1024 * 1024
/** 默认整包总解压上限（50 MB，防止 zip bomb） */
export const DEFAULT_MAX_TOTAL_BYTES = 50 * 1024 * 1024

export interface ZipEntry {
  name: string
  method: number
  flags: number
  compSize: number
  uncompSize: number
  localOffset: number
}

/** 从尾部往前找 EOCD（结尾可能带最长 64KB 的 zip 注释） */
export function findEocd(dv: DataView): number {
  const min = Math.max(0, dv.byteLength - 22 - 65535)
  for (let i = dv.byteLength - 22; i >= min; i--) {
    if (dv.getUint32(i, true) === EOCD_SIG) return i
  }
  return -1
}

/**
 * 列 zip 条目。优先走中央目录；中央目录缺失时顺序扫描本地头。
 */
export function listZipEntries(buf: Uint8Array): ZipEntry[] {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
  const entries: ZipEntry[] = []
  const eocd = findEocd(dv)
  if (eocd >= 0) {
    const count = dv.getUint16(eocd + 10, true)
    let p = dv.getUint32(eocd + 16, true)
    for (let i = 0; i < count; i++) {
      if (p + 46 > dv.byteLength || dv.getUint32(p, true) !== CEN_SIG) break
      const flags = dv.getUint16(p + 8, true)
      const method = dv.getUint16(p + 10, true)
      const compSize = dv.getUint32(p + 20, true)
      const uncompSize = dv.getUint32(p + 24, true)
      const nameLen = dv.getUint16(p + 28, true)
      const extraLen = dv.getUint16(p + 30, true)
      const commentLen = dv.getUint16(p + 32, true)
      const localOffset = dv.getUint32(p + 42, true)
      if (compSize === 0xffffffff || uncompSize === 0xffffffff || localOffset === 0xffffffff) {
        throw new Error('暂不支持 Zip64 格式的压缩包')
      }
      if (p + 46 + nameLen > dv.byteLength) break
      const name = dec.decode(buf.subarray(p + 46, p + 46 + nameLen))
      entries.push({ name, method, flags, compSize, uncompSize, localOffset })
      p += 46 + nameLen + extraLen + commentLen
    }
    if (entries.length > 0) return entries
  }
  // 兜底：顺序扫本地头
  let p = 0
  while (p + 30 <= dv.byteLength) {
    if (dv.getUint32(p, true) !== LOC_SIG) break
    const flags = dv.getUint16(p + 6, true)
    const method = dv.getUint16(p + 8, true)
    const compSize = dv.getUint32(p + 18, true)
    const uncompSize = dv.getUint32(p + 22, true)
    const nameLen = dv.getUint16(p + 26, true)
    const extraLen = dv.getUint16(p + 28, true)
    if (p + 30 + nameLen > dv.byteLength) break
    const name = dec.decode(buf.subarray(p + 30, p + 30 + nameLen))
    const dataStart = p + 30 + nameLen + extraLen
    entries.push({ name, method, flags, compSize, uncompSize, localOffset: p })
    if (compSize === 0 || (flags & 0x08) !== 0) break
    p = dataStart + compSize
  }
  return entries
}

/** 取某个条目的原始（可能已压缩）字节 */
export function readZipRaw(buf: Uint8Array, e: ZipEntry, formatLabel = 'zip'): Uint8Array {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
  const p = e.localOffset
  if (p + 30 > dv.byteLength || dv.getUint32(p, true) !== LOC_SIG) {
    throw new Error(`${formatLabel} 结构异常：本地文件头签名不符`)
  }
  if ((e.flags & 0x1) !== 0) {
    throw new Error(`${formatLabel} 文件已加密，暂不支持直接读取`)
  }
  const nameLen = dv.getUint16(p + 26, true)
  const extraLen = dv.getUint16(p + 28, true)
  const start = p + 30 + nameLen + extraLen
  const end = start + e.compSize
  if (end > buf.byteLength) {
    throw new Error(`${formatLabel} 结构异常：条目数据越界`)
  }
  return buf.subarray(start, end)
}

/** raw deflate 解压（带流式字节上限，防 zip bomb） */
export async function inflateRaw(
  data: Uint8Array,
  maxBytes: number = DEFAULT_MAX_ENTRY_BYTES,
): Promise<Uint8Array> {
  const ds = new DecompressionStream('deflate-raw')
  const writer = ds.writable.getWriter()
  const writePromise = writer.write(data as unknown as BufferSource).then(() => writer.close())
  const reader = ds.readable.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel()
        throw new Error(`解压内容超出安全上限（${Math.round(maxBytes / 1048576)} MB），已中止`)
      }
      chunks.push(value)
    }
    await writePromise
  } catch (err) {
    await writer.abort(err).catch(() => undefined)
    await writePromise.catch(() => undefined)
    throw err
  }
  const out = new Uint8Array(total)
  let offset = 0
  for (const c of chunks) {
    out.set(c, offset)
    offset += c.byteLength
  }
  return out
}

/** 读取条目原始字节（method 0 直接读，method 8 解压） */
export async function readZipEntryBytes(
  buf: Uint8Array,
  e: ZipEntry,
  options?: { maxBytes?: number; formatLabel?: string },
): Promise<Uint8Array> {
  const label = options?.formatLabel ?? 'zip'
  const maxBytes = options?.maxBytes ?? DEFAULT_MAX_ENTRY_BYTES
  if (e.uncompSize > maxBytes) {
    throw new Error(`${label} 单文件解压后超过安全上限（${Math.round(maxBytes / 1048576)} MB）`)
  }
  const raw = readZipRaw(buf, e, label)
  if (e.method === 0) {
    if (raw.byteLength > maxBytes) {
      throw new Error(`${label} 单文件超过安全上限（${Math.round(maxBytes / 1048576)} MB）`)
    }
    return raw
  }
  if (e.method === 8) return inflateRaw(raw, maxBytes)
  throw new Error(`${label} 里的压缩方式不支持（method ${e.method}）`)
}

/** 读取条目 UTF-8 文本 */
export async function readZipEntryText(
  buf: Uint8Array,
  e: ZipEntry,
  options?: { maxBytes?: number; formatLabel?: string },
): Promise<string> {
  return dec.decode(await readZipEntryBytes(buf, e, options))
}
