// ============ 主进程流式网络代理（Phase S1-3）============
//
// 目的：让 SSE / multipart 上传都走主进程，密钥**全程不出主进程**。
//
// 🔴 为什么用 `session.defaultSession.fetch` 而不是全局 fetch：
//    · 只有 Chromium 网络栈会吃 `session.setProxy`（NetworkProxyPanel 的配置）；
//    · 它返回标准 Response，body 是 ReadableStream，可逐块下推。
//
// 🔴 通道设计：
//    · `net:stream:start`（invoke）→ 校验、解析 secretRef、发起请求，返回状态与响应头；
//    · 之后用 `net:stream:event` 逐块推送 `{id,type:'chunk'|'end'|'error'}`；
//    · `net:stream:cancel` 中止；请求按 renderer 隔离，不会互相影响。
//
// 🔴 安全：
//    · 渲染层只能给不透明 `secretRef`，真实密钥在 main 注入；
//    · 侧信道头（x-yfe-vault-*）一律剥掉；cookie/origin/referer 等继续禁设；
//    · 错误文案不回显任何头值。
//    · 3.9.1 起多了一个**受限云凭证 ref** `cloud:token`（投稿广场 SSE 用），三条硬闸：
//        ① 除它之外任何 `cloud:` 前缀一律拒绝（渲染层不能拿它去摸别的云凭证）；
//        ② 该 ref 生效时**强制** `new URL(url).origin === 登录服务器 origin`，否则不发请求；
//        ③ 该 ref 生效时由主进程覆盖 `Authorization`，渲染层自设的头被丢弃。
//      没有这三条，复用这条通道就等于给渲染层开了一个"把云令牌带到任意域名"的口子。
const MAX_BODY = 25 * 1024 * 1024
const MAX_RESPONSE = 64 * 1024 * 1024
const DEFAULT_TIMEOUT = 300 * 1000
/** 唯一允许指向云会话令牌的 ref（桌面版 SSE 专用） */
const CLOUD_TOKEN_REF = 'cloud:token'
const AUTH_HEADERS = {
  bearer: 'authorization',
  'x-api-key': 'x-api-key',
  'x-goog-api-key': 'x-goog-api-key',
}

/** 大小写不敏感地删掉某个头（渲染层可能用 `authorization` 也可能用 `Authorization`） */
function dropHeader(headers, name) {
  const lower = String(name).toLowerCase()
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === lower) delete headers[key]
  }
}

/** 只留 origin（协议+域+端口）；不可解析时返回空串（调用方按"配置缺失"处理） */
function normalizeOrigin(value) {
  try {
    const u = new URL(String(value || ''))
    return u.origin === 'null' ? '' : u.origin
  } catch {
    return ''
  }
}

