// ============ 便携服务 · 静态资源托管（3.8.4 · F1/F5 从 portable-server.mjs 拆出）============
'use strict'

import fs from 'node:fs'
import path from 'node:path'

export const PORTABLE_MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.woff': 'font/woff',
  '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.map': 'application/json; charset=utf-8',
}

/** 往 index.html 注入便携标记（供前端 `PORTABLE` 判定，见 fileBackend.ts） */
function injectPortableFlag(html, port) {
  const flag = `<script>window.__YFE_PORTABLE__={apiBase:''};window.__YFE_PORTABLE_PORT__=${port};</script>`
  if (html.includes('</head>')) return html.replace('</head>', `${flag}</head>`)
  return flag + html
}

/**
 * 把 URL 路径解析成 dist 内的真实文件路径；越界返回 null。
 * 🔴 路径穿越防护：`path.normalize` 之后必须仍以 DIST_DIR 开头（`..%2f` 之类也要挡住）。
 * 🔴 `decodeURIComponent` 对**畸形百分号编码**（如 `/%`、`/%E0%A4%A`）会抛 `URIError` ——
 *    实测确认。它不是"构造不出来的输入"：浏览器/爬虫/手工输错都会产生。原先没兜住 ⇒
 *    一个异常直接把整个服务进程打挂（作者正在写的稿子因此丢窗口）。改为解码失败即拒绝。
 */
export function resolvePortableStatic(distDir, urlPath) {
  let p
  try {
    p = decodeURIComponent(urlPath.split('?')[0])
  } catch {
    return null
  }
  if (p === '/' || p === '') p = '/index.html'
  const abs = path.normalize(path.join(distDir, p))
  const rel = path.relative(distDir, abs)
  if (rel.startsWith('..') || path.isAbsolute(rel)) return null
  return abs
}

/**
 * 创建静态资源处理器。所有异常只影响本次请求，不允许掀翻服务进程。
 * @param {{ distDir: string; getPort: () => number; injectHtml?: (html: string, port: number) => string }} options
 */
export function createPortableStaticHandler({ distDir, getPort, injectHtml = injectPortableFlag }) {
  return function handleStatic(req, res, url) {
    // 🔴 整段兜底：`statSync` / `readFileSync` 都可能因路径异常、文件被占用、权限问题抛错，
    //    与上面畸形 URL 编码同理 —— 这里任何一个异常都会掀翻整个服务进程。兜住后只影响这一次请求。
    try {
      const abs = resolvePortableStatic(distDir, url)
      if (!abs || !fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
        // SPA 兜底：未知路径（含被 resolveStatic 拒绝的畸形 URL）回 index.html
        const idx = path.join(distDir, 'index.html')
        if (fs.existsSync(idx)) {
          const html = injectHtml(fs.readFileSync(idx, 'utf8'), getPort())
          res.writeHead(200, { 'Content-Type': PORTABLE_MIME['.html'], 'Cache-Control': 'no-store' })
          return res.end(html)
        }
        res.writeHead(404); return res.end('Not Found')
      }
      const ext = path.extname(abs).toLowerCase()
      if (ext === '.html') {
        const html = injectHtml(fs.readFileSync(abs, 'utf8'), getPort())
        res.writeHead(200, { 'Content-Type': PORTABLE_MIME['.html'], 'Cache-Control': 'no-store' })
        return res.end(html)
      }
      res.writeHead(200, {
        'Content-Type': PORTABLE_MIME[ext] || 'application/octet-stream',
        // 静态资源（带 hash 文件名）可长缓存；index.html 已单独 no-store
        'Cache-Control': ext === '.map' ? 'no-store' : 'public, max-age=31536000',
      })
      fs.createReadStream(abs).pipe(res)
    } catch (e) {
      try {
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' })
        res.end('静态资源读取失败：' + (e instanceof Error ? e.message : String(e)))
      } catch { /* 连接已断，无从回复 */ }
    }
  }
}
