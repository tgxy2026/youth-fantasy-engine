// ============ 桌面账号登录 IPC（3.8.4 · C4/F5 从 main.cjs 拆出）============
//
// 为什么走主进程而不是渲染进程：
//   · 回环监听是「本机端口」，渲染层没有 raw socket；
//   · 令牌要写进系统安全存储（`safeStorage`），只能在主进程用；
//   · 打开系统浏览器也要 `shell.openExternal`。
// 渲染层只拿到两个结果：「成功（带用户名）/ 失败（带原因）」，永远看不到令牌原文。
'use strict'

const path = require('path')
const DEFAULT_CLOUD_BASE = String(process.env.YFE_CLOUD_BASE || 'https://youth-fantasy-engine.online').replace(/\/+$/, '')

/**
 * 从 `Set-Cookie` 里取出会话令牌。
 *
 * 🔴 网页版登录接口把令牌放在 Cookie（`yfe_sid=<token>`）里，响应体不带令牌。
 *    桌面版要的就是这个值 —— 它和 Bearer 用的是同一串（服务端 `issueSession` 的 `r.token`）。
 *    取不到就如实报错，不要退回"登录成功但同步全 401"。
 */
function readSessionCookie(resp) {
  try {
    const list = typeof resp.headers.getSetCookie === 'function'
      ? resp.headers.getSetCookie()
      : [resp.headers.get('set-cookie') || '']
    for (const line of list) {
      const m = /(?:^|;\s*)yfe_sid=([^;]+)/.exec(String(line || ''))
      if (m && m[1]) return decodeURIComponent(m[1])
    }
  } catch { /* 解析失败按拿不到处理 */ }
  return ''
}

