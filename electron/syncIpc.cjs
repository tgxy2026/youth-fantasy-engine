// ============ 主进程 · 云盘文件同步与私有网盘转发（3.8.4 · F1/F5 从 main.cjs 拆出）============
'use strict'

const fsp = require('fs/promises')
const path = require('path')
const crypto = require('crypto')
const { assertSyncPath } = require('./syncPath.cjs')
const { webdavRequest, s3Request } = require('./remoteSync.cjs')

const ALLOWED_SUBDIRS = new Set(['devices', 'tombstones'])
const SUBFILE_RE = /^[a-zA-Z0-9._-]+\.(yfe|json)$/i
const CONFLICT_COPY_RE = /(冲突|conflict|conflicted copy|同步副本|\(\d+\)|-\d{8}-\d{6})/i

function assertSyncDir(dirPath) {
  const s = typeof dirPath === 'string' ? dirPath : ''
  if (!s || !path.isAbsolute(s)) throw new Error('同步目录路径非法：必须为绝对路径')
  return s
}

function resolveSubfile(dirPath, subdir, fileName) {
  const base = assertSyncDir(dirPath)
  if (!ALLOWED_SUBDIRS.has(subdir)) throw new Error('不允许的同步子目录')
  const name = typeof fileName === 'string' ? fileName : ''
  if (!name || !SUBFILE_RE.test(name) || name.includes('..') || name.includes('/') || name.includes('\\')) {
    throw new Error('同步子文件名非法')
  }
  const dir = path.join(base, subdir)
  return { dir, file: path.join(dir, name) }
}

/**
 * @param {object} deps
 * @param {import('electron').IpcMain} deps.ipcMain
 * @param {import('electron').Dialog} deps.dialog
 * @param {() => any} deps.getSecretVault
 * @param {string} [deps.backupDir] 4.0.3：本地 .yfe.bak 存放目录（移出网盘同步目录以省一半流量与锁竞争）
 */
