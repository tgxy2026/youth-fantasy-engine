// ============ 主进程 · 外置载荷 IPC（3.8.4 · F1/F5 从 main.cjs 拆出）============
//
// 备份载荷走内容寻址仓（分块 + gzip + 指纹），清单在老位置兼容读取。
// 🔴 store / id 会进文件路径，白名单是安全边界；任何不合法都必须拒绝。
'use strict'

const path = require('path')

/**
 * @param {object} deps
 * @param {import('electron').IpcMain} deps.ipcMain
 * @param {Set<string>} deps.blobStores
 * @param {RegExp} deps.blobIdRe
 * @param {any} deps.cas
 * @param {() => string} deps.dataFile
 * @param {() => boolean} deps.ownsCurrentData
 */
function registerPayloadIpc({ ipcMain, blobStores, blobIdRe, cas, dataFile, ownsCurrentData }) {
  function blobRoot() {
    return path.join(path.dirname(dataFile()), 'blobs')
  }
  /**
   * 内容寻址仓（S3）：与 legacy `<blobs>/<store>/<id>.json` 同根，
   * 因此 `setDataPath` 搬 `blobs` 时块与清单一起走，不需要额外通道。
   */
  const casInstances = new Map()
  const casOf = () => {
    const root = blobRoot()
    if (!casInstances.has(root)) casInstances.set(root, cas.createCasStore({ root }))
    return casInstances.get(root)
  }
  /** 解析外置记录路径；**任何不合法都返回 null**（store/id 会进路径 ⇒ 白名单是安全边界） */
  function resolveBlobPath(store, id) {
    if (typeof store !== 'string' || !blobStores.has(store)) return null
    if (typeof id !== 'string' || !blobIdRe.test(id)) return null
    const root = blobRoot()
    const abs = path.normalize(path.join(root, store, `${id}.json`))
    const rel = path.relative(root, abs)
    if (rel.startsWith('..') || path.isAbsolute(rel)) return null
    return abs
  }

  ipcMain.handle('payload:read', async (_e, store, id) => {
    try {
      const abs = resolveBlobPath(store, id)
      if (!abs) return { ok: false, error: '外置记录的 store / id 不合法' }
      const r = await casOf().read(store, id)
      if (r.missing) return { ok: true, missing: true }
      if (!r.ok) {
        // 缺块 / 篡改 / IO 失败：**如实报错**，绝不当成「还没有这份载荷」
        // （当成缺失的话，业务层会把它当空记录覆盖掉 —— 那是不可逆的）
        return { ok: false, error: r.error ?? '外置载荷读取失败' }
      }
      // 老位置（S2 的单文件）读到就地迁入 CAS：渐进迁移，不阻塞本次返回
      if (r.legacy) void casOf().migrateLegacy(store, id).catch(() => undefined)
      try {
        return { ok: true, value: JSON.parse(String(r.text)) }
      } catch {
        return { ok: false, error: '外置记录已损坏（JSON 解析失败）' }
      }
    } catch (err) {
      // 单条损坏只该丢这一条，不该掀翻整块功能
      return { ok: false, error: String(err) }
    }
  })

  /** 完整性校验（备份演练用）：能说清「缺了几个块」，而不是笼统的「载荷丢失」 */
  ipcMain.handle('payload:verify', async (_e, store, id) => {
    if (!resolveBlobPath(store, id)) return { ok: false, error: '外置记录的 store / id 不合法' }
    try { return casOf().verify(store, id) } catch (err) { return { ok: false, error: String(err) } }
  })

  /**
   * GC 第一阶段：只读盘点（标记 → 出报告）。
   * 返回的 `releasable` 是「未被引用且已超过宽限期」的块，界面确认后才允许第二步。
   */
  ipcMain.handle('payload:gc-plan', async (_e, opts) => {
    if (!ownsCurrentData()) return { ok: false, error: '数据目录未取得独占权' }
    try { return casOf().gcPlan(opts ?? {}) } catch (err) { return { ok: false, error: String(err) } }
  })

  /** GC 第二阶段：按清单清扫（会删文件；引擎内部会重新标记一次再删） */
  ipcMain.handle('payload:gc-run', async (_e, hashes, opts) => {
    if (!ownsCurrentData()) return { ok: false, error: '数据目录未取得独占权' }
    try { return await casOf().gcRun(hashes, opts ?? {}) } catch (err) { return { ok: false, error: String(err) } }
  })

  ipcMain.handle('payload:write', async (_e, store, id, text) => {
    if (!ownsCurrentData()) return { ok: false, error: '数据目录未取得独占权，已禁止写入。' }
    try {
      if (!resolveBlobPath(store, id)) return { ok: false, error: '外置记录的 store / id 不合法' }
      // S3：写进内容寻址仓（分块 + gzip + 指纹）。块已存在则自动去重，不重复落盘。
      const r = await casOf().write(store, id, String(text))
      return r.ok ? { ok: true } : { ok: false, error: r.error ?? '写入失败' }
    } catch (err) {
      return { ok: false, error: String(err) }
    }
  })

  ipcMain.handle('payload:del', async (_e, store, id) => {
    if (!ownsCurrentData()) return { ok: false, error: '数据目录未取得独占权，已禁止写入。' }
    try {
      if (!resolveBlobPath(store, id)) return { ok: false, error: '外置记录的 store / id 不合法' }
      // 只删清单（块留给 GC：它可能还被别的备份引用着）
      const r = await casOf().remove(store, id)
      return r.ok ? { ok: true } : { ok: false, error: r.error ?? '删除失败' }
    } catch (err) {
      return { ok: false, error: String(err) }
    }
  })

  ipcMain.handle('payload:list', async (_e, store) => {
    try {
      if (typeof store !== 'string' || !blobStores.has(store)) return { ok: false, error: '未知的外置 store', ids: [] }
      // 清单目录 + 尚未迁移的老位置一起列（渐进迁移期间两边都可能有）
      const r = casOf().listIds(store)
      if (!r.ok) return { ok: false, error: r.error ?? '列目录失败', ids: [] }
      return { ok: true, ids: r.ids }
    } catch (err) {
      return { ok: false, error: String(err), ids: [] }
    }
  })
}

module.exports = { registerPayloadIpc }
