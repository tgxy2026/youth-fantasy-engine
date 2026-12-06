// ============ 投稿广场 · 视图投影（从 communityApi 拆出）============
//
// 只做「库里的记录 → 对外 JSON」的纯投影，以及匿名展示名/合集排序/游客去重键等小助手。
// 路由仍留在各路由模块，入口 communityApi 只做装配。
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
import { createHash } from 'node:crypto'
import { COMMUNITY_CAPACITY as CAP } from './communityStore.mjs'
import { anonymousWeekKey } from './communityAnon.mjs'

const ANON_LABEL = '匿名用户'
const NICK_FALLBACK = '社区作者'
const isAdminRole = (user) => !!user && (user.role === 'admin' || user.role === 'moderator')
const isSuperAdmin = (user) => !!user && user.role === 'admin'

/**
 * 只裁剪「非发布、非待审」的历史版本。
 * 🔴 已发布版本与当前待审版本**永不删除**：审核决定、申诉与争议处理都要能追溯到具体内容；
 *    其余草稿/被拒版本超过上限时按最旧优先丢弃，避免单篇无限膨胀。
 */
function trimVersions(post, max = CAP.maxVersions) {
  if (!Array.isArray(post.versions) || post.versions.length <= max) return
  const keep = new Set([post.publishedVersionId, post.pendingVersionId].filter(Boolean))
  const protectedRows = post.versions.filter((v) => keep.has(v.vid))
  const others = post.versions.filter((v) => !keep.has(v.vid))
  const keepOthers = Math.max(0, max - protectedRows.length)
  const keptOthers = others.slice(-keepOthers)
  const kept = new Set([...protectedRows, ...keptOthers].map((v) => v.vid))
  post.versions = post.versions.filter((v) => kept.has(v.vid))
}

/** 公开可见：有已发布版本，且未被撤回/下架 */
export function postPubliclyVisible(post) {
  if (!post || !post.publishedVersionId) return false
  if (post.status === POST_STATUS.WITHDRAWN || post.status === POST_STATUS.REMOVED) return false
  /**
   * 🔴 撤回/下架之后再提交或申诉重开，**旧版本不能自动回到公开**。
   *    `publishedVersionId` 还要留着供审核、申诉与争议追溯，所以可见性必须另有标记，
   *    不能只看「有没有已发布版本」——否则一次 takedown 后只要状态变回 pending，
   *    被下架的旧内容就复活了（隔离流程实测抓到的真实缺陷）。
   */
  if (post.withdrawnAt || post.removedAt) return false
  return true
}

/** 取某篇的指定版本（不存在返回 null） */
export function versionOf(post, versionId) {
  if (!post || !Array.isArray(post.versions)) return null
  return post.versions.find((v) => v.vid === versionId) || null
}

function excerptOf(body, max = 140) {
  const flat = String(body || '').replace(/\s+/g, ' ').trim()
  if (charCount(flat) <= max) return flat
  let out = ''
  let n = 0
  for (const ch of flat) { if (n >= max) break; out += ch; n++ }
  return out + '…'
}

/**
 * 展示名解析。
 * 🔴 display === 'anonymous' 时**永远**返回匿名标签，即使 profile 里存了昵称。
 *    「昵称可能让不同内容互相关联」这件事在设置页明确告知，但不能靠后端猜。
 */
function displayNameOf(store, uid, mode, weekKey = '', isExample = false) {
  if (mode !== 'nickname') {
    if (!store.anonymousEnabled()) return ANON_LABEL
    if (isExample) return '示例投稿'
    return `${store.getAnonymousHandle(uid, weekKey)}（匿名用户）`
  }
  const p = store.getProfile(uid)
  const nick = p && typeof p.nickname === 'string' ? p.nickname.trim() : ''
  return nick || NICK_FALLBACK
}

// 只有匿名展示才需要派生归属周；昵称模式内容即使时间损坏也不应因此读不出
function anonWeekFor(store, display, createdAt) {
  return store.anonymousEnabled() && (display || 'anonymous') !== 'nickname' ? anonymousWeekKey(createdAt) : ''
}

/** 首次发布时间：优先已发布版本的时间，退化到投稿创建时间 */
const publishedAtOf = (p) => versionOf(p, p.publishedVersionId)?.createdAt || p.createdAt || 0

/**
 * 合集内排序（合集页与解析器共用一份，避免两处口径漂移）。
 * 正序是刻意的：读者进合集是从第 1 篇读起，不是像动态流那样从最新往回看。
 */
function sortCollectionRows(col, rows) {
  return [...rows].sort((a, b) => {
    if (col.orderMode === 'manual') {
      const d = (Number(a.collectionOrder) || 0) - (Number(b.collectionOrder) || 0)
      if (d !== 0) return d
    }
    return (publishedAtOf(a) - publishedAtOf(b)) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  })
}

/**
 * 游客去重键：`sha256(ip + ua)` 取前 16 位。
 * 🔴 只存哈希、**不存原始 IP** —— 它唯一的用途是"同一个人今天别重复计数"，
 *    不能变成可以反查访客的日志。
 */
function visitorKeyOf(req) {
  try {
    const fwd = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim()
    const ip = fwd || req.socket?.remoteAddress || ''
    const ua = String(req.headers['user-agent'] || '')
    if (!ip && !ua) return ''
    return createHash('sha256').update(`${ip}|${ua}`).digest('hex').slice(0, 16)
  } catch {
    return ''
  }
}

