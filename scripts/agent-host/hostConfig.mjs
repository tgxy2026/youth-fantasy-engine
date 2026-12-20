// ============ Agent 宿主 · 配置与授权范围（3.8.4 · C2/F5 从 core.mjs 拆出）============
//
// 独立本机文件持久化：不写进作品数据（不随云同步 / 导出外泄）。
// core.mjs 仍作为门面重新导出这些函数，调用方与类型声明保持不变。
'use strict'

import fs from 'node:fs'
import path from 'node:path'
import { randomBytes } from 'node:crypto'

export const HOST_VERSION = 1
export const ACTIONS = ['setting:create', 'setting:write', 'form:write', 'table:create', 'table:write', 'table:delete', 'volume:create', 'volume:write', 'chapter:create', 'chapter:write', 'chapter:delete', 'inspiration:write', 'map:create', 'map:write', 'map:delete', 'canvas:write', 'world:read', 'world:write', 'backup:restore', 'chapter:restore', 'report:write', 'task:write']
const MAX_GRANTED_PROJECTS = 200

export function emptyScope() {
  return { projects: [] }
}

/** 与 `src/lib/agentHost/contract.ts::normalizeAgentScope` 同口径（失败关闭） */
export function normalizeScope(raw) {
  const list = raw && typeof raw === 'object' ? raw.projects : null
  if (!Array.isArray(list)) return emptyScope()
  const seen = new Set()
  const projects = []
  for (const item of list) {
    if (projects.length >= MAX_GRANTED_PROJECTS) break
    const projectId = item && typeof item.projectId === 'string' ? item.projectId.trim() : ''
    if (!projectId || seen.has(projectId)) continue
    const actions = Array.isArray(item.actions)
      ? Array.from(new Set(item.actions.filter(a => typeof a === 'string' && ACTIONS.includes(a))))
      : []
    if (!actions.length) continue
    seen.add(projectId)
    projects.push({ projectId, actions })
  }
  return { projects }
}

export function actionAllowed(scope, projectId, action) {
  if (!projectId) return false
  const grant = (scope.projects || []).find(p => p.projectId === projectId)
  return !!grant && grant.actions.includes(action)
}

// ---------- 原子写 ----------

export function writeAtomicSync(file, text) {
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(tmp, text, 'utf8')
  try { renameWithRetrySync(tmp, file) } catch (error) {
    try { fs.unlinkSync(tmp) } catch { /* 清理失败不影响主流程 */ }
    throw error
  }
}

/**
 * Windows 上 rename 可能被杀软 / 文件监视**瞬时占用**而报 EPERM / EACCES / EBUSY
 * （2026-11-26 全量审计：agent.host 证据生产者 15 个用例因此连带失败，单独复跑全绿）。
 * 账本写是同步路径，用 Atomics.wait 做很短的阻塞退避；非占用类错误立即抛出。
 */
function renameWithRetrySync(from, to) {
  const delays = [10, 20, 50, 100, 200]
  for (let attempt = 0; ; attempt++) {
    try {
      fs.renameSync(from, to)
      return
    } catch (error) {
      const code = error && error.code
      if ((code !== 'EPERM' && code !== 'EACCES' && code !== 'EBUSY') || attempt >= delays.length) throw error
      try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delays[attempt]) } catch { /* 环境不支持就立即重试 */ }
    }
  }
}

export function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return null }
}

// ---------- 配置 ----------

export function loadConfig(file, tokenOverride = '') {
  const raw = readJson(file)
  // 3.8.0 · S1-2：主密钥在凭证仓，配置文件里只写派生后的本地 token
  const derived = typeof tokenOverride === 'string' && tokenOverride.length >= 32 ? tokenOverride : ''
  const port = raw && Number.isInteger(raw.port) ? raw.port : 0
  const lastPort = raw && Number.isInteger(raw.lastPort) && raw.lastPort > 0 && raw.lastPort <= 65535
    ? raw.lastPort
    : (port > 0 && port <= 65535 ? port : 0)
  return {
    version: HOST_VERSION,
    enabled: raw && raw.enabled === true,
    scope: normalizeScope(raw && raw.scope),
    port,
    lastPort,
    token: derived || (raw && typeof raw.token === 'string' && raw.token.length >= 32 ? raw.token : randomBytes(32).toString('hex')),
    updatedAt: raw && typeof raw.updatedAt === 'number' ? raw.updatedAt : 0,
  }
}

export function saveConfig(file, config) {
  const port = Number.isInteger(config.port) ? config.port : 0
  const lastPort = Number.isInteger(config.lastPort) && config.lastPort > 0 && config.lastPort <= 65535
    ? config.lastPort
    : (port > 0 && port <= 65535 ? port : 0)
  const out = {
    version: HOST_VERSION,
    enabled: config.enabled === true,
    scope: normalizeScope(config.scope),
    port,
    lastPort,
    token: config.token,
    updatedAt: Date.now(),
  }
  writeAtomicSync(file, JSON.stringify(out, null, 2) + '\n')
  try { fs.chmodSync(file, 0o600) } catch { /* Windows / 某些文件系统不支持，忽略 */ }
  return out
}
