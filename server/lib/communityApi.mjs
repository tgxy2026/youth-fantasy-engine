// ============ 投稿广场 · 接口层（装配门面）============
//
// 【契约】全部在 `/api/community/**`；网页版用 Cookie、桌面版用 Bearer，
// 会话校验**复用** index.mjs 的 authCheck（单一真源），这里只接收它的结果。
//
// 🔴 公开接口不返回 uid、登录名或审核内部理由码。启用时匿名代号在所属周可关联；
//    匿名展示在任何路径上都不回落成昵称，跨周也不能承诺无法关联。
// 🔴 所有写操作都要么幂等（带 clientToken / 重算计数），要么明确失败返回可理解的 code。
// 🔴 服务端是唯一裁判：前端隐藏按钮不构成权限控制，每个接口都自己校验。
//
// 3.8.4 · 第 16 批：路由按职责拆到 communityReadRoutes / communityPostRoutes /
// communityProfileRoutes / communityAdminRoutes，视图投影拆到 communityViews；
// 本文件只保留公共上下文（限流 / 审计 / 计数 / 档案视图）与分发顺序。
import { sendJSON } from './http.mjs'
import {
  ANON_LABEL, trimVersions, postPubliclyVisible, versionOf, sortCollectionRows,
  visitorKeyOf, makeCollectionResolver, publicComment, publicPost, myPost, staled,
  isAdminRole, isSuperAdmin, excerptOf, displayNameOf,
} from './communityViews.mjs'
import { handleCommunityRead } from './communityReadRoutes.mjs'
import { handleCommunityPostRoutes } from './communityPostRoutes.mjs'
import { handleCommunityProfileRoutes } from './communityProfileRoutes.mjs'
import { handleCommunityAdmin } from './communityAdminRoutes.mjs'
// 3.9.1 · 投稿广场提醒：增量聚合（A）与 SSE 实时（B）两个只读入口
import { handleCommunityUpdates } from './communityUpdates.mjs'
import { handleCommunityStream } from './communityStreamRoutes.mjs'

export { postPubliclyVisible, versionOf } from './communityViews.mjs'

/**
 * @param {{
 *   store: ReturnType<import('./communityStore.mjs').createCommunityStore>,
 *   authCheck: (req:any)=>Promise<{user:object|null,reason:string}>|{user:object|null,reason:string},
 *   rateLimit: (key:string,limit:number,windowMs:number)=>{ok:boolean,retryAfter?:number},
 *   findUserById?: (id:string)=>object|null,
 *   hub?: object|null,
 * }} deps
 *   `hub` = `createCommunityStreamHub` 的实例（3.9.1）。未注入时 `/stream` 明确回 503，
 *   而 `/updates` 与其余接口完全不受影响 —— 自检与单测因此可以只装一半。
 */
export function createCommunityApi({ store, authCheck, rateLimit, findUserById = () => null, hub = null }) {
  void authCheck
  void findUserById
  const limit = (key, n, ms) => rateLimit(key, n, ms)

  function audit(actor, action, target = {}, note = '') {
    try {
      store.appendAudit({
        actorId: actor?.id || '',
        actorRole: actor?.role || '',
        action,
        targetType: target.type || '',
        targetId: target.id || '',
        versionId: target.versionId || '',
        note: String(note || '').slice(0, 400),
      })
    } catch { /* 审计失败不得阻断主流程，但也不要静默改结论 */ }
  }

  /** 今日已发投稿数（按账号；用于日限额，比滑动窗口更贴近产品口径） */
  function countTodayPosts(uid, now = Date.now()) {
    const start = now - 24 * 3600 * 1000
    return store.listPosts().filter((p) => p.uid === uid && p.createdAt >= start).length
  }
  function countTodayComments(uid, now = Date.now()) {
    const start = now - 24 * 3600 * 1000
    return store.listCommentsByUid(uid).filter((c) => c.createdAt >= start).length
  }

  function ensureNickname(uid) {
    const p = store.getProfile(uid)
    if (p) return p
    return store.putProfile(uid, {})
  }

  function profileView(p) {
    const now = Date.now()
    const hasTime = Object.hasOwn(p, 'nicknameChangedAt')
    const validTime = !hasTime || (Number.isSafeInteger(p.nicknameChangedAt) && p.nicknameChangedAt > 0 && p.nicknameChangedAt <= now)
    return {
      nickname: p.nickname || '', postDisplay: p.postDisplay || 'anonymous',
      commentDisplay: p.commentDisplay || 'anonymous', rankDisplay: p.rankDisplay || 'anonymous',
      rankOptIn: !!p.rankOptIn, rankOptInAt: Number(p.rankOptInAt) || 0,
      rankRevokedAt: Number(p.rankRevokedAt) || 0, updatedAt: p.updatedAt || 0,
      serverNow: now, nicknameNextChangeAt: validTime && hasTime ? p.nicknameChangedAt + 7 * 86400000 : 0,
      nicknameTimeInvalid: !validTime, anonymousHandlesEnabled: store.anonymousEnabled(),
    }
  }

  const env = {
    store, limit, audit, countTodayPosts, countTodayComments,
    ensureNickname, profileView, staled,
    trimVersions, postPubliclyVisible, versionOf, sortCollectionRows, visitorKeyOf,
    makeCollectionResolver, publicPost, publicComment, myPost, isAdminRole, isSuperAdmin,
    excerptOf, displayNameOf,
    hub,
  }

  /**
   * 主入口。返回 true 表示已处理（调用方不再走后续路由）。
   * @param {{req:any,res:any,path:string,qs:URLSearchParams,user:object|null,session:object|null,authReason:string,ip:string}} ctx
   */
  async function handle(ctx) {
    const { req, res } = ctx
    const path = ctx.path
    const method = String(req.method || 'GET').toUpperCase()
    if (method !== 'GET' && typeof store.isLocked === 'function' && store.isLocked()) {
      return sendJSON(res, 503, { ok: false, code: 'BACKUP_IN_PROGRESS', error: '社区备份/恢复进行中，请稍后再试' })
    }
    const user = ctx.user || null

    // 分发顺序即契约：提醒（只读增量 / 长连接）→ 公开读 → 投稿/评论/反馈 → 档案/榜单 → 管理。
    // 🔴 提醒两个入口必须**最先**匹配：`/stream` 接管响应后本函数返回 true，
    //    排到后面会被「未知接口 404」抢先（它不在这几个子路由的路径集合里）。
    const updates = await handleCommunityUpdates(env, ctx)
    if (updates !== undefined) return updates
    const stream = handleCommunityStream(env, ctx)
    if (stream !== undefined) return stream
    const read = await handleCommunityRead(env, ctx)
    if (read !== undefined) return read
    const posts = await handleCommunityPostRoutes(env, ctx)
    if (posts !== undefined) return posts
    const profile = await handleCommunityProfileRoutes(env, ctx)
    if (profile !== undefined) return profile

    if (path.startsWith('/api/community/admin/')) {
      if (!user) return sendJSON(res, 401, { ok: false, ...staled(ctx.authReason) })
      if (!(user.role === 'admin' || user.role === 'moderator')) {
        return sendJSON(res, 403, { ok: false, code: 'FORBIDDEN', error: '需要审核权限' })
      }
      return handleCommunityAdmin(env, ctx)
    }

    return sendJSON(res, 404, { ok: false, code: 'NOT_FOUND', error: '接口不存在' })
  }

  return { handle, _internal: { publicPost, publicComment, myPost }, ANON_LABEL }
}
