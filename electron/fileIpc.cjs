// ============ 文件导入导出 / PDF / 安装包 IPC（3.8.4 · C4/F5 从 main.cjs 拆出）============
'use strict'

const path = require('path')
const fs = require('fs')
const fsp = require('fs/promises')
const crypto = require('crypto')
const { verifyManifestSignature } = require('./updateDownload.cjs')

function registerFileIpc({ ipcMain, app, dialog, shell, BrowserWindow, dataFile, downloadInstaller, cancelActiveDownload }) {
  // 导出全部数据为便携版数据文件（保存到 U 盘等任意位置）
  ipcMain.handle('store:export', async (_e, text) => {
    const r = await dialog.showSaveDialog({
      title: '导出数据文件（可保存到 U 盘，供便携版使用）',
      defaultPath: '我的小说库.novel.json',
      filters: [{ name: '小说工坊数据文件', extensions: ['json'] }],
    })
    if (r.canceled || !r.filePath) return null
    await fsp.writeFile(r.filePath, String(text), 'utf-8')
    return r.filePath
  })

  /**
   * 把一段 HTML 渲染成 PDF 并保存（创作证据包 / 打印导出用）。
   *
   * 🔴 **为什么必须由主进程做，且必须走 Chromium 的打印引擎**：
   *    前端 PDF 库（jsPDF 一类）自带字体不含中文，硬套会输出一堆豆腐块；
   *    而中文子集化 / 嵌入字体是另一个大坑。Chromium 的 printToPDF 用系统字体，零依赖、中文无问题。
   *
   * 实现要点：
   *   · 用**隐藏窗口**加载（不能拿主窗口打 —— 那会把整个应用界面打进去）；
   *   · HTML 先落**临时文件**再 loadFile：`data:` URL 对超长内容会被截断（证据包轻松过几十 KB）；
   *   · 窗口禁用 JS：证据包是静态文档，禁用后更安全，且不影响排版。
   *
   * @returns 保存后的绝对路径；用户取消返回 null；失败抛异常（由调用方转成界面提示）
   */
  ipcMain.handle('export:pdf', async (e, html, defaultName) => {
    const parent = BrowserWindow.fromWebContents(e.sender) || undefined
    const saveOpts = {
      title: '保存为 PDF',
      defaultPath: String(defaultName || '导出文档.pdf'),
      filters: [{ name: 'PDF 文档', extensions: ['pdf'] }],
    }
    const r = parent ? await dialog.showSaveDialog(parent, saveOpts) : await dialog.showSaveDialog(saveOpts)
    if (r.canceled || !r.filePath) return null

    const tmp = path.join(app.getPath('temp'), `yfe-print-${crypto.randomUUID()}.html`)
    const tmpFileUrl = 'file:///' + tmp.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase()
    const partition = `yfe-pdf-${crypto.randomUUID()}`
    let win = null
    let timer = null
    try {
      await fsp.writeFile(tmp, String(html ?? ''), 'utf-8')
      win = new BrowserWindow({
        show: false,
        webPreferences: {
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          javascript: false,
          partition,
        },
      })
      // 阻断外部资源请求（防止 CSS url() / <img> 触发外网请求或挂起）
      win.webContents.session.webRequest.onBeforeRequest((details, callback) => {
        const u = String(details.url || '').toLowerCase()
        if (u.startsWith('data:') || u === tmpFileUrl || u.replace(/\/+/g, '/') === tmpFileUrl.replace(/\/+/g, '/')) {
          callback({ cancel: false })
        } else {
          callback({ cancel: true })
        }
      })
      const runPrint = async () => {
        await win.loadFile(tmp)
        return await win.webContents.printToPDF({ printBackground: true, pageSize: 'A4' })
      }
      const timeout = new Promise((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('PDF 渲染超时（超过 60 秒），请尝试减少导出章节数')), 60000)
      })
      const buf = await Promise.race([runPrint(), timeout])
      await fsp.writeFile(r.filePath, buf)
      return r.filePath
    } finally {
      if (timer) clearTimeout(timer)
      try { win?.destroy() } catch { /* 窗口已销毁 */ }
      try { await fsp.unlink(tmp) } catch { /* 临时文件清理失败不阻断导出 */ }
    }
  })

  // 从便携版数据文件导入（选择 U 盘上的数据文件，读取内容）
  ipcMain.handle('store:import', async () => {
    const r = await dialog.showOpenDialog({
      title: '导入数据文件（选择便携版 U 盘上的数据文件）',
      properties: ['openFile'],
      filters: [{ name: '小说工坊数据文件', extensions: ['json'] }],
    })
    if (r.canceled || !r.filePaths.length) return null
    return await fsp.readFile(r.filePaths[0], 'utf-8')
  })

  // 在资源管理器中显示数据文件（方便用户手动备份）
  ipcMain.handle('store:reveal', () => {
    shell.showItemInFolder(dataFile())
  })

  ipcMain.handle('store:path', () => dataFile())

  /** 是否是在「下载」文件夹里的真实 .exe（拉起 / 定位安装包的前置校验） */
  const isDownloadedInstaller = (p) => {
    try {
      const root = path.resolve(app.getPath('downloads')) + path.sep
      const abs = path.resolve(String(p || ''))
      return abs.startsWith(root) && /\.exe$/i.test(abs) && fs.statSync(abs).isFile()
    } catch {
      return false
    }
  }

  /**
   * @param {string} url
   * @param {string} fileName
   * @param {string} [expectedSha256] 3.6.2：渲染层从自建清单里取到的摘要。
   *   🔴 主进程**不自己取清单**（不给主进程新增网络出口）：只按传入值验，
   *      传入为空就等于"不校验"，结果里 `verified:false` 如实告诉界面。
   *      不符时内核删 `.part` 并返回失败 ⇒ 后面的 `launch-installer` 不会被调到。
   */
  ipcMain.handle('update:verifyManifest', (_e, manifest) => {
    return verifyManifestSignature(manifest)
  })

  ipcMain.handle('update:download', async (e, url, fileName, expectedSha256, manifest) => {
    const wc = e.sender
    return downloadInstaller({
      url,
      dir: app.getPath('downloads'),
      fileName,
      expectedSha256,
      manifest,
      // 进度节流在主进程内核里（≥200ms 一次），这里只负责转发给**发起下载的那个窗口**
      onProgress: (p) => {
        try {
          if (!wc.isDestroyed()) wc.send('update:progress', p)
        } catch {
          /* 窗口已关：忽略 */
        }
      },
    })
  })

  ipcMain.handle('update:cancel', () => ({ ok: cancelActiveDownload() }))

  // 拉起刚下好的安装器；closeApp=true 时随后退出本程序（覆盖更新时旧文件不能被占用）
  ipcMain.handle('update:launch-installer', async (_e, filePath, closeApp) => {
    try {
      const abs = path.resolve(String(filePath || ''))
      if (!isDownloadedInstaller(abs)) {
        return { ok: false, error: '只允许运行刚下载到「下载」文件夹里的安装包' }
      }
      const openErr = await shell.openPath(abs)
      if (openErr) return { ok: false, error: openErr }
      // 安装向导已起来；留 3 秒把界面提示显示完再退出，避免「点完窗口就没了」
      if (closeApp) setTimeout(() => app.quit(), 3000)
      return { ok: true }
    } catch (err) {
      return { ok: false, error: String(err) }
    }
  })

  // 在资源管理器里定位安装包（用户想稍后自己装时用）
  ipcMain.handle('update:reveal-file', async (_e, filePath) => {
    try {
      const abs = path.resolve(String(filePath || ''))
      if (!isDownloadedInstaller(abs)) return { ok: false, error: '文件不在「下载」文件夹里' }
      shell.showItemInFolder(abs)
      return { ok: true }
    } catch (err) {
      return { ok: false, error: String(err) }
    }
  })
}

module.exports = { registerFileIpc }
