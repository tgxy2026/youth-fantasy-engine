// ============ 描写素材库 · 存储与索引（4.1.1 · Phase 1）============
//
// 职责：在用户选定目录（引擎之外）内做卡片文件读写、trash 回收、inbox 草稿、SQLite 索引与召回。
// 纯逻辑（校验 / 打分 / 路径判定）在 shared/proseLibrary.cjs；这里只做 IO 与索引。
//
// 🔴 六条硬约束（规划 §4.1 / §4.3 / §4.6）：
//   ① 目录只允许操作 <dir>/cards、<dir>/inbox、<dir>/data、<dir>/trash 之内；
//   ② cards/**/*.md 是唯一真源，library.sqlite 是派生物（坏了 / 数量对不上就重建）；
//   ③ 读取失败 ≠ 空库：读目录抛错时返回 { ok:false }，绝不当作空库重建或清空；
//   ④ 删除 = 移入 trash/（可恢复），不做硬删除；
//   ⑤ 写卡片用「临时文件 → rename」；写前比对修改时间，外部改过就拒绝覆盖；
//   ⑥ 查询文本（query / requirement）只在内存用，不落盘、不写日志。
'use strict'

const fs = require('fs')
const fsp = require('fs/promises')
const path = require('path')
const P = require('./proseLibrary.mjs')
const { resolveInsideDir } = require('./proseLibraryNode.cjs')

const CONTRACT = P.CONTRACT
const DIRS = CONTRACT.dirs
const INDEX_VERSION = 1
let tmpSeq = 0

function loadSqlite() {
  try {
    const mod = require('node:' + 'sqlite')
    return typeof mod?.DatabaseSync === 'function' ? mod : null
  } catch { return null }
}

function cardsDir(dir) { return path.join(dir, DIRS.cards) }
function inboxDir(dir) { return path.join(dir, DIRS.inbox) }
function dataDir(dir) { return path.join(dir, DIRS.data) }
function trashDir(dir) { return path.join(dir, DIRS.trash) }
function indexFile(dir) { return path.join(dataDir(dir), CONTRACT.indexFile) }

function errMsg(e) { return e && e.message ? String(e.message) : String(e) }

/** 首次使用时只创建 4 个子目录（不往目录外写） */
function ensureLayout(dir) {
  for (const sub of Object.values(DIRS)) fs.mkdirSync(path.join(dir, sub), { recursive: true })
}

async function atomicWrite(abs, text) {
  await fsp.mkdir(path.dirname(abs), { recursive: true })
  const tmp = `${abs}.${process.pid}.${++tmpSeq}.tmp`
  await fsp.writeFile(tmp, text, 'utf-8')
  await fsp.rename(tmp, abs)
}

const IO_CONCURRENCY = 16

/** 递归列出 cards 下的 .md 文件（相对 cards 目录的 posix 路径）；读失败 → 抛错（由上层转 ok:false） */
async function walkCardFiles(root) {
  const out = []
  async function walk(abs, rel) {
    const entries = await fsp.readdir(abs, { withFileTypes: true })
    const subDirs = []
    for (const ent of entries) {
      const childAbs = path.join(abs, ent.name)
      const childRel = rel ? `${rel}/${ent.name}` : ent.name
      if (ent.isDirectory()) subDirs.push([childAbs, childRel])
      else if (ent.isFile() && ent.name.endsWith('.md') && !ent.name.startsWith('.')) out.push(childRel)
    }
    if (subDirs.length > 0) await Promise.all(subDirs.map(([childAbs, childRel]) => walk(childAbs, childRel)))
  }
  await walk(root, '')
  return out.sort()
}

/** 读取库内全部卡片文件 → { ok, cards:[{card, rel, updatedAt, abs}], errors:[] } */
async function loadCardsFromDisk(dir) {
  const root = cardsDir(dir)
  let rels
  try {
    rels = await walkCardFiles(root)
  } catch (e) {
    if (e && e.code === 'ENOENT') return { ok: true, cards: [], errors: [], missingCardsDir: true }
    return { ok: false, error: `读取卡片目录失败：${errMsg(e)}`, cards: [], errors: [] }
  }
  const slots = new Array(rels.length)
  let nextIdx = 0
  const workerCount = Math.min(IO_CONCURRENCY, rels.length)
  const workers = Array.from({ length: workerCount }, async () => {
    while (true) {
      const i = nextIdx++
      if (i >= rels.length) break
      const rel = rels[i]
      const abs = path.join(root, rel)
      try {
        const st = await fsp.stat(abs)
        if (st.size > P.LIMITS.cardFileMaxBytes) {
          slots[i] = { error: `${rel}：文件超过 ${P.LIMITS.cardFileMaxBytes} 字节，已跳过` }
          continue
        }
        const text = await fsp.readFile(abs, 'utf-8')
        const parsed = P.parseCard(text)
        if (!parsed.ok) { slots[i] = { error: `${rel}：${parsed.error}` }; continue }
        if (!P.CARD_ID_RE.test(String(parsed.card.id || ''))) {
          slots[i] = { error: `${rel}：id 格式应为 pm-YYYYMMDD-NNN，已跳过` }
          continue
        }
        const checked = P.validateCard(parsed.card)
        if (!checked.ok) { slots[i] = { error: `${rel}：${checked.errors[0] || '字段不合法'}，已跳过` }; continue }
        slots[i] = { card: { card: checked.card, rel, updatedAt: st.mtimeMs, abs } }
      } catch (e) {
        slots[i] = { error: `${rel}：${errMsg(e)}` }
      }
    }
  })
  await Promise.all(workers)
  const cards = []
  const errors = []
  for (let i = 0; i < slots.length; i++) {
    const slot = slots[i]
    if (!slot) continue
    if (slot.card) cards.push(slot.card)
    else if (slot.error) errors.push(slot.error)
  }
  return { ok: true, cards, errors }
}

