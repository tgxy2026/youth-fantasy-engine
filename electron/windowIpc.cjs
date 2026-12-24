// ============ 主进程 · 托盘 / 全屏 / 老板键 / 应用图标（3.8.4 · F1/F5 从 main.cjs 拆出）============
'use strict'

const path = require('path')
const fs = require('fs')
const { Tray, Menu, nativeImage } = require('electron')

/**
 * @param {object} deps
 * @param {import('electron').IpcMain} deps.ipcMain
 * @param {import('electron').App} deps.app
 * @param {import('electron').BrowserWindow} deps.win
 * @param {any} deps.bossKey
 * @param {any} deps.appIcon
 * @param {{ tray: any }} deps.trayState
 */
function registerWindowIpc({ ipcMain, app, win, bossKey, appIcon, trayState }) {
  /**
   * ============ 系统托盘（3.3.2 · 2026-10-31 主人反馈 F6）============
   *
   * 【为什么加】老板键会 `win.hide()`，任务栏图标也随之消失。进程其实还活着、数据也安全，
   *   但站在用户角度就是"整个软件没了"，只能去开始菜单重开。加一个托盘图标，
   *   点它就回来 —— Windows 会自动把它收进任务栏右侧那个 `^` 折叠区（用户截图确认的位置）。
   *
   * 【边界】
   *   · 托盘**常驻**（软件运行期间一直有），不是"只在老板键后出现"：这样即使快捷键注册失败，
   *     用户也有一个明确的恢复入口。
   *   · 关闭窗口（X）仍然是**退出**（`window-all-closed` → quit），不偷偷驻留后台。
   *   · 托盘创建失败**绝不阻断启动**：只打日志，退回"无托盘"行为（老板键照旧可用）。
   *   · 退出时销毁，否则图标会留在托盘区直到用户把鼠标划过去（Windows 的已知表现）。
   */
  const createTray = () => {
    if (trayState.tray) return
    try {
      const iconPath = path.join(__dirname, 'icon.ico')
      const image = nativeImage.createFromPath(iconPath)
      if (image.isEmpty()) {
        console.warn('[tray] 图标读不到，跳过托盘：' + iconPath)
        return
      }
      // 托盘里只有 16px，用原图会被系统粗暴缩放（发糊）；显式缩一次更清楚
      trayState.tray = new Tray(image.resize({ width: 16, height: 16 }))
      trayState.tray.setToolTip('青春幻想引擎')
      trayState.tray.setContextMenu(Menu.buildFromTemplate([
        {
          label: '显示主窗口',
          click: () => bossKey.showWindow(win),
        },
        {
          label: '隐藏窗口（老板键）',
          click: () => { if (win && !win.isDestroyed() && win.isVisible()) bossKey.toggle(win) },
        },
        { type: 'separator' },
        {
          label: '退出',
          click: () => { app.quit() },
        },
      ]))
      // 左键单击直接恢复窗口：这是用户最直觉的动作，不该先弹菜单
      trayState.tray.on('click', () => bossKey.showWindow(win))
      trayState.tray.on('double-click', () => bossKey.showWindow(win))
    } catch (e) {
      console.warn('[tray] 创建托盘失败（不影响使用）：', e)
      trayState.tray = null
    }
  }

  // ---- 真·全屏切换（2.5.1 · B2）----
  // F11 进出无边框全屏，与浏览器同语义；启动行为不变（仍是上面的最大化窗口）。
  // 主进程只提供「设置 / 查询 / 状态推送」三个受控口子，按键判定在渲染层做 ——
  // 这样 F11 与 ESC 的语义只写一处，且不会与系统级全局快捷键打架。
  ipcMain.handle('window:setFullscreen', (_e, on) => {
    if (win.isDestroyed()) return false
    win.setFullScreen(!!on)
    return win.isFullScreen()
  })
  ipcMain.handle('window:isFullscreen', () => (win.isDestroyed() ? false : win.isFullScreen()))
  // 状态推送：用户直接按 F11（渲染层 toggle）之外，系统也可能改变全屏态
  //（如 Win+Shift+Enter 的系统级全屏）—— 界面开关必须跟随实际状态，不能只信自己的写入。
  // 🔴 Windows 实测坑：enter-full-screen 事件触发瞬间 win.isFullScreen() **还没翻转成 true**
  //（事件先于状态更新，读到的是旧值 false）——所以事件只当「状态可能变了」的信号，
  // 延迟一拍读实际值再推；快速连按时多次推送无妨，最终一次的读数就是终态。
  let fsPushTimer = null
  const pushFullscreen = () => {
    if (fsPushTimer) clearTimeout(fsPushTimer)
    fsPushTimer = setTimeout(() => {
      fsPushTimer = null
      if (win.isDestroyed() || win.webContents.isDestroyed()) return
      win.webContents.send('window:fullscreen-changed', win.isFullScreen())
    }, 120)
  }
  win.on('enter-full-screen', pushFullscreen)
  win.on('leave-full-screen', pushFullscreen)

  // ---- 老板键（3.3.2 · 规划 §15）----
  // 🔴 默认**不在主进程自动注册**：组合键会抢占系统/其他程序，交给渲染层按用户偏好申请，
  //    失败时界面能如实显示"被占用"，而不是启动时静默抢一个键。
  // 🔴 没有可用快捷键时 `toggle()` 拒绝隐藏 —— 否则窗口藏了、没有任何恢复入口。
  ipcMain.handle('boss:apply', (_e, accel) => bossKey.apply(win, accel))
  ipcMain.handle('boss:status', () => bossKey.status(win))
  ipcMain.handle('boss:toggle', () => bossKey.toggle(win))

  // ---- 预设桌面图标（3.2.0 · 规划 §16）----
  ipcMain.handle('appicon:supported', () => appIcon.supported())
  ipcMain.handle('appicon:list', () => appIcon.listPresets())
  ipcMain.handle('appicon:current', () => ({
    key: appIcon.currentKey(app),
    saved: appIcon.readSavedKey(app),
    shortcuts: appIcon.shortcutPaths(app).map(p => ({ path: p, exists: fs.existsSync(p) })),
  }))
  ipcMain.handle('appicon:apply', (_e, key) => {
    const r = appIcon.applyPreset(app, win, key)
    // 只有真正写成功才记偏好 —— 否则下次启动的自愈会拿一个没生效的值去比对
    if (r.ok) appIcon.writeSavedKey(app, r.key)
    return r
  })
  ipcMain.handle('appicon:reset', () => {
    const r = appIcon.applyPreset(app, win, 'default')
    if (r.ok) appIcon.writeSavedKey(app, 'default')
    return r
  })

  return { createTray }
}

