// 3.9.1 · 投稿广场「增量提醒」自检（真起 HTTP + 真落盘 + 真重启校准）
// 用法：node scripts/verify/community-updates-332.mjs
//
// 与 `tests/communityApi.test.ts` 的分工：
//   · 单测断言**接口契约**（状态码、字段、权限）；
//   · 本脚本断言**落盘与重启口径**——README 里那句「updates 计数全部可重建」必须真跑一遍：
//     审核通过后 `posts.json` 里真的有 `publishedVersionId`，把 store 扔掉重建（等价于进程重启）
//     之后计数仍然一致，而不是从内存里"记得"。
//
// 🔴 会话用测试头 `x-test-user` 模拟（与单测同口径）：本脚本验的是提醒链路，
//    不重复验 Cookie/Bearer 的鉴权实现（那由 sessions-e2e / desktop-auth 覆盖）。
import { createServer } from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createCommunityStore } from '../../server/lib/communityStore.mjs'
import { createCommunityApi } from '../../server/lib/communityApi.mjs'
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

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yfe-updates-'))
let store = createCommunityStore({ root })
let server = null
let base = ''

function mountApi() {
  const api = createCommunityApi({
    store,
    authCheck: (req) => {
      const who = String(req.headers['x-test-user'] || '')
      const u = USERS[who]
      return { user: u || null, reason: u ? '' : 'NO_TOKEN' }
    },
    rateLimit,
  })
  server = createServer((req, res) => {
    const url = req.url || '/'
    const pathOnly = url.split('?')[0]
    const qs = new URLSearchParams(url.split('?')[1] || '')
    const user = USERS[String(req.headers['x-test-user'] || '')] || null
    api.handle({ req, res, path: pathOnly, qs, user, authReason: user ? '' : 'NO_TOKEN', ip: '127.0.0.1' })
      .catch((e) => { if (!res.headersSent) { res.writeHead(500); res.end(JSON.stringify({ ok: false, error: String(e) })) } })
  })
}

async function listen() {
  mountApi()
  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const addr = server.address()
  base = `http://127.0.0.1:${addr && typeof addr === 'object' ? addr.port : 0}`
}

async function call(p, opts = {}) {
  const headers = { ...(opts.headers || {}) }
  if (opts.as) headers['x-test-user'] = opts.as
  let body
  if (opts.body !== undefined) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(opts.body) }
  const res = await fetch(base + p, { method: opts.method || 'GET', headers, body })
  const raw = await res.text()
  let json = null
  try { json = JSON.parse(raw) } catch { json = null }
  return { status: res.status, json, raw }
}

const prose = (n = 30) => '字'.repeat(n) + '，雨落在城墙上。'

async function publish(as, title) {
  const created = await call('/api/community/posts', { method: 'POST', as, body: { title, body: prose(), tags: ['短篇'] } })
  const id = created.json.post.id
  const vid = created.json.post.pendingVersionId
  const approved = await call('/api/community/admin/decision', {
    method: 'POST', as: 'mod', body: { targetType: 'post', id, versionId: vid, action: 'approve' },
  })
  return { id, vid, approved }
}

