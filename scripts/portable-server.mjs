// ============ 便携版本地服务（scripts/portable-server.mjs）============
//
// 【它是什么】极简 Node 本地服务，为「U 盘便携版」提供三件事：
//   ① 静态托管前端产物（`dist/`）；
//   ② 数据读写 API（`GET/PUT /api/data`）—— 把整库 JSON 落盘到**应用目录内的 `./data`**；
//   ③ 自动打开系统默认浏览器到 `http://127.0.0.1:<port>`。
//
// 【为什么必须是「本地服务 + 浏览器客户端」，而不是单文件 HTML】
//   便携版硬性要求「项目数据跟脚本、源代码在**同一个文件夹内**」。
//   · 浏览器 IndexedDB 落在浏览器 profile，不跟随 U 盘 ⇒ 排除；
//   · File System Access API 需用户手势、仅在 Chromium、跨机权限重置 ⇒ 不满足「双击即用」；
//   · 浏览器里的 JS 又**不能直接写应用目录**。
//   ⇒ 唯一可行解：由 Node 服务落盘（它能写应用目录），浏览器只做客户端。这就是本文件。
//
// 【为什么不用老路（vite-plugin-singlefile）】
//   老便携版把 JS/CSS 全内联进单个 HTML，但数据仍走 FSA —— 同样不满足「同目录数据」。
//   且该插件已于 2.9.0 作为死依赖移除。故按「效果优先」重建（见 docs/归档/3.0/3.0-开发方案.md §9）。
//
// 【安全边界（本地服务的基本自觉）】
//   · **只绑 127.0.0.1**，不绑 0.0.0.0 —— 否则同局域网任何人都能读你的小说数据。
//   · 🔴 **校验 Host 头**：只绑 127.0.0.1 **挡不住 DNS rebinding** —— 恶意网页可以让受害者的
//     浏览器向 `127.0.0.1:<port>` 发请求（请求确实从本机发出，绑定检查放行），此时 Host 头是
//     `evil.com`。本服务无任何鉴权 ⇒ 不加这道校验，任意网页都能 GET 走你全部稿件、PUT 覆盖它。
//     故每个请求都查 Host 必须是 127.0.0.1 / localhost / [::1]（可带端口），否则 403。
//   · PUT 载荷上限（防误传超大内容把内存吃满），超限回 **413**（不直接断开，否则前端只看到
//     "fetch failed"，无法告诉作者「你的库太大了」）。
//   · 静态托管做**路径穿越**防护（.. 归一化后必须落在 dist 内）。
//   · 数据文件名固定，不接受客户端指定路径。
//
// 【用法】
//   node scripts/portable-server.mjs                 # 用默认端口（自动探测可用）
//   node scripts/portable-server.mjs --port 8765     # 指定端口
//   node scripts/portable-server.mjs --no-open       # 不自动开浏览器（CI / 排查用）
//   node scripts/portable-server.mjs --root <dir>    # 指定应用根目录（默认＝本脚本上一级）
'use strict'

import { createServer } from 'node:http'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync, renameSync, unlinkSync, statSync, createReadStream, realpathSync, copyFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn } from 'node:child_process'
import { randomBytes, createHash } from 'node:crypto'
// 3.4.3 · 连接模式服务 + Agent 可写工具宿主：与桌面主进程**共用同一份实现**
// （模式真源 / 独占所有权 / 配置 / 幂等账本 / 本地端点）。页面通过本服务的 /api/agent/* 轮询任务。
import { createPageQueue, sameOriginPage as isSameOriginAgentPage } from './agent-host/core.mjs'
import { createModeService, recoverConnectionFiles } from './agent-host/mode-service.mjs'
import { createPortableVault } from './storage/portableVault.mjs'
import { createVaultRoutes } from './storage/portableVaultRoutes.mjs'
// 3.8.0 · S2：分域存储（manifest + shards + wal）—— 与桌面主进程共用 shared/v3Store.cjs
import { createPortableV3 } from './storage/v3Routes.mjs'
import { createPortableIndex } from './storage/indexRoutes.mjs'
import { createCasRoutes } from './storage/casRoutes.mjs'
import { createVecRoutes } from './storage/vecRoutes.mjs'
import { createBlobFs } from './storage/blobFs.mjs'
import { createCasStore } from '../shared/casStore.cjs'
// 3.8.0 · S1-1：表定义真源（与桌面主进程 / 渲染层共用同一份 JSON）
const STORE_SCHEMA = JSON.parse(readFileSync(new URL('../shared/storeSchema.json', import.meta.url), 'utf8'))

// 【路径解析】直接用 import.meta.url 定位本脚本所在目录。
//   （2026-10-14：Node SEA 单文件 exe 方案已放弃 —— 原因见 memory/2026-10-14.md。
//     若将来恢复，把下面这行改回 try/catch + process.execPath 兜底即可；
//     三条踩坑实测结论见 `.workbuddy/portable-sea/2026-10-13-便携版免安装改造-实施记录.md`（历史记录）。
let __here = path.dirname(fileURLToPath(import.meta.url))

/**
 * 默认应用根目录：优先取「自身或上一级含 `dist/index.html`」的那一层 ——
 * 本脚本在 `scripts/` 下，应用根是它的上一级；直接放在应用根旁也能认出来。
 * 🔴 只在**没传 `--root`** 时生效；启动脚本/快捷方式传了参数就以参数为准。
 */
function defaultRoot() {
  if (existsSync(path.join(__here, 'dist', 'index.html'))) return __here
  const up = path.dirname(__here)
  if (existsSync(path.join(up, 'dist', 'index.html'))) return up
  return up
}

// ---------- 参数解析 ----------
function parseArgs(argv) {
  const out = { port: 0, open: true, root: defaultRoot() }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--port') out.port = Number(argv[++i]) || 0
    else if (a === '--no-open') out.open = false
    else if (a === '--root') out.root = path.resolve(argv[++i] || '')
  }
  return out
}
const ARGS = parseArgs(process.argv.slice(2))

const APP_ROOT = ARGS.root
const DIST_DIR = path.join(APP_ROOT, 'dist')
const DATA_DIR = path.join(APP_ROOT, 'data')
const DATA_FILE = path.join(DATA_DIR, 'youth-fantasy-engine-data.json')
const TMP_FILE = path.join(DATA_DIR, '.data.json.tmp')
const PORTABLE_VAULT = createPortableVault({ dataDir: DATA_DIR })
const handleVaultRequest = createVaultRoutes(PORTABLE_VAULT)
/** 分域存储：目录固定在 data-v3（引擎自己管 shards / wal / manifest） */
let PORTABLE_INDEX = null
const PORTABLE_V3 = createPortableV3({
  dataDir: DATA_DIR, schema: STORE_SCHEMA, sendJson, readBody,
  onOpsApplied: (ops, rev) => PORTABLE_INDEX?.applyOpsSafe(ops, rev),
  onCheckpoint: (rev) => PORTABLE_INDEX?.noteRevisionSafe(rev),
})
PORTABLE_INDEX = createPortableIndex({
  dataDir: DATA_DIR, schema: STORE_SCHEMA, sendJson, readBody,
  getSource: () => ({
    revision: PORTABLE_V3.exists() ? PORTABLE_V3.revision() : currentRevision(),
    loadStores: () => {
      if (PORTABLE_V3.exists()) return PORTABLE_V3.store.assemble()?.data?.stores ?? null
      try { return existsSync(DATA_FILE) ? JSON.parse(readFileSync(DATA_FILE, 'utf8')).stores ?? null : null } catch { return null }
    },
  }),
})
/** 3.8.0 · S1-2：宿主主密钥在便携凭证仓，配置文件里只写会话 token */
function portableAgentToken() {
  const ref = 'vault:agent:host-token'
  let master = ''
  try { master = PORTABLE_VAULT.get(ref) } catch {
    master = randomBytes(32).toString('hex')
    if (!PORTABLE_VAULT.set(ref, master).ok) return ''
  }
  return createHash('sha256').update(`agent:${master}:${process.pid}`).digest('hex')
}
const PORT_LOCK = path.join(DATA_DIR, '.port')
// 与运行实例标记分开保存，退出后保留，用于尽量让已有浏览器页面在重启后重新连接。
const LAST_PORT = path.join(DATA_DIR, '.last-port')
/**
 * 外置大块数据（sidecar）目录：`data/blobs/<store>/<id>.json`。
 *
 * 【为什么要有它】备份载荷（每份 = 一个项目的整包正文，写完就再也不变）原先躺在整库 JSON 里，
 * 于是作者每敲一个字都要重传上百 MB 完全没动过的历史 —— 便携版会撞上 MAX_BODY，桌面版则每次
 * 防抖写盘都卡。挪出来之后，主 JSON 只留元数据，写盘体积降一个数量级。
 *
 * 🔴 对外契约**不变**：导入 / 导出仍是单文件（导出时内联回单文件，导入后拆开）。
 *    这里只改磁盘物理布局，不是新的数据格式。
 */
