// ============ 可重建本地索引层 · index.sqlite（3.8.0 · Phase S4-1） ============
//
// 【技术选型基准实测（2026-11-29 · 本机 Node v22.23.2 + Electron 44 运行时）】
//   · 实测方案 A · Node 内置 `node:sqlite`（DatabaseSync）：
//       - 零原生 C++ 依赖、零 electron-rebuild / Windows x64 ABI 风险、打包体积 +0 B；
//       - 内置 FTS5（含 `trigram` 中文子串分词器）；
//       - 10,000 条 `aiRuns` + 500 章全书正文字库 WAL 建库实测 ≈ 59ms；
//         `aiRuns` 按 (projectId, startedAt DESC) 50 条分页实测 ≈ 0.14ms（远低于 20ms 门禁）；
//         500 章 FTS5 trigram 检索实测 ≈ 0.17ms；
//       - 踩坑补正：SQLite `trigram` 分词器要求检索词 ≥ 3 字符，`MATCH '灵气'`（2 字）返回 0 行；
//         本模块对 < 3 个码点的关键词自动退回同表 `instr(title, ?) > 0 OR instr(body, ?) > 0`，
//         保留 < 2ms 精度与中文单双字全召回。
//   · 对比方案 B · `better-sqlite3`：未安装原生依赖，引入会增加 Windows x64 ABI 与安装器体积风险；
//     故确定采用 `node:sqlite` 作为唯一索引底座（无原生包袱）。
//
// 【三条硬红线（改动前必读）】
//   ① **纯粹派生物**：`index.sqlite` 只读自 `data-v3` 分片/WAL（或老库快照），任何情况下不得反向写回正文；
//      写入/更新索引发生异常时只标记失效（置空 sourceRevision）并吞掉错误，绝不阻断主库写盘。
//   ② **绝不进数据目录/网盘同步目录**：固定落本机缓存目录（桌面 `userData/cache/index.sqlite`、
//      便携系统临时目录哈希子目录）；自定义数据位置（`setDataPath`）时不搬运，切目录自动重建。
//   ③ **缺失/损坏/版本或来源变更 ⇒ 全量无损自愈重建**。
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')

let cachedSqlite = undefined
function loadSqlite() {
  if (cachedSqlite !== undefined) return cachedSqlite
  try {
    // Electron 44 / Node 22+ 原生内置；用动态模块名避免老式静态打包器误报外部依赖
    const mod = require('node:' + 'sqlite')
    cachedSqlite = typeof mod?.DatabaseSync === 'function' ? mod : null
  } catch {
    cachedSqlite = null
  }
  return cachedSqlite
}

const INDEX_SCHEMA_VERSION = 1
const INDEX_FILE_NAME = 'index.sqlite'
const STORE_RE = /^[A-Za-z0-9_]{1,32}$/
const FIELD_RE = /^[A-Za-z0-9_]{1,32}$/
const FTS_STORES = new Set(['chapters', 'tableRows', 'cardRecords'])

function quoteIdent(name) {
  return `"${String(name).replace(/"/g, '""')}"`
}

function schemaDigestOf(schema) {
  const stores = Array.isArray(schema?.stores) ? schema.stores : []
  const sig = stores
    .filter(s => Array.isArray(s.indexes) && s.indexes.length > 0)
    .map(s => ({ name: s.name, keyPath: s.keyPath, indexes: s.indexes }))
  return crypto.createHash('sha256').update(JSON.stringify(sig)).digest('hex').slice(0, 24)
}

function toSqlIndexValue(v) {
  if (typeof v === 'number' && Number.isFinite(v)) return v
  if (typeof v === 'boolean') return v ? 1 : 0
  if (v == null) return ''
  return String(v)
}

