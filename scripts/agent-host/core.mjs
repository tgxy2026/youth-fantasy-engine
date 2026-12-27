// ============ Agent 宿主核心（3.4.3 可写工具）============
//
// 桌面主进程与便携本地服务**共用**这一份：host 配置 + 请求账本 + 本地 HTTP。
// 页面侧执行器在渲染进程（`src/lib/agentHost/executor.ts`），本文件只负责：
//   · 用随机 token 保护本机端点（猜端口不足以调用）；
//   · 同一次 requestId 的幂等（pending / success / failed / unknown）；
//   · 把调用交给页面（桌面＝IPC；便携＝队列，页面轮询领取）；
//   · 授权范围持久化到**独立的本机文件**，不写进作品数据（不随云同步 / 导出外泄）。
//
// 🔴 只绑 127.0.0.1；Host 必须是本机（防 DNS rebinding，与便携服务同口径）。
// 🔴 不读任何登录凭据；host 文件里只有桥要用的端口与随机 token。
'use strict'

import fs from 'node:fs'
import path from 'node:path'
import { createServer } from 'node:http'
import {
  ACTIONS, HOST_VERSION, emptyScope, normalizeScope, actionAllowed,
  loadConfig, saveConfig,
} from './hostConfig.mjs'
import { CALL_TIMEOUT_MS, createLedger } from './requestLedger.mjs'
import { PAGE_HEADER, isLocalHost, readBody, sameOriginPage, sendJson } from './hostHttp.mjs'
import { MCP_PROTOCOLS, MCP_MAX_AUDIT, createMcpLayer } from './mcpStreamable.mjs'

export { ACTIONS, HOST_VERSION, emptyScope, normalizeScope, actionAllowed, loadConfig, saveConfig }
export { createLedger }
export { PAGE_HEADER, isLocalHost, readBody, sameOriginPage, sendJson }
export { MCP_PROTOCOLS }

export const HOST_FILE_NAME = 'agent-host.json'
export const LEDGER_FILE_NAME = 'agent-host-requests.json'

const DEFAULT_PREFERRED_PORTS = Array.from({ length: 21 }, (_, i) => 18765 + i)
const PKG_VERSION = (() => {
  try {
    const raw = JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8'))
    return typeof raw?.version === 'string' && raw.version ? raw.version : '3.8.4'
  } catch { return '3.8.4' }
})()
// 只读请求不需要幂等账本，也不能把作品正文或设定保存在账本中。
const READ_TOOLS = new Set(['yfe_list_projects', 'yfe_get_project', 'yfe_list_chapters', 'yfe_read_chapter', 'yfe_check_chapter_words', 'yfe_check_chapter_typos', 'yfe_list_setting_tabs', 'yfe_list_setting_cards', 'yfe_read_setting_card', 'yfe_list_data_tabs', 'yfe_read_form', 'yfe_list_table_rows', 'yfe_list_tavern_reports', 'yfe_read_tavern_report', 'yfe_list_chapter_snapshots', 'yfe_read_chapter_snapshot', 'yfe_list_world_sets', 'yfe_list_world_packs', 'yfe_read_world_pack_table', 'yfe_list_project_backups', 'yfe_list_maps', 'yfe_list_map_places', 'yfe_search_project', 'yfe_read_plot_canvas', 'yfe_preview_world_import', 'yfe_preview_backup_restore', 'yfe_list_chapter_trash', 'yfe_list_check_reports', 'yfe_read_check_report', 'yfe_list_agent_tasks', 'yfe_get_agent_task'])
READ_TOOLS.add('yfe_list_inspirations')
READ_TOOLS.add('yfe_preview_entity_rename')
READ_TOOLS.add('yfe_assemble_writing_context')
READ_TOOLS.add('yfe_audit_voiceprint')
READ_TOOLS.add('yfe_audit_repetition')
// 3.9.0 · MCP Resources：仅由 resources/* 通道调用，不进入 BRIDGE_TOOLS 与写入账本。
READ_TOOLS.add('yfe_mcp_list_resources')
READ_TOOLS.add('yfe_mcp_read_resource')

// ---------- 便携页面队列 ----------

