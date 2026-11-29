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

/**
 * @param {object} opts
 * @param {string} opts.dataDir 便携 ./data 目录路径（仅作哈希与来源键，索引不落里面）
 * @param {object} opts.schema  shared/storeSchema.json
 * @param {() => { revision: string, loadStores: () => object | null }} opts.getSource
 * @param {(res:any, code:number, body:any) => void} opts.sendJson
 * @param {string} [opts.cacheRoot] 覆盖缓存目录（仅测试注入用）
 */
export function createPortableIndex({ dataDir, schema, getSource, sendJson, cacheRoot }) {
  const hash = createHash('sha256').update(path.resolve(dataDir)).digest('hex').slice(0, 12)
  const dir = cacheRoot || path.join(os.tmpdir(), 'yfe-portable-cache', hash)
  const sourceKey = path.resolve(dataDir)
  const index = createIndexStore({
    dbFile: path.join(dir, INDEX_FILE_NAME),
    schema,
  })

  function ensureSynced({ revision, fallbackText } = {}) {
    try {
      const src = getSource()
      const rev = revision ?? src?.revision ?? ''
      return index.ensureReady({
        sourceKey,
        revision: rev || '',
        loadStores: () => {
          const s = src?.loadStores?.()
          if (s) return s
          return fallbackText ? parseStoresText(fallbackText) : null
        },
      })
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) }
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

  function rebuildFromText(text, revision) {
    try {
      const stores = parseStoresText(text)
      if (!stores) { index.markStale(); return { ok: false, error: '数据源不是有效 PortableData' } }
      return index.rebuild({ sourceKey, revision: revision || '', stores })
    } catch (e) {
      index.markStale()
      return { ok: false, error: e instanceof Error ? e.message : String(e) }
    }
  }

  function forceRebuild() {
    const src = getSource()
    const stores = src?.loadStores?.()
    if (!stores) return { ok: false, error: '数据源尚未就绪或不可读' }
    return index.rebuild({ sourceKey, revision: src?.revision || '', stores })
  }

  async function handle(req, res, url) {
    const route = url.split('?')[0]
    if (!route.startsWith('/api/index/')) return false
    if (route === '/api/index/status' && req.method === 'GET') {
      sendJson(res, 200, index.status())
      return true
    }
    if (route === '/api/index/rebuild' && req.method === 'POST') {
      const r = forceRebuild()
      sendJson(res, r.ok ? 200 : 500, r)
      return true
    }
    sendJson(res, 405, { ok: false, error: 'method not allowed' })
    return true
  }

  return {
    index,
    ensureSynced,
    applyOpsSafe,
    rebuildFromText,
    forceRebuild,
    handle,
    status: () => index.status(),
    close: () => index.close(),
  }
}