/**
 * 启动自愈 + 图标自检（`--app-icon-selftest`）：
 * 升级安装会把快捷方式图标重建回默认，用户选的图标必须在下次启动时自动补回。
 */
function runIconStartup({ app, win, appIcon, iconSelftest }) {
  try {
    const saved = appIcon.readSavedKey(app)
    if (saved && saved !== 'default') {
      const r = appIcon.healIfNeeded(app, win, saved)
      if (r && r.healed) console.log('[appIcon] 启动自愈：桌面图标已恢复为「' + saved + '」')
      else if (r && r.ok === false) console.warn('[appIcon] 启动自愈未生效：', r.error)
    }
  } catch (e) {
    console.warn('[appIcon] 启动自愈异常（不影响使用）：', e && e.message ? e.message : e)
  }

  // 图标自检（`--app-icon-selftest`）：真机断言「应用后读回确实变了、还原后又变回去」。
  // 🔴 断言要自证前提：若本机没有快捷方式（未安装 / 便携版），必须报 SKIP 而不是假绿。
  if (!iconSelftest) return
  const log = (...a) => console.log('[icon-selftest]', ...a)
  try {
    const lnks = appIcon.existingShortcuts(app)
    const before = lnks.length ? appIcon.readIconOf(lnks[0]) : null
    log('快捷方式：', lnks.length ? lnks.join(' ; ') : '（无）')
    log('应用前图标：', before || '（读不到）')
    if (!appIcon.supported()) {
      console.log('APP_ICON_SELFTEST_SKIP 非 Windows 平台')
      app.exit(0)
    } else if (!lnks.length) {
      console.log('APP_ICON_SELFTEST_SKIP 本机没有桌面/开始菜单快捷方式（便携版或未安装）')
      app.exit(0)
    } else {
      const a = appIcon.applyPreset(app, win, 'fantasy')
      const afterA = appIcon.readIconOf(lnks[0])
      log('应用「幻想」：', JSON.stringify(a), '→ 读回：', afterA)
      const b = appIcon.applyPreset(app, win, 'elegant')
      const afterB = appIcon.readIconOf(lnks[0])
      log('应用「典雅」：', JSON.stringify(b), '→ 读回：', afterB)
      const c = appIcon.applyPreset(app, win, 'default')
      const afterC = appIcon.readIconOf(lnks[0])
      log('还原默认：', JSON.stringify(c), '→ 读回：', afterC)
      appIcon.writeSavedKey(app, 'default')
      const changed = !!afterA && afterA !== before && afterA !== afterB && /fantasy-/.test(afterA) && /elegant-/.test(afterB)
      // 「还原」的判据＝图标回到**快捷方式自己指向的那个主程序**（不是 process.execPath ——
      // dev 下那是 electron.exe，用它当基准会得出「还原失败」的假红）
      const wantDefault = appIcon.defaultIconOf(lnks[0])
      const restored = !!afterC && path.resolve(afterC) === path.resolve(wantDefault)
      log('还原基准（快捷方式 target）：', wantDefault)
      if (changed && restored) console.log('APP_ICON_SELFTEST_OK')
      else console.log(`APP_ICON_SELFTEST_FAIL changed=${changed} restored=${restored}`)
      app.exit(0)
    }
  } catch (e) {
    console.log('APP_ICON_SELFTEST_FAIL 异常：' + (e && e.message ? e.message : e))
    app.exit(0)
  }
}

module.exports = { registerWindowIpc, runIconStartup }
