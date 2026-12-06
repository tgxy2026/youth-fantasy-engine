// ============ 网页服务端 · 静态资源与 404（从 index.mjs 拆出）============
import { createReadStream, statSync } from 'node:fs'
import { join, extname, normalize, sep } from 'node:path'
import { createGzip } from 'node:zlib'
import { pipeline } from 'node:stream'
import { WWW_DIR } from './config.mjs'
import { escapeForHtml } from './webPages.mjs'

// ---------- 静态资源 ----------
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.avif': 'image/avif', '.ico': 'image/x-icon',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8', '.map': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
}
const COMPRESSIBLE = new Set(['.html', '.js', '.mjs', '.css', '.json', '.svg', '.txt', '.map'])
const GZIP_MIN_BYTES = 1024

/** 白名单式前缀断言：规范化后必须仍在 WWW_DIR 之内 */
export function resolveSafe(urlPath) {
  let rel
  try { rel = decodeURIComponent(urlPath) } catch { return null }
  rel = rel.replace(/[\\/]+/g, '/')
  if (rel.includes('\0')) return null
  const abs = normalize(join(WWW_DIR, rel))
  const base = normalize(WWW_DIR)
  if (abs !== base && !abs.startsWith(base.endsWith(sep) ? base : base + sep)) return null
  return abs
}

/**
 * 404 页面（WEB-15）。
 * 🔴 原来是一句纯文本 `Not Found` —— 访客手误打错地址、或从旧分享链接进来时，
 *    看到一句英文技术术语会直接关掉。现在给一句人话 + 回首页的入口。
 *    做成 HTML 而不复用 index.html：404 时加载整个 SPA 是浪费（用户不会在这里操作）。
 */
function notFoundPage(path) {
  const safe = escapeForHtml(String(path || '').slice(0, 120))
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex">
<title>页面不存在 · 青春幻想引擎</title>
<style>
body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px;
  background:#f7f4ee;color:#2c2c2a;font-family:system-ui,-apple-system,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif}
.card{width:100%;max-width:420px;background:#fff;border:1px solid #e8e1d5;border-radius:14px;padding:32px 28px;text-align:center}
h1{margin:0 0 10px;font-size:19px;font-weight:600;color:#1f1d1a;letter-spacing:.04em}
p{margin:0 0 6px;font-size:13px;line-height:1.8;color:#6b6459}
code{display:block;margin:12px 0 20px;padding:8px 10px;font-size:12px;color:#8a8278;
  background:#f6f2ea;border-radius:7px;word-break:break-all}
a{display:inline-block;padding:9px 22px;font-size:13px;color:#fff;background:#8a6d1f;border-radius:8px;text-decoration:none;letter-spacing:.05em;transition:background .15s}
a:hover{background:#755c19}
</style></head><body><div class="card">
<h1>这个页面不存在</h1>
<p>可能是地址输错了，或者旧版本的分享链接已失效。</p>
<code>${safe}</code>
<a href="/">回到首页</a>
</div></body></html>`
}

export function sendNotFound(req, res, path) {
  const body = Buffer.from(notFoundPage(path), 'utf8')
  res.writeHead(404, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  })
  res.end(req.method === 'HEAD' ? undefined : body)
}

/**
 * 静态文件的缓存口径（3.6.2 收尾修正）。
 *
 * 🔴 判据只能是「文件名里有没有内容哈希」，不能只看"是不是 index.html"。
 *    2026-11-21 线上实测：`/version.json` 被发了 `public, max-age=31536000, immutable`。
 *    清单文件名永远不变 ⇒ 浏览器一年内都不回源 ⇒ 网页版「有新版本，刷新以应用」读到的
 *    永远是打开页面那天的旧清单，提示等于被关掉（而且清缓存才恢复，用户根本不会想到）。
 *    只有 Vite 产出的 `assets/<name>-<hash>.js` 这类才能 immutable —— 内容变则文件名变。
 */
function cacheControlFor(abs, isIndex) {
  // ① 壳：每次回源验证（允许存副本，304 省流量）
  if (isIndex) return 'no-cache, must-revalidate'
  // ② 版本清单：客户端靠它判断"线上换版了没"，必须每次现取
  if (abs.endsWith(sep + 'version.json')) return 'no-cache, must-revalidate'
  // ③ 带内容哈希的构建产物：永久缓存
  if (abs.includes(sep + 'assets' + sep)) return 'public, max-age=31536000, immutable'
  // ④ 其余（图标、字体、favicon…）文件名不带哈希 —— 短期缓存，不能 immutable
  return 'public, max-age=86400'
}

function baseHeaders(abs, ext, isIndex) {
  const headers = {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'SAMEORIGIN',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Cache-Control': cacheControlFor(abs, isIndex),
  }
  /**
   * 版本清单**允许任意源读取**（跨域更新的唯一一处例外）。
   *
   * 🔴 2026-11-24 便携版验收实测：便携版在 `http://127.0.0.1:<port>` 起页面，
   *    桌面版 renderer 也在 `file://` / 自定义协议里跑，两者都会 fetch 本清单做更新检查；
   *    不给 `Access-Control-Allow-Origin` 时浏览器按 CORS 拦掉，控制台留 pageerror，
   *    而回落路 Gitee 有 403 限流 ⇒ 这两端的「检查更新」长期只剩一条不稳的路。
   *    清单本身是公开只读文件（版本号、产物直链、sha256），**不含任何用户数据**，
   *    加 `*` 不泄露任何东西；其余静态文件仍保持不给跨域。
   */
  if (abs.endsWith(sep + 'version.json')) headers['Access-Control-Allow-Origin'] = '*'
  return headers
}

export function serveFile(req, res, abs, ext) {
  let st
  try { st = statSync(abs) } catch { return false }
  if (!st.isFile()) return false

  const isIndex = abs.endsWith(sep + 'index.html')
  const headers = baseHeaders(abs, ext, isIndex)
  headers['Last-Modified'] = st.mtime.toUTCString()

  const inm = req.headers['if-modified-since']
  if (inm) {
    const since = Date.parse(inm)
    if (!Number.isNaN(since) && Math.floor(st.mtimeMs / 1000) <= Math.floor(since / 1000)) {
      res.writeHead(304, headers)
      res.end()
      return true
    }
  }

  const wantGzip = COMPRESSIBLE.has(ext) && st.size >= GZIP_MIN_BYTES
    && /\bgzip\b/.test(String(req.headers['accept-encoding'] || ''))
  if (wantGzip) headers['Content-Encoding'] = 'gzip'
  else headers['Content-Length'] = st.size

  res.writeHead(200, headers)
  if (req.method === 'HEAD') { res.end(); return true }

  const stream = createReadStream(abs)
  if (wantGzip) {
    pipeline(stream, createGzip(), res, (err) => {
      if (err && err.code !== 'ERR_STREAM_PREMATURE_CLOSE') console.error('[static]', err.message)
    })
  } else {
    stream.pipe(res)
    stream.on('error', () => res.destroy())
  }
  return true
}
