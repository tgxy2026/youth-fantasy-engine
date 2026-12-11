// ============ 青春幻想引擎 · 网页版服务端 ============
//
// 形态：单进程 Node（零运行时依赖）+ systemd 托管；前端是同一份 `dist/` 产物。
//
// 三条设计主线：
//   1. **前端零改动**：注入 `window.__YFE_PORTABLE__` 让前端走它已有的 HTTP StoreOps
//      （`portableStore`），接口契约与便携版完全一致（/api/data、/api/blob…）。
//   2. **未登录由服务端挡**：未登录的 HTML 请求直接给登录页，前端不会看到 401 红条。
//   3. **每个用户一个目录**：<DATA_DIR>/users/<uid>/，备份 = 拷 data 目录。
//
// 🔴 安全基线：路径遍历前缀断言、请求体上限、登录/注册限流、Cookie HttpOnly+SameSite、
//    密码 scrypt、会话 HMAC 签名、外置 store 白名单。任何一条都不是「以后再补」。
import { createServer } from 'node:http'
import { randomBytes } from 'node:crypto'
import { createReadStream, statSync, readFileSync, existsSync, appendFileSync, mkdirSync } from 'node:fs'
import { join, extname, normalize, sep } from 'node:path'
import { createGzip } from 'node:zlib'
import { pipeline } from 'node:stream'

import {
  WWW_DIR, DATA_DIR, MAX_BODY, DEFAULT_QUOTA, SESSION_TTL_MS, SESSION_COOKIE,
  GUEST_COOKIE, GUEST_COOKIE_TTL_MS,
  REGISTER_MODE, BOOTSTRAP_INVITE,
} from './lib/config.mjs'
import { sendJSON, sendText, readBody, readJSONBody, parseCookies, buildCookie, clientIp } from './lib/http.mjs'
import { rateLimit, resetLimit } from './lib/ratelimit.mjs'
import { renderAuthPage, renderResetPage } from './lib/authPage.mjs'
import {
  DESKTOP_PENDING_COOKIE, DESKTOP_PENDING_TTL_MS,
  parseDesktopRequest, encodePending, decodePending, issueCode, redeemCode,
} from './lib/desktopAuth.mjs'
import { GUEST_BANNER } from './lib/guestNotice.mjs'
import {
  loadUsers, findByName, findById, createUser, touchLogin, setUsedBytes, listUsers,
  claimInvite, activateCloudSync, createInvite, listInvites, newUserId,
  openSession, checkSession, revokeSessionById, revokeOtherSessions, listSessions,
  markIssued, resetPasswordByInvite, resetPasswordByRecoveryCode,
} from './lib/users.mjs'
import {
  hashPassword, verifyPassword, loadOrCreateSecret, signSession, verifySessionToken, hashToken,
  validateName, validatePassword,
} from './lib/auth.mjs'
// 只在接口里回显上限数值；真正的判定在 users.mjs → sessions.mjs（单一真源）
import { SESSION_LIMITS } from './lib/sessions.mjs'
import { handleV2 } from './lib/projectApi.mjs'
import { createAuthApi } from './lib/authApi.mjs'
import { readLegacyGate, legacyBlockedPayload } from './lib/legacyGate.mjs'
import {
  readUserData, writeUserData, usageOf, userDataFile,
  readBlob, writeBlob, deleteBlob, listBlobs, ensureUserDir,
} from './lib/userdata.mjs'
import { SECRET_FILE } from './lib/config.mjs'
// 3.3.2 · 维护定时任务（回收站到期清理 + 对象回收）；以前只能人工 admin.mjs gc
import { createScheduler, DEFAULT_INTERVAL_MS } from './lib/scheduler.mjs'
// 3.5.0 · 投稿广场（社区数据与云同步数据分开存，备份仍是拷同一棵 data 目录）
import { createCommunityStore } from './lib/communityStore.mjs'
import { createCommunityApi } from './lib/communityApi.mjs'
// 3.9.1 · 投稿广场 SSE 实时推送的订阅枢纽（`YFE_STREAM_ENABLED=0` 时全体退化轮询）
import { createCommunityStreamHub } from './lib/communityStreamHub.mjs'
import { ensureCommunityExample } from './lib/communityExample.mjs'
import {
  sessionCode, isHttps, recordStat, deviceLabel, desktopCallbackUrl,
  clearCookie, desktopPendingCookie, clearDesktopPending, guestCookie, clearGuestCookie,
  publicUser, cloudSyncAllowed, syncDenied,
} from './lib/sessionHelpers.mjs'
import { resolveSafe, sendNotFound, serveFile } from './lib/staticServe.mjs'
import { readIndexHtml, renderIndex } from './lib/webPages.mjs'

