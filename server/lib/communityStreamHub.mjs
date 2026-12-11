// ============ 投稿广场 · SSE 订阅枢纽（3.9.1 · 方案 B）============
//
// 【为什么自己手写 SSE 而不是上 WebSocket】单进程 Node、零运行时依赖、1.7 GB 小机器，
// 而需求只有「服务端 → 客户端」单向事件（广场新稿 / 我的稿件互动）。SSE 就是一个长 GET，
// 反代与浏览器都原生支持，没有任何握手与心跳协议的额外依赖。
//
// 🔴 三条硬约束（写在最前面，改这个文件前先读）：
//   1. **连接上限是硬闸**：`maxConnections`（默认 200）与单 IP 5 条。超了返回 503 STREAM_FULL，
//      客户端自动退化轮询。没有上限的 SSE 在这台机器上就是内存炸弹 + 文件描述符耗尽。
//   2. **心跳必须由 hub 统一发**：一个 `setInterval` 遍历所有连接，而不是每连接一个 timer。
//      每连接一个 timer 在 200 连接时就是 200 个定时器，且 `close()` 时极易漏清。
//   3. **载荷绝不出现他人的 uid / 账号名 / 正文 / 匿名代号映射**：`mine.*` 只发给该稿件
//      作者本人的连接（服务端按会话 uid 过滤房间），`post.*` 只带 id / 标题 / 标签 / 时间。
//
// 🔴 不做 `Last-Event-ID` 重放：断线期间漏掉的事件由重连后的 `/updates` 全量校正兜住。
//    补事件要维护 per-connection 事件缓冲与游标，比"重连拉一次绝对值"更容易错序和漏。
const DEFAULTS = {
  maxConnections: 200,
  perIpLimit: 5,
  heartbeatMs: 25 * 1000,
  /** 点赞/点踩连点合并窗口：500ms 内同一 (uid, postId) 只发最后一帧 */
  voteMergeMs: 500,
}

/**
 * @param {{
 *   enabled?: boolean,
 *   maxConnections?: number,
 *   perIpLimit?: number,
 *   heartbeatMs?: number,
 *   voteMergeMs?: number,
 *   now?: () => number,
 * }} options
 *   `enabled=false`（`YFE_STREAM_ENABLED=0`）时 subscribe 直接拒绝，客户端退化轮询 ——
 *   这是**唯一允许的降级路径**，不是拆版理由。
 */
