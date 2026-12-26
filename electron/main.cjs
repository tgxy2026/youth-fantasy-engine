// Electron 主进程：窗口 + 本地数据文件读写（IPC）
// 数据文件保存在系统用户数据目录（Windows: C:\Users\<用户>\AppData\Roaming\<应用名>\），
// 格式与便携（U 盘）版完全一致 —— 可互相导出导入。
// 🔴 `safeStorage` 不能漏（2026-10-31 实机抓到）：3.3.2 的桌面登录要用它加密令牌。
//    漏了不会在语法检查/单测里暴露，只在真机启动时抛 ReferenceError —— 而它位于
//    `app.whenReady()` 的同步段里，一抛就把**后面所有 IPC 注册与窗口创建**全跳过，
//    表现为「双击没反应 / 桌面版整个打不开」。教训：主进程新增能力时，
//    `require('electron')` 的解构列表要跟着改。
const { app, BrowserWindow, ipcMain, dialog, shell, session, safeStorage } = require('electron')
const path = require('path')
// 3.8.0 · S1-1：表定义真源（与 src/lib/storage/schemaRegistry.ts 共用同一份 JSON）
const STORE_SCHEMA = require('../shared/storeSchema.json')
const fs = require('fs')
const fsp = require('fs/promises')
const net = require('net')
const { createHash } = require('crypto')
// 2.9.0 · 应用内下载安装包的内核（按需懒加载，避免冷启动解析无关网络模块）
let _updateDownloadMod = null
const getUpdateDownload = () => (_updateDownloadMod ??= require('./updateDownload.cjs'))
const downloadInstaller = (...args) => getUpdateDownload().downloadInstaller(...args)
const cancelActiveDownload = (...args) => getUpdateDownload().cancelActiveDownload(...args)
// 3.0 · W0-2 老用户数据迁移内核（探测旧 userData / 窗口前复制旧 IDB / 读写整库 JSON / profile / 卸载引导）
const migration = require('./migration.cjs')
// 3.0 · W3-2 同步文件路径闸（2026-10-10 从本文件抽出成独立模块 —— 规则可读、可被单测审读）
const { registerAgentIpc } = require('./agentIpc.cjs')
const { registerAuthIpc } = require('./authIpc.cjs')
const { registerFileIpc } = require('./fileIpc.cjs')
const { registerNetIpc } = require('./netIpc.cjs')
const { registerDataPathIpc } = require('./dataPathIpc.cjs')
const { registerPayloadIpc } = require('./payloadIpc.cjs')
const { registerSyncIpc, registerQuitFlush } = require('./syncIpc.cjs')
const { registerWindowIpc, runIconStartup } = require('./windowIpc.cjs')
// 3.0.2 · 私有网盘同步内核（WebDAV / S3 兼容）：渲染进程受同源策略限制，跨域请求必须由主进程代发
// 3.1.2 · 应用图标（桌面快捷方式）切换内核：内置三套预设图标 → 解包到 userData → 改写 .lnk
const appIcon = require('./appIcon.cjs')
// 3.2.2 · 审计 C2：换数据位置时把外置目录（blobs）一起搬走的内核（可被单测直接验）
// 3.8.0 · S2：分域存储引擎（manifest + shards + wal）。放在 shared/ 是因为
// 便携服务的 Node 进程要用同一份实现（两端分片口径必须完全一致）。
const v3 = require('../shared/v3Store.cjs')
// 3.8.0 · S3：内容寻址仓（SHA-256 + gzip 分块），与便携服务共用同一份实现
const cas = require('../shared/casStore.cjs')
// 3.3.2 · P1-5b 桌面账号登录（浏览器授权 + 回环端口 + safeStorage 存令牌）
const desktopAuth = require('./desktopAuth.cjs')
// 3.8.0 · S1-2：本机凭证仓（safeStorage 加密，固定 userData，不随数据目录搬迁）
const { createSecretVault, registerVaultIpc } = require('./secretVault.cjs')
// 3.8.0 · S1-3：流式网络代理（密钥在主进程注入，SSE/上传都不经渲染层）
const { createNetProxy } = require('./netProxy.cjs')
// 3.8.0 · S4-1：可重建本地索引层（node:sqlite WAL + FTS5，固定 userData/cache）
const { createDesktopIndexManager } = require('./indexIpc.cjs')
// 3.3.2 · §16 老板键（全局快捷键隐藏/恢复 + 通知渲染层保存）
const bossKey = require('./bossKey.cjs')
// 3.3.2 · 桌面端同步整链自检（`--desktop-sync-selftest`）：仅传参时按需 require，避免普通启动加载整套自检模块
// 3.8.4 批 16：本地数据文件 IPC 拆到 storeIpc.cjs（通道名/语义不变）
const { registerStoreIpc } = require('./storeIpc.cjs')
// 3.7.4 · WCP 本地 Agent 工作区：默认根 / 路径穿越锁定 / 原子增量写 / outbox 回流归档
const wcpWorkspace = require('./wcpWorkspace.cjs')
// 4.1.1 · 描写素材库（全局功能；数据放引擎外用户目录，主进程只做薄壳）
const { createProseLibraryIpc } = require('./proseLibraryIpc.cjs')