const PORT = Number(process.env.PORT || 80)
// 3.5.0 项目级协议的根（按账号分目录）；门禁状态也在这棵树里
const V2_ROOT = join(DATA_DIR, 'v2')
const HOST = process.env.HOST || '0.0.0.0'
const APP = 'youth-fantasy-engine-web'

/**
 * 投稿广场的存储与接口。
 * 🔴 社区数据独立于 `<DATA_DIR>/users/<uid>/`：社区内容是公共数据，
 *    云同步是私有数据，两者授权与备份策略不同；但都在同一棵 data 目录下，备份仍然只拷一次。
 */
const COMMUNITY_ROOT = process.env.YFE_COMMUNITY_DIR || join(DATA_DIR, 'community')
let communityApi = null
/** 3.9.1 · SSE 订阅枢纽；进程退出前必须先 close（广播 close 让客户端有序重连） */
let streamHub = null

// ---------- 启动初始化 ----------
let SECRET
try {
  loadUsers() // 🔴 用户表损坏必须在这里就炸，不能带着空表继续跑
  SECRET = loadOrCreateSecret(SECRET_FILE)
  // 社区数据损坏同样必须启动即失败（否则会把公共投稿当空表写回）
  const anonKeyPath = process.env.YFE_COMMUNITY_ANON_KEY_FILE
  let anonSecret = null
  if (anonKeyPath) {
    try { anonSecret = readFileSync(anonKeyPath) } catch { throw new Error(`匿名代号密钥文件无法读取：${anonKeyPath}`) }
    if (anonSecret.length < 32) throw new Error('匿名代号密钥至少需要 32 字节')
  }
  const communityStore = createCommunityStore({ root: COMMUNITY_ROOT, anonSecret })
  // 🔴 映射校验必须先于示例帖写入：校验失败时不得留下任何新写入的数据
  communityStore.assertAnonymousMappings()
  ensureCommunityExample(communityStore)
  /**
   * 3.9.1 · SSE 枢纽。两个环境变量都是**现场可调的闸**：
   *   · `YFE_STREAM_ENABLED=0` → 全体客户端退化 90 秒轮询，角标仍完整可用（唯一允许的降级路径）；
   *   · `YFE_STREAM_MAX`（默认 200）→ 连接硬上限，1.7 GB 机器上出问题时可现场下调。
   * 先做一次 `publishedStats()` 让计数在 boot 时从 posts.json 校准（存储是真源）。
   */
  communityStore.publishedStats()
  streamHub = createCommunityStreamHub({
    enabled: String(process.env.YFE_STREAM_ENABLED || '1') !== '0',
    maxConnections: Number(process.env.YFE_STREAM_MAX || 0) || undefined,
  })
  communityApi = createCommunityApi({
    store: communityStore,
    authCheck,
    rateLimit,
    hub: streamHub,
  })
} catch (e) {
  console.error('[boot] 启动失败：', e instanceof Error ? e.message : e)
  process.exit(1)
}

// 只在**首次**初始化时生成引导邀请码。
// 🔴 判据不能只看「用户数为 0」：首次启动后若没人注册就重启，会再发一个新的邀请码，
//    重启几次就攒几个 —— 每个都是能注册的有效凭据。用 invites 里的标记位判断才幂等。
if (listUsers().length === 0 && !listInvites().some((i) => i.note === '首次启动自动生成')) {
  // 🔴 maxUses 必须是 1：引导码是「给第一个账号用」的，多用途码一旦流出就等于开了后门
  const r = createInvite({ code: BOOTSTRAP_INVITE || '', maxUses: 1, note: '首次启动自动生成' })
  if (r.ok) {
    console.log('='.repeat(56))
    console.log(`[boot] 初始邀请码：${r.code}`)
    console.log('[boot] 用它注册第一个账号；之后在服务器上用 node admin.mjs invite 生成')
    console.log('='.repeat(56))
  } else {
    console.error('[boot] 初始邀请码生成失败：', r.error)
  }
}

// ---------- 认证 ----------
/**
 * 校验请求的会话，并区分**为什么无效**。
 * 🔴 reason 必须精确：前端要靠它把「登录过期」和「账号在别处登录」说成两句不同的话 ——
 *    混成一句「未登录」会让用户反复登录反复被踢，却完全看不出原因。
 * @returns {{user: object|null, reason: ''|'NO_TOKEN'|'EXPIRED'|'NO_USER'|'REPLACED'}}
 */