function registerSyncIpc({ ipcMain, dialog, getSecretVault, backupDir }) {
  // ---- 云盘文件同步（#031 桌面版）：经主进程 fs 读写用户选定的同步目录 ----
  ipcMain.handle('sync:chooseDir', async () => {
    const r = await dialog.showOpenDialog({
      title: '选择云盘同步文件夹（建议放进 OneDrive / WPS 云盘 等同步目录，即可跨设备同步）',
      properties: ['openDirectory', 'createDirectory'],
    })
    if (r.canceled || !r.filePaths.length) return null
    return r.filePaths[0]
  })
  ipcMain.handle('sync:readFile', async (_e, p) => {
    try {
      return { ok: true, text: await fsp.readFile(assertSyncPath(p), 'utf-8') }
    } catch (e) {
      if (e && e.code === 'ENOENT') return { ok: true, text: null }
      return { ok: false, reason: e && e.message ? String(e.message) : String(e) }
    }
  })
  let tmpSeq = 0
  ipcMain.handle('sync:writeFile', async (_e, p, text) => {
    let tmp = ''
    try {
      const safe = assertSyncPath(p)
      tmp = `${safe}.${process.pid}.${++tmpSeq}.tmp`
      await fsp.writeFile(tmp, String(text), 'utf-8')
      // 4.0.3：优先把回退副本写进本机 userData/sync-bak（copyFile 兼容跨盘符），
      // 避免 .bak 落在网盘同步目录里造成双倍上传与额外 rename 文件锁竞争。
      try {
        if (backupDir) {
          await fsp.mkdir(backupDir, { recursive: true })
          const key = crypto.createHash('sha256').update(safe).digest('hex').slice(0, 24)
          await fsp.copyFile(safe, path.join(backupDir, `${key}.yfe.bak`))
        } else {
          await fsp.rename(safe, safe + '.bak')
        }
      } catch {
        /* 首次写入无旧文件或备份失败不阻断正文件落盘 */
      }
      await fsp.rename(tmp, safe)
      return { ok: true, error: null }
    } catch (err) {
      if (tmp) await fsp.unlink(tmp).catch(() => {})
      return { ok: false, error: String(err) }
    }
  })

  // ---- 4.0.3：扫描网盘客户端生成的冲突副本（如「(冲突副本).yfe」「(1).yfe」）----
  ipcMain.handle('sync:listConflictCopies', async (_e, dirPath, baseName) => {
    try {
      const base = assertSyncDir(dirPath)
      const canonical = typeof baseName === 'string' ? baseName.toLowerCase() : ''
      const entries = await fsp.readdir(base, { withFileTypes: true })
      const files = []
      for (const ent of entries) {
        if (!ent.isFile()) continue
        const n = ent.name
        const ln = n.toLowerCase()
        if (ln === canonical) continue
        if (!ln.endsWith('.yfe')) continue
        if (!CONFLICT_COPY_RE.test(n)) continue
        const full = path.join(base, n)
        try {
          const st = await fsp.stat(full)
          files.push({ name: n, path: full, size: st.size, mtimeMs: st.mtimeMs })
        } catch { /* 跳过瞬态不可读文件 */ }
      }
      files.sort((a, b) => b.mtimeMs - a.mtimeMs)
      return { ok: true, files }
    } catch (e) {
      if (e && e.code === 'ENOENT') return { ok: true, files: [] }
      return { ok: false, files: [], error: e && e.message ? String(e.message) : String(e) }
    }
  })

  // ---- 4.0.3：按设备分文件目录同步 IPC（严格限定 devices/ 与 tombstones/ 子目录）----
  ipcMain.handle('sync:listDir', async (_e, dirPath, subdir) => {
    try {
      const base = assertSyncDir(dirPath)
      if (!ALLOWED_SUBDIRS.has(subdir)) throw new Error('不允许的同步子目录')
      const dir = path.join(base, subdir)
      const entries = await fsp.readdir(dir, { withFileTypes: true })
      const files = []
      for (const ent of entries) {
        if (!ent.isFile()) continue
        if (!SUBFILE_RE.test(ent.name)) continue
        const full = path.join(dir, ent.name)
        try {
          const st = await fsp.stat(full)
          files.push({ name: ent.name, size: st.size, mtimeMs: st.mtimeMs })
        } catch { /* 跳过瞬态不可读 */ }
      }
      return { ok: true, files }
    } catch (e) {
      if (e && e.code === 'ENOENT') return { ok: true, files: [] }
      return { ok: false, files: [], error: e && e.message ? String(e.message) : String(e) }
    }
  })
  ipcMain.handle('sync:readSubfile', async (_e, dirPath, subdir, fileName) => {
    try {
      const { file } = resolveSubfile(dirPath, subdir, fileName)
      return { ok: true, text: await fsp.readFile(file, 'utf-8') }
    } catch (e) {
      if (e && e.code === 'ENOENT') return { ok: true, text: null }
      return { ok: false, reason: e && e.message ? String(e.message) : String(e) }
    }
  })
  ipcMain.handle('sync:writeSubfile', async (_e, dirPath, subdir, fileName, text) => {
    let tmp = ''
    try {
      const { dir, file } = resolveSubfile(dirPath, subdir, fileName)
      await fsp.mkdir(dir, { recursive: true })
      tmp = `${file}.${process.pid}.${++tmpSeq}.tmp`
      await fsp.writeFile(tmp, String(text), 'utf-8')
      await fsp.rename(tmp, file)
      return { ok: true, error: null }
    } catch (err) {
      if (tmp) await fsp.unlink(tmp).catch(() => {})
      return { ok: false, error: String(err) }
    }
  })

  // ---- 私有网盘同步（3.0.2 · WebDAV / S3 兼容）：同样经主进程代发，破同源策略 ----
  ipcMain.handle('cloud:webdav', async (_e, url, init) => webdavRequest(url, {
    ...(init || {}),
    getSecret: ref => getSecretVault().get(ref),
  }))
  ipcMain.handle('cloud:s3', async (_e, spec) => {
    const p = { ...(spec || {}) }
    if (!p.secretKey && p.secretRef) {
      try { p.secretKey = await getSecretVault().get(String(p.secretRef)) } catch { /* 交给 s3Request 报鉴权失败 */ }
    }
    return s3Request(p)
  })
}

/** 4.0.3：退出前给渲染层最多 2.5s 完成云盘同步优雅 flush（避免防抖中的编辑滞留在内存） */
function registerQuitFlush({ app, ipcMain, BrowserWindow }) {
  let quitFlushCompleted = false
  ipcMain.on('sync:flush-done', () => { quitFlushCompleted = true })
  app.on('before-quit', (e) => {
    if (quitFlushCompleted) return
    const wins = BrowserWindow.getAllWindows().filter(w => !w.isDestroyed())
    if (!wins.length) return
    e.preventDefault()
    quitFlushCompleted = true
    try {
      wins[0].webContents.send('sync:flush-request')
    } catch {
      app.quit()
      return
    }
    const onDone = () => {
      clearTimeout(timer)
      app.quit()
    }
    const timer = setTimeout(() => {
      ipcMain.removeListener('sync:flush-done', onDone)
      app.quit()
    }, 2500)
    ipcMain.once('sync:flush-done', onDone)
  })
}

module.exports = { registerSyncIpc, registerQuitFlush, CONFLICT_COPY_RE }