const BLOB_DIR = path.join(DATA_DIR, 'blobs')
/**
 * 允许外置的 store 白名单 —— 🔴 这是**安全边界**，不是配置项。
 * `store` / `id` 都会进文件路径，若放行任意字符串就是赤裸裸的路径穿越（`../../xxx`）。
 * 故两边都按「登记过的名字 + 受限字符集」双重校验，非法一律拒绝。
 */
// 3.8.0 · S1-1：白名单由 shared/storeSchema.json 派生（external.portable），不再手写。
const BLOB_STORES = new Set(
  (STORE_SCHEMA.stores || []).filter(s => s.external && s.external.portable).map(s => s.name),
)
/**
 * 整表布局 store：客户端把整个 store 写成一个 `__all__` 文件。
 * 🔴 这类写必然是「读整表 → 改内存 → 写整表」，若没有版本前置条件，
 *    两个标签同时改不同行时后写的会静默覆盖先写的（丢向量 / 丢知识库正文）。
 *    故这里的 PUT 强制带 `If-Match`（缺失 428、版本不符 409），与 /api/data 同口径。
 *    per-id store（backupPayloads）各条独立、载荷写完不变，保持无条件写以兼容旧客户端。
 */
// 3.8.0 · S3：内容寻址仓（与桌面主进程共用 shared/casStore.cjs）
const CAS_ROOT = path.join(DATA_DIR, 'blobs')
const CAS = createCasStore({ root: CAS_ROOT })
/** 走 CAS 的外置表：目前只有「按条读写」的备份载荷（整表遍历型 store 不适合逐条文件） */
const BLOB_CAS_STORES = new Set(['backupPayloads'])
/**
 * ⚠️ 依赖一律用**惰性包装**：`blobRevision` / `withBlobLock` / `BLOB_ID_RE` 都定义在下方，
 *    直接传值会撞上 const 的 TDZ（实测 `Cannot access 'blobRevision' before initialization`）。
 *    包装成箭头函数后，真正的取值发生在请求处理时，那时全部初始化都已完成。
 */
const CAS_ROUTES = createCasRoutes({
  cas: CAS,
  blobRevision: (store, id, text) => blobRevision(store, id, text),
  sendJson: (res, code, body) => sendJson(res, code, body),
  readBody: (req) => readBody(req),
  withBlobLock: (key, fn) => withBlobLock(key, fn),
  withWriteLock: (fn) => withWriteLock(fn),
  maxBody: () => MAX_BODY,
  idRe: { test: (x) => BLOB_ID_RE.test(x) },
  casStores: BLOB_CAS_STORES,
})
const VEC_ROUTES = createVecRoutes({
  blobsDir: BLOB_DIR,
  sendJson: (res, code, body) => sendJson(res, code, body),
  readBody: (req, max) => readBody(req, max),
})

const BLOB_WHOLE_STORES = new Set(
  (STORE_SCHEMA.stores || []).filter(s => s.external && s.external.portableMode === 'whole').map(s => s.name),
)
/** 目录身份：便携版没有账号，固定 'portable'（换机拷走数据后版本仍一致，见 dataRevision 注释） */
const PORTABLE_OWNER = 'portable'
/**
 * 外置文件原语（S3 抽出到 storage/blobFs.mjs）。
 * 名字保持旧名，调用点（两条路由 + 知识库事务）一个字都不用改。
 */
const BLOB_FS = createBlobFs({
  blobDir: BLOB_DIR,
  blobStores: BLOB_STORES,
  owner: PORTABLE_OWNER,
  renameWithRetry: (from, to) => renameWithRetry(from, to),
})
const BLOB_ID_RE = BLOB_FS.BLOB_ID_RE
const resolveBlobPath = BLOB_FS.resolvePath
const blobRevision = BLOB_FS.revision
const withBlobLock = BLOB_FS.withLock
const atomicWriteBlob = BLOB_FS.atomicWrite
// 外置文件原语（路径校验 / 版本 / 按记录串行 / 原子写）见 storage/blobFs.mjs

/** 载荷上限：512 MiB（整库 JSON；正常小说库远小于此，超了就是异常） */
const MAX_BODY = 512 * 1024 * 1024

function log(...a) { console.log('[portable]', ...a) }
function fail(msg, code = 1) { console.error('[portable] ❌', msg); process.exit(code) }

// ---------- 前置检查 ----------
if (!existsSync(DIST_DIR) || !existsSync(path.join(DIST_DIR, 'index.html'))) {
  fail(
    `未找到前端产物：${DIST_DIR}\\index.html\n` +
    `  请先在项目里执行 \`npm run build:portable\`，或确认「便携版」目录内已含构建产物。`,
  )
}
mkdirSync(DATA_DIR, { recursive: true })
const canonicalDataDir = realpathSync(DATA_DIR)
const directoryIdentity = process.platform === 'win32' ? canonicalDataDir.toLowerCase() : canonicalDataDir
const instanceIdentity = createHash('sha256').update(directoryIdentity).digest('hex')

// ---------- 防多开：端口锁 ----------
// 同一 U 盘被双击两次启动时，第二个实例若起在别的端口，两个客户端会各持一份内存 cache
// 交替写同一个数据文件 ⇒ 互相覆盖。这里用 `./data/.port` 记录在跑的端口：若能连上就复用、不再起服务。
async function probeExisting() {
  try {
    if (!existsSync(PORT_LOCK)) return null
    const p = Number(readFileSync(PORT_LOCK, 'utf8').trim())
    if (!p) return null
    // 能 ping 通 ⇒ 已有一个实例在跑，复用它的端口（别再起第二个，免得两份 cache 互相覆盖）
    const result = await fetch(`http://127.0.0.1:${p}/api/ping`, { signal: AbortSignal.timeout(800) })
      .then(async r => r.ok ? await r.json() : null)
      .catch(() => null)
    if (!result) return null
    // 旧服务没有目录身份，不能证明其是否正在写同一目录。
    if (result.app === 'youth-fantasy-engine' && !result.instanceIdentity) {
      fail('检测到无法核实目录归属的旧便携服务，请先关闭旧服务后重试。')
    }
    return result.instanceIdentity === instanceIdentity ? p : null
  } catch { return null }
}

// ---------- 端口探测 ----------
async function pickPort(preferred) {
  const isFree = (p) => new Promise(resolve => {
    const s = createServer()
    s.once('error', () => resolve(false))
    s.once('listening', () => s.close(() => resolve(true)))
    s.listen(p, '127.0.0.1')
  })
  if (preferred && await isFree(preferred)) return preferred
  // 默认从 8765 起试（避开 dev 常用的 3000/5173/5199）
  for (let p = preferred || 8765; p < Math.min((preferred || 8765) + 50, 65536); p++) {
    if (await isFree(p)) return p
  }
  throw new Error('在 127.0.0.1 上找不到可用端口')
}

function previousPort() {
  try {
    const port = Number(readFileSync(LAST_PORT, 'utf8').trim())
    return Number.isInteger(port) && port > 0 && port <= 65535 ? port : 0
  } catch { return 0 }
}

// ---------- 静态托管 ----------
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.woff': 'font/woff',
  '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.map': 'application/json; charset=utf-8',
}

/**
 * 🔴 校验请求来自本机（防 DNS rebinding）。
 *
 * 「只绑 127.0.0.1」挡不住这类攻击：请求由**受害者自己的浏览器**发出，源 IP 就是本机，
 * 绑定检查必然放行；唯一能区分「本软件页面」与「evil.com 的页面」的可信信号是 **Host 头**
 * （以及 Origin / Referer，但它们对 GET 常缺失；Host 一定在）。
 * ⇒ 放行条件：Host 的主机名部分是 127.0.0.1 / localhost / [::1]（端口任意）。
 */
function isLocalHost(req) {
  const host = (req.headers.host || '').trim().toLowerCase()
  if (!host) return false
  // 去掉端口：IPv6 是 [::1]:8765 形式，不能用冒号直接切
  const name = host.startsWith('[') ? host.slice(0, host.indexOf(']') + 1) : host.split(':')[0]
  return name === '127.0.0.1' || name === 'localhost' || name === '[::1]' || name === '::1'
}

