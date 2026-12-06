// ============ 投稿广场 · 档案 / 榜单路由（从 communityApi 拆出）============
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

export async function handleCommunityProfileRoutes(env, ctx) {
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

    // ---------- 档案 ----------
    if (path === '/api/community/profile' && method === 'GET') {
      if (!user) return sendJSON(res, 401, { ok: false, ...staled(ctx.authReason) })
      const p = ensureNickname(user.id)
      return sendJSON(res, 200, {
        ok: true,
        profile: profileView(p),
      })
    }

    if (path === '/api/community/profile' && method === 'PUT') {
      if (!user) return sendJSON(res, 401, { ok: false, ...staled(ctx.authReason) })
      const body = await readJSONBody(req, 8 * 1024).catch(() => null)
      if (!body) return sendJSON(res, 400, { ok: false, code: 'BAD_REQUEST', error: '请求格式错误' })
      const patch = {}
      if (body.nickname !== undefined) {
        const nv = validateNickname(body.nickname)
        if (!nv.ok) return sendJSON(res, 400, { ok: false, code: nv.code, error: nv.error })
        patch.nickname = nv.value
      }
      if (body.postDisplay !== undefined) patch.postDisplay = normalizeDisplayMode(body.postDisplay, 'anonymous')
      if (body.commentDisplay !== undefined) patch.commentDisplay = normalizeDisplayMode(body.commentDisplay, 'anonymous')
      if (body.rankDisplay !== undefined) patch.rankDisplay = normalizeDisplayMode(body.rankDisplay, 'anonymous')
      if (body.rankOptIn !== undefined) {
        const next = !!body.rankOptIn
        const prev = store.getProfile(user.id)
        const resetRank = !next || !prev?.rankOptIn
        const hasRankRows = resetRank && store.listAllRankRows().some((row) => row.uid === user.id)
        if (body.nickname !== undefined && hasRankRows) {
          return sendJSON(res, 400, { ok: false, code: 'PROFILE_FIELDS_CONFLICT', error: '请分别保存昵称和排行设置' })
        }
        // 🔴 关闭参与即撤回：立即清空已上传数据，并让旧队列在服务端失效
        if (!next) {
          if (hasRankRows) store.deleteProfileRank(user.id)
          patch.rankOptIn = false
          patch.rankRevokedAt = Date.now()
        } else {
          // 重新开启不自动恢复旧数据：清一次，保证「开启前的历史」不会出现
          if (hasRankRows) store.deleteProfileRank(user.id)
          patch.rankOptIn = true
          if (!prev?.rankOptIn) patch.rankOptInAt = Math.max(Date.now(), (Number(prev?.rankOptInAt) || 0) + 1)
        }
      }
      let p
      try { p = store.putProfile(user.id, patch) } catch (e) {
        if (e?.code === 'NICKNAME_COOLDOWN' || e?.code === 'NICKNAME_TIME_INVALID') {
          return sendJSON(res, 409, { ok: false, code: e.code, error: e.message, retryAfter: e.retryAfter || 0 })
        }
        throw e
      }
      audit(user, 'profile.update', { type: 'profile', id: user.id }, Object.keys(patch).join(','))
      return sendJSON(res, 200, {
        ok: true,
        profile: profileView(p),
      })
    }

    // ---------- 排行上报与展示 ----------
    if (path === '/api/community/rank/report' && method === 'POST') {
      if (!user) return sendJSON(res, 401, { ok: false, ...staled(ctx.authReason) })
      if (!store.getProfile(user.id)?.rankOptIn) {
        return sendJSON(res, 403, { ok: false, code: 'RANK_NOT_ENABLED', error: '尚未开启排行同步' })
      }
      const rl = limit(`c:rank:${user.id}`, 120, 3600 * 1000)
      if (!rl.ok) return sendJSON(res, 429, { ok: false, code: 'RATE_LIMITED', error: '上报过于频繁' })
      const body = await readJSONBody(req, 32 * 1024).catch(() => null)
      if (!body) return sendJSON(res, 400, { ok: false, code: 'BAD_REQUEST', error: '请求格式错误' })
      // 读取请求体期间可能撤回或重新开启，写入前重新核对当前授权。
      const p = store.getProfile(user.id)
      if (!p?.rankOptIn) return sendJSON(res, 403, { ok: false, code: 'RANK_NOT_ENABLED', error: '尚未开启排行同步' })
      const optInAt = Number(p.rankOptInAt) || 0
      if (p.rankRevokedAt && Number(body.issuedAt) !== optInAt) {
        return sendJSON(res, 409, { ok: false, code: 'RANK_REVOKED', error: '排行授权已撤回' })
      }
      const deviceId = String(body.deviceId || '').slice(0, 64)
      if (!/^[a-zA-Z0-9_-]{6,64}$/.test(deviceId)) {
        return sendJSON(res, 400, { ok: false, code: 'BAD_DEVICE', error: '设备标识无效' })
      }
      const entries = Array.isArray(body.entries) ? body.entries.slice(0, 400) : []
      const accepted = []
      const rejected = []
      const now = Date.now()
      for (const e of entries) {
        const projectId = String(e?.projectId || '').slice(0, 128)
        const date = String(e?.date || '')
        const netDelta = Number(e?.netDelta)
        const seq = Number(e?.seq)
        if (!projectId || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(netDelta) || !Number.isFinite(seq)) {
          rejected.push({ projectId, date, code: 'INVALID' })
          continue
        }
        // 🔴 只接受「最近 40 天」的日期：防止伪造历史或时钟错乱刷榜
        const today = todayKeyCn(now)
        const dayMs = 24 * 3600 * 1000
        const base = Date.parse(`${today}T00:00:00Z`)
        const target = Date.parse(`${date}T00:00:00Z`)
        if (!Number.isFinite(target) || Math.abs(base - target) > 40 * dayMs) {
          rejected.push({ projectId, date, code: 'DATE_OUT_OF_RANGE' })
          continue
        }
        const existing = store.getRankRow(user.id, deviceId, projectId, date)
        // 重开后的上报必须属于本轮授权，逐条排除撤回期间的账本行。
        if (p.rankRevokedAt && (date < todayKeyCn(optInAt) || !(Number(e.issuedAt) > optInAt))) {
          rejected.push({ projectId, date, code: 'RANK_REVOKED' })
          continue
        }
        const incoming = { uid: user.id, deviceId, projectId, date, netDelta, seq, reportedAt: now }
        const r = applyRankReport(existing, incoming)
        if (!r.accept) {
          rejected.push({ projectId, date, code: 'STALE_SEQ' })
          continue
        }
        if (!existing || Number(existing.seq) !== seq || Number(existing.netDelta) !== netDelta) {
          if (store.anonymousEnabled()) for (const week of anonymousRankWeeks(date)) store.ensureAnonymousHandle(user.id, week)
          store.putRankRow(r.row)
        }
        accepted.push({ projectId, date })
      }
      return sendJSON(res, 200, { ok: true, accepted, rejected, serverDate: todayKeyCn(now) })
    }

    if (path === '/api/community/rank' && method === 'GET') {
      if (!state.squareOpen) {
        return sendJSON(res, 200, { ok: true, closed: true, entries: [], period: 'day', range: null })
      }
      const period = ['day', 'week', 'month'].includes(String(qs.get('period'))) ? String(qs.get('period')) : 'day'
      const today = todayKeyCn()
      const date = String(qs.get('date') || '') || today
      const range = periodRange(period, date)
      if (!range) return sendJSON(res, 400, { ok: false, code: 'BAD_DATE', error: '日期无效' })
      // 只取「已开启排行」的账号；撤回的已在 profile 里关掉，且数据已删
      const opted = new Map()
      for (const row of store.listAllRankRows()) {
        const p = store.getProfile(row.uid)
        if (!p || !p.rankOptIn) continue
        opted.set(row.uid, p)
      }
      // 同 (uid, project, date) 取最新上报的设备值，避免多设备双计
      const latest = new Map()
      for (const row of store.listAllRankRows()) {
        if (!opted.has(row.uid)) continue
        const k = `${row.uid}::${row.projectId}::${row.date}`
        const prev = latest.get(k)
        if (!prev || row.reportedAt > prev.reportedAt || (row.reportedAt === prev.reportedAt && row.seq > prev.seq)) latest.set(k, row)
      }
      const rows = [...latest.values()].map((r) => ({ id: r.uid, date: r.date, netDelta: r.netDelta, projectId: r.projectId }))
      const ranked = aggregateRank(rows, { period, date, today })
      // 只保留能展示的账号（匿名或昵称），并且绝不输出 uid
      const entries = ranked
        .filter((r) => opted.has(r.id))
        .map((r) => ({
          rank: r.rank,
          value: r.value,
          displayName: displayNameOf(store, r.id, opted.get(r.id).rankDisplay || 'anonymous', store.anonymousEnabled() ? periodRange('week', range.start).start : ''),
        }))
        .filter((r) => r.value > 0)
      return sendJSON(res, 200, { ok: true, closed: false, period, range, entries })
    }

  return undefined
}
