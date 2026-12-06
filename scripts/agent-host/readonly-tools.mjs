import fs from 'node:fs'
import readline from 'node:readline'
import path from 'node:path'
import os from 'node:os'

const DATA_FILE_NAME = 'youth-fantasy-engine-data.json'

// ---------- 参数与数据文件定位 ----------

export function parseArgs(argv) {
  const out = { dataFile: null, portableRoot: null }
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--data-file') out.dataFile = argv[++i] || null
    else if (argv[i] === '--portable-root') out.portableRoot = argv[++i] || null
  }
  return out
}

/** 桌面版 userData 目录（与 electron/main.cjs 的 app.getPath('userData') 同口径） */
export function desktopUserDataDir() {
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming')
    return path.join(appData, '青春幻想引擎')
  }
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Application Support', '青春幻想引擎')
  return path.join(os.homedir(), '.config', '青春幻想引擎')
}

/**
 * 解析数据文件路径。优先级：--data-file > --portable-root > 桌面默认。
 * 桌面自定义路径读 userData/data-location.json（与 main.cjs loadCustomPath 同口径：
 * 配置损坏 / 缺失 → 回落默认位置）。
 */
export function resolveDataFile(args) {
  if (args.dataFile) return path.resolve(args.dataFile)
  if (args.portableRoot) return path.join(path.resolve(args.portableRoot), 'data', DATA_FILE_NAME)
  const userData = desktopUserDataDir()
  try {
    const p = JSON.parse(fs.readFileSync(path.join(userData, 'data-location.json'), 'utf-8')).path
    if (typeof p === 'string' && p) return p
  } catch { /* 未自定义 / 配置损坏 → 默认位置 */ }
  return path.join(userData, DATA_FILE_NAME)
}


const BRIDGE_VERSION = '0.1.0'
const SUPPORTED_PROTOCOLS = ['2024-11-05', '2025-03-26', '2025-06-18']
const DEFAULT_PROTOCOL = '2024-11-05'

// ---------- 3.5.6 · 单章分段读取 ----------
// 🔴 与 `src/lib/agentHost/chapterRange.ts` **同一算法**：只读桥是 .mjs，不能 import 渲染层 TS；
//    改算法必须两边同步（`tests/mcpChapterRange.test.ts` 会对同一段文本比对版本号）。
const CHAPTER_RANGE_MAX_LIMIT = 20000

