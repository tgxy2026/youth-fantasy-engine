// ============ 投稿广场 · 管理端路由（从 communityApi 拆出）============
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
import {
  trimVersions, postPubliclyVisible, versionOf, sortCollectionRows, visitorKeyOf,
  makeCollectionResolver, publicPost, publicComment, myPost, staled,
  isAdminRole, isSuperAdmin, ANON_LABEL, NICK_FALLBACK,
} from './communityViews.mjs'

const sendJSON = (...args) => { sendJSONRaw(...args); return true }

function allComments(store) {
  const out = []
  for (const p of store.listPosts()) out.push(...store.listCommentsOf(p.id))
  return out
}
function countPendingComments(store) {
  return allComments(store).filter((c) => c.status === COMMENT_STATUS.PENDING).length
}

export async function handleCommunityAdmin(env, ctx) {
  const { store, audit, versionOf, isAdminRole, isSuperAdmin, excerptOf, hub } = env
  const { req, res, qs } = ctx
  const path = ctx.path
  const user = ctx.user || null
  const method = String(req.method || 'GET').toUpperCase()
    if (method !== 'GET' && typeof store.isLocked === 'function' && store.isLocked()) {
      return sendJSON(res, 503, { ok: false, code: 'BACKUP_IN_PROGRESS', error: '社区备份/恢复进行中，请稍后再试' })
    }

    if (path === '/api/community/admin/overview' && method === 'GET') {
const posts = store.listPosts()
      const pendingPosts = posts.filter((p) => p.status === POST_STATUS.PENDING).length
      const openRecords = store.listReports().filter((r) => r.status === 'open' || r.status === 'claimed')
      return sendJSON(res, 200, {
        ok: true,
        counts: store.counts(),
        queue: {
          posts: pendingPosts,
          comments: countPendingComments(store),
          reports: openRecords.filter((r) => (r.kind || 'report') === 'report').length,
          appeals: openRecords.filter((r) => r.kind === 'appeal').length,
        },
        state: store.getState(),
      })
    }

    if (path === '/api/community/admin/queue' && method === 'GET') {
      const type = String(qs.get('type') || 'post')
      const cursor = decodeCursor(qs.get('cursor') || '')
      const size = clampPageSize(qs.get('limit'))
      if (type === 'comment') {
        const rows = allComments(store)
          .filter((c) => c.status === COMMENT_STATUS.PENDING)
          .map((c) => ({ id: c.id, ts: c.createdAt, c }))
          .sort((a, b) => (a.ts - b.ts) || (a.id < b.id ? -1 : 1))
        const page = pageRows(rows, { cursor, limit: size })
        return sendJSON(res, 200, {
          ok: true,
          items: page.items.map(({ c }) => ({
            id: c.id, postId: c.postId, body: c.body, createdAt: c.createdAt,
            screening: c.screening ? { level: c.screening.level, reasons: c.screening.reasons } : null,
            claimedBy: c.claimedBy || '', claimedAt: c.claimedAt || 0,
          })),
          nextCursor: page.nextCursor,
        })
      }
if (type === 'report' || type === 'appeal') {
        const wantAppeal = type === 'appeal'
        const rows = store.listReports()
          .filter((r) => (r.status === 'open' || r.status === 'claimed')
            && ((r.kind || 'report') === 'appeal') === wantAppeal)
          .map((r) => ({ id: r.id, ts: r.createdAt, r }))
          .sort((a, b) => (a.ts - b.ts) || (a.id < b.id ? -1 : 1))
        const page = pageRows(rows, { cursor, limit: size })
        return sendJSON(res, 200, {
          ok: true,
          items: page.items.map(({ r }) => ({
            id: r.id, kind: r.kind || 'report', targetType: r.targetType, targetId: r.targetId,
            versionId: r.versionId || '', reason: r.reason,
            detail: r.detail || '', createdAt: r.createdAt, status: r.status,
            claimedBy: r.claimedBy || '', claimedAt: r.claimedAt || 0,
          })),
          nextCursor: page.nextCursor,
        })
      }
      const rows = store.listPosts()
        .filter((p) => p.status === POST_STATUS.PENDING && p.pendingVersionId)
        .map((p) => ({ id: p.id, ts: p.updatedAt, p }))
        .sort((a, b) => (a.ts - b.ts) || (a.id < b.id ? -1 : 1))
      const page = pageRows(rows, { cursor, limit: size })
      return sendJSON(res, 200, {
        ok: true,
        items: page.items.map(({ p }) => {
          const v = versionOf(p, p.pendingVersionId)
          return {
            id: p.id,
            versionId: p.pendingVersionId,
            title: v?.title || '',
            excerpt: excerptOf(v?.body || '', 240),
            tags: v?.tags || [],
            createdAt: v?.createdAt || p.updatedAt,
            screening: p.screening ? { level: p.screening.level, reasons: p.screening.reasons } : null,
            advice: p.advice && p.advice.versionId === p.pendingVersionId ? p.advice : null,
            claimedBy: p.claimedBy || '', claimedAt: p.claimedAt || 0,
          }
        }),
        nextCursor: page.nextCursor,
      })
    }

    if (path === '/api/community/admin/item' && method === 'GET') {
      const type = String(qs.get('type') || 'post')
      const id = String(qs.get('id') || '')
      if (type === 'comment') {
        const c = store.getComment(id)
        if (!c) return sendJSON(res, 404, { ok: false, code: 'NOT_FOUND', error: '评论不存在' })
        const post = store.getPost(c.postId)
        return sendJSON(res, 200, {
          ok: true,
          item: {
            id: c.id, postId: c.postId, body: c.body, status: c.status, createdAt: c.createdAt,
            screening: c.screening || null,
            postTitle: versionOf(post, post?.publishedVersionId || post?.pendingVersionId)?.title || '',
          },
        })
      }
      const p = store.getPost(id)
      if (!p) return sendJSON(res, 404, { ok: false, code: 'NOT_FOUND', error: '投稿不存在' })
      const v = versionOf(p, p.pendingVersionId || p.publishedVersionId)
      return sendJSON(res, 200, {
        ok: true,
        item: {
          id: p.id, status: p.status,
          versionId: p.pendingVersionId || p.publishedVersionId,
          title: v?.title || '', body: v?.body || '', tags: v?.tags || [],
          createdAt: v?.createdAt || p.createdAt,
          screening: p.screening || null,
          advice: p.advice && p.advice.versionId === (p.pendingVersionId || p.publishedVersionId) ? p.advice : null,
          versions: (p.versions || []).map((x) => ({ vid: x.vid, title: x.title, createdAt: x.createdAt })),
        },
      })
    }

    if (path === '/api/community/admin/claim' && method === 'POST') {
      const body = await readJSONBody(req, 8 * 1024).catch(() => null)
      const type = body?.type === 'comment' ? 'comment' : body?.type === 'report' ? 'report' : 'post'
      const ids = Array.isArray(body?.ids) ? body.ids.slice(0, 20).map(String) : []
      if (!ids.length) return sendJSON(res, 400, { ok: false, code: 'BAD_REQUEST', error: '缺少领取对象' })
      const now = Date.now()
      const changed = []
      for (const id of ids) {
        if (type === 'comment') {
          const c = store.getComment(id)
          if (c && c.status === COMMENT_STATUS.PENDING) { c.claimedBy = user.id; c.claimedAt = now; store.putComment(c); changed.push(id) }
        } else if (type === 'report') {
          const r = store.getReport(id)
          if (r && r.status === 'open') { r.status = 'claimed'; r.claimedBy = user.id; r.claimedAt = now; store.putReport(r); changed.push(id) }
        } else {
          const p = store.getPost(id)
          if (p && p.status === POST_STATUS.PENDING) { p.claimedBy = user.id; p.claimedAt = now; store.putPost(p); changed.push(id) }
        }
      }
      audit(user, 'queue.claim', { type, id: changed.join(',') }, `领取 ${changed.length} 项`)
      return sendJSON(res, 200, { ok: true, claimed: changed })
    }

    if (path === '/api/community/admin/advice' && method === 'POST') {
      // 🔴 本地 AI 的建议只登记，不改变任何状态；管理员刷新队列时才看得到
      const body = await readJSONBody(req, 16 * 1024).catch(() => null)
      const targetType = body?.targetType === 'comment' ? 'comment' : 'post'
      const id = String(body?.id || '')
      const versionId = String(body?.versionId || '')
      const suggestion = ['approve', 'review', 'reject'].includes(body?.suggestion) ? body.suggestion : 'review'
      const reasons = Array.isArray(body?.reasons) ? body.reasons.slice(0, 10).map((r) => String(r).slice(0, 200)) : []
      if (!id) return sendJSON(res, 400, { ok: false, code: 'BAD_REQUEST', error: '缺少对象' })
      const advice = {
        suggestion, reasons, versionId, at: Date.now(),
        model: String(body?.model || '').slice(0, 80),
        // 管理员需要看到「建议是在哪个端点上生成的」，用来确认没有把待审正文发到公网
        endpoint: String(body?.endpoint || '').slice(0, 120),
        coverage: {
          truncated: body?.coverage?.truncated === true,
          shown: Math.max(0, Number(body?.coverage?.shown) || 0),
          total: Math.max(0, Number(body?.coverage?.total) || 0),
        },
      }
      if (targetType === 'post') {
        const p = store.getPost(id)
        if (!p) return sendJSON(res, 404, { ok: false, code: 'NOT_FOUND', error: '投稿不存在' })
        if (p.pendingVersionId !== versionId) return sendJSON(res, 409, { ok: false, code: 'STALE_VERSION', error: '内容已更新' })
        p.advice = advice
        store.putPost(p)
      } else {
        const c = store.getComment(id)
        if (!c) return sendJSON(res, 404, { ok: false, code: 'NOT_FOUND', error: '评论不存在' })
        c.advice = advice
        store.putComment(c)
      }
      return sendJSON(res, 200, { ok: true })
    }

    if (path === '/api/community/admin/decision' && method === 'POST') {
      const body = await readJSONBody(req, 16 * 1024).catch(() => null)
      if (!body) return sendJSON(res, 400, { ok: false, code: 'BAD_REQUEST', error: '请求格式错误' })
      const targetType = body.targetType === 'comment' ? 'comment' : 'post'
      const id = String(body.id || '')
      const action = String(body.action || '')
      const versionId = String(body.versionId || '')
      const reason = String(body.reason || '').slice(0, 400)

      if (targetType === 'comment') {
        const c = store.getComment(id)
        if (!c) return sendJSON(res, 404, { ok: false, code: 'NOT_FOUND', error: '评论不存在' })
        if (c.status !== COMMENT_STATUS.PENDING) return sendJSON(res, 409, { ok: false, code: 'NOT_PENDING', error: '该评论已处理' })
        if (action === 'approve') {
          c.status = COMMENT_STATUS.VISIBLE
          const post = store.getPost(c.postId)
          if (post) {
            post.counts = { ...(post.counts || {}), comments: (post.counts?.comments || 0) + 1 }
            store.putPost(post)
          }
          /**
           * 3.9.1 · 评论「可见」的**第二个**入口：审核通过。
           * 🔴 与「创建即低风险直发」那个入口（communityPostRoutes）必须同时埋点，
           *    漏一处就会表现为"评论真的发出去了，但作者角标一直不动"。
           * 只发给该稿件作者本人的连接，载荷不含评论正文与评论者身份。
           */
          hub?.emitComment({ postId: c.postId, ownerUid: post?.uid, commentId: c.id, at: Date.now() })
        } else if (action === 'reject' || action === 'remove') {
          c.status = COMMENT_STATUS.REJECTED
        } else {
          return sendJSON(res, 400, { ok: false, code: 'BAD_ACTION', error: '不支持的处理动作' })
        }
        c.decidedBy = user.id
        c.decidedAt = Date.now()
        c.decisionReason = reason
        store.putComment(c)
        audit(user, `comment.${action}`, { type: 'comment', id }, reason)
        return sendJSON(res, 200, { ok: true, status: c.status })
      }

      const post = store.getPost(id)
      const check = validateDecision(post, versionId, action)
      if (!check.ok) return sendJSON(res, check.code === 'NOT_FOUND' ? 404 : 409, { ok: false, code: check.code, error: check.error })

      const now = Date.now()
      post.lastDecision = { versionId, action, reason, by: user.id, at: now }
      /**
       * 🔴 3.9.1 · 「新投稿」只认**首次发布**：`publishedVersionId` 原本为空才是新稿。
       *    编辑已发布稿件会生成新版本待审，审核通过只是替换公开内容 —— 那不是新投稿，
       *    不能给全站推送、也不能让计数 +1（否则改几次就多几条"新"提醒）。
       */
      const firstPublish = action === 'approve' && !post.publishedVersionId
if (action === 'approve') {
        post.publishedVersionId = versionId
        post.pendingVersionId = ''
        post.status = POST_STATUS.PUBLISHED
        // 审核通过 = 恢复公开：清掉撤回/下架留下的可见性标记
        post.withdrawnAt = 0
        post.removedAt = 0
      } else if (action === 'reject') {
        post.pendingVersionId = ''
        // 已有发布版本时：旧版本继续展示（默认策略），不因一次修改被拒而整体下线
        post.status = post.publishedVersionId ? POST_STATUS.PUBLISHED : POST_STATUS.REJECTED
      } else if (action === 'request_changes') {
        post.pendingVersionId = ''
        post.status = post.publishedVersionId ? POST_STATUS.PUBLISHED : POST_STATUS.CHANGES_REQUESTED
      } else if (action === 'remove') {
        post.status = POST_STATUS.REMOVED
        post.removedAt = now
      } else if (action === 'restore') {
        post.status = POST_STATUS.PUBLISHED
        post.removedAt = 0
      }
      post.updatedAt = now
      store.putPost(post)
      /**
       * 3.9.1 · 事件埋点。三条口径：
       *   · 首次发布 → 计数 +1（`store.markPublished`，单调不减）并按广场开关决定是否推送；
       *     广场关闭期间**不推**事件（前端新稿角标本就隐藏），但计数照常增长，
       *     重新开放后客户端一次 `/updates` 就能对平。
       *   · 下架（remove）→ 只告诉现有连接"这篇没了"，计数不回退（曾发布就是曾发布）。
       *   · 其余动作（reject / request_changes / restore）不改变"曾发布"事实，不发事件。
       */
      if (firstPublish) {
        const v = versionOf(post, versionId)
        store.markPublished(Number(v?.createdAt) || now)
        if (store.getState().squareOpen) {
          hub?.publishPost({ id: post.id, title: v?.title || '', tags: v?.tags || [], at: now })
        }
      } else if (action === 'remove') {
        hub?.unpublish({ id: post.id, reason: 'takedown' })
      }
      audit(user, `post.${action}`, { type: 'post', id, versionId }, reason)
      return sendJSON(res, 200, { ok: true, status: post.status })
    }

    if (path === '/api/community/admin/report' && method === 'POST') {
      const body = await readJSONBody(req, 8 * 1024).catch(() => null)
      const id = String(body?.id || '')
      const outcome = String(body?.outcome || '').slice(0, 40)
      const action = String(body?.action || 'none')
const r = store.getReport(id)
      if (!r) return sendJSON(res, 404, { ok: false, code: 'NOT_FOUND', error: '记录不存在' })
      if (r.status === 'closed') return sendJSON(res, 200, { ok: true, changed: false })
      r.status = 'closed'
      r.outcome = outcome || action
      r.closedBy = user.id
      r.closedAt = Date.now()
      store.putReport(r)
      /**
       * 申诉复核通过（`reopen`）：把**申诉指向的那个版本**重新放回待审队列。
       * 🔴 不直接发布：申诉只推翻「上次处理」，不替代审核本身；管理员还要按正常流程看内容再决定。
       * 🔴 版本必须仍存在（作者可能已删除/撤回），否则只关闭申诉并说明。
       */
      if (action === 'reopen' && r.kind === 'appeal') {
        const p = store.getPost(r.targetId)
        const versionId = String(r.versionId || '')
        if (p && versionId && versionOf(p, versionId)) {
          p.status = POST_STATUS.PENDING
          p.pendingVersionId = versionId
          p.updatedAt = Date.now()
          store.putPost(p)
          audit(user, 'appeal.reopen', { type: 'post', id: p.id, versionId }, '申诉复核通过，重新进入待审')
        }
      }
      // 可选：举报成立 → 直接下架/删除对应内容
      if (action === 'takedown') {
        if (r.targetType === 'post') {
const p = store.getPost(r.targetId)
          if (p && p.publishedVersionId) {
            p.status = POST_STATUS.REMOVED
            // 🔴 只改状态不够：申诉重开或作者再提交会把状态改回 pending，
            //    必须留 `removedAt` 才能在 `postPubliclyVisible` 里继续压住旧版本。
            p.removedAt = Date.now()
            p.updatedAt = Date.now()
            store.putPost(p)
            // 3.9.1：下架也要让打开的广场窗口知道"这篇没了"（不发则要等下一次 /updates 才对平）
            hub?.unpublish({ id: p.id, reason: 'takedown' })
            audit(user, 'post.remove', { type: 'post', id: p.id, versionId: p.publishedVersionId }, '举报成立下架')
          }
        } else {
          const c = store.getComment(r.targetId)
          if (c && c.status === COMMENT_STATUS.VISIBLE) {
            c.status = COMMENT_STATUS.REMOVED
            c.removedAt = Date.now()
            c.removedBy = user.role
            store.putComment(c)
            const post = store.getPost(c.postId)
            if (post) { post.counts = { ...(post.counts || {}), comments: Math.max(0, (post.counts?.comments || 0) - 1) }; store.putPost(post) }
            audit(user, 'comment.remove', { type: 'comment', id: c.id }, '举报成立下架')
          }
        }
      }
      audit(user, 'report.close', { type: 'report', id }, r.outcome)
      return sendJSON(res, 200, { ok: true, changed: true })
    }

    if (path === '/api/community/admin/switch' && method === 'POST') {
      if (!isSuperAdmin(user)) return sendJSON(res, 403, { ok: false, code: 'FORBIDDEN', error: '需要管理员权限' })
      const body = await readJSONBody(req, 4 * 1024).catch(() => null)
      if (!body) return sendJSON(res, 400, { ok: false, code: 'BAD_REQUEST', error: '请求格式错误' })
      const patch = {}
      for (const k of ['squareOpen', 'postsOpen', 'commentsOpen']) {
        if (body[k] !== undefined) patch[k] = !!body[k]
      }
      if (!Object.keys(patch).length) return sendJSON(res, 400, { ok: false, code: 'BAD_REQUEST', error: '没有要修改的开关' })
      const next = store.setState(patch)
      audit(user, 'switch.update', { type: 'state', id: 'global' }, JSON.stringify(patch))
      return sendJSON(res, 200, { ok: true, state: next })
    }

    if (path === '/api/community/admin/audit' && method === 'GET') {
      return sendJSON(res, 200, { ok: true, items: store.listAudit(Number(qs.get('limit')) || 50) })
    }

  return sendJSON(res, 404, { ok: false, code: 'NOT_FOUND', error: '接口不存在' })
}