function registerAuthIpc({ ipcMain, app, safeStorage, fs, shell, desktopAuth }) {
  const authTokenFile = path.join(app.getPath('userData'), 'desktop-session.bin')
  const tokenVault = desktopAuth.createTokenVault({ safeStorage, fs, file: authTokenFile })
  /**
   * 登录服务器 origin（3.3.2 · P5）：同步请求要打到**账号服务器**，而不是本机页面。
   * 🔴 只记 origin（协议+域名+端口），不记任何凭据；登出时清掉。
   * 🔴 与令牌分开存：origin 不是秘密，但"跟着令牌一起没了"会让用户每次都要重填服务器地址。
   */
  const authOriginFile = path.join(app.getPath('userData'), 'desktop-origin.txt')
  let authOrigin = ''
  try { authOrigin = String(fs.readFileSync(authOriginFile, 'utf8') || '').trim() } catch { authOrigin = '' }
  /**
   * 老安装的 origin 迁到正式域名（2026-10-31）。
   * 🔴 只改「当年那个写死的 IP 默认值」：那是软件自己填的，不是用户选的；
   *    用户显式填过的其它地址一律不动（自建服务器的人不能被改到线上）。
   */
  if (authOrigin === 'http://115.120.232.153') {
    try {
      authOrigin = DEFAULT_CLOUD_BASE
      fs.writeFileSync(authOriginFile, authOrigin)
      console.log('[auth] 旧 IP 默认地址已迁移到正式域名：' + authOrigin)
    } catch { /* 写不进去也不影响本次运行（内存里已经是新地址） */ }
  }
  const saveAuthOrigin = (origin) => {
    authOrigin = origin || ''
    try {
      if (authOrigin) fs.writeFileSync(authOriginFile, authOrigin)
      else fs.unlinkSync(authOriginFile)
    } catch { /* 写不进去只影响"下次自动填地址"，不影响本次登录 */ }
  }

  ipcMain.handle('auth:desktopStatus', () => {
    let available = false
    try { available = safeStorage.isEncryptionAvailable() } catch { available = false }
    return {
      signedIn: !!tokenVault.load(),
      encrypted: available,
      // 界面只用来显示"连的是哪台服务器"，不是给用户改的（改服务器走 YFE_CLOUD_BASE）
      base: (authOrigin || DEFAULT_CLOUD_BASE),
    }
  })

  /**
   * 桌面登录的**实际流程**：回环端口 → 浏览器授权 → code+verifier 换令牌 → 写安全存储。
   *
   * 抽成具名函数而不是内联在 IPC 里，是为了能被 `--desktop-auth-selftest` 直接调用。
   * 否则这段最容易在装配层出错（漏个导入就整个启动中断，见文件头 safeStorage 的注释），
   * 却只能靠人工点界面才能发现。
   *
   * @param {{ baseUrl: string, name?: string, openBrowser: (url: string) => Promise<void> }} o
   *        `openBrowser` 由调用方决定：生产是 `shell.openExternal`，自检是打印到 stdout。
   */
  const runDesktopLogin = async ({ baseUrl: rawBase, name, openBrowser }) => {
    const baseUrl = String(rawBase || '').replace(/\/+$/, '')
    if (!/^https?:\/\//.test(baseUrl)) return { ok: false, error: '服务器地址不合法' }
    const { verifier, challenge } = desktopAuth.createPkce()
    const state = desktopAuth.createState()
    let srv
    try {
      srv = await desktopAuth.startLoopbackServer(async (query) => {
        const v = desktopAuth.verifyCallback({ query, expectedState: state })
        if (!v.ok) return { ok: false, title: '授权未完成', detail: v.reason }
        /**
         * 🔴 **必须把 code 带出来**（2026-10-31 实机抓到）。
         *
         * 这个回调的返回值有两个用途：① 渲染给浏览器的结果页（title/detail）；
         * ② `waitForCode()` 的解析值 —— 下面换令牌用的就是它的 `.code`。
         * 第一版只返回了 ①②里的标题/说明，把 code 丢了 ⇒ `outcome.code` 恒为 undefined
         * ⇒ 换成令牌时服务端回 400「缺少授权码」⇒ **桌面登录永远不可能成功**。
         * 单测没抓到是因为它直接测 `startLoopbackServer`，自己塞了自己的返回值。
         */
        return { ok: true, code: v.code, title: '授权成功', detail: '可以关闭这个页面，回到桌面版继续。' }
      })
      const url = desktopAuth.buildAuthorizeUrl({
        baseUrl, port: srv.port, challenge, state, name: name || '',
      })
      await openBrowser(url)
      const outcome = await srv.waitForCode()
      if (!outcome.ok) return { ok: false, error: outcome.detail || '授权未完成' }

      // 换令牌：code + verifier → 令牌。🔴 令牌只在主进程里过一手，不返回给渲染层。
      const resp = await fetch(`${baseUrl}/api/auth/desktop/exchange`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: outcome.code, verifier }),
      })
      const body = await resp.json().catch(() => ({}))
      if (!resp.ok || !body || !body.token) {
        return { ok: false, error: String((body && body.error) || `换取登录凭据失败（HTTP ${resp.status}）`) }
      }
      const saved = tokenVault.save(String(body.token))
      // 记下服务器 origin：之后同步请求（Bearer）要打到同一个源
      try { saveAuthOrigin(new URL(baseUrl).origin) } catch { /* baseUrl 已校验过，理论上不会失败 */ }
      return {
        ok: true,
        user: body.user ? { name: body.user.name } : null,
        // 🔴 没加密能力时明说"仅本次有效"，不要假装已记住
        persisted: saved.persisted === true,
        persistedReason: saved.persisted ? '' : (saved.reason || 'NO_SAFE_STORAGE'),
      }
    } catch (err) {
      return { ok: false, error: err && err.message ? String(err.message) : '登录失败' }
    } finally {
      try { if (srv) srv.close() } catch { /* ignore */ }
    }
  }

  ipcMain.handle('auth:desktopLogin', (_e, opts) => runDesktopLogin({
    baseUrl: opts && opts.baseUrl,
    name: opts && opts.name,
    openBrowser: (url) => shell.openExternal(url),
  }))

  /**
   * 账号密码直登（3.3.2 · 主人 2026-10-31 要求）。
   *
   * 【为什么不再跳浏览器】回环 + PKCE 那一套是为"不想在桌面里输密码"设计的，
   *   但对作者来说是三步（填网址 → 浏览器授权 → 回来确认），比直接输密码麻烦得多。
   *   现在桌面只做一件事：把用户名密码交给**主进程**换令牌，全程不出这个进程。
   *
   * 🔴 令牌只留在主进程（safeStorage），渲染层只拿到"成功/失败 + 用户名"。
   * 🔴 服务器地址不再让用户填：默认用 `DEFAULT_CLOUD_BASE`，只有换服务器运维时才用
   *    环境变量 `YFE_CLOUD_BASE` 覆盖（自检也是靠它指到本地测试服务器）。
   * 🔴 复用网页版的 `/api/auth/login`：令牌在 `Set-Cookie` 里（`yfe_sid=<token>`），
   *    响应体不返回令牌 —— 主进程把 Cookie 头里的值取出来存进安全存储即可。
   */
  const runPasswordLogin = async ({ baseUrl: rawBase, name, password }) => {
    const baseUrl = String(rawBase || DEFAULT_CLOUD_BASE || '').replace(/\/+$/, '')
    if (!/^https?:\/\//.test(baseUrl)) return { ok: false, error: '账号服务器地址不合法' }
    const userName = String(name || '').trim()
    if (!userName) return { ok: false, error: '请输入账号' }
    if (!String(password || '')) return { ok: false, error: '请输入密码' }
    try {
      const resp = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: userName, password: String(password) }),
      })
      const body = await resp.json().catch(() => ({}))
      if (!resp.ok) {
        // 服务端的原话最准（"用户名或密码不正确"/"尝试次数过多"/"登录的设备太多"），
        // 只在拿不到时给一句兜底；401 不外泄"用户是否存在"
        return {
          ok: false,
          status: resp.status,
          code: body && body.code ? String(body.code) : '',
          error: String((body && body.error) || (resp.status === 401 ? '账号或密码不正确' : `登录失败（HTTP ${resp.status}）`)),
        }
      }
      const token = readSessionCookie(resp)
      if (!token) return { ok: false, error: '登录成功但没拿到会话凭据（服务器版本不匹配，请升级服务器）' }
      const saved = tokenVault.save(token)
      try { saveAuthOrigin(new URL(baseUrl).origin) } catch { /* baseUrl 已校验 */ }
      return {
        ok: true,
        user: body && body.user ? { name: body.user.name } : { name: userName },
        persisted: saved.persisted === true,
        persistedReason: saved.persisted ? '' : (saved.reason || 'NO_SAFE_STORAGE'),
        sessionLimitExceeded: body && body.sessionLimitExceeded === true,
        sessionCount: Number(body && body.sessionCount) || 0,
      }
    } catch (e) {
      // 网络层错误单独说：用户分不清"密码错了"和"连不上服务器"就会一直重试密码
      return { ok: false, error: `连不上账号服务器：${e && e.message ? e.message : '网络错误'}` }
    }
  }

  ipcMain.handle('auth:desktopLoginPassword', (_e, opts) => runPasswordLogin({
    baseUrl: opts && opts.baseUrl,
    name: opts && opts.name,
    password: opts && opts.password,
  }))

  ipcMain.handle('auth:desktopLogout', () => {
    tokenVault.clear()
    saveAuthOrigin('')
    return { ok: true }
  })

  /** 登录服务器 origin（同步请求用它拼绝对地址；未登录返回空串） */
  ipcMain.handle('auth:desktopOrigin', () => ({ origin: tokenVault.load() ? authOrigin : '' }))

  /**
   * 代发带令牌的请求。
   * 🔴 只允许打到登录时用的那个源：令牌是账号凭据，不能被渲染层的任意 URL 带走。
   */
  ipcMain.handle('auth:desktopFetch', async (_e, opts) => {
    const token = tokenVault.load()
    if (!token) return { ok: false, status: 401, error: '未登录' }
    const url = String((opts && opts.url) || '')
    const allowOrigin = String((opts && opts.origin) || authOrigin || '')
    try {
      if (allowOrigin && new URL(url).origin !== new URL(allowOrigin).origin) {
        return { ok: false, status: 0, error: '请求目标与登录服务器不一致' }
      }
    } catch {
      return { ok: false, status: 0, error: 'URL 不合法' }
    }
    try {
      const r = await fetch(url, {
        method: (opts && opts.method) || 'GET',
        headers: { ...((opts && opts.headers) || {}), Authorization: `Bearer ${token}` },
        body: opts && opts.body != null ? opts.body : undefined,
      })
      /**
       * 🔴 3.3.2 · P5：同步要下**对象二进制**（图片/分片），`r.text()` 会把它们解坏。
       * 调用方用 `binary: true` 明确要 base64；不传时仍返回 text（现有调用零变化）。
       */
      const buf = Buffer.from(await r.arrayBuffer())
      if (opts && opts.binary) return { ok: r.ok, status: r.status, base64: buf.toString('base64') }
      return { ok: r.ok, status: r.status, text: buf.toString('utf8') }
    } catch (err) {
      return { ok: false, status: 0, error: err && err.message ? String(err.message) : '请求失败' }
    }
  })

  // 3.9.1：把"当前登录服务器 origin"以只读 getter 交出 —— netProxy 用它做云凭证的来源白名单
  // （`cloud:token` 只允许发往这个 origin）。只给 getter，不给 setter：改地址仍走登录流程。
  return { tokenVault, runDesktopLogin, runPasswordLogin, authOriginOf: () => authOrigin }
}

module.exports = { registerAuthIpc }