export function createPageQueue({ timeoutMs = CALL_TIMEOUT_MS } = {}) {
  let seq = 0
  const waiting = new Map()   // id -> { resolve, timer, clientId }
  const pending = []          // [{ id, payload }]
  const clients = new Map()   // clientId -> lastSeen
  return {
    clients,
    push(payload) {
      const id = `req-${Date.now().toString(36)}-${++seq}`
      return new Promise(resolve => {
        const timer = setTimeout(() => {
          waiting.delete(id)
          const index = pending.findIndex(item => item.id === id)
          if (index >= 0) pending.splice(index, 1)
          resolve({ ok: false, code: 'OUTCOME_UNKNOWN', error: '页面在超时时间内未回传结果（结果不明，请勿盲目重试）' })
        }, timeoutMs)
        waiting.set(id, { resolve, timer })
        pending.push({ id, payload })
      })
    },
    next(clientId) {
      if (typeof clientId !== 'string' || !clientId || clientId.length > 200) return null
      if (typeof clientId === 'string' && clientId) clients.set(clientId, Date.now())
      // 清掉长时间不再轮询的客户端（状态展示用）
      for (const [key, seenAt] of clients) if (Date.now() - seenAt > 30_000) clients.delete(key)
      if (clients.size > 1) {
        for (const waiter of waiting.values()) {
          if (waiter.clientId && waiter.isWrite) waiter.competingPage = true
        }
      }
      if (clients.size > 1 && pending.length && !READ_TOOLS.has(pending[0].payload?.call?.tool)) {
        const blocked = pending.shift()
        const waiter = waiting.get(blocked.id)
        if (waiter) {
          clearTimeout(waiter.timer)
          waiting.delete(blocked.id)
          waiter.resolve({ ok: false, code: 'STORAGE_BLOCKED', error: '检测到多个引擎页面，为避免并发覆盖，请只保留一个页面后重试。' })
        }
        return null
      }
      const item = pending.shift()
      if (item) {
        const waiter = waiting.get(item.id)
        if (waiter) {
          waiter.clientId = clientId
          waiter.isWrite = !READ_TOOLS.has(item.payload?.call?.tool)
        }
      }
      return item ? { id: item.id, payload: item.payload } : null
    },
    settle(id, clientId, result) {
      const waiter = waiting.get(id)
      if (!waiter || !waiter.clientId || waiter.clientId !== clientId) return false
      clearTimeout(waiter.timer)
      waiting.delete(id)
      if (typeof clientId === 'string' && clientId) clients.set(clientId, Date.now())
      waiter.resolve(waiter.competingPage
        ? { ok: false, code: 'OUTCOME_UNKNOWN', error: '执行期间检测到其他引擎页面，写入结果不明；请核对数据和草稿，勿盲目重试。' }
        : result)
      return true
    },
    size() { return pending.length },
  }
}

// ---------- HTTP 服务 ----------

/**
 * 创建宿主服务。
 * @param {object} opts
 * @param {string} opts.configFile   本机 host 配置文件（不随作品数据同步）
 * @param {(payload:object)=>Promise<object>} opts.callPage  把调用交给页面执行
 * @param {()=>number} [opts.clientCount]
 */