export function chapterVersionOf(content) {
  let hash = 0x811c9dc5
  for (let i = 0; i < content.length; i++) {
    hash ^= content.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return `v1-${content.length}-${(hash >>> 0).toString(16)}`
}

/** 解析可选的分段参数；非法值抛中文错误（与页面执行器同一套文案）。 */
export function parseChapterRangeArgs(args) {
  const hasOffset = args?.offset !== undefined && args?.offset !== null
  const hasLimit = args?.limit !== undefined && args?.limit !== null
  const version = args?.expectedVersion
  if (version !== undefined && version !== null && typeof version !== 'string') throw new Error('expectedVersion 必须是字符串。')
  if (!hasOffset && !hasLimit) return { explicit: false, offset: 0, limit: 0, expectedVersion: version || null }
  let offset = 0
  let limit = CHAPTER_RANGE_MAX_LIMIT
  if (hasOffset) {
    if (!Number.isInteger(args.offset) || args.offset < 0) throw new Error('offset 必须是不小于 0 的整数（字符位置）。')
    offset = args.offset
  }
  if (hasLimit) {
    if (!Number.isInteger(args.limit) || args.limit < 1 || args.limit > CHAPTER_RANGE_MAX_LIMIT) {
      throw new Error(`limit 必须是 1..${CHAPTER_RANGE_MAX_LIMIT} 的整数（字符数）。`)
    }
    limit = args.limit
  }
  return { explicit: true, offset, limit, expectedVersion: version || null }
}

// ---------- 数据读取（只读） ----------

/** 列表分页单次上限（条目数）：长清单（几千张卡 / 几万行）不允许一次全给外部客户端。 */
export const LIST_PAGE_MAX = 500

/**
 * 列表工具的可选分页（3.5.6）。
 *
 * 🔴 不传 `offset` / `limit` 时**原样返回数组** —— 旧客户端的响应结构一个字段都不变。
 * 传了才返回 `{ items, page }`，与单章分段同一套「游标 + 总数 + hasMore」口径。
 */
export function paginateList(items, args) {
  const hasOffset = args?.offset !== undefined && args?.offset !== null
  const hasLimit = args?.limit !== undefined && args?.limit !== null
  if (!hasOffset && !hasLimit) return items
  let offset = 0
  let limit = LIST_PAGE_MAX
  if (hasOffset) {
    if (!Number.isInteger(args.offset) || args.offset < 0) throw new Error('offset 必须是不小于 0 的整数（条目位置）。')
    offset = args.offset
  }
  if (hasLimit) {
    if (!Number.isInteger(args.limit) || args.limit < 1 || args.limit > LIST_PAGE_MAX) {
      throw new Error(`limit 必须是 1..${LIST_PAGE_MAX} 的整数（条数）。`)
    }
    limit = args.limit
  }
  if (offset > items.length) {
    throw new Error(`offset ${offset} 超出条目总数（共 ${items.length} 条）。请从 0 开始或按上次返回的 nextOffset 继续。`)
  }
  const page = items.slice(offset, offset + limit)
  const nextOffset = offset + page.length
  return { items: page, page: { offset, returned: page.length, total: items.length, nextOffset, hasMore: nextOffset < items.length } }
}

/** 列表工具共用的分页入参（schema 片段） */
export const LIST_PAGE_SCHEMA = {
  offset: { type: 'integer', minimum: 0, description: '起始条目位置，默认 0；不传 offset/limit 时返回整份清单（旧语义）' },
  limit: { type: 'integer', minimum: 1, maximum: 500, description: '本次最多返回的条目数，默认 500；上限 500' },
}

/** 各 store 主键 —— 与 storage/storeOps.PORTABLE_KEY_FIELDS 同口径（只列本桥要读的） */
const KEY_FIELDS = {
  projects: 'id', volumes: 'id', chapters: 'id', cardRecords: 'id', tableRows: 'id',
  formData: 'tabId', settingsKV: 'key',
}

/**
 * 规整 stores：兼容「记录数组」（便携端写盘原样）与「主键→记录」对象（桌面端）。
 * 对象形态下键全为纯数字 = 被数组展开污染过 → 按记录真实主键重建（同 normalizePortableData）。
 * 无主键记录不读入（本桥按 id 查询，无主键记录本来就查不到；不丢数据，文件原样不动）。
 */
function normalizeStores(raw) {
  const stores = Object.create(null)
  if (!raw || typeof raw !== 'object') return stores
  for (const [name, rows] of Object.entries(raw)) {
    if (!rows || typeof rows !== 'object') continue
    const kf = KEY_FIELDS[name] || 'id'
    const reindex = list => {
      const keyed = Object.create(null)
      for (const rec of list) {
        const v = rec && typeof rec === 'object' ? rec[kf] : null
        if (v != null && v !== '') keyed[String(v)] = rec
      }
      return keyed
    }
    if (Array.isArray(rows)) { stores[name] = reindex(rows); continue }
    const keys = Object.keys(rows)
    const polluted = keys.length > 0 && keys.every(k => /^\d+$/.test(k))
    stores[name] = polluted ? reindex(Object.values(rows)) : rows
  }
  return stores
}

const READONLY_V3_STORES = ['projects', 'volumes', 'chapters', 'cardRecords', 'tableRows', 'formData', 'settingsKV']
const READONLY_V3_SHARDED = new Set(['volumes', 'chapters', 'cardRecords', 'tableRows'])

function loadV3SnapshotReadonly(DATA_FILE) {
  const v3Dir = path.join(path.dirname(DATA_FILE), 'data-v3')
  const manifestPath = path.join(v3Dir, 'manifest.json')
  if (!fs.existsSync(manifestPath)) return null
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'))
  if (!manifest || typeof manifest !== 'object') return null
  const shardRoot = path.join(v3Dir, 'shards')
  const walRoot = path.join(v3Dir, 'wal')
  const rawStores = Object.create(null)
  for (const name of READONLY_V3_STORES) {
    if (!manifest.stores || !Object.hasOwn(manifest.stores, name)) { rawStores[name] = []; continue }
    const rows = []
    if (READONLY_V3_SHARDED.has(name)) {
      const d = path.join(shardRoot, name)
      let files = []
      try { files = fs.readdirSync(d).filter(f => f.endsWith('.json')) } catch { files = [] }
      for (const f of files) {
        try {
          const parsed = JSON.parse(fs.readFileSync(path.join(d, f), 'utf-8'))
          if (Array.isArray(parsed?.rows)) rows.push(...parsed.rows)
        } catch { /* skip unreadable shard */ }
      }
    } else {
      try {
        const parsed = JSON.parse(fs.readFileSync(path.join(shardRoot, `${name}.json`), 'utf-8'))
        if (Array.isArray(parsed?.rows)) rows.push(...parsed.rows)
      } catch { /* table not written yet */ }
    }
    rawStores[name] = rows
  }
  const keyed = normalizeStores(rawStores)
  let walFiles = []
  try { walFiles = fs.readdirSync(walRoot).filter(f => /^(\d+(-\d+)?)\.ndjson$/.test(f)).sort((a, b) => parseInt(a, 10) - parseInt(b, 10)) } catch { walFiles = [] }
  for (const file of walFiles) {
    let text = ''
    try { text = fs.readFileSync(path.join(walRoot, file), 'utf-8') } catch { continue }
    for (const line of text.split('\n')) {
      if (!line.trim()) continue
      let op
      try { op = JSON.parse(line) } catch { continue }
      if (!op || typeof op.s !== 'string' || !READONLY_V3_STORES.includes(op.s)) continue
      const key = String(op.k ?? '')
      if (!key) continue
      const map = keyed[op.s] || (keyed[op.s] = Object.create(null))
      if (op.t === 'del') delete map[key]
      else if (op.t === 'put' && op.v && typeof op.v === 'object') map[key] = op.v
    }
  }
  return {
    app: manifest.meta?.app || 'youth-fantasy-engine',
    kind: manifest.meta?.kind || 'portable-data',
    fileVersion: Number(manifest.meta?.fileVersion) || 2,
    savedAt: Number(manifest.savedAt) || 0,
    stores: keyed,
  }
}

export function createReadonlyTools(DATA_FILE, authorizedProjects = null, loadLive = null) {
  let cache = null // { mtimeMs, size, data }

  function scopeStores(stores) {
    if (!authorizedProjects) return stores
    const allowed = new Set(authorizedProjects)
    for (const [name, projectOf] of Object.entries({
      projects: row => row.id,
      volumes: row => row.projectId,
      chapters: row => row.projectId,
      cardRecords: row => row.projectId,
      tableRows: row => row.projectId,
    })) {
      stores[name] = Object.fromEntries(Object.entries(stores[name] ?? {}).filter(([, row]) => row && allowed.has(projectOf(row))))
    }
    for (const name of ['settingsKV', 'formData']) {
      stores[name] = Object.fromEntries(Object.entries(stores[name] ?? {}).filter(([key]) => allowed.has(key.split('::')[0])))
    }
    return stores
  }

  function loadData() {
    if (typeof loadLive === 'function') {
      const parsed = loadLive()
      if (!parsed || parsed.app !== 'youth-fantasy-engine' || parsed.kind !== 'portable-data') {
        throw new Error('实时库数据格式不正确，拒绝读取。')
      }
      return { fileVersion: parsed.fileVersion ?? 2, savedAt: parsed.savedAt ?? 0, stores: scopeStores(normalizeStores(parsed.stores)) }
    }
    const v3 = loadV3SnapshotReadonly(DATA_FILE)
    if (v3) {
      return { fileVersion: v3.fileVersion, savedAt: v3.savedAt, stores: scopeStores(v3.stores) }
    }
    let stat
    try {
      stat = fs.statSync(DATA_FILE)
    } catch {
      throw new Error(`找不到本机数据文件：${DATA_FILE}。本桥仅支持桌面版 / 便携版的本机数据文件；网页版没有本机数据文件，不可用。可用 --data-file 或 --portable-root 显式指定。`)
    }
    if (cache && cache.mtimeMs === stat.mtimeMs && cache.size === stat.size) return cache.data
    const parsed = JSON.parse(fs.readFileSync(DATA_FILE, 'utf-8'))
    if (!parsed || parsed.app !== 'youth-fantasy-engine' || parsed.kind !== 'portable-data') {
      throw new Error('数据文件格式不正确（缺少 app/kind 标记），拒绝读取。')
    }
    const stores = scopeStores(normalizeStores(parsed.stores))
    const data = { fileVersion: parsed.fileVersion ?? 1, savedAt: parsed.savedAt ?? 0, stores }
    cache = { mtimeMs: stat.mtimeMs, size: stat.size, data }
    return data
  }

  const rowsOf = (data, store) => Object.values(data.stores[store] || {})
  const byId = (data, store, id) => {
    const records = data.stores[store] || {}
    return Object.hasOwn(records, id) ? records[id] : undefined
  }

  function requireString(argsObj, key) {
    const v = argsObj?.[key]
    if (typeof v !== 'string' || !v) throw new Error(`参数 ${key} 必填（非空字符串）`)
    return v
  }

  // ---------- 白名单工具 ----------
  // 🔴 输出全部走显式字段名单：cover / portrait / portrait2 / atlasImage 等大字段不暴露，
  //    记录将来新增的字段也不会默认漏出。meta / settingsKV（除灵感夹）根本不在读取范围。

  const projectFields = p => ({
    id: p.id, name: p.name, genre: p.genre, intro: p.intro,
    projectType: p.projectType ?? 'full', createdAt: p.createdAt, updatedAt: p.updatedAt,
  })

  const TOOLS = [
    {
      name: 'yfe_bridge_info',
      description: '数据桥信息：数据文件位置、格式版本、各 store 记录数。只读；仅支持桌面版/便携版本机数据，网页版不可用。',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      handler() {
        const data = loadData()
        return {
          bridge: 'yfe-readonly-bridge', version: BRIDGE_VERSION, readonly: true,
          dataFile: DATA_FILE, fileVersion: data.fileVersion, savedAt: data.savedAt,
          counts: {
            projects: rowsOf(data, 'projects').length, chapters: rowsOf(data, 'chapters').length,
            cardRecords: rowsOf(data, 'cardRecords').length, tableRows: rowsOf(data, 'tableRows').length,
          },
          writeSupport: false, webSupported: false,
        }
      },
    },
    {
      name: 'yfe_list_projects',
      description: '列出全部小说项目（书名 / 题材 / 简介 / 形态 / 时间）。',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      handler() {
        return rowsOf(loadData(), 'projects').map(projectFields)
      },
    },
    {
      name: 'yfe_get_project',
      description: '单个项目详情 + 卷数 / 章节数 / 总字数统计。',
      inputSchema: { type: 'object', properties: { projectId: { type: 'string' } }, required: ['projectId'], additionalProperties: false },
      handler(a) {
        const data = loadData()
        const pid = requireString(a, 'projectId')
        const p = byId(data, 'projects', pid)
        if (!p) throw new Error(`项目不存在：${pid}`)
        const chapters = rowsOf(data, 'chapters').filter(c => c.projectId === pid)
        return {
          ...projectFields(p),
          stats: {
            volumes: rowsOf(data, 'volumes').filter(v => v.projectId === pid).length,
            chapters: chapters.length,
            totalWords: chapters.reduce((s, c) => s + (typeof c.wordCount === 'number' ? c.wordCount : 0), 0),
          },
        }
      },
    },
    {
      name: 'yfe_list_volumes',
      description: '项目的分卷列表（含自由卷标记）。',
      inputSchema: { type: 'object', properties: { projectId: { type: 'string' } }, required: ['projectId'], additionalProperties: false },
      handler(a) {
        const pid = requireString(a, 'projectId')
        return rowsOf(loadData(), 'volumes').filter(v => v.projectId === pid)
          .sort((x, y) => (x.order ?? 0) - (y.order ?? 0))
          .map(v => ({ id: v.id, title: v.title, description: v.description, order: v.order, isFree: v.isFree === true }))
      },
    },
    {
      name: 'yfe_list_chapters',
      description: '项目的章节清单（标题 / 状态 / 字数 / 排序，不含正文）。可按卷过滤；传 offset/limit 时分页返回（附 nextOffset 与总数）。',
      inputSchema: {
        type: 'object',
        properties: { projectId: { type: 'string' }, volumeId: { type: 'string' }, ...LIST_PAGE_SCHEMA },
        required: ['projectId'], additionalProperties: false,
      },
      handler(a) {
        const pid = requireString(a, 'projectId')
        const vid = typeof a?.volumeId === 'string' && a.volumeId ? a.volumeId : null
        return paginateList(rowsOf(loadData(), 'chapters')
          .filter(c => c.projectId === pid && (!vid || c.volumeId === vid))
          .sort((x, y) => (x.order ?? 0) - (y.order ?? 0))
          .map(c => ({
            id: c.id, title: c.title, volumeId: c.volumeId, order: c.order, status: c.status,
            wordCount: c.wordCount, excludeFromNumbering: c.excludeFromNumbering === true, updatedAt: c.updatedAt,
          })), a)
      },
    },
    {
      name: 'yfe_read_chapter',
      description: '读取单章内容（正文 + 摘要 + 状态）。默认返回完整正文；传 offset/limit 时按字符范围分段返回，附 nextOffset、hasMore 与 version，多段拼接时用 expectedVersion 核对是否同一版本。',
      inputSchema: {
        type: 'object',
        properties: {
          chapterId: { type: 'string' },
          offset: { type: 'integer', minimum: 0, description: '起始字符位置，默认 0' },
          limit: { type: 'integer', minimum: 1, maximum: 20000, description: '本次最多返回的字符数，默认整章；上限 20000' },
          expectedVersion: { type: 'string', description: '上次返回的 range.version；对不上说明正文已变化，需重新读取' },
        },
        required: ['chapterId'], additionalProperties: false,
      },
      handler(a) {
        const c = byId(loadData(), 'chapters', requireString(a, 'chapterId'))
        if (!c) throw new Error(`章节不存在：${a.chapterId}`)
        const parsed = parseChapterRangeArgs(a)
        const content = typeof c.content === 'string' ? c.content : ''
        const base = {
          id: c.id, projectId: c.projectId, volumeId: c.volumeId, title: c.title,
          summary: c.summary, status: c.status, wordCount: c.wordCount,
          createdAt: c.createdAt, updatedAt: c.updatedAt,
        }
        // 旧语义：不传范围参数时原样返回整章（content 保持 undefined 也不改成空串）。
        if (!parsed.explicit) return { ...base, content: c.content }
        const version = chapterVersionOf(content)
        if (parsed.expectedVersion && parsed.expectedVersion !== version) {
          throw new Error('正文已变化，请重新读取本章后再继续。')
        }
        if (parsed.offset > content.length) {
          throw new Error(`offset ${parsed.offset} 超出正文长度（共 ${content.length} 字）。请从 0 开始或按上次返回的 nextOffset 继续。`)
        }
        const text = content.slice(parsed.offset, parsed.offset + parsed.limit)
        const nextOffset = parsed.offset + text.length
        return {
          ...base,
          content: text,
          range: {
            offset: parsed.offset, returnedChars: text.length, totalChars: content.length,
            nextOffset, hasMore: nextOffset < content.length, version,
          },
        }
      },
    },
    {
      name: 'yfe_list_cards',
      description: '项目的设定卡清单（角色 / 世界观等，按页签过滤可选；不含立绘）。传 offset/limit 时分页返回。',
      inputSchema: {
        type: 'object',
        properties: { projectId: { type: 'string' }, tabId: { type: 'string' }, ...LIST_PAGE_SCHEMA },
        required: ['projectId'], additionalProperties: false,
      },
      handler(a) {
        const pid = requireString(a, 'projectId')
        const tab = typeof a?.tabId === 'string' && a.tabId ? a.tabId : null
        return paginateList(rowsOf(loadData(), 'cardRecords')
          .filter(c => c.projectId === pid && (!tab || c.tabId === tab))
          .sort((x, y) => (x.order ?? 0) - (y.order ?? 0))
          .map(c => ({ id: c.id, tabId: c.tabId, name: c.name, order: c.order })), a)
      },
    },
    {
      name: 'yfe_read_card',
      description: '读取单张设定卡的字段值（不含立绘图片）。',
      inputSchema: { type: 'object', properties: { cardId: { type: 'string' } }, required: ['cardId'], additionalProperties: false },
      handler(a) {
        const c = byId(loadData(), 'cardRecords', requireString(a, 'cardId'))
        if (!c) throw new Error(`设定卡不存在：${a.cardId}`)
        return { id: c.id, projectId: c.projectId, tabId: c.tabId, name: c.name, data: c.data, order: c.order }
      },
    },
    {
      name: 'yfe_list_table_rows',
      description: '项目的表格行清单（可按页签过滤；不含图鉴主图）。传 offset/limit 时分页返回。',
      inputSchema: {
        type: 'object',
        properties: { projectId: { type: 'string' }, tabId: { type: 'string' }, ...LIST_PAGE_SCHEMA },
        required: ['projectId'], additionalProperties: false,
      },
      handler(a) {
        const pid = requireString(a, 'projectId')
        const tab = typeof a?.tabId === 'string' && a.tabId ? a.tabId : null
        return paginateList(rowsOf(loadData(), 'tableRows')
          .filter(r => r.projectId === pid && (!tab || r.tabId === tab))
          .sort((x, y) => (x.order ?? 0) - (y.order ?? 0))
          .map(r => ({ id: r.id, tabId: r.tabId, order: r.order, updatedAt: r.updatedAt, createdAt: r.createdAt })), a)
      },
    },
    {
      name: 'yfe_read_table_row',
      description: '读取单行表格的字段值（不含图鉴主图）。',
      inputSchema: { type: 'object', properties: { rowId: { type: 'string' } }, required: ['rowId'], additionalProperties: false },
      handler(a) {
        const r = byId(loadData(), 'tableRows', requireString(a, 'rowId'))
        if (!r) throw new Error(`表格行不存在：${a.rowId}`)
        return { id: r.id, projectId: r.projectId, tabId: r.tabId, data: r.data, order: r.order }
      },
    },
    {
      name: 'yfe_get_form',
      description: '读取项目某页签的表单数据（世界设定 / 力量体系等母级设定）。',
      inputSchema: {
        type: 'object',
        properties: { projectId: { type: 'string' }, tabId: { type: 'string' } },
        required: ['projectId', 'tabId'], additionalProperties: false,
      },
      handler(a) {
        const pid = requireString(a, 'projectId')
        const tab = requireString(a, 'tabId')
        const rec = byId(loadData(), 'formData', `${pid}::${tab}`)
        if (!rec) throw new Error(`表单不存在：${pid}::${tab}`)
        return { projectId: pid, tabId: tab, data: rec.data }
      },
    },
    {
      name: 'yfe_list_inspirations',
      description: '项目的灵感夹条目（一句话灵感 + 时间 + 可选章节引用）。',
      inputSchema: { type: 'object', properties: { projectId: { type: 'string' } }, required: ['projectId'], additionalProperties: false },
      handler(a) {
        const pid = requireString(a, 'projectId')
        // 🔴 settingsKV 全库只放行这一个键；其余（含密钥 / 偏好 / 台账）一律不读。
        const rec = byId(loadData(), 'settingsKV', `${pid}::inspirationBox`)
        const items = Array.isArray(rec?.value) ? rec.value : []
        return items.map(it => ({ id: it.id, text: it.text, createdAt: it.createdAt, chapterId: it.chapterId }))
      },
    },
  ]

  const toolMap = new Map(TOOLS.map(t => [t.name, t]))
  return {
    tools: TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
    invoke(name, args) {
      const tool = toolMap.get(name)
      if (!tool) throw new Error('未知只读工具')
      return tool.handler(args ?? {})
    },
  }
}

// ---------- MCP stdio（JSON-RPC 2.0， newline-delimited） ----------

export function serveReadonlyBridge({ tools, invoke }) {
  function send(msg) {
    process.stdout.write(JSON.stringify(msg) + '\n')
  }
  const reply = (id, result) => send({ jsonrpc: '2.0', id, result })
  const replyError = (id, code, message) => send({ jsonrpc: '2.0', id, error: { code, message } })

  async function handleOne(msg) {
    if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
      return msg && msg.id != null ? { jsonrpc: '2.0', id: msg.id, error: { code: -32600, message: 'Invalid Request' } } : null
    }
    const { id, method, params } = msg
    if (id == null) return null // 通知（notifications/initialized 等）无需应答
    if (method === 'initialize') {
      const wanted = params?.protocolVersion
      return {
        jsonrpc: '2.0', id,
        result: {
          protocolVersion: SUPPORTED_PROTOCOLS.includes(wanted) ? wanted : DEFAULT_PROTOCOL,
          capabilities: { tools: {} },
          serverInfo: { name: 'yfe-readonly-bridge', version: BRIDGE_VERSION },
        },
      }
    }
    if (method === 'ping') return { jsonrpc: '2.0', id, result: {} }
    if (method === 'tools/list') return { jsonrpc: '2.0', id, result: { tools } }
    if (method === 'tools/call') {
      const rawArgs = params?.arguments
      const toolArgs = rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? rawArgs : {}
      try {
        const result = await invoke(params?.name, toolArgs)
        return { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] } }
      } catch (e) {
        return { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: (e && e.message) || String(e) }], isError: true } }
      }
    }
    return { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } }
  }

  async function handlePayload(payload) {
    if (Array.isArray(payload)) {
      if (!payload.length) { replyError(null, -32600, 'Invalid Request'); return }
      const out = []
      for (const item of payload) {
        try {
          const res = await handleOne(item)
          if (res) out.push(res)
        } catch {
          if (item && item.id != null) out.push({ jsonrpc: '2.0', id: item.id, error: { code: -32603, message: 'Internal error' } })
        }
      }
      if (out.length) send(out)
      return
    }
    try {
      const res = await handleOne(payload)
      if (res) send(res)
    } catch {
      if (payload && payload.id != null) replyError(payload.id, -32603, 'Internal error')
    }
  }

  const rl = readline.createInterface({ input: process.stdin, terminal: false })
  let inFlight = 0
  let stdinClosed = false
  const maybeExit = () => { if (stdinClosed && inFlight === 0) process.exit(0) }
  rl.on('line', line => {
    if (!line.trim()) return
    let msg
    try { msg = JSON.parse(line) } catch { replyError(null, -32700, 'Parse error'); return }
    inFlight++
    void handlePayload(msg).finally(() => {
      inFlight--
      maybeExit()
    })
  })
  rl.on('close', () => {
    stdinClosed = true
    maybeExit()
  })
}