/**
 * 取本次请求携带的会话令牌：优先 Cookie，其次 `Authorization: Bearer`。
 *
 * 🔴 为什么要支持 Bearer（3.3.2）：桌面版走授权码换令牌，令牌存在系统安全存储里，
 *    它**不是浏览器**，没有 Cookie 罐。让桌面自己拼 `Cookie:` 头能用但语义错乱
 *    （Cookie 的 SameSite/Secure 规则对它没意义），而 Bearer 是 HTTP 客户端的正道。
 * 🔴 收 Bearer 不引入 CSRF 面：浏览器不会自动附带 Authorization 头，
 *    攻击者伪造的跨站请求带不上令牌；Cookie 那条路仍靠 SameSite=Lax。
 */
function readSessionToken(req) {
  const fromCookie = parseCookies(req)[SESSION_COOKIE]
  if (fromCookie) return fromCookie
  const auth = String(req.headers.authorization || '')
  return auth.startsWith('Bearer ') ? auth.slice(7).trim() : ''
}

function authCheck(req) {
  const token = readSessionToken(req)
  if (!token) return { user: null, reason: 'NO_TOKEN', session: null }
  const verified = verifySessionToken(token, SECRET)
  if (!verified) return { user: null, reason: 'EXPIRED', session: null }
  const u = findById(verified.uid)
  if (!u) return { user: null, reason: 'NO_USER', session: null }
  // 3.3.2：多会话。按**令牌摘要**查会话表（不按 sid 查）—— 旧令牌里没有 sid，
  // 但它们迁移进表时也写了摘要，所以「摘要」是唯一能同时覆盖新旧两种令牌的键。
  const r = checkSession(u.id, { token, tokenHash: hashToken(token, SECRET) })
  if (!r.session) return { user: null, reason: r.reason, session: null }
  return { user: u, reason: '', session: r.session }
}

function authUser(req) {
  return authCheck(req).user
}

/**
 * 401 的 code：前端据此分流提示文案。
 * 🔴 只保留两个对外 code（前端已有对应文案）：
 *    · `REVOKED` → 被撤销（在别的设备上退出/被重置密码）⇒ 沿用「已在别处登录」这句；
 *    · 其余（到期 / 无令牌 / 用户没了）⇒ 「登录已过期」。
 *    新增第三个 code 只会让老前端落到默认分支，反而说不清原因。
 */

/**
 * 只建会话、不种 Cookie（网页与桌面共用）。
 * 桌面版要走「授权码换令牌」，令牌是**写进响应体**给桌面存的，不能靠 Cookie。
 * @returns {{ ok: true, token: string, sid: string, limitExceeded: boolean, activeCount: number }
 *          | { ok: false, code: string, activeCount?: number }}
 */
function createSessionFor(req, uid, kind = 'web') {
  const now = Date.now()
  const sid = randomBytes(16).toString('base64url')
  const token = signSession(uid, sid, now + SESSION_TTL_MS, SECRET)
  const r = openSession(uid, { sid, tokenHash: hashToken(token, SECRET), kind, label: deviceLabel(req), now })
  if (!r.ok) return { ok: false, code: r.code, activeCount: r.activeCount }
  return { ok: true, token, sid, limitExceeded: !!r.limitExceeded, activeCount: r.activeCount ?? 0 }
}

/**
 * 签发一条会话（3.3.2 · 多设备）+ 种 Cookie。
 *
 * 与旧实现的区别：**不再覆盖其他设备的会话**。每次登录新增一行，各设备可单独撤销。
 * 软上限（10）时仍然放行，只把 `limitExceeded` 交给界面提示撤销；硬上限（20）才拒绝。
 * @returns {{ ok: true, cookie: string, limitExceeded: boolean, activeCount: number }
 *          | { ok: false, code: string, activeCount?: number }}
 */
function issueSession(req, uid, kind = 'web') {
  const r = createSessionFor(req, uid, kind)
  if (!r.ok) return r
  // 直连 http 时不加 Secure（否则浏览器直接丢弃 Cookie）；走 https 反代时自动加
  return {
    ok: true,
    cookie: buildCookie(SESSION_COOKIE, r.token, { maxAge: SESSION_TTL_MS, secure: isHttps(req) }),
    limitExceeded: r.limitExceeded,
    activeCount: r.activeCount,
  }
}