/**
 * 账号服务器地址（3.3.2 · 2026-10-31 起用户不用再填）。
 *
 * 🔴 默认写死线上地址；测试/自检用环境变量 `YFE_CLOUD_BASE` 覆盖。
 *    不放到渲染层：桌面登录由主进程发起，渲染层只需要"输入账号密码"。
 *
 * 🔴 **必须用域名，不许用 IP**（2026-10-31 主人指出后改）：
 *    · 域名走 HTTPS（Caddy 自动证书），令牌与正文都不再明文过公网；IP 那条是 http。
 *    · IP 会变（换机器 / 换线路就废），域名不变；用户重装也不用改任何东西。
 *    · 服务端同源校验比对的是 Host，域名下才是正常形态（IP 只是备案前的临时入口，
 *      现在仍可用，但只作为兜底，不再作为默认）。
 */

/** 系统托盘句柄（模块级：`will-quit` 在模块作用域，必须能拿到它才能销毁） */
const trayState = { tray: null }
/** 凭证仓句柄（S1-2；netProxy / remoteSync 在注册时按需取用） */
let secretVault = null
/** 本地索引管理器（S4-1；will-quit 时关闭 WAL 句柄） */
let desktopIndex = null
/**
 * data-v3 引擎实例（3.8.0 · S2），按目录缓存。
 * 🔴 引擎持有 WAL 会话句柄（持久 fd）：每次 new 一个会「每批 op 开一个新文件 + 旧句柄泄漏」。
 */
const v3Instances = new Map()
/** 关掉全部引擎句柄（退出 / 换数据目录前必须调） */
function closeAllV3() {
  for (const inst of v3Instances.values()) {
    try { inst.close?.() } catch { /* 已关 */ }
  }
  v3Instances.clear()
}

/**
 * 从 `Set-Cookie` 里取出会话令牌。
 *
 * 🔴 网页版登录接口把令牌放在 Cookie（`yfe_sid=<token>`）里，响应体不带令牌。
 *    桌面版要的就是这个值 —— 它和 Bearer 用的是同一串（服务端 `issueSession` 的 `r.token`）。
 *    取不到就如实报错，不要退回"登录成功但同步全 401"。
 */


const SMOKE_TEST = process.argv.includes('--smoke-test')
/**
 * 桌面端同步整链自检（`--desktop-sync-selftest=<服务器地址>`）。
 *
 * 【为什么需要它】3.3.2 的「云→桌面→改→云」与「冲突三选一」两条验收项，
 * 一直卡在"自动化工具控制不到 Electron 窗口"。而主进程本身就是这个窗口的宿主，
 * 可以直接往**真实渲染层**注入点击/输入，再从服务器读云端状态做判据 ——
 * 这条链路以前只能人工点，现在能一条命令跑完（实现见 `syncSelftest.cjs`）。
 *
 * 🔴 只在显式传参时生效，正常启动完全不经过这里。
 */
const DESKTOP_SYNC_SELFTEST = (() => {
  const a = process.argv.find((x) => x.startsWith('--desktop-sync-selftest='))
  return a ? a.slice('--desktop-sync-selftest='.length) : ''
})()
/** 自检用的账号（服务端开 `YFE_REGISTER=open` 时会在第一次运行时自动注册） */
const argOf = (prefix, dflt) => {
  const a = process.argv.find((x) => x.startsWith(prefix))
  return a ? a.slice(prefix.length) : dflt
}
const SELFTEST_ACCOUNT = {
  name: argOf('--selftest-user=', 'sync-selftest'),
  password: argOf('--selftest-pass=', 'Selftest!332'),
}

/**
 * 桌面登录自检（`--desktop-auth-selftest=<服务器地址>`）。
 *
 * 【为什么需要它】桌面登录要开系统浏览器，窗口又不受自动化工具控制，
 * 所以「真桌面进程能不能走通登录」以前只能靠人工点。加上这个开关后，
 * 主进程会用**和生产完全相同的流程**（回环端口 + PKCE + 换令牌 + 写安全存储）跑一次，
 * 只是把「打开浏览器」换成把授权地址打印到 stdout，外部脚本可以接着完成登录。
 *
 * 🔴 只在显式传参时生效，正常启动完全不受影响；跑完直接退出，不创建窗口。
 */