function createSchema(conn) {
  conn.exec(`
    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE IF NOT EXISTS cards (
      id TEXT PRIMARY KEY, title TEXT, type TEXT, techniques TEXT, scene TEXT, mood TEXT,
      actions TEXT, genres TEXT, pov TEXT, strength TEXT, source TEXT,
      allowExternal INTEGER, enabled INTEGER, body TEXT, words INTEGER,
      rel_path TEXT, updated_at REAL
    );
    CREATE VIRTUAL TABLE IF NOT EXISTS cards_fts USING fts5(id UNINDEXED, title, body, tags, tokenize='trigram');
    CREATE TABLE IF NOT EXISTS usage (
      id INTEGER PRIMARY KEY AUTOINCREMENT, project_hash TEXT, card_ids TEXT, used_at REAL
    );
  `)
}

function cardTags(card) {
  return [
    ...(card.techniques || []), ...(card.scene || []), ...(card.mood || []), ...(card.genres || []),
    card.type || '', card.actions ? card.actions.join(' ') : '',
  ].join(' ')
}

function insertCard(conn, card, rel, updatedAt) {
  const words = P.countWords(card.body || '')
  conn.prepare(`INSERT OR REPLACE INTO cards
    (id, title, type, techniques, scene, mood, actions, genres, pov, strength, source, allowExternal, enabled, body, words, rel_path, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    card.id, card.title || '', card.type || '',
    JSON.stringify(card.techniques || []), JSON.stringify(card.scene || []), JSON.stringify(card.mood || []),
    JSON.stringify(card.actions || []), JSON.stringify(card.genres || []),
    card.pov || '不限', card.strength || '中', card.source || '',
    card.allowExternal === true ? 1 : 0, card.enabled === false ? 0 : 1,
    card.body || '', words, rel, Number(updatedAt) || Date.now(),
  )
  conn.prepare('INSERT INTO cards_fts (id, title, body, tags) VALUES (?, ?, ?, ?)').run(card.id, card.title || '', card.body || '', cardTags(card))
}

function syncMetaCounts(conn) {
  const count = Number((conn.prepare('SELECT COUNT(*) AS n FROM cards').get() || {}).n || 0)
  const enabledCount = Number((conn.prepare('SELECT COUNT(*) AS n FROM cards WHERE enabled = 1').get() || {}).n || 0)
  const meta = conn.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)')
  meta.run('count', String(count))
  meta.run('enabledCount', String(enabledCount))
  meta.run('builtAt', String(Date.now()))
}

function latestCardsMtimeMs(root) {
  let latest = 0
  try { latest = fs.statSync(root).mtimeMs } catch { return 0 }
  try {
    for (const ent of fs.readdirSync(root, { withFileTypes: true })) {
      if (!ent.isDirectory()) continue
      try {
        const m = fs.statSync(path.join(root, ent.name)).mtimeMs
        if (m > latest) latest = m
      } catch {}
    }
  } catch {}
  return latest
}

function deleteCardRows(conn, id) {
  conn.prepare('DELETE FROM cards WHERE id = ?').run(id)
  conn.prepare('DELETE FROM cards_fts WHERE id = ?').run(id)
}

/**
 * 从 cards 重建索引（整体重建，事务中完成；先写临时库再改名，失败保留旧索引）
 * @returns {ok, count, enabledCount, builtAt, error?}
 */
async function reindex(dir) {
  const loaded = await loadCardsFromDisk(dir)
  if (!loaded.ok) return { ok: false, error: loaded.error }
  const sqlite = loadSqlite()
  if (!sqlite) return { ok: false, unsupported: true, error: '当前运行环境不支持 node:sqlite' }
  const target = indexFile(dir)
  const tmp = `${target}.${process.pid}.${++tmpSeq}.tmp`
  let count = 0, enabledCount = 0
  const builtAt = Date.now()
  // 重建索引时保留 usage 冷却记录（卡片数变化 / 外部编辑不应该清掉“最近用过”）
  let oldUsage = []
  try {
    if (fs.existsSync(target)) {
      const old = new sqlite.DatabaseSync(target)
      try { oldUsage = old.prepare('SELECT project_hash, card_ids, used_at FROM usage ORDER BY id DESC LIMIT 500').all() } catch {}
      try { old.close() } catch {}
    }
  } catch {}
  try {
    fs.mkdirSync(dataDir(dir), { recursive: true })
    try { fs.rmSync(tmp, { force: true }) } catch {}
    const conn = new sqlite.DatabaseSync(tmp)
    try {
      createSchema(conn)
      conn.exec('BEGIN')
      if (oldUsage.length) {
        const insUsage = conn.prepare('INSERT INTO usage (project_hash, card_ids, used_at) VALUES (?, ?, ?)')
        for (const u of oldUsage.slice().reverse()) insUsage.run(u.project_hash, u.card_ids, u.used_at)
      }
      for (const it of loaded.cards) {
        // loadCardsFromDisk 已按共用的 validateCard 校验并跳过不合法的文件
        insertCard(conn, it.card, it.rel, it.updatedAt)
        count++
        if (it.card.enabled !== false) enabledCount++
      }
      const meta = conn.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)')
      meta.run('schema', String(P.SCHEMA_VERSION))
      meta.run('indexVersion', String(INDEX_VERSION))
      meta.run('builtAt', String(builtAt))
      meta.run('count', String(count))
      meta.run('enabledCount', String(enabledCount))
      meta.run('stale', '0')
      meta.run('parseErrors', JSON.stringify(loaded.errors.slice(0, 20)))
      conn.exec('COMMIT')
      conn.close()
    } catch (e) {
      try { conn.close() } catch {}
      throw e
    }
    // Windows 下先备份旧索引再 rename 新索引，避免 rename 失败时提前删掉旧索引丢失 usage 记录
    const bak = `${target}.${process.pid}.${++tmpSeq}.bak`
    let movedOld = false
    try {
      if (fs.existsSync(target)) {
        fs.renameSync(target, bak)
        movedOld = true
      }
      fs.renameSync(tmp, target)
      if (movedOld) { try { fs.rmSync(bak, { force: true }) } catch {} }
    } catch (e) {
      if (movedOld && !fs.existsSync(target)) { try { fs.renameSync(bak, target) } catch {} }
      throw e
    }
    return { ok: true, count, enabledCount, builtAt, parseErrors: loaded.errors.slice(0, 20) }
  } catch (e) {
    try { fs.rmSync(tmp, { force: true }) } catch {}
    return { ok: false, error: `重建索引失败：${errMsg(e)}` }
  }
}

function readMetaMap(conn) {
  const out = {}
  try {
    for (const row of conn.prepare('SELECT key, value FROM meta').all()) out[row.key] = row.value
  } catch {}
  return out
}

function indexStatusRaw(dir) {
  const file = indexFile(dir)
  if (!fs.existsSync(file)) return { exists: false }
  const sqlite = loadSqlite()
  if (!sqlite) return { exists: true, unsupported: true }
  let conn = null
  try {
    conn = new sqlite.DatabaseSync(file)
    const meta = readMetaMap(conn)
    const cards = Number((conn.prepare('SELECT COUNT(*) AS n FROM cards').get() || {}).n || 0)
    return { exists: true, meta, cards }
  } catch (e) {
    return { exists: true, broken: true, error: errMsg(e) }
  } finally {
    try { conn && conn.close() } catch {}
  }
}

/** 库状态：可用性、卡数、启用数、索引时间、错误（只读）；读失败与空库严格区分 */
async function status(dir) {
  if (typeof dir !== 'string' || !dir.trim()) return { ok: true, exists: false, cardCount: 0, enabledCount: 0, indexBuiltAt: 0, error: null }
  if (!fs.existsSync(dir)) return { ok: true, exists: false, cardCount: 0, enabledCount: 0, indexBuiltAt: 0, error: '素材库目录不存在或未连接' }
  let st
  try { st = await fsp.stat(dir) } catch (e) { return { ok: false, exists: false, error: `读取素材库目录失败：${errMsg(e)}` } }
  if (!st.isDirectory()) return { ok: false, exists: false, error: '素材库路径不是目录' }
  const loaded = await loadCardsFromDisk(dir)
  if (!loaded.ok) return { ok: false, exists: true, error: loaded.error }
  const cardCount = loaded.cards.length
  const enabledCount = loaded.cards.filter(x => x.card.enabled !== false).length
  const idx = indexStatusRaw(dir)
  const needsRebuild = !idx.exists || !!idx.broken || (idx.cards != null && idx.cards !== cardCount)
    || Number(idx.meta?.schema || P.SCHEMA_VERSION) !== P.SCHEMA_VERSION
    || Number(idx.meta?.indexVersion || INDEX_VERSION) !== INDEX_VERSION
  let builtAt = Number(idx.meta?.builtAt || 0) || 0
  let error = loaded.errors.length ? loaded.errors.slice(0, 3).join('；') : null
  if (needsRebuild) {
    // 打开状态时发现卡片数与索引不一致 → 自动重建（读取成功才重建，不把失败当空库）
    const r = await reindex(dir)
    if (r.ok) builtAt = r.builtAt
    else error = r.error || error
  }
  return {
    ok: true, exists: true, dir, cardCount, enabledCount, indexBuiltAt: builtAt, error,
    parseErrors: loaded.errors.slice(0, 10), stale: needsRebuild ? !builtAt : false,
  }
}

/** 用现有索引（必要时重建）打开一个连接；调用方负责 close */
async function openIndexReady(dir, opts = {}) {
  const sqlite = loadSqlite()
  if (!sqlite) return { ok: false, unsupported: true, error: '当前运行环境不支持 node:sqlite' }
  const file = indexFile(dir)
  let needs = !fs.existsSync(file)
  if (!needs) {
    const idx = indexStatusRaw(dir)
    if (idx.broken || idx.cards == null
      || Number(idx.meta?.schema || 0) !== P.SCHEMA_VERSION
      || Number(idx.meta?.indexVersion || 0) !== INDEX_VERSION) needs = true
    else if (opts.checkMtime !== false) {
      // 对外部新增 / 删除卡片做快速失效判断：检查 cards 根目录及各类型子目录 mtime（不逐文件扫盘）
      try {
        const cardsM = latestCardsMtimeMs(cardsDir(dir))
        if (cardsM > Number(idx.meta?.builtAt || 0) + 1000) needs = true
      } catch {}
    }
  }
  if (needs) {
    const r = await reindex(dir)
    if (!r.ok) return { ok: false, error: r.error }
  }
  try {
    return { ok: true, conn: new sqlite.DatabaseSync(file) }
  } catch (e) {
    return { ok: false, error: `打开索引失败：${errMsg(e)}` }
  }
}

function parseJsonArr(s) {
  try { const v = JSON.parse(String(s || '[]')); return Array.isArray(v) ? v : [] } catch { return [] }
}

function rowToCard(row, withBody = true) {
  const card = {
    id: row.id, schema: P.SCHEMA_VERSION, title: row.title, type: row.type,
    techniques: parseJsonArr(row.techniques), scene: parseJsonArr(row.scene), mood: parseJsonArr(row.mood),
    actions: parseJsonArr(row.actions), genres: parseJsonArr(row.genres),
    pov: row.pov, strength: row.strength, source: row.source,
    allowExternal: Number(row.allowExternal) === 1, enabled: Number(row.enabled) === 1,
    words: Number(row.words) || 0, relPath: row.rel_path, updatedAt: Number(row.updated_at) || 0,
  }
  if (withBody) card.body = row.body || ''
  return card
}

/** 卡片摘要分页列表；query 走 FTS / instr，filter 走字段精确匹配 */
async function listCards(dir, opts = {}) {
  const ready = await openIndexReady(dir)
  if (!ready.ok) return ready
  const conn = ready.conn
  try {
    const limit = Math.max(1, Math.min(P.LIMITS.listPageMax, Number(opts.limit) || 20))
    const offset = Math.max(0, Number(opts.offset) || 0)
    const where = []
    const params = []
    const filter = opts.filter && typeof opts.filter === 'object' ? opts.filter : {}
    if (filter.type) { where.push('c.type = ?'); params.push(String(filter.type)) }
    if (filter.enabled === true) where.push('c.enabled = 1')
    else if (filter.enabled === false) where.push('c.enabled = 0')
    if (filter.source) { where.push('c.source LIKE ?'); params.push(`${String(filter.source)}%`) }
    const q = String(opts.query || '').trim()
    if (q) {
      // 统一走 instr：对中文 1–2 字也能命中（trigram 需 ≥3 字符）；素材库量级小，毫秒级
      where.push('(instr(c.title, ?) > 0 OR instr(c.body, ?) > 0 OR instr(c.techniques, ?) > 0 OR instr(c.scene, ?) > 0 OR instr(c.mood, ?) > 0)')
      for (let i = 0; i < 5; i++) params.push(q)
    }
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : ''
    const total = Number((conn.prepare(`SELECT COUNT(*) AS n FROM cards c ${whereSql}`).get(...params) || {}).n || 0)
    const withBody = opts.withBody === true
    const rows = conn.prepare(`SELECT c.* FROM cards c ${whereSql} ORDER BY c.updated_at DESC, c.id DESC LIMIT ? OFFSET ?`).all(...params, limit, offset)
    const stats = useStatsMap(conn)
    return {
      ok: true, total, limit, offset,
      cards: rows.map(r => {
        const card = rowToCard(r, withBody)
        card.excerpt = String(r.body || '').slice(0, 60)
        const s = stats.get(card.id)
        if (s) { card.usedCount = s.count; card.lastUsedAt = s.lastAt }
        return card
      }),
    }
  } catch (e) {
    return { ok: false, error: `读取卡片列表失败：${errMsg(e)}` }
  } finally { try { conn.close() } catch {} }
}

/** 读一张卡的完整内容（真源是文件：找不到身份证再回退） */
async function readCard(dir, id) {
  if (!P.CARD_ID_RE.test(String(id || ''))) return { ok: false, error: '卡片编号格式不正确' }
  const found = await findCardFile(dir, id)
  if (!found.ok) return found
  if (!found.abs) return { ok: false, error: '卡片不存在' }
  try {
    const st = await fsp.stat(found.abs)
    const text = await fsp.readFile(found.abs, 'utf-8')
    const parsed = P.parseCard(text)
    if (!parsed.ok) return { ok: false, error: parsed.error }
    return { ok: true, card: parsed.card, updatedAt: st.mtimeMs, relPath: found.rel }
  } catch (e) {
    return { ok: false, error: `读取卡片失败：${errMsg(e)}` }
  }
}

/** 在 cards 目录中按文件名 <id>.md 找卡片（素材库量级小，遍历即可） */
async function findCardFile(dir, id) {
  let rels
  try { rels = await walkCardFiles(cardsDir(dir)) } catch (e) {
    if (e && e.code === 'ENOENT') return { ok: true, abs: null, rel: null }
    return { ok: false, error: `读取卡片目录失败：${errMsg(e)}` }
  }
  const rel = rels.find(r => r.endsWith(`/${id}.md`) || r === `${id}.md`)
  if (!rel) return { ok: true, abs: null, rel: null }
  return { ok: true, abs: path.join(cardsDir(dir), rel), rel }
}

function todayStamp(now = new Date()) {
  const y = now.getFullYear()
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  return `${y}${m}${d}`
}

/**
 * 新建 / 修改一张卡（主进程权威校验）。
 * - 新建：card.id 为空或不存在 → 主进程生成编号（同日最大序号 + 1），补全 schema / allowExternal / enabled；
 * - 修改：带 expectedUpdatedAt 时与当前文件修改时间比对，不一致拒绝覆盖；
 * - 写文件（临时 → rename）后同步索引。
 */
async function saveCard(dir, card, opts = {}) {
  if (typeof dir !== 'string' || !dir.trim()) return { ok: false, error: '未选择素材库目录' }
  const input = card && typeof card === 'object' ? { ...card } : null
  if (!input) return { ok: false, error: '缺少卡片内容' }
  try {
    ensureLayout(dir)
    const existingAbs = input.id ? (await findCardFile(dir, input.id)) : { ok: true, abs: null }
    if (existingAbs.ok === false) return { ok: false, error: existingAbs.error }
    const isUpdate = !!(existingAbs.abs && P.CARD_ID_RE.test(String(input.id || '')))
    let prevUpdatedAt = 0
    if (isUpdate) {
      try { prevUpdatedAt = (await fsp.stat(existingAbs.abs)).mtimeMs } catch { prevUpdatedAt = 0 }
      const expected = Number(opts.expectedUpdatedAt)
      if (Number.isFinite(expected) && expected > 0 && Math.abs(prevUpdatedAt - expected) > 1) {
        return { ok: false, conflict: true, error: '卡片文件在打开后被外部修改过，已拒绝覆盖；请重新载入后再保存' }
      }
    }
    if (!isUpdate) {
      const loaded = await loadCardsFromDisk(dir)
      if (!loaded.ok) return { ok: false, error: loaded.error }
      const ids = loaded.cards.map(x => String(x.card.id || ''))
      input.id = P.nextCardId(ids, todayStamp())
      input.schema = P.SCHEMA_VERSION
      input.allowExternal = input.allowExternal === true
      input.enabled = input.enabled !== false
    } else {
      input.schema = P.SCHEMA_VERSION
    }
    const v = P.validateCard(input)
    if (!v.ok) return { ok: false, error: v.errors[0], errors: v.errors, warnings: v.warnings }
    const text = P.serializeCard(v.card)
    if (Buffer.byteLength(text, 'utf-8') > P.LIMITS.cardFileMaxBytes) {
      return { ok: false, error: `卡片文件超过 ${P.LIMITS.cardFileMaxBytes} 字节上限` }
    }
    const rel = P.cardRelPath(v.card)
    const abs = resolveInsideDir(cardsDir(dir), rel)
    if (!abs) return { ok: false, error: '卡片路径越界' }
    // 修改时若类型变了：新路径与原路径不同 → 写新路径后移除旧文件
    await atomicWrite(abs, text)
    if (isUpdate && existingAbs.abs && path.resolve(existingAbs.abs) !== path.resolve(abs)) {
      try { await fsp.rm(existingAbs.abs, { force: true }) } catch {}
    }
    const st = await fsp.stat(abs)
    // 同步索引：索引不可用时标记待重建（下次打开自动重建）；此处已写完文件，不再触发 mtime 失效重扫
    const ready = await openIndexReady(dir, { checkMtime: false }).catch(() => null)
    if (ready && ready.ok) {
      try {
        const conn = ready.conn
        deleteCardRows(conn, v.card.id)
        insertCard(conn, v.card, rel, st.mtimeMs)
        syncMetaCounts(conn)
      } catch { /* 索引失败不阻断保存：status 会按数量不一致自动重建 */ } finally { try { ready.conn.close() } catch {} }
    }
    return { ok: true, card: v.card, created: !isUpdate, updatedAt: st.mtimeMs, warnings: v.warnings, relPath: rel }
  } catch (e) {
    return { ok: false, error: `保存卡片失败：${errMsg(e)}` }
  }
}

/** 删除卡片 = 移入 trash/（可恢复），并同步索引 */
async function deleteCard(dir, id) {
  if (!P.CARD_ID_RE.test(String(id || ''))) return { ok: false, error: '卡片编号格式不正确' }
  const found = await findCardFile(dir, id)
  if (!found.ok) return found
  if (!found.abs) return { ok: false, error: '卡片不存在' }
  try {
    ensureLayout(dir)
    const trashRel = path.join(DIRS.trash, `${id}-${Date.now()}.md`)
    const trashAbs = resolveInsideDir(dir, trashRel)
    if (!trashAbs) return { ok: false, error: '回收站路径越界' }
    await fsp.rename(found.abs, trashAbs)
    const ready = await openIndexReady(dir, { checkMtime: false }).catch(() => null)
    if (ready && ready.ok) {
      try {
        const conn = ready.conn
        deleteCardRows(conn, id)
        syncMetaCounts(conn)
      } catch {} finally { try { ready.conn.close() } catch {} }
    }
    return { ok: true, trashedTo: trashAbs }
  } catch (e) {
    return { ok: false, error: `删除卡片失败：${errMsg(e)}` }
  }
}

// ---------- 召回 ----------
function ftsScoresFor(conn, terms) {
  const scores = {}
  if (!terms.length) return scores
  let totalHits = 0
  const perTerm = Math.max(1, terms.length)
  for (const t of terms) {
    const ids = new Set()
    try {
      if ([...t].length >= 3) {
        const q = `"${t.replace(/"/g, '""')}"`
        for (const r of conn.prepare('SELECT id FROM cards_fts WHERE cards_fts MATCH ? LIMIT 200').all(q)) ids.add(r.id)
      } else {
        for (const r of conn.prepare('SELECT id FROM cards WHERE instr(title, ?) > 0 OR instr(body, ?) > 0 OR instr(techniques, ?) > 0 OR instr(scene, ?) > 0 OR instr(mood, ?) > 0 LIMIT 200').all(t, t, t, t, t)) ids.add(r.id)
      }
    } catch { /* 单个词查询失败忽略 */ }
    for (const id of ids) scores[id] = (scores[id] || 0) + 1
    totalHits += ids.size
  }
  if (!totalHits) return {}
  for (const id of Object.keys(scores)) scores[id] = Math.min(1, scores[id] / perTerm)
  return scores
}

