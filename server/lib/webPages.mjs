// ============ 网页服务端 · 入口 HTML 渲染（从 index.mjs 拆出）============
import { readFileSync, existsSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { WWW_DIR } from './config.mjs'
import { GUEST_BANNER } from './guestNotice.mjs'
import { cloudSyncAllowed } from './sessionHelpers.mjs'

/**
 * 给 index.html 注入运行时标记。
 * 🔴 必须注入在 </head> 之前、且早于任何 module 脚本求值 —— 前端 `PORTABLE` 是
 *    **模块求值期**读取的常量，晚一步就永远是 false，整条存储链路会退回 IndexedDB。
 */
/**
 * 游客模式常驻告知条（注入到 </body> 前）。
 *
 * 🔴 为什么由服务端注入而不是前端组件：前端在游客模式（IndexedDB）下没有任何「数据在哪」的提示
 *    —— `decideDataDockView` 原先连数据坞都不渲染。这条 DOM 是**独立于 React 树**的最后一道防线：
 *    即使前端渲染失败，用户也能看到「数据只在本机」并找到注册入口。
 *    用户关掉后记在 localStorage，不会每次刷新都骚扰。
 */

export const escapeForHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
))

/**
 * 账号态「退出登录」入口 —— **2026-10-19 起不再由服务端注入**。
 *
 * 原先这里是一个 `position:fixed; bottom:16px` 的居中胶囊（账号 + 云端空间 + 退出），
 * 理由是"登录后 30 天会话、界面上原本没有登出入口，关掉就再也找不到退出"。
 * 但它**常驻**在正文区下方正中，进项目后既影响观感也挡东西。
 *
 * 现在退出入口由前端 `src/components/app/AccountExit.tsx` 渲染在两个位置：
 *   · 项目内  → 左侧栏「青春幻想引擎 / 小说创作工作台」右侧的空白
 *   · 项目首页 → 「创建示范项目 / 导入已有项目」那一排按钮
 * 账号名与「已用 / 配额」在左下角数据坞的 `WebDataBar` 里本来就有，不必重复。
 *
 * 🔴 保留 `__YFE_USER__` 注入（见 renderIndex）：前端要靠它判断"是不是网页云端账号"
 *    以及显示用量。别因为删了胶囊就把那段也删了。
 */

let indexCache = null
let indexCacheMtime = 0
/**
 * 读入口 HTML（带缓存，但**按 mtime 失效**）。
 *
 * 🔴 曾经是 `if (!indexCache)` 一次读进来就永不刷新 —— 发布新版本、把 dist 覆盖掉之后，
 *    只要进程没重启，服务端就一直在返回**旧 HTML**：旧 HTML 引用的是已被删掉的旧 JS 文件名，
 *    浏览器要么用 HTTP 缓存里的旧 JS（用户看到的是上一版界面，功能怎么改都不生效），
 *    要么直接 404 白屏。2026-10-31 实机验证就卡在这里：
 *    改完代码、构建成功、服务也重启过一次，页面上却还是旧逻辑，排查了很久。
 * @returns {{ html: string, changed: boolean }} changed 用于决定是否要读盘
 */
export function readIndexHtml() {
  const p = join(WWW_DIR, 'index.html')
  let mtime = 0
  try { mtime = statSync(p).mtimeMs } catch { mtime = 0 }
  const changed = !indexCache || mtime !== indexCacheMtime
  if (changed) {
    indexCache = existsSync(p) ? readFileSync(p, 'utf8') : '<!doctype html><p>前端产物缺失</p>'
    indexCacheMtime = mtime
  }
  return { html: indexCache, changed }
}

export function renderIndex(user) {
  const { html: source } = readIndexHtml()

  // 两种形态：
  //  · 已登录（云端存储）⇒ 注入 __YFE_PORTABLE__，前端走它已有的 HTTP StoreOps（接口即 /api/data）
  //  · 游客（本地存储）  ⇒ **绝不注入** __YFE_PORTABLE__，前端于是走 IndexedDB（DESKTOP/PORTABLE 皆 false）
  const script = user
    ? `<script>window.__YFE_WEB__=1;`
      + `window.__YFE_USER__=${JSON.stringify({
        id: user.id, name: user.name, quotaBytes: user.quotaBytes, usedBytes: user.usedBytes, cloudSync: cloudSyncAllowed(user),
      })};`
      + `try{var k='yfe:account-local:'+window.__YFE_USER__.id;var local=!window.__YFE_USER__.cloudSync||localStorage.getItem(k)==='1';if(!window.__YFE_USER__.cloudSync)localStorage.setItem(k,'1');window.__YFE_ACCOUNT_LOCAL__=local;}catch(_){window.__YFE_ACCOUNT_LOCAL__=!window.__YFE_USER__.cloudSync;}if(!window.__YFE_ACCOUNT_LOCAL__)window.__YFE_PORTABLE__={apiBase:""};</script>`
    // 🔴 游客也必须是「网页版」：`__YFE_WEB__` 决定前端是否把「便携版」字样换成「网页版」。
    //    漏注入的后果是游客看到「便携版不提供在线更新」「本机存储 ./data/…」——全是错的说法。
    : '<script>window.__YFE_GUEST__=1;window.__YFE_WEB__=1;</script>'

  const insertAt = source.includes('</head>') ? '</head>' : ''
  let html = insertAt ? source.replace(insertAt, `${script}</head>`) : script + source
  if (html.includes('</body>')) {
    // 🔴 2026-10-19：已登录用户**不再注入底部胶囊**（退出入口改到 Sidebar 左上角 / 项目首页按钮排，
    //    见 src/components/app/AccountExit.tsx）。游客提示照旧。
    const banner = user ? '' : GUEST_BANNER
    html = html.replace('</body>', `${banner}</body>`)
  }
  return html
}
