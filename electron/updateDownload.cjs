// ============ 应用内下载安装包（主进程专用内核）============
//
// 2026-10-07 · 2.9.0：把「检查更新」的终点从「开系统浏览器」改成「应用内下载 + 拉起安装器」。
// 主人拍板口径：**下到「下载」文件夹 · 下完自动拉起安装器 · 只比对文件大小**。
//
// 🔴 边界（与 net:fetch 同源的安全约束，逐条对齐）：
//   · **只允许 http/https** —— 防 file:// 被借去读本地文件；
//   · **不带任何用户数据** —— 不附加项目名/机器信息/统计/自定义 cookie（继承 Chromium 默认栈的头）；
//   · **落盘位置与文件名由主进程决定** —— 渲染层给的是「原始文件名」而不是路径，且强制 .exe
//     并做字符清洗（防 `..\..\` 之类穿越、防控制字符）；
//   · **先写 `<name>.part`，成功后再改名** —— 中断/失败不会留下半截 .exe 被用户误当成品双击；
//   · **下完比对大小**（主人选的口径）：以响应 `content-length` 为准做**精确比对**；
//     3.6.2 起若调用方给了 `expectedSha256`（来自自建 version.json）**再算一遍 sha256 精确比对** ——
//     不符就删 `.part` 并返回 `sha256-mismatch`，**绝不进入后面拉起安装器那一步**。
//     Gitee 兜底通道不提供摘要，此时如实返回 `verified:false`（界面显示"未校验"），不假装校验过。
//   · 额外挡一道**兜底页**：Gitee 在要求登录/限流时会回一个网页，若直接存成 .exe 用户会双击到
//     一个网页文本 —— 判定以**文件头**为准（真安装包是 PE，头两字节必为 `MZ`，见 looksLikeExe）。
//     ⚠️ 不要退回「查 content-type 是不是 text/html」：实测 Gitee 把网页以 `text/plain` 返回，
//     那条判据在真机探针里被绕过过。
//
// 🔴 永不 throw：Electron 跨 IPC 的异常会被重新包装、原始信息丢失，一律返回结构化结果。
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const { Transform } = require('stream')
const { pipeline } = require('stream/promises')
const { Readable } = require('stream')

let cachedPubKey = undefined
function loadManifestPublicKey() {
  if (cachedPubKey !== undefined) return cachedPubKey
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(__dirname, 'manifestPublicKey.json'), 'utf8'))
    if (raw && raw.alg === 'ed25519' && typeof raw.keyId === 'string' && typeof raw.publicKeyPem === 'string') {
      cachedPubKey = { keyId: raw.keyId, publicKey: crypto.createPublicKey(raw.publicKeyPem) }
      return cachedPubKey
    }
  } catch {
    /* 未配置公钥时视作不可验签 */
  }
  cachedPubKey = null
  return null
}

/**
 * 规范化更新清单待签载荷（与 src/lib/app/versionManifest.ts / scripts/release-version-manifest.mjs 同契约）。
 * 固定键序覆盖 schema / version / releasedAt / channel / minSupported / webBuildId / assets。
 */
function canonicalManifestPayload(m) {
  const assets = Array.isArray(m && m.assets)
    ? m.assets.map((a) => ({
        kind: String((a && a.kind) || ''),
        name: String((a && a.name) || ''),
        size: typeof (a && a.size) === 'number' && Number.isFinite(a.size) && a.size >= 0 ? Math.floor(a.size) : 0,
        sha256: String((a && a.sha256) || '').trim().toLowerCase(),
        url: String((a && a.url) || ''),
      }))
    : []
  return JSON.stringify({
    schema: m && m.schema,
    version: String((m && m.version) || ''),
    releasedAt: String((m && m.releasedAt) || ''),
    channel: String((m && m.channel) || ''),
    minSupported: String((m && m.minSupported) || ''),
    webBuildId: String((m && m.webBuildId) || ''),
    assets,
  })
}