/**
 * 把 URL 路径解析成 dist 内的真实文件路径；越界返回 null。
 * 🔴 路径穿越防护：`path.normalize` 之后必须仍以 DIST_DIR 开头（`..%2f` 之类也要挡住）。
 * 🔴 `decodeURIComponent` 对**畸形百分号编码**（如 `/%`、`/%E0%A4%A`）会抛 `URIError` ——
 *    实测确认。它不是"构造不出来的输入"：浏览器/爬虫/手工输错都会产生。原先没兜住 ⇒
 *    一个异常直接把整个服务进程打挂（作者正在写的稿子因此丢窗口）。改为解码失败即拒绝。
 */
function resolveStatic(urlPath) {
  let p
  try {
    p = decodeURIComponent(urlPath.split('?')[0])
  } catch {
    return null
  }
  if (p === '/' || p === '') p = '/index.html'
  const abs = path.normalize(path.join(DIST_DIR, p))
  const rel = path.relative(DIST_DIR, abs)
  if (rel.startsWith('..') || path.isAbsolute(rel)) return null
  return abs
}

/** 往 index.html 注入便携标记（供前端 `PORTABLE` 判定，见 fileBackend.ts） */
function injectPortableFlag(html, port) {
  const flag = `<script>window.__YFE_PORTABLE__={apiBase:''};window.__YFE_PORTABLE_PORT__=${port};</script>`
  if (html.includes('</head>')) return html.replace('</head>', `${flag}</head>`)
  return flag + html
}

// ---------- HTTP 服务 ----------
function sendJson(res, code, obj) {
  const body = JSON.stringify(obj)
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
  res.end(body)
}

// Agent 可写工具宿主：请求经页面轮询执行；服务进程本身**不直接写数据文件**。
// 🔴 与桌面主进程同一条红线：数据真源在页面内存 store，绕过它写盘会与防抖 / 云同步互相覆盖。
const agentQueue = createPageQueue()
let modeService = null
let modeServiceStarting = null
const modeSwitchControllers = new Map()
const PORTABLE_LEASE_OWNER = 'engine-renderer'

/** 服务进程是便携版的唯一可信宿主；页面不能自行创建模式真源。 */
function ensureModeService() {
  if (modeService) return Promise.resolve(modeService)
  if (modeServiceStarting) return modeServiceStarting
  modeServiceStarting = createModeService({
    dataDir: DATA_DIR,
    tokenOverride: portableAgentToken(),
    callPage: payload => agentQueue.push(payload),
    clientCount: () => agentQueue.clients.size,
  }).then(service => {
    modeService = service
    return service
  }).catch(error => {
    modeServiceStarting = null
    throw error
  })
  return modeServiceStarting
}

/**
 * 读请求体。超限时不 `req.destroy()` —— 那样 socket 立刻关闭、413 根本发不出去，
 * 前端只看到 "fetch failed"（作者以为软件坏了，其实是自己的库超大了）。
 * 改为**继续吞掉剩余数据但不存**，让 handler 有机会回一个说得清楚的 413。
 */
function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let len = 0
    let tooLarge = false
    req.on('data', (c) => {
      if (tooLarge) return // 已判定超限：丢弃后续分片，等 end 收尾
      len += c.length
      if (len > MAX_BODY) {
        tooLarge = true
        chunks.length = 0
        const e = new Error(`请求体过大（超过 ${MAX_BODY >> 20} MiB）`)
        e.code = 'BODY_TOO_LARGE'
        reject(e)
        return
      }
      chunks.push(c)
    })
    req.on('end', () => { if (!tooLarge) resolve(Buffer.concat(chunks)) })
    req.on('error', reject)
  })
}

/** 同步等待（仅在写盘失败重试时用，总量 < 1 秒） */
function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

/**
 * rename 覆盖目标文件：**必须重试**。
 *
 * 🔴 3.2.6 实测踩到：大表夹具（1000×74，整库 4.6 MB）连续保存到第 3 次时，
 *    Windows 上 `renameSync` 抛 `EPERM: operation not permitted`（网盘客户端/杀软/索引器
 *    正在扫这个刚写完的文件）。旧代码不重试 ⇒ 这次保存**被静默丢弃**，
 *    而前端还以为是「正在保存」；探针那一轮直接干等 180 秒超时。
 *    作者真实场景就是「数据放在 OneDrive/坚果云/百度网盘同步目录里」—— 这个坑一定会再遇到。
 *
 * 退避 20/40/80/160/320ms（合计约 0.6 秒）足以跨过一次扫描窗口；仍失败则抛给上层回 500。
 */
function renameWithRetry(from, to) {
  const delays = [20, 40, 80, 160, 320]
  for (let attempt = 0; ; attempt++) {
    try { return renameSync(from, to) } catch (e) {
      const transient = e && ['EPERM', 'EBUSY', 'EACCES', 'ENOTEMPTY'].includes(e.code)
      if (!transient || attempt >= delays.length) throw e
      sleepSync(delays[attempt])
    }
  }
}

/** 原子写：先写 .tmp 再 rename（与桌面版同口径，防断电/同步中断留半个文件） */
/**
 * 3.8.2：整库替换（导入）前的救援副本 —— 老库模式（无 data-v3）没有引擎的 safety 快照。
 * 只由客户端显式带 `X-YFE-Replace: 1` 触发（日常整库保存不复制，避免每 2 秒拷一份大文件）。
 */
function snapshotBeforeReplace() {
  try {
    if (!existsSync(DATA_FILE)) return { ok: true, path: null }
    const dir = path.join(DATA_DIR, 'safety')
    mkdirSync(dir, { recursive: true })
    const to = path.join(dir, `before-replace-${new Date().toISOString().replace(/[:.]/g, '-')}.json`)
    copyFileSync(DATA_FILE, to)
    const files = readdirSync(dir).filter(f => f.endsWith('.json')).sort()
    for (const f of files.slice(0, Math.max(0, files.length - 2))) {
      try { unlinkSync(path.join(dir, f)) } catch { /* 下次再收 */ }
    }
    return { ok: true, path: to }
  } catch (e) {
    return { ok: false, error: String(e?.message ?? e) }
  }
}

function atomicWrite(text) {  // 🔴 写 tmp 也要包进来：tmp 目录被占、磁盘满、路径只读，都是「写不进去」，
  //    不能只在 rename 一层兜 —— 否则作者看到的是裸 `EISDIR/EACCES`（实测被测试逮到）。
  try {
    writeFileSync(TMP_FILE, text, 'utf8')
    renameWithRetry(TMP_FILE, DATA_FILE)
  } catch (e) {
    // 写不进去就把 tmp 清掉，别让半个文件留在数据目录里误导作者（原文件未被动过）
    try { unlinkSync(TMP_FILE) } catch { /* 删不掉也只是残留，下次写会覆盖 */ }
    throw new Error(`写入数据文件失败（可能被网盘客户端占用）：${e.message}`)
  }
}

// ============ 整库条件写（revision + If-Match，与云端同口径） ============
//
// 【为什么便携版也要】便携服务是**本机单用户**，但同一个 U 盘/同一台机器上，
//   作者完全可能开两个浏览器标签（甚至两个浏览器）同时编辑同一份数据。
//   没有条件写时，后保存的整库会静默覆盖先保存的 —— 与网页版修复前是同一个缺陷。
//
// 【算法与云端一致】revision = 强 ETag `"yfe-<sha256(owner \0 正文)>"`：
//   · 便携版没有账号，owner 用固定值 'portable'，于是**换机拷走数据文件后版本仍然一致**；
//   · 不写版本文件、不改 data.json 格式、无需迁移。
function dataRevision(text) {
  const body = text === null ? 'missing' : 'text\0' + text
  return '"yfe-' + createHash('sha256').update(PORTABLE_OWNER + '\0' + body).digest('hex') + '"'
}
/** 读当前版本的唯一入口（文件不存在 = missing 版本，与 GET 404 的 ETag 同值） */
function currentRevision() {
  if (!existsSync(DATA_FILE)) return dataRevision(null)
  return dataRevision(readFileSync(DATA_FILE, 'utf8'))
}
/** 同进程内串行化「比较 + 原子替换」：不许先比、等别的请求写完、再拿旧权限落盘 */
let writeQueue = Promise.resolve()
function withWriteLock(action) {
  const pending = writeQueue.catch(() => {}).then(action)
  writeQueue = pending.catch(() => {})
  return pending
}

