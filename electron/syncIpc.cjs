// ============ 主进程 · 云盘文件同步与私有网盘转发（3.8.4 · F1/F5 从 main.cjs 拆出）============
'use strict'

const fsp = require('fs/promises')
const { assertSyncPath } = require('./syncPath.cjs')
const { webdavRequest, s3Request } = require('./remoteSync.cjs')

/**
 * @param {object} deps
 * @param {import('electron').IpcMain} deps.ipcMain
 * @param {import('electron').Dialog} deps.dialog
 * @param {() => any} deps.getSecretVault
 */
function registerSyncIpc({ ipcMain, dialog, getSecretVault }) {
  // 🔴 2026-10-07 六维审计 P2：sync:readFile / sync:writeFile 原先直接吃渲染层传来的任意路径，
  //    等于把「任意文件读写」原语暴露出去。收窄规则（绝对路径 + .yfe 结尾或其派生名 .yfe.*）
  //    已于 2026-10-10（W3-2 · §11.1 L3）抽到 `electron/syncPath.cjs`，此处直接用。

  // ---- 云盘文件同步（#031 桌面版）：经主进程 fs 读写用户选定的同步目录 ----
  // 渲染进程 nodeIntegration=false，无法直接 require('fs')；所有文件 IO 必须走 IPC 到主进程。
  // 桌面版云同步把加密后的 .yfe 文件写在用户选定的云盘同步目录里，由 OneDrive/WPS 云盘 等客户端搬运。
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
      // ⚠️ 这里必须区分「文件不存在」与「读取失败」，二者语义天差地别：
      //   ENOENT = 首次同步尚无同步文件 → 安全地当作空库（text: null）；
      //   EACCES / EBUSY / EPERM = 权限被拒或文件被占用（云盘客户端搬运文件时最常见）
      //     → 必须如实上报为读取失败。若一并当成空库，渲染端会认为「云端为空」，
      //       随后一次 push 就用本地内容整体覆盖掉云端的真实快照（2026-09-14 审计 P0-2）。
      // 另：不 throw 而是返回结构化结果——Electron 会把跨 IPC 的异常重新包装，
      //     原始 err.code 在渲染端会丢失，届时同样无法区分。
      if (e && e.code === 'ENOENT') return { ok: true, text: null }
      return { ok: false, reason: e && e.message ? String(e.message) : String(e) }
    }
  })
  ipcMain.handle('sync:writeFile', async (_e, p, text) => {
    try {
      // 原子写：先写 tmp，再把旧文件改名 .bak（回退用），最后 rename tmp 为正文件，避免写崩损坏。
      // ⚠️ 注意 .bak 落在**同步目录**里，会被网盘客户端一并上传（同一份数据占双倍流量）。
      //    这是**有意保留的取舍**：同步文件只有云端那一份，留一个上一版副本是最后的自救手段。
      //    （2026-09-19 六维审计 P2-3 记下这个取舍，不再当"忘了删"处理；要改就得连带想清楚
      //      写坏时拿什么回退。）
      const safe = assertSyncPath(p)
      const tmp = safe + '.tmp'
      await fsp.writeFile(tmp, String(text), 'utf-8')
      try {
        await fsp.rename(safe, safe + '.bak')
      } catch {
        /* 首次写入无旧文件，忽略 */
      }
      await fsp.rename(tmp, safe)
      return { ok: true, error: null }
    } catch (err) {
      return { ok: false, error: String(err) }
    }
  })

  // ---- 私有网盘同步（3.0.2 · WebDAV / S3 兼容）：同样经主进程代发，破同源策略 ----
  // 🔴 凭据（WebDAV 密码 / S3 secretKey）由渲染层随每次请求传入，主进程**不落盘、不记忆**。
  //    ⚠️ 渲染层也不把凭据写进 localStorage 明文？——不：凭据存 settingsKV（本地专属、已被
  //     EXCLUDED_META_KEYS 排除出同步载荷，永不随 .yfe 上云），见 desktopCloudSync.ts。
  // 🔴 这两条 handler 只做「URL 协议白名单 + 转发」，具体请求语义在 electron/remoteSync.cjs。
  // 3.8.0 · S1-3：网盘凭据可按 secretRef 由主进程解出（渲染层不再持有密码 / secretKey）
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

module.exports = { registerSyncIpc }