// 3.5.3 · P2：认证领域路由外抽到 authApi.mjs。注入本文件持有的会话/密钥/Cookie/统计闭包
// （它们捕获 boot 期的 SECRET 与模块状态）；纯 lib 函数由 authApi 直接 import（同一单例）。
// 公开段先于下面的公共 authCheck，鉴权段（登录设备）在 community/v2 之后 —— 顺序与副作用不变。
const authApi = createAuthApi({
  authCheck, issueSession, createSessionFor, publicUser,
  clearCookie, clearGuestCookie, recordStat, sessionCode,
  V2_ROOT, APP,
  // 3.9.1：退出登录 / 撤销会话时同步断开该账号的 SSE（网页版换号的唯一隔离手段）
  revokeStream: (uid) => { if (streamHub) streamHub.revoke(uid) },
})



// ---------- API ----------
/**
 * 状态变更请求的同源校验（3.3.2 · 规划 §4「CSRF/Origin 防护」）。
 *
 * 🔴 只查**写方法**：GET/HEAD 不改状态，cookie 的 SameSite=Lax 也不会随跨站写请求发出。
 * 🔴 带 `Authorization: Bearer` 的请求直接放行：浏览器不会自动附带这个头，天然没有 CSRF 面
 *    （桌面同步走这条）。
 * 🔴 Origin/Referer 都没有时放行：那是 curl / 自检脚本 / 非浏览器客户端，
 *    而"浏览器自动带 Cookie"的前提本来就不成立。
 * 🔴 反向代理若改写了 Host，需要 `YFE_TRUST_PROXY=1` 才会比对 `x-forwarded-host`；
 *    特殊来源可用 `YFE_TRUSTED_ORIGINS`（逗号分隔）显式放行。
 */
function sameOriginWriteOk(req) {
  const method = String(req.method || '').toUpperCase()
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return true
  if (String(req.headers.authorization || '').startsWith('Bearer ')) return true

  const host = String(req.headers.host || '')
  if (!host) return false
  const trusted = String(process.env.YFE_TRUSTED_ORIGINS || '')
    .split(',').map((s) => s.trim()).filter(Boolean)
  const proxied = process.env.YFE_TRUST_PROXY === '1' ? String(req.headers['x-forwarded-host'] || '') : ''
  const accept = (value) => {
    let u
    try { u = new URL(String(value)) } catch { return false }
    if (trusted.includes(u.origin)) return true
    if (u.host === host) return true
    return !!proxied && u.host === proxied
  }

  const origin = req.headers.origin
  if (origin) return accept(origin)
  const referer = req.headers.referer
  if (referer) return accept(referer)
  return true
}

