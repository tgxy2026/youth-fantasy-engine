// ============ 主进程 · 受控网络请求（3.8.4 · F1/F5 从 main.cjs 拆出）============
//
// 渲染层不直接 fetch 外网：这里统一加超时、体积上限、请求取消与协议白名单。
'use strict'

const NET_TIMEOUT_MS = 30000
const NET_MAX_BYTES = 2 * 1024 * 1024

/**
 * @param {object} deps
 * @param {import('electron').IpcMain} deps.ipcMain
 * @param {import('electron').Session} deps.session
 * @param {import('electron').Shell} deps.shell
 */
function registerNetIpc({ ipcMain, session, shell }) {
  // 网络代理设置（2026-09-28 · 社区需求）：由渲染层推送配置，主进程对整个默认 session 生效——
  // 渲染层 fetch（Chromium 栈）与主进程 net.fetch 两条链路同时覆盖。
  // 🔴 只接受渲染层「用户自填的出口地址」，主进程不存储任何配置（每次启动由渲染层重推）；
  //    规则串白名单清洗（host/port/逗号分号/尖括号 local 标记），防注入到 Chromium 代理解析器。
  ipcMain.handle('net:set-proxy', async (_e, cfg) => {
    try {
      const c = cfg || {}
      if (typeof session.defaultSession.setProxy !== 'function') {
        return { ok: false, error: '当前 Electron 版本不支持设置代理' }
      }
      const clean = (v, max) => String(v ?? '')
        /**
         * 🔴 3.2.2 · 审计 C4（P2）：白名单里**必须允许 `/`**。
         *
         * 原先这里没有 `/`，而下一段校验用的正则要求 `scheme://` ——
         * 于是界面示例里写的 `http://127.0.0.1:8080` 先被洗成 `http:127.0.0.1:8080`，
         * 再被 `^(https?|socks5?):\/\/…$` 判为格式错误，而裸 `127.0.0.1:8080` 反而通过。
         * 作者照着帮助文字填就必错（审计实测：「代理地址格式不正确」，本地偏好却记成已启用）。
         * 加上 `/` 之后两条正则才自洽；注入面仍由下面那条严格正则兜住（不接受多规则语法）。
         */
        .replace(/[^a-zA-Z0-9.\-_:,;=<>\s*/]/g, '').slice(0, max)
      if (!c.enabled) {
        // 🔴 停用必须回到 mode:'system'（跟随系统代理/PAC）而不是 'direct'——
        //    Electron 默认就是 system；推 direct 会把「系统挂了代理」的用户的全部请求
        //    （含 AI 与云同步）改成绕过代理直连，与界面承诺的「跟随系统网络设置」相反。
        await session.defaultSession.setProxy({ mode: 'system' })
        return { ok: true }
      }
      const rules = clean(c.rules, 300)
      // 主进程侧按「单条 scheme://host:port」再校验一次（纵深防御：渲染层 normalizeProxyInput
      // 之外的第二道；白名单字符过滤防不住 Chromium 的多规则语法 http=a:80;https=b:80）
      if (!/^(https?|socks5?):\/\/[a-zA-Z0-9.\-]+(:\d{1,5})?$/.test(rules)
        && !/^[a-zA-Z0-9.\-]+(:\d{1,5})?$/.test(rules)) {
        return { ok: false, error: '代理地址格式不正确' }
      }
      if (!rules) return { ok: false, error: '代理地址为空或包含非法字符' }
      const bypass = clean(c.bypass, 300)
      await session.defaultSession.setProxy({
        mode: 'fixed_servers',
        proxyRules: rules,
        ...(bypass ? { proxyBypassRules: bypass } : {}),
      })
      return { ok: true }
    } catch (err) {
      return { ok: false, error: String(err) }
    }
  })

  // 2.6.3 · 检查更新：用系统默认浏览器打开下载链接。
  // 🔴 只放行 http/https —— 防止这个口子将来被拿去打开 file:// 或自定义协议。
  ipcMain.handle('net:open-external', async (_e, url) => {
    try {
      const target = new URL(String(url))
      if (target.protocol !== 'http:' && target.protocol !== 'https:') {
        return { ok: false, error: '不允许的协议：' + target.protocol }
      }
      await shell.openExternal(target.href)
      return { ok: true }
    } catch (err) {
      return { ok: false, error: String(err) }
    }
  })

  // 请求身份按 renderer 隔离；取消不能影响其他窗口发起的请求。
  const netRequests = new Map()
  ipcMain.handle('net:cancel', (event, requestId) => {
    if (typeof requestId !== 'string' || !/^[A-Za-z0-9_-]{8,100}$/.test(requestId)) return { ok: false }
    const request = netRequests.get(`${event.sender.id}:${requestId}`)
    if (!request) return { ok: false }
    request.cancelled = true
    request.ctrl.abort()
    return { ok: true }
  })
  ipcMain.handle('net:fetch', async (event, url, init) => {
    const opts = init || {}
    /**
     * 🔴 3.2.2 · 审计 C6（P2）：**超时必须覆盖正文消费**。
     *
     * 原实现在 `await fetch()` 返回响应头后就在 finally 里 `clearTimeout` ——
     * 于是"服务端给了 200 和一点正文然后挂住"这种情况完全没有保护：
     * 审计实测等到 **33.0 秒**仍未完成，而这里承诺的是 30 秒。
     * 现在定时器一路留到读完正文（含 `arrayBuffer` 兜底路径）；`netTimedOut` 让 catch
     * 能把「真的超时」与「底层报个别的错」分开说，不再依赖错误对象的 name（undici 中断时
     * 未必是 AbortError）。
     */
    let netTimedOut = false
    let netRequest = null
    let requestKey = null
    try {
      const target = new URL(String(url))
      if (target.protocol !== 'http:' && target.protocol !== 'https:') {
        return { ok: false, error: '不允许的协议：' + target.protocol }
      }
      const method = String(opts.method || 'GET').toUpperCase()
      const headers = {}
      for (const [k, v] of Object.entries(opts.headers || {})) {
        const lk = String(k).toLowerCase()
        if (lk === 'cookie' || lk === 'referer' || lk === 'origin' || lk === 'host' || lk === 'content-length') continue
        headers[k] = String(v)
      }
      const ctrl = new AbortController()
      if (opts.requestId !== undefined) {
        if (typeof opts.requestId !== 'string' || !/^[A-Za-z0-9_-]{8,100}$/.test(opts.requestId)) return { ok: false, error: '请求标识无效' }
        requestKey = `${event.sender.id}:${opts.requestId}`
        if (netRequests.has(requestKey)) return { ok: false, error: '请求标识正在使用' }
        netRequest = { ctrl, cancelled: false }
        netRequests.set(requestKey, netRequest)
      }
      const timer = setTimeout(() => { netTimedOut = true; ctrl.abort() }, NET_TIMEOUT_MS)
      // 🔴 定时器的 finally 包住**整个请求 + 读正文**（不是只包 fetch）
      try {
        const res = await fetch(target.toString(), {
          method,
          headers,
          body: (method === 'GET' || method === 'HEAD') ? undefined : (opts.body == null ? undefined : String(opts.body)),
          redirect: 'follow',
          signal: ctrl.signal,
        })
        if (res.url && !/^https?:/i.test(res.url)) {
          return { ok: false, error: '被重定向到非 http(s) 地址，已中止' }
        }
        // 流式读并在超限时立刻中止（不要先全读进内存再判大小）
        const reader = res.body && typeof res.body.getReader === 'function' ? res.body.getReader() : null
        const chunks = []
        let received = 0
        if (reader) {
          for (;;) {
            const step = await reader.read()
            if (step.done) break
            received += step.value.byteLength
            if (received > NET_MAX_BYTES) {
              try { await reader.cancel() } catch { /* 忽略 */ }
              return { ok: false, error: '响应超过 ' + Math.round(NET_MAX_BYTES / 1024 / 1024) + 'MB 上限，已中止' }
            }
            chunks.push(Buffer.from(step.value))
          }
        } else {
          const buf = Buffer.from(await res.arrayBuffer())
          received = buf.byteLength
          if (received > NET_MAX_BYTES) {
            return { ok: false, error: '响应超过 ' + Math.round(NET_MAX_BYTES / 1024 / 1024) + 'MB 上限，已中止' }
          }
          chunks.push(buf)
        }
        return {
          ok: true, status: res.status, statusText: res.statusText,
          text: Buffer.concat(chunks).toString('utf-8'),
        }
      } finally {
        clearTimeout(timer)
        if (requestKey && netRequests.get(requestKey) === netRequest) netRequests.delete(requestKey)
      }
    } catch (err) {
      const msg = netRequest?.cancelled ? '已取消' : (netTimedOut || (err && err.name === 'AbortError'))
        ? '请求超时（' + Math.round(NET_TIMEOUT_MS / 1000) + 's，含等待响应正文）'
        : String(err && err.message ? err.message : err)
      return { ok: false, error: msg }
    }
  })
}

module.exports = { registerNetIpc }