// ============ 知识库跨文件事务（kbDocs + kbBodies）============
//
// 【为什么需要】知识库删除/导入要同时改两个整表文件。两次独立条件写之间崩溃或写失败，
// 会留下「元数据没了正文还在」或反过来的孤儿。这里用前滚日志（journal）收口：
//   ① 同一把锁下核对两个文件的版本（任一不符 ⇒ 409，一个字都不写）；
//   ② 先把目标状态写进 `.kb-txn.json`（原子写），再逐个替换数据文件，最后删日志；
//   ③ 中断后（进程被杀 / 写失败）由启动或下一次知识库操作恢复：
//      文件已是目标态 ⇒ 跳过；仍是事务前态 ⇒ 补写目标态；
//      既不是前态也不是目标态 ⇒ 有人在恢复前改过 ⇒ **拒绝覆盖**，保留日志并阻断知识库写入。
// 🔴 这不是跨设备锁：只协调本服务进程内的请求；外部直接改文件的并发以「拒绝覆盖」收场。
const KB_TXN_STORES = ['kbBodies', 'kbDocs'] // 锁顺序与客户端 transactWhole 的排序一致
const KB_TXN_SET = new Set(KB_TXN_STORES)
const KB_JOURNAL = path.join(DATA_DIR, '.kb-txn.json')

/** 知识库整表写必须同时持有两把文件锁（顺序固定），与单表条件写互斥 */
function withKbLocks(action) {
  return withBlobLock('kbBodies\0__all__', () => withBlobLock('kbDocs\0__all__', action))
}

function kbWholePath(store) { return resolveBlobPath(store, '__all__') }

/** 读知识库整表当前文本与版本；读失败抛出（调用方回 500，不能当缺失） */
function readKbCurrent(store) {
  const abs = kbWholePath(store)
  const text = existsSync(abs) ? readFileSync(abs, 'utf8') : null
  return { text, revision: blobRevision(store, '__all__', text) }
}

function writeKbJournal(text) {
  const tmp = `${KB_JOURNAL}.${process.pid}.tmp`
  try {
    writeFileSync(tmp, text, 'utf8')
    renameWithRetry(tmp, KB_JOURNAL)
  } catch (e) {
    try { unlinkSync(tmp) } catch { /* 名字固定但只有持锁者会写，残留会被下次覆盖 */ }
    throw new Error(`写入知识库事务日志失败：${e.message}`)
  }
}

const KB_REVISION_RE = /^"yfe-[a-f0-9]{64}"$/

/**
 * 恢复中断的知识库事务。**必须在 withKbLocks 内调用**。
 * 返回 { ok } / { ok:false, blocked:true }（发现并发修改或日志损坏，拒绝覆盖）/
 * { ok:false }（暂时性读写失败，日志保留，下次重试）。
 */
function recoverKbJournalLocked() {
  if (!existsSync(KB_JOURNAL)) return { ok: true }
  let journal
  try {
    journal = JSON.parse(readFileSync(KB_JOURNAL, 'utf8'))
  } catch {
    return { ok: false, blocked: true, error: '知识库事务日志损坏，无法自动恢复；请人工核对 data/.kb-txn.json 后处理' }
  }
  const files = journal?.files
  if (journal?.version !== 1 || !Array.isArray(files) || files.length < 1 || files.length > 2) {
    return { ok: false, blocked: true, error: '知识库事务日志格式未知，无法自动恢复；请人工核对 data/.kb-txn.json 后处理' }
  }
  const seenStores = new Set()
  for (const f of files) {
    if (!KB_TXN_SET.has(f?.store) || seenStores.has(f.store) || typeof f.afterText !== 'string'
      || typeof f.beforeRevision !== 'string' || !KB_REVISION_RE.test(f.beforeRevision)
      || f.afterRevision !== blobRevision(f.store, '__all__', f.afterText)) {
      return { ok: false, blocked: true, error: '知识库事务日志未通过完整性校验，拒绝按它改写数据；请人工核对 data/.kb-txn.json' }
    }
    seenStores.add(f.store)
  }
  const pending = []
  for (const f of files) {
    let current
    try { current = readKbCurrent(f.store) } catch {
      return { ok: false, error: '知识库文件读取失败，事务恢复暂缓（日志已保留）' }
    }
    if (current.revision === f.afterRevision) continue
    if (current.revision !== f.beforeRevision) {
      return { ok: false, blocked: true, error: `知识库文件「${f.store}」在事务中断后被其他操作修改，自动恢复会覆盖它；已保留日志并暂停知识库写入，请人工核对` }
    }
    pending.push(f)
  }
  try {
    for (const f of pending) atomicWriteBlob(kbWholePath(f.store), f.afterText)
  } catch (e) {
    return { ok: false, error: `知识库事务恢复写入失败（日志保留，下次重试）：${e.message}` }
  }
  try { unlinkSync(KB_JOURNAL) } catch { /* 下次恢复看到全部目标态会再删 */ }
  return { ok: true, recovered: files.length }
}

/** 恢复失败时给知识库写入的统一拒绝响应（失败关闭，不改数据） */
function kbRecoveryRejection(res, rec) {
  return sendJson(res, rec.blocked ? 409 : 503, {
    ok: false,
    code: rec.blocked ? 'KB_RECOVERY_BLOCKED' : 'KB_RECOVERY_PENDING',
    error: rec.error ?? '知识库事务恢复未完成',
  })
}

