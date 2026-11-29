/**
 * 便携版凭证仓 HTTP 路由（Phase S1-2）
 *
 * 只挂在本地回环服务上；页面同源调用。**没有 resolve/get 路由** ——
 * 需要明文的地方（S1-3 的 /api/proxy/stream）由服务端内部取，不经 HTTP 回传。
 */
const REF_RE = /^vault:[a-z0-9][a-z0-9:_-]{0,80}$/
const MAX_BODY = 32 * 1024

function isLoopback(req) {
  const ip = req.socket && req.socket.remoteAddress ? String(req.socket.remoteAddress) : ''
  const host = String(req.headers.host || '')
  return /^(127\.0\.0\.1|::1|::ffff:127\.0\.0\.1)$/.test(ip)
    && /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(host)
}

function sendJson(res, code, obj) {
  const body = JSON.stringify(obj)
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
  res.end(body)
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', c => {
      size += c.length
      if (size > MAX_BODY) { reject(new Error('请求体超限')); req.destroy(); return }
      chunks.push(c)
    })
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')) } catch { reject(new Error('请求体不是有效 JSON')) }
    })
    req.on('error', reject)
  })
}

/**
 * @returns {((req, res, url: string) => Promise<boolean>) & { vault: unknown }}
 */
export function createVaultRoutes(vault) {
  const handler = async (req, res, url) => {
    if (!url.startsWith('/api/vault')) return false
    if (!isLoopback(req)) { sendJson(res, 403, { ok: false, error: '只接受本机回环访问' }); return true }
    try {
      if (req.method === 'GET' && url.startsWith('/api/vault/status')) {
        sendJson(res, 200, vault.status()); return true
      }
      if (req.method === 'GET' && url.startsWith('/api/vault/has')) {
        const ref = new URL(url, 'http://localhost').searchParams.get('ref') || ''
        if (!REF_RE.test(ref)) { sendJson(res, 400, { ok: false, error: '引用格式不合法' }); return true }
        sendJson(res, 200, { has: vault.has(ref) }); return true
      }
      if (req.method === 'GET' && url.startsWith('/api/vault/preview')) {
        const ref = new URL(url, 'http://localhost').searchParams.get('ref') || ''
        if (!REF_RE.test(ref)) { sendJson(res, 400, { ok: false, error: '引用格式不合法' }); return true }
        sendJson(res, 200, vault.preview(ref)); return true
      }
      if (req.method === 'GET' && url.startsWith('/api/vault/resolve')) {
        const ref = new URL(url, 'http://localhost').searchParams.get('ref') || ''
        if (!REF_RE.test(ref)) { sendJson(res, 400, { ok: false, error: '引用格式不合法' }); return true }
        try { sendJson(res, 200, { ok: true, value: vault.get(ref) }) } catch (e) {
          sendJson(res, 200, { ok: false, error: e && e.message ? e.message : String(e) })
        }
        return true
      }
      if (req.method === 'POST' && url.startsWith('/api/vault/set')) {
        const body = await readJson(req)
        if (!REF_RE.test(String(body.ref || ''))) { sendJson(res, 400, { ok: false, error: '引用格式不合法' }); return true }
        sendJson(res, 200, vault.set(body.ref, body.value)); return true
      }
      if (req.method === 'POST' && url.startsWith('/api/vault/delete')) {
        const body = await readJson(req)
        if (!REF_RE.test(String(body.ref || ''))) { sendJson(res, 400, { ok: false, error: '引用格式不合法' }); return true }
        sendJson(res, 200, vault.delete(body.ref)); return true
      }
      sendJson(res, 404, { ok: false, error: '未知的凭证仓接口' })
      return true
    } catch (e) {
      sendJson(res, 500, { ok: false, error: e && e.message ? e.message : String(e) })
      return true
    }
  }
  handler.vault = vault
  return handler
}
