// ============ 投稿广场 · 投稿 / 评论 / 举报 / 申诉路由（从 communityApi 拆出）============
import {
  COMMUNITY_LIMITS, COMMUNITY_TAGS,
  POST_STATUS, COMMENT_STATUS,
  charCount, isBlank, validatePostInput, validateCommentInput, validateNickname,
  validateCollectionInput,
  normalizeDisplayMode, screenContent, commentAutoVisible,
  decodeCursor, clampPageSize, pageRows,
  validateDecision, periodRange, todayKeyCn,
  aggregateRank, applyRankReport,
} from './communityRules.mjs'
import { sendJSON as sendJSONRaw, readJSONBody } from './http.mjs'
import { COMMUNITY_CAPACITY as CAP } from './communityStore.mjs'
import { anonymousWeekKey, anonymousRankWeeks } from './communityAnon.mjs'
import {
  trimVersions, postPubliclyVisible, versionOf, sortCollectionRows, visitorKeyOf,
  makeCollectionResolver, publicPost, publicComment, myPost, staled,
  isAdminRole, isSuperAdmin, ANON_LABEL, NICK_FALLBACK,
} from './communityViews.mjs'

/** 分发哨兵：已写响应即返回 true，入口据此停止后续匹配（sendJSON 本身返回 undefined） */
const sendJSON = (...args) => { sendJSONRaw(...args); return true }

