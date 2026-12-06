// 同步自检 · 云端客户端与“另一台设备”模拟（从 syncSelftest.cjs 拆出，行为零改动）
// 判据只能从服务器读：本机说“已同步”是自我声明，云端 revision 才是事实。
'use strict'

const crypto = require('crypto')

/**
 * 业务接口的最小客户端。
 * 🔴 判据只能从**服务器**读：本机说"已同步"是自我声明，云端 revision 才是事实。
 */
function makeCloud(baseUrl, getToken) {
  const call = async (method, p, body) => {
    const token = getToken()
    if (!token) return { ok: false, status: 0, error: '主进程没有令牌', json: null }
    const headers = { Authorization: `Bearer ${token}` }
    if (body) headers['Content-Type'] = 'application/json'
    try {
      const r = await fetch(baseUrl + p, {
        method,
        headers,
        body: body ? JSON.stringify(body) : undefined,
      })
      const text = await r.text()
      let json = null
      try { json = JSON.parse(text) } catch { /* 非 JSON 由调用方看 status */ }
      return { ok: r.ok, status: r.status, json, text, error: json && json.error ? String(json.error) : '' }
    } catch (err) {
      return { ok: false, status: 0, error: err && err.message ? String(err.message) : '请求失败', json: null }
    }
  }
  return {
    call,
    list: () => call('GET', '/api/v2/projects'),
    state: (pid) => call('GET', `/api/v2/projects/${pid}`),
    manifest: (pid) => call('GET', `/api/v2/projects/${pid}/manifest`),
    object: (pid, hash) => call('GET', `/api/v2/projects/${pid}/objects/${hash}`),
    commit: (pid, payload) => call('POST', `/api/v2/projects/${pid}/commit`, payload),
    /** 原始字节上传（对象是内容寻址的，正文不能当 JSON 字符串拼） */
    putObject: async (pid, hash, bytes) => {
      const token = getToken()
      if (!token) return { ok: false, status: 0, error: '主进程没有令牌' }
      try {
        const r = await fetch(`${baseUrl}/api/v2/projects/${pid}/objects/${hash}`, {
          method: 'PUT',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/octet-stream' },
          body: bytes,
        })
        const text = await r.text()
        let json = null
        try { json = JSON.parse(text) } catch { /* 非 JSON 忽略 */ }
        return { ok: r.ok, status: r.status, json, error: json && json.error ? String(json.error) : '' }
      } catch (err) {
        return { ok: false, status: 0, error: err && err.message ? String(err.message) : '上传失败' }
      }
    },
  }
}

/** 用用户名密码换一次会话 Cookie（桌面授权地址需要已登录的浏览器会话） */
async function apiLogin(baseUrl, name, password) {
  const r = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, password }),
  })
  const body = await r.json().catch(() => ({}))
  if (!r.ok) return { ok: false, status: r.status, error: String((body && body.error) || `HTTP ${r.status}`) }
  const raw = r.headers.get('set-cookie') || ''
  const m = /yfe_sid=([^;]+)/.exec(raw)
  if (!m) return { ok: false, status: r.status, error: '登录成功但没有拿到会话 Cookie' }
  return { ok: true, sid: m[1], user: body && body.user ? body.user : null }
}

/** 注册一个一次性测试账号（服务端需 `YFE_REGISTER=open`） */
async function apiRegister(baseUrl, name, password) {
  const r = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, password }),
  })
  const body = await r.json().catch(() => ({}))
  if (!r.ok) return { ok: false, status: r.status, error: String((body && body.error) || `HTTP ${r.status}`) }
  return { ok: true }
}
/**
 * 以"另一台设备"的身份提交一个云端新版本。
 *
 * 【做法】挑云端清单里**最大的文本对象**（整本正文），改一处、按内容寻址重新传一份，
 * 再把清单里对它的引用换成新哈希，以当前 revision 为基线提交。
 * 服务端只看 protocol / epoch / baseRevision / 对象齐备，不区分谁提交 ⇒ 与真实另一台设备等价。
 *
 * 🔴 为什么自己挑对象而不复用上一步的哈希：覆盖本机/两份都留都会换掉云端引用的对象，
 *    旧哈希可能已经不在清单里；按"最大的文本对象"挑，任何状态都能找到那个正文。
 *
 * @returns {{base:number, revision:number, marker:string, hash:string, before:string}}
 */