export function createCommunityStreamHub(options = {}) {
  const cfg = { ...DEFAULTS }
  for (const k of Object.keys(DEFAULTS)) {
    const v = Number(options[k])
    if (Number.isFinite(v) && v > 0) cfg[k] = Math.floor(v)
  }
  const enabled = options.enabled !== false
  const now = typeof options.now === 'function' ? options.now : Date.now

  /** id -> { id, uid, ip, res, topics } */
  const conns = new Map()
  /** ip -> 活跃连接数（只增删计数，不记 IP 到别处） */
  const ipCount = new Map()
  /** 待合并的投票事件：`${uid}|${postId}` -> payload */
  const votePending = new Map()
  let voteTimer = null
  let heartbeat = null
  let seq = 0
  let closed = false

  function writeEvent(res, name, data) {
    try {
      res.write(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`)
      return true
    } catch {
      return false
    }
  }

  function drop(conn) {
    if (!conn || conn.closed) return
    conn.closed = true
    conns.delete(conn.id)
    const n = (ipCount.get(conn.ip) || 0) - 1
    if (n > 0) ipCount.set(conn.ip, n)
    else ipCount.delete(conn.ip)
    try { conn.res.end() } catch { /* 已断开就忽略 */ }
  }

  function startHeartbeat() {
    if (heartbeat || !cfg.heartbeatMs) return
    heartbeat = setInterval(() => {
      // 注释行（`:hb`）不触发客户端 `onmessage`，只用来保活与判死 ——
      // 用空 event 反而会让客户端的 JSON.parse 失败。
      for (const conn of [...conns.values()]) {
        try { conn.res.write(':hb\n\n') } catch { drop(conn) }
      }
    }, cfg.heartbeatMs)
    if (typeof heartbeat.unref === 'function') heartbeat.unref()
  }

  /**
   * 接受一条新连接。鉴权在**调用方**（路由）完成：这里只认已经算好的 `uid`。
   * @returns {{ok:true,id:number}|{ok:false,code:string,error:string,retryAfter?:number}}
   */
  function subscribe({ uid = '', ip = 'unknown', res, topics = ['square', 'mine'], publishedCount = 0 } = {}) {
    if (closed) return { ok: false, code: 'STREAM_CLOSED', error: '服务正在重启，请稍后重连' }
    if (!enabled) return { ok: false, code: 'STREAM_DISABLED', error: '实时推送已关闭，请使用轮询' }
    if (conns.size >= cfg.maxConnections) {
      return { ok: false, code: 'STREAM_FULL', error: '实时连接已满，已回退到定时刷新', retryAfter: 30 }
    }
    const used = ipCount.get(ip) || 0
    if (used >= cfg.perIpLimit) {
      return { ok: false, code: 'STREAM_FULL', error: '同一网络下的实时连接过多，已回退到定时刷新', retryAfter: 60 }
    }
    const id = ++seq
    const conn = { id, uid: String(uid || ''), ip, res, topics: new Set(topics), closed: false }
    conns.set(id, conn)
    ipCount.set(ip, used + 1)
    startHeartbeat()
    /**
     * 🔴 `hello` **不由 hub 写**：Web 头（Content-Type / no-transform）必须先于第一帧发出，
     *    而"能不能连上"的判定（满员 / 已关闭）也必须早于写 200。
     *    hub 只负责算出这一帧的内容，由路由在 `writeHead(200)` 之后原样写出 ——
     *    顺序反了就会出现"客户端拿到 503 状态码却已经收到 hello"这种自相矛盾的响应。
     */
    return {
      ok: true,
      id,
      hello: {
        serverNow: now(),
        publishedCount: Math.max(0, Number(publishedCount) || 0),
        heartbeatMs: cfg.heartbeatMs,
      },
    }
  }

  function unsubscribe(id) {
    const conn = conns.get(Number(id))
    if (conn) drop(conn)
  }

  /** 广场新稿（审核通过且**首次**发布时调用；重审通过不算新稿） */
  function publishPost(payload = {}) {
    const data = {
      id: String(payload.id || ''),
      title: String(payload.title || '').slice(0, 120),
      tags: Array.isArray(payload.tags) ? payload.tags.slice(0, 4).map((t) => String(t).slice(0, 20)) : [],
      at: Number(payload.at) || now(),
    }
    if (!data.id) return 0
    let sent = 0
    for (const conn of [...conns.values()]) {
      if (!conn.topics.has('square')) continue
      if (writeEvent(conn.res, 'post.published', data)) sent++
      else drop(conn)
    }
    return sent
  }

  /** 撤回 / 下架：只告诉「这篇已经不在了」，不解释原因之外的东西 */
  function unpublish(payload = {}) {
    const data = {
      id: String(payload.id || ''),
      reason: payload.reason === 'withdraw' ? 'withdraw' : 'takedown',
    }
    if (!data.id) return 0
    let sent = 0
    for (const conn of [...conns.values()]) {
      if (!conn.topics.has('square')) continue
      if (writeEvent(conn.res, 'post.unpublished', data)) sent++
      else drop(conn)
    }
    return sent
  }

  /** 仅发给该稿件作者本人的连接（`mine` 房间） */
  function toOwner(ownerUid, name, data) {
    const uid = String(ownerUid || '')
    if (!uid) return 0
    let sent = 0
    for (const conn of [...conns.values()]) {
      if (conn.uid !== uid || !conn.topics.has('mine')) continue
      if (writeEvent(conn.res, name, data)) sent++
      else drop(conn)
    }
    return sent
  }

  /** 评论可见（创建即低风险直发 / 管理员审核通过两个入口都要调） */
  function emitComment(payload = {}) {
    const postId = String(payload.postId || '')
    if (!postId) return 0
    return toOwner(payload.ownerUid, 'mine.comment', {
      postId,
      at: Number(payload.at) || now(),
      commentId: String(payload.commentId || ''),
    })
  }

  /**
   * 投票变化（**500ms 合并**）。
   * 🔴 合并的 key 用 `uid|postId`：作者连点同一个赞/踩只会收到最后一帧；
   *    不同稿件之间不互相吞并（那会让另一篇的角标少一格）。
   */
  function emitVote(payload = {}) {
    const postId = String(payload.postId || '')
    const uid = String(payload.ownerUid || '')
    if (!postId || !uid) return 0
    votePending.set(`${uid}|${postId}`, {
      ownerUid: uid,
      postId,
      up: Math.max(0, Number(payload.up) || 0),
      down: Math.max(0, Number(payload.down) || 0),
      at: Number(payload.at) || now(),
    })
    if (!voteTimer) {
      voteTimer = setTimeout(() => { voteTimer = null; flushVotes() }, cfg.voteMergeMs)
      if (typeof voteTimer.unref === 'function') voteTimer.unref()
    }
    return 1
  }

  /** 立刻下发待合并的投票（测试与 `close()` 都会用） */
  function flushVotes() {
    if (!votePending.size) return 0
    const rows = [...votePending.values()]
    votePending.clear()
    let sent = 0
    for (const row of rows) {
      sent += toOwner(row.ownerUid, 'mine.vote', {
        postId: row.postId, up: row.up, down: row.down, at: row.at,
      })
    }
    return sent
  }

  /**
   * 让某个账号的全部连接立即断开（退出登录 / 切账号 / 被踢下线）。
   * 🔴 这是网页版**唯一**的账号隔离手段：`EventSource` 不能设 `X-YFE-Account-Context`，
   *    所以服务端必须主动掐断，否则旧页面会继续收到上一个账号的 `mine.*` 事件。
   * @returns {number} 断开的连接数
   */
  function revoke(uid) {
    const target = String(uid || '')
    if (!target) return 0
    let n = 0
    for (const conn of [...conns.values()]) {
      if (conn.uid !== target) continue
      writeEvent(conn.res, 'revoked', { reason: 'account-changed' })
      drop(conn)
      n++
    }
    return n
  }

  /** 进程退出：先广播 close 让客户端有序重连，再统一断开 */
  function close() {
    if (closed) return 0
    closed = true
    if (heartbeat) { clearInterval(heartbeat); heartbeat = null }
    if (voteTimer) { clearTimeout(voteTimer); voteTimer = null }
    votePending.clear()
    let n = 0
    for (const conn of [...conns.values()]) {
      writeEvent(conn.res, 'close', { reason: 'server-shutdown', retryAfter: 5 })
      drop(conn)
      n++
    }
    return n
  }

  /** 运维/自检视图：只给数量，不给 IP 与 uid 明细 */
  function stats() {
    return { total: conns.size, ips: ipCount.size, pendingVotes: votePending.size, enabled, maxConnections: cfg.maxConnections }
  }

  return { subscribe, unsubscribe, publishPost, unpublish, emitComment, emitVote, flushVotes, revoke, close, stats, config: { ...cfg }, enabled }
}