function recentIdsFor(conn, projectHash) {
  try {
    const rows = conn.prepare('SELECT card_ids FROM usage WHERE project_hash = ? ORDER BY used_at DESC LIMIT ?').all(String(projectHash || ''), P.LIMITS.cooldownRecentUses)
    const ids = []
    for (const r of rows) for (const id of parseJsonArr(r.card_ids)) ids.push(id)
    return ids
  } catch { return [] }
}

/** 各卡片累计被带入写作的次数与最近使用时间（来自 usage 表；表缺失 / 损坏时返回空表） */
function useStatsMap(conn) {
  const map = new Map()
  try {
    const rows = conn.prepare('SELECT card_ids, used_at FROM usage ORDER BY used_at DESC LIMIT 500').all()
    for (const r of rows) {
      const at = Number(r.used_at) || 0
      for (const id of parseJsonArr(r.card_ids)) {
        if (!id) continue
        const cur = map.get(id)
        if (cur) cur.count += 1
        else map.set(id, { count: 1, lastAt: at })
      }
    }
  } catch {}
  return map
}

/**
 * 召回：硬过滤 → FTS/标签打分 → 动作加权 → 多样性 → 冷却 → 预算整张装入。
 * query / requirement 只在内存里用，不写日志、不落盘。
 */