const DESKTOP_AUTH_SELFTEST = (() => {
  const a = process.argv.find((x) => x.startsWith('--desktop-auth-selftest='))
  return a ? a.slice('--desktop-auth-selftest='.length) : ''
})()
// 3.1.2 · 图标自检：真机跑一遍「应用 → 读回 → 还原」，供封装后 / CI 验证快捷方式确实被改（详见下方实现）
const ICON_SELFTEST = process.argv.includes('--app-icon-selftest')
/**
 * 3.2.2 · 审计 D1（P1）：是否**放行**多实例。
 *
 * 🔴 默认**不允许**：两个进程用同一个资料区时，各自持有整库内存快照，
 *    谁后写盘谁赢 —— 另一窗口的修改会被静默覆盖（审计实测：窗口 A 写 `AUDIT-A` 已落盘，
 *    窗口 B 在旧稿上写 `AUDIT-B` 后，磁盘只剩 B，A 的内容消失，而两个窗口都显示"已保存"）。
 *    原子写盘只能防"写了一半"，防不住"拿旧数据覆盖新数据"。
 *
 * 保留开关是给**审计/回归**用的：要验证「双开不互相覆盖」必须真起两个进程，
 * 而在单实例锁下第二个进程会直接退出、根本造不出现场。
 */
const ALLOW_MULTI_INSTANCE = process.argv.includes('--multi-instance')

/**
 * 单实例锁：拿不到锁 = 已有实例在跑 ⇒ 聚焦它、本进程立刻退出（不建窗口、不注册 IPC）。
 *
 * ⚠️ 锁的作用域是 **userData 目录**：用不同 `--user-data-dir` 启动的两个实例各自拿锁、互不影响
 *    （实机回归正是靠这一点隔离测试资料区）。
 * ⚠️ `--smoke-test` / `--app-icon-selftest` 也走这道锁：它们本就该用临时 user-data-dir 单独跑。
 */
if (!ALLOW_MULTI_INSTANCE) {
  const gotLock = app.requestSingleInstanceLock()
  if (!gotLock) {
    // 🔴 只 quit 不够：下面 app.whenReady() 仍会排队，可能在退出前把窗口建出来。
    //    CommonJS 顶层 return 是合法的（模块被包在函数里）⇒ 直接结束本模块。
    app.quit()
    return
  }
  app.on('second-instance', () => {
    // 用户重复启动：把已有窗口叫到前面（最小化过就先还原），不要让第二个进程另起炉灶
    const w = BrowserWindow.getAllWindows()[0]
    if (!w || w.isDestroyed()) return
    try {
      if (w.isMinimized()) w.restore()
      if (!w.isVisible()) w.show()
      w.focus()
    } catch { /* 窗口正在销毁：忽略 */ }
  })
}

/**
 * 自定义数据文件位置的配置。
 * 刻意放在 userData 目录（而不是数据文件旁边）：配置本身绝不能被云盘同步走，
 * 否则 A 机的路径配置会被同步到 B 机，把 B 机指向错误的目录。
 */
function locationFile() {
  return path.join(app.getPath('userData'), 'data-location.json')
}

/** 用户自定义的数据文件路径（null = 用默认位置）。启动时读一次，之后由 IPC 维护。 */
let customDataPath = null

function loadCustomPath() {
  try {
    const p = JSON.parse(fs.readFileSync(locationFile(), 'utf-8')).path
    if (typeof p === 'string' && p) customDataPath = p
  } catch {
    customDataPath = null // 未自定义 / 配置损坏 → 回落到默认位置
  }
}

/**
 * 本地数据文件路径。
 * 默认在用户数据目录（Windows: C:\Users\<用户>\AppData\Roaming\<应用名>\），
 * 用户可改到云盘同步目录里（WPS 云盘 / OneDrive 等）实现跨设备同步。
 */
function dataFile() {
  return customDataPath || path.join(app.getPath('userData'), 'youth-fantasy-engine-data.json')
}

/**
 * 读取本地数据文件，返回**三态**（渲染层据此决定是否允许写盘）：
 *   { text, missing:false }                   读到内容
 *   { text:null, missing:true }               文件不存在（首次使用，属正常）
 *   { text:null, missing:false, error:'…' }   读取失败（被云盘/杀软占用、权限、IO）——🔴 危险
 *
 * 🔴 为什么必须区分「不存在」与「读失败」：
 *   旧实现把**所有**异常都吞成 null，渲染层分辨不出，于是把"读失败"当成"空库"启动；
 *   用户只要动一下数据（哪怕只是启动时自动播种示范项目），空库就会覆盖磁盘上的真实文件。
 *   这条路径不可逆 —— 必须让渲染层知道"文件在，但没读出来"。
 */