try {
  await listen()

  // ---- 1. 空库基线 ----
  const first = await call('/api/community/updates')
  ok('1. 游客可读 /updates 且 mine 为空', first.status === 200 && Array.isArray(first.json.mine) && first.json.mine.length === 0)
  ok('1. 空库 publishedCount=0、latestPublishedAt=0', first.json.square.publishedCount === 0 && first.json.square.latestPublishedAt === 0)
  ok('1. 响应带服务端时钟', typeof first.json.serverNow === 'number' && first.json.serverNow > 1_600_000_000_000)

  // ---- 2. 首次发布 → +1 ----
  const p1 = await publish('alice', '第一场雨')
  ok('2. 审核通过后计数 +1', (await call('/api/community/updates')).json.square.publishedCount === 1)
  const afterPublish = await call('/api/community/updates')
  ok('2. latestPublishedAt 被写入', afterPublish.json.square.latestPublishedAt > 0)

  // ---- 3. 落盘事实：posts.json 里确实有 publishedVersionId ----
  const diskPosts = JSON.parse(fs.readFileSync(path.join(root, 'posts.json'), 'utf8')).items
  ok('3. 落盘含 publishedVersionId（计数有真源）', !!diskPosts[p1.id] && diskPosts[p1.id].publishedVersionId === p1.vid)

  // ---- 4. 重审通过不重复计 ----
  const edited = await call(`/api/community/posts/${p1.id}`, { method: 'PUT', as: 'alice', body: { title: '第一场雨（修）', body: prose(40) } })
  await call('/api/community/admin/decision', {
    method: 'POST', as: 'mod',
    body: { targetType: 'post', id: p1.id, versionId: edited.json.post.pendingVersionId, action: 'approve' },
  })
  ok('4. 改稿重审通过不 +1（不是新投稿）', (await call('/api/community/updates')).json.square.publishedCount === 1)

  // ---- 5. 下架不回退 ----
  // 下架绑「当前已发布版本」，改稿通过后 publishedVersionId 已经换成新版本 —— 从落盘取真值
  const pubVid = JSON.parse(fs.readFileSync(path.join(root, 'posts.json'), 'utf8')).items[p1.id].publishedVersionId
  const removed = await call('/api/community/admin/decision', { method: 'POST', as: 'mod', body: { targetType: 'post', id: p1.id, versionId: pubVid, action: 'remove' } })
  const afterRemove = await call('/api/community/updates')
  ok('5. 下架成功', removed.status === 200 && removed.json.status === 'removed')
  ok('5. 下架后计数不回退（判「曾发布」而非 status）', afterRemove.json.square.publishedCount === 1)

  // ---- 6. 我的互动聚合只回本人 ----
  const p2 = await publish('alice', '夜雨')
  await call(`/api/community/posts/${p2.id}/comments`, { method: 'POST', as: 'bob', body: { body: '这段雨声写得很有画面感。' } })
  await call(`/api/community/posts/${p2.id}/vote`, { method: 'POST', as: 'bob', body: { value: 1 } })
  const mineAl = await call('/api/community/updates', { as: 'alice' })
  const row = mineAl.json.mine.find((m) => m.postId === p2.id)
  ok('6. 作者能看到自己稿件的互动数', !!row && row.comments === 1 && row.up === 1 && row.down === 0)
  ok('6. 互动时间戳有值', !!row && row.lastCommentAt > 0 && row.lastVoteAt > 0)
  const mineBob = await call('/api/community/updates', { as: 'bob' })
  ok('6. 他人稿件不出现在 mine（按会话 uid 过滤）', mineBob.json.mine.every((m) => m.postId !== p2.id))
  ok('6. 响应不含他人 uid / 登录名', !mineAl.raw.includes('u_alice') && !mineAl.raw.includes('alice'))

  // ---- 7. 「重启」后从存储重新校准 ----
  const beforeRestart = (await call('/api/community/updates')).json.square.publishedCount
  await new Promise((resolve) => server.close(() => resolve()))
  store = createCommunityStore({ root }) // 等价于进程重启：内存计数全丢，只剩 posts.json
  await listen()
  const afterRestart = await call('/api/community/updates')
  ok('7. 重启后计数由 posts.json 重新校准', afterRestart.json.square.publishedCount === beforeRestart)

  // ---- 8. 广场关闭：不下发新稿事件（角标由客户端隐藏），计数仍单调 ----
  //
  // 🔴 口径说明（与规划 §3.2 的"冻结"表述不同，取更保守的一侧）：
  //    规划写的是"广场关闭时 publishedCount 冻结"。但审核通过**不受广场开关约束**
  //    （管理员仍可处理队列），冻结会让"关闭期间通过的那些稿件"永久不被计数
  //    （重新开放后它们已不是首次发布，计数再也不会 +1）—— 那是真的少算。
  //    所以服务端保持**单调递增**，把"关闭时不显示新稿角标"交给客户端做：
  //    `/updates` 响应里有 `square.open`，客户端据它隐藏。断线/关闭都不丢数。
  const closedBefore = (await call('/api/community/updates')).json.square.publishedCount
  // 先提交（广场还开着），再关广场，最后审核通过 —— 这才是"关闭期间通过"的真实时序
  const pendingClosed = await call('/api/community/posts', { method: 'POST', as: 'alice', body: { title: '关掉广场之后通过的一篇', body: prose(), tags: ['短篇'] } })
  const p3id = pendingClosed.json.post.id
  const p3vid = pendingClosed.json.post.pendingVersionId
  await call('/api/community/admin/switch', { method: 'POST', as: 'admin', body: { squareOpen: false } })
  ok('8. 广场关闭后不能新投稿', (await call('/api/community/posts', { method: 'POST', as: 'alice', body: { title: 't', body: prose() } })).status === 503)
  const approvedClosed = await call('/api/community/admin/decision', { method: 'POST', as: 'mod', body: { targetType: 'post', id: p3id, versionId: p3vid, action: 'approve' } })
  const closed = await call('/api/community/updates', { as: 'alice' })
  ok('8. 广场关闭时 square.open=false', closed.json.square.open === false)
  ok('8. 关闭期间审核通过仍计数（否则重开后会永久少算）',
    approvedClosed.status === 200 && closed.json.square.publishedCount === closedBefore + 1)
  ok('8. 关闭期间 mine 照常返回', closed.json.mine.some((m) => m.postId === p2.id))
  await call('/api/community/admin/switch', { method: 'POST', as: 'admin', body: { squareOpen: true } })

  // ---- 9. 方法约束 ----
  ok('9. 非 GET 返回 405', (await call('/api/community/updates', { method: 'POST', body: {} })).status === 405)

  // ---- 10. 限流（放最后：会把本 IP 的额度用光）----
  let last = 0
  let retryAfter = 0
  for (let i = 0; i < 70; i++) {
    const r = await call('/api/community/updates')
    last = r.status
    if (r.status === 429) { retryAfter = Number(r.json.retryAfter) || 0; break }
  }
  ok('10. 超过 60 次/分钟返回 429', last === 429)
  ok('10. 429 带 retryAfter（客户端据此暂停而不是盲目退避）', retryAfter > 0 && retryAfter <= 60)
} catch (e) {
  fails.push({ name: '未预期异常', extra: e instanceof Error ? e.stack : String(e) })
  console.log('FAIL 未预期异常 — ' + (e instanceof Error ? e.message : String(e)))
} finally {
  if (server) await new Promise((resolve) => server.close(() => resolve()))
  const target = fs.realpathSync(root)
  if (path.dirname(target) !== fs.realpathSync(os.tmpdir()) || !path.basename(target).startsWith('yfe-updates-')) {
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