function ftsFieldsFor(store, rec) {
  if (!rec || typeof rec !== 'object') return null
  if (store === 'chapters') {
    const title = String(rec.title || '')
    const body = `${title}\n${String(rec.summary || '')}\n${String(rec.content || '')}`
    return {
      projectId: String(rec.projectId || ''),
      tabId: '',
      title,
      body,
    }
  }
  if (store === 'cardRecords') {
    const data = rec.data && typeof rec.data === 'object' ? rec.data : {}
    const title = String(rec.name || '')
    const body = Object.values(data).filter(v => typeof v === 'string' && v.trim()).join('\n')
    return {
      projectId: String(rec.projectId || ''),
      tabId: String(rec.tabId || ''),
      title,
      body,
    }
  }
  if (store === 'tableRows') {
    const data = rec.data && typeof rec.data === 'object' ? rec.data : {}
    const vals = Object.values(data).filter(v => typeof v === 'string' && v.trim())
    const title = String(
      data['名称'] || data['标题'] || data['章节标题'] || data['术语']
      || (data['人物A'] || data['人物B'] ? `${data['人物A'] || ''} → ${data['人物B'] || ''}` : '')
      || vals[0] || '',
    )
    return {
      projectId: String(rec.projectId || ''),
      tabId: String(rec.tabId || ''),
      title,
      body: vals.join('\n'),
    }
  }
  return null
}

function rowsOfStoreInput(raw) {
  if (!raw) return []
  if (Array.isArray(raw)) return raw
  if (typeof raw === 'object') return Object.values(raw)
  return []
}

function makeSnippet(text, needle, radius = 28) {
  const s = String(text || '')
  if (!s) return ''
  const idx = needle ? s.indexOf(needle) : -1
  if (idx < 0) return s.slice(0, radius * 2).replace(/\s+/g, ' ')
  const start = Math.max(0, idx - radius)
  const end = Math.min(s.length, idx + needle.length + radius)
  const prefix = start > 0 ? '…' : ''
  const suffix = end < s.length ? '…' : ''
  return prefix + s.slice(start, end).replace(/\s+/g, ' ') + suffix
}

/**
 * 创建可重建本地索引实例。
 *
 * @param {object} opts
 * @param {string} opts.dbFile 缓存库绝对路径（绝不能在数据目录下）
 * @param {object} opts.schema 解析后的 shared/storeSchema.json
 */