export async function handleCommunityPostRoutes(env, ctx) {
  const {
    store, limit, audit, countTodayPosts, countTodayComments,
    ensureNickname, profileView, trimVersions, postPubliclyVisible, versionOf,
    sortCollectionRows, visitorKeyOf, makeCollectionResolver, publicPost,
    publicComment, myPost, staled, isAdminRole, isSuperAdmin, excerptOf, displayNameOf,
    hub,
  } = env
  const { req, res, qs } = ctx
  const path = ctx.path
  const method = String(req.method || 'GET').toUpperCase()
  const user = ctx.user || null
  const state = store.getState()

    const postMatch = /^\/api\/community\/posts\/([^/]+)(\/comments|\/vote|\/submit|\/withdraw|\/display)?$/.exec(path)
    if (postMatch) {
      const postId = decodeURIComponent(postMatch[1])
      const sub = postMatch[2] || ''
      let post = store.getPost(postId)

      if (!sub && method === 'GET') {
        if (!post || (!postPubliclyVisible(post) && !(user && (user.id === post.uid || isAdminRole(user))))) {
          return sendJSON(res, 404, { ok: false, code: 'NOT_FOUND', error: '投稿不存在或已不可见' })
        }
        if (!postPubliclyVisible(post)) {
          // 🔴 未公开的内容不在「读者路径」返回正文：作者看自己的走 `/my/posts`，
          //    管理员看全文走 `/admin/item`（那里另有权限与审计）。
          //    旧链接只告诉「暂时不可见」，不暴露作者或审核原因。
          const latest = post.versions?.[post.versions.length - 1]
          return sendJSON(res, 200, {
            ok: true, unavailable: true, id: post.id, status: post.status,
            title: user && user.id === post.uid ? (latest?.title || '') : '', updatedAt: post.updatedAt,
          })
        }
        /**
         * 浏览量（3.6.2）：**只有读到详情才算一次**，列表曝光不算。
         * 计数失败/被去重都不影响返回 —— recordView 内部吞掉异常，绝不让阅读报错。
         */
        store.recordView(post.id, user ? { uid: user.id } : { visitorKey: visitorKeyOf(req) })
        return sendJSON(res, 200, {
          ok: true,
          post: publicPost(store, post, { viewer: user, detail: true, resolveCollection: makeCollectionResolver(store) }),
        })
      }

      if (sub === '/comments') {
        if (method === 'GET') {
          if (!post || !postPubliclyVisible(post)) {
            return sendJSON(res, 404, { ok: false, code: 'NOT_FOUND', error: '投稿不存在或已不可见' })
          }
          const cursor = decodeCursor(qs.get('cursor') || '')
          const size = clampPageSize(qs.get('limit'))
          const rows = store.listCommentsOf(post.id)
            .filter((c) => c.status === COMMENT_STATUS.VISIBLE)
            .map((c) => ({ id: c.id, ts: c.createdAt, c }))
            .sort((a, b) => (b.ts - a.ts) || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0))
          const page = pageRows(rows, { cursor, limit: size })
          const total = rows.length
          // 🔴 3.5.2 · 计数漂移自愈：以公开可见评论为权威口径，只在真的不一致时写回
          if ((post.counts?.comments || 0) !== total) {
            post.counts = { ...(post.counts || {}), comments: total }
            store.putPost(post)
          }
          /**
           * 🔴 3.5.2 · 总数必须由服务端给：前端只加载第一页时，页长度不能当总数。
           *    口径 = 当前公开可见评论（pending / rejected / removed 不计）。
           *    `total` 是新增字段，旧客户端忽略它即可，不改变既有字段语义。
           */
          return sendJSON(res, 200, {
            ok: true,
            items: page.items.map((it) => publicComment(store, it.c, { viewer: user, post })),
            nextCursor: page.nextCursor,
            total,
          })
        }

        if (method === 'POST') {
          if (!user) return sendJSON(res, 401, { ok: false, ...staled(ctx.authReason) })
          if (!state.squareOpen || !state.commentsOpen) {
            return sendJSON(res, 503, { ok: false, code: 'COMMENTS_CLOSED', error: '评论暂时关闭，请稍后再试' })
          }
          if (!post || !postPubliclyVisible(post)) {
            return sendJSON(res, 404, { ok: false, code: 'NOT_FOUND', error: '投稿不存在或已不可见' })
          }
          /**
           * 🔴 3.5.2 · 先解析并校验正文，再查令牌去重，最后才计入限流：
           *    - 重试必须复用同一令牌；内容一致直接返回已确认结果，不消耗配额、不被 429 误判；
           *    - 同一令牌却换了内容时返回 409，**绝不静默返回旧评论**（否则用户以为新内容发出去了）；
           *    - 去重查询已先验证登录、帖子存在且公开可见，不会借令牌泄漏他人记录。
           */
          const targetId = post.id
          const body = await readJSONBody(req, 16 * 1024).catch(() => null)
          if (!body) return sendJSON(res, 400, { ok: false, code: 'BAD_REQUEST', error: '请求格式错误' })
          // 🔴 等待正文期间帖子可能被撤回/下架/删除：写前重新确认目标
          post = store.getPost(targetId)
          if (!post || !postPubliclyVisible(post)) {
            return sendJSON(res, 404, { ok: false, code: 'NOT_FOUND', error: '投稿不存在或已不可见' })
          }
          const v = validateCommentInput(body)
          if (!v.ok) return sendJSON(res, 400, { ok: false, code: v.code, error: v.error })
          const token = String(body.clientToken || '').slice(0, 64)
          const display = normalizeDisplayMode(body.display, 'anonymous')
          const totalVisible = () => store.listCommentsOf(post.id).filter((c) => c.status === COMMENT_STATUS.VISIBLE).length
          if (token) {
            const dup = store.listCommentsOf(post.id).find((c) => c.uid === user.id && c.clientToken === token)
            if (dup) {
              if (dup.body !== v.value.body || (dup.display || 'anonymous') !== display) {
                return sendJSON(res, 409, {
                  ok: false, code: 'TOKEN_CONFLICT',
                  error: '这次提交与此前未确认的内容不一致；请刷新后确认原评论是否已发表。',
                })
              }
              return sendJSON(res, 200, {
                ok: true, duplicate: true,
                comment: { ...publicComment(store, dup, { viewer: user, post }), status: dup.status },
                total: totalVisible(),
              })
            }
          }
          const rl = limit(`c:comment:${user.id}`, COMMUNITY_LIMITS.commentDailyMax, 24 * 3600 * 1000)
          if (!rl.ok) return sendJSON(res, 429, { ok: false, code: 'RATE_LIMITED', error: `今天评论太频繁，请 ${rl.retryAfter} 秒后再试` })
          if (countTodayComments(user.id) >= COMMUNITY_LIMITS.commentDailyMax) {
            return sendJSON(res, 429, { ok: false, code: 'RATE_LIMITED', error: '今天的评论已达上限' })
          }
          if (store.counts().comments >= CAP.maxComments) {
            return sendJSON(res, 503, { ok: false, code: 'CAPACITY_FULL', error: '评论容量已满，请稍后再试' })
          }
          const screening = screenContent(v.value.body, 'comment')
          const visible = commentAutoVisible(screening)
          const now = Date.now()
          if (store.anonymousEnabled()) store.ensureAnonymousHandle(user.id, anonymousWeekKey(now))
          const comment = {
            id: store.newId('c'),
            postId: post.id,
            uid: user.id,
            body: v.value.body,
            display,
            status: visible ? COMMENT_STATUS.VISIBLE : COMMENT_STATUS.PENDING,
            screening,
            clientToken: token,
            createdAt: now,
          }
          store.putComment(comment)
          if (visible) {
            post.counts = { ...(post.counts || {}), comments: (post.counts?.comments || 0) + 1 }
            store.putPost(post)
            /**
             * 3.9.1 · 评论「可见」的**第一个**入口：创建即低风险直发。
             * 另一个入口是管理员审核通过（communityAdminRoutes），两处必须都发 ——
             * 只埋一处时的表现是"有些评论作者收得到提醒，有些收不到"，最难排查。
             * 只发给该稿件作者（post.uid）的连接；载荷只有 postId / 时间 / 评论 id。
             */
            hub?.emitComment({ postId: post.id, ownerUid: post.uid, commentId: comment.id, at: now })
          }
          return sendJSON(res, 200, {
            ok: true,
            comment: { ...publicComment(store, comment, { viewer: user, post }), status: comment.status },
            total: totalVisible(),
          })
        }
      }

      if (sub === '/display' && method === 'POST') {
        if (!user) return sendJSON(res, 401, { ok: false, ...staled(ctx.authReason) })
        if (!post) return sendJSON(res, 404, { ok: false, code: 'NOT_FOUND', error: '投稿不存在' })
        if (post.uid !== user.id) return sendJSON(res, 403, { ok: false, code: 'FORBIDDEN', error: '无权修改该投稿的展示方式' })
        if (post.status === POST_STATUS.REMOVED || post.status === POST_STATUS.WITHDRAWN) {
          return sendJSON(res, 409, { ok: false, code: 'NOT_EDITABLE', error: '该投稿已不可修改' })
        }
        const targetId = post.id
        const body = await readJSONBody(req, 4 * 1024).catch(() => null)
        if (!body) return sendJSON(res, 400, { ok: false, code: 'BAD_REQUEST', error: '请求格式错误' })
        post = store.getPost(targetId)
        if (!post) return sendJSON(res, 404, { ok: false, code: 'NOT_FOUND', error: '投稿不存在' })
        if (post.uid !== user.id) return sendJSON(res, 403, { ok: false, code: 'FORBIDDEN', error: '无权修改该投稿的展示方式' })
        if (post.status === POST_STATUS.REMOVED || post.status === POST_STATUS.WITHDRAWN) {
          return sendJSON(res, 409, { ok: false, code: 'NOT_EDITABLE', error: '该投稿已不可修改' })
        }
        const display = normalizeDisplayMode(body.display, post.display || 'anonymous')
        /**
         * 已发布内容改为匿名：**立即更新展示**，不需要重新审核（只换展示方式，不改正文）。
         * 🔴 不能承诺「消除先前关联」：缓存、他人截图与已读记录不归我们控制，文案必须说明。
         */
        post.display = display
        post.updatedAt = Date.now()
        store.putPost(post)
        audit(user, 'post.display', { type: 'post', id: post.id }, display)
        return sendJSON(res, 200, { ok: true, display, note: '展示方式已更新；新打开页面会生效，已经被他人看到或保存的内容无法收回。' })
      }

      if (sub === '/vote' && method === 'POST') {
        if (!user) return sendJSON(res, 401, { ok: false, ...staled(ctx.authReason) })
        if (!state.squareOpen) return sendJSON(res, 503, { ok: false, code: 'SQUARE_CLOSED', error: '广场暂时关闭' })
        if (!post || !postPubliclyVisible(post)) {
          return sendJSON(res, 404, { ok: false, code: 'NOT_FOUND', error: '投稿不存在或已不可见' })
        }
        if (post.uid === user.id) {
          return sendJSON(res, 400, { ok: false, code: 'SELF_VOTE', error: '不能给自己的投稿投票' })
        }
        const rl = limit(`c:vote:${user.id}`, 120, 3600 * 1000)
        if (!rl.ok) return sendJSON(res, 429, { ok: false, code: 'RATE_LIMITED', error: '操作太频繁' })
        const targetId = post.id
        const body = await readJSONBody(req, 4 * 1024).catch(() => null)
        post = store.getPost(targetId)
        if (!post || !postPubliclyVisible(post)) {
          return sendJSON(res, 404, { ok: false, code: 'NOT_FOUND', error: '投稿不存在或已不可见' })
        }
        if (post.uid === user.id) {
          return sendJSON(res, 400, { ok: false, code: 'SELF_VOTE', error: '不能给自己的投稿投票' })
        }
        const raw = Number(body?.value)
        const value = raw === 1 ? 1 : raw === -1 ? -1 : raw === 0 ? 0 : NaN
        if (!Number.isFinite(value)) return sendJSON(res, 400, { ok: false, code: 'BAD_VALUE', error: '无效的投票值' })
        // 同一账号同一投稿只有一条记录：切换与取消都是覆盖，服务端重算汇总
        store.setVote(post.id, user.id, value)
        const counts = store.recountVotes(post.id)
        post.counts = { ...(post.counts || {}), up: counts.up, down: counts.down }
        store.putPost(post)
        // 3.9.1：投票事件按 (作者, 稿件) 500ms 合并后下发，连点刷屏不会把作者的角标打爆
        hub?.emitVote({ postId: post.id, ownerUid: post.uid, up: counts.up, down: counts.down })
        return sendJSON(res, 200, { ok: true, counts: post.counts, myVote: value })
      }
    }

    // 评论删除（自己的，或管理员）
    const commentDel = /^\/api\/community\/comments\/([^/]+)$/.exec(path)
    if (commentDel && method === 'DELETE') {
      if (!user) return sendJSON(res, 401, { ok: false, ...staled(ctx.authReason) })
      const c = store.getComment(decodeURIComponent(commentDel[1]))
      if (!c) return sendJSON(res, 404, { ok: false, code: 'NOT_FOUND', error: '评论不存在' })
      const own = c.uid === user.id
      if (!own && !isAdminRole(user)) return sendJSON(res, 403, { ok: false, code: 'FORBIDDEN', error: '无权删除该评论' })
      if (c.status === COMMENT_STATUS.REMOVED) return sendJSON(res, 200, { ok: true, changed: false })
      const wasVisible = c.status === COMMENT_STATUS.VISIBLE
      c.status = COMMENT_STATUS.REMOVED
      c.removedAt = Date.now()
      c.removedBy = own ? 'author' : user.role
      store.putComment(c)
      const post = store.getPost(c.postId)
      if (post && wasVisible) {
        post.counts = { ...(post.counts || {}), comments: Math.max(0, (post.counts?.comments || 0) - 1) }
        store.putPost(post)
      }
      if (!own) audit(user, 'comment.remove', { type: 'comment', id: c.id }, '管理员删除评论')
      return sendJSON(res, 200, { ok: true, changed: true })
    }