const server = createServer(async (req, res) => {
  const url = req.url || '/'

  // 🔴 第一道闸：本机校验（DNS rebinding 防御）。绑 127.0.0.1 不够 —— 见 isLocalHost 的注释。
  if (!isLocalHost(req)) {
    return sendJson(res, 403, { ok: false, error: 'forbidden: 便携服务只接受来自本机的请求' })
  }

  // ---- API ----
  if (url.startsWith('/api/')) {
    try {
      if (url === '/api/ping') return sendJson(res, 200, { ok: true, app: 'youth-fantasy-engine', instanceIdentity })

      // ---- 连接模式（3.4.3）----
      // 🔴 页面端点只接受同源页面请求；模式真源在服务进程，页面 state 不能替代。
      if (url.startsWith('/api/mode/')) {
        const route = url.split('?')[0]
        if (!isSameOriginAgentPage(req)) {
          return sendJson(res, 403, { ok: false, error: 'forbidden: 连接模式端点只接受本页同源请求' })
        }
        const service = modeService
        try {
          if (route === '/api/mode/status' && req.method === 'GET') {
            let current = service
            if (!current) {
              try { current = await ensureModeService() } catch { current = null }
            }
            if (!current) return sendJson(res, 200, { ok: true, phase: 'blocked', mode: null, reason: '连接模式服务尚未就绪', busy: false, active: { api: 0, agent: 0 }, canRecover: true })
            return sendJson(res, 200, { ok: true, ...await current.status() })
          }
          if (!service) {
            // 服务创建失败（遗留锁 / 配置不可读）：恢复入口仍需可用，先做文件级恢复再重建。
            if (route === '/api/mode/recover' && req.method === 'POST') {
              const body = JSON.parse((await readBody(req)).toString('utf8') || '{}')
              await recoverConnectionFiles({ dataDir: DATA_DIR, confirm: body.confirm === true, confirmPid: Number.isInteger(body.confirmPid) ? body.confirmPid : null })
              const recreated = await ensureModeService()
              return sendJson(res, 200, { ok: true, status: await recreated.status() })
            }
            return sendJson(res, 503, { ok: false, error: '连接模式服务尚未就绪，请稍后重试。' })
          }
          if (route === '/api/mode/lease' && req.method === 'POST') {
            const body = JSON.parse((await readBody(req)).toString('utf8') || '{}')
            if (body.mode !== 'api') return sendJson(res, 400, { ok: false, error: '页面仅可申请 API 模式租约。' })
            const leaseId = service.acquire('api', PORTABLE_LEASE_OWNER)
            return sendJson(res, 200, { ok: true, leaseId })
          }
          if (route === '/api/mode/release' && req.method === 'POST') {
            const body = JSON.parse((await readBody(req)).toString('utf8') || '{}')
            const id = typeof body.leaseId === 'string' ? body.leaseId : ''
            return sendJson(res, 200, { ok: service.release(id, PORTABLE_LEASE_OWNER) })
          }
          if (route === '/api/mode/switch' && req.method === 'POST') {
            const body = JSON.parse((await readBody(req)).toString('utf8') || '{}')
            const transitionId = typeof body.transitionId === 'string' ? body.transitionId : ''
            if (!transitionId) return sendJson(res, 400, { ok: false, error: '缺少切换标识' })
            if (modeSwitchControllers.has(transitionId)) return sendJson(res, 200, { ok: false, error: '该切换标识正在使用' })
            const controller = new AbortController()
            modeSwitchControllers.set(transitionId, controller)
            try {
              return sendJson(res, 200, { ok: true, status: await service.switchTo(body.to, transitionId, controller.signal) })
            } finally {
              if (modeSwitchControllers.get(transitionId) === controller) modeSwitchControllers.delete(transitionId)
            }
          }
          if (route === '/api/mode/cancel' && req.method === 'POST') {
            const body = JSON.parse((await readBody(req)).toString('utf8') || '{}')
            const controller = modeSwitchControllers.get(body.transitionId)
            const accepted = !!controller && service.canCancelSwitch(body.transitionId)
            if (accepted) controller.abort()
            return sendJson(res, 200, { ok: accepted })
          }
          if (route === '/api/mode/recover' && req.method === 'POST') {
            const body = JSON.parse((await readBody(req)).toString('utf8') || '{}')
            const status = await service.recover({
              confirm: body.confirm === true,
              confirmPid: Number.isInteger(body.confirmPid) ? body.confirmPid : null,
            })
            return sendJson(res, 200, { ok: true, status })
          }
        } catch (error) {
          return sendJson(res, 200, { ok: false, error: error?.message ?? String(error) })
        }
        return sendJson(res, 404, { ok: false, error: 'unknown mode api' })
      }

      // ---- 凭证仓（3.8.0 · S1-2）：只在本机回环上提供 status/has/preview/set/delete ----
      if (await handleVaultRequest(req, res, url)) return

      // ---- Agent 可写工具（3.4.3）----
      // 页面端点（status / config / next / result）只接受同源页面请求；
      // Agent 桥走的是 core 自己的随机端口，带 host 文件里的 Bearer token。
      if (url.startsWith('/api/agent/')) {
        const route = url.split('?')[0]
        if (!modeService) return sendJson(res, 503, { ok: false, error: 'Agent 宿主尚未就绪，请稍后重试。' })
        if (!isSameOriginAgentPage(req)) {
          return sendJson(res, 403, { ok: false, error: 'forbidden: Agent 页面端点只接受本页同源请求' })
        }
        if (route === '/api/agent/status' && req.method === 'GET') {
          const status = modeService ? await modeService.status() : null
          const agent = status?.agent ?? null
          return sendJson(res, 200, {
            ok: true,
            running: !!agent?.running,
            enabled: !!agent?.enabled,
            port: agent?.port ?? null,
            bridgeFile: agent?.bridgeFile ?? null,
            scope: agent?.scope ?? { projects: [] },
            clients: agentQueue.clients.size,
            lastError: agent?.lastError ?? (status?.phase === 'blocked' ? status.reason : ''),
            tokenConfigured: !!agent?.tokenConfigured,
            mcp: agent?.mcp ?? null,
            connectionMode: status ? { phase: status.phase, mode: status.mode, busy: status.busy, reason: status.reason } : null,
          })
        }
        if (route === '/api/agent/config' && req.method === 'POST') {
          const buf = await readBody(req)
          let body
          try { body = JSON.parse(buf.toString('utf8')) } catch { return sendJson(res, 400, { ok: false, error: '请求体不是有效 JSON' }) }
          return sendJson(res, 200, { ok: true, status: modeService.setAgentConfig(body) })
        }
        if (route === '/api/agent/next' && req.method === 'GET') {
          const u = new URL(url, 'http://127.0.0.1')
          const item = agentQueue.next(u.searchParams.get('clientId') || '')
          return sendJson(res, 200, { ok: true, request: item })
        }
        if (route === '/api/agent/result' && req.method === 'POST') {
          const buf = await readBody(req)
          let body
          try { body = JSON.parse(buf.toString('utf8')) } catch { return sendJson(res, 400, { ok: false, error: '请求体不是有效 JSON' }) }
          if (!body || typeof body.id !== 'string') return sendJson(res, 400, { ok: false, error: '缺少任务 id' })
          return sendJson(res, 200, { ok: agentQueue.settle(body.id, body.clientId, body.result) })
        }
        return sendJson(res, 404, { ok: false, error: 'unknown agent api' })
      }

      // ---- 分域存储增量接口（3.8.0 · S2）与本地索引路由（S4）----
      if (await PORTABLE_V3.handle(req, res, url)) return
      if (await PORTABLE_INDEX.handle(req, res, url)) return

      if (url.startsWith('/api/data')) {
        if (req.method === 'GET') {
          // 读失败必须明确 500：把异常直接抛出去会让整个服务进程退出，
          // 作者只会看到「页面连不上」，无从知道是数据文件读不出来。
          // 3.8.0 · S2：v3 已接管就直接装配（分片 + WAL 回放）；否则读整库文件并在首次顺手升级
          try {
            if (!PORTABLE_V3.exists() && existsSync(DATA_FILE)) {
              const legacy = readFileSync(DATA_FILE, 'utf8')
              if (legacy.trim()) await PORTABLE_V3.store.migrateFromV2(legacy)
            }
          } catch { /* 升级失败不影响读取：下面照旧读老文件 */ }
          if (PORTABLE_V3.exists()) {
            /**
             * 🔴 3.8.2 修复：空清单不能当「空库」读（历史 bug 会让所有写入被静默丢弃）。
             *   ① 分片还在 → 从分片重建清单；② 分片没有但老 JSON 有内容 → 用老库重建；
             *   ③ 两者都没有（真空库）→ 按空库返回，首次写入由引擎自动登记表；
             *   ④ 老库有内容却读不出来 → 明确 500，让前端锁写盘，绝不用空库覆盖。
             */
            if (PORTABLE_V3.store.info().stores === 0) {
              const heal = PORTABLE_V3.store.rebuildManifest()
              // 同上：分片文件存在但读不出来时不许 force（会先删分片）
              if (!heal.ok && PORTABLE_V3.store.info().shardFiles === 0 && existsSync(DATA_FILE)) {
                try {
                  const legacy = readFileSync(DATA_FILE, 'utf8')
                  const o = JSON.parse(legacy)
                  if (o?.stores && Object.keys(o.stores).length) await PORTABLE_V3.store.migrateFromV2(legacy, { force: true })
                } catch { /* 下面统一判定 */ }
              }
              if (PORTABLE_V3.store.info().stores === 0) {
                let legacyHasData = false
                let legacyBad = false
                if (existsSync(DATA_FILE)) {
                  try {
                    const o = JSON.parse(readFileSync(DATA_FILE, 'utf8'))
                    legacyHasData = !!(o?.stores && Object.keys(o.stores).length)
                  } catch { legacyBad = true }
                }
                if (legacyBad || legacyHasData) {
                  return sendJson(res, 500, {
                    ok: false,
                    error: '本地数据索引为空（manifest 没有登记任何表），且分片与老库都无法恢复。为免覆盖原文件，已暂停写入。',
                  })
                }
              }
            }
            const r0 = PORTABLE_V3.readAll()
            const integrity = PORTABLE_V3.store.integrityCheck(r0.text ? JSON.parse(r0.text) : null)
            if (!integrity.ok) {
              const detail = (integrity.missing || []).slice(0, 4).map(x => `${x.store}（清单 ${x.expected} 行 / 实际 ${x.actual} 行）`).join('；')
              return sendJson(res, 500, {
                ok: false,
                error: `本地数据分片缺失或损坏${detail ? `：${detail}` : ''}。为免用空表覆盖，已暂停写入；请从自动备份恢复。`,
              })
            }
            const r = r0
            if (r.error) return sendJson(res, 500, { ok: false, error: `数据读取失败，未改动原文件：${r.error}` })
            const revision = PORTABLE_V3.revision()
            res.setHeader('ETag', revision)
            if (r.missing || r.text === null) {
              return sendJson(res, 404, { missing: true, path: DATA_FILE, revision, v3: true })
            }
            PORTABLE_INDEX.ensureSynced({ revision, fallbackText: r.text })
            return sendJson(res, 200, { text: r.text, path: DATA_FILE, revision, v3: true })
          }
          let text = null
          try {
            if (existsSync(DATA_FILE)) text = readFileSync(DATA_FILE, 'utf8')
          } catch {
            return sendJson(res, 500, { ok: false, error: '数据文件读取失败，未改动原文件' })
          }
          const revision = dataRevision(text)
          res.setHeader('ETag', revision)
          if (text === null) {
            // 404 = 首次使用（文件还不存在），前端据此按空库启动，**不是错误**；版本照给，后续写入才能带前置条件
            return sendJson(res, 404, { missing: true, path: DATA_FILE, revision, v3: false })
          }
          PORTABLE_INDEX.ensureSynced({ revision, fallbackText: text })
          return sendJson(res, 200, { text, path: DATA_FILE, revision, v3: false })
        }
        if (req.method === 'PUT' || req.method === 'POST') {
          const buf = await readBody(req).catch(e => {
            if (e && e.code === 'BODY_TOO_LARGE') return null
            throw e
          })
          if (buf === null) {
            // 413 用完整句子：作者看到的是「库太大了」而不是「软件坏了」
            return sendJson(res, 413, {
              ok: false,
              error: `数据超过 ${MAX_BODY >> 20} MiB 上限，未能保存。请用「导出数据文件」留档，再清理旧的自动备份后重试。`,
            })
          }
          const text = buf.toString('utf8')
          // 最小校验：必须是本软件的 PortableData（kind 必查），挡住误写；
          // 🔴 3.8.2：空库一律拒绝 —— 它会覆盖已有数据/分片，且旧逻辑会留下空索引导致后续保存被吞。
          try {
            const o = JSON.parse(text)
            if (!o || o.kind !== 'portable-data') {
              return sendJson(res, 400, { ok: false, error: '不是有效的便携数据（缺少 kind="portable-data"）' })
            }
            if (!o.stores || typeof o.stores !== 'object' || !Object.keys(o.stores).length) {
              return sendJson(res, 400, { ok: false, error: '拒绝写入空库（没有任何项目与设定）：这会清空已有数据。' })
            }
          } catch {
            return sendJson(res, 400, { ok: false, error: '请求体不是有效 JSON' })
          }
          // ---- 条件写：缺前置条件 428、版本不符 409（都不动磁盘）----
          const expected = req.headers['if-match']
          // 3.8.0 · S2：v3 已接管 ⇒ 整库 PUT 也写进分片（不能只更新老 JSON，否则两套数据分叉）
          if (PORTABLE_V3.exists()) {
            return withWriteLock(async () => {
              const current = PORTABLE_V3.revision()
              if (!expected) {
                return sendJson(res, 428, {
                  ok: false, code: 'REVISION_REQUIRED', revision: current,
                  error: '请刷新页面后再保存（数据文件现在要求带版本提交，重开本页即可）',
                })
              }
              if (expected !== current) {
                return sendJson(res, 409, {
                  ok: false, code: 'DATA_CONFLICT', revision: current,
                  error: '数据文件已在另一个窗口更新；请先导出本窗口草稿，再重新打开并合并',
                })
              }
              const r = await PORTABLE_V3.replaceAll(text)
              if (!r.ok) {
                return sendJson(res, 500, { ok: false, code: 'WRITE_FAILED', error: r.error ?? '写入失败' })
              }
              const revision = PORTABLE_V3.revision()
              PORTABLE_INDEX.rebuildFromText(text, revision)
              res.setHeader('ETag', revision)
              return sendJson(res, 200, { ok: true, path: DATA_FILE, revision })
            })
          }
          return withWriteLock(() => {
            let current
            try { current = currentRevision() } catch {
              return sendJson(res, 500, { ok: false, error: '数据文件读取失败，未改动原文件' })
            }
            if (!expected) {
              return sendJson(res, 428, {
                ok: false, code: 'REVISION_REQUIRED',
                error: '请刷新页面后再保存（数据文件现在要求带版本提交，重开本页即可）',
                revision: current,
              })
            }
            if (expected !== current) {
              return sendJson(res, 409, {
                ok: false, code: 'DATA_CONFLICT',
                error: '数据文件已在另一个窗口更新；请先导出本窗口草稿，再重新打开并合并',
                revision: current,
              })
            }
            try {
              if (req.headers['x-yfe-replace'] === '1') {
                const snap = snapshotBeforeReplace()
                if (!snap.ok) {
                  return sendJson(res, 500, {
                    ok: false, code: 'WRITE_FAILED',
                    error: `替换前安全副本创建失败，已取消替换：${snap.error ?? '未知错误'}`,
                  })
                }
              }
              atomicWrite(text)
            } catch (e) {
              /**
               * 🔴 这里必须自己接住：抛出去会变成「未处理的 Promise 拒绝」，HTTP 响应永远不发，
               *    前端就一直停在「正在保存」（实测 large 连续保存第 3 次，探针干等 180 秒）。
               *    回 500 + 明确文案，前端才能如实报「保存失败、数据未改动」。
               */
              return sendJson(res, 500, { ok: false, code: 'WRITE_FAILED', error: String(e?.message ?? e) })
            }
            const revision = dataRevision(text)
            PORTABLE_INDEX.rebuildFromText(text, revision)
            res.setHeader('ETag', revision)
            return sendJson(res, 200, { ok: true, path: DATA_FILE, revision })
          })
        }
        return sendJson(res, 405, { ok: false, error: 'method not allowed' })
      }

      // ---- 知识库跨文件事务 ----
      //   POST /api/kb-txn  { expect: {kbDocs,kbBodies}, next: {kbDocs,kbBodies} }
      //   GET  /api/kb-txn  诊断 + 尝试恢复（返回日志状态）
      if (url.split('?')[0] === '/api/kb-txn') {
        if (req.method === 'GET') {
          return withKbLocks(() => {
            const rec = recoverKbJournalLocked()
            return sendJson(res, 200, { ...rec, journalPresent: existsSync(KB_JOURNAL) })
          })
        }
        if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'method not allowed' })
        const buf = await readBody(req).catch(e => {
          if (e && e.code === 'BODY_TOO_LARGE') return null
          throw e
        })
        if (buf === null) return sendJson(res, 413, { ok: false, error: `知识库事务超过 ${MAX_BODY >> 20} MiB 上限，未能提交。` })
        let body
        try { body = JSON.parse(buf.toString('utf8')) } catch {
          return sendJson(res, 400, { ok: false, error: '请求体不是有效 JSON' })
        }
        for (const store of KB_TXN_STORES) {
          if (typeof body?.expect?.[store] !== 'string' || !KB_REVISION_RE.test(body.expect[store])
            || !Array.isArray(body?.next?.[store])) {
            return sendJson(res, 400, { ok: false, error: '知识库事务必须同时给出 kbDocs 与 kbBodies 的前置版本和新表' })
          }
        }
        return withKbLocks(() => {
          const rec = recoverKbJournalLocked()
          if (!rec.ok) return kbRecoveryRejection(res, rec)
          const current = {}
          try {
            for (const store of KB_TXN_STORES) current[store] = readKbCurrent(store)
          } catch {
            return sendJson(res, 500, { ok: false, error: '知识库文件读取失败，未改动原文件' })
          }
          for (const store of KB_TXN_STORES) {
            if (body.expect[store] !== current[store].revision) {
              return sendJson(res, 409, {
                ok: false, code: 'DATA_CONFLICT',
                error: '知识库已在另一个窗口更新；请重新读取并合并本次修改（未改动原文件）',
                revisions: { kbDocs: current.kbDocs.revision, kbBodies: current.kbBodies.revision },
              })
            }
          }
          const changed = KB_TXN_STORES
            .map(store => ({ store, text: JSON.stringify(body.next[store]) }))
            .filter(f => f.text !== current[f.store].text)
          if (!changed.length) {
            return sendJson(res, 200, { ok: true, revisions: { kbDocs: current.kbDocs.revision, kbBodies: current.kbBodies.revision } })
          }
          const journal = {
            version: 1,
            createdAt: Date.now(),
            files: changed.map(f => ({
              store: f.store,
              beforeRevision: current[f.store].revision,
              afterRevision: blobRevision(f.store, '__all__', f.text),
              afterText: f.text,
            })),
          }
          try { writeKbJournal(JSON.stringify(journal)) } catch (e) {
            // 日志写不进去 ⇒ 一个数据文件都不动（没有日志就没有可恢复性）
            return sendJson(res, 500, { ok: false, code: 'WRITE_FAILED', error: String(e?.message ?? e) })
          }
          try {
            for (const f of changed) atomicWriteBlob(kbWholePath(f.store), f.text)
          } catch (e) {
            // 部分文件可能已替换：日志保留，启动 / 下次知识库操作按前态→目标态收口
            return sendJson(res, 500, {
              ok: false, code: 'KB_TXN_PENDING',
              error: `知识库跨文件提交中断，已保留恢复日志；下次操作或重启会自动完成或提示核对：${e?.message ?? e}`,
            })
          }
          try { unlinkSync(KB_JOURNAL) } catch { /* 残留日志会在下次恢复时确认目标态后删除 */ }
          return sendJson(res, 200, {
            ok: true,
            revisions: {
              kbDocs: blobRevision('kbDocs', '__all__', JSON.stringify(body.next.kbDocs)),
              kbBodies: blobRevision('kbBodies', '__all__', JSON.stringify(body.next.kbBodies)),
            },
          })
        })
      }

      // ---- 外置大块数据（sidecar）----
      // 备份载荷 / 向量 / 知识库各存独立文件，主 JSON 只留元数据。路由与 /api/data 同构：
      //   GET    /api/blob?store=&id=       读一条（404 = 还没有）
      //   PUT    /api/blob?store=&id=       写一条（body 为该记录的 JSON）
      //   DELETE /api/blob?store=&id=       删一条
      //   GET    /api/blob/list?store=      列该 store 的全部 id
      // 🔴 store / id 一律过白名单（见 resolveBlobPath），否则就是路径穿越。
      // ---- CAS 与二进制向量维护（S3 / S4-3）----
      if (await CAS_ROUTES.handleCas(req, res, url)) return
      if (await VEC_ROUTES.handle(req, res, url)) return

      if (url.startsWith('/api/blob')) {
        const u = new URL(url, 'http://127.0.0.1')
        const store = u.searchParams.get('store')
        const id = u.searchParams.get('id')

        if (url.startsWith('/api/blob/list')) {
          if (req.method !== 'GET') return sendJson(res, 405, { ok: false, error: 'method not allowed' })
          if (typeof store !== 'string' || !BLOB_STORES.has(store)) {
            return sendJson(res, 400, { ok: false, error: '未知的外置 store' })
          }
          if (CAS_ROUTES.handleBlobList(res, store)) return
          const dir = path.join(BLOB_DIR, store)
          const ids = existsSync(dir)
            ? readdirSync(dir).filter(f => f.endsWith('.json')).map(f => f.slice(0, -5)).filter(x => BLOB_ID_RE.test(x))
            : []
          if (store === 'vecRows' && ids.length === 0 && await VEC_ROUTES.hasAny()) ids.push('__all__')
          return sendJson(res, 200, { ids })
        }

        const abs = resolveBlobPath(store, id)
        if (!abs) return sendJson(res, 400, { ok: false, error: '外置记录的 store / id 不合法' })
        // CAS 表（backupPayloads）：语义与文件实现逐条对齐
        if (await CAS_ROUTES.handleBlob(req, res, store, id)) return


        if (req.method === 'GET') {
          let text
          if (existsSync(abs)) {
            try {
              text = readFileSync(abs, 'utf8')
            } catch {
              // 🔴 读失败 ≠ 不存在：回 500 让调用方知道这一条读不出来，不能伪装成可覆盖的空记录
              return sendJson(res, 500, { ok: false, error: '外置记录读取失败，未改动原文件' })
            }
          } else {
            text = store === 'vecRows' && id === '__all__' ? await VEC_ROUTES.synthesizedLegacyText() : null
            if (text === null) {
              // 404 也带版本：客户端首次写整表时才能带前置条件（与 /api/data 的 missing 版同口径）
              const revision = blobRevision(store, id, null)
              res.setHeader('ETag', revision)
              return sendJson(res, 404, { missing: true, revision })
            }
          }
          const revision = blobRevision(store, id, text)
          res.setHeader('ETag', revision)
          try {
            return sendJson(res, 200, { value: JSON.parse(text), revision })
          } catch {
            // 🔴 单条损坏只该丢这一条：回 500 让调用方跳过它，不要让整块功能静默瘫痪
            return sendJson(res, 500, { ok: false, error: '外置记录已损坏（JSON 解析失败）' })
          }
        }
        if (req.method === 'PUT' || req.method === 'POST') {
          const buf = await readBody(req).catch(e => {
            if (e && e.code === 'BODY_TOO_LARGE') return null
            throw e
          })
          if (buf === null) {
            return sendJson(res, 413, {
              ok: false,
              error: `这条外置记录超过 ${MAX_BODY >> 20} MiB 上限，未能保存。`,
            })
          }
          const text = buf.toString('utf8')
          try { JSON.parse(text) } catch {
            return sendJson(res, 400, { ok: false, error: '请求体不是有效 JSON' })
          }
          const expected = req.headers['if-match']
          /**
           * 整表 store **强制**条件写；per-id store 只有客户端主动带 If-Match 时才校验。
           * 这样旧版页面/旧备份脚本写 backupPayloads 的行为不变，
           * 而向量 / 知识库这两类「读整表再写回」不会被并发标签静默覆盖。
           */
          if (!BLOB_WHOLE_STORES.has(store) && !expected) {
            try { atomicWriteBlob(abs, text) } catch (e) {
              return sendJson(res, 500, { ok: false, code: 'WRITE_FAILED', error: String(e?.message ?? e) })
            }
            return sendJson(res, 200, { ok: true, revision: blobRevision(store, id, text) })
          }
          const putLocked = async () => {
            let currentText
            try {
              currentText = existsSync(abs)
                ? readFileSync(abs, 'utf8')
                : (store === 'vecRows' && id === '__all__' ? await VEC_ROUTES.synthesizedLegacyText() : null)
            } catch {
              return sendJson(res, 500, { ok: false, error: '外置记录读取失败，未改动原文件' })
            }
            const current = blobRevision(store, id, currentText)
            if (!expected) {
              return sendJson(res, 428, {
                ok: false, code: 'REVISION_REQUIRED',
                error: '该外置整表要求带版本提交；请刷新页面后重试（未改动原文件）',
                revision: current,
              })
            }
            if (expected !== current) {
              return sendJson(res, 409, {
                ok: false, code: 'DATA_CONFLICT',
                error: '该外置数据已在另一个窗口更新；请重新读取并合并本次修改（未改动原文件）',
                revision: current,
              })
            }
            try { atomicWriteBlob(abs, text) } catch (e) {
              return sendJson(res, 500, { ok: false, code: 'WRITE_FAILED', error: String(e?.message ?? e) })
            }
            if (store === 'vecRows' && id === '__all__') await VEC_ROUTES.clearShards()
            const revision = blobRevision(store, id, text)
            res.setHeader('ETag', revision)
            return sendJson(res, 200, { ok: true, revision })
          }
          // 知识库单表写也要先收口未决事务，并与跨表事务持同一组锁，防止绕过日志改半个知识库
          if (KB_TXN_SET.has(store)) {
            return withKbLocks(() => {
              const rec = recoverKbJournalLocked()
              if (!rec.ok) return kbRecoveryRejection(res, rec)
              return putLocked()
            })
          }
          return withBlobLock(store + '\0' + id, putLocked)
        }
        if (req.method === 'DELETE') {
          const expected = req.headers['if-match']
          if (!expected) {
            // 整表删除同样必须带版本：否则「先 GET 整表、再删一条、写回」的客户端
            // 可绕过条件写直接删整表（产品目前不用 DELETE 删 whole，但协议不能留后门）。
            if (BLOB_WHOLE_STORES.has(store)) {
              let text
              try { text = existsSync(abs) ? readFileSync(abs, 'utf8') : null } catch {
                return sendJson(res, 500, { ok: false, error: '外置记录读取失败，未删除原文件' })
              }
              return sendJson(res, 428, {
                ok: false, code: 'REVISION_REQUIRED',
                error: '该外置整表要求带版本删除；请刷新页面后重试（未删除原文件）',
                revision: blobRevision(store, id, text),
              })
            }
            try { unlinkSync(abs) } catch { /* 已不存在视为成功（删除是幂等的） */ }
            return sendJson(res, 200, { ok: true, revision: blobRevision(store, id, null) })
          }
          const delLocked = async () => {
            let currentText
            try {
              currentText = existsSync(abs)
                ? readFileSync(abs, 'utf8')
                : (store === 'vecRows' && id === '__all__' ? await VEC_ROUTES.synthesizedLegacyText() : null)
            } catch {
              return sendJson(res, 500, { ok: false, error: '外置记录读取失败，未删除原文件' })
            }
            if (currentText === null) {
              return sendJson(res, 200, { ok: true, missing: true, revision: blobRevision(store, id, null) })
            }
            const current = blobRevision(store, id, currentText)
            if (expected !== current) {
              return sendJson(res, 409, {
                ok: false, code: 'DATA_CONFLICT',
                error: '该外置数据已在另一个窗口更新；本次删除未执行',
                revision: current,
              })
            }
            try { unlinkSync(abs) } catch { /* 已不存在视为成功 */ }
            if (store === 'vecRows' && id === '__all__') await VEC_ROUTES.clearShards()
            return sendJson(res, 200, { ok: true, revision: blobRevision(store, id, null) })
          }
          if (KB_TXN_SET.has(store)) {
            return withKbLocks(() => {
              const rec = recoverKbJournalLocked()
              if (!rec.ok) return kbRecoveryRejection(res, rec)
              return delLocked()
            })
          }
          return withBlobLock(store + '\0' + id, delLocked)
        }
        return sendJson(res, 405, { ok: false, error: 'method not allowed' })
      }

      return sendJson(res, 404, { ok: false, error: 'unknown api' })
    } catch (e) {
      return sendJson(res, 500, { ok: false, error: e instanceof Error ? e.message : String(e) })
    }
  }

  // ---- 静态 ----
  // 🔴 整段兜底：`statSync` / `readFileSync` 都可能因路径异常、文件被占用、权限问题抛错，
  //    与上面畸形 URL 编码同理 —— 这里任何一个异常都会掀翻整个服务进程。兜住后只影响这一次请求。
  try {
    const abs = resolveStatic(url)
    if (!abs || !existsSync(abs) || !statSync(abs).isFile()) {
      // SPA 兜底：未知路径（含被 resolveStatic 拒绝的畸形 URL）回 index.html
      const idx = path.join(DIST_DIR, 'index.html')
      if (existsSync(idx)) {
        const html = injectPortableFlag(readFileSync(idx, 'utf8'), PORT)
        res.writeHead(200, { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-store' })
        return res.end(html)
      }
      res.writeHead(404); return res.end('Not Found')
    }
    const ext = path.extname(abs).toLowerCase()
    if (ext === '.html') {
      const html = injectPortableFlag(readFileSync(abs, 'utf8'), PORT)
      res.writeHead(200, { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-store' })
      return res.end(html)
    }
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      // 静态资源（带 hash 文件名）可长缓存；index.html 已单独 no-store
      'Cache-Control': ext === '.map' ? 'no-store' : 'public, max-age=31536000',
    })
    createReadStream(abs).pipe(res)
  } catch (e) {
    try {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('静态资源读取失败：' + (e instanceof Error ? e.message : String(e)))
    } catch { /* 连接已断，无从回复 */ }
  }
})

