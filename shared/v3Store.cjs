// ============ data-v3 分域存储引擎（Phase S2） ============
//
// 【为什么要有它】3.8.0 及以前，桌面/便携都把 ~20 张表打成一个整库 JSON：
//   作者改一个字符 ⇒ 全库 stringify + 整文件原子写，500 章/百万字时单次写盘到秒级，
//   关窗同步写更是卡死窗口。本引擎把「一次编辑」的落盘压成两件事：
//     ① 增量 WAL：把这次真正改动的记录以 ndjson 追加到 `wal/`（几十字节~几 KB）；
//     ② 空闲 Checkpoint：只重写**脏掉的那几个分片**（`shards/<store>/<shard>.json`）。
//   整库 JSON 不再参与日常写入。
//
// 【对外契约不变】渲染层仍然拿到/提交 `PortableData`（kind='portable-data'）形状的数据 ——
//   本引擎负责在「整库 JSON」与「分片 + WAL」之间来回装配，所以 `.novel.json` 导入导出、
//   云同步 `.yfe`、3.7.x/3.8.0 老库全都不需要改。
//
// 🔴 三条不可违背的规则（改动前先读）：
//   ① **老库文件在本引擎接管后一个字都不再写**：它作为 `v2` 回滚副本原样留盘。
//      升到 v3 后若再回写 v2，两边就会各写一半，谁都不是真源。
//   ② **WAL 先于分片**：任何一批 ops 必须先落 WAL 再返回成功；Checkpoint 只在分片写成功后才删 WAL。
//      反过来（先写分片后写 WAL）在断电时会丢那批已确认的修改。
//   ③ **写入一律 tmp + rename**：数据目录可能被放进网盘/移动盘，半截文件比没有更危险。
//
// 【分片策略】见 shared/storeSchema.json：`indexes` 含 `projectId` 的表按项目分片
//   （chapters / tableRows / cardRecords / aiRuns / trash / snapshots / backups / …），
//   其余按整表单文件。外置表（backupPayloads 等，`external.desktop=true`）**不进 v3**——
//   它们走既有的 blobs 通道，引擎只负责不把它们写进分片。
const path = require('path')
const fs = require('fs')
const fsp = require('fs/promises')
const crypto = require('crypto')

/** v3 目录名（与主数据文件 / 便携 data 目录同级） */
const V3_DIR = 'data-v3'
/** 分片字段：命中就用它切分片 */
const SHARD_FIELD = 'projectId'
/** 没有项目归属的记录（全局表 / 历史脏数据）落这个分片 */
const SHARD_NONE = '_none'
const SHARD_RE = /^[A-Za-z0-9_-]{1,64}$/
const STORE_RE = /^[A-Za-z0-9_]{1,32}$/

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
function shardOf(field, value) {
  const s = String(value ?? '')
  return SHARD_RE.test(s) ? s : SHARD_NONE
}

/** revision：与整库时代同形状（`"yfe-<64 hex>"`），渲染层的格式闸不用改 */
function revisionOf(seed) {
  return `"yfe-${crypto.createHash('sha256').update(String(seed)).digest('hex')}"`
}

/**
 * 建一个 v3 引擎实例。
 * @param {object} opts
 * @param {string} opts.dir     data-v3 目录绝对路径
 * @param {object} opts.schema  解析后的 shared/storeSchema.json
 */