async function handleApi(req, res, url) {
  if (!sameOriginWriteOk(req)) {
    return sendJSON(res, 403, { ok: false, error: '请求来源不被信任（Origin/Referer 与本站不一致）' })
  }
  const path = url.split('?')[0]
  const qs = new URLSearchParams(url.split('?')[1] || '')
  const ip = clientIp(req)

  // ---- 认证领域（公开段）：注册/登录/退出/重置/激活/当前用户/ping/桌面授权交换 ----
  // 3.5.3 · P2 外抽到 authApi.mjs；先于下面的公共 authCheck，未匹配返回 false 继续后续分派。
  if (await authApi.handlePublic({ req, res, path, ip })) return

  // ---- 以下全部需要登录 ----
  // 🔴 用 authCheck 而非 authUser：reason 要传给 401 的 code，前端靠它区分
  //    「登录过期」与「账号在别处登录」两句提示（WEB-02 单会话）。
  const chk = authCheck(req)
  const user = chk.user

  // ---- 投稿广场（3.5.0）----
  // 🔴 必须先于「要求登录」的分支：广场浏览在未登录时也要能看（规划 §2.1）。
  //    权限判定全部在 communityApi 内部按 route 各自做，这里只把会话结果交给它。
  if (path === '/api/community' || path.startsWith('/api/community/')) {
    if (!communityApi) return sendJSON(res, 503, { ok: false, code: 'UNAVAILABLE', error: '社区服务未就绪' })
    // 可选上下文只用于阻止旧页面与共享 Cookie 所代表的账号不一致；
    // 它不是鉴权凭据，权限仍以服务端校验的会话为准，旧客户端可不发送。
    const expectedAccount = req.headers['x-yfe-account-context']
    if (typeof expectedAccount === 'string' && expectedAccount !== (user?.id || 'guest')) {
      return sendJSON(res, 409, { ok: false, code: 'ACCOUNT_CONTEXT_CHANGED', error: '账号已在其他页面切换，请刷新页面后重试；当前输入不会提交。' })
    }
    try {
      return await communityApi.handle({ req, res, path, qs, user, authReason: chk.reason, ip })
    } catch (e) {
      if (e && (e.code === 'COMMUNITY_COMMENTS_LOST' || e.code === 'COMMENTS_META_WRITE_FAILED' || e.code === 'COMMUNITY_COMMENTS_WRITE_FAILED' || e.code === 'COMMUNITY_ANON_UNAVAILABLE')) {
        if (!res.headersSent) return sendJSON(res, 503, { ok: false, code: e.code, error: e.message })
      }
      throw e
    }
  }

  // ---- 项目版本服务 v2（3.3.2 · P2）----
  // 🔴 先鉴权再过路由：未登录的请求一个字节都不该被写进磁盘。
  //    上传对象是流式的（req 直接交给 store），所以这层挡在读取请求体之前是必须的。
  if (path.startsWith('/api/v2/')) {
    if (!user) return sendJSON(res, 401, { ok: false, error: '未登录', code: sessionCode(chk.reason) })
    // 🔴 云同步资格：与「能否登录/能否参与社区」完全分离（规划 §3、§9.1）
    if (!cloudSyncAllowed(user)) return syncDenied(res)
    const handled = await handleV2({ req, res, path, qs, user, v2Root: V2_ROOT })
    if (handled) return
  }

  // ---- 认证领域（鉴权段）：登录设备管理 ----
  // 3.5.3 · P2 外抽到 authApi.mjs；在 community/v2 之后、data/blob 之前，user/chk 由上面传入。
  if (await authApi.handleSessions({ req, res, path, user, chk })) return

  // ---- 整库读写（契约与便携版一致）----
  if (path === '/api/data') {
    if (!user) return sendJSON(res, 401, { ok: false, error: '未登录', code: sessionCode(chk.reason) })
    if (!cloudSyncAllowed(user)) return syncDenied(res)

    if (req.method === 'GET') {
      try {
        const r = readUserData(user.id)
        res.setHeader('ETag', r.revision)
        if (r.missing) return sendJSON(res, 404, { ...r, path: userDataFile(user.id) })
        return sendJSON(res, 200, { ...r, path: userDataFile(user.id) })
      } catch { return sendJSON(res, 500, { ok: false, error: '云端数据读取失败，未授权覆盖原文件' }) }
    }

    // PUT（便携版常规写盘）与 POST（beforeunload 的 sendBeacon）都要接受
    if (req.method === 'PUT' || req.method === 'POST') {
      // 🔴 3.3.2 旧路径门禁：账号一旦迁到项目级协议，整库覆盖必须停掉。
      //    放在读体之前 —— 被拒的请求不该先在内存里缓冲几十 MB（也不该写进磁盘）。
      //    读（GET）照常放行：用户升级前要靠它导出自己的东西。
      const gate = readLegacyGate(V2_ROOT, user.id)
      if (gate.blocked) return sendJSON(res, 409, legacyBlockedPayload(gate))
      let buf
      try {
        buf = await readBody(req, MAX_BODY)
      } catch (e) {
        if (e && e.code === 'BODY_TOO_LARGE') {
          return sendJSON(res, 413, { ok: false, error: `数据超过单次上限（${Math.round(MAX_BODY / 1048576)} MB）` })
        }
        return sendJSON(res, 400, { ok: false, error: '请求体读取失败' })
      }
      if (!buf.length) return sendJSON(res, 400, { ok: false, error: '空数据被拒绝' })

      const text = buf.toString('utf8')
      let parsed
      try { parsed = JSON.parse(text) } catch { return sendJSON(res, 400, { ok: false, error: '内容不是有效 JSON' }) }
      // 🔴 kind 必须校验：只查 stores 会放过「结构不完整但能解析」的载荷
      //    （例如一次误发的空对象 `{}` 之外的畸形数据）。口径与 importGuestData /
      //    importDesktopData 一致 —— 三端数据契约靠这个字面量识别，漏一处就等于开了一个
      //    「能把用户整库写成残缺结构」的后门。
      if (!parsed || typeof parsed !== 'object' || typeof parsed.stores !== 'object') {
        return sendJSON(res, 400, { ok: false, error: '数据结构无效（缺少 stores）' })
      }
      if (parsed.kind !== 'portable-data') {
        return sendJSON(res, 400, { ok: false, error: '数据格式不是本软件的数据文件（缺少 kind 标识）' })
      }

      // 配额：新整库 + 现有外置数据（blobs）不得超过配额
      const currentData = existsSync(userDataFile(user.id)) ? statSync(userDataFile(user.id)).size : 0
      const blobsBytes = Math.max(0, usageOf(user.id) - currentData)
      const incoming = buf.length
      if (incoming + blobsBytes > user.quotaBytes) {
        const fmt = (b) => (b >= 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`)
        return sendJSON(res, 413, {
          ok: false,
          error: `存储空间不足：本次写入后约 ${fmt(incoming + blobsBytes)}，配额 ${fmt(user.quotaBytes)}`,
          quotaBytes: user.quotaBytes,
          usedBytes: incoming + blobsBytes,
        })
      }

      try {
        const result = await writeUserData(user.id, text, req.headers['if-match'], () => {
          const fresh = authCheck(req)
          return fresh.user?.id === user.id ? null : sessionCode(fresh.reason)
        })
        if (result.revision) res.setHeader('ETag', result.revision)
        if (!result.ok) return sendJSON(res, result.status, result)
        setUsedBytes(user.id, incoming + blobsBytes)
        return sendJSON(res, 200, result)
      } catch (e) {
        console.error('[data] 写入失败', user.name, e instanceof Error ? e.message : e)
        return sendJSON(res, 500, { ok: false, error: '服务器写入失败，请稍后重试' })
      }
    }
    return sendJSON(res, 405, { ok: false, error: 'Method Not Allowed' })
  }

  // ---- 外置大块数据 ----
  if (path === '/api/blob' || path === '/api/blob/list') {
    if (!user) return sendJSON(res, 401, { ok: false, error: '未登录', code: sessionCode(chk.reason) })
    if (!cloudSyncAllowed(user)) return syncDenied(res)
    const store = qs.get('store') || ''

    if (path === '/api/blob/list' && req.method === 'GET') {
      const r = listBlobs(user.id, store)
      if (!r.ok) return sendJSON(res, 400, { ok: false, error: 'store 不允许' })
      return sendJSON(res, 200, { ok: true, ids: r.ids })
    }

    if (path === '/api/blob') {
      const id = qs.get('id') || ''
      if (!id) return sendJSON(res, 400, { ok: false, error: '缺少 id' })

      if (req.method === 'GET') {
        const r = readBlob(user.id, store, id)
        if (!r.ok) return sendJSON(res, 400, { ok: false, error: 'store 不允许' })
        if (r.missing) return sendJSON(res, 404, { ok: false, error: '不存在' })
        return sendJSON(res, 200, { ok: true, value: r.value })
      }
      if (req.method === 'PUT' || req.method === 'POST') {
        const gate = readLegacyGate(V2_ROOT, user.id)
        if (gate.blocked) return sendJSON(res, 409, legacyBlockedPayload(gate))
        let value
        try { value = await readJSONBody(req, MAX_BODY) } catch { return sendJSON(res, 400, { ok: false, error: '请求格式错误' }) }
        const r = await writeBlob(user.id, store, id, value)
        if (!r.ok) return sendJSON(res, 400, { ok: false, error: 'store 不允许' })
        setUsedBytes(user.id, usageOf(user.id))
        return sendJSON(res, 200, { ok: true })
      }
      if (req.method === 'DELETE') {
        // 🔴 删除也算写：迁到项目级之后，旧客户端的删除会与新版本互不知情地打架
        const gate = readLegacyGate(V2_ROOT, user.id)
        if (gate.blocked) return sendJSON(res, 409, legacyBlockedPayload(gate))
        const r = deleteBlob(user.id, store, id)
        if (!r.ok) return sendJSON(res, 400, { ok: false, error: 'store 不允许' })
        setUsedBytes(user.id, usageOf(user.id))
        return sendJSON(res, 200, { ok: true })
      }
      return sendJSON(res, 405, { ok: false, error: 'Method Not Allowed' })
    }
  }

  return sendJSON(res, 404, { ok: false, error: '接口不存在' })
}

// ---------- 服务器 ----------
const server = createServer((req, res) => {
  const started = Date.now()
  const url = req.url || '/'

  res.on('finish', () => {
    // 静态资源不记日志，否则 journal 会被 65 个 chunk 刷满
    if (url.startsWith('/api/') || res.statusCode >= 400) {
      console.log(`${req.method} ${res.statusCode} ${Date.now() - started}ms ${url.slice(0, 120)}`)
    }
  })

  if (req.method !== 'GET' && req.method !== 'HEAD' && !req.url?.startsWith('/api/')) {
    return sendText(res, 405, 'Method Not Allowed')
  }

  if (url.startsWith('/api/')) {
    handleApi(req, res, url).catch((e) => {
      console.error('[api] 未捕获异常', e)
      if (!res.headersSent) sendJSON(res, 500, { ok: false, error: '服务器内部错误' })
      else res.destroy()
    })
    return
  }

  const [pathOnly] = url.split('?')

  // 静态资源：直接发（无需登录）
  const abs = resolveSafe(pathOnly)
  if (!abs) return sendText(res, 403, 'Forbidden')

  // ---- 页面级路由：必须**先于**静态/HTML 判定 ----
  // 🔴 这两个路径没有扩展名、也不存在于磁盘上，若放到后面的 HTML 分支里，
  //    会被「静态文件找不到 ⇒ 404」提前拦掉（实测 curl 直接拿到 404）。
  if (pathOnly === '/guest') {
    res.writeHead(302, { Location: '/', 'Set-Cookie': guestCookie(req), 'Cache-Control': 'no-store' })
    return res.end()
  }
  if (pathOnly === '/login') {
    // 从游客切回账号：清掉知情标记，让登录页重新出现
    const u = authUser(req)
    const setCookies = [clearGuestCookie(req)]
    if (u) setCookies.push(clearCookie(req))
    res.writeHead(302, { Location: '/', 'Set-Cookie': setCookies, 'Cache-Control': 'no-store' })
    return res.end()
  }
  if (pathOnly === '/reset') {
    // 重置密码页（WEB-06：凭邀请码）。已登录的人不需要重置 ⇒ 直接回工作台，
    // 避免「在已登录状态下打开重置页」这种会让用户困惑的分支。
    const u = authUser(req)
    if (u) {
      res.writeHead(302, { Location: '/', 'Cache-Control': 'no-store' })
      return res.end()
    }
    const html = renderResetPage({})
    const body = Buffer.from(html, 'utf8')
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Length': body.length,
      'Cache-Control': 'no-store',
      'X-Frame-Options': 'SAMEORIGIN',
    })
    return res.end(req.method === 'HEAD' ? undefined : body)
  }
  if (pathOnly === '/auth/desktop') {
    // 桌面版发起授权：系统浏览器打开这里。已登录就直接签发一次性授权码并回跳回环地址；
    // 未登录则先把参数暂存到 httpOnly Cookie，登录完在 `/` 上自动续上 —— 不改前端一行代码。
    const parsed = parseDesktopRequest(new URLSearchParams(url.split('?')[1] || ''))
    if (!parsed.ok) return sendText(res, 400, `桌面登录参数无效（${parsed.error}）`)
    const u = authUser(req)
    if (u) {
      const { code } = issueCode({ uid: u.id, challenge: parsed.challenge, port: parsed.port })
      res.writeHead(302, {
        Location: desktopCallbackUrl(parsed.port, code, parsed.state),
        'Cache-Control': 'no-store',
        'Set-Cookie': clearDesktopPending(req),
      })
      return res.end()
    }
    res.writeHead(302, {
      Location: '/',
      'Cache-Control': 'no-store',
      'Set-Cookie': desktopPendingCookie(req, parsed),
    })
    return res.end()
  }
  if (pathOnly === '/logout') {
    // 退出登录：会话与游客标记一并清除，回到「登录页」这个真正的入口分流点。
    // 两条 cookie 都要清：只清会话的话，曾经点过「游客试用」的人会直接掉进游客模式，
    // 而不是回到登录页（用户会以为「退出后怎么还是这个界面」）。
    // 3.3.2：静态 /logout 也只退本设备（与 API 行为一致，避免两条路径语义打架）
    // 🔴 只调一次 authCheck：它带 touch 副作用（可能落盘），调两次等于一次请求写两遍 users.json。
    const chkOut = authCheck(req)
    if (chkOut.user && chkOut.session) revokeSessionById(chkOut.user.id, chkOut.session.sid)
    if (chkOut.user && streamHub) streamHub.revoke(chkOut.user.id)
    res.writeHead(302, {
      Location: '/',
      'Set-Cookie': [clearCookie(req), clearGuestCookie(req)],
      'Cache-Control': 'no-store',
    })
    return res.end()
  }

  const ext = extname(abs).toLowerCase()
  // 根路径是无条件页面入口（不靠 Accept 判断）：任何访客打 `/` 都应该看到登录页或工作台。
  // 其余「无扩展名」的路径才需要 Accept: text/html —— 否则 /etc/passwd 这类探测请求
  // 也会拿到 200 首页（安全扫描记软 404，日志也失真）。
  const isRoot = pathOnly === '/' || pathOnly === ''
  const isHtmlRequest = ext === '.html' || isRoot
    || (!ext && String(req.headers.accept || '').includes('text/html'))

  if (!isHtmlRequest) {
    if (serveFile(req, res, abs, ext)) return
    return sendNotFound(req, res, pathOnly)
  }

  // ---- HTML：未登录给登录页，已登录给注入后的 index.html，游客给游客版 ----
  const cookies = parseCookies(req)
  const user = authUser(req)
  const isGuest = !user && cookies[GUEST_COOKIE] === '1'

  // 桌面授权续上：刚在浏览器里登录完，且此前从 /auth/desktop 带了待授权参数过来
  const pendingDesktop = decodePending(cookies[DESKTOP_PENDING_COOKIE])
  if (user && pendingDesktop) {
    const { code } = issueCode({ uid: user.id, challenge: pendingDesktop.challenge, port: pendingDesktop.port })
    res.writeHead(302, {
      Location: desktopCallbackUrl(pendingDesktop.port, code, pendingDesktop.state),
      'Cache-Control': 'no-store',
      'Set-Cookie': clearDesktopPending(req),
    })
    return res.end()
  }

  if (!user && !isGuest) {
    // 只在根路径与「无扩展名」的路径上给登录页；/assets 之类不会走到这里
    if (pathOnly === '/' || !ext) {
      const html = renderAuthPage({ mode: REGISTER_MODE })
      recordStat('visit_loginpage')
      const body = Buffer.from(html, 'utf8')
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Length': body.length,
        'Cache-Control': 'no-store',
        'X-Frame-Options': 'SAMEORIGIN',
      })
      return res.end(req.method === 'HEAD' ? undefined : body)
    }
    return sendText(res, 401, 'Unauthorized')
  }

  // user 为 null 时 renderIndex 走游客分支（不注入 __YFE_PORTABLE__ ⇒ 前端用 IndexedDB）
  const html = renderIndex(user)
  recordStat(user ? 'visit_cloud' : 'visit_guest')
  const body = Buffer.from(html, 'utf8')
  res.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-cache, must-revalidate',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'SAMEORIGIN',
  })
  res.end(req.method === 'HEAD' ? undefined : body)
})

/**
 * 维护定时任务：回收站到期清理（30 天）+ 历史版本裁剪（最近 20 版 + 每日 1 版）
 * + 无人引用的对象回收（24h 宽限）。
 *
 * 环境变量：
 *   · `YFE_SCHEDULER=off`              关掉（自检/临时排障用）
 *   · `YFE_SCHEDULER_INTERVAL_H=6`     间隔小时（最小 1）
 *   · `YFE_SCHEDULER_FIRST_DELAY_S=300` 首轮延迟秒
 *
 * 🔴 默认**开着**：这两件事不做就会出事（配额被看不见的项目占着、盘只增不减），
 *    而"默认关、等运维想起来手动跑"在本项目的历史里等于永远不跑。
 */
const MAINT = (() => {
  if (String(process.env.YFE_SCHEDULER || '').toLowerCase() === 'off') return null
  const hours = Number(process.env.YFE_SCHEDULER_INTERVAL_H || 0)
  const delayS = Number(process.env.YFE_SCHEDULER_FIRST_DELAY_S || 0)
  return createScheduler({
    v2Root: V2_ROOT,
    intervalMs: hours > 0 ? Math.max(1, hours) * 3600_000 : DEFAULT_INTERVAL_MS,
    firstDelayMs: delayS >= 0 ? delayS * 1000 : undefined,
    // 🔴 必须显式接上输出：`createScheduler` 的默认 log 是空函数（模块本身不该直接 console），
    //    忘了接就等于"任务在跑但 journal 里一个字都没有"，排查时完全瞎（第一版就漏了）
    log: (line) => console.log(line),
  })
})()
if (!MAINT) console.log('[maint] 已按 YFE_SCHEDULER=off 关闭维护任务')

server.listen(PORT, HOST, () => {
  console.log(`[yfe-web] listening on http://${HOST}:${PORT}`)
  console.log(`[yfe-web] www=${WWW_DIR} data=${DATA_DIR} quota=${(DEFAULT_QUOTA / 1048576).toFixed(0)}MB mode=${REGISTER_MODE}`)
  // 实时推送是否开启要能一眼看到：出问题时第一句排查就是「开关是不是被关过」
  console.log(`[yfe-web] community stream=${streamHub && streamHub.enabled ? 'on' : 'off'} max=${streamHub ? streamHub.config.maxConnections : 0}`)
  if (MAINT) MAINT.start()
})

for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, () => {
    console.log(`[yfe-web] ${sig} received, shutting down`)
    if (MAINT) MAINT.stop()
    // 🔴 先广播 `close` 再关服务：客户端据此按退避重连，而不是把"服务端下线"当成网络抖动
    if (streamHub) streamHub.close()
    server.close(() => process.exit(0))
    setTimeout(() => process.exit(0), 3000)
  })
}
