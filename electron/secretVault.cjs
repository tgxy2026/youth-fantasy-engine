// ============ SecretVault（桌面主进程，Phase S1-2）============
//
// 职责：把 5 类本机凭证加密存进 `userData/vault.enc.json`，**永不跟随 setDataPath 搬进云盘**。
//
// 🔴 为什么单独成文件：`electron/main.cjs` 已 1856 行，逼近结构闸硬上限；
//    凭证仓有独立的失败语义（锁定 / 重加密 / 原子写），塞进主文件既难测也容易被后续改动碰坏。
//
// 🔴 安全边界：
//   · 只用异步 `safeStorage.encryptStringAsync / decryptStringAsync`（Electron 44 已提供）；
//   · 读取或解密失败 ⇒ `locked`：**拒绝一切写入**，绝不用空保险库覆盖原文件；
//   · Linux `basic_text` 后端视为不可用（等同于明文），不静默降级；
//   · 渲染层只拿到 status / has / preview（脱敏），**没有 get**；取密只在主进程内部。
const path = require('path')

const REF_RE = /^vault:[a-z0-9][a-z0-9:_-]{0,80}$/
const MAX_VALUE = 16 * 1024

function emptyDoc() {
  return { version: 1, backend: 'safeStorage', updatedAt: 0, items: {} }
}