function createV3Store({ dir, schema }) {
  const stores = Array.isArray(schema?.stores) ? schema.stores : []
  const byName = new Map(stores.map(s => [s.name, s]))
  /** 走 v3 分片的表（排除外置表：它们由 blobs 通道负责） */
  const persisted = new Set(
    stores.filter(s => !(s.external && s.external.desktop)).map(s => s.name),
  )
  const sharded = new Set(
    stores.filter(s => persisted.has(s.name) && (s.indexes || []).includes(SHARD_FIELD)).map(s => s.name),
  )

  /**
   * 🔴 「v3 活动表」= 清单里登记过的表，而不是 `persisted`（排除外置表）。
   *   原因：升级时老库里可能还留着**未迁出**的外置载荷（backupPayloads）。
   *   如果直接按 persisted 过滤，这些载荷会在升级那一刻凭空消失（旧 JSON 还在，但没人再读它）。
   *   所以升级时把它们也登记进清单，交给业务层的外置迁移（sidecar）搬到 blobs 后再自然变空。
   */
  let activeCache = null
  /** wal 目录是否已建（避免每次写都 mkdir） */
  let walDirReady = false
  function active() {
    if (activeCache) return activeCache
    const m = readManifest()
    activeCache = new Set(Object.keys(m?.stores || {}))
    return activeCache
  }
  const invalidateActive = () => { activeCache = null }

  const manifestFile = path.join(dir, 'manifest.json')
  const shardRoot = path.join(dir, 'shards')
  const walRoot = path.join(dir, 'wal')

  function exists() {
    try { return fs.statSync(manifestFile).isFile() } catch { return false }
  }

  function readManifest() {
    try { return JSON.parse(fs.readFileSync(manifestFile, 'utf-8')) } catch { return null }
  }

  /** 装配一份完整数据（分片 + WAL 回放）——返回 { data, manifest } 或抛错 */
  function assemble() {
    const manifest = readManifest()
    if (!manifest) return { data: null, manifest: null }
    const out = {
      app: manifest.meta?.app || 'youth-fantasy-engine',
      kind: manifest.meta?.kind || 'portable-data',
      fileVersion: Number(manifest.meta?.fileVersion) || 2,
      savedAt: Number(manifest.savedAt) || 0,
      stores: {},
    }
    for (const name of Object.keys(manifest.stores || {})) {
      if (!byName.has(name)) continue
      const entry = manifest.stores[name] || {}
      const rows = []
      if (sharded.has(name)) {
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
    for (const file of listWalFiles()) {
      let text = ''
      try { text = fs.readFileSync(path.join(walRoot, file), 'utf-8') } catch { continue }
      for (const line of text.split('\n')) {
        if (!line.trim()) continue
        let op
        try { op = JSON.parse(line) } catch { continue /* 截断/半截行：跳过，绝不整体失败 */ }
        applyOp(out.stores, op)
      }
    }
    return { data: out, manifest }
  }

  /** 把一条 op 应用到行数组（同主键替换，否则追加；del 按主键移除） */
  function applyOp(storeMap, op) {
    if (!op || typeof op.s !== 'string' || !byName.has(op.s)) return
    const keyField = byName.get(op.s)?.keyPath || 'id'
    const rows = Array.isArray(storeMap[op.s]) ? storeMap[op.s] : []
    const key = String(op.k ?? '')
    if (!key) return
    const idx = rows.findIndex(r => r && String(r[keyField]) === key)
    if (op.t === 'del') {
      if (idx >= 0) rows.splice(idx, 1)
    } else if (op.t === 'put') {
      if (idx >= 0) rows[idx] = op.v
      else rows.push(op.v)
    }
    storeMap[op.s] = rows
  }

  /**
   * WAL 文件名：
   *   · `<start>-<end>.ndjson` —— 旧写法（每批一个文件，兼容已有目录）
   *   · `<start>.ndjson`       —— 会话文件（首行是 `{"h":1,"start":N}` 头，之后持续追加）
   *
   * 🔴 为什么改成「会话文件 + 持久 fd」：Windows 上每次新建文件（open/close）≈ 2.1ms，
   *    而往已打开的 fd 追加 ≈ 0.03ms。前者会让「只写 5KB」白算 —— 单次写盘依旧比整库慢。
   *    实测这是达成 S2「单章写盘耗时下降 ≥70%」的关键。
   */
  function listWalFiles() {
    let files = []
    try { files = fs.readdirSync(walRoot).filter(f => /^(\d+(-\d+)?)\.ndjson$/.test(f)) } catch { return [] }
    return files.sort((a, b) => parseInt(a, 10) - parseInt(b, 10))
  }

  const walStartOf = (file) => parseInt(file, 10)

  /** 某个 WAL 文件的末尾序号（会话文件按行数推，旧格式按文件名） */
  function walEndOfFile(file) {
    const startSeq = walStartOf(file)
    const m = /\.(\d+)$/.test(file.slice(0, -'.ndjson'.length)) ? /-(\d+)\.ndjson$/.exec(file) : null
    if (m) return parseInt(m[1], 10)
    if (session && path.basename(session.file) === file) return session.end
    try {
      const text = fs.readFileSync(path.join(walRoot, file), 'utf-8')
      let ops = 0
      for (const line of text.split('\n')) {
        if (!line.trim()) continue
        if (line.startsWith('{"h":')) continue // 头行不算一条 op
        ops++
      }
      return startSeq + ops - 1
    } catch {
      return startSeq - 1
    }
  }

  /**
   * 当前 WAL 末尾序号（单调，不随重启回退）。
   *
   * 🔴 推导而非落清单：每次敲字都写清单 ⇒ 多一次 write+rename（≈4ms），S2 的收益会被吃光。
   *    缓存是因为**本进程是唯一写入者**；跨进程（便携服务多标签）也只有一个服务进程在写。
   */
  let walEndCache = null
  function lastWalEnd() {
    if (session) return session.end
    if (walEndCache !== null) return walEndCache
    const base = Number(readManifest()?.walCovered) || 0
    let max = 0
    for (const f of listWalFiles()) {
      const end = walEndOfFile(f)
      if (end > max) max = end
    }
    walEndCache = Math.max(base, max)
    return walEndCache
  }

  /**
   * 打开（或复用）本会话的追加文件。
   * 首行写 `{"h":1,"start":N}`：重启后据此与行数还原末尾序号，不必再扫清单。
   */
  let session = null
  function ensureSession(startSeq) {
    if (session) return session
    fs.mkdirSync(walRoot, { recursive: true })
    const file = path.join(walRoot, `${startSeq}.ndjson`)
    const empty = (() => { try { return fs.statSync(file).size === 0 } catch { return true } })()
    const fd = fs.openSync(file, 'a')
    if (empty) fs.writeSync(fd, JSON.stringify({ h: 1, start: startSeq }) + '\n')
    session = { file, start: startSeq, end: startSeq - 1, fd }
    return session
  }

  /** 关掉会话句柄（Windows 上文件被占用时无法删除，回收 WAL 前必须先关） */
  function closeSession() {
    if (!session) return
    try { fs.closeSync(session.fd) } catch { /* 已经关了 */ }
    session = null
  }

  /** 版本 = (WAL 末尾 + 清单保存时间) 的哈希：每次写入都会变，且重启后一致 */
  function currentRevision() {
    const m = readManifest()
    if (!m) return null
    return revisionOf(`v3|${lastWalEnd()}|${Number(m.savedAt) || 0}`)
  }

  /**
   * 读整库（启动路径）。
   * @returns {{text:string|null, missing:boolean, error:string|null, revision:string|null, v3:boolean}}
   */
  function readAll() {
    if (!exists()) return { text: null, missing: true, error: null, revision: null, v3: false }
    try {
      const { data } = assemble()
      if (!data) return { text: null, missing: true, error: null, revision: null, v3: false }
      // 读出来就必须能被渲染层正常解析；这里顺带把 revision 一并给出（便携端条件写要用）
      return {
        text: JSON.stringify(data),
        missing: false,
        error: null,
        revision: currentRevision(),
        v3: true,
        walSeq: lastWalEnd(),
      }
    } catch (e) {
      // 🔴 读失败绝不当空库：原样报错，由调用方锁写盘
      return { text: null, missing: false, error: String(e?.message ?? e), revision: null, v3: true }
    }
  }

  /** 追加一批 op 的共用内核（同步写：0.03ms，比任何 await 都便宜，也不会卡事件循环） */
  function appendCore(list, expectRevision) {
    const manifest = readManifest()
    if (!manifest) return { ok: false, error: 'data-v3 尚未初始化' }
    if (!list.length) return { ok: true, error: null, revision: currentRevision(), skipped: true, endSeq: lastWalEnd() }
    if (expectRevision && expectRevision !== currentRevision()) {
      return { ok: false, conflict: true, error: '数据已在另一处更新', revision: currentRevision() }
    }
    try {
      const s = ensureSession(lastWalEnd() + 1)
      const text = list.map(o => JSON.stringify(o)).join('\n') + '\n'
      fs.writeSync(s.fd, text)
      s.end += list.length
      walEndCache = s.end
      return { ok: true, error: null, revision: currentRevision(), endSeq: s.end }
    } catch (e) {
      return { ok: false, error: String(e?.message ?? e) }
    }
  }

  /**
   * 追加一批增量 ops（写 WAL）。**返回成功即已落盘**。
   * @param {Array<{t:'put'|'del', s:string, k:string, v?:unknown}>} ops
   * @param {{expectRevision?:string|null, savedAt?:number}} opts
   */
  async function appendOps(ops, opts = {}) {
    const list = Array.isArray(ops) ? ops.filter(o => o && typeof o.s === 'string' && active().has(o.s)) : []
    return appendCore(list, opts.expectRevision)
  }

  /** 同步版（关窗路径）：与异步版同一条内核（本来就是同步写） */
  function appendOpsSync(ops, opts = {}) {
    const list = Array.isArray(ops) ? ops.filter(o => o && typeof o.s === 'string' && active().has(o.s)) : []
    return appendCore(list, opts.expectRevision)
  }

  /**
   * 空闲 Checkpoint：重写脏分片，然后回收被覆盖的 WAL 文件。
   * @param {{groups:Array<{store:string, shard:string, rows:unknown[]}>, coverSeq:number,
   *          counts?:Record<string,number>, savedAt?:number, expectRevision?:string|null}} payload
   */
  async function checkpoint(payload = {}) {
    const manifest = readManifest()
    if (!manifest) return { ok: false, error: 'data-v3 尚未初始化' }
    if (payload.expectRevision && payload.expectRevision !== currentRevision()) {
      return { ok: false, conflict: true, error: '数据已在另一处更新', revision: currentRevision() }
    }
    const groups = Array.isArray(payload.groups) ? payload.groups : []
    const nextStores = { ...(manifest.stores || {}) }
    try {
      for (const g of groups) {
        const store = String(g?.store ?? '')
        if (!active().has(store)) continue
        const rows = Array.isArray(g.rows) ? g.rows : []
        if (sharded.has(store)) {
          const shard = SHARD_RE.test(String(g.shard ?? '')) ? String(g.shard) : SHARD_NONE
          const file = path.join(shardRoot, store, `${shard}.json`)
          if (rows.length) {
            await writeAtomic(file, JSON.stringify({ v: 1, store, shard, rows }))
            nextStores[store] = { ...(nextStores[store] || {}), sharded: true, updatedAt: Date.now() }
          } else {
            try { await fsp.unlink(file) } catch { /* 本来就不存在 */ }
          }
        } else {
          const file = path.join(shardRoot, `${store}.json`)
          if (rows.length) await writeAtomic(file, JSON.stringify({ v: 1, store, rows }))
          else { try { await fsp.unlink(file) } catch { /* 同上 */ } }
          nextStores[store] = { ...(nextStores[store] || {}), sharded: false, updatedAt: Date.now() }
        }
      }
      // 计数由调用方给（它手里才是完整行数组，引擎只写不读全量）
      if (payload.counts && typeof payload.counts === 'object') {
        for (const [name, n] of Object.entries(payload.counts)) {
          if (!active().has(name)) continue
          nextStores[name] = { ...(nextStores[name] || {}), count: Number(n) || 0 }
        }
      }
      const next = {
        ...manifest,
        savedAt: Number(payload.savedAt) || Date.now(),
        revision: revisionOf(`${manifest.revision || ''}|ckpt|${Date.now()}`),
        stores: nextStores,
        walCovered: Math.max(Number(manifest.walCovered) || 0, Number(payload.coverSeq) || 0),
      }
      await writeAtomic(manifestFile, JSON.stringify(next, null, 2))
      invalidateActive()
      // 🔴 只有**整批分片都写成功**才回收 WAL；endSeq 超过 coverSeq 的文件必须留着（那里面还有未 Checkpoint 的改动）
      const cover = Number(payload.coverSeq) || 0
      for (const f of listWalFiles()) {
        const end = walEndOfFile(f)
        if (end > cover) continue // 还有未 Checkpoint 的改动，留着
        const abs = path.join(walRoot, f)
        // 🔴 Windows 上「文件被打开」会拒绝删除：先关掉会话句柄再删
        if (session && session.file === abs) closeSession()
        try { await fsp.unlink(abs) } catch { /* 下次再收 */ }
      }
      walEndCache = Math.max(cover, lastWalEnd())
      return { ok: true, error: null, revision: next.revision, cleaned: true }
    } catch (e) {
      // 分片写了一半 ⇒ WAL 一个都不许删（这是可恢复的唯一依据）
      return { ok: false, error: String(e?.message ?? e), revision: manifest.revision }
    }
  }

  /**
   * 把一份整库数据摊成「分片 + 清单」（首次升级 / 整库替换共用的唯一写入器）。
   * @param {any} data 已解析的 PortableData
   * @param {{force?: boolean}} opts force=true 时先清空 shards 与 wal（整库替换语义）
   */
  async function writeAllShards(data, opts = {}) {
    if (!data || data.kind !== 'portable-data' || !data.stores || typeof data.stores !== 'object') {
      return { ok: false, error: '老库缺少 kind="portable-data" 或 stores' }
    }
    if (exists() && !opts.force) return { ok: true, shards: 0 } // 幂等：已有 v3 就不覆盖
    let shardCount = 0
    const nextStores = {}
    try {
      if (opts.force) {
        // 整库替换：旧分片与旧 WAL 全部作废（它们属于被替换掉的那份数据）
        closeSession()
        await fsp.rm(shardRoot, { recursive: true, force: true })
        await fsp.rm(walRoot, { recursive: true, force: true })
        invalidateActive()
      }
      for (const [name, rowsRaw] of Object.entries(data.stores)) {
        const rows = Array.isArray(rowsRaw) ? rowsRaw : Object.values(rowsRaw || {})
        // 🔴 外置表（backupPayloads 等）只要老库里还有数据，就要登记进来（见 active() 注释）
        if (!persisted.has(name) && !rows.length) continue
        nextStores[name] = { sharded: sharded.has(name), count: rows.length, updatedAt: Date.now() }
        if (sharded.has(name)) {
          const buckets = new Map()
          for (const r of rows) {
            const shard = shardOf(SHARD_FIELD, r?.[SHARD_FIELD])
            if (!buckets.has(shard)) buckets.set(shard, [])
            buckets.get(shard).push(r)
          }
          // 有行却全落 _none 也要写（否则装配时会以为这表是空的）
          if (!buckets.size && rows.length) buckets.set(SHARD_NONE, rows)
          for (const [shard, list] of buckets) {
            await writeAtomic(path.join(shardRoot, name, `${shard}.json`),
              JSON.stringify({ v: 1, store: name, shard, rows: list }))
            shardCount++
          }
        } else if (rows.length) {
          await writeAtomic(path.join(shardRoot, `${name}.json`), JSON.stringify({ v: 1, store: name, rows }))
          shardCount++
        }
      }
      const manifest = {
        version: 3,
        createdAt: Date.now(),
        savedAt: Number(data.savedAt) || Date.now(),
        revision: revisionOf(`write|${Date.now()}|${shardCount}`),
        walCovered: 0,
        walSeq: 0,
        meta: { app: data.app || 'youth-fantasy-engine', kind: 'portable-data', fileVersion: 2 },
        stores: nextStores,
      }
      // 🔴 清单最后写：中途失败时 `exists()` 仍为 false，下次启动会重跑迁移（分片会被覆盖成同一份，幂等）
      await writeAtomic(manifestFile, JSON.stringify(manifest, null, 2))
      invalidateActive()
      return { ok: true, shards: shardCount, revision: manifest.revision }
    } catch (e) {
      return { ok: false, error: String(e?.message ?? e) }
    }
  }

  /** 从整库 JSON 建立 data-v3（首次升级）。已存在则幂等返回。 */
  async function migrateFromV2(input) {
    let data
    try { data = typeof input === 'string' ? JSON.parse(input) : input } catch { return { ok: false, error: '老库不是有效 JSON' } }
    return writeAllShards(data)
  }

  /** 整库替换（v3 已存在时旧客户端发来的整库 PUT：唯一真源仍在 v3） */
  async function replaceAll(input) {
    let data
    try { data = typeof input === 'string' ? JSON.parse(input) : input } catch { return { ok: false, error: '数据不是有效 JSON' } }
    return writeAllShards(data, { force: true })
  }

  /**
   * 同步整库替换（关窗路径兜底）。
   * 🔴 只在「v3 已生效、但调用方只会发整库 JSON」时用；日常关窗走 `appendOpsSync`（毫秒级）。
   */
  function replaceAllSync(input) {
    let data
    try { data = typeof input === 'string' ? JSON.parse(input) : input } catch { return { ok: false, error: '数据不是有效 JSON' } }
    if (!data || data.kind !== 'portable-data' || !data.stores || typeof data.stores !== 'object') {
      return { ok: false, error: '数据缺少 kind="portable-data" 或 stores' }
    }
    const nextStores = {}
    let shardCount = 0
    try {
      closeSession()
      try { fs.rmSync(shardRoot, { recursive: true, force: true }) } catch { /* 不存在 */ }
      try { fs.rmSync(walRoot, { recursive: true, force: true }) } catch { /* 不存在 */ }
      for (const [name, rowsRaw] of Object.entries(data.stores)) {
        const rows = Array.isArray(rowsRaw) ? rowsRaw : Object.values(rowsRaw || {})
        // 🔴 外置表（backupPayloads 等）只要老库里还有数据，就要登记进来（见 active() 注释）
        if (!persisted.has(name) && !rows.length) continue
        nextStores[name] = { sharded: sharded.has(name), count: rows.length, updatedAt: Date.now() }
        if (sharded.has(name)) {
          const buckets = new Map()
          for (const r of rows) {
            const shard = shardOf(SHARD_FIELD, r?.[SHARD_FIELD])
            if (!buckets.has(shard)) buckets.set(shard, [])
            buckets.get(shard).push(r)
          }
          if (!buckets.size && rows.length) buckets.set(SHARD_NONE, rows)
          for (const [shard, list] of buckets) {
            writeAtomicSync(path.join(shardRoot, name, `${shard}.json`),
              JSON.stringify({ v: 1, store: name, shard, rows: list }))
            shardCount++
          }
        } else if (rows.length) {
          writeAtomicSync(path.join(shardRoot, `${name}.json`), JSON.stringify({ v: 1, store: name, rows }))
          shardCount++
        }
      }
      const manifest = {
        version: 3,
        createdAt: Date.now(),
        savedAt: Number(data.savedAt) || Date.now(),
        revision: revisionOf(`write|${Date.now()}|${shardCount}`),
        walCovered: 0,
        walSeq: 0,
        meta: { app: data.app || 'youth-fantasy-engine', kind: 'portable-data', fileVersion: 2 },
        stores: nextStores,
      }
      writeAtomicSync(manifestFile, JSON.stringify(manifest, null, 2))
      invalidateActive()
      return { ok: true, shards: shardCount, revision: manifest.revision }
    } catch (e) {
      return { ok: false, error: String(e?.message ?? e) }
    }
  }

  /** 统计信息（测试 / 诊断用） */
  /**
   * 同步整库替换（关窗路径兜底）。
   * 🔴 只在「v3 已生效、但调用方只会发整库 JSON」时用；日常关窗走 `appendOpsSync`（毫秒级）。
   */
  function replaceAllSync(input) {
    let data
    try { data = typeof input === 'string' ? JSON.parse(input) : input } catch { return { ok: false, error: '数据不是有效 JSON' } }
    if (!data || data.kind !== 'portable-data' || !data.stores || typeof data.stores !== 'object') {
      return { ok: false, error: '数据缺少 kind="portable-data" 或 stores' }
    }
    const nextStores = {}
    let shardCount = 0
    try {
      closeSession()
      try { fs.rmSync(shardRoot, { recursive: true, force: true }) } catch { /* 不存在 */ }
      try { fs.rmSync(walRoot, { recursive: true, force: true }) } catch { /* 不存在 */ }
      for (const [name, rowsRaw] of Object.entries(data.stores)) {
        const rows = Array.isArray(rowsRaw) ? rowsRaw : Object.values(rowsRaw || {})
        // 🔴 外置表（backupPayloads 等）只要老库里还有数据，就要登记进来（见 active() 注释）
        if (!persisted.has(name) && !rows.length) continue
        nextStores[name] = { sharded: sharded.has(name), count: rows.length, updatedAt: Date.now() }
        if (sharded.has(name)) {
          const buckets = new Map()
          for (const r of rows) {
            const shard = shardOf(SHARD_FIELD, r?.[SHARD_FIELD])
            if (!buckets.has(shard)) buckets.set(shard, [])
            buckets.get(shard).push(r)
          }
          if (!buckets.size && rows.length) buckets.set(SHARD_NONE, rows)
          for (const [shard, list] of buckets) {
            writeAtomicSync(path.join(shardRoot, name, `${shard}.json`),
              JSON.stringify({ v: 1, store: name, shard, rows: list }))
            shardCount++
          }
        } else if (rows.length) {
          writeAtomicSync(path.join(shardRoot, `${name}.json`), JSON.stringify({ v: 1, store: name, rows }))
          shardCount++
        }
      }
      const manifest = {
        version: 3,
        createdAt: Date.now(),
        savedAt: Number(data.savedAt) || Date.now(),
        revision: revisionOf(`write|${Date.now()}|${shardCount}`),
        walCovered: 0,
        walSeq: 0,
        meta: { app: data.app || 'youth-fantasy-engine', kind: 'portable-data', fileVersion: 2 },
        stores: nextStores,
      }
      writeAtomicSync(manifestFile, JSON.stringify(manifest, null, 2))
      invalidateActive()
      return { ok: true, shards: shardCount, revision: manifest.revision }
    } catch (e) {
      return { ok: false, error: String(e?.message ?? e) }
    }
  }

  /** 统计信息（测试 / 诊断用） */
  function info() {
    const m = readManifest()
    const wal = listWalFiles()
    let shardFiles = 0
    try {
      for (const name of fs.readdirSync(shardRoot)) {
        const p = path.join(shardRoot, name)
        const st = fs.statSync(p)
        if (st.isFile()) shardFiles++
        else shardFiles += fs.readdirSync(p).filter(f => f.endsWith('.json')).length
      }
    } catch { /* 还没建 */ }
    return {
      exists: exists(),
      revision: m?.revision ?? null,
      stores: Object.keys(m?.stores || {}).length,
      walFiles: wal.length,
      walCovered: m?.walCovered ?? 0,
      walSeq: m?.walSeq ?? 0,
      shardFiles,
      shardedStores: [...sharded],
      persistedStores: [...persisted],
    }
  }

  return {
    dir, exists, readAll, appendOps, appendOpsSync, checkpoint,
    migrateFromV2, replaceAll, replaceAllSync, writeAllShards, info, close: closeSession,
    currentRevision, assemble,
    /** 分片判定（渲染层要用同一口径分组，测试也用它对齐） */
    isSharded: (store) => sharded.has(store),
    isPersisted: (store) => persisted.has(store),
  }
}

module.exports = { createV3Store, V3_DIR, SHARD_FIELD, SHARD_NONE, revisionOf, writeAtomic, writeAtomicSync }