async function recall(dir, req = {}) {
  if (typeof dir !== 'string' || !dir.trim()) return { ok: false, error: '未选择素材库目录' }
  try {
    if (!fs.existsSync(dir)) return { ok: false, error: '素材库目录不存在或未连接' }
    // 索引缺失 / 损坏 / 版本不符 / cards 目录有外部增删时重建；日常召回不逐文件扫盘
    const ready = await openIndexReady(dir)
    if (!ready.ok) return ready
    const conn = ready.conn
    try {
      const action = String(req.action || 'passage')
      const budget = CONTRACT.actionBudgets[action]
      if (budget && budget.enabled === false) return { ok: true, cards: [], totalWords: 0, considered: 0, skipped: 'action-disabled' }
      const countRow = conn.prepare('SELECT COUNT(*) AS n FROM cards').get()
      if (!countRow || !Number(countRow.n)) return { ok: true, cards: [], totalWords: 0, considered: 0 }
      const query = P.normalizeText(req.query || '').slice(0, P.LIMITS.normalizeQueryMaxChars)
      const requirement = P.normalizeText(req.requirement || '').slice(0, 500)
      const local = req.local === true
      const maxCards = Math.min(Number(req.maxCards) || P.DEFAULTS.maxCards, budget?.maxCards || P.DEFAULTS.maxCards)
      const maxChars = Math.min(Number(req.maxChars) || P.DEFAULTS.maxChars, budget?.maxChars || P.DEFAULTS.maxChars)
      const allTerms = P.extractTerms(`${query}\n${requirement}`)
      // 长查询若只取前 N 个词会只看到开头；改为全段均匀抽样，最多 80 个做 FTS / instr 查询
      const termCap = 80
      const terms = allTerms.length <= termCap
        ? allTerms
        : Array.from(new Set(Array.from({ length: termCap }, (_, i) => allTerms[Math.floor(i * allTerms.length / termCap)])))
      const ftsScores = ftsScoresFor(conn, terms)
      const rows = conn.prepare('SELECT * FROM cards').all()
      const cards = rows.map(r => rowToCard(r, true))
      const recentIds = recentIdsFor(conn, req.projectHash || '')
      const useCounts = {}
      for (const [id, s] of useStatsMap(conn)) useCounts[id] = s.count
      const sel = P.selectForRecall({ cards, action, query, requirement, maxCards, maxChars, local, ftsScores, recentIds, useCounts })
      return {
        ok: true,
        cards: sel.cards.map(x => ({
          id: x.card.id, title: x.card.title, type: x.card.type, techniques: x.card.techniques,
          scene: x.card.scene, mood: x.card.mood, strength: x.card.strength, words: x.words, body: x.card.body, score: x.score,
        })),
        totalWords: sel.totalWords,
        considered: sel.considered,
      }
    } finally { try { conn.close() } catch {} }
  } catch (e) {
    return { ok: false, error: `召回失败：${errMsg(e)}` }
  }
}

