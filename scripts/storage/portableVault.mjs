/**
 * 便携版凭证仓（Phase S1-2）
 *
 * 位置：`<应用根>/data/.vault.local.json`（0600）。**默认免密**（用户已确认）：
 * 便携版没有 OS 安全存储，免密模式靠「独立文件 + 限制权限 + 不进整库 JSON」防外泄；
 * 文件里 `protection: 'none'` 是显式标记，不做任何"看起来加密"的伪装。
 *
 * 🔴 只读写自己的文件；任何 ref 都过白名单正则，不进路径。
 * 🔴 写入失败不更新内存（否则界面显示已保存、磁盘上却没有）。
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync, existsSync } from 'node:fs'
import path from 'node:path'
import { randomBytes } from 'node:crypto'

const REF_RE = /^vault:[a-z0-9][a-z0-9:_-]{0,80}$/
const MAX_VALUE = 16 * 1024

function emptyDoc() {
  return { version: 1, protection: 'none', updatedAt: 0, items: {} }
}

export function createPortableVault({ dataDir }) {
  const file = path.join(dataDir, '.vault.local.json')
  const tmp = `${file}.tmp`
  let doc = null
  let locked = false
  let reason = ''

  function load() {
    if (doc) return
    if (!existsSync(file)) { doc = emptyDoc(); return }
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8'))
      if (!parsed || parsed.version !== 1 || typeof parsed.items !== 'object') throw new Error('格式不正确')
      doc = { ...emptyDoc(), ...parsed, items: { ...parsed.items } }
    } catch (e) {
      locked = true
      reason = `凭证文件读取失败（${e && e.message ? e.message : String(e)}）—— 已锁定写入以保护原文件`
      doc = emptyDoc()
    }
  }

  function persist() {
    mkdirSync(dataDir, { recursive: true })
    doc.updatedAt = Date.now()
    writeFileSync(tmp, JSON.stringify(doc, null, 2), { encoding: 'utf8', mode: 0o600 })
    renameSync(tmp, file)
  }

  function status() {
    load()
    return {
      available: true,
      locked,
      backend: 'portable-file',
      count: Object.keys(doc.items).length,
      needsReEncryption: false,
      ...(reason ? { reason } : {}),
    }
  }

  function has(ref) {
    load()
    return !!doc.items[ref]
  }

  function set(ref, value) {
    load()
    if (!REF_RE.test(String(ref || ''))) return { ok: false, error: '引用格式不合法' }
    const v = String(value ?? '')
    if (!v) return { ok: false, error: '密钥为空' }
    if (v.length > MAX_VALUE) return { ok: false, error: '密钥超长' }
    if (locked) return { ok: false, error: reason || '凭证仓已锁定' }
    const prev = doc.items[ref]
    doc.items[ref] = { value: v, savedAt: Date.now() }
    try {
      persist()
      return { ok: true }
    } catch (e) {
      if (prev) doc.items[ref] = prev
      else delete doc.items[ref]
      return { ok: false, error: e && e.message ? e.message : String(e) }
    }
  }

  function del(ref) {
    load()
    if (locked) return { ok: false, error: reason || '凭证仓已锁定' }
    if (!doc.items[ref]) return { ok: true }
    const prev = doc.items[ref]
    delete doc.items[ref]
    try {
      persist()
      return { ok: true }
    } catch (e) {
      doc.items[ref] = prev
      return { ok: false, error: e && e.message ? e.message : String(e) }
    }
  }

  function preview(ref) {
    load()
    const item = doc.items[ref]
    if (!item) return { ok: false, error: '没有这条凭证' }
    const p = String(item.value ?? '')
    return { ok: true, mask: p.length < 10 ? '••••' : `${p.slice(0, 3)}…${p.slice(-4)}` }
  }

  /** 服务端内部取密（S1-3 的代理注入用；不暴露成 HTTP 路由） */
  function get(ref) {
    load()
    if (locked) throw new Error(reason || '凭证仓已锁定')
    const item = doc.items[ref]
    if (!item) throw new Error('没有这条凭证')
    return String(item.value ?? '')
  }

  return { status, has, set, delete: del, preview, get, file }
}

/** 生成一个 32 字节随机数（预留给将来的口令盐/会话 token） */
export function randomToken() {
  return randomBytes(32).toString('hex')
}