// 申诉（3.5.0）：作者对「未通过 / 需修改 / 被下架」提出复核请求。
    // 🔴 与举报共用同一张表（`reports.json`）但 `kind='appeal'` 分开统计与展示；
    //    申诉记录绑定**当时被审的版本**，管理员复核时看到的就是作者当初提交的那一版。
    if (path === '/api/community/appeals' && method === 'POST') {
      if (!user) return sendJSON(res, 401, { ok: false, ...staled(ctx.authReason) })
      const rl = limit(`c:appeal:${user.id}`, 10, 24 * 3600 * 1000)
      if (!rl.ok) return sendJSON(res, 429, { ok: false, code: 'RATE_LIMITED', error: '今天提交的申诉太多了' })
      const body = await readJSONBody(req, 8 * 1024).catch(() => null)
      if (!body) return sendJSON(res, 400, { ok: false, code: 'BAD_REQUEST', error: '请求格式错误' })
      const post = store.getPost(String(body.postId || ''))
      if (!post) return sendJSON(res, 404, { ok: false, code: 'NOT_FOUND', error: '投稿不存在' })
      if (post.uid !== user.id) return sendJSON(res, 403, { ok: false, code: 'FORBIDDEN', error: '只能为自己的投稿申诉' })
      const open = store.findOpenReport(user.id, 'post', post.id, 'appeal')
      if (open) return sendJSON(res, 200, { ok: true, duplicate: true, id: open.id, status: open.status })
      const versionId = String(body.versionId || post.lastDecision?.versionId || post.pendingVersionId || post.publishedVersionId || '')
      const appeal = {
        id: store.newId('a'),
        kind: 'appeal',
        uid: user.id,
        targetType: 'post',
        targetId: post.id,
        versionId,
        reason: String(body.reason || '').slice(0, 500),
        status: 'open',
        createdAt: Date.now(),
      }
      store.putReport(appeal)
      return sendJSON(res, 200, { ok: true, id: appeal.id, status: appeal.status })
    }

    if (path === '/api/community/my/appeals' && method === 'GET') {
      if (!user) return sendJSON(res, 401, { ok: false, ...staled(ctx.authReason) })
      const items = store.listReports()
        .filter((r) => (r.kind || 'report') === 'appeal' && r.uid === user.id)
        .sort((a, b) => b.createdAt - a.createdAt)
        .slice(0, 50)
        .map((r) => ({ id: r.id, postId: r.targetId, status: r.status, createdAt: r.createdAt, outcome: r.outcome || '' }))
      return sendJSON(res, 200, { ok: true, items })
    }

    // 举报
    if (path === '/api/community/reports' && method === 'POST') {
      if (!user) return sendJSON(res, 401, { ok: false, ...staled(ctx.authReason) })
      const rl = limit(`c:report:${user.id}`, COMMUNITY_LIMITS.reportDailyMax, 24 * 3600 * 1000)
      if (!rl.ok) return sendJSON(res, 429, { ok: false, code: 'RATE_LIMITED', error: '举报过于频繁' })
      const body = await readJSONBody(req, 8 * 1024).catch(() => null)
      if (!body) return sendJSON(res, 400, { ok: false, code: 'BAD_REQUEST', error: '请求格式错误' })
      const targetType = body.targetType === 'comment' ? 'comment' : body.targetType === 'post' ? 'post' : ''
      const targetId = String(body.targetId || '')
      if (!targetType || !targetId) return sendJSON(res, 400, { ok: false, code: 'BAD_TARGET', error: '举报对象无效' })
      const target = targetType === 'post' ? store.getPost(targetId) : store.getComment(targetId)
      if (!target) return sendJSON(res, 404, { ok: false, code: 'NOT_FOUND', error: '举报对象不存在' })
      const reason = String(body.reason || '').slice(0, 40)
      const detail = String(body.detail || '').slice(0, 500)
      const open = store.findOpenReport(user.id, targetType, targetId)
      if (open) return sendJSON(res, 200, { ok: true, duplicate: true, id: open.id, status: open.status })
      if (store.counts().reports >= CAP.maxReports) {
        return sendJSON(res, 503, { ok: false, code: 'CAPACITY_FULL', error: '举报队列已满，请稍后再试' })
      }
const report = {
        id: store.newId('r'),
        kind: 'report',
        uid: user.id,
        targetType,
        targetId,
        reason,
        detail,
        status: 'open',
        createdAt: Date.now(),
      }
      store.putReport(report)
      return sendJSON(res, 200, { ok: true, id: report.id, status: report.status })
    }

    // ---------- 我的 / 投稿 ----------
    if (path === '/api/community/my/posts' && method === 'GET') {
      if (!user) return sendJSON(res, 401, { ok: false, ...staled(ctx.authReason) })
      const items = store.listPosts().filter((p) => p.uid === user.id).sort((a, b) => b.updatedAt - a.updatedAt).map((p) => myPost(store, p))
      return sendJSON(res, 200, { ok: true, items })
    }

    if (path === '/api/community/my/comments' && method === 'GET') {
      if (!user) return sendJSON(res, 401, { ok: false, ...staled(ctx.authReason) })
      const items = store.listCommentsByUid(user.id)
        .sort((a, b) => b.createdAt - a.createdAt)
        .slice(0, 200)
        .map((c) => ({
          id: c.id, postId: c.postId, body: c.body, status: c.status,
          createdAt: c.createdAt, screening: c.status === COMMENT_STATUS.PENDING ? (c.screening?.reasons || []) : [],
        }))
      return sendJSON(res, 200, { ok: true, items })
    }

    if (path === '/api/community/my/reports' && method === 'GET') {
      if (!user) return sendJSON(res, 401, { ok: false, ...staled(ctx.authReason) })
      const items = store.listReports().filter((r) => r.uid === user.id).sort((a, b) => b.createdAt - a.createdAt).slice(0, 100)
        .map((r) => ({ id: r.id, targetType: r.targetType, targetId: r.targetId, status: r.status, createdAt: r.createdAt, outcome: r.outcome || '' }))
      return sendJSON(res, 200, { ok: true, items })
    }

    if (path === '/api/community/posts' && method === 'POST') {
      if (!user) return sendJSON(res, 401, { ok: false, ...staled(ctx.authReason) })
      if (!state.squareOpen) return sendJSON(res, 503, { ok: false, code: 'SQUARE_CLOSED', error: '广场暂时关闭' })
      if (!state.postsOpen) return sendJSON(res, 503, { ok: false, code: 'POSTS_CLOSED', error: '投稿暂时关闭，你的内容仍保存在本地草稿' })
      const rl = limit(`c:post:${user.id}`, COMMUNITY_LIMITS.postDailyMax, 24 * 3600 * 1000)
      if (!rl.ok) return sendJSON(res, 429, { ok: false, code: 'RATE_LIMITED', error: `今天投稿太频繁，请 ${rl.retryAfter} 秒后再试` })
      if (countTodayPosts(user.id) >= COMMUNITY_LIMITS.postDailyMax) {
        return sendJSON(res, 429, { ok: false, code: 'RATE_LIMITED', error: '今天的投稿已达上限' })
      }
      const body = await readJSONBody(req, 64 * 1024).catch(() => null)
      if (!body) return sendJSON(res, 400, { ok: false, code: 'BAD_REQUEST', error: '请求格式错误' })
      const v = validatePostInput(body)
      if (!v.ok) return sendJSON(res, 400, { ok: false, code: v.code, error: v.error })

      const token = String(body.clientToken || '').slice(0, 64)
      const dup = store.findPostByToken(user.id, token)
      if (dup) return sendJSON(res, 200, { ok: true, duplicate: true, post: myPost(store, dup) })
      if (store.counts().posts >= CAP.maxPosts) {
        return sendJSON(res, 503, { ok: false, code: 'CAPACITY_FULL', error: '投稿容量已满，请稍后再试' })
      }
      const now = Date.now()
      if (store.anonymousEnabled()) store.ensureAnonymousHandle(user.id, anonymousWeekKey(now))
      const draft = body.draft === true
      const vid = store.newId('v')
      const post = {
        id: store.newId('p'),
        uid: user.id,
        status: draft ? POST_STATUS.DRAFT : POST_STATUS.PENDING,
        display: normalizeDisplayMode(body.display, 'anonymous'),
        createdAt: now,
        updatedAt: now,
        versions: [{ vid, title: v.value.title, body: v.value.body, tags: v.value.tags, createdAt: now }],
        pendingVersionId: draft ? '' : vid,
        publishedVersionId: '',
        screening: screenContent(v.value.body, 'post'),
        clientToken: token,
        counts: { up: 0, down: 0, comments: 0 },
        /** 浏览量从 0 起；老帖没有这个字段时由 publicPost 兜底，不写迁移 */
        views: 0,
      }
      store.putPost(post)
      /**
       * 顺手挂进合集（3.6.2）。🔴 不合法就**忽略**而不报错：合集可能刚被作者删掉，
       * 而草稿/正文本身没有理由因此存不下来；忽略后作者在「我的投稿」里仍能重新挂。
       */
      const wantCol = String(body.collectionId || '')
      if (wantCol) {
        const col = store.getCollection(wantCol)
        const inCol = col ? store.listPostsOfCollection(wantCol).length : 0
        if (col && col.uid === user.id && inCol < COMMUNITY_LIMITS.postsPerCollection) {
          store.setPostCollection(post.id, wantCol, inCol)
        }
      }
      return sendJSON(res, 200, { ok: true, post: myPost(store, post) })
    }

    const submitMatch = /^\/api\/community\/posts\/([^/]+)\/submit$/.exec(path)
    if (submitMatch && method === 'POST') {
      if (!user) return sendJSON(res, 401, { ok: false, ...staled(ctx.authReason) })
      const post = store.getPost(decodeURIComponent(submitMatch[1]))
      if (!post) return sendJSON(res, 404, { ok: false, code: 'NOT_FOUND', error: '投稿不存在' })
      if (post.uid !== user.id) return sendJSON(res, 403, { ok: false, code: 'FORBIDDEN', error: '无权操作该投稿' })
      if (!state.postsOpen || !state.squareOpen) {
        return sendJSON(res, 503, { ok: false, code: 'POSTS_CLOSED', error: '投稿暂时关闭，你的内容仍保存在本地草稿' })
      }
      const latest = post.versions?.[post.versions.length - 1]
      const v = validatePostInput({ title: latest?.title, body: latest?.body, tags: latest?.tags })
      if (!v.ok) return sendJSON(res, 400, { ok: false, code: v.code, error: v.error })
      post.status = POST_STATUS.PENDING
      post.pendingVersionId = latest.vid
      post.screening = screenContent(v.value.body, 'post')
post.updatedAt = Date.now()
      // 🔴 不在这里清 withdrawnAt：作者撤回后再提交，旧版本要等审核通过才回到公开
      store.putPost(post)
      return sendJSON(res, 200, { ok: true, post: myPost(store, post) })
    }

    const editMatch = /^\/api\/community\/posts\/([^/]+)$/.exec(path)
    if (editMatch && method === 'PUT') {
      if (!user) return sendJSON(res, 401, { ok: false, ...staled(ctx.authReason) })
      let post = store.getPost(decodeURIComponent(editMatch[1]))
      if (!post) return sendJSON(res, 404, { ok: false, code: 'NOT_FOUND', error: '投稿不存在' })
      if (post.uid !== user.id) return sendJSON(res, 403, { ok: false, code: 'FORBIDDEN', error: '无权操作该投稿' })
      if (post.status === POST_STATUS.REMOVED || post.status === POST_STATUS.WITHDRAWN) {
        return sendJSON(res, 409, { ok: false, code: 'NOT_EDITABLE', error: '该投稿已不可编辑' })
      }
      if (!state.postsOpen || !state.squareOpen) {
        return sendJSON(res, 503, { ok: false, code: 'POSTS_CLOSED', error: '投稿暂时关闭，改动未提交' })
      }
      const targetId = post.id
      const body = await readJSONBody(req, 64 * 1024).catch(() => null)
      if (!body) return sendJSON(res, 400, { ok: false, code: 'BAD_REQUEST', error: '请求格式错误' })
      // 🔴 等待正文期间投稿可能被撤回/下架/删除：写前重新确认权限与状态
      post = store.getPost(targetId)
      if (!post) return sendJSON(res, 404, { ok: false, code: 'NOT_FOUND', error: '投稿不存在' })
      if (post.uid !== user.id) return sendJSON(res, 403, { ok: false, code: 'FORBIDDEN', error: '无权操作该投稿' })
      if (post.status === POST_STATUS.REMOVED || post.status === POST_STATUS.WITHDRAWN) {
        return sendJSON(res, 409, { ok: false, code: 'NOT_EDITABLE', error: '该投稿已不可编辑' })
      }
      const v = validatePostInput(body)
      if (!v.ok) return sendJSON(res, 400, { ok: false, code: v.code, error: v.error })
      const now = Date.now()
      const vid = store.newId('v')
      post.versions.push({ vid, title: v.value.title, body: v.value.body, tags: v.value.tags, createdAt: now })
      trimVersions(post)
      post.display = normalizeDisplayMode(body.display ?? post.display, post.display || 'anonymous')
      post.pendingVersionId = body.draft === true && !post.publishedVersionId ? '' : vid
      post.status = body.draft === true && !post.publishedVersionId ? POST_STATUS.DRAFT : POST_STATUS.PENDING
      post.screening = screenContent(v.value.body, 'post')
      post.updatedAt = now
      // 旧发布版本保持公开（默认策略），状态回到 pending 但 publishedVersionId 不动
      if (post.publishedVersionId) post.status = POST_STATUS.PENDING
      store.putPost(post)
      return sendJSON(res, 200, { ok: true, post: myPost(store, post) })
    }

    const withdrawMatch = /^\/api\/community\/posts\/([^/]+)\/withdraw$/.exec(path)
    if (withdrawMatch && method === 'POST') {
      if (!user) return sendJSON(res, 401, { ok: false, ...staled(ctx.authReason) })
      const post = store.getPost(decodeURIComponent(withdrawMatch[1]))
      if (!post) return sendJSON(res, 404, { ok: false, code: 'NOT_FOUND', error: '投稿不存在' })
      if (post.uid !== user.id) return sendJSON(res, 403, { ok: false, code: 'FORBIDDEN', error: '无权操作该投稿' })
      if (post.status === POST_STATUS.WITHDRAWN) return sendJSON(res, 200, { ok: true, changed: false })
      post.status = POST_STATUS.WITHDRAWN
      post.pendingVersionId = ''
      post.withdrawnAt = Date.now()
      post.updatedAt = Date.now()
      store.putPost(post)
      hub?.unpublish({ id: post.id, reason: 'withdraw' })
      audit(user, 'post.withdraw', { type: 'post', id: post.id }, '作者撤回')
      return sendJSON(res, 200, { ok: true, changed: true })
    }

    if (editMatch && method === 'DELETE') {
      if (!user) return sendJSON(res, 401, { ok: false, ...staled(ctx.authReason) })
      const post = store.getPost(decodeURIComponent(editMatch[1]))
      if (!post) return sendJSON(res, 404, { ok: false, code: 'NOT_FOUND', error: '投稿不存在' })
      if (post.uid !== user.id && !isAdminRole(user)) return sendJSON(res, 403, { ok: false, code: 'FORBIDDEN', error: '无权删除该投稿' })
      // 作者删除 = 撤回并标记；管理员删除 = 下架。两者都立即停止公开展示，保留争议记录。
      post.status = post.uid === user.id ? POST_STATUS.WITHDRAWN : POST_STATUS.REMOVED
      post.pendingVersionId = ''
      post.withdrawnAt = Date.now()
      post.updatedAt = Date.now()
      store.putPost(post)
      // 作者删除 = 撤回；管理员删除 = 下架。两者都已停止公开展示，事件按同一个口径区分原因。
      hub?.unpublish({ id: post.id, reason: post.uid === user.id ? 'withdraw' : 'takedown' })
      audit(user, 'post.delete', { type: 'post', id: post.id }, post.uid === user.id ? '作者删除' : '管理员删除')
      return sendJSON(res, 200, { ok: true, changed: true })
    }

  return undefined
}
