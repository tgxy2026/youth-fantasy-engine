/**
 * 便携服务的本地索引路由与生命周期（3.8.0 · Phase S4-1）
 *
 * 单独成文件原因：`scripts/portable-server.mjs` 已过 1200 行，新模块一律外置组装。
 * 🔴 索引库落在系统临时目录哈希子目录下，绝不写进 `./data`（不跟 U 盘/同步走，删了可随时重建）。
 */
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { createIndexStore, INDEX_FILE_NAME } = require('../../shared/indexStore.cjs')

function parseStoresText(text) {
  try {
    const parsed = JSON.parse(String(text || ''))
    return parsed && typeof parsed === 'object' && parsed.stores && typeof parsed.stores === 'object'
      ? parsed.stores
      : null
  } catch {
    return null
  }
}

const MAX_INDEX_BODY = 1024 * 1024

/**
 * @param {object} opts
 * @param {string} opts.dataDir 便携 ./data 目录路径（仅作哈希与来源键，索引不落里面）
 * @param {object} opts.schema  shared/storeSchema.json
 * @param {() => { revision: string, loadStores: () => object | null }} opts.getSource
 * @param {(res:any, code:number, body:any) => void} opts.sendJson
 * @param {(req:any, maxBytes?:number) => Promise<Buffer|null>} [opts.readBody]
 * @param {string} [opts.cacheRoot] 覆盖缓存目录（仅测试注入用）
 */
export function createPortableIndex({ dataDir, schema, getSource, sendJson, readBody, cacheRoot }) {
  const hash = createHash('sha256').update(path.resolve(dataDir)).digest('hex').slice(0, 12)
  const dir = cacheRoot || path.join(os.tmpdir(), 'yfe-portable-cache', hash)
  const sourceKey = path.resolve(dataDir)
  const index = createIndexStore({
    dbFile: path.join(dir, INDEX_FILE_NAME),
    schema,
  })

  function ensureSynced({ revision, fallbackText } = {}) {
    try {
      if (index.status().ready) return { ok: true, rebuilt: false }
      // 冷重建分批执行：数据读写路径只点火，不让便携服事件循环卡在首次建库
      void ensureSyncedAsync({ revision, fallbackText }).catch(() => undefined)
      return { ok: true, rebuilding: true }
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) }
    }
  }

  function ensureSyncedAsync({ revision, fallbackText } = {}) {
    try {
      const src = getSource()
      const rev = revision ?? src?.revision ?? ''
      return index.ensureReadyAsync({
        sourceKey,
        revision: rev || '',
        loadStores: () => {
          const s = src?.loadStores?.()
          if (s) return s
          return fallbackText ? parseStoresText(fallbackText) : null
        },
      })
    } catch (e) {
      return Promise.resolve({ ok: false, error: e instanceof Error ? e.message : String(e) })
    }
  }

  function applyOpsSafe(ops, revision) {
    try {
      return index.applyOps(ops, { sourceKey, revision: revision || '' })
    } catch (e) {
      index.markStale()
      return { ok: false, stale: true, error: e instanceof Error ? e.message : String(e) }
    }
  }

  function noteRevisionSafe(revision) {
    try {
      return index.noteRevision({ sourceKey, revision: revision || '' })
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) }
    }
  }

  function rebuildFromText(text, revision) {
    try {
      const stores = parseStoresText(text)
      if (!stores) { index.markStale(); return { ok: false, error: '数据源不是有效 PortableData' } }
      void index.rebuildBatched({ sourceKey, revision: revision || '', stores }).catch(() => undefined)
      return { ok: true, rebuilding: true }
    } catch (e) {
      index.markStale()
      return { ok: false, error: e instanceof Error ? e.message : String(e) }
    }
  }

  function forceRebuild() {
    const src = getSource()
    const stores = src?.loadStores?.()
    if (!stores) return Promise.resolve({ ok: false, error: '数据源尚未就绪或不可读' })
    return index.rebuildBatched({ sourceKey, revision: src?.revision || '', stores })
  }

  async function parseJsonBody(req, res) {
    if (typeof readBody !== 'function') {
      sendJson(res, 501, { ok: false, error: '服务端未配置请求体读取器' })
      return null
    }
    const buf = await readBody(req, MAX_INDEX_BODY).catch(() => null)
    if (!buf) {
      sendJson(res, 413, { ok: false, error: '请求体过大' })
      return null
    }
    try {
      return JSON.parse(buf.toString('utf8'))
    } catch {
      sendJson(res, 400, { ok: false, error: '请求体不是有效 JSON' })
      return null
    }
  }

  async function handle(req, res, url) {
    const route = url.split('?')[0]
    if (!route.startsWith('/api/index/')) return false
    if (route === '/api/index/status' && req.method === 'GET') {
      sendJson(res, 200, index.status())
      return true
    }
    if (route === '/api/index/rebuild' && req.method === 'POST') {
      const r = await forceRebuild()
      sendJson(res, r.ok ? 200 : 500, r)
      return true
    }
    if (route === '/api/index/query' && req.method === 'POST') {
      const body = await parseJsonBody(req, res)
      if (body === null) return true
      try {
        if (!index.status().ready) await ensureSyncedAsync()
        const result = index.queryPage(String(body?.store || ''), body?.query ?? {})
        sendJson(res, 200, { ok: true, result })
      } catch (e) {
        sendJson(res, 500, { ok: false, unsupported: !index.available(), error: e instanceof Error ? e.message : String(e) })
      }
      return true
    }
    if (route === '/api/index/count' && req.method === 'POST') {
      const body = await parseJsonBody(req, res)
      if (body === null) return true
      try {
        if (!index.status().ready) await ensureSyncedAsync()
        const count = index.countByIndex(String(body?.store || ''), String(body?.index || ''), body?.value)
        sendJson(res, 200, { ok: true, count })
      } catch (e) {
        sendJson(res, 500, { ok: false, unsupported: !index.available(), error: e instanceof Error ? e.message : String(e) })
      }
      return true
    }
    if (route === '/api/index/fts' && req.method === 'POST') {
      const body = await parseJsonBody(req, res)
      if (body === null) return true
      try {
        if (!index.status().ready) await ensureSyncedAsync()
        const hits = index.searchFts(body ?? {})
        sendJson(res, 200, { ok: true, hits })
      } catch (e) {
        sendJson(res, 500, { ok: false, unsupported: !index.available(), error: e instanceof Error ? e.message : String(e) })
      }
      return true
    }
    sendJson(res, 405, { ok: false, error: 'method not allowed' })
    return true
  }

  return {
    index,
    ensureSynced,
    ensureSyncedAsync,
    applyOpsSafe,
    noteRevisionSafe,
    rebuildFromText,
    forceRebuild,
    handle,
    status: () => index.status(),
    close: () => index.close(),
  }
}