/** 记录使用（跨章防重复）。usage 只记 projectHash、cardIds 与时间 */
async function markUsed(dir, projectHash, cardIds) {
  try {
    if (!dir || !Array.isArray(cardIds) || !cardIds.length) return { ok: true }
    const ready = await openIndexReady(dir, { checkMtime: false })
    if (!ready.ok) return { ok: false, error: ready.error }
    const conn = ready.conn
    try {
      conn.prepare('INSERT INTO usage (project_hash, card_ids, used_at) VALUES (?, ?, ?)').run(String(projectHash || ''), JSON.stringify(cardIds), Date.now())
      // 只保留每个 projectHash 最近 20 条
      conn.prepare('DELETE FROM usage WHERE project_hash = ? AND id NOT IN (SELECT id FROM usage WHERE project_hash = ? ORDER BY used_at DESC LIMIT 20)').run(String(projectHash || ''), String(projectHash || ''))
      return { ok: true }
    } finally { try { conn.close() } catch {} }
  } catch (e) { return { ok: false, error: errMsg(e) } }
}

// ---------- inbox 草稿（不参与检索） ----------
function draftIdSafe(id) { return /^[A-Za-z0-9_-]{1,80}$/.test(String(id || '')) }
function draftAbs(dir, id) {
  if (!draftIdSafe(id)) return null
  return resolveInsideDir(inboxDir(dir), `candidates-${id}.json`)
}

