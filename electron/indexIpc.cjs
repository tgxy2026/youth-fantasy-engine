// 桌面主进程 · 本地索引生命周期与 IPC 注册（3.8.0 · Phase S4-1）
//
// 单独成文件原因：electron/main.cjs 已超过 2000 行，不再往里堆逻辑。
// 🔴 索引库固定放在 userData/cache/index.sqlite，绝不随 setDataPath 搬进数据目录/网盘。
// 🔴 索引只是派生物：任何失败只记 lastError/置 stale，绝不抛给存储主链路。
const path = require('path')
const { createIndexStore, INDEX_FILE_NAME } = require('../shared/indexStore.cjs')

function safeParseStores(text) {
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
 * @param {string} opts.cacheDir 本机隔离缓存目录（固定 userData/cache）
 * @param {object} opts.schema   shared/storeSchema.json
 * @param {() => { dataFilePath: string, v3Store: any, readV2Text?: () => string | null }} opts.getSource
 */
function createDesktopIndexManager({ cacheDir, schema, getSource }) {
  const index = createIndexStore({
    dbFile: path.join(cacheDir, INDEX_FILE_NAME),
    schema,
  })

  function sourceKeyOf(filePath) {
    return path.resolve(String(filePath || ''))
  }

  function loadStoresFromSource(fallbackText) {
    const src = getSource()
    if (src?.v3Store && src.v3Store.exists()) {
      const assembled = src.v3Store.assemble()
      if (assembled?.data?.stores) return assembled.data.stores
    }
    if (fallbackText) {
      const parsed = safeParseStores(fallbackText)
      if (parsed) return parsed
    }
    if (typeof src?.readV2Text === 'function') {
      const parsed = safeParseStores(src.readV2Text())
      if (parsed) return parsed
    }
    return null
  }

  /** 启动装载或切换数据目录后确保索引健康且同步（缺失/损坏/换目录时自动重建） */
  function ensureSynced({ dataFilePath, revision, text } = {}) {
    try {
      if (index.status().ready) return { ok: true, rebuilt: false }
      // 冷重建分批执行：启动路径只负责点火，不阻塞主进程事件循环
      void ensureSyncedAsync({ dataFilePath, revision, text }).catch(() => undefined)
      return { ok: true, rebuilding: true }
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) }
    }
  }

  /** 需要「拿到重建结果」的调用方（IPC 查询 / 手动重建）走这里：分批 + 防重入。 */
  function ensureSyncedAsync({ dataFilePath, revision, text } = {}) {
    try {
      const src = getSource()
      const file = dataFilePath || src?.dataFilePath || ''
      const rev = revision ?? (src?.v3Store?.exists() ? src.v3Store.currentRevision() : '') ?? ''
      return index.ensureReadyAsync({
        sourceKey: sourceKeyOf(file),
        revision: rev || '',
        loadStores: () => loadStoresFromSource(text),
      })
    } catch (e) {
      return Promise.resolve({ ok: false, error: e instanceof Error ? e.message : String(e) })
    }
  }

  /** 增量 WAL 提交后同步更新索引（永不抛错阻断主库写入） */
  function applyOpsSafe(ops, { dataFilePath, revision } = {}) {
    try {
      const src = getSource()
      const file = dataFilePath || src?.dataFilePath || ''
      return index.applyOps(ops, {
        sourceKey: sourceKeyOf(file),
        revision: revision || '',
      })
    } catch (e) {
      index.markStale()
      return { ok: false, stale: true, error: e instanceof Error ? e.message : String(e) }
    }
  }

  /** 整库替换保存后全量重建索引（永不抛错；优先按本次新文本建，解析失败标 stale 不写回主库） */
  function rebuildAfterReplace({ dataFilePath, revision, text } = {}) {
    try {
      const src = getSource()
      const file = dataFilePath || src?.dataFilePath || ''
      const stores = text !== undefined ? safeParseStores(text) : loadStoresFromSource()
      if (!stores) { index.markStale(); return { ok: false, error: '数据源不可读' } }
      // 分批重建在后台跑：主库写盘已经成功，派生物迟到几毫秒不影响正确性
      void index.rebuildBatched({
        sourceKey: sourceKeyOf(file),
        revision: revision || '',
        stores,
      }).catch(() => undefined)
      return { ok: true, rebuilding: true }
    } catch (e) {
      index.markStale()
      return { ok: false, error: e instanceof Error ? e.message : String(e) }
    }
  }

  /** Checkpoint 轮转版本号时刷新索引来源版本（避免下次启动无意义全量重建） */
  function noteRevisionSafe({ dataFilePath, revision } = {}) {
    try {
      const src = getSource()
      const file = dataFilePath || src?.dataFilePath || ''
      return index.noteRevision({ sourceKey: sourceKeyOf(file), revision: revision || '' })
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) }
    }
  }

  function forceRebuild() {
    const src = getSource()
    const file = src?.dataFilePath || ''
    const rev = src?.v3Store?.exists() ? (src.v3Store.currentRevision() || '') : ''
    const stores = loadStoresFromSource()
    if (!stores) return Promise.resolve({ ok: false, error: '数据源尚未就绪或不可读' })
    return index.rebuildBatched({ sourceKey: sourceKeyOf(file), revision: rev, stores })
  }

  function registerIpc({ ipcMain, ownsCurrentData }) {
    ipcMain.handle('index:status', () => index.status())
    ipcMain.handle('index:rebuild', async () => {
      if (ownsCurrentData && !ownsCurrentData()) {
        return { ok: false, error: '数据目录未取得独占权' }
      }
      return forceRebuild()
    })
    ipcMain.handle('index:query-page', async (_e, store, query) => {
      try {
        if (!index.status().ready) await ensureSyncedAsync()
        return { ok: true, result: index.queryPage(String(store || ''), query ?? {}) }
      } catch (e) {
        return { ok: false, unsupported: !index.available(), error: e instanceof Error ? e.message : String(e) }
      }
    })
    ipcMain.handle('index:count', async (_e, store, indexName, value) => {
      try {
        if (!index.status().ready) await ensureSyncedAsync()
        return { ok: true, count: index.countByIndex(String(store || ''), String(indexName || ''), value) }
      } catch (e) {
        return { ok: false, unsupported: !index.available(), error: e instanceof Error ? e.message : String(e) }
      }
    })
    ipcMain.handle('index:fts', async (_e, query) => {
      try {
        if (!index.status().ready) await ensureSyncedAsync()
        return { ok: true, hits: index.searchFts(query ?? {}) }
      } catch (e) {
        return { ok: false, unsupported: !index.available(), error: e instanceof Error ? e.message : String(e) }
      }
    })
  }

  return {
    index,
    ensureSynced,
    ensureSyncedAsync,
    applyOpsSafe,
    noteRevisionSafe,
    rebuildAfterReplace,
    forceRebuild,
    registerIpc,
    status: () => index.status(),
    close: () => index.close(),
  }
}

module.exports = { createDesktopIndexManager }
