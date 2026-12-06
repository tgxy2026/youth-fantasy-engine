// ============ 投稿广场 · 备份结构 / 关联 / 计数校验（从 communityBackup 拆出）============
//
// 纯校验层：不读文件系统、不写盘，只吃「已解析的 9 个文件结构」并给出问题 / 警告 / 计数修复建议。
// 备份、恢复与 live 检查共用同一口径；文件读写与目录切换仍留在 communityBackup.mjs。
import { readCommunityMeta, commentsFileVerdict } from './communityFiles.mjs'
import { validAnonymousHandle, validAnonymousWeek } from './communityAnon.mjs'

const POST_STATUSES = new Set(['draft', 'pending', 'published', 'changes_requested', 'rejected', 'withdrawn', 'removed'])
const COMMENT_STATUSES = new Set(['pending', 'visible', 'rejected', 'removed'])
const DISPLAYS = new Set(['nickname', 'anonymous'])

export function isPlainObject(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

function countOf(value) {
  return Number(value) || 0
}

/** 与 communityApi.postPubliclyVisible 同口径（备份/恢复只判断「对外可见」） */
export function snapshotPostVisible(post) {
  if (!post || !post.publishedVersionId) return false
  if (post.status === 'withdrawn' || post.status === 'removed') return false
  if (post.withdrawnAt || post.removedAt) return false
  return true
}

/** 核心文件存在性：区分「首次使用」「历史从未评论」与「无法证明安全」 */
export function coreFileProblems(root, present, data) {
  const problems = []
  if (!present.includes('posts.json') && present.length > 0) {
    problems.push('社区核心文件 posts.json 缺失（目录中仍有其他社区数据），拒绝检查/备份')
    return problems
  }
  if (present.includes('comments.json')) return problems
  const verdict = commentsFileVerdict({
    present,
    postsItems: data?.['posts.json']?.items || {},
    meta: readCommunityMeta(root),
  })
  if (!verdict.ok) problems.push(verdict.message)
  return problems
}

function itemsOf(data, file, label) {
  const v = data[file]
  if (!isPlainObject(v) || !isPlainObject(v.items)) throw new Error(`${label} 结构无效（缺少 items 对象）`)
  return v.items
}

/**
 * 结构 + 关联 + 计数校验。
 * @returns {{
 *   ok:boolean, problems:string[], warnings:string[], repairs:Array<object>,
 *   counts:object, data:object, normalized:object
 * }}
 *   · problems  -> 结构/关联硬错误，备份或恢复必须拒绝；
 *   · warnings  -> 孤儿引用等可保留但不可达的记录；
 *   · repairs   -> 计数漂移；`normalized` 是重算后的副本，live 不会被改写。
 */
export function validateSnapshot(data) {
  const problems = []
  const warnings = []
  const repairs = []
  const normalized = JSON.parse(JSON.stringify(data))

  let posts
  let comments
  let votes
  try {
    posts = itemsOf(normalized, 'posts.json', 'posts.json')
    comments = itemsOf(normalized, 'comments.json', 'comments.json')
    votes = itemsOf(normalized, 'votes.json', 'votes.json')
    itemsOf(normalized, 'reports.json', 'reports.json')
    itemsOf(normalized, 'profiles.json', 'profiles.json')
    itemsOf(normalized, 'rank.json', 'rank.json')
    const auditItems = itemsOf(normalized, 'audit.json', 'audit.json')
    if (!Array.isArray(auditItems.list)) problems.push('audit.json 的 items.list 必须是数组')
  } catch (e) {
    return { ok: false, problems: [e instanceof Error ? e.message : String(e)], warnings, repairs, counts: {}, data, normalized }
  }

  for (const [key, post] of Object.entries(posts)) {
    if (!isPlainObject(post)) { problems.push(`帖子 ${key} 不是对象`); continue }
    if (post.id !== key) problems.push(`帖子 ${key} 的 id 字段不一致`)
    if (typeof post.uid !== 'string' || !post.uid) problems.push(`帖子 ${key} 缺少 uid`)
    if (!POST_STATUSES.has(post.status)) problems.push(`帖子 ${key} 状态非法：${String(post.status)}`)
    if (!Array.isArray(post.versions)) {
      problems.push(`帖子 ${key} 缺少 versions 数组`)
    } else {
      const vids = new Set(post.versions.map((v) => (isPlainObject(v) ? String(v.vid || '') : '')).filter(Boolean))
      if (post.publishedVersionId && !vids.has(String(post.publishedVersionId))) {
        problems.push(`帖子 ${key} 的 publishedVersionId 不在 versions 中`)
      }
      if (post.pendingVersionId && !vids.has(String(post.pendingVersionId))) {
        problems.push(`帖子 ${key} 的 pendingVersionId 不在 versions 中`)
      }
    }
    if (!isPlainObject(post.counts)) problems.push(`帖子 ${key} 缺少 counts`)
  }

  const visibleByPost = new Map()
  for (const [key, c] of Object.entries(comments)) {
    if (!isPlainObject(c)) { problems.push(`评论 ${key} 不是对象`); continue }
    if (c.id !== key) problems.push(`评论 ${key} 的 id 字段不一致`)
    if (typeof c.postId !== 'string' || !c.postId) problems.push(`评论 ${key} 缺少 postId`)
    if (!COMMENT_STATUSES.has(c.status)) problems.push(`评论 ${key} 状态非法：${String(c.status)}`)
    if (typeof c.body !== 'string') problems.push(`评论 ${key} 缺少正文`)
    if (!posts[c.postId]) warnings.push(`评论 ${key} 指向不存在的帖子 ${String(c.postId)}（保留但不可达）`)
    if (c.status === 'visible') visibleByPost.set(c.postId, (visibleByPost.get(c.postId) || 0) + 1)
  }

  const upByPost = new Map()
  const downByPost = new Map()
  let voteSeq = 0
  for (const [, v] of Object.entries(votes)) {
    voteSeq++
    if (!isPlainObject(v)) { problems.push(`投票记录 #${voteSeq} 不是对象`); continue }
    if (typeof v.postId !== 'string' || !v.postId) problems.push(`投票记录 #${voteSeq} 缺少 postId`)
    if (v.value !== 1 && v.value !== -1) problems.push(`投票记录 #${voteSeq} 的值必须是 1 或 -1`)
    if (!posts[v.postId]) warnings.push(`投票记录指向不存在的帖子 ${String(v.postId)}（保留但不可达）`)
    if (v.value === 1) upByPost.set(v.postId, (upByPost.get(v.postId) || 0) + 1)
    if (v.value === -1) downByPost.set(v.postId, (downByPost.get(v.postId) || 0) + 1)
  }

  let profileSeq = 0
  const anonymousAssignments = new Set()
  for (const [, p] of Object.entries(normalized['profiles.json'].items)) {
    profileSeq++
    if (!isPlainObject(p)) { problems.push(`档案 #${profileSeq} 不是对象`); continue }
    if (typeof p.nickname !== 'string') problems.push(`档案 #${profileSeq} 缺少昵称字段`)
    if (p.nicknameChangedAt !== undefined && (!Number.isSafeInteger(p.nicknameChangedAt) || p.nicknameChangedAt <= 0 || p.nicknameChangedAt > Date.now())) problems.push(`档案 #${profileSeq} 的昵称修改时间无效`)
    if (p.anonHandles !== undefined) {
      if (!isPlainObject(p.anonHandles) || !/^[a-f0-9]{64}$/.test(p.anonKeyId || '') || !/^[a-f0-9]{64}$/.test(p.anonDict || '')) problems.push(`档案 #${profileSeq} 的匿名代号映射格式无效`)
      else for (const [week, handle] of Object.entries(p.anonHandles)) {
        const unique = `${week}\0${handle}`
        if (!validAnonymousWeek(week) || !validAnonymousHandle(handle) || anonymousAssignments.has(unique)) problems.push(`档案 #${profileSeq} 的匿名代号映射无效或冲突`)
        anonymousAssignments.add(unique)
      }
    }
    for (const field of ['postDisplay', 'commentDisplay', 'rankDisplay']) {
      if (p[field] !== undefined && !DISPLAYS.has(p[field])) problems.push(`档案 #${profileSeq} 的 ${field} 非法`)
    }
  }

  let rankSeq = 0
  for (const [, row] of Object.entries(normalized['rank.json'].items)) {
    rankSeq++
    if (!isPlainObject(row)) { problems.push(`排行 #${rankSeq} 不是对象`); continue }
    if (typeof row.uid !== 'string' || !row.uid) problems.push(`排行 #${rankSeq} 缺少 uid`)
    if (!Number.isFinite(Number(row.netDelta))) problems.push(`排行 #${rankSeq} 的 netDelta 非数值`)
  }

  for (const [key, r] of Object.entries(normalized['reports.json'].items)) {
    if (!isPlainObject(r)) { problems.push(`举报/申诉 ${key} 不是对象`); continue }
    if (r.targetType !== 'post' && r.targetType !== 'comment') problems.push(`举报/申诉 ${key} 的 targetType 非法`)
    const targetExists = r.targetType === 'post' ? !!posts[r.targetId] : !!comments[r.targetId]
    if (!targetExists) warnings.push(`举报/申诉 ${key} 的目标 ${String(r.targetId)} 不存在（保留处理记录）`)
  }

  if (problems.length) {
    return { ok: false, problems, warnings, repairs, counts: {}, data, normalized }
  }

  // 计数漂移：以评论/投票表为权威重算备份副本（不改 live）
  for (const [id, post] of Object.entries(posts)) {
    const expectedComments = visibleByPost.get(id) || 0
    const expectedUp = upByPost.get(id) || 0
    const expectedDown = downByPost.get(id) || 0
    const curComments = countOf(post.counts?.comments)
    const curUp = countOf(post.counts?.up)
    const curDown = countOf(post.counts?.down)
    if (curComments !== expectedComments) {
      repairs.push({ postId: id, field: 'comments', from: curComments, to: expectedComments })
      post.counts = { ...post.counts, comments: expectedComments }
    }
    if (curUp !== expectedUp) {
      repairs.push({ postId: id, field: 'up', from: curUp, to: expectedUp })
      post.counts = { ...post.counts, up: expectedUp }
    }
    if (curDown !== expectedDown) {
      repairs.push({ postId: id, field: 'down', from: curDown, to: expectedDown })
      post.counts = { ...post.counts, down: expectedDown }
    }
  }

  const counts = {
    posts: Object.keys(posts).length,
    comments: Object.keys(comments).length,
    votes: Object.keys(votes).length,
    reports: Object.keys(normalized['reports.json'].items).length,
    profiles: Object.keys(normalized['profiles.json'].items).length,
    rank: Object.keys(normalized['rank.json'].items).length,
    audit: normalized['audit.json'].items.list.length,
  }
  return { ok: true, problems, warnings, repairs, counts, data, normalized }
}
