// ============ 描写素材库（4.1.1）· Electron 主进程 IPC 薄壳 ============
//
// 渲染进程不直接碰 fs：全部经由 preload 暴露的 `window.electronProseLibrary` 打到 `prose:*`。
// 纯逻辑 / 存储 / 索引在 shared/proseLibrary.cjs 与 shared/proseLibraryStore.cjs（可被 node 单测直接 require）。
//
// 🔴 安全边界（规划 §4.3）：
//   ① 目录只允许在用户选定目录的 cards / inbox / data / trash 内（resolveInsideDir 由 store 负责）；
//   ② 拒绝把库目录设在引擎源码仓库、引擎数据目录（userData）或数据文件所在目录之内；
//   ③ 所有接口返回 { ok, ... }，不抛异常；读取失败不当作空库；
//   ④ 查询文本只在内存用，不落盘、不写日志。
'use strict'

const fsp = require('fs/promises')
const path = require('path')
const P = require('../shared/proseLibrary.mjs')
const { checkDirAllowed } = require('../shared/proseLibraryNode.cjs')
const store = require('../shared/proseLibraryStore.cjs')

function createProseLibraryIpc({ ipcMain, app, dialog, dataFile }) {
  const userData = app.getPath('userData')
  const repoRoot = path.join(__dirname, '..')

  function forbiddenRoots() {
    const roots = [repoRoot, userData]
    try { if (dataFile) roots.push(path.dirname(String(dataFile() || ''))) } catch {}
    try { roots.push(app.getPath('documents')) } catch {}
    return roots
  }

  function guardDir(dir) {
    const r = checkDirAllowed(dir, forbiddenRoots())
    if (!r.ok) return r
    return { ok: true, dir: path.resolve(String(dir)) }
  }

  const wrap = (fn) => async (_e, payload) => {
    try {
      const r = await fn(payload && typeof payload === 'object' ? payload : {})
      return r && typeof r === 'object' ? r : { ok: false, error: '内部错误：空结果' }
    } catch (e) {
      return { ok: false, error: e && e.message ? String(e.message) : String(e) }
    }
  }

  ipcMain.handle('prose:status', wrap(async (p) => {
    const dir = typeof p.dir === 'string' ? p.dir.trim() : ''
    if (!dir) return store.status('')
    const g = guardDir(dir)
    if (!g.ok) return { ok: false, exists: false, cardCount: 0, enabledCount: 0, indexBuiltAt: 0, error: g.error }
    return store.status(g.dir)
  }))

  ipcMain.handle('prose:chooseDir', wrap(async () => {
    const r = await dialog.showOpenDialog({
      title: '选择描写素材库目录（建议放在本地固定磁盘，如 D:\\yfe-prose-materials）',
      properties: ['openDirectory', 'createDirectory'],
    })
    if (r.canceled || !r.filePaths || !r.filePaths.length) return { ok: false, cancelled: true, error: null }
    const dir = r.filePaths[0]
    const g = guardDir(dir)
    if (!g.ok) return { ok: false, error: g.error }
    try { store.ensureLayout(g.dir) } catch (e) { return { ok: false, error: `无法创建素材库子目录：${e && e.message ? e.message : String(e)}` } }
    const st = await store.status(g.dir)
    return { ok: true, dir: g.dir, status: st }
  }))

  ipcMain.handle('prose:pickTextFile', wrap(async () => {
    const r = await dialog.showOpenDialog({
      title: '选择要整理的文本文件（txt / md，只读）',
      properties: ['openFile'],
      filters: [{ name: '文本文件', extensions: ['txt', 'md', 'markdown'] }],
    })
    if (r.canceled || !r.filePaths || !r.filePaths.length) return { ok: false, cancelled: true, error: null }
    const file = r.filePaths[0]
    try {
      const st = await fsp.stat(file)
      if (!st.isFile()) return { ok: false, error: '所选路径不是文件' }
      if (st.size > P.LIMITS.pickTextFileMaxBytes) return { ok: false, error: `所选文件超过 ${Math.round(P.LIMITS.pickTextFileMaxBytes / 1024)} KB 上限` }
      const text = await fsp.readFile(file, 'utf-8')
      return { ok: true, name: path.basename(file), text }
    } catch (e) {
      return { ok: false, error: `读取所选文件失败：${e && e.message ? e.message : String(e)}` }
    }
  }))

  ipcMain.handle('prose:list', wrap(async (p) => {
    const g = guardDir(p.dir); if (!g.ok) return g
    return store.listCards(g.dir, { query: p.query, filter: p.filter, offset: p.offset, limit: p.limit, withBody: p.withBody === true })
  }))

  ipcMain.handle('prose:readCard', wrap(async (p) => {
    const g = guardDir(p.dir); if (!g.ok) return g
    return store.readCard(g.dir, p.id)
  }))

  ipcMain.handle('prose:saveCard', wrap(async (p) => {
    const g = guardDir(p.dir); if (!g.ok) return g
    return store.saveCard(g.dir, p.card, { expectedUpdatedAt: p.expectedUpdatedAt })
  }))

  ipcMain.handle('prose:deleteCard', wrap(async (p) => {
    const g = guardDir(p.dir); if (!g.ok) return g
    return store.deleteCard(g.dir, p.id)
  }))

  ipcMain.handle('prose:reindex', wrap(async (p) => {
    const g = guardDir(p.dir); if (!g.ok) return g
    const r = await store.reindex(g.dir)
    if (!r.ok) return r
    return { ...r, status: await store.status(g.dir) }
  }))

  ipcMain.handle('prose:recall', wrap(async (p) => {
    const g = guardDir(p.dir); if (!g.ok) return g
    return store.recall(g.dir, {
      action: p.action, query: p.query, requirement: p.requirement,
      maxCards: p.maxCards, maxChars: p.maxChars, local: p.local === true,
      projectHash: p.projectHash,
    })
  }))

  ipcMain.handle('prose:markUsed', wrap(async (p) => {
    const g = guardDir(p.dir); if (!g.ok) return g
    return store.markUsed(g.dir, p.projectHash, p.cardIds)
  }))

  ipcMain.handle('prose:saveDraft', wrap(async (p) => {
    const g = guardDir(p.dir); if (!g.ok) return g
    return store.saveDraft(g.dir, p.id, p.draft)
  }))

  ipcMain.handle('prose:listDrafts', wrap(async (p) => {
    const g = guardDir(p.dir); if (!g.ok) return g
    return store.listDrafts(g.dir)
  }))

  ipcMain.handle('prose:readDraft', wrap(async (p) => {
    const g = guardDir(p.dir); if (!g.ok) return g
    return store.readDraft(g.dir, p.id)
  }))

  ipcMain.handle('prose:deleteDraft', wrap(async (p) => {
    const g = guardDir(p.dir); if (!g.ok) return g
    return store.deleteDraft(g.dir, p.id)
  }))

  // 4.1.1 · 增强：全库查重（只读索引，不改任何文件）
  ipcMain.handle('prose:duplicates', wrap(async (p) => {
    const g = guardDir(p.dir); if (!g.ok) return g
    return store.findDuplicates(g.dir)
  }))

  // 4.1.1 · 增强：导出语料包（用户选保存位置，写单个 JSON 文件；库内文件只读）
  ipcMain.handle('prose:exportPack', wrap(async (p) => {
    const g = guardDir(p.dir); if (!g.ok) return g
    const ex = await store.exportPack(g.dir)
    if (!ex.ok) return ex
    const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '')
    const r = await dialog.showSaveDialog({
      title: '导出语料包（本地备份 / 迁移用）',
      defaultPath: `yfe-prose-pack-${stamp}.json`,
      filters: [{ name: '语料包', extensions: ['json'] }],
    })
    if (r.canceled || !r.filePath) return { ok: false, cancelled: true, error: null }
    try {
      await fsp.writeFile(r.filePath, JSON.stringify(ex.pack, null, 2), 'utf-8')
      return { ok: true, path: r.filePath, count: ex.count }
    } catch (e) {
      return { ok: false, error: `写入语料包失败：${e && e.message ? e.message : String(e)}` }
    }
  }))

  // 4.1.1 · 增强：导入语料包（只导入合法卡片；重复跳过；编号冲突改用新编号；不覆盖现有卡）
  ipcMain.handle('prose:importPack', wrap(async (p) => {
    const g = guardDir(p.dir); if (!g.ok) return g
    const r = await dialog.showOpenDialog({
      title: '选择要导入的语料包（.json）',
      properties: ['openFile'],
      filters: [{ name: '语料包', extensions: ['json'] }],
    })
    if (r.canceled || !r.filePaths || !r.filePaths.length) return { ok: false, cancelled: true, error: null }
    const file = r.filePaths[0]
    try {
      const st = await fsp.stat(file)
      if (!st.isFile()) return { ok: false, error: '所选路径不是文件' }
      if (st.size > P.LIMITS.packFileMaxBytes) return { ok: false, error: `语料包超过 ${Math.round(P.LIMITS.packFileMaxBytes / 1024 / 1024)} MB 上限` }
      const text = await fsp.readFile(file, 'utf-8')
      const out = await store.importPack(g.dir, text)
      return { ...out, source: path.basename(file) }
    } catch (e) {
      return { ok: false, error: `读取语料包失败：${e && e.message ? e.message : String(e)}` }
    }
  }))
}

module.exports = { createProseLibraryIpc }