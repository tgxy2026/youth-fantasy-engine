// ============ Agent 宿主 · 本机 HTTP 校验与响应（3.8.4 · C2/F5 从 core.mjs 拆出）============
'use strict'

/** 浏览器页面请求必须带这个头：跨源页面带自定义头会触发 CORS 预检并被拒绝 */
export const PAGE_HEADER = 'x-yfe-agent-page'

export function isLocalHost(req) {
  const host = (req.headers.host || '').trim().toLowerCase()
  if (!host) return false
  const name = host.startsWith('[') ? host.slice(0, host.indexOf(']') + 1) : host.split(':')[0]
  return name === '127.0.0.1' || name === 'localhost' || name === '[::1]' || name === '::1'
}

export function readBody(req, limit = 16 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let len = 0
    req.on('data', chunk => {
      len += chunk.length
      if (len > limit) { reject(new Error('请求体过大')); return }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

export function sameOriginPage(req) {
  if (req.headers[PAGE_HEADER] !== '1') return false
  const site = req.headers['sec-fetch-site']
  if (site && site !== 'same-origin' && site !== 'none') return false
  const referer = req.headers.referer
  if (!referer) return site === 'same-origin' || site === 'none'
  try {
    return new URL(referer).host === req.headers.host
  } catch { return false }
}

export function sendJson(res, code, obj, extra = {}) {
  const body = JSON.stringify(obj)
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...extra })
  res.end(body)
}