/**
 * 校验更新清单 Ed25519 签名（4.0.6 · T1.1）。
 * 返回：
 *   - 'verified'：存在合法 signature 且通过内置公钥验签
 *   - 'unverified'：清单无 signature 字段（旧版清单过渡期，如实降级）
 *   - 'invalid'：清单带 signature 但格式/alg/keyId/签名字节任一不符 → 必须硬拒绝
 */
function verifyManifestSignature(manifest) {
  if (!manifest || typeof manifest !== 'object') return 'invalid'
  if (manifest.signatureMalformed === true) return 'invalid'
  const sig = manifest.signature
  if (sig === undefined || sig === null) return 'unverified'
  if (typeof sig !== 'object' || Array.isArray(sig)) return 'invalid'
  if (sig.alg !== 'ed25519' || typeof sig.keyId !== 'string' || typeof sig.sig !== 'string') {
    return 'invalid'
  }
  const sigStr = sig.sig.trim()
  if (!/^[A-Za-z0-9+/]{86}==$/.test(sigStr)) return 'invalid'
  const pub = loadManifestPublicKey()
  if (!pub || sig.keyId !== pub.keyId) return 'invalid'
  try {
    const payload = Buffer.from(canonicalManifestPayload(manifest), 'utf8')
    const sigBuf = Buffer.from(sigStr, 'base64')
    if (sigBuf.length !== 64 || sigBuf.toString('base64') !== sigStr) return 'invalid'
    return crypto.verify(null, payload, pub.publicKey, sigBuf) ? 'verified' : 'invalid'
  } catch {
    return 'invalid'
  }
}

/** 单次下载的总超时：113MB 在慢网下也要给足（30 分钟） */
const DOWNLOAD_TIMEOUT_MS = 30 * 60 * 1000
/** 进度推送节流：至少间隔 200ms 才发一次 IPC（避免刷爆渲染层） */
const PROGRESS_INTERVAL_MS = 200

/** 当前进行中的下载（同一时刻只允许一个；新的会先中止旧的） */
let activeAbort = null

/**
 * 清洗安装包文件名。
 * 只取 basename（防路径穿越）、剔除控制字符与 Windows 非法字符、强制 .exe 结尾。
 * 非法时返回空串（调用方据此拒绝，不猜一个名字出来）。
 */
function sanitizeInstallerName(raw) {
  const base = String(raw || '').split(/[\\/]/).pop() || ''
  const cleaned = base
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[<>:"|?*]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (!cleaned || !/\.exe$/i.test(cleaned)) return ''
  return cleaned.slice(0, 120)
}

/** 中止当前下载；返回是否真的中止了一个（供 IPC 回报） */
function cancelActiveDownload() {
  if (!activeAbort) return false
  try {
    activeAbort.abort()
  } catch {
    /* 已结束，忽略 */
  }
  return true
}

/**
 * 规范化期望摘要：只认 64 位十六进制（大小写皆可）→ 小写。
 * 其它（空、缺字段、被截断、含非 hex）一律返回空串 = **未提供**。
 * 🔴 不能"猜一个"或"补零"：错的期望值会让每一个好包都被判坏，等于把更新通道关死。
 */
function normalizeExpectedSha256(raw) {
  const s = String(raw || '').trim()
  if (s.length !== 64 || !/^[0-9a-fA-F]{64}$/.test(s)) return ''
  return s.toLowerCase()
}

/**
 * 判断落盘的文件是不是真正的 PE 可执行文件（头两字节 `MZ` = 0x4D 0x5A）。
 *
 * 🔴 为什么以**文件头**为准，而不是查 `content-type`（2026-10-07 实机探针的教训）：
 *   原本按「content-type 含 text/html 就拒绝」挡兜底页，但实测 **Gitee 把仓库网页以
 *   `text/plain; charset=utf-8` 返回** —— 那个 45KB 的网页被当成安装包存了下来（拦截被绕过）。
 *   文件头判据同时挡住：HTML 页 / JSON 报错页 / 登录墙截断的响应，且对真安装包零误判。
 */
function looksLikeExe(file) {
  let fd = null
  try {
    fd = fs.openSync(file, 'r')
    const head = Buffer.alloc(2)
    const n = fs.readSync(fd, head, 0, 2, 0)
    return n === 2 && head[0] === 0x4d && head[1] === 0x5a
  } catch {
    return false
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd)
      } catch {
        /* 关不掉不影响判定 */
      }
    }
  }
}