function createNetProxy({ ipcMain, session, getVault, getCloudToken, getAuthOrigin }) {
  /** @type {Map<string, {ctrl: AbortController}>} */
  const streams = new Map()

  function senderKey(event, id) { return `${event.sender.id}:${id}` }

  function cleanup(event, id) {
    streams.delete(senderKey(event, id))
  }

  function send(event, payload) {
    if (event.sender.isDestroyed()) return
    event.sender.send('net:stream:event', payload)
  }

  ipcMain.handle('net:stream:start', async (event, payload) => {
    const p = payload || {}
    const id = String(p.id || '')
    if (!/^[A-Za-z0-9_-]{8,100}$/.test(id)) return { ok: false, error: '请求标识无效' }
    if (streams.has(senderKey(event, id))) return { ok: false, error: '请求标识正在使用' }
    let ctrl = null
    let timer = null
    try {
      const target = new URL(String(p.url || ''))
      if (target.protocol !== 'http:' && target.protocol !== 'https:') {
        return { ok: false, error: `不允许的协议：${target.protocol}` }
      }
      const method = String(p.method || 'GET').toUpperCase()
      const headers = {}
      for (const [k, v] of Object.entries(p.headers || {})) {
        const lk = String(k).toLowerCase()
        if (lk === 'cookie' || lk === 'referer' || lk === 'origin' || lk === 'host' || lk === 'content-length') continue
        if (lk.startsWith('x-yfe-vault')) continue
        headers[k] = String(v)
      }
      // 密钥注入（唯一出口）
      const ref = typeof p.secretRef === 'string' ? p.secretRef : ''
      if (ref.startsWith('cloud:')) {
        /**
         * 受限云凭证（3.9.1 · 桌面版 SSE）。
         * 三条闸按顺序判，任何一条不过就直接返回 ok:false —— **绝不发出去再说**。
         */
        if (ref !== CLOUD_TOKEN_REF) {
          return { ok: false, error: '不支持的云凭证引用' }
        }
        const authOrigin = normalizeOrigin(typeof getAuthOrigin === 'function' ? getAuthOrigin() : '')
        if (!authOrigin) return { ok: false, error: '未登录云端账号，无法使用云凭证' }
        if (target.origin !== authOrigin) {
          // 🔴 这是本文件最重要的安全闸：令牌只能发往它所属的登录服务器。
          //    少了它，渲染层可以构造 `cloud:token` + 任意 URL，把会话令牌送到第三方。
          return { ok: false, error: '请求目标与登录服务器不一致，已拒绝发送云凭证' }
        }
        const token = String((typeof getCloudToken === 'function' ? getCloudToken() : '') || '').trim()
        if (!token) return { ok: false, error: '云端令牌不可用，请重新登录' }
        // 渲染层自设的 Authorization 一律丢弃，由主进程覆盖
        dropHeader(headers, 'authorization')
        dropHeader(headers, 'x-api-key')
        dropHeader(headers, 'x-goog-api-key')
        headers.Authorization = `Bearer ${token}`
      } else if (ref) {
        const vault = getVault()
        if (!vault) return { ok: false, error: '凭证仓尚未就绪' }
        let secret = ''
        try { secret = await vault.get(ref) } catch (e) {
          return { ok: false, error: e && e.message ? e.message : '无法读取凭证' }
        }
        const auth = AUTH_HEADERS[p.auth] || 'authorization'
        dropHeader(headers, auth)
        headers[auth === 'authorization' ? 'Authorization' : auth] = auth === 'authorization' ? `Bearer ${secret}` : secret
      }

      // 请求体：字符串或 ArrayBuffer；multipart 由渲染层组装成 { fields, file } 时在此转换
      let body
      if (method !== 'GET' && method !== 'HEAD') {
        if (p.body != null) {
          body = typeof p.body === 'string' ? p.body : Buffer.from(p.body)
          if (body.length > MAX_BODY) return { ok: false, error: '请求体超过 25MB 上限' }
        } else if (p.multipart) {
          // 🔴 手工拼 multipart（不依赖主进程的 FormData 实现）：边界随机、逐段写字节。
          if (p.multipart.size > MAX_BODY) return { ok: false, error: '上传超过 25MB 上限' }
          const boundary = '----yfe' + Math.random().toString(36).slice(2) + Date.now().toString(36)
          const parts = []
          for (const [k, v] of Object.entries(p.multipart.fields || {})) {
            parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${String(v)}\r\n`, 'utf8'))
          }
          const f = p.multipart.file
          if (f && f.bytes) {
            parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${f.field || 'file'}"; filename="${f.name || 'file'}"\r\nContent-Type: ${f.mime || 'application/octet-stream'}\r\n\r\n`, 'utf8'))
            parts.push(Buffer.from(f.bytes))
            parts.push(Buffer.from('\r\n', 'utf8'))
          }
          parts.push(Buffer.from(`--${boundary}--\r\n`, 'utf8'))
          body = Buffer.concat(parts)
          for (const name of Object.keys(headers)) {
            if (name.toLowerCase() === 'content-type') delete headers[name]
          }
          headers['Content-Type'] = `multipart/form-data; boundary=${boundary}`
        }
      }

      ctrl = new AbortController()
      const timeout = Number.isFinite(p.timeoutMs) && p.timeoutMs > 0 ? Math.min(p.timeoutMs, DEFAULT_TIMEOUT) : DEFAULT_TIMEOUT
      timer = setTimeout(() => ctrl.abort(), timeout)
      streams.set(senderKey(event, id), { ctrl })

      const res = await session.defaultSession.fetch(target.toString(), {
        method, headers, body, redirect: 'follow', signal: ctrl.signal,
      })
      if (timer) { clearTimeout(timer); timer = null }
      if (res.url && !/^https?:/i.test(res.url)) {
        cleanup(event, id)
        return { ok: false, error: '被重定向到非 http(s) 地址，已中止' }
      }
      const responseHeaders = {}
      res.headers.forEach((v, k) => { responseHeaders[k] = v })

      // 背景泵：不 await，start 先返回元信息（首包到达后空闲超时由调用方 readSSE 接管，避免慢流长输出被建连超时误杀）
      ;(async () => {
        let received = 0
        try {
          const reader = res.body && typeof res.body.getReader === 'function' ? res.body.getReader() : null
          if (!reader) {
            const buf = Buffer.from(await res.arrayBuffer())
            if (buf.length) send(event, { id, type: 'chunk', chunk: buf })
            send(event, { id, type: 'end' })
            return
          }
          for (;;) {
            const step = await reader.read()
            if (step.done) break
            received += step.value.byteLength
            if (received > MAX_RESPONSE) {
              try { await reader.cancel() } catch { /* 忽略 */ }
              send(event, { id, type: 'error', error: '响应超过 64MB 上限，已中止' })
              return
            }
            send(event, { id, type: 'chunk', chunk: step.value })
          }
          send(event, { id, type: 'end' })
        } catch (e) {
          send(event, { id, type: 'error', error: ctrl.signal.aborted ? '已取消' : (e && e.message ? e.message : String(e)) })
        } finally {
          cleanup(event, id)
        }
      })()

      return { ok: true, id, status: res.status, statusText: res.statusText, headers: responseHeaders }
    } catch (e) {
      if (timer) { clearTimeout(timer); timer = null }
      if (ctrl) { try { ctrl.abort() } catch { /* 忽略 */ } }
      cleanup(event, id)
      return { ok: false, error: e && e.message ? e.message : String(e) }
    }
  })

  ipcMain.handle('net:stream:cancel', (event, id) => {
    const hit = streams.get(senderKey(event, String(id || '')))
    if (!hit) return { ok: false }
    hit.ctrl.abort()
    return { ok: true }
  })

  // 窗口销毁时收掉它名下所有流
  ipcMain.on('net:stream:dispose', event => {
    for (const key of [...streams.keys()]) {
      if (key.startsWith(`${event.sender.id}:`)) {
        try { streams.get(key).ctrl.abort() } catch { /* 忽略 */ }
        streams.delete(key)
      }
    }
  })
}

module.exports = { createNetProxy }
