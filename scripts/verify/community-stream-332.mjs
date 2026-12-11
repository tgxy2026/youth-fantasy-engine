// 3.9.1 · 投稿广场 SSE 自检（真起 HTTP + 真长连接 + 真事件）
// 用法：node scripts/verify/community-stream-332.mjs
//
// 断的是「连上之后真的会动」这一件事，而不是接口形状：
//   · hello / 心跳 / post.published / post.unpublished / mine.comment / mine.vote；
//   · 房间隔离（他人收不到我的互动事件）、游客只订 square；
//   · 连接上限（总数 / 单 IP）、`YFE_STREAM_ENABLED=0` 的拒绝、`revoke(uid)` 主动断开；
//   · 响应头里**没有** Content-Encoding（否则反代压缩会把流攒成大块，"连上但不动"）。
//
// 🔴 这里跑的是**本机直连 Node**（没有 Caddy）。线上验收必须另外用
//    `curl -N .../api/community/stream` 连续跑 ≥6 分钟看心跳 —— 反代缓冲是这套功能
//    最容易漏的一环，本脚本证明不了。
import { createServer, request as httpRequest } from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createCommunityStore } from '../../server/lib/communityStore.mjs'
import { createCommunityApi } from '../../server/lib/communityApi.mjs'
import { createCommunityStreamHub } from '../../server/lib/communityStreamHub.mjs'
import { rateLimit } from '../../server/lib/ratelimit.mjs'

let passed = 0
const fails = []
const ok = (name, cond, extra) => {
  if (cond) { passed++; console.log('PASS ' + name) }
  else { fails.push({ name, extra }); console.log('FAIL ' + name + (extra !== undefined ? ' — ' + JSON.stringify(extra) : '')) }
}

const USERS = {
  alice: { id: 'u_alice', name: 'alice' },
  bob: { id: 'u_bob', name: 'bob' },
  mod: { id: 'u_mod', name: 'mod', role: 'moderator' },
  admin: { id: 'u_admin', name: 'admin', role: 'admin' },
}
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yfe-stream-'))
const store = createCommunityStore({ root })