async function saveDraft(dir, id, draft) {
  try {
    ensureLayout(dir)
    const abs = draftAbs(dir, id)
    if (!abs) return { ok: false, error: '草稿编号不合法' }
    await atomicWrite(abs, JSON.stringify(draft, null, 2))
    return { ok: true, id }
  } catch (e) { return { ok: false, error: `保存草稿失败：${errMsg(e)}` } }
}

async function listDrafts(dir) {
  try {
    const root = inboxDir(dir)
    let names = []
    try { names = await fsp.readdir(root) } catch (e) { if (e && e.code === 'ENOENT') return { ok: true, drafts: [] }; throw e }
    const drafts = []
    for (const name of names) {
      const m = /^candidates-([A-Za-z0-9_-]{1,80})\.json$/.exec(name)
      if (!m) continue
      try {
        const st = await fsp.stat(path.join(root, name))
        drafts.push({ id: m[1], updatedAt: st.mtimeMs, size: st.size })
      } catch {}
    }
    drafts.sort((a, b) => b.updatedAt - a.updatedAt)
    return { ok: true, drafts: drafts.slice(0, 50) }
  } catch (e) { return { ok: false, error: `读取草稿失败：${errMsg(e)}` } }
}

async function readDraft(dir, id) {
  const abs = draftAbs(dir, id)
  if (!abs) return { ok: false, error: '草稿编号不合法' }
  try {
    const text = await fsp.readFile(abs, 'utf-8')
    return { ok: true, draft: JSON.parse(text) }
  } catch (e) { return { ok: false, error: `读取草稿失败：${errMsg(e)}` } }
}