// ---------- 打开浏览器 ----------
function openBrowser(url) {
  try {
    const platform = process.platform
    if (platform === 'win32') {
      // Windows：`start` 是 cmd 内建命令，须经 cmd /c；空标题参数防止把 URL 当窗口标题
      spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore' }).unref()
    } else if (platform === 'darwin') {
      spawn('open', [url], { detached: true, stdio: 'ignore' }).unref()
    } else {
      spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref()
    }
    return true
  } catch (e) {
    log('⚠️ 自动打开浏览器失败（请手动访问上面的地址）：', e.message)
    return false
  }
}

// ---------- 进程级兜底 ----------
//
// 🔴 本服务是便携版数据的**唯一落盘通道**：浏览器里的 JS 写不了应用目录，全靠它。
//    进程一挂，作者以为「一直在存」的改动就再也回不到 U 盘 —— **静默退出比报错糟糕得多**
//    （报错至少还看得见，静默退出是"存了但没存"）。
//    上面各处已逐点兜住已知异常，这里再兜一层**未知**异常：记下来、继续活着。
process.on('uncaughtException', (e) => {
  console.error('[portable] ⚠️ 未捕获异常（服务继续运行，但请留意）：', e?.message ?? e)
})
process.on('unhandledRejection', (e) => {
  console.error('[portable] ⚠️ 未处理的 Promise 拒绝（服务继续运行）：', e?.message ?? e)
})
// listen 成功之后的运行时错误（端口被抢占等）也要看见，否则又是一次"服务没了但没人知道"
server.on('error', (e) => {
  console.error('[portable] ⚠️ 服务出错：', e?.message ?? e)
})

