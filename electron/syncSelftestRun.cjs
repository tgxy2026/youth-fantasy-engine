// 桌面主进程 · 同步整链自检的启动接线（从 main.cjs 拆出，行为零改动）
//
// 与 `--smoke-test` / `--desktop-auth-selftest` 同一类：只供自动化验证，正常启动不经过。
// 与它们的差别是**它要窗口**：判据是"界面上真的出现了/云端真的变了"，
// 所以这里等页面加载完再往渲染层注入，跑完即退。
'use strict'

/**
 * @param {object} deps
 * @param {import('electron').BrowserWindow} deps.win
 * @param {import('electron').App} deps.app
 * @param {string} deps.baseUrl 服务器根地址
 * @param {{name:string,password:string}} deps.account
 * @param {(o:object)=>Promise<object>} deps.login
 * @param {(o:object)=>Promise<object>} deps.loginPassword
 * @param {() => boolean} deps.hasTray
 * @param {() => Promise<object>} deps.showFromTray
 * @param {() => string} deps.getToken
 */
function attachSyncSelftest(deps) {
  const { win, app, baseUrl, account, login, loginPassword, hasTray, showFromTray, getToken } = deps
  // 延迟 require：正常启动完全不加载自检内核
  const { runSyncSelftest } = require('./syncSelftest.cjs')

  win.webContents.once('did-finish-load', () => {
    ;(async () => {
      // 兜底：任何一步卡住都要退出，不能留一个后台进程占着资料区
      const guard = setTimeout(() => {
        console.log('SYNC_SELFTEST FAIL 总超时（8 分钟）')
        app.exit(2)
      }, 8 * 60 * 1000)
      try {
        const r = await runSyncSelftest({
          win,
          baseUrl: String(baseUrl).replace(/\/+$/, ''),
          account,
          login,
          // 3.3.2 起界面上的登录方式就是"账号 + 密码直登"，自检必须走同一条路
          loginPassword,
          /** 托盘是否建起来了 + "点托盘恢复窗口"这条真实路径（F6） */
          hasTray,
          showFromTray,
          getToken,
        })
        clearTimeout(guard)
        app.exit(r.ok ? 0 : 1)
      } catch (err) {
        clearTimeout(guard)
        console.log('SYNC_SELFTEST FAIL 未捕获异常：' + (err && err.message ? err.message : err))
        app.exit(3)
      }
    })()
  })
}

module.exports = { attachSyncSelftest }