async function deleteDraft(dir, id) {
  const abs = draftAbs(dir, id)
  if (!abs) return { ok: false, error: '草稿编号不合法' }
  try { await fsp.rm(abs, { force: true }); return { ok: true } } catch (e) { return { ok: false, error: errMsg(e) } }
}

// ---------- 查重 / 语料包（本地备份与迁移） ----------

/** 全库查重：返回正文相似度 ≥ 阈值的卡片对（按相似度降序，最多 duplicatesMaxPairs 对） */
async function findDuplicates(dir) {
  if (typeof dir !== 'string' || !dir.trim()) return { ok: false, error: '未选择语料库目录' }
  if (!fs.existsSync(dir)) return { ok: false, error: '语料库目录不存在或未连接' }
  const ready = await openIndexReady(dir)
  if (!ready.ok) return ready
  try {
    const rows = ready.conn.prepare('SELECT id, title, body FROM cards').all()
    const pairs = P.findDuplicates(rows.map(r => ({ id: r.id, title: r.title || '', body: r.body || '' })))
    return { ok: true, scanned: rows.length, pairs }
  } catch (e) {
    return { ok: false, error: `查重失败：${errMsg(e)}` }
  } finally { try { ready.conn.close() } catch {} }
}

/** 导出语料包（纯数据 JSON，只读 cards 目录；不写任何文件，由调用方决定保存位置） */
async function exportPack(dir) {
  if (typeof dir !== 'string' || !dir.trim()) return { ok: false, error: '未选择语料库目录' }
  const loaded = await loadCardsFromDisk(dir)
  if (!loaded.ok) return { ok: false, error: loaded.error }
  const pack = P.buildCorpusPack(loaded.cards.map(x => x.card))
  return { ok: true, pack, count: pack.count }
}