function readDataFileSync() {
  const file = dataFile()
  try {
    return { text: fs.readFileSync(file, 'utf-8'), missing: false }
  } catch (e) {
    if (e && e.code === 'ENOENT') return { text: null, missing: true }
    return { text: null, missing: false, error: (e && e.message) || String(e) }
  }
}

/**
 * 原子写盘：先写 .tmp，再 rename 覆盖正文件。
 *
 * 为什么必须原子：数据文件可能被放进 WPS 云盘 / OneDrive 等同步目录，
 * 若像以前那样直接 writeFile 覆盖，云盘客户端可能在「写了一半」时抓拍上传，
 * 另一台设备拉到的就是截断的 JSON —— 解析失败后应用会以空库启动，
 * 用户会以为数据全没了。rename 在同一分区内是原子操作，可彻底避免半截文件。
 *
 * 刻意不留 .bak：同步目录里多一份副本会让云盘流量翻倍，
 * 且应用内已有快照（snapshots）机制兜底，不需要再叠一层。
 */
/**
 * 🔴 2026-09-22 六维审计 P1：tmp 名必须**每次唯一**。
 *
 * 原来两条写路径共用 `file + '.tmp'`：关窗时防抖中的异步写（`store:save`）仍在途，
 * 同步写（`store:save-sync`）又进来写同一个 tmp —— rename 可能把**写了一半的内容**搬成正文件，
 * 恰好破坏这两个函数本来要防的「截断 JSON」。加 pid + 递增序号即可：
 * 同进程内不会重名，跨进程靠 pid 区分（且同步/异步两条路径各自独立）。
 */
let __tmpSeq = 0
const tmpNameOf = (file) => `${file}.${process.pid}.${++__tmpSeq}.tmp`

function writeAtomicSync(file, text) {
  const tmp = tmpNameOf(file)
  try {
    fs.writeFileSync(tmp, text, 'utf-8')
    fs.renameSync(tmp, file)
  } catch (e) {
    try { fs.unlinkSync(tmp) } catch { /* 清理失败无所谓：名字唯一，不会污染后续写 */ }
    throw e
  }
}

async function writeAtomic(file, text) {
  const tmp = tmpNameOf(file)
  try {
    await fsp.writeFile(tmp, String(text), 'utf-8')
    await fsp.rename(tmp, file)
  } catch (e) {
    try { await fsp.unlink(tmp) } catch { /* 同上 */ }
    throw e
  }
}

