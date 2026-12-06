// ============ 网页服务端 · 会话 / Cookie / 统计小助手（从 index.mjs 拆出）============
import { appendFileSync, mkdirSync } from 'node:fs'
import {
  SESSION_TTL_MS, SESSION_COOKIE, GUEST_COOKIE, GUEST_COOKIE_TTL_MS,
} from './config.mjs'
import { sendJSON, buildCookie } from './http.mjs'
import { DESKTOP_PENDING_COOKIE, DESKTOP_PENDING_TTL_MS, encodePending } from './desktopAuth.mjs'

export const sessionCode = (reason) => (reason === 'REVOKED' ? 'SESSION_REPLACED' : 'SESSION_EXPIRED')

export const isHttps = (req) => req.headers['x-forwarded-proto'] === 'https'

// ---------- 访问统计（WEB-17 · 方案 E：最小自研计数） ----------
//
// 【为什么不用第三方】自托管 umami/plausible 在这台 1.7 GB 内存的机器上跑不动；
// 百度统计/GA 要么带广告代码、要么国内访问不稳，且都要往页面里插第三方脚本。
// 这里只追加一行极短的日志，零依赖、零内存成本、数据全在自己手里。
//
// 🔴 **只记类型，不记 IP、不记用户名、不记任何路径参数**：
//    统计的目的是「有没有人来、来了会不会注册」，不需要知道是谁。
//    记了 IP 就等于把访客行为和个人挂上钩，那份隐私成本不值这几行日志。
// 🔴 只在「有人访问页面」和「认证动作」时记，静态资源（65 个 chunk）一律不记 ——
//    否则一次刷新就刷出几十行，既拖慢 IO 也没信息量。
export const STATS_LOG = process.env.YFE_STATS || '/opt/yfe/logs/stats.log'
/** 本地日期（YYYY-MM-DD）。
 * 🔴 不能用 `toISOString().slice(0,10)`：那是 **UTC** 日期。服务器虽已设 Asia/Shanghai，
 *    但 UTC 与本地差 8 小时 ⇒ 本地凌晨 0–8 点的活动会被记成「昨天」，
 *    而汇总脚本按本地日期取数，这部分数据永远汇总不进去（静默丢失）。
 *    踩过一次：统计看着正常，其实每天最早那批访客全没被计入。 */
export function todayLocal() {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
export function recordStat(type) {
  try {
    mkdirSync(STATS_LOG.slice(0, STATS_LOG.lastIndexOf('/')), { recursive: true })
    appendFileSync(STATS_LOG, `${todayLocal()}\t${type}\n`)
  } catch { /* 统计失败绝不能影响主流程 */ }
}

/**
 * 设备标签：只留「浏览器 · 系统」这种最小信息。
 * 🔴 刻意**不存** IP、不存完整 UA 串：会话列表只需要让人认得出「这是我哪台机器」，
 *    存 IP 等于给一份泄漏即得的行为日志，收益远小于风险。
 */
export function deviceLabel(req) {
  const ua = String(req.headers['user-agent'] || '')
  const browser = /Edg\//.test(ua) ? 'Edge'
    : /OPR\//.test(ua) ? 'Opera'
      : /Chrome\//.test(ua) ? 'Chrome'
        : /Firefox\//.test(ua) ? 'Firefox'
          : /Safari\//.test(ua) ? 'Safari' : '浏览器'
  const os = /Windows/.test(ua) ? 'Windows'
    : /Android/.test(ua) ? 'Android'
      : /iPhone|iPad|iPod/.test(ua) ? 'iOS'
        : /Mac OS X/.test(ua) ? 'macOS'
          : /Linux/.test(ua) ? 'Linux' : ''
  return os ? `${browser} · ${os}` : browser
}

/** 桌面授权：把 code 送到回环地址。🔴 只跳 127.0.0.1，不跳 localhost/外网 */
export function desktopCallbackUrl(port, code, state) {
  return `http://127.0.0.1:${port}/callback?code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}`
}


export const clearCookie = (req) => buildCookie(SESSION_COOKIE, '', { maxAge: 0, secure: isHttps(req) })

/** 桌面待授权参数：httpOnly + 10 分钟，只给服务端读，页面脚本拿不到 */
export const desktopPendingCookie = (req, p) => buildCookie(DESKTOP_PENDING_COOKIE, encodePending(p), {
  maxAge: DESKTOP_PENDING_TTL_MS, secure: isHttps(req),
})
export const clearDesktopPending = (req) => buildCookie(DESKTOP_PENDING_COOKIE, '', { maxAge: 0, secure: isHttps(req) })

/** 游客「知情同意」标记：点了 /guest 才种下，一年有效 */
export const guestCookie = (req) => buildCookie(GUEST_COOKIE, '1', { maxAge: GUEST_COOKIE_TTL_MS, secure: isHttps(req) })
export const clearGuestCookie = (req) => buildCookie(GUEST_COOKIE, '', { maxAge: 0, secure: isHttps(req) })

export function publicUser(u) {
  return {
    name: u.name,
    id: u.id,
    quotaBytes: u.quotaBytes,
    usedBytes: u.usedBytes,
    createdAt: u.createdAt,
    // 3.5.0 · 云同步资格与社区角色是两件事：注册即能参与社区，同步要单独授予
    cloudSync: u.cloudSync !== false,
    role: u.role || 'user',
  }
}

/**
 * 云同步资格闸（3.5.0）。
 *
 * 🔴 为什么必须放在服务端：规划里「无激活码用户也能注册和参与社区」的前提，
 *    是**明确区分**「能登录」与「能同步作品」。前端隐藏入口只是提示，
 *    真正拦住未获资格账号的是这里；否则任何人都能直接 PUT /api/data 占用服务器配额。
 * 🔴 存量账号没有该字段 ⇒ 视为已授予：迁移不得静默降权（老用户的作品数据在云端）。
 *    新注册账号显式写 `cloudSync: false`，由运营按规则授予。
 */
export function cloudSyncAllowed(u) {
  return !!u && u.cloudSync !== false
}

export function syncDenied(res) {
  return sendJSON(res, 403, {
    ok: false,
    code: 'SYNC_NOT_GRANTED',
    error: '该账号尚未开通云端作品同步；社区投稿、评论与排行不受影响。',
  })
}