// ---------- 启动 ----------
let PORT = 0

async function main() {
  const existing = await probeExisting()
  if (existing) {
    const url = `http://127.0.0.1:${existing}`
    log(`检测到本便携版已在运行（端口 ${existing}）—— 直接复用，不再另起一个实例（防两个客户端互相覆盖数据）。`)
    log(`地址：${url}`)
    if (ARGS.open) openBrowser(url)
    return
  }

  // 用系统维护的本机监听端口持有目录独占权：即使进程异常退出，系统也会释放。
  // 哈希碰撞或端口被其他程序占用时保守拒绝启动，不假定对方拥有同一目录。
  const guardPort = 20000 + Buffer.from(instanceIdentity, 'hex').readUInt32BE(0) % 10000
  const guard = createServer((_req, res) => { res.writeHead(404); res.end() })
  try {
    await new Promise((resolve, reject) => {
      guard.once('error', reject)
      guard.listen(guardPort, '127.0.0.1', resolve)
    })
  } catch {
    fail('便携目录的本机独占端口已占用，已拒绝同时启动；请检查是否有其他实例。')
  }

  // 上次中断的知识库事务在这里收口；发现并发修改则保留日志并阻断知识库写入（其余功能不受影响）
  try {
    const rec = await withKbLocks(() => recoverKbJournalLocked())
    if (rec.recovered) log(`已恢复上次中断的知识库事务（${rec.recovered} 个文件）`)
    if (!rec.ok) console.error('[portable] ⚠️ 知识库事务恢复未完成：', rec.error ?? '', '（知识库写入将被拒绝，直到核对完成）')
  } catch (e) {
    console.error('[portable] ⚠️ 知识库事务恢复异常：', e?.message ?? e)
  }

  // 显式参数优先；默认启动时优先使用上次成功的端口，避免空闲端口变化导致旧页面断连。
  PORT = await pickPort(ARGS.port || previousPort())
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(PORT, '127.0.0.1', resolve)
  })

  writeFileSync(PORT_LOCK, String(PORT), 'utf8')
  try { writeFileSync(LAST_PORT, String(PORT), 'utf8') } catch (e) {
    console.error('[portable] ⚠️ 无法记录上次端口，重启后可能需要重新打开页面：', e?.message ?? e)
  }
  const url = `http://127.0.0.1:${PORT}`

  // 连接模式服务 + Agent 可写工具宿主：起独立随机端口（桥用 host 文件里的 port + token 连接）。
  // 失败不阻断便携服务：只读 / 写作仍照常工作，模式面板会显示阻断原因与恢复入口。
  try {
    await ensureModeService()
  } catch (error) {
    console.error('[portable] ⚠️ 连接模式服务启动失败（不影响正常写作）：', error?.message ?? error)
  }

  log('==================================================')
  log('  青春幻想引擎 · 便携版已启动')
  log(`  地址：${url}`)
  log(`  数据：${DATA_FILE}`)
  log('  （关闭本窗口即停止服务；数据已随时落盘到上面这个文件）')
  log('==================================================')

  if (ARGS.open) {
    const ok = openBrowser(url)
    if (!ok) log(`请手动在浏览器打开：${url}`)
  }

  const shutdown = () => {
    try { PORTABLE_INDEX?.close() } catch { /* 忽略 */ }
    try { if (existsSync(PORT_LOCK)) writeFileSync(PORT_LOCK, '', 'utf8') } catch { /* 忽略 */ }
    for (const controller of modeSwitchControllers.values()) {
      try { controller.abort() } catch { /* 退出阶段不阻断 */ }
    }
    const done = () => process.exit(0)
    if (!modeService) { done(); return }
    // 先释放唯一宿主锁与监听器；关闭失败也要限时退出，遗留锁由下次启动的「安全恢复」处理。
    const timer = setTimeout(done, 3000)
    Promise.resolve(modeService.close()).catch(() => undefined).finally(() => {
      clearTimeout(timer)
      done()
    })
  }
  process.on('SIGINT', shutdown)
  process.on('SIGTERM', shutdown)
}

main().catch(e => fail(e instanceof Error ? e.message : String(e)))