app.whenReady().then(async () => {
  // 字体枚举权限（2026-09-28 · 社区需求）：渲染层 navigator.queryLocalFonts() 需要
  // local-fonts 权限。Chromium 把它归为需授权能力，Electron 无授权 UI、无 handler 时
  // 对该权限默认拒绝 —— 必须显式放行。
  // 🔴 2026-10-07 六维审计 P2：原先一律 `callback(true)` —— 把 media / geolocation /
  //    notifications / midi 等一并放行，安全面大于必要；且原注释「与未设 handler 的默认
  //    批准行为一致」依赖 Electron 的版本默认值（新版对不少权限已改为默认拒绝），不可靠。
  //    现**只放行 local-fonts**。已核：全项目只有 fontPrefs.ts 的 queryLocalFonts 用到权限
  //    API ⇒ 收窄不影响任何现有功能。将来若要用别的权限，往这个集合里加即可。
  const ALLOWED_PERMISSIONS = new Set(['local-fonts'])
  try {
    session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => {
      callback(ALLOWED_PERMISSIONS.has(permission))
    })
    session.defaultSession.setPermissionCheckHandler((_wc, permission) => ALLOWED_PERMISSIONS.has(permission))
  } catch { /* 权限注册失败不挡启动：字体枚举降级为预置清单 + 自定义输入 */ }

  loadCustomPath() // 恢复用户自定义的数据文件位置（若有）

  // 按真实数据目录持有系统端口锁：同目录的数据文件共享 blobs，不能只锁文件名。
  // 持有的所有锁随进程退出释放；端口碰撞时保守拒绝写入。
  const ownedDataPaths = new Set()
  const dataGuards = []
  function dataIdentity(file) {
    const parent = fs.realpathSync(path.dirname(file))
    return process.platform === 'win32' ? parent.toLowerCase() : parent
  }
  async function acquireDataGuard(file) {
    let identity
    try { identity = dataIdentity(file) } catch { return false }
    if (ownedDataPaths.has(identity)) return true
    // 与便携服务使用相同目录身份和端口范围，跨形态也不能并行写同一目录。
    const port = 20000 + createHash('sha256').update(identity).digest().readUInt32BE(0) % 10000
    const server = net.createServer(socket => socket.destroy())
    try {
      await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve) })
    } catch { return false }
    dataGuards.push(server)
    ownedDataPaths.add(identity)
    return true
  }
  await acquireDataGuard(dataFile())
  function ownsCurrentData() {
    try { return ownedDataPaths.has(dataIdentity(dataFile())) } catch { return false }
  }

  // 🔴 3.0 · W0-2：**窗口创建前**先把旧版 IndexedDB 目录复制过来。
  //    时机是关键 —— IDB 是进程内 LevelDB，窗口起来后再替换目录不生效且可能损坏；
  //    仅在「新 userData 尚无 IndexedDB 目录」时执行（全新首启）。失败不挡启动。
  try {
    const mr = migration.precopyLegacyIdb()
    if (mr.copied) console.log('[migration] 已复制旧版 IndexedDB 目录到新 userData')
  } catch (e) {
    console.warn('[migration] 复制旧 IDB 目录失败（不挡启动）：', e && e.message)
  }
  // ---- 3.3.2 · 桌面账号登录 IPC（3.8.4 · C4/F5 拆到 authIpc.cjs）----
  const { tokenVault, runDesktopLogin, runPasswordLogin, authOriginOf } = registerAuthIpc({ ipcMain, app, safeStorage, fs, shell, desktopAuth })

  // ---- 桌面登录自检（`--desktop-auth-selftest=<baseUrl>`）：跑完即退，不建窗口 ----
  //
  // 与 `--smoke-test` 同一类：只供自动化/流水线验证，正常启动完全不经过这里。
  if (DESKTOP_AUTH_SELFTEST) {
    ;(async () => {
      const r = await runDesktopLogin({
        baseUrl: DESKTOP_AUTH_SELFTEST,
        // 把「打开浏览器」换成打印地址：外部脚本可以接着完成登录，不必真弹浏览器
        openBrowser: async (url) => { console.log('DESKTOP_AUTH_URL ' + url) },
      })
      if (r.ok) {
        const who = r.user && r.user.name ? r.user.name : '-'
        console.log(`DESKTOP_AUTH_OK user=${who} persisted=${r.persisted === true}`)
      } else {
        console.log('DESKTOP_AUTH_FAIL ' + (r.error || 'unknown'))
      }
      app.exit(r.ok ? 0 : 1)
    })()
    return
  }

  // ---- 凭证仓（S1-2）----
  secretVault = createSecretVault({
    safeStorage,
    fsp,
    file: path.join(app.getPath('userData'), 'vault.enc.json'),
  })
  registerVaultIpc({ ipcMain, vault: secretVault })
  // 3.9.1：第二凭据源 = 云会话令牌（只允许 `cloud:token` 这一个 ref 取到；来源受 origin 白名单约束）
  createNetProxy({ ipcMain, session, getVault: () => secretVault, getCloudToken: () => tokenVault.load() || '', getAuthOrigin: authOriginOf })

  // ---- 存储相关 IPC ----
  /**
   * 分域存储（data-v3）实例。目录**跟随数据文件**（与 blobs 同口径），
   * 这样把数据位置改到云盘/移动盘时，分片与 WAL 一起走。
   */
  /** 按目录取引擎实例（缓存见模块级 `v3Instances`） */
  const v3Of = (file) => {
    const dir = path.join(path.dirname(file), v3.V3_DIR)
    if (!v3Instances.has(dir)) {
      v3Instances.set(dir, v3.createV3Store({ dir, schema: STORE_SCHEMA }))
    }
    return v3Instances.get(dir)
  }

  desktopIndex = createDesktopIndexManager({
    cacheDir: path.join(app.getPath('userData'), 'cache'),
    schema: STORE_SCHEMA,
    getSource: () => ({
      dataFilePath: dataFile(),
      v3Store: v3Of(dataFile()),
      readV2Text: () => readDataFileSync().text,
    }),
  })
  desktopIndex.registerIpc({ ipcMain, ownsCurrentData })

  registerStoreIpc({
    ipcMain, fs, fsp, path, shell, dataFile, ownsCurrentData, v3Of, readDataFileSync, writeAtomic, writeAtomicSync, desktopIndex,
  })


  // ---- 外置大块数据（sidecar）----
  //
  // 【为什么要有它】备份载荷每份是一个项目的整包正文，**写完就再也不变**，却躺在整库 JSON 里
  // ⇒ 作者每敲一个字，都要把上百 MB 没动过的历史重新 stringify + 写盘一遍（表现为明显卡顿）。
  //   挪到独立文件后，主 JSON 只留元数据，写盘体积降一个数量级。
  //
  // 🔴 与便携版（scripts/portable-server.mjs 的 /api/blob）**同一套语义**：
  //    两端都只外置「登记过的 store」，store / id 都过白名单，都是原子写。
  //    差异只在传输（这里是 IPC，那边是 HTTP）。
  //
  // 🔴 外置目录**跟随数据文件**（含用户自定义到云盘的情况）：否则换位置后载荷就找不到了。
  // 3.8.0 · S1-1：外置白名单由 shared/storeSchema.json 派生，不再手写字面量。
  const BLOB_STORES = new Set(
    (STORE_SCHEMA.stores || []).filter(s => s.external && s.external.desktop).map(s => s.name),
  )
  // 允许安全的单个内部点号（媒体分片 ID 形如 `media-<projectId>-m<hash>.<len>`），严格拦截 `..`、首尾点号与路径分隔符
  const BLOB_ID_RE = /^[A-Za-z0-9_-](?:[A-Za-z0-9_-]|\.(?=[A-Za-z0-9_-])){0,95}$/
  registerPayloadIpc({ ipcMain, blobStores: BLOB_STORES, blobIdRe: BLOB_ID_RE, cas, dataFile, ownsCurrentData })


  // 导出 / PDF / 导入 / 定位（3.8.4 · C4/F5 拆到 fileIpc.cjs）
  registerFileIpc({ ipcMain, app, dialog, shell, BrowserWindow, dataFile, downloadInstaller, cancelActiveDownload })

  // ---- 3.7.4 · WCP 本地 Agent 工作区 ----
  // 🔴 默认根锁定在**真实数据文件同级** `wcp-workspaces/`；写入前做可写探活。
  //    渲染层只传相对清单，主进程负责路径穿越拦截与 outbox 免删。
  wcpWorkspace.registerWcpWorkspaceIpc({ ipcMain, app, shell, dialog, dataFile, ownsCurrentData })
  // ---- 4.1.1 · 描写素材库（数据在引擎外用户目录；拒绝仓库 / userData / 数据目录之内）----
  createProseLibraryIpc({ ipcMain, app, dialog, dataFile })
  ipcMain.handle('agent:bridge-script-path', () => {
    const root = app.isPackaged ? process.resourcesPath : path.join(__dirname, '..')
    const script = path.join(root, 'scripts', 'mcp', app.isPackaged ? 'yfe-readonly.mjs' : 'yfe-readonly-desktop.mjs')
    return fs.existsSync(script) ? script : ''
  })
  // ---- 连接模式服务 + Agent 可写工具宿主（3.4.3；3.8.4 · C4/F5 拆到 agentIpc.cjs）----
  const agentIpc = registerAgentIpc({ ipcMain, app, getWindow: () => win, dialog, shell, secretVault, dataFile, v3Of })

  // ---- 自定义数据文件位置（3.8.4 · 拆到 dataPathIpc.cjs）----
  registerDataPathIpc({
    ipcMain, app, dialog, closeAllV3, acquireDataGuard, dataFile, writeAtomic, locationFile, v3Of, desktopIndex,
    getCustomDataPath: () => customDataPath,
    setCustomDataPath: (next) => { customDataPath = next },
  })

  // ---- 3.0 · W0-2 老用户数据迁移 ----
  ipcMain.handle('migration:probe', () => migration.probeLegacy())
  ipcMain.handle('migration:readLegacyJson', () => migration.readLegacyJson())
  ipcMain.handle('migration:writeNewJson', (_e, text) => migration.writeNewJson(text))
  ipcMain.handle('migration:copyProfile', () => migration.copyLegacyProfile())
  ipcMain.handle('migration:findUninstaller', () => migration.findLegacyUninstaller())
  ipcMain.handle('migration:runUninstaller', (_e, p) => migration.runUninstaller(p))
  ipcMain.handle('migration:revealLegacyDir', () => migration.revealLegacyDir())

  // ---- 云盘文件同步与私有网盘转发（3.8.4 · 拆到 syncIpc.cjs）----
  registerSyncIpc({
    ipcMain,
    dialog,
    getSecretVault: () => secretVault,
    backupDir: path.join(app.getPath('userData'), 'sync-bak'),
  })

  // ---- 主进程代发 HTTP 请求（联网检索用）----
  // 为什么必须绕到主进程：搜索接口（自建 SearXNG、Jina、Exa 等）不返回 Access-Control-Allow-Origin，
  //   渲染进程直连会被同源策略拦掉；桌面版没有自己的服务器，唯一的「后端」就是这个主进程。
  //   与当年网页版那条 /api/ai 反代同一个道理 —— 但请求不出本机，比走服务器更干净。
  //
  // 🔴 它是一个通用 HTTP 客户端，边界必须收窄（否则等于给渲染进程开了一个万能网络出口）：
  //   · 只允许 http/https —— 拒绝 file: 等协议，否则可以借它读本地文件
  //   · 只带调用方显式给出的头，**剔除 cookie / referer / origin / host**（主进程的会话 cookie 不该被带走）
  //   · 限时 30s；响应超 2MB 直接中止（搜索结果是几十 KB 量级，防止大文件把内存吃满）
  //   · 跟随重定向后再校验最终 URL 协议
  //   · 永不 throw —— Electron 跨 IPC 的异常会被重新包装、原始信息丢失，一律返回结构化结果
  // ---- 2.9.0 · 应用内下载安装包（把「检查更新」的终点从「开系统浏览器」改成「回内下载 + 拉起安装器」）----
  // 🔴 三道边界：
  //   ① 目标目录由**主进程**钉死在「下载」文件夹 —— 渲染层给的是文件名，不能指定路径；
  //   ② 文件名校验也在主进程（见 updateDownload.cjs 的 sanitizeInstallerName：只取 basename + 强制 .exe）；
  //   ③ 拉起安装器前**再校验一次**「路径确实在下载文件夹里、是 .exe、且真实存在」——
  //      这个口子只用来跑刚下好的安装包，绝不能变成「执行任意 exe」的万能入口。
  // 安装包拉起 / 定位（3.8.4 · C4/F5 拆到 fileIpc.cjs）

  // 退出本程序（安装前腾出被占用的文件）。走 app.quit ⇒ 各窗口触发 beforeunload ⇒ 渲染层同步存盘
  ipcMain.handle('app:quit', () => {
    setTimeout(() => app.quit(), 150)
    return { ok: true }
  })

  registerNetIpc({ ipcMain, session, shell })

  // ---- 主窗口 ----
  const win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 768,
    minHeight: 600,
    // 🔴 2026-09-17 老大反馈：桌面版点开后默认是个小窗，希望**窗口化全屏**。
    //    show:false 是配套动作 —— 否则会先闪一下 1280×820 的小窗、再跳成最大化，很难看。
    show: false,
    backgroundColor: '#0c0c0f', // ink-950，避免启动白闪
    autoHideMenuBar: true,
    title: '青春幻想引擎',
    icon: path.join(__dirname, 'icon.ico'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      /**
       * 后台节流。默认（true）在窗口不可见时会把定时器降到 1 分钟一跳 ——
       * 同步自检要跑「20 秒一跳的自动同步」，而自检窗口刻意不显示，
       * 不关掉这个开关就只能等到超时（表现为"什么都没发生"）。
       * 🔴 只在自检模式下关；正常启动保持 Electron 默认，省电且不改用户可见行为。
       */
      backgroundThrottling: !DESKTOP_SYNC_SELFTEST,
    },
  })

  // 启动即「窗口化全屏」（最大化）：铺满工作区，但**保留标题栏与系统按钮**。
  // 刻意不用 fullscreen —— 那会连标题栏一起藏掉，还会和 F11 / 视频全屏的语义混淆。
  // 必须等 `ready-to-show`：那时渲染器已画好第一帧，「最大化 + 显示」同时发生，看不到跳变。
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
  const { createTray } = registerWindowIpc({ ipcMain, app, win, bossKey, appIcon, trayState })

  const showMaximized = () => {
    // 自检模式不弹窗：跑完即退，不该在主人的桌面上闪一下
    if (DESKTOP_SYNC_SELFTEST) return
    if (win.isDestroyed()) return
    win.maximize()
    win.show()
  }
  win.once('ready-to-show', showMaximized)
  // 兜底：万一 ready-to-show 因渲染失败没触发，5 秒后也把窗口显示出来 ——
  // 否则用户面对的是「进程起来了但什么都没出现」，比小窗糟糕得多。
  setTimeout(() => { if (!win.isDestroyed() && !win.isVisible()) showMaximized() }, 5000)

  runIconStartup({ app, win, appIcon, iconSelftest: ICON_SELFTEST })

  // 所有 target="_blank" 的外链一律交给系统浏览器打开。
  // 未配置时 Electron 会在应用内再开一个无地址栏、无法登录/下载的 BrowserWindow，
  // 用户根本意识不到那是网页（B 站主页、网盘下载页都会踩这个坑）。
  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url).catch(() => {})
    return { action: 'deny' }
  })

  // 🔴 2026-10-07 六维审计 P2：上面只拦了「新窗口」（target="_blank"），**同窗口导航没人管** ——
  //    正文/设定里若出现不带 target 的外链，一点击就把主窗口导航离开应用（且没有返回路径）。
  //    统一口径：非本应用 origin 的导航一律拦下、交给系统浏览器。
  //    · dev：ELECTRON_START_URL 的 origin（如 http://localhost:5199）
  //    · prod：loadFile ⇒ file:// 开头，全部放行（本地应用正常的同文件跳转）
  const APP_ORIGIN = (() => {
    const u = process.env.ELECTRON_START_URL
    if (u) { try { return new URL(u).origin } catch { /* 非法 URL 时退回 file:// 口径 */ } }
    return 'file://'
  })()
  win.webContents.on('will-navigate', (e, url) => {
    if (url.startsWith(APP_ORIGIN) || url.startsWith('file://')) return
    e.preventDefault()
    shell.openExternal(url).catch(() => {})
  })

  const devUrl = process.env.ELECTRON_START_URL
  if (devUrl) {
    win.loadURL(devUrl)
  } else {
    win.loadFile(path.join(__dirname, '..', 'dist', 'index.html'))
  }

  // 连接模式服务 + Agent 可写工具宿主：随应用启动（用户不开也不影响任何现有功能）。
  // 失败只记日志：版本差异 / 只读安装目录等情况不应阻断正常写作。
  win.webContents.on('did-start-navigation', (_event, _url, isSameDocument, isMainFrame) => {
    if (isMainFrame && !isSameDocument) agentIpc.invalidateEnginePage(win.webContents)
  })
  win.webContents.on('render-process-gone', () => agentIpc.invalidateEnginePage(win.webContents))
  win.on('close', () => agentIpc.invalidateEnginePage(win.webContents))
  /**
   * 🔴 3.8.2：渲染层在「关窗前同步写盘失败」时会 `preventDefault` 拦截关闭。
   *    Electron 默认是对这次拦截**再拦截**（窗口静默关不掉），作者只会以为软件卡死。
   *    这里显式给二选一：留下处理（默认）/ 仍然关闭（明确知道最后一次修改会丢）。
   */
  win.webContents.on('will-prevent-unload', (event) => {
    const choice = dialog.showMessageBoxSync(win, {
      type: 'warning',
      buttons: ['留下处理（推荐）', '仍然关闭'],
      defaultId: 0,
      cancelId: 0,
      title: '最后一次保存没有成功',
      message: '数据没能写入磁盘，现在关闭会丢失最后一次修改。',
      detail: '常见原因：磁盘空间不足、文件只读 / 被杀软或网盘客户端占用。\n建议先留下，按页面上的红色提示处理后重试；若你确认要放弃这次修改，可选择「仍然关闭」。',
      noLink: true,
    })
    if (choice === 1) event.preventDefault() // Electron 语义：preventDefault = 忽略页面拦截，允许关闭
  })
  void agentIpc.startModeService().catch(error => {
    console.warn('[connection-mode] 启动失败：' + (error && error.message ? error.message : String(error)))
  })

  // 托盘：窗口对象已经就绪，建一次即可（内部有幂等判断）
  createTray()

  // 冒烟测试：页面加载完成后自动退出（供构建流水线验证）
  if (SMOKE_TEST) {
    win.webContents.on('did-finish-load', () => {
      setTimeout(() => {
        console.log('SMOKE_OK')
        app.exit(0)
      }, 1500)
    })
  }

  // ---- 桌面端同步整链自检（`--desktop-sync-selftest=<baseUrl>`）----
  if (DESKTOP_SYNC_SELFTEST) {
    const { attachSyncSelftest } = require('./syncSelftestRun.cjs')
    attachSyncSelftest({
      win, app, baseUrl: DESKTOP_SYNC_SELFTEST, account: SELFTEST_ACCOUNT,
      login: runDesktopLogin, loginPassword: runPasswordLogin,
      hasTray: () => !!trayState.tray && !trayState.tray.isDestroyed(),
      showFromTray: () => bossKey.showWindow(win),
      getToken: () => tokenVault.load() || '',
    })
  }
})

registerQuitFlush({ app, ipcMain, BrowserWindow })

app.on('window-all-closed', () => {
  app.quit()
})

// 退出时释放全局热键：不释放的话，程序都退了 Ctrl+Shift+F9 仍被系统认为"已被占用"
app.on('will-quit', () => {
  // data-v3 的 WAL 会话句柄与本地索引必须先关：Windows 上句柄未释放会拖住退出与后续删除
  try { closeAllV3() } catch { /* 引擎未初始化 */ }
  try { desktopIndex?.close() } catch { /* 索引未初始化 */ }
  bossKey.dispose()
  // 托盘图标不销毁会残留在右下角，直到用户把鼠标划过去（Windows 常见表现）
  try { if (trayState.tray) { trayState.tray.destroy(); trayState.tray = null } } catch { /* ignore */ }
})