export function createAgentHost({ configFile, callPage, clientCount = () => 0, modeGate = null, callReadonly, tokenOverride = '', serverVersion = PKG_VERSION }) {
  const configPending = `${configFile}.pending`
  try {
    fs.lstatSync(configPending)
    throw new Error('Agent 配置更新未确认，请先检查并恢复配置')
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
  }
  const ledgerFile = path.join(path.dirname(configFile), LEDGER_FILE_NAME)
  const ledger = createLedger(ledgerFile)
  let config = loadConfig(configFile, tokenOverride)
  let server = null
  let port = 0
  let configBlocked = false

  const mcp = createMcpLayer({
    ledger,
    handleCall: (body, opts) => handleCall(body, opts),
    authorized: req => authorized(req),
    getHostSnapshot: () => {
      const mode = modeGate ? modeGate.snapshot() : null
      return {
        available: !!server,
        port: port || null,
        enabled: config.enabled === true,
        scope: config.scope,
        connectionMode: mode ? { phase: mode.phase, mode: mode.mode ?? null, busy: mode.busy === true, reason: typeof mode.reason === 'string' ? mode.reason : '' } : null,
      }
    },
    serverVersion,
  })

  function status() {
    // 运行模式真源摘要（ISSUE-01）：enabled 只表示配置开关，不代表当前模式允许调用。
    const mode = modeGate ? modeGate.snapshot() : null
    return {
      running: !!server && port > 0,
      enabled: config.enabled === true,
      port: port || null,
      bridgeFile: configFile,
      scope: normalizeScope(config.scope),
      clients: clientCount(),
      lastError: configBlocked ? 'Agent 配置更新未确认，连接已停用；请先检查并恢复配置。' : '',
      tokenConfigured: !!config.token,
      connectionMode: mode ? { phase: mode.phase, mode: mode.mode ?? null, busy: mode.busy === true, reason: typeof mode.reason === 'string' ? mode.reason : '' } : null,
      mcp: mcp.info(),
    }
  }

  function setConfig(patch) {
    if (configBlocked) throw new Error('Agent 配置更新未确认，请先检查并恢复配置')
    if (patch?.enabled === true && modeGate) {
      const mode = modeGate.snapshot()
      if (mode.phase !== 'stable' || mode.mode !== 'agent' || mode.busy) throw new Error('当前模式不允许开启 Agent 连接。')
    }
    const next = {
      ...config,
      ...(patch && typeof patch.enabled === 'boolean' ? { enabled: patch.enabled } : {}),
      ...(patch && patch.scope ? { scope: normalizeScope(patch.scope) } : {}),
      port: port || config.port,
    }
    try {
      // 先建立持久的中断标记；意外退出或配置写入失败时启动不能沿用旧授权。
      fs.mkdirSync(path.dirname(configFile), { recursive: true })
      const fd = fs.openSync(configPending, 'wx', 0o600)
      try { fs.writeFileSync(fd, 'Agent config update pending\n'); fs.fsyncSync(fd) }
      finally { fs.closeSync(fd) }
      const saved = saveConfig(configFile, next)
      fs.unlinkSync(configPending)
      config = saved
    } catch (error) {
      // 授权写入失败时，既不能应用未保存的授权，也不能继续接受写入。
      // 磁盘记录可能仍是旧值；下次启动前必须修复存储故障并重新核对授权。
      config = { ...config, enabled: false }
      configBlocked = true
      throw error
    }
    return status()
  }

  function authorized(req) {
    const raw = req.headers.authorization || ''
    const token = raw.startsWith('Bearer ') ? raw.slice(7) : ''
    return !!token && token === config.token
  }

  async function handleCallInner(body) {
    if (!config.enabled) {
      return { ok: false, code: 'HOST_DISABLED', error: 'Agent 写入连接未开启。请在青春幻想引擎「模型设置 → Agent 连接」中开启并授权项目。' }
    }
    const call = body && body.call
    if (!call || typeof call !== 'object' || typeof call.tool !== 'string' || typeof call.requestId !== 'string' || !/^[a-zA-Z0-9_-]{8,64}$/.test(call.requestId)) {
      return { ok: false, code: 'BAD_REQUEST', error: '请求格式不合法（缺少 call.tool / call.requestId）' }
    }
    if (READ_TOOLS.has(call.tool)) {
      try {
        return { ok: true, result: await callPage({ call: { ...call }, scope: normalizeScope(config.scope) }) }
      } catch (error) {
        return { ok: false, code: 'INTERNAL', error: `页面读取失败：${error instanceof Error ? error.message : String(error)}` }
      }
    }
    if (clientCount() > 1) return { ok: false, code: 'STORAGE_BLOCKED', error: '检测到多个引擎页面，为避免并发覆盖，请只保留一个页面后重试。' }
    const begin = ledger.begin(call.requestId, call)
    if (begin.kind === 'conflict') {
      return { ok: false, code: 'REQUEST_ID_REUSED', error: '该 requestId 已用于不同的工具或参数，请为新操作使用新的 requestId。' }
    }
    if (begin.kind === 'replay') {
      return { ok: true, result: { ok: true, value: begin.record.result }, replayed: true }
    }
    if (begin.kind === 'unknown') {
      return {
        ok: false, code: 'OUTCOME_UNKNOWN',
        error: '该 requestId 上一次的结果不明（超时 / 落盘未确认）。请先凭 requestId 查询或在引擎中核对，不要盲目重复写入。',
        current: { requestId: call.requestId, state: begin.record.state, code: begin.record.code },
      }
    }
    if (begin.kind === 'in-flight') {
      return { ok: false, code: 'DUPLICATE_IN_FLIGHT', error: '同一个 requestId 正在处理中，请等待结果或稍后凭 requestId 查询。' }
    }
    let result
    try {
      result = await callPage({ call: { ...call }, scope: normalizeScope(config.scope) })
    } catch (error) {
      ledger.markUnknown(call.requestId, error)
      return { ok: false, code: 'OUTCOME_UNKNOWN', error: `页面执行未回传结果（${error && error.message ? error.message : String(error)}），结果不明，请勿盲目重试。` }
    }
    ledger.finish(call.requestId, result)
    return { ok: true, result }
  }

  // 可注入的宿主租约接线。调用方必须提供与 API 请求共用的唯一 modeGate；
  // 未传入时保留旧行为，不得将该兼容路径称为已实现互斥。
  async function handleCall(body, { skipAudit = false } = {}) {
    const started = Date.now()
    const record = payload => {
      if (!skipAudit && body?.call && typeof body.call.tool === 'string') {
        mcp.recordToolAudit({
          protocol: 'stdio',
          sessionId: String(body.call.sessionId || ''),
          tool: body.call.tool,
          args: body.call.args,
          started,
          payload,
        })
      }
      return payload
    }
    if (!modeGate) return record(await handleCallInner(body))
    const owner = 'agent-host'
    let lease
    try { lease = modeGate.acquire('agent', owner) }
    catch { return record({ ok: false, code: 'MODE_BLOCKED', error: '请切换到 MCP 模式后再调用工具。' }) }
    // 超时、异常可能仍有页面写入在途，保留租约使模式切换失败关闭；
    // 不凭超时自动释放，直至将来由可信宿主确认任务终止并人工恢复。
    const result = await handleCallInner(body)
    if (result?.code === 'OUTCOME_UNKNOWN' || result?.result?.code === 'OUTCOME_UNKNOWN') return record(result)
    if (!modeGate.release(lease, owner)) throw new Error('Agent 任务租约释放未确认，请核对任务状态')
    return record(result)
  }

  const serverImpl = createServer(async (req, res) => {
    try {
      if (!isLocalHost(req)) return sendJson(res, 403, { ok: false, error: 'forbidden: 仅接受本机请求' })
      const url = new URL(req.url || '/', 'http://127.0.0.1')
      const route = url.pathname

      if (route === '/api/agent/status' && req.method === 'GET') {
        if (!authorized(req) && !sameOriginPage(req)) return sendJson(res, 401, { ok: false, error: 'unauthorized' })
        return sendJson(res, 200, { ok: true, ...status() })
      }

      if (route === '/api/agent/call' && req.method === 'POST') {
        if (!authorized(req)) return sendJson(res, 401, { ok: false, code: 'UNAUTHORIZED', error: '缺少或错误的连接 token' })
        let body
        try { body = JSON.parse(await readBody(req)) } catch { return sendJson(res, 400, { ok: false, code: 'BAD_REQUEST', error: '请求体不是有效 JSON' }) }
        return sendJson(res, 200, await handleCall(body))
      }

      if (route === '/api/agent/readonly' && req.method === 'POST' && callReadonly && modeGate) {
        if (!authorized(req)) return sendJson(res, 401, { ok: false, code: 'UNAUTHORIZED' })
        const body = JSON.parse(await readBody(req))
        const owner = 'agent-host-readonly'
        let lease
        try { lease = modeGate.acquire('agent', owner) }
        catch { return sendJson(res, 409, { ok: false, code: 'MODE_BLOCKED', error: '请切换到 MCP 模式后再读取作品。' }) }
        try {
          if (!config.enabled) return sendJson(res, 403, { ok: false, code: 'HOST_DISABLED', error: '请开启 MCP 连接并授权项目。' })
          const value = await callReadonly(body, normalizeScope(config.scope))
          return sendJson(res, 200, { ok: true, value })
        } finally {
          modeGate.release(lease, owner)
        }
      }

      // ISSUE-11：账本查询刻意不经 modeGate——切回 API 模式后业务调用会被 MODE_BLOCKED 拒绝，
      // 但「结果不明 → yfe_request_status 核对」的收尾链路必须仍然可用（见适配规范 §4）。
      if (route.startsWith('/api/agent/request/') && req.method === 'GET') {
        if (!authorized(req) && !sameOriginPage(req)) return sendJson(res, 401, { ok: false, error: 'unauthorized' })
        const requestId = decodeURIComponent(route.slice('/api/agent/request/'.length))
        const record = ledger.get(requestId)
        if (!record) return sendJson(res, 404, { ok: false, code: 'NOT_FOUND', error: `没有该 requestId 的记录：${requestId}` })
        return sendJson(res, 200, { ok: true, request: record })
      }

      if (route === '/api/agent/config' && req.method === 'POST') {
        if (!authorized(req) && !sameOriginPage(req)) return sendJson(res, 401, { ok: false, error: 'unauthorized' })
        let body
        try { body = JSON.parse(await readBody(req)) } catch { return sendJson(res, 400, { ok: false, error: '请求体不是有效 JSON' }) }
        return sendJson(res, 200, { ok: true, status: setConfig(body) })
      }

      if (route === '/mcp' || route === '/mcp/') return mcp.handleMcp(req, res)
      if (route === '/sse' || route === '/sse/') return mcp.handleMcpSse(req, res)
      if (route === '/messages' || route === '/messages/') return mcp.handleMcpMessages(req, res, url)

      if (route === '/api/agent/audit' && req.method === 'GET') {
        if (!authorized(req) && !sameOriginPage(req)) return sendJson(res, 401, { ok: false, error: 'unauthorized' })
        const rawLimit = Number(url.searchParams.get('limit'))
        const limit = Number.isFinite(rawLimit) ? Math.min(MCP_MAX_AUDIT, Math.max(1, Math.trunc(rawLimit))) : 30
        return sendJson(res, 200, { ok: true, entries: mcp.auditSlice(limit) })
      }

      if (route === '/api/agent/mcp/probe' && req.method === 'GET') {
        if (!authorized(req) && !sameOriginPage(req)) return sendJson(res, 401, { ok: false, error: 'unauthorized' })
        return sendJson(res, 200, { ok: true, ...mcp.info(), running: !!server, enabled: config.enabled === true, port: port || null })
      }

      return sendJson(res, 404, { ok: false, error: 'unknown api' })
    } catch (error) {
      return sendJson(res, 500, { ok: false, code: 'INTERNAL', error: error && error.message ? error.message : String(error) })
    }
  })

  const openSockets = new Set()
  serverImpl.on('connection', socket => {
    openSockets.add(socket)
    socket.once('close', () => openSockets.delete(socket))
  })

  function setToken(nextToken) {
    if (configBlocked) throw new Error('Agent 配置更新未确认，请先检查并恢复配置')
    if (typeof nextToken !== 'string' || nextToken.length < 32) throw new Error('连接令牌格式不合法')
    config = saveConfig(configFile, { ...config, token: nextToken, port: port || config.port })
    mcp.closeAll()
    return status()
  }

  function listenOn(candidatePort) {
    return new Promise((resolve, reject) => {
      const onError = err => {
        serverImpl.off('listening', onListening)
        reject(err)
      }
      const onListening = () => {
        serverImpl.off('error', onError)
        resolve(serverImpl.address().port)
      }
      serverImpl.once('error', onError)
      serverImpl.once('listening', onListening)
      serverImpl.listen(candidatePort, '127.0.0.1')
    })
  }

  return {
    status,
    setConfig,
    setToken,
    getToken: () => config.token,
    ledger,
    configFile,
    mcpInfo: mcp.info,
    mcpAudit: mcp.audit,
    async start() {
      if (server) return port
      const candidates = []
      if (config.lastPort > 0) candidates.push(config.lastPort)
      for (const candidate of DEFAULT_PREFERRED_PORTS) {
        if (!candidates.includes(candidate)) candidates.push(candidate)
      }
      candidates.push(0)
      let boundPort = 0
      for (const candidate of candidates) {
        try {
          boundPort = await listenOn(candidate)
          break
        } catch (error) {
          const code = error && error.code
          if (candidate !== 0 && (code === 'EADDRINUSE' || code === 'EACCES')) continue
          throw error
        }
      }
      server = serverImpl
      port = boundPort
      try {
        config = saveConfig(configFile, { ...config, port, lastPort: port })
      } catch (error) {
        // 配置落盘失败时不能留下监听器：调用方可能随即释放唯一宿主锁。
        await new Promise((resolve, reject) => serverImpl.close(closeError => closeError ? reject(closeError) : resolve()))
        server = null
        port = 0
        throw error
      }
      return port
    },
    async stop() {
      if (!server) return
      const current = server
      const prevPort = port || config.lastPort
      const hadSockets = openSockets.size > 0
      mcp.closeAll()
      for (const socket of openSockets) {
        try { socket.end() } catch { /* 忽略已关闭套接字 */ }
      }
      // 只有确认监听器关闭后才能让模式服务释放宿主锁。
      await new Promise((resolve, reject) => {
        current.close(error => error ? reject(error) : resolve())
        current.closeIdleConnections?.()
      })
      current.closeAllConnections?.()
      if (hadSockets) {
        // 让同机回环连接池消费完 TCP FIN，避免立刻复用 lastPort 重启时撞上已关闭句柄（ECONNRESET）。
        await new Promise(resolve => setTimeout(resolve, 15))
      }
      server = null
      port = 0
      // 配置结果不明时保留磁盘原状，不能用退出时的内存快照覆盖待核对的证据。
      if (!configBlocked) {
        try { config = saveConfig(configFile, { ...config, port: 0, lastPort: prevPort }) } catch { /* 退出阶段写不进去不阻断 */ }
      }
    },
  }
}
