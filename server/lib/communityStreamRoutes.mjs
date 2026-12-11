// ============ 投稿广场 · SSE 路由（3.9.1 · 方案 B）============
//
// 一个 GET 换成一条长连接。这里只做四件事：认路径、判开关、写 SSE 头、把连接交给 hub。
// 事件内容与房间过滤全在 `communityStreamHub.mjs`，本文件不拼任何业务载荷。
//
// 🔴 响应头一条都不能少：
//    · `Content-Type: text/event-stream; charset=utf-8` —— 少了浏览器不会当事件流解析；
//    · `Cache-Control: no-store, no-transform` —— `no-transform` 是给中间层看的：
//      有些代理会"优化"重编码，SSE 一旦被缓冲就变成"连上但不动"；
//    · `X-Accel-Buffering: no` —— nginx 系反代的关缓冲开关（Caddy 走 `flush_interval -1`）；
//    · `Connection: keep-alive` —— HTTP/1.1 长连接的显式声明。
// 🔴 反代侧必须同时排除压缩与关闭缓冲（见 `server/caddy/Caddyfile`）。只改本文件不改反代，
//    线上表现是「curl 能收到 hello，然后就卡住」—— 因为 gzip 攒够一个块才吐。
import { sendJSON as sendJSONRaw } from './http.mjs'

const sendJSON = (...args) => { sendJSONRaw(...args); return true }

function writeFrame(res, name, data) {
  res.write(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`)
}

/**
 * `/api/community/stream` 路由。
 * @returns {true|undefined} 已接管响应返回 true（**此后不要再碰这个 res**）
 */
export function handleCommunityStream(env, ctx) {
  const path = ctx.path
  if (path !== '/api/community/stream') return undefined
  const { req, res } = ctx
  const method = String(req.method || 'GET').toUpperCase()
  if (method !== 'GET') {
    return sendJSON(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', error: '只支持 GET' })
  }
  const hub = env.hub
  // 没有 hub＝旧装配（自检、单测里只测 /updates 的场景）。如实说不可用，让客户端退化轮询，
  // 不要假装连上却什么都不发。
  if (!hub) {
    return sendJSON(res, 503, { ok: false, code: 'STREAM_DISABLED', error: '实时推送未启用，请使用定时刷新' })
  }
  const uid = ctx.user?.id || ''
  const r = hub.subscribe({
    uid,
    ip: ctx.ip || 'unknown',
    res,
    // 游客只订 square：`mine` 是"自己稿件的互动"，没有账号就没有这个房间
    topics: uid ? ['square', 'mine'] : ['square'],
    publishedCount: env.store.publishedStats().count,
  })
  if (!r.ok) {
    return sendJSON(res, 503, {
      ok: false, code: r.code, error: r.error, retryAfter: Number(r.retryAfter) || 0,
    })
  }

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-store, no-transform',
    'Connection': 'keep-alive',
    'X-Accel-Buffering': 'no',
    // 反向代理与 CDN 常见做法是给响应加 CORS 头；同源请求用不上，显式关掉避免缓存差异
    'Vary': 'Cookie',
  })
  if (typeof res.flushHeaders === 'function') res.flushHeaders()
  // 关掉 socket 的读写超时：长连接本来就没有"多久必须说话"的语义，
  // 心跳由 hub 统一维护；这里留着默认 0 即可，但显式设置避免将来被人加成 5 分钟。
  try { res.socket?.setTimeout(0) } catch { /* 老 Node / 已分离 socket：忽略 */ }

  // 连接时绑定会话：之后不再重复鉴权（每帧都验一次会让 200 连接变成 CPU 热点），
  // 账号变动靠 hub.revoke(uid) 主动断开 —— 这也是网页版唯一的换号隔离手段。
  writeFrame(res, 'hello', r.hello)

  res.on('close', () => hub.unsubscribe(r.id))
  res.on('error', () => hub.unsubscribe(r.id))
  return true
}