/** 起一套「store + hub + api + http」；每个场景独立，避免连接上限互相干扰 */
async function boot(hubOptions = {}) {
  const hub = createCommunityStreamHub({ heartbeatMs: 120, voteMergeMs: 60, ...hubOptions })
  const api = createCommunityApi({
    store,
    authCheck: (req) => {
      const u = USERS[String(req.headers['x-test-user'] || '')]
      return { user: u || null, reason: u ? '' : 'NO_TOKEN' }
    },
    rateLimit,
    hub,
  })
  const server = createServer((req, res) => {
    const url = req.url || '/'
    const pathOnly = url.split('?')[0]
    const qs = new URLSearchParams(url.split('?')[1] || '')
    const user = USERS[String(req.headers['x-test-user'] || '')] || null
    api.handle({ req, res, path: pathOnly, qs, user, authReason: user ? '' : 'NO_TOKEN', ip: String(req.headers['x-test-ip'] || '127.0.0.1') })
      .catch((e) => { if (!res.headersSent) { res.writeHead(500); res.end('{"ok":false}') } })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const addr = server.address()
  const port = addr && typeof addr === 'object' ? addr.port : 0
  const ctx = {
    hub, port, base: `http://127.0.0.1:${port}`,
    async call(p, opts = {}) {
      const headers = { ...(opts.headers || {}) }
      if (opts.as) headers['x-test-user'] = opts.as
      let body
      if (opts.body !== undefined) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(opts.body) }
      const res = await fetch(ctx.base + p, { method: opts.method || 'GET', headers, body })
      const raw = await res.text()
      let json = null
      try { json = JSON.parse(raw) } catch { json = null }
      return { status: res.status, json, raw, headers: res.headers }
    },
    stream(headers = {}) {
      return new Promise((resolve) => {
        const state = { status: 0, headers: {}, events: [], hb: 0, ended: false }
        const req = httpRequest({
          host: '127.0.0.1', port, path: '/api/community/stream',
          headers: { accept: 'text/event-stream', ...headers },
        }, (res) => {
          state.status = res.statusCode || 0
          state.headers = res.headers
          let buf = ''
          res.on('data', (chunk) => {
            buf += chunk.toString('utf8')
            let idx
            while ((idx = buf.indexOf('\n\n')) >= 0) {
              const frame = buf.slice(0, idx)
              buf = buf.slice(idx + 2)
              const name = /^event: (.+)$/m.exec(frame)?.[1] || ''
              const data = /^data: (.+)$/m.exec(frame)?.[1] || ''
              if (frame.startsWith(':hb')) { state.hb++; continue }
              let parsed = null
              try { parsed = JSON.parse(data) } catch { parsed = null }
              state.events.push({ name, data: parsed, raw: frame })
            }
          })
          res.on('end', () => { state.ended = true })
          state.close = () => { try { req.destroy() } catch { /* 已断开 */ } }
          resolve(state)
        })
        req.on('error', () => { state.ended = true; resolve(state) })
        req.end()
      })
    },
    close: () => new Promise((resolve) => { hub.close(); server.close(() => resolve()) }),
  }
  return ctx
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function waitFor(fn, ms = 1500) {
  const t0 = Date.now()
  for (;;) {
    if (fn()) return true
    if (Date.now() - t0 > ms) return false
    await sleep(15)
  }
}
const prose = (n = 30) => '字'.repeat(n) + '，雨落在城墙上。'

async function publish(c, as, title) {
  const created = await c.call('/api/community/posts', { method: 'POST', as, body: { title, body: prose(), tags: ['短篇'] } })
  const id = created.json.post.id
  const approved = await c.call('/api/community/admin/decision', {
    method: 'POST', as: 'mod', body: { targetType: 'post', id, versionId: created.json.post.pendingVersionId, action: 'approve' },
  })
  return { id, approved }
}

const streams = []
try {
  // ============ 场景 1：连接、hello、心跳、发布事件、隐私 ============
  {
    const c = await boot()
    const guest = await c.stream()
    const alice = await c.stream({ 'x-test-user': 'alice' })
    const bob = await c.stream({ 'x-test-user': 'bob' })
    streams.push(guest, alice, bob)
    ok('1. SSE 状态 200', guest.status === 200)
    ok('1. Content-Type 是 text/event-stream', /text\/event-stream/.test(String(guest.headers['content-type'])))
    ok('1. 响应头禁止中间层改写（no-transform）', /no-transform/.test(String(guest.headers['cache-control'])))
    ok('1. 显式关闭反代缓冲（X-Accel-Buffering: no）', String(guest.headers['x-accel-buffering']) === 'no')
    ok('1. 无 Content-Encoding（压缩会把流攒成大块）', guest.headers['content-encoding'] === undefined)
    ok('1. 连上即收到 hello', await waitFor(() => guest.events.some((e) => e.name === 'hello')))
    const hello = guest.events.find((e) => e.name === 'hello')
    ok('1. hello 带 serverNow / publishedCount / heartbeatMs',
      !!hello && typeof hello.data?.serverNow === 'number' && typeof hello.data?.publishedCount === 'number' && hello.data?.heartbeatMs === 120)
    ok('1. 心跳按时到达（:hb 注释行）', await waitFor(() => guest.hb > 0, 1200))

    const p = await publish(c, 'alice', '第一场雨')
    ok('1. 发布通过', p.approved.status === 200)
    ok('1. 广场连接收到 post.published', await waitFor(() => guest.events.some((e) => e.name === 'post.published')))
    const pub = guest.events.find((e) => e.name === 'post.published')
    ok('1. post.published 只带 id / title / tags / at',
      !!pub && pub.data.id === p.id && pub.data.title === '第一场雨' && Array.isArray(pub.data.tags) && typeof pub.data.at === 'number')
    ok('1. 事件载荷不含 uid / 正文 / 账号名',
      !!pub && !JSON.stringify(pub.data).includes('u_alice') && !JSON.stringify(pub.data).includes('alice') && !JSON.stringify(pub.data).includes('雨落在城墙上'))

    // 改稿重审通过：不能当成"新投稿"再推一次
    const countBefore = guest.events.filter((e) => e.name === 'post.published').length
    const edited = await c.call(`/api/community/posts/${p.id}`, { method: 'PUT', as: 'alice', body: { title: '第一场雨（修）', body: prose(40) } })
    await c.call('/api/community/admin/decision', { method: 'POST', as: 'mod', body: { targetType: 'post', id: p.id, versionId: edited.json.post.pendingVersionId, action: 'approve' } })
    await sleep(250)
    ok('1. 改稿重审通过不推 post.published（不是新投稿）',
      guest.events.filter((e) => e.name === 'post.published').length === countBefore)

    // 评论：只有作者（alice）收得到，bob 收不到
    await c.call(`/api/community/posts/${p.id}/comments`, { method: 'POST', as: 'bob', body: { body: '这段雨声写得很有画面感。' } })
    ok('1. 作者连接收到 mine.comment', await waitFor(() => alice.events.some((e) => e.name === 'mine.comment')))
    await sleep(150)
    ok('1. 他人连接收不到 mine.comment（房间隔离）', !bob.events.some((e) => e.name === 'mine.comment'))
    const mc = alice.events.find((e) => e.name === 'mine.comment')
    ok('1. mine.comment 只有 postId / at / commentId', !!mc && mc.data.postId === p.id && typeof mc.data.commentId === 'string')

    // 投票：500ms→60ms 合并窗口，连点三下只收一帧
    for (const v of [1, 1, 1]) await c.call(`/api/community/posts/${p.id}/vote`, { method: 'POST', as: 'bob', body: { value: v } })
    ok('1. 作者连接收到 mine.vote', await waitFor(() => alice.events.some((e) => e.name === 'mine.vote')))
    await sleep(300)
    ok('1. 连点合并成一帧（不再是刷屏）', alice.events.filter((e) => e.name === 'mine.vote').length === 1)
    const mv = alice.events.find((e) => e.name === 'mine.vote')
    ok('1. mine.vote 带 up / down 计数', !!mv && mv.data.up === 1 && mv.data.down === 0)

    // 撤回 → post.unpublished
    await c.call(`/api/community/posts/${p.id}/withdraw`, { method: 'POST', as: 'alice' })
    ok('1. 撤回后收到 post.unpublished', await waitFor(() => guest.events.some((e) => e.name === 'post.unpublished')))
    const unp = guest.events.find((e) => e.name === 'post.unpublished')
    ok('1. post.unpublished 只带 id 与 reason', !!unp && unp.data.id === p.id && unp.data.reason === 'withdraw')

    // revoke：切号/退出登录必须掐断该 uid 的连接
    const killed = c.hub.revoke('u_alice')
    ok('1. revoke(uid) 掐断该账号的连接', killed === 1)
    ok('1. 被 revoke 的连接收到 revoked 事件', await waitFor(() => alice.events.some((e) => e.name === 'revoked')))
    ok('1. 被 revoke 的连接真的断开', await waitFor(() => alice.ended, 1200))
    ok('1. 其他账号的连接不受影响', !bob.ended)
    guest.close(); bob.close()
    await c.close()
  }

  // ============ 场景 2：连接上限 + 单 IP 限制 ============
  {
    const c = await boot({ maxConnections: 2, perIpLimit: 5 })
    const a = await c.stream()
    const b = await c.stream()
    const third = await c.call('/api/community/stream', { headers: { accept: 'text/event-stream' } })
    ok('2. 超过总连接上限返回 503', third.status === 503)
    ok('2. 超限码是 STREAM_FULL 并带 retryAfter', third.json.code === 'STREAM_FULL' && Number(third.json.retryAfter) > 0)
    a.close(); b.close()
    await sleep(120)
    ok('2. 断开后名额释放', c.hub.stats().total === 0)
    await c.close()

    const c2 = await boot({ maxConnections: 50, perIpLimit: 1 })
    const one = await c2.stream({ 'x-test-ip': '10.0.0.9' })
    const two = await c2.call('/api/community/stream', { headers: { accept: 'text/event-stream', 'x-test-ip': '10.0.0.9' } })
    ok('2. 单 IP 超过上限返回 503', two.status === 503 && two.json.code === 'STREAM_FULL')
    one.close()
    await c2.close()
  }

  // ============ 场景 3：开关关闭 + 进程退出广播 ============
  {
    const c = await boot({ enabled: false })
    const r = await c.call('/api/community/stream', { headers: { accept: 'text/event-stream' } })
    ok('3. YFE_STREAM_ENABLED=0 时 /stream 明确 503', r.status === 503 && r.json.code === 'STREAM_DISABLED')
    ok('3. 关闭时 /updates 仍然可用（角标完整）', (await c.call('/api/community/updates')).status === 200)
    await c.close()

    const c2 = await boot()
    const s = await c2.stream()
    ok('3. 收到 hello 后准备关服', await waitFor(() => s.events.some((e) => e.name === 'hello')))
    await c2.close() // hub.close() 先广播 close，再关 http
    ok('3. 进程退出前广播 close（客户端可有序重连）', await waitFor(() => s.events.some((e) => e.name === 'close'), 1200))
  }
} catch (e) {
  fails.push({ name: '未预期异常', extra: e instanceof Error ? e.stack : String(e) })
  console.log('FAIL 未预期异常 — ' + (e instanceof Error ? e.message : String(e)))
} finally {
  for (const s of streams) { try { s.close?.() } catch { /* 已断开 */ } }
  const target = fs.realpathSync(root)
  if (path.dirname(target) !== fs.realpathSync(os.tmpdir()) || !path.basename(target).startsWith('yfe-stream-')) {
    throw new Error('拒绝清理不安全的测试目录')
  }
  fs.rmSync(target, { recursive: true, force: true })
}

console.log('')
if (fails.length) {
  console.log(`FAILED ${fails.length} / ${passed + fails.length}`)
  console.log(JSON.stringify(fails, null, 2))
  process.exit(1)
}
console.log(`OK ${passed}/${passed}（${new Date().toISOString()}，Node ${process.version}）`)
process.exit(0)
