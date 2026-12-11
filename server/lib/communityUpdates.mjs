// ============ 投稿广场 · 增量提醒接口（3.9.1 · 方案 A）============
//
// 【这个接口解决什么】3.9.0 及以前，投稿广场**只在打开时拉一次**：不进广场就永远不知道
// 有新稿，作者也看不到「上次看过之后多了几条评论、几个赞」。本接口给客户端一个**可轮询的
// 绝对值快照**，由客户端拿自己存的游标做差分 —— 角标因此不需要服务端记「谁读到哪里」。
//
// 🔴 为什么服务端不存 `lastSeen`：多设备已读同步需要跨设备游标与会话级存储，
//    而本版明确「各设备各算各的」（规划 §2.2）。游标放客户端 `yfe-ui:` 偏好里，
//    服务端只回**全站事实**（计数 + 自己稿件的互动数）。
// 🔴 为什么 `seenPosts` 参数服务端**不用**它算增量：
//    服务端一旦信任客户端传来的游标，就能被伪造成「给我 0 条」或「给我 999 条」；
//    而计数是绝对值，差分是纯函数 —— 交给客户端算反而更简单、更安全。
//    参数保留只为 URL 契约兼容（旧链接、手工 curl 都不至于 404）。
// 🔴 隐私：本接口**绝不返回**他人 uid、登录名、匿名代号映射或正文。
//    `mine` 只回当前会话自己的稿件，游客一律空数组。
//
// 限流 key `c:updates:${ip}` 对齐既有 `c:comment:${uid}` 的命名风格；
// 60 次/分钟/IP 是「90 秒一轮的客户端 × 多标签页 + 手滑刷新」的余量，不是给脚本留的口子。
import { sendJSON as sendJSONRaw } from './http.mjs'

const sendJSON = (...args) => { sendJSONRaw(...args); return true }

/** 每分钟每 IP 的 /updates 次数上限（超限返回 429 + retryAfter，客户端据此暂停而不是盲目退避） */
export const UPDATES_LIMIT = 60
export const UPDATES_WINDOW_MS = 60 * 1000

/**
 * 组装一份 /updates 快照。
 *
 * @param {{store:any, user:object|null, now?:number}} p
 * @returns {{ok:true, serverNow:number, square:{open:boolean,latestPublishedAt:number,publishedCount:number}, mine:Array<object>}}
 */
export function buildUpdates({ store, user, now = Date.now() }) {
  const state = store.getState()
  const stats = store.publishedStats()
  return {
    ok: true,
    // 🔴 时间一律用服务端时钟：客户端本地时钟漂移会让「同一篇是不是新的」判断前后矛盾
    serverNow: now,
    square: {
      open: state.squareOpen !== false,
      latestPublishedAt: stats.latestAt,
      publishedCount: stats.count,
    },
    mine: mineRows(store, user),
  }
}

/**
 * 当前账号**自己**的稿件互动聚合。
 * 游客（无 user）返回空数组，不查表、不报错 —— 「没有账号」不是错误状态。
 *
 * 🔴 只按 `p.uid === user.id` 过滤，uid 不出现在响应里（客户端拿不到也就无从转发）。
 * 🔴 计数用维护中的 `post.counts`（`recountComments/recountVotes` 是自愈口径，
 *    每次请求都全表重算会把 60 次/分钟的轮询变成 5000 帖 × 5 万评论的扫描）；
 *    真有漂移时差分会取 `max(0, …)`，最多少提醒一次，不会误报成负数。
 */
function mineRows(store, user) {
  if (!user || !user.id) return []
  const posts = store.listPosts().filter((p) => p.uid === user.id)
  const out = []
  for (const p of posts) {
    let lastCommentAt = 0
    for (const c of store.listCommentsOf(p.id)) {
      if (c.status !== 'visible') continue
      const at = Number(c.createdAt) || 0
      if (at > lastCommentAt) lastCommentAt = at
    }
    let lastVoteAt = 0
    for (const v of store.listVotesOf(p.id)) {
      const at = Number(v.updatedAt) || 0
      if (at > lastVoteAt) lastVoteAt = at
    }
    out.push({
      postId: p.id,
      comments: Math.max(0, Number(p.counts?.comments) || 0),
      up: Math.max(0, Number(p.counts?.up) || 0),
      down: Math.max(0, Number(p.counts?.down) || 0),
      lastCommentAt,
      lastVoteAt,
    })
  }
  // 有互动的排前面：客户端只做差集，顺序不影响正确性，但人工 curl 排查时更直观
  out.sort((a, b) => Math.max(b.lastCommentAt, b.lastVoteAt) - Math.max(a.lastCommentAt, a.lastVoteAt))
  return out
}

/**
 * `/api/community/updates` 路由。
 * @returns {Promise<true|undefined>} 已处理返回 true（入口据此停止后续匹配）
 */
export async function handleCommunityUpdates(env, ctx) {
  const { store, limit } = env
  const { req, res } = ctx
  const path = ctx.path
  if (path !== '/api/community/updates') return undefined
  const method = String(req.method || 'GET').toUpperCase()
  if (method !== 'GET') {
    return sendJSON(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', error: '只支持 GET' })
  }
  // 🔴 限流放在最前面：连「解析参数」都不该给刷接口的人免费做
  const rl = limit(`c:updates:${ctx.ip || 'unknown'}`, UPDATES_LIMIT, UPDATES_WINDOW_MS)
  if (!rl.ok) {
    return sendJSON(res, 429, {
      ok: false,
      code: 'RATE_LIMITED',
      error: `提醒查询过于频繁，请 ${rl.retryAfter} 秒后再试`,
      retryAfter: rl.retryAfter,
    })
  }
  // 备份/恢复期间不读社区存储：`communityApi` 入口已挡了非 GET，这里再挡一次读，
  // 是因为恢复中 posts.json 可能正被替换，读出来的计数不可信。
  if (typeof store.isLocked === 'function' && store.isLocked()) {
    return sendJSON(res, 503, { ok: false, code: 'BACKUP_IN_PROGRESS', error: '社区备份/恢复进行中，请稍后再试' })
  }
  return sendJSON(res, 200, buildUpdates({ store, user: ctx.user || null }))
}