function makeCollectionResolver(store) {
  const cache = new Map()

  return function resolveCollection(post) {
    const cid = post?.collectionId
    if (!cid) return null
    if (!cache.has(cid)) {
      const col = store.getCollection(cid)
      if (!col || col.status === 'hidden') { cache.set(cid, null); return null }
      const rows = sortCollectionRows(col, store.listPostsOfCollection(cid).filter((p) => postPubliclyVisible(p)))
      cache.set(cid, { col, rows })
    }
    const hit = cache.get(cid)
    if (!hit) return null
    const idx = hit.rows.findIndex((p) => p.id === post.id)
    if (idx < 0) return null
    return {
      info: { id: hit.col.id, title: hit.col.title, index: idx + 1, total: hit.rows.length },
      prevId: idx > 0 ? hit.rows[idx - 1].id : null,
      nextId: idx < hit.rows.length - 1 ? hit.rows[idx + 1].id : null,
    }
  }
}

function publicPost(store, post, { viewer = null, detail = false, resolveCollection = null } = {}) {
  const v = versionOf(post, post.publishedVersionId)
  if (!v) return null
  const mine = !!viewer && viewer.id === post.uid
  /**
   * 合集信息（3.6.2）。`resolveCollection` 由调用方给 —— 列表接口传同一个实例（带缓存），
   * 否则 20 篇 × 200 篇的遍历会把列表拖慢一个量级。
   */
  const colHit = resolveCollection ? resolveCollection(post) : null
  const base = {
    id: post.id,
    title: v.title,
    tags: v.tags,
    createdAt: v.createdAt,
    updatedAt: post.updatedAt,
    /** 浏览量（去重后）。老帖没有这个字段 ⇒ 兜底 0，不写迁移脚本 */
    // 落盘值 + 尚未合并的增量（否则刚看完仍显示旧数字）
    views: (Number(post.views) || 0) + store.pendingViews(post.id),
    counts: { up: post.counts?.up || 0, down: post.counts?.down || 0, comments: post.counts?.comments || 0 },
    displayName: displayNameOf(store, post.uid, post.display || 'anonymous', post.isExample === true ? '' : anonWeekFor(store, post.display, post.createdAt), post.isExample === true),
    authorLabel: post.display === 'nickname' ? '' : '匿名投稿者',
    ...(colHit ? { collection: colHit.info } : {}),
    ...(post.isExample === true ? { isExample: true } : {}),
  }
  if (detail) {
    base.body = v.body
    // 上下篇只在详情给（列表不需要，多带两个字段会让分页体积变大）
    if (colHit) base.collectionNav = { prevId: colHit.prevId, nextId: colHit.nextId }
  } else base.excerpt = excerptOf(v.body)
  if (mine) {
    base.myPost = true
  }
  if (viewer) {
    const vote = store.getVote(post.id, viewer.id)
    base.myVote = vote ? vote.value : 0
  }
  return base
}

function publicComment(store, comment, { viewer = null, post = null } = {}) {
  const out = {
    id: comment.id,
    createdAt: comment.createdAt,
    body: comment.body,
    displayName: displayNameOf(store, comment.uid, comment.display || 'anonymous', anonWeekFor(store, comment.display, comment.createdAt)),
    byAuthor: !!post && post.uid === comment.uid,
  }
  if (viewer && viewer.id === comment.uid) out.myComment = true
  return out
}

/** 我的投稿视图：状态、原因、可申诉标记 */
function myPost(store, post) {
  const latest = post.versions?.[post.versions.length - 1] || null
  const published = versionOf(post, post.publishedVersionId)
  return {
    id: post.id,
    status: post.status,
    display: post.display || 'anonymous',
    ...(store.anonymousEnabled() ? { displayName: displayNameOf(store, post.uid, post.display || 'anonymous', anonWeekFor(store, post.display, post.createdAt)) } : {}),
    createdAt: post.createdAt,
    updatedAt: post.updatedAt,
    title: latest?.title || published?.title || '',
    // 🔴 作者编辑自己的稿件必须能拿到正文：这是本人内容，不经公开接口；
    //    公开列表/详情仍然只给已发布版本。
    body: latest?.body || published?.body || '',
    tags: latest?.tags || published?.tags || [],
    counts: { up: post.counts?.up || 0, down: post.counts?.down || 0, comments: post.counts?.comments || 0 },
    pendingVersionId: post.pendingVersionId || '',
    publishedVersionId: post.publishedVersionId || '',
    lastDecision: post.lastDecision || null,
    withdrawnAt: post.withdrawnAt || 0,
    hasPublishedVersion: !!post.publishedVersionId,
    /** 所在合集（3.6.2）：作者需要在「我的投稿」里看到它挂在哪、从而移出或换集 */
    collectionId: post.collectionId || '',
  }
}

function staled(reason) {
  return { ok: false, code: 'SESSION_STALE', error: reason === 'REVOKED' ? '账号已在其他设备退出登录' : '登录已过期，请重新登录' }
}

export {
  trimVersions, excerptOf, displayNameOf, anonWeekFor, sortCollectionRows,
  visitorKeyOf, makeCollectionResolver, publicPost, publicComment, myPost, staled,
  isAdminRole, isSuperAdmin, ANON_LABEL, NICK_FALLBACK,
}
