// ============ 投稿广场 · 公开列表 / 合集路由（从 communityApi 拆出）============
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

export async function handleCommunityRead(env, ctx) {
  const {
    store, limit, audit, countTodayPosts, countTodayComments,
    ensureNickname, profileView, trimVersions, postPubliclyVisible, versionOf,
    sortCollectionRows, visitorKeyOf, makeCollectionResolver, publicPost,
    publicComment, myPost, staled, isAdminRole, isSuperAdmin, excerptOf, displayNameOf,
  } = env
  const { req, res, qs } = ctx
  const path = ctx.path
  const method = String(req.method || 'GET').toUpperCase()
  const user = ctx.user || null
  const state = store.getState()


    // ---------- 公共读 ----------
    if (path === '/api/community/square' && method === 'GET') {
      return sendJSON(res, 200, {
        ok: true,
        open: state.squareOpen,
        postsOpen: state.postsOpen && state.squareOpen,
        commentsOpen: state.commentsOpen && state.squareOpen,
        tags: COMMUNITY_TAGS,
        limits: {
          titleMax: COMMUNITY_LIMITS.titleMax,
          bodyMax: COMMUNITY_LIMITS.bodyMax,
          commentMax: COMMUNITY_LIMITS.commentMax,
          tagMax: COMMUNITY_LIMITS.tagMax,
        },
      })
    }

    if (path === '/api/community/posts' && method === 'GET') {
      if (!state.squareOpen) {
        return sendJSON(res, 200, { ok: true, closed: true, items: [], nextCursor: '' })
      }
      const tag = String(qs.get('tag') || '')
      const cursor = decodeCursor(qs.get('cursor') || '')
      const size = clampPageSize(qs.get('limit'))
      const rows = store.listPosts()
        .filter(postPubliclyVisible)
        .map((p) => ({ post: p, ts: versionOf(p, p.publishedVersionId)?.createdAt || p.createdAt, id: p.id }))
        .filter((row) => !tag || (versionOf(row.post, row.post.publishedVersionId)?.tags || []).includes(tag))
        .sort((a, b) => (b.ts - a.ts) || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0))
      const page = pageRows(rows.map((r) => ({ id: r.id, ts: r.ts, row: r })), { cursor, limit: size })
      // 一次请求内共用一个解析器：合集排序只遍历一遍（见 makeCollectionResolver 的注释）
      const listResolver = makeCollectionResolver(store)
      return sendJSON(res, 200, {
        ok: true,
        closed: false,
        items: page.items.map((it) => publicPost(store, it.row.post, { viewer: user, resolveCollection: listResolver })),
        nextCursor: page.nextCursor,
      })
    }

    // ---------------- 合集（3.6.2） ----------------
    //
    // 🔴 合集不单独走人工审核，但标题/简介是公开文本，必须过同一套内容过滤（screenContent）。
    //    判据与投稿一致，但**去掉 BLANK / TOO_SHORT** —— 那是长度规则，长度已由 validateCollectionInput 管，
    //    在这里再拦会把「序」这种一字标题误杀。

    if (path === '/api/community/my/collections' && method === 'GET') {
      if (!user) return sendJSON(res, 401, { ok: false, ...staled(ctx.authReason) })
      const items = store.listCollectionsByUid(user.id)
        .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
        .map((c) => {
          const rows = store.listPostsOfCollection(c.id)
          return {
            id: c.id,
            title: c.title,
            intro: c.intro || '',
            orderMode: c.orderMode || 'chronological',
            createdAt: c.createdAt,
            updatedAt: c.updatedAt,
            postCount: rows.filter(postPubliclyVisible).length,
            /** 已挂进合集但还没公开的（草稿/待审）：作者需要知道"它挂上了但读者看不到" */
            draftCount: rows.filter((p) => !postPubliclyVisible(p)).length,
            // 合计浏览同样要算上未落盘增量，否则读者刚读完，合集合计仍是旧的
            totalViews: rows.reduce((s, p) => s + (Number(p.views) || 0) + store.pendingViews(p.id), 0),
          }
        })
      return sendJSON(res, 200, { ok: true, items })
    }

    if (path === '/api/community/collections' && method === 'POST') {
      if (!user) return sendJSON(res, 401, { ok: false, ...staled(ctx.authReason) })
      if (!state.squareOpen) return sendJSON(res, 503, { ok: false, code: 'SQUARE_CLOSED', error: '广场暂时关闭' })
      const body = await readJSONBody(req, 8 * 1024).catch(() => null)
      if (!body) return sendJSON(res, 400, { ok: false, code: 'BAD_REQUEST', error: '请求格式错误' })
      const v = validateCollectionInput(body)
      if (!v.ok) return sendJSON(res, 400, { ok: false, code: v.code, error: v.error })
      const hard = screenContent(`${v.value.title}\n${v.value.intro}`, 'post').reasons
        .filter((r) => r !== 'BLANK' && r !== 'TOO_SHORT')
      if (hard.length) {
        return sendJSON(res, 400, {
          ok: false, code: 'SCREENING_REJECTED',
          error: '合集名称或简介里有不适合公开展示的内容（网址 / 联系方式等），请修改后重试',
        })
      }
      if (store.countCollectionsOf(user.id) >= COMMUNITY_LIMITS.collectionsPerUser) {
        return sendJSON(res, 429, {
          ok: false, code: 'COLLECTION_QUOTA',
          error: `每人最多 ${COMMUNITY_LIMITS.collectionsPerUser} 个合集`,
        })
      }
      if (store.countCollections() >= CAP.maxCollections) {
        return sendJSON(res, 503, { ok: false, code: 'CAPACITY_FULL', error: '合集容量已满，请稍后再试' })
      }
      const now = Date.now()
      const col = {
        id: store.newId('col'),
        uid: user.id,
        title: v.value.title,
        intro: v.value.intro,
        orderMode: body.orderMode === 'manual' ? 'manual' : 'chronological',
        status: 'active',
        createdAt: now,
        updatedAt: now,
      }
      store.putCollection(col)
      return sendJSON(res, 200, { ok: true, collection: { id: col.id, title: col.title, intro: col.intro, orderMode: col.orderMode } })
    }

    const colMatch = /^\/api\/community\/collections\/([^/]+)(?:\/(posts|order)(?:\/([^/]+))?)?$/.exec(path)
    if (colMatch) {
      const colId = decodeURIComponent(colMatch[1])
      const sub = colMatch[2] || ''
      const subPostId = colMatch[3] ? decodeURIComponent(colMatch[3]) : ''
      const col = store.getCollection(colId)
      const mineCol = !!user && !!col && col.uid === user.id
      const canSee = !!col && (col.status !== 'hidden' || mineCol || isAdminRole(user))

      if (!sub && method === 'GET') {
        if (!canSee) return sendJSON(res, 404, { ok: false, code: 'NOT_FOUND', error: '合集不存在或已不可见' })
        const rows = sortCollectionRows(col, store.listPostsOfCollection(colId).filter(postPubliclyVisible))
        // 全被下架/撤回时，对外 404（作者与管理员仍能看，便于处理）
        if (rows.length === 0 && !mineCol && !isAdminRole(user)) {
          return sendJSON(res, 404, { ok: false, code: 'NOT_FOUND', error: '合集不存在或已不可见' })
        }
        const resolveCollection = makeCollectionResolver(store)
        return sendJSON(res, 200, {
          ok: true,
          collection: {
            id: col.id,
            title: col.title,
            intro: col.intro || '',
            orderMode: col.orderMode || 'chronological',
            updatedAt: col.updatedAt,
            postCount: rows.length,
            // 合计浏览同样要算上未落盘增量，否则读者刚读完，合集合计仍是旧的
            totalViews: rows.reduce((s, p) => s + (Number(p.views) || 0) + store.pendingViews(p.id), 0),
            isMine: mineCol,
            items: rows.map((p) => publicPost(store, p, { viewer: user, resolveCollection })).filter(Boolean),
            /**
             * 作者/管理员才拿得到「全部篇目」（含草稿、待审、已撤回）。
             * 🔴 为什么必须有：手动排序排的是**整个合集**，若只给可见篇目，
             *    作者就没法把一篇正在审核的稿子排到正确位置 —— 排完它一公开就会跳到末尾。
             *    这里只给标题与状态，不给正文（正文仍只走 /my/posts）。
             */
            ...(mineCol || isAdminRole(user)
              ? {
                  allItems: sortCollectionRows(col, store.listPostsOfCollection(colId)).map((p) => ({
                    id: p.id,
                    title: versionOf(p, p.publishedVersionId)?.title || p.versions?.[p.versions.length - 1]?.title || '',
                    status: p.status,
                    visible: postPubliclyVisible(p),
                  })),
                }
              : {}),
          },
        })
      }

      if (!sub && method === 'PATCH') {
        if (!user) return sendJSON(res, 401, { ok: false, ...staled(ctx.authReason) })
        if (!col) return sendJSON(res, 404, { ok: false, code: 'NOT_FOUND', error: '合集不存在' })
        if (!mineCol) return sendJSON(res, 403, { ok: false, code: 'FORBIDDEN', error: '无权修改该合集' })
        const body = await readJSONBody(req, 8 * 1024).catch(() => null)
        if (!body) return sendJSON(res, 400, { ok: false, code: 'BAD_REQUEST', error: '请求格式错误' })
        const next = {
          title: typeof body.title === 'string' ? body.title : col.title,
          intro: typeof body.intro === 'string' ? body.intro : col.intro,
        }
        const v = validateCollectionInput(next)
        if (!v.ok) return sendJSON(res, 400, { ok: false, code: v.code, error: v.error })
        const hard = screenContent(`${v.value.title}\n${v.value.intro}`, 'post').reasons
          .filter((r) => r !== 'BLANK' && r !== 'TOO_SHORT')
        if (hard.length) {
          return sendJSON(res, 400, { ok: false, code: 'SCREENING_REJECTED', error: '合集名称或简介里有不适合公开展示的内容，请修改后重试' })
        }
        store.putCollection({
          ...col,
          title: v.value.title,
          intro: v.value.intro,
          orderMode: body.orderMode === 'manual' ? 'manual' : (body.orderMode === 'chronological' ? 'chronological' : (col.orderMode || 'chronological')),
          updatedAt: Date.now(),
        })
        return sendJSON(res, 200, { ok: true })
      }

      if (!sub && method === 'DELETE') {
        if (!user) return sendJSON(res, 401, { ok: false, ...staled(ctx.authReason) })
        if (!col) return sendJSON(res, 404, { ok: false, code: 'NOT_FOUND', error: '合集不存在' })
        if (!mineCol) return sendJSON(res, 403, { ok: false, code: 'FORBIDDEN', error: '无权删除该合集' })
        // 🔴 先解绑再删记录：反过来会留下指向不存在合集的帖子（见 store 的注释）
        const released = store.clearCollectionPosts(colId)
        store.deleteCollection(colId)
        return sendJSON(res, 200, { ok: true, released })
      }

      // 把帖子加入合集（**历史稿件同样适用**：不要求投稿是新建的）
      if (sub === 'posts' && method === 'POST') {
        if (!user) return sendJSON(res, 401, { ok: false, ...staled(ctx.authReason) })
        if (!col) return sendJSON(res, 404, { ok: false, code: 'NOT_FOUND', error: '合集不存在' })
        if (!mineCol) return sendJSON(res, 403, { ok: false, code: 'FORBIDDEN', error: '无权修改该合集' })
        const body = await readJSONBody(req, 4 * 1024).catch(() => null)
        const postId = String(body?.postId || '')
        const post = store.getPost(postId)
        if (!post) return sendJSON(res, 404, { ok: false, code: 'NOT_FOUND', error: '投稿不存在' })
        if (post.uid !== user.id) return sendJSON(res, 403, { ok: false, code: 'FORBIDDEN', error: '只能加入自己的投稿' })
        if (post.collectionId === colId) return sendJSON(res, 200, { ok: true, unchanged: true })
        if (post.collectionId) {
          return sendJSON(res, 409, {
            ok: false, code: 'ALREADY_IN_COLLECTION',
            error: '这篇已在另一个合集里，请先从那个合集移出',
          })
        }
        const current = store.listPostsOfCollection(colId).length
        if (current >= COMMUNITY_LIMITS.postsPerCollection) {
          return sendJSON(res, 429, {
            ok: false, code: 'COLLECTION_FULL',
            error: `每个合集最多 ${COMMUNITY_LIMITS.postsPerCollection} 篇`,
          })
        }
        const order = Number(body?.order)
        store.setPostCollection(postId, colId, Number.isFinite(order) ? order : current)
        store.putCollection({ ...col, updatedAt: Date.now() })
        return sendJSON(res, 200, { ok: true })
      }

      // 从合集移出（帖子本身不删）
      if (sub === 'posts' && method === 'DELETE' && subPostId) {
        if (!user) return sendJSON(res, 401, { ok: false, ...staled(ctx.authReason) })
        if (!col) return sendJSON(res, 404, { ok: false, code: 'NOT_FOUND', error: '合集不存在' })
        if (!mineCol) return sendJSON(res, 403, { ok: false, code: 'FORBIDDEN', error: '无权修改该合集' })
        const post = store.getPost(subPostId)
        if (!post || post.collectionId !== colId) {
          return sendJSON(res, 404, { ok: false, code: 'NOT_FOUND', error: '这篇不在该合集里' })
        }
        store.setPostCollection(subPostId, '')
        store.putCollection({ ...col, updatedAt: Date.now() })
        return sendJSON(res, 200, { ok: true })
      }

      // 手动排序（整段重写 collectionOrder）
      if (sub === 'order' && method === 'PUT') {
        if (!user) return sendJSON(res, 401, { ok: false, ...staled(ctx.authReason) })
        if (!col) return sendJSON(res, 404, { ok: false, code: 'NOT_FOUND', error: '合集不存在' })
        if (!mineCol) return sendJSON(res, 403, { ok: false, code: 'FORBIDDEN', error: '无权修改该合集' })
        const body = await readJSONBody(req, 64 * 1024).catch(() => null)
        const ids = Array.isArray(body?.postIds) ? body.postIds.map((x) => String(x)) : null
        if (!ids) return sendJSON(res, 400, { ok: false, code: 'BAD_REQUEST', error: '需要 postIds 数组' })
        const n = store.reorderCollection(colId, ids)
        store.putCollection({ ...col, orderMode: 'manual', updatedAt: Date.now() })
        return sendJSON(res, 200, { ok: true, updated: n })
      }

      return sendJSON(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', error: '不支持的操作' })
    }

  return undefined
}