/**
 * 下载安装包到 `dir`，文件名用 `fileName`（清洗后）。
 *
 * @param {object} o
 * @param {string} o.url        安装包直链（http/https）
 * @param {string} o.dir        目标目录（由主进程传入，如 app.getPath('downloads')）
 * @param {string} o.fileName   原始文件名（只取 basename 并清洗）
 * @param {string} [o.expectedSha256] 期望摘要（来自自建清单）；缺失/非法即"不校验"，结果里 verified:false
 * @param {(p:{received:number,total:number,percent:number})=>void} [o.onProgress]
 * @returns {Promise<
 *   {ok:true,path:string,size:number,verified:boolean} |
 *   {ok:false,cancelled?:true,reason?:string,error:string}
 * >}
 */
async function downloadInstaller({ url, dir, fileName, expectedSha256, manifest, onProgress }) {
  // 4.0.6 · T1.1：若传入了更新清单，带签名但验签未通过时硬拒绝下载；验签通过时进一步校验 url 与 sha256 必须匹配清单资产
  if (manifest !== undefined && manifest !== null) {
    const sigStatus = verifyManifestSignature(manifest)
    if (sigStatus === 'invalid') {
      return {
        ok: false,
        reason: 'manifest-signature-invalid',
        error: '更新清单签名校验未通过，已拒绝下载（清单可能已被篡改）',
      }
    }
    if (sigStatus === 'verified' && Array.isArray(manifest.assets)) {
      const normSha = normalizeExpectedSha256(expectedSha256)
      const matched = manifest.assets.some((a) =>
        a && a.kind === 'win-setup'
        && String(a.url || '') === String(url)
        && String(a.sha256 || '').trim().toLowerCase() === normSha
      )
      if (!matched) {
        return {
          ok: false,
          reason: 'manifest-signature-invalid',
          error: '下载地址或校验摘要与已验签清单不符，已拒绝下载',
        }
      }
    }
  }
  let target
  try {
    target = new URL(String(url))
  } catch {
    return { ok: false, error: '下载地址不合法' }
  }
  if (target.protocol !== 'http:' && target.protocol !== 'https:') {
    return { ok: false, error: '不允许的协议：' + target.protocol }
  }

  const name = sanitizeInstallerName(fileName) || sanitizeInstallerName(decodeURIComponent(target.pathname))
  if (!name) return { ok: false, error: '安装包文件名不合法（须以 .exe 结尾）' }

  const dest = path.join(dir, name)
  const part = dest + '.part'

  // 同一时刻只跑一个下载：先把上一个收掉，避免两个流抢同一个 .part
  if (activeAbort) cancelActiveDownload()

  const ctrl = new AbortController()
  activeAbort = ctrl
  const timer = setTimeout(() => ctrl.abort(), DOWNLOAD_TIMEOUT_MS)

  let received = 0
  let lastSentAt = 0
  const report = (total) => {
    if (typeof onProgress !== 'function') return
    const now = Date.now()
    if (now - lastSentAt < PROGRESS_INTERVAL_MS) return
    lastSentAt = now
    onProgress({
      received,
      total,
      percent: total > 0 ? Math.min(100, Math.round((received / total) * 100)) : 0,
    })
  }

  try {
    // 残留的 .part 先清掉（上次中断留下的；不清会让本次写入位置错乱）
    try {
      fs.unlinkSync(part)
    } catch {
      /* 不存在即可 */
    }

    const res = await fetch(target.toString(), { redirect: 'follow', signal: ctrl.signal })
    if (!res.ok) {
      return { ok: false, error: `服务器返回 ${res.status}${res.statusText ? ' ' + res.statusText : ''}` }
    }
    if (res.url && !/^https?:/i.test(res.url)) {
      return { ok: false, error: '被重定向到非 http(s) 地址，已中止' }
    }
    if (!res.body) return { ok: false, error: '响应没有内容' }

    const total = Number(res.headers.get('content-length') || 0) || 0
    const out = fs.createWriteStream(part)
    const expectSha = normalizeExpectedSha256(expectedSha256)
    // 摘要边下边算（不额外读一遍磁盘：113MB 再读一次既慢又占内存）
    const hasher = expectSha ? crypto.createHash('sha256') : null
    let counted = 0
    const counter = new Transform({
      transform(chunk, _enc, cb) {
        counted += chunk.length
        received = counted
        if (hasher) hasher.update(chunk)
        report(total)
        cb(null, chunk)
      },
    })

    await pipeline(Readable.fromWeb(res.body), counter, out)
    report(total)

    // 大小比对（主人选的口径）：有 content-length 就必须精确相等；没有则只能确认「非空」
    if (total > 0 && counted !== total) {
      try {
        fs.unlinkSync(part)
      } catch {
        /* 清理失败不掩盖真实错误 */
      }
      return { ok: false, error: `下载不完整（${counted} / ${total} 字节），已丢弃，请重试` }
    }
    if (counted === 0) {
      try {
        fs.unlinkSync(part)
      } catch {
        /* 同上 */
      }
      return { ok: false, error: '下载到的文件是空的，已丢弃' }
    }

    // 🔴 兜底页拦截（见 looksLikeExe 的注释：Gitee 的网页是 text/plain，「查 content-type」判不准）
    //    先于摘要比对：兜底页的"原因"对用户更有用（去登录/被限流），而不是干巴巴一句"摘要不符"。
    if (!looksLikeExe(part)) {
      try {
        fs.unlinkSync(part)
      } catch {
        /* 同上 */
      }
      return { ok: false, error: '下载到的不是可执行文件（可能需要登录或被限流），请改用夸克网盘' }
    }

    /**
     * 摘要校验（3.6.2）：只在清单给了摘要时做。
     * 🔴 不符就删 `.part` —— 半个坏包留在「下载」目录里，用户下次双击的是它。
     * 🔴 这里返回失败即意味着**不会进入拉起安装器那一步**（调用方只在 ok:true 时 openPath）。
     */
    let verified = false
    if (hasher) {
      const actual = hasher.digest('hex')
      if (actual !== expectSha) {
        try {
          fs.unlinkSync(part)
        } catch {
          /* 同上 */
        }
        return {
          ok: false,
          reason: 'sha256-mismatch',
          error: '安装包完整性校验未通过（sha256 与清单不符），已丢弃，请重试或换用夸克网盘',
        }
      }
      verified = true
    }

    // 临时名 → 正式名（同目录 rename 是原子的；既有同名文件会被覆盖）
    try {
      fs.renameSync(part, dest)
    } catch (e) {
      try {
        fs.unlinkSync(part)
      } catch {
        /* 同上 */
      }
      return { ok: false, error: `安装包落盘失败（${(e && e.code) || 'IO'}）：可能旧安装包正被占用，请先关掉它` }
    }

    return { ok: true, path: dest, size: counted, verified }
  } catch (e) {
    try {
      fs.unlinkSync(part)
    } catch {
      /* 同上 */
    }
    const aborted = e && (e.name === 'AbortError' || e.code === 'ABORT_ERR')
    return aborted
      ? { ok: false, cancelled: true, error: '已取消下载' }
      : { ok: false, error: String((e && e.message) || e) }
  } finally {
    clearTimeout(timer)
    if (activeAbort === ctrl) activeAbort = null
  }
}

module.exports = { downloadInstaller, cancelActiveDownload, sanitizeInstallerName, canonicalManifestPayload, verifyManifestSignature }