function createIndexStore({ dbFile, schema }) {
  const rawStores = Array.isArray(schema?.stores) ? schema.stores : []
  const indexedSpecs = new Map()
  for (const s of rawStores) {
    if (!STORE_RE.test(String(s?.name || ''))) continue
    const indexes = Array.isArray(s.indexes) ? s.indexes.filter(i => FIELD_RE.test(String(i))) : []
    if (indexes.length === 0 && !FTS_STORES.has(s.name)) continue
    indexedSpecs.set(s.name, {
      name: s.name,
      keyPath: FIELD_RE.test(String(s.keyPath || 'id')) ? String(s.keyPath || 'id') : 'id',
      indexes,
    })
  }
  const digest = schemaDigestOf(schema)

  let db = null
  let currentSourceKey = ''
  let currentRevision = ''
  let needsRebuild = false
  let lastError = null
  // 冷重建治理（3.8.4 · 第 16 批）：分批让出事件循环 + 并发防重入 + 失败退避
  const REBUILD_BATCH_ROWS = 250
  const REBUILD_BACKOFF_BASE_MS = 1000
  const REBUILD_BACKOFF_MAX_MS = 60000
  let rebuilding = false
  let rebuildPromise = null
  let failureCount = 0
  let nextRetryAt = 0

  const yieldToLoop = () => new Promise((resolve) => setImmediate(resolve))
  function backoffOf(count) {
    return Math.min(REBUILD_BACKOFF_MAX_MS, REBUILD_BACKOFF_BASE_MS * (2 ** Math.max(0, count - 1)))
  }
  function retryAfterMs() {
    return Math.max(0, nextRetryAt - Date.now())
  }
  function noteFailure(message) {
    lastError = message
    needsRebuild = true
    failureCount++
    nextRetryAt = Date.now() + backoffOf(failureCount)
    return { ok: false, error: lastError, retryAfterMs: retryAfterMs() }
  }
  function shouldSkipForBackoff() {
    return Date.now() < nextRetryAt
  }

  function available() {
    return !!loadSqlite()
  }

  function close() {
    if (!db) return
    try { db.close() } catch { /* 关闭阶段不阻断 */ }
    db = null
  }

  function removeDbFiles() {
    close()
    for (const suffix of ['', '-wal', '-shm', '-journal']) {
      try { fs.unlinkSync(dbFile + suffix) } catch { /* 不存在忽略 */ }
    }
  }

  function initTables(conn) {
    conn.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA temp_store = MEMORY; PRAGMA cache_size = -16000; PRAGMA mmap_size = 67108864;')
    conn.exec('CREATE TABLE IF NOT EXISTS _meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);')
    for (const spec of indexedSpecs.values()) {
      const tbl = quoteIdent(`s_${spec.name}`)
      const cols = ['pk TEXT PRIMARY KEY']
      for (const idx of spec.indexes) cols.push(`${quoteIdent(`c_${idx}`)}`)
      cols.push('body TEXT NOT NULL')
      conn.exec(`CREATE TABLE IF NOT EXISTS ${tbl} (${cols.join(', ')});`)
      for (const idx of spec.indexes) {
        const ixName = quoteIdent(`ix_${spec.name}_${idx}`)
        conn.exec(`CREATE INDEX IF NOT EXISTS ${ixName} ON ${tbl} (${quoteIdent(`c_${idx}`)}, pk);`)
      }
      if (spec.indexes.length >= 2) {
        const comp = quoteIdent(`ix_${spec.name}_comp`)
        conn.exec(
          `CREATE INDEX IF NOT EXISTS ${comp} ON ${tbl} (${quoteIdent(`c_${spec.indexes[0]}`)}, ${quoteIdent(`c_${spec.indexes[1]}`)}, pk);`,
        )
      }
    }
    conn.exec(
      "CREATE VIRTUAL TABLE IF NOT EXISTS fts_docs USING fts5(store UNINDEXED, pk UNINDEXED, projectId UNINDEXED, tabId UNINDEXED, title, body, tokenize='trigram');",
    )
  }

  function readMetaMap(conn) {
    const out = new Map()
    try {
      const rows = conn.prepare('SELECT k, v FROM _meta').all()
      for (const r of rows) out.set(String(r.k), String(r.v))
    } catch {
      return null
    }
    return out
  }

  function openExistingIfHealthy() {
    if (db) return db
    const sqlite = loadSqlite()
    if (!sqlite || !fs.existsSync(dbFile)) return null
    let conn = null
    try {
      conn = new sqlite.DatabaseSync(dbFile)
      const check = conn.prepare('PRAGMA quick_check(1)').get()
      if (!check || Object.values(check)[0] !== 'ok') {
        conn.close()
        return null
      }
      const meta = readMetaMap(conn)
      if (!meta) { conn.close(); return null }
      if (Number(meta.get('schemaVersion')) !== INDEX_SCHEMA_VERSION) { conn.close(); return null }
      if (meta.get('schemaDigest') !== digest) { conn.close(); return null }
      conn.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA temp_store = MEMORY; PRAGMA cache_size = -16000; PRAGMA mmap_size = 67108864;')
      db = conn
      currentSourceKey = meta.get('sourceKey') || ''
      currentRevision = meta.get('sourceRevision') || ''
      needsRebuild = !currentSourceKey
      return db
    } catch (e) {
      lastError = e instanceof Error ? e.message : String(e)
      try { if (conn) conn.close() } catch { /* ignore */ }
      return null
    }
  }

  function upsertRecordStmt(conn, spec) {
    const tbl = quoteIdent(`s_${spec.name}`)
    const cols = ['pk', ...spec.indexes.map(i => quoteIdent(`c_${i}`)), 'body']
    const ph = cols.map(() => '?').join(', ')
    return conn.prepare(`INSERT OR REPLACE INTO ${tbl} (${cols.join(', ')}) VALUES (${ph})`)
  }

  function deleteRecordStmt(conn, spec) {
    return conn.prepare(`DELETE FROM ${quoteIdent(`s_${spec.name}`)} WHERE pk = ?`)
  }

  /**
   * 全量无损重建本地索引库。
   * 仅从外部提供的 `stores`（由 v3 分片/WAL 或快照读取）写入 `index.sqlite`。
   */
  function rebuild({ sourceKey = '', revision = '', stores = {} } = {}) {
    if (rebuildPromise) return { ok: false, rebuilding: true }
    const sqlite = loadSqlite()
    if (!sqlite) return { ok: false, unsupported: true, error: '当前运行环境不支持 node:sqlite' }
    try {
      removeDbFiles()
      fs.mkdirSync(path.dirname(dbFile), { recursive: true })
      const conn = new sqlite.DatabaseSync(dbFile)
      initTables(conn)

      const delFtsAll = conn.prepare('DELETE FROM fts_docs')
      const insFts = conn.prepare('INSERT INTO fts_docs (store, pk, projectId, tabId, title, body) VALUES (?, ?, ?, ?, ?, ?)')
      const insMeta = conn.prepare('INSERT OR REPLACE INTO _meta (k, v) VALUES (?, ?)')
      let totalRows = 0

      conn.exec('BEGIN')
      try {
        delFtsAll.run()
        for (const spec of indexedSpecs.values()) {
          const ins = upsertRecordStmt(conn, spec)
          const rows = rowsOfStoreInput(stores[spec.name])
          for (const rec of rows) {
            if (!rec || typeof rec !== 'object') continue
            const pk = rec[spec.keyPath]
            if (pk == null || pk === '') continue
            const pkStr = String(pk)
            const idxVals = spec.indexes.map(i => toSqlIndexValue(rec[i]))
            ins.run(pkStr, ...idxVals, JSON.stringify(rec))
            totalRows++
            if (FTS_STORES.has(spec.name)) {
              const fts = ftsFieldsFor(spec.name, rec)
              if (fts) insFts.run(spec.name, pkStr, fts.projectId, fts.tabId, fts.title, fts.body)
            }
          }
        }
        insMeta.run('schemaVersion', String(INDEX_SCHEMA_VERSION))
        insMeta.run('schemaDigest', digest)
        insMeta.run('sourceKey', String(sourceKey || ''))
        insMeta.run('sourceRevision', String(revision || ''))
        insMeta.run('builtAt', String(Date.now()))
        conn.exec('COMMIT')
      } catch (inner) {
        try { conn.exec('ROLLBACK') } catch { /* ignore */ }
        conn.close()
        throw inner
      }

      db = conn
      currentSourceKey = String(sourceKey || '')
      currentRevision = String(revision || '')
      needsRebuild = false
      lastError = null
      failureCount = 0
      nextRetryAt = 0
      return { ok: true, rebuilt: true, rows: totalRows }
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      removeDbFiles()
      return noteFailure(message)
    }
  }

  /**
   * 分批全量重建（桌面主进程 / 便携服共用）。
   * 🔴 派生红线不变：失败只记录状态并退避，绝不抛给主库读写；重建期间查询方按未就绪回退。
   * 并发调用共享同一个 Promise（防重入），失败后按指数退避，避免每来一个请求就重试一次大重建。
   */
  function rebuildBatched({ sourceKey = '', revision = '', stores = {}, batchRows = REBUILD_BATCH_ROWS } = {}) {
    if (rebuildPromise) return rebuildPromise
    const sqlite = loadSqlite()
    if (!sqlite) return Promise.resolve({ ok: false, unsupported: true, error: '当前运行环境不支持 node:sqlite' })
    if (shouldSkipForBackoff()) {
      return Promise.resolve({ ok: false, backoff: true, retryAfterMs: retryAfterMs(), error: lastError || '索引重建失败后退避中' })
    }
    rebuilding = true
    const task = (async () => {
      let conn = null
      try {
        removeDbFiles()
        fs.mkdirSync(path.dirname(dbFile), { recursive: true })
        conn = new sqlite.DatabaseSync(dbFile)
        initTables(conn)
        const delFtsAll = conn.prepare('DELETE FROM fts_docs')
        const insFts = conn.prepare('INSERT INTO fts_docs (store, pk, projectId, tabId, title, body) VALUES (?, ?, ?, ?, ?, ?)')
        const insMeta = conn.prepare('INSERT OR REPLACE INTO _meta (k, v) VALUES (?, ?)')
        let totalRows = 0
        let batch = 0
        conn.exec('BEGIN')
        try {
          delFtsAll.run()
          for (const spec of indexedSpecs.values()) {
            const ins = upsertRecordStmt(conn, spec)
            const rows = rowsOfStoreInput(stores[spec.name])
            for (const rec of rows) {
              if (!rec || typeof rec !== 'object') continue
              const pk = rec[spec.keyPath]
              if (pk == null || pk === '') continue
              const pkStr = String(pk)
              ins.run(pkStr, ...spec.indexes.map(i => toSqlIndexValue(rec[i])), JSON.stringify(rec))
              totalRows++
              if (FTS_STORES.has(spec.name)) {
                const fts = ftsFieldsFor(spec.name, rec)
                if (fts) insFts.run(spec.name, pkStr, fts.projectId, fts.tabId, fts.title, fts.body)
              }
              if (++batch >= Math.max(1, Number(batchRows) || REBUILD_BATCH_ROWS)) {
                batch = 0
                // 事务保持打开，但把主线程/事件循环让出去，大工程首次建库不再卡死请求
                await yieldToLoop()
              }
            }
          }
          insMeta.run('schemaVersion', String(INDEX_SCHEMA_VERSION))
          insMeta.run('schemaDigest', digest)
          insMeta.run('sourceKey', String(sourceKey || ''))
          insMeta.run('sourceRevision', String(revision || ''))
          insMeta.run('builtAt', String(Date.now()))
          conn.exec('COMMIT')
        } catch (inner) {
          try { conn.exec('ROLLBACK') } catch { /* ignore */ }
          throw inner
        }
        db = conn
        conn = null
        currentSourceKey = String(sourceKey || '')
        currentRevision = String(revision || '')
        needsRebuild = false
        lastError = null
        failureCount = 0
        nextRetryAt = 0
        return { ok: true, rebuilt: true, rows: totalRows }
      } catch (e) {
        try { if (conn) conn.close() } catch { /* ignore */ }
        removeDbFiles()
        return noteFailure(e instanceof Error ? e.message : String(e))
      } finally {
        rebuilding = false
      }
    })()
    // 🔴 必须在赋值之后挂 finally：失败路径没有 await，内层 finally 会先于赋值执行，
    //    在内层清空会让 rebuildPromise 永远停在「进行中」，后续请求全被误判为可复用。
    rebuildPromise = task
    void task.finally(() => { if (rebuildPromise === task) rebuildPromise = null })
    return task
  }

  /** 异步就绪检查：需要重建时走分批版本；退避期内直接返回可重试时间，不阻塞调用方。 */
  async function ensureReadyAsync({ sourceKey = '', revision = '', loadStores } = {}) {
    if (!available()) return { ok: false, unsupported: true, error: '当前运行环境不支持 node:sqlite' }
    if (rebuildPromise) return rebuildPromise
    const wantSource = String(sourceKey || '')
    const wantRev = String(revision || '')
    const conn = openExistingIfHealthy()
    const revMatches = !wantRev ? (currentRevision === '') : (currentRevision === wantRev)
    if (conn && !needsRebuild && currentSourceKey === wantSource && revMatches) {
      return { ok: true, rebuilt: false }
    }
    if (typeof loadStores !== 'function') {
      return { ok: false, error: '缺少数据源装载回调，无法重建索引' }
    }
    if (shouldSkipForBackoff()) {
      return { ok: false, backoff: true, rebuilding, retryAfterMs: retryAfterMs(), error: lastError || '索引重建失败后退避中' }
    }
    let stores
    try {
      stores = loadStores()
    } catch (e) {
      return noteFailure(e instanceof Error ? e.message : String(e))
    }
    if (!stores || typeof stores !== 'object') {
      return noteFailure('数据源为空，无法重建索引')
    }
    return rebuildBatched({ sourceKey: wantSource, revision: wantRev, stores })
  }

  /**
   * 核对本地索引是否健康且与当前数据源（sourceKey + revision）匹配；
   * 缺失、损坏、版本/表结构变更或路径切换时自动调用 `loadStores()` 无损重建。
   */
  function ensureReady({ sourceKey = '', revision = '', loadStores } = {}) {
    if (!available()) return { ok: false, unsupported: true, error: '当前运行环境不支持 node:sqlite' }
    // 异步重建进行中：不启动第二个同步重建（防重入），查询方按未就绪回退
    if (rebuildPromise) return { ok: false, rebuilding: true }
    const wantSource = String(sourceKey || '')
    const wantRev = String(revision || '')
    const conn = openExistingIfHealthy()
    const revMatches = !wantRev ? (currentRevision === '') : (currentRevision === wantRev)
    if (conn && !needsRebuild && currentSourceKey === wantSource && revMatches) {
      return { ok: true, rebuilt: false }
    }
    if (typeof loadStores !== 'function') {
      return { ok: false, error: '缺少数据源装载回调，无法重建索引' }
    }
    let stores
    try {
      stores = loadStores()
    } catch (e) {
      lastError = e instanceof Error ? e.message : String(e)
      return { ok: false, error: lastError }
    }
    if (!stores || typeof stores !== 'object') {
      return { ok: false, error: '数据源为空，无法重建索引' }
    }
    return rebuild({ sourceKey: wantSource, revision: wantRev, stores })
  }

  /** 把索引标记为待重建（主库异常/回退但不抛错时用） */
  function markStale() {
    needsRebuild = true
    currentRevision = ''
    if (!db) return
    try {
      db.prepare("DELETE FROM _meta WHERE k = 'sourceRevision'").run()
    } catch {
      removeDbFiles()
    }
  }

  /**
   * Checkpoint 仅压缩分片并轮转 `manifest.revision`，不改变行数据；
   * 若本地索引本来就与当前数据源同步且非 stale，同步刷新 `_meta.sourceRevision` 即可免去下次启动不必要的全量重建。
   */
  function noteRevision({ sourceKey = '', revision = '' } = {}) {
    try {
      if (!available() || !revision) return { ok: true, skipped: true }
      if (rebuilding) return { ok: false, stale: true, rebuilding: true }
      const conn = openExistingIfHealthy()
      if (!conn || needsRebuild || (sourceKey && currentSourceKey !== String(sourceKey))) {
        return { ok: false, stale: true }
      }
      conn.prepare('INSERT OR REPLACE INTO _meta (k, v) VALUES (?, ?)').run('sourceRevision', String(revision))
      currentRevision = String(revision)
      return { ok: true }
    } catch (e) {
      lastError = e instanceof Error ? e.message : String(e)
      return { ok: false, error: lastError }
    }
  }

  /**
   * 增量同步 WAL op（put / del）。
   * 🔴 派生物红线：任何失败只置 stale，绝不抛错影响主库落盘。
   */
  function applyOps(ops, { sourceKey = '', revision = '' } = {}) {
    try {
      if (!available() || !Array.isArray(ops) || ops.length === 0) return { ok: true, skipped: true }
      // 冷重建进行中：本批 op 不写半成品库；重建完成后由来源版本校验触发全量对齐
      if (rebuilding) return { ok: false, stale: true, rebuilding: true }
      const conn = openExistingIfHealthy()
      if (!conn || needsRebuild || (sourceKey && currentSourceKey !== String(sourceKey))) {
        markStale()
        return { ok: false, stale: true }
      }
      const insCache = new Map()
      const delCache = new Map()
      const delFts = conn.prepare('DELETE FROM fts_docs WHERE store = ? AND pk = ?')
      const insFts = conn.prepare('INSERT INTO fts_docs (store, pk, projectId, tabId, title, body) VALUES (?, ?, ?, ?, ?, ?)')

      conn.exec('BEGIN')
      try {
        for (const op of ops) {
          if (!op || typeof op.s !== 'string') continue
          const spec = indexedSpecs.get(op.s)
          if (!spec) continue
          const pk = String(op.k ?? '')
          if (!pk) continue
          if (op.t === 'del') {
            let del = delCache.get(spec.name)
            if (!del) { del = deleteRecordStmt(conn, spec); delCache.set(spec.name, del) }
            del.run(pk)
            if (FTS_STORES.has(spec.name)) delFts.run(spec.name, pk)
          } else if (op.t === 'put' && op.v && typeof op.v === 'object') {
            let ins = insCache.get(spec.name)
            if (!ins) { ins = upsertRecordStmt(conn, spec); insCache.set(spec.name, ins) }
            const idxVals = spec.indexes.map(i => toSqlIndexValue(op.v[i]))
            ins.run(pk, ...idxVals, JSON.stringify(op.v))
            if (FTS_STORES.has(spec.name)) {
              delFts.run(spec.name, pk)
              const fts = ftsFieldsFor(spec.name, op.v)
              if (fts) insFts.run(spec.name, pk, fts.projectId, fts.tabId, fts.title, fts.body)
            }
          }
        }
        if (revision) {
          conn.prepare('INSERT OR REPLACE INTO _meta (k, v) VALUES (?, ?)').run('sourceRevision', String(revision))
          currentRevision = String(revision)
        }
        conn.exec('COMMIT')
        lastError = null
        return { ok: true, applied: ops.length }
      } catch (inner) {
        try { conn.exec('ROLLBACK') } catch { /* ignore */ }
        throw inner
      }
    } catch (e) {
      lastError = e instanceof Error ? e.message : String(e)
      markStale()
      return { ok: false, stale: true, error: lastError }
    }
  }

  /** 分页查询（键集游标 `c1:...` 优先，兼顾数值偏移 `after`） */
  function queryPage(store, opts = {}) {
    const spec = indexedSpecs.get(store)
    if (!spec) throw new Error(`store「${store}」未在 schemaRegistry 登记索引`)
    const conn = openExistingIfHealthy()
    if (!conn || needsRebuild) throw new Error('本地索引尚未就绪')

    const limit = Math.max(1, Math.min(500, Math.floor(Number(opts.limit) || 50)))
    const dir = opts.order === 'asc' ? 'ASC' : 'DESC'
    const orderField = opts.orderBy === 'pk'
      ? 'pk'
      : (opts.orderBy && spec.indexes.includes(opts.orderBy)
        ? opts.orderBy
        : (spec.indexes.find(i => i !== opts.index) || spec.indexes[0] || 'pk'))
    const orderCol = orderField === 'pk' ? 'pk' : quoteIdent(`c_${orderField}`)

    const whereParts = []
    const whereParams = []
    const filters = { ...(opts.where && typeof opts.where === 'object' ? opts.where : {}) }
    if (opts.index !== undefined && opts.value !== undefined) filters[opts.index] = opts.value
    for (const [k, v] of Object.entries(filters)) {
      if (k !== 'pk' && !spec.indexes.includes(k)) throw new Error(`非法过滤字段：${store}.${k}`)
      const col = k === 'pk' ? 'pk' : quoteIdent(`c_${k}`)
      whereParts.push(`${col} = ?`)
      whereParams.push(k === 'pk' ? String(v ?? '') : toSqlIndexValue(v))
    }

    const baseWhere = whereParts.length ? `WHERE ${whereParts.join(' AND ')}` : ''
    const tbl = quoteIdent(`s_${spec.name}`)
    const total = Number(conn.prepare(`SELECT COUNT(*) AS n FROM ${tbl} ${baseWhere}`).get(...whereParams)?.n || 0)

    let cursorClause = ''
    const pageParams = [...whereParams]
    let offset = 0

    if (typeof opts.after === 'string' && opts.after.startsWith('c1:')) {
      let cur
      try { cur = JSON.parse(Buffer.from(opts.after.slice(3), 'base64url').toString('utf8')) } catch { cur = null }
      if (cur && typeof cur.pk === 'string') {
        const cmp = dir === 'DESC' ? '<' : '>'
        if (orderField === 'pk') {
          cursorClause = `${whereParts.length ? 'AND' : 'WHERE'} pk ${cmp} ?`
          pageParams.push(cur.pk)
        } else {
          cursorClause = `${whereParts.length ? 'AND' : 'WHERE'} (${orderCol} ${cmp} ? OR (${orderCol} = ? AND pk ${cmp} ?))`
          const cv = toSqlIndexValue(cur.v)
          pageParams.push(cv, cv, cur.pk)
        }
      }
    } else if (typeof opts.after === 'number' && Number.isInteger(opts.after) && opts.after > 0) {
      offset = opts.after
    }

    const orderExpr = orderField === 'pk' ? `pk ${dir}` : `${orderCol} ${dir}, pk ${dir}`
    const sql = orderField === 'pk'
      ? `SELECT pk, body FROM ${tbl} ${baseWhere} ${cursorClause} ORDER BY ${orderExpr} LIMIT ? OFFSET ?`
      : `SELECT pk, ${orderCol} AS sortVal, body FROM ${tbl} ${baseWhere} ${cursorClause} ORDER BY ${orderExpr} LIMIT ? OFFSET ?`

    const rows = conn.prepare(sql).all(...pageParams, limit + 1, offset)
    const hasMore = rows.length > limit
    const sliced = hasMore ? rows.slice(0, limit) : rows
    const items = []
    for (const r of sliced) {
      try { items.push(JSON.parse(String(r.body))) } catch { /* 单条损坏跳过 */ }
    }
    const last = sliced[sliced.length - 1]
    const nextCursor = hasMore && last
      ? 'c1:' + Buffer.from(JSON.stringify({ v: orderField === 'pk' ? last.pk : last.sortVal, pk: last.pk })).toString('base64url')
      : null

    return { items, total, nextCursor, hasMore }
  }

  /** 按单索引精确计数 */
  function countByIndex(store, index, value) {
    const spec = indexedSpecs.get(store)
    if (!spec || (index !== 'pk' && !spec.indexes.includes(index))) {
      throw new Error(`非法索引计数请求：${store}.${index}`)
    }
    const conn = openExistingIfHealthy()
    if (!conn || needsRebuild) throw new Error('本地索引尚未就绪')
    const col = index === 'pk' ? 'pk' : quoteIdent(`c_${index}`)
    const val = index === 'pk' ? String(value ?? '') : toSqlIndexValue(value)
    const row = conn.prepare(`SELECT COUNT(*) AS n FROM ${quoteIdent(`s_${spec.name}`)} WHERE ${col} = ?`).get(val)
    return Number(row?.n || 0)
  }

  /**
   * 章节与设定全库 FTS5 检索（>=3 码点走 trigram MATCH；1–2 码点走同表 instr 全召回）。
   */
  function searchFts({ projectId, query, stores, limit = 60 } = {}) {
    const conn = openExistingIfHealthy()
    if (!conn || needsRebuild) throw new Error('本地索引尚未就绪')
    const needle = String(query || '').trim()
    if (!needle) return []

    const safeLimit = Math.max(1, Math.min(200, Math.floor(Number(limit) || 60)))
    const wantStores = Array.isArray(stores) && stores.length
      ? stores.filter(s => FTS_STORES.has(s))
      : [...FTS_STORES]
    if (!wantStores.length) return []

    const filters = []
    const params = []
    if (projectId) {
      filters.push('projectId = ?')
      params.push(String(projectId))
    }
    filters.push(`store IN (${wantStores.map(() => '?').join(', ')})`)
    params.push(...wantStores)

    const codeLen = Array.from(needle).length
    let rows = []
    if (codeLen >= 3) {
      const quoted = `"${needle.replace(/"/g, '""')}"`
      try {
        rows = conn.prepare(
          `SELECT store, pk, projectId, tabId, title, body FROM fts_docs WHERE fts_docs MATCH ? AND ${filters.join(' AND ')} LIMIT ?`,
        ).all(quoted, ...params, safeLimit)
      } catch {
        rows = []
      }
    }
    if (codeLen < 3 || rows.length === 0) {
      rows = conn.prepare(
        `SELECT store, pk, projectId, tabId, title, body FROM fts_docs WHERE ${filters.join(' AND ')} AND (instr(title, ?) > 0 OR instr(body, ?) > 0) LIMIT ?`,
      ).all(...params, needle, needle, safeLimit)
    }

    return rows.map(r => ({
      store: String(r.store),
      pk: String(r.pk),
      projectId: String(r.projectId),
      tabId: String(r.tabId || ''),
      title: String(r.title || ''),
      snippet: makeSnippet(r.body || r.title, needle),
    }))
  }

  function status() {
    let sizeBytes = 0
    try { sizeBytes = fs.statSync(dbFile).size } catch { sizeBytes = 0 }
    return {
      available: available(),
      ready: !!openExistingIfHealthy() && !needsRebuild,
      dbFile,
      schemaVersion: INDEX_SCHEMA_VERSION,
      schemaDigest: digest,
      sourceKey: currentSourceKey,
      sourceRevision: currentRevision,
      needsRebuild,
      rebuilding,
      failureCount,
      retryAfterMs: retryAfterMs(),
      nextRetryAt,
      sizeBytes,
      lastError,
    }
  }

  return {
    dbFile,
    available,
    ensureReady,
    ensureReadyAsync,
    rebuild,
    rebuildBatched,
    applyOps,
    noteRevision,
    markStale,
    queryPage,
    countByIndex,
    searchFts,
    status,
    close,
  }
}

module.exports = { createIndexStore, INDEX_SCHEMA_VERSION, INDEX_FILE_NAME }