/**
 * 导入语料包：逐张校验（与新建卡片同一份 validateCard）→ 正文重复跳过 → 编号冲突改用新编号 → 写文件 → 重建索引。
 * 不覆盖、不删除现有卡片；失败卡片只计入 skippedInvalid 并给出前 5 条原因。
 */
async function importPack(dir, input) {
  if (typeof dir !== 'string' || !dir.trim()) return { ok: false, error: '未选择语料库目录' }
  const parsed = P.parseCorpusPack(input)
  if (!parsed.ok) return { ok: false, error: parsed.error }
  const loaded = await loadCardsFromDisk(dir)
  if (!loaded.ok) return { ok: false, error: loaded.error }
  try {
    ensureLayout(dir)
    const usedIds = new Set(loaded.cards.map(x => String(x.card.id || '')))
    const accepted = loaded.cards.map(x => ({ title: x.card.title || '', body: x.card.body || '' }))
    const dateStr = todayStamp()
    let imported = 0, skippedDup = 0, skippedInvalid = 0
    const errors = []
    for (const raw of parsed.pack.cards) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) { skippedInvalid++; continue }
      const prepared = { ...raw }
      if (!P.CARD_ID_RE.test(String(prepared.id || ''))) prepared.id = ''
      prepared.schema = P.SCHEMA_VERSION
      if (typeof prepared.allowExternal !== 'boolean') prepared.allowExternal = false
      if (typeof prepared.enabled !== 'boolean') prepared.enabled = true
      if (!prepared.id || usedIds.has(prepared.id)) prepared.id = P.nextCardId([...usedIds], dateStr)
      // 先校验字段再查重：避免非法卡片因正文相似被误记为「重复跳过」
      const v = P.validateCard(prepared)
      if (!v.ok) {
        skippedInvalid++
        if (errors.length < 5) errors.push(`${String(raw.title || raw.id || '未命名')}：${v.errors[0] || '字段不合法'}`)
        continue
      }
      // 与库内 / 本批已导入卡片正文重复 → 跳过，不产生重复卡
      if (accepted.some(x => P.similarity(v.card.body, x.body) >= P.LIMITS.dedupeSimilarity)) { skippedDup++; continue }
      const rel = P.cardRelPath(v.card)
      const abs = resolveInsideDir(cardsDir(dir), rel)
      if (!abs) {
        skippedInvalid++
        if (errors.length < 5) errors.push(`${v.card.title}：路径越界`)
        continue
      }
      await atomicWrite(abs, P.serializeCard(v.card))
      usedIds.add(v.card.id)
      accepted.push({ title: v.card.title, body: v.card.body })
      imported++
    }
    if (imported > 0) {
      const r = await reindex(dir)
      if (!r.ok) return { ok: false, error: r.error || '导入后重建索引失败（卡片文件已写入）' }
    }
    return { ok: true, total: parsed.pack.cards.length, imported, skippedDup, skippedInvalid, errors }
  } catch (e) {
    return { ok: false, error: `导入语料包失败：${errMsg(e)}` }
  }
}

module.exports = {
  ensureLayout,
  reindex,
  status,
  listCards,
  readCard,
  saveCard,
  deleteCard,
  recall,
  markUsed,
  saveDraft,
  listDrafts,
  readDraft,
  deleteDraft,
  findDuplicates,
  exportPack,
  importPack,
  _internal: { cardsDir, inboxDir, dataDir, trashDir, indexFile, loadCardsFromDisk, todayStamp },
}