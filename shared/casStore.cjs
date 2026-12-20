// ============ CAS 内容寻址对象仓（Phase S3） ============
//
// 【要解决的问题】S2 之后整库写盘不再是瓶颈，但**备份/快照**仍是「整包原文各存一份」：
//   同一部 100 万字小说做 20 次备份 = 磁盘上 20 份几乎相同的 JSON。加密 `.yfe` 云同步、
//   网盘客户端也会被这份冗余反复上传。
//
// 【做法】把大块载荷拆成**结构分块**，按 SHA-256 存进内容寻址仓，gzip 压缩；
//   清单里只留「块指纹顺序」。同一章没改 ⇒ 它的块内容相同 ⇒ 指纹相同 ⇒ 物理上只有一份。
//      blobs/cas/<2位前缀>/<sha256>.gz      ← 块本体（不可变，写完永不改）
//      blobs/manifests/<store>/<id>.json    ← 清单（这个载荷由哪些块按什么顺序组成）
//
// 🔴 为什么按结构分块而不是固定大小切字节：
//   固定 256KB 切分时，在第一章插入一个字，后面所有块的边界全部错位 ⇒ 20 份备份依然是 20 份。
//   按「数组元素 / 对象字段」边界切，改动只影响它所在的那一块 —— 这才是真正的去重。
//
// 🔴 三条红线：
//   ① **块不可变**：同名块内容必相同，已存在就跳过写入（这也是跨载荷共享的前提）。
//   ② **先块后清单**：清单是「这些块构成一份完整载荷」的唯一凭据；反过来会让 GC 误删在用块。
//   ③ **回收必须两阶段**：先标记（扫全部清单求引用集）再清扫，且只删「未被引用 + 超过宽限期」的块。
//      宽限期挡住的是「块刚写完、清单还没落盘」这段真正危险的窗口。
//
// 🔴 压缩用 gzip 而不是 zstd/brotli：Node 内置 `zlib` 无需原生依赖，
//   而这三端（Electron 主进程 / 便携 Node 服务 / 单测）都要能解。
const path = require('path')
const fs = require('fs')
const fsp = require('fs/promises')
const zlib = require('zlib')
const crypto = require('crypto')
const util = require('util')

/** 异步压缩/解压：载荷可能有几十 MB，同步版会把主进程/服务进程卡住 */
const gzip = util.promisify(zlib.gzip)
const gunzip = util.promisify(zlib.gunzip)

/** 单个块的目标准字节数（结构边界上封顶，不硬切） */
const CHUNK_TARGET = 96 * 1024
/** 单个超长字符串（base64 图片等）按这个长度切片，避免一章图片把整块顶到几 MB */
const LONG_STRING_SLICE = 64 * 1024
/** 默认宽限期：24h 内写过的孤儿块一律不动 */
const DEFAULT_GRACE_MS = 24 * 60 * 60 * 1000
/** 清单版本 */
const MANIFEST_VERSION = 1

// 允许安全的单个内部点号（媒体分片 ID 形如 `media-<projectId>-m<hash>.<len>`），严格拦截 `..`、首尾点号与路径分隔符
const ID_RE = /^[A-Za-z0-9_-](?:[A-Za-z0-9_-]|\.(?=[A-Za-z0-9_-])){0,95}$/
const STORE_RE = /^[A-Za-z0-9_]{1,32}$/

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex')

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

/**
 * 把一份 JSON 对象切成「按结构边界」的文本块。
 * 把返回值按顺序拼起来 = 该对象的**规范化 JSON 文本**（键序沿用解析顺序）。
 *
 * 之所以自己写序列化器而不 `JSON.stringify` 后切：
 *   · 切字符串必然会切到某个块**内部**，那一块的指纹就随前一章变化而变化；
 *   · 自己走一遍才知道「这里是一个完整元素/字段」，可以在此封块。
 */
function splitIntoChunks(value) {
  const chunks = []
  let buf = ''
  const flush = () => { if (buf) { chunks.push(buf); buf = '' } }
  const maybeFlush = () => { if (buf.length >= CHUNK_TARGET) flush() }

  function pushLongString(s) {
    let i = 0
    while (i < s.length) {
      let end = Math.min(i + LONG_STRING_SLICE, s.length)
      if (end < s.length) {
        // 🔴 不切在 UTF-16 代理对中间：切开了再各自编码会变成两个 U+FFFD
        const code = s.charCodeAt(end - 1)
        if (code >= 0xd800 && code <= 0xdbff) end -= 1
      }
      buf += s.slice(i, end)
      i = end
      maybeFlush()
    }
  }

  function walk(v) {
    if (v === null || typeof v !== 'object') {
      const s = JSON.stringify(v)
      if (typeof s !== 'string') return // undefined / function：JSON 里本来就不该出现
      if (s.length > LONG_STRING_SLICE) pushLongString(s)
      else buf += s
      return
    }
    if (Array.isArray(v)) {
      buf += '['
      for (let i = 0; i < v.length; i++) {
        if (i) buf += ','
        walk(v[i])
        maybeFlush() // 元素边界：安全的封块点
      }
      buf += ']'
      return
    }
    buf += '{'
    let first = true
    for (const k of Object.keys(v)) {
      if (!first) buf += ','
      first = false
      buf += JSON.stringify(k) + ':'
      walk(v[k])
      maybeFlush() // 字段边界
    }
    buf += '}'
  }

  walk(value)
  flush()
  return chunks
}

/**
 * 建一个内容寻址仓。
 * @param {object} opts
 * @param {string} opts.root 外置根目录（与 legacy `<root>/<store>/<id>.json` 同一层，通常是 `<数据目录>/blobs`）
 */
function createCasStore({ root }) {
  const casRoot = path.join(root, 'cas')
  const manifestRoot = path.join(root, 'manifests')

  const chunkPath = (hash) => path.join(casRoot, hash.slice(0, 2), `${hash}.gz`)
  const manifestPath = (store, id) => path.join(manifestRoot, store, `${id}.json`)
  /** S2 及以前的物理位置（渐进迁移的源） */
  const legacyPath = (store, id) => path.join(root, store, `${id}.json`)

  const validPath = (store, id) => STORE_RE.test(store) && ID_RE.test(id)

  /**
   * 同一条载荷的写操作串行（进程内）。
   *
   * 🔴 为什么必须有：`migrateLegacy` 是「检查清单不存在 → 写清单」，中间有 await。
   *    若同一 id 恰好在这期间被业务层写入（新清单已落盘），迁移会把**旧内容**盖回去 ——
   *    这是典型的读改写竞态，而且是不可逆的数据回退。
   */
  const idLocks = new Map()
  function withIdLock(store, id, fn) {
    const key = `${store}\0${id}`
    const prev = idLocks.get(key) || Promise.resolve()
    const run = prev.catch(() => {}).then(fn)
    const tail = run.catch(() => {})
    idLocks.set(key, tail)
    void tail.finally(() => { if (idLocks.get(key) === tail) idLocks.delete(key) })
    return run
  }

  /**
   * 读清单并区分「不存在 / 损坏 / 正常」。
   * 🔴 不能把「清单文件在但读不出来」当成不存在：调用方会据此当作空记录覆盖，
   *    或让 GC 把这份清单引用的块全判成孤儿 —— 两者都不可逆。
   */
  function loadManifest(store, id) {
    const file = manifestPath(store, id)
    let raw
    try { raw = fs.readFileSync(file, 'utf-8') } catch (e) {
      if (e && e.code === 'ENOENT') return { missing: true }
      return { invalid: true, error: String(e?.message ?? e) }
    }
    let m
    try { m = JSON.parse(raw) } catch { return { invalid: true, error: '清单 JSON 损坏' } }
    if (!m || typeof m !== 'object' || !Array.isArray(m.chunks)
      || m.chunks.some((h) => typeof h !== 'string' || !/^[a-f0-9]{64}$/.test(h))) {
      return { invalid: true, error: '清单结构损坏' }
    }
    return { manifest: m }
  }

  /** 写一条载荷（text 必须是合法 JSON）。块已存在则复用，不重复落盘。 */
  function write(store, id, text) {
    return withIdLock(store, id, () => writeUnlocked(store, id, text))
  }

  async function writeUnlocked(store, id, text) {
    if (!validPath(store, id)) return { ok: false, error: 'store / id 不合法' }
    let payload
    try { payload = JSON.parse(String(text)) } catch { return { ok: false, error: '内容不是有效 JSON' } }
    const parts = splitIntoChunks(payload)
    const bufs = parts.map(p => Buffer.from(p, 'utf8'))
    const hashes = bufs.map(sha256)
    let stored = 0
    let reused = 0
    try {
      for (let i = 0; i < bufs.length; i++) {
        const file = chunkPath(hashes[i])
        try { await fsp.access(file); reused++; continue } catch { /* 不存在 → 写 */ }
        // 🔴 块本体不可变：写完就不再改；同名块内容必然相同，跳过是正确的「去重」
        await writeAtomic(file, await gzip(bufs[i], { level: 6 }))
        stored++
      }
      const whole = Buffer.concat(bufs)
      const manifest = {
        v: MANIFEST_VERSION,
        store,
        id,
        sha256: sha256(whole),
        size: whole.length,
        chunks: hashes,
        sizes: bufs.map(b => b.length),
        createdAt: Date.now(),
      }
      // 清单最后写（见文件头红线②）
      await writeAtomic(manifestPath(store, id), JSON.stringify(manifest))
      return { ok: true, sha256: manifest.sha256, size: manifest.size, chunks: hashes.length, stored, reused }
    } catch (e) {
      return { ok: false, error: String(e?.message ?? e) }
    }
  }

  /**
   * 拼回原始文本；块缺失/被篡改一律如实报错（绝不返回半份数据）。
   * 🔴 全程异步：一份备份载荷可达几十 MB，同步读会卡住主进程（S2 之前就是这么卡的）。
   */
  async function read(store, id) {
    if (!validPath(store, id)) return { ok: false, error: 'store / id 不合法' }
    const loaded = loadManifest(store, id)
    if (loaded.invalid) {
      return { ok: false, error: `载荷清单已损坏（${loaded.error}）：${store}/${id}`, corruptManifest: true }
    }
    const manifest = loaded.manifest
    if (!manifest) {
      // 老位置兼容：S2 及以前一条一个 JSON 文件
      try {
        const text = await fsp.readFile(legacyPath(store, id), 'utf-8')
        return { ok: true, text, legacy: true }
      } catch (e) {
        if (e && e.code === 'ENOENT') return { ok: false, missing: true }
        return { ok: false, error: String(e?.message ?? e) }
      }
    }
    const bufs = []
    for (const hash of manifest.chunks || []) {
      try {
        bufs.push(await gunzip(await fsp.readFile(chunkPath(hash))))
      } catch (e) {
        return { ok: false, error: `数据块缺失或损坏（${String(hash).slice(0, 8)}）：${String(e?.message ?? e)}`, missingChunk: true }
      }
    }
    const whole = Buffer.concat(bufs)
    if (manifest.sha256 && sha256(whole) !== manifest.sha256) {
      return { ok: false, error: '数据块校验失败（内容与清单指纹不一致）', corrupt: true }
    }
    return { ok: true, text: whole.toString('utf8'), legacy: false }
  }

  /**
   * 把老位置的单文件载荷迁进 CAS，然后删掉老文件。
   * 返回 `{ ok, migrated }`；任何一步失败都保留老文件（下次再试）。
   */
  function migrateLegacy(store, id) {
    if (!validPath(store, id)) return Promise.resolve({ ok: false, error: 'store / id 不合法' })
    // 🔴 在锁内**再查一次**清单：等待锁期间可能已经有新写入落盘，那种情况下绝不能回滚成老内容
    return withIdLock(store, id, () => migrateLegacyUnlocked(store, id))
  }

  async function migrateLegacyUnlocked(store, id) {
    const loaded = loadManifest(store, id)
    // 已迁过（或有更新的写入）就跳过；清单损坏时更不能拿老内容覆盖它
    if (loaded.manifest) return { ok: true, migrated: false }
    if (loaded.invalid) return { ok: false, migrated: false, error: `清单损坏，未迁移：${loaded.error}` }
    let text
    try { text = await fsp.readFile(legacyPath(store, id), 'utf-8') } catch {
      return { ok: true, migrated: false } // 本来就没有
    }
    const r = await writeUnlocked(store, id, text)
    if (!r.ok) return { ok: false, error: r.error, migrated: false }
    // 清单写成功才允许删老文件：删除不可逆，宁可留一份重复也不能删早了
    try { await fsp.unlink(legacyPath(store, id)) } catch { /* 下次再删 */ }
    return { ok: true, migrated: true }
  }

  /** 删一条载荷：只删清单，块留给 GC（可能还被别的载荷引用着） */
  function remove(store, id) {
    if (!validPath(store, id)) return Promise.resolve({ ok: false, error: 'store / id 不合法' })
    return withIdLock(store, id, () => removeUnlocked(store, id))
  }

  async function removeUnlocked(store, id) {
    try {
      try { await fsp.unlink(manifestPath(store, id)) } catch (e) { if (!e || e.code !== 'ENOENT') throw e }
      // 老位置的残留也一并清（同一条载荷可能两种形态并存）
      try { await fsp.unlink(legacyPath(store, id)) } catch { /* 不存在 */ }
      return { ok: true }
    } catch (e) {
      return { ok: false, error: String(e?.message ?? e) }
    }
  }

  /** 列出某 store 的全部载荷 id（清单 + 老位置，去重） */
  function listIds(store) {
    if (!STORE_RE.test(store)) return { ok: false, error: 'store 不合法', ids: [] }
    const ids = new Set()
    try {
      for (const f of fs.readdirSync(path.join(manifestRoot, store))) {
        if (f.endsWith('.json')) ids.add(f.slice(0, -5))
      }
    } catch { /* 还没有 */ }
    try {
      for (const f of fs.readdirSync(path.join(root, store))) {
        if (f.endsWith('.json')) ids.add(f.slice(0, -5))
      }
    } catch { /* 还没有 */ }
    return { ok: true, ids: [...ids].filter(x => ID_RE.test(x)) }
  }

  /**
   * 校验一条载荷的完整性（**只读**，不解压全部内容也能定位缺块）。
   * 供 `backupDrill` 使用：能说清「缺了 2 个数据块」而不是笼统的「载荷丢失」。
   */
  function verify(store, id) {
    if (!validPath(store, id)) return { ok: false, error: 'store / id 不合法' }
    const loaded = loadManifest(store, id)
    if (loaded.invalid) {
      return { ok: false, chunks: 0, missing: 0, corruptManifest: true, error: `清单损坏：${loaded.error}` }
    }
    const manifest = loaded.manifest
    if (!manifest) {
      if (fs.existsSync(legacyPath(store, id))) return { ok: true, legacy: true, chunks: 0, missing: 0 }
      return { ok: false, missing: true, error: '载荷不存在' }
    }
    let missing = 0
    for (const hash of manifest.chunks || []) {
      if (!fs.existsSync(chunkPath(hash))) missing++
    }
    if (missing > 0) {
      return { ok: false, chunks: manifest.chunks.length, missing, error: `缺 ${missing} 个数据块` }
    }
    return { ok: true, chunks: manifest.chunks.length, missing: 0, size: manifest.size }
  }

  /** 扫出全部块文件（hash → { size, mtimeMs }） */
  function scanChunks() {
    const out = new Map()
    let prefixes = []
    try { prefixes = fs.readdirSync(casRoot) } catch { return out }
    for (const p of prefixes) {
      const dir = path.join(casRoot, p)
      let files = []
      try { files = fs.readdirSync(dir) } catch { continue }
      for (const f of files) {
        if (!f.endsWith('.gz')) continue
        const hash = f.slice(0, -3)
        if (!/^[a-f0-9]{64}$/.test(hash)) continue
        try {
          const st = fs.statSync(path.join(dir, f))
          out.set(hash, { size: st.size, mtimeMs: st.mtimeMs })
        } catch { /* 刚被别人删掉 */ }
      }
    }
    return out
  }

  /**
   * 全部清单里引用到的块（标记阶段）。
   * 🔴 同时报告损坏清单：坏清单读不出引用集，GC 若照常清扫就会把它的在用块当孤儿删掉。
   */
  function scanManifests() {
    const refs = new Set()
    const corrupt = []
    let total = 0
    let stores = []
    try { stores = fs.readdirSync(manifestRoot) } catch { return { refs, corrupt, total } }
    for (const store of stores) {
      let files = []
      try { files = fs.readdirSync(path.join(manifestRoot, store)) } catch { continue }
      for (const f of files) {
        if (!f.endsWith('.json')) continue
        total++
        const id = f.slice(0, -5)
        const loaded = loadManifest(store, id)
        if (loaded.manifest) for (const h of loaded.manifest.chunks) refs.add(h)
        else if (loaded.invalid) corrupt.push({ store, id, error: loaded.error })
      }
    }
    return { refs, corrupt, total }
  }

  /**
   * GC 第一阶段：标记 + 出报告（**只读，不删任何东西**）。
   * @param {{graceMs?: number, now?: number}} opts
   */
  function gcPlan(opts = {}) {
    const now = Number(opts.now) || Date.now()
    const graceMs = Number.isFinite(opts.graceMs) ? Number(opts.graceMs) : DEFAULT_GRACE_MS
    const { refs, corrupt, total } = scanManifests()
    const all = scanChunks()
    const orphans = []
    const releasable = []
    let totalBytes = 0
    let orphanBytes = 0
    let releasableBytes = 0
    for (const [hash, info] of all) {
      totalBytes += info.size
      if (refs.has(hash)) continue
      const ageMs = Math.max(0, now - info.mtimeMs)
      orphans.push({ hash, size: info.size, ageMs })
      orphanBytes += info.size
      // 🔴 宽限期内的孤儿块不列进可回收清单：它很可能是「块刚写完、清单还没落盘」的在用块
      if (ageMs >= graceMs) { releasable.push(hash); releasableBytes += info.size }
    }
    /**
     * 🔴 有损坏清单时进入安全模式：只出报告，不给可回收清单。
     *    坏清单读不出引用集，此时任何「孤儿」都可能是它在用的块。
     */
    const safe = corrupt.length === 0
    return {
      ok: true, safe,
      now, graceMs,
      chunks: all.size, referenced: refs.size, manifests: total,
      corruptManifests: corrupt,
      totalBytes, orphanBytes,
      releasableBytes: safe ? releasableBytes : 0,
      orphans, releasable: safe ? releasable : [],
    }
  }

  /**
   * GC 第二阶段：按清单清扫（**会删文件**）。
   * 调用方必须传入上一阶段确认过的哈希；这里会**重新标记一次**再删 ——
   * 两阶段之间可能刚有一份新备份落盘，拿旧清单删就会删掉在用块。
   */
  async function gcRun(hashes, opts = {}) {
    const now = Number(opts.now) || Date.now()
    const graceMs = Number.isFinite(opts.graceMs) ? Number(opts.graceMs) : DEFAULT_GRACE_MS
    const list = Array.isArray(hashes) ? hashes.filter(h => /^[a-f0-9]{64}$/.test(String(h))) : []
    if (!list.length) return { ok: true, deleted: 0, freed: 0, blocked: 0, skipped: 0 }
    const { refs, corrupt } = scanManifests() // 重新标记
    if (corrupt.length) {
      // 坏清单无法参与标记；宁可这次一份不删，也不能删到它在用的块
      return {
        ok: false, deleted: 0, freed: 0, blocked: 0, skipped: list.length,
        corruptManifests: corrupt,
        error: `发现 ${corrupt.length} 份损坏清单，已停止清扫（避免误删在用块）`,
      }
    }
    const all = scanChunks()
    let deleted = 0
    let freed = 0
    let blocked = 0
    let skipped = 0
    for (const hash of list) {
      if (refs.has(hash)) { skipped++; continue } // 又被引用了（新备份落盘）
      const info = all.get(hash)
      if (!info) { skipped++; continue } // 已经没了
      if (now - info.mtimeMs < graceMs) { blocked++; continue } // 太新：可能是在用块
      try {
        await fsp.unlink(chunkPath(hash))
        deleted++
        freed += info.size
      } catch { blocked++ }
    }
    return { ok: true, deleted, freed, blocked, skipped }
  }

  function stats() {
    const all = scanChunks()
    let stores = 0
    let manifests = 0
    try {
      for (const s of fs.readdirSync(manifestRoot)) {
        stores++
        try { manifests += fs.readdirSync(path.join(manifestRoot, s)).filter(f => f.endsWith('.json')).length } catch { /* 空 */ }
      }
    } catch { /* 还没有 */ }
    let bytes = 0
    for (const [, v] of all) bytes += v.size
    return { chunks: all.size, bytes, stores, manifests }
  }

  return { root, write, read, remove, listIds, verify, migrateLegacy, gcPlan, gcRun, stats, splitIntoChunks }
}

module.exports = {
  createCasStore, splitIntoChunks,
  CHUNK_TARGET, LONG_STRING_SLICE, DEFAULT_GRACE_MS, MANIFEST_VERSION,
}