function createSecretVault({ safeStorage, fsp, file }) {
  const dir = path.dirname(file)
  let tmpSeq = 0
  let doc = emptyDoc()
  let loaded = false
  let locked = false
  let reason = ''
  let needsReEncryption = false
  let inflight = null

  function encryptionAvailable() {
    try {
      if (!safeStorage || typeof safeStorage.isEncryptionAvailable !== 'function') return false
      if (!safeStorage.isEncryptionAvailable()) return false
      // Linux 无 keyring 时 Chromium 会退到 basic_text（等价明文）；宁可不可用也不静默降级。
      if (typeof safeStorage.getSelectedStorageBackend === 'function') {
        if (safeStorage.getSelectedStorageBackend() === 'basic_text') return false
      }
      return true
    } catch {
      return false
    }
  }

  async function writeDoc() {
    doc.updatedAt = Date.now()
    await fsp.mkdir(dir, { recursive: true })
    const tmp = `${file}.${process.pid}.${++tmpSeq}.tmp`
    const text = JSON.stringify(doc, null, 2)
    try {
      await fsp.writeFile(tmp, text, { encoding: 'utf-8', mode: 0o600 })
      await fsp.rename(tmp, file)
    } catch (err) {
      await fsp.unlink(tmp).catch(() => {})
      throw err
    }
  }

  async function load() {
    if (loaded) return
    if (inflight) return inflight
    inflight = (async () => {
      locked = false
      reason = ''
      if (!encryptionAvailable()) {
        locked = true
        reason = '系统安全存储不可用（或仅剩明文后端）—— 为避免密钥明文落盘，凭证仓已锁定'
        loaded = true
        return
      }
      try {
        const text = await fsp.readFile(file, 'utf-8')
        const parsed = JSON.parse(text)
        if (!parsed || typeof parsed !== 'object' || parsed.version !== 1 || typeof parsed.items !== 'object') {
          throw new Error('凭证仓格式不正确')
        }
        doc = { ...emptyDoc(), ...parsed, items: { ...parsed.items } }
      } catch (e) {
        if (e && e.code === 'ENOENT') {
          doc = emptyDoc() // 首次使用：空仓合法
        } else {
          locked = true
          reason = `凭证仓读取失败（${e && e.message ? e.message : String(e)}）—— 已锁定写入以保护原文件`
        }
      } finally {
        loaded = true
      }
    })().finally(() => { inflight = null })
    return inflight
  }

  async function decryptItem(item) {
    const buf = Buffer.from(String(item.cipher || ''), 'base64')
    const r = await safeStorage.decryptStringAsync(buf)
    if (r.shouldReEncrypt) {
      needsReEncryption = true
      // 键已轮换：立刻用新键重加密并落盘。失败不掩盖原文可读性，只留状态提示。
      try {
        const next = await safeStorage.encryptStringAsync(r.result)
        item.cipher = Buffer.from(next).toString('base64')
        await writeDoc()
        needsReEncryption = false
      } catch { /* 保留旧密文，下次启动会再试 */ }
    }
    return r.result
  }

  async function status() {
    await load()
    return {
      available: encryptionAvailable(),
      locked,
      backend: 'safeStorage',
      count: Object.keys(doc.items || {}).length,
      needsReEncryption,
      ...(reason ? { reason } : {}),
    }
  }

  async function has(ref) {
    await load()
    return !!doc.items[ref]
  }

  async function set(ref, value) {
    await load()
    if (!REF_RE.test(String(ref || ''))) return { ok: false, error: '引用格式不合法' }
    const v = String(value ?? '')
    if (!v) return { ok: false, error: '密钥为空' }
    if (v.length > MAX_VALUE) return { ok: false, error: '密钥超长' }
    if (locked) return { ok: false, error: reason || '凭证仓已锁定' }
    if (!encryptionAvailable()) return { ok: false, error: '系统安全存储不可用，拒绝明文落盘' }
    try {
      const cipher = await safeStorage.encryptStringAsync(v)
      doc.items[ref] = { cipher: Buffer.from(cipher).toString('base64'), savedAt: Date.now() }
      await writeDoc()
      return { ok: true }
    } catch (e) {
      return { ok: false, error: e && e.message ? e.message : String(e) }
    }
  }

  async function del(ref) {
    await load()
    if (locked) return { ok: false, error: reason || '凭证仓已锁定' }
    if (!doc.items[ref]) return { ok: true }
    delete doc.items[ref]
    try {
      await writeDoc()
      return { ok: true }
    } catch (e) {
      return { ok: false, error: e && e.message ? e.message : String(e) }
    }
  }

  async function preview(ref) {
    await load()
    const item = doc.items[ref]
    if (!item) return { ok: false, error: '没有这条凭证' }
    if (locked) return { ok: false, error: reason || '凭证仓已锁定' }
    try {
      const plain = await decryptItem(item)
      return { ok: true, mask: plain.length < 10 ? '••••' : `${plain.slice(0, 3)}…${plain.slice(-4)}` }
    } catch (e) {
      return { ok: false, error: e && e.message ? e.message : String(e) }
    }
  }

  /** 主进程内部取密：只给 netProxy / remoteSync 用，不注册成 IPC。 */
  async function get(ref) {
    await load()
    if (locked) throw new Error(reason || '凭证仓已锁定')
    const item = doc.items[ref]
    if (!item) throw new Error('没有这条凭证')
    return decryptItem(item)
  }

  /** 锁定后重试读取（界面「重试」按钮用） */
  async function retry() {
    loaded = false
    locked = false
    reason = ''
    await load()
    return status()
  }

  return { status, has, set, delete: del, preview, get, retry }
}

/**
 * 注册渲染层可用的 IPC（**没有 get**）。
 * @param {{ ipcMain: import('electron').IpcMain, vault: ReturnType<typeof createSecretVault> }} deps
 */
function registerVaultIpc({ ipcMain, vault }) {
  ipcMain.handle('vault:status', () => vault.status())
  ipcMain.handle('vault:has', (_e, ref) => vault.has(String(ref || '')))
  ipcMain.handle('vault:set', (_e, ref, value) => vault.set(String(ref || ''), String(value ?? '')))
  ipcMain.handle('vault:delete', (_e, ref) => vault.delete(String(ref || '')))
  ipcMain.handle('vault:preview', (_e, ref) => vault.preview(String(ref || '')))
  ipcMain.handle('vault:retry', () => vault.retry())
}

module.exports = { createSecretVault, registerVaultIpc, MAX_VALUE }

// 供 Node 单测直接核对：模块不依赖 Electron 全局。
module.exports.__test = { emptyDoc, REF_RE }