/** 在 JSON 结构里找一个字符串字段追加标记（保证序列化后仍是合法 JSON） */
function markInJson(node, marker) {
  if (typeof node === 'string') return false
  if (Array.isArray(node)) {
    for (let i = node.length - 1; i >= 0; i--) {
      if (typeof node[i] === 'string') { node[i] += marker; return true }
      if (node[i] && typeof node[i] === 'object' && markInJson(node[i], marker)) return true
    }
    return false
  }
  if (node && typeof node === 'object') {
    for (const k of Object.keys(node)) {
      if (typeof node[k] === 'string') { node[k] += marker; return true }
      if (node[k] && typeof node[k] === 'object' && markInJson(node[k], marker)) return true
    }
  }
  return false
}

async function simulateRemoteCommit(cloud, pid, tag) {
  const man = await cloud.manifest(pid)
  if (!man.ok || !man.json || !man.json.manifest) throw new Error(`读云端清单失败：${man.error || man.status}`)
  const base = man.json.revision
  const list = (man.json.manifest.objects || []).filter((e) => e && typeof e.hash === 'string' && e.hash)
  if (!list.length) throw new Error('云端清单里没有内容对象')
  const sorted = list.slice().sort((a, b) => (Number(b.bytes) || 0) - (Number(a.bytes) || 0))
  let target = null
  let text = ''
  for (const e of sorted.slice(0, 4)) {
    const o = await cloud.object(pid, e.hash)
    const body = String(o.text || '')
    // 只认 JSON 形态的正文分片：图片/blob 是 base64，改它没有意义
    if (o.ok && /^[[{]/.test(body.trim())) { target = e; text = body; break }
  }
  if (!target) throw new Error('云端找不到可改的正文对象')

  /**
   * 🔴 必须**保持 JSON 合法**：第一版是直接在原文末尾追加一句话，
   *    结果云端这一版的对象不再是合法 JSON ⇒ 「用云端覆盖本机」下载后解析失败，
   *    界面只说"1 份内容没下到，本次不切换"（很像网络问题，其实是自检自己把数据弄坏了）。
   *    现在改成解析 → 在某个字符串字段里追加标记 → 重新序列化。
   */
  const marker = `【${tag} ${Date.now()}】`
  let payload = text
  try {
    const parsed = JSON.parse(text)
    if (markInJson(parsed, marker)) payload = JSON.stringify(parsed)
  } catch { /* 不是 JSON 就按原文追加（下面仍会写出去） */ }
  if (payload === text) payload = text + '\n' + marker
  const bytes = Buffer.from(payload, 'utf8')
  const hash = crypto.createHash('sha256').update(bytes).digest('hex')
  const put = await cloud.putObject(pid, hash, bytes)
  if (!put.ok) throw new Error(`上传对象失败：${put.error || put.status}`)

  const next = JSON.parse(JSON.stringify(man.json.manifest))
  let replaced = 0
  for (const k of ['objects', 'assets']) {
    for (const e of next[k] || []) if (e && e.hash === target.hash) { e.hash = hash; e.bytes = bytes.length; replaced++ }
  }
  if (!replaced) throw new Error('清单里没找到要替换的对象（结构变了？）')

  const c = await cloud.commit(pid, { manifest: next, baseRevision: base, opId: `selftest-remote-${Date.now()}` })
  if (!c.ok) throw new Error(`模拟提交失败：${c.error || c.status}（${(c.json && c.json.code) || ''}）`)
  return { base, revision: c.json.revision, marker, hash, before: target.hash }
}

/** 读云端当前 revision（取列表里最近更新的一本）：判据只认服务器 */
async function readCloudRevision(baseUrl, cloud, log) {
  const l = await cloud.list()
  if (!l.ok) {
    if (log) log(`[sync-selftest] 读云端列表失败：${l.error}`)
    return 0
  }
  const ps = (l.json && l.json.projects) || []
  if (!ps.length) return 0
  const target = ps.slice().sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))[0]
  const s = await cloud.state(target.cloudProjectId)
  if (s.ok && s.json && typeof s.json.revision === 'number') return s.json.revision
  return target.revision || 0
}

/** 轮询直到 fn 返回真值；返回该真值，超时返回 0 */
async function pollUntil(fn, totalMs, everyMs) {
  const t0 = Date.now()
  while (Date.now() - t0 < totalMs) {
    const v = await fn()
    if (v) return v
    await new Promise((r) => setTimeout(r, everyMs))
  }
  return 0
}

module.exports = { makeCloud, apiLogin, apiRegister, simulateRemoteCommit, readCloudRevision, pollUntil }
