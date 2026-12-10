// ============ Agent 宿主 · MCP 传输层（3.8.4 · C2/F5 从 core.mjs 拆出）============
//
// Streamable HTTP（2025-06-18 / 2025-03-26 / 2024-11-05）与遗留 HTTP+SSE。
// 复用同一端口 / 同一 token / 同一 modeGate；stdio 桥（yfe-agent.mjs）不受影响。
// 会话与审计都在内存环形，不落盘、不含正文。
'use strict'

import { randomBytes } from 'node:crypto'
import { BRIDGE_TOOLS } from '../mcp/yfe-agent.mjs'
import { normalizeScope } from './hostConfig.mjs'
import { readBody, sendJson } from './hostHttp.mjs'
import { createResourcesLayer, resourceErrorReply, resourceFailure } from './mcpResources.mjs'
import { getPrompt, listPrompts } from './mcpPrompts.mjs'

// MCP Streamable HTTP（3.8.0 · M2）：与 stdio 桥共用同一份工具表，避免两套定义漂移。
export const MCP_PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05']
const MCP_DEFAULT_PROTOCOL = MCP_PROTOCOLS[0]
const MCP_MAX_SESSIONS = 32
const MCP_SESSION_TTL_MS = 30 * 60_000
export const MCP_MAX_AUDIT = 100
const MCP_REQUEST_ID_RE = /^[a-zA-Z0-9_-]{8,64}$/
const MCP_TOOL_MAP = new Map(BRIDGE_TOOLS.map(tool => [tool.name, tool]))
const MCP_TARGET_KEYS = ['chapterId', 'tabId', 'cardId', 'rowId', 'mapId', 'placeId', 'volumeId', 'taskId', 'reportId', 'backupId', 'worldId', 'inspirationId', 'snapshotId']

const MCP_INSTRUCTIONS = '先列出项目并确认目标项目。读取反映已保存数据；写入需要引擎内对应项目与动作的授权。每次新写入使用唯一 requestId；结果不明时先查询 yfe_request_status 并在引擎中核对，不要盲目重试。修改章节前先读取最新 updatedAt。'
// 3.9.0：resources/prompts 不推送变更（listChanged:false）。
const MCP_CAPABILITIES = { tools: {}, resources: { listChanged: false }, prompts: { listChanged: false } }
const MCP_CANCELLABLE = new Set(['tools/call', 'resources/list', 'resources/read', 'prompts/get'])

/**
 * @param {object} deps
 * @param {{ get(id:string):any, begin:(id:string,meta:any)=>any }} deps.ledger
 * @param {(body:any, opts?:{skipAudit?:boolean})=>Promise<any>} deps.handleCall
 * @param {(req:any)=>boolean} deps.authorized
 * @param {()=>{available:boolean,port:number|null,enabled:boolean,scope:any,connectionMode:any}} deps.getHostSnapshot
 * @param {string} deps.serverVersion
 */
export function createMcpLayer({ ledger, handleCall, authorized, getHostSnapshot, serverVersion }) {
  const mcpSessions = new Map()
  const mcpAudit = []
  let mcpLastHandshake = null
  // notifications/cancelled 的等待句柄（按 JSON-RPC id，区别于业务 requestId）。
  // 只停止等待与回包；页面 / 宿主里已在执行的写入仍会走完并记账，绝不伪造回滚。
  const mcpInflight = new Map()

  async function invokeResourceTool(name, args, sess) {
    const requestId = 'mcp-res-' + randomBytes(12).toString('hex')
    const res = await handleCall({ call: { sessionId: sess?.id || 'mcp', requestId, tool: name, args: args || {} } }, { skipAudit: true })
    if (!res || res.ok !== true) throw resourceFailure(res?.code || 'INTERNAL', res?.error || '宿主拒绝了资源读取请求。')
    const inner = res.result
    if (!inner || inner.ok !== true) throw resourceFailure(inner?.code || 'INTERNAL', inner?.error || '资源读取失败。')
    return inner.value
  }

  const resources = createResourcesLayer({ invokeInternal: (tool, args) => invokeResourceTool(tool, args, null) })

  function closeMcpSession(sess) {
    if (!sess) return
    if (sess.sseTimer) {
      clearInterval(sess.sseTimer)
      sess.sseTimer = null
    }
    if (sess.sseRes && !sess.sseRes.writableEnded) {
      try { sess.sseRes.end() } catch { /* 连接已断 */ }
    }
    sess.sseRes = null
  }

  function mcpSessionsAlive(now = Date.now()) {
    for (const [id, sess] of mcpSessions) {
      if (now - sess.lastSeen > MCP_SESSION_TTL_MS) {
        closeMcpSession(sess)
        mcpSessions.delete(id)
      }
    }
    return mcpSessions.size
  }

  function mcpInfo() {
    mcpSessionsAlive()
    return {
      protocols: MCP_PROTOCOLS,
      sessions: mcpSessions.size,
      lastHandshake: mcpLastHandshake ? { ...mcpLastHandshake } : null,
      recent: mcpAudit.slice(0, 12).map(entry => ({ ...entry })),
    }
  }

  function pushMcpAudit(entry) {
    mcpAudit.unshift(entry)
    if (mcpAudit.length > MCP_MAX_AUDIT) mcpAudit.length = MCP_MAX_AUDIT
  }

  function mcpTargetOf(args) {
    if (!args || typeof args !== 'object') return ''
    for (const key of MCP_TARGET_KEYS) {
      if (typeof args[key] === 'string' && args[key].trim()) return `${key}=${args[key].trim().slice(0, 120)}`
    }
    return ''
  }

  function recordToolAudit({ protocol, sessionId, tool, args, started, payload }) {
    const inner = payload && payload.ok === true ? payload.result : null
    const failed = !payload || payload.ok !== true || (inner && inner.ok === false)
    pushMcpAudit({
      id: `${protocol}-${started.toString(36)}-${randomBytes(3).toString('hex')}`,
      at: started,
      protocol,
      sessionId: sessionId || '',
      tool,
      projectId: typeof args?.projectId === 'string' ? args.projectId : '',
      chapterId: typeof args?.chapterId === 'string' ? args.chapterId : '',
      target: mcpTargetOf(args),
      ok: !failed,
      code: failed ? String(payload?.code || inner?.code || '') : '',
      durationMs: Date.now() - started,
      snapshotId: String(inner?.value?.snapshotId || payload?.value?.snapshotId || ''),
      undoKey: String(inner?.value?.undoKey || payload?.value?.undoKey || ''),
      wordCount: Number(inner?.value?.wordCount) || 0,
      previousWordCount: Number(inner?.value?.previousWordCount) || 0,
    })
    return payload
  }

  function mcpOriginOk(req) {
    const origin = String(req.headers.origin || '').trim()
    if (!origin) return true
    try {
      const u = new URL(origin)
      return ['http:', 'https:'].includes(u.protocol) && ['127.0.0.1', 'localhost', '[::1]', '::1'].includes(u.hostname)
    } catch { return false }
  }

  function mcpCorsHeaders(req) {
    const origin = String(req.headers.origin || '').trim()
    if (!origin || !mcpOriginOk(req)) return {}
    return {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Methods': 'POST, GET, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type, Accept, Mcp-Session-Id, MCP-Protocol-Version',
      'Access-Control-Expose-Headers': 'Mcp-Session-Id, MCP-Protocol-Version',
      Vary: 'Origin',
    }
  }

  function mcpCreateSession(protocolVersion, client) {
    mcpSessionsAlive()
    if (mcpSessions.size >= MCP_MAX_SESSIONS) {
      let oldest = null
      for (const sess of mcpSessions.values()) if (!oldest || sess.lastSeen < oldest.lastSeen) oldest = sess
      if (oldest) {
        closeMcpSession(oldest)
        mcpSessions.delete(oldest.id)
      }
    }
    const sess = {
      id: 'mcp-sess-' + randomBytes(12).toString('hex'),
      createdAt: Date.now(), lastSeen: Date.now(), protocolVersion, client: client || null,
    }
    mcpSessions.set(sess.id, sess)
    return sess
  }

  /** 执行一个 MCP 工具调用；返回与 /api/agent/call 相同的宿主信封。 */
  async function mcpInvoke(name, args, sess) {
    const started = Date.now()
    const tool = MCP_TOOL_MAP.get(name)
    const finish = payload => recordToolAudit({
      protocol: 'mcp',
      sessionId: sess?.id || '',
      tool: name,
      args,
      started,
      payload,
    })
    if (!tool) return finish({ ok: false, code: 'UNKNOWN_TOOL', error: `未知工具：${name}` })
    if (name === 'yfe_host_info') {
      const snapshot = getHostSnapshot()
      const enabled = snapshot.enabled === true
      const connectionMode = snapshot.connectionMode ?? null
      const modeBlocked = !!connectionMode && (connectionMode.phase !== 'stable' || connectionMode.mode !== 'agent')
      let note = ''
      if (!enabled) note = '引擎中尚未开启 Agent 写入连接（调用会被拒绝）。请在引擎「模型设置 → Agent 连接」中开启并授权项目。'
      else if (modeBlocked) note = `当前运行模式不允许 Agent 调用（phase=${connectionMode.phase}，mode=${connectionMode.mode ?? '无'}${connectionMode.reason ? `，${connectionMode.reason}` : ''}）。业务调用会返回 MODE_BLOCKED；请在引擎「模型设置 → API 调用」中切回 MCP 模式并等待切换完成。`
      return finish({
        ok: true,
        value: {
          available: snapshot.available, port: snapshot.port, enabled,
          scope: normalizeScope(snapshot.scope), connectionMode,
          note,
        },
      })
    }
    if (name === 'yfe_request_status') {
      const requestId = String(args?.requestId ?? '')
      if (!MCP_REQUEST_ID_RE.test(requestId)) return finish({ ok: false, code: 'INVALID_ARGUMENT', error: '参数 requestId 不合法（8~64 位字母 / 数字 / 下划线 / 短横线）' })
      const record = ledger.get(requestId)
      if (!record) return finish({ ok: false, code: 'NOT_FOUND', error: `没有该 requestId 的记录：${requestId}` })
      return finish({ ok: true, request: record, value: record })
    }
    let requestId = ''
    if (tool.action) {
      requestId = String(args?.requestId ?? '')
      if (!MCP_REQUEST_ID_RE.test(requestId)) {
        return finish({ ok: false, code: 'INVALID_ARGUMENT', error: '写工具必须提供合法 requestId（8~64 位字母 / 数字 / 下划线 / 短横线）。' })
      }
    } else {
      requestId = 'mcp-' + randomBytes(12).toString('hex')
    }
    const cleaned = { ...(args || {}) }
    if (tool.action) delete cleaned.requestId
    const res = await handleCall({ call: { sessionId: sess?.id || 'mcp', requestId, tool: name, args: cleaned } }, { skipAudit: true })
    if (res && res.ok === true && res.replayed) {
      return finish({ ok: true, result: { ...(res.result ?? {}), replayed: true, requestId } })
    }
    return finish(res)
  }

  async function dispatchMcpMessage(msg, sess) {
    if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
      return { reply: msg && msg.id != null ? { jsonrpc: '2.0', id: msg.id, error: { code: -32600, message: 'Invalid Request' } } : undefined }
    }
    const { id, method, params } = msg
    const isNotification = id === undefined || id === null
    if (method === 'initialize') {
      const wanted = params?.protocolVersion
      const protocolVersion = MCP_PROTOCOLS.includes(wanted) ? wanted : MCP_DEFAULT_PROTOCOL
      const client = params?.clientInfo && typeof params.clientInfo === 'object'
        ? { name: String(params.clientInfo.name || '').slice(0, 100), version: String(params.clientInfo.version || '').slice(0, 50) }
        : null
      const created = mcpCreateSession(protocolVersion, client)
      mcpLastHandshake = { at: Date.now(), client, protocolVersion }
      return {
        session: created,
        reply: {
          jsonrpc: '2.0', id,
          result: {
            protocolVersion,
            capabilities: MCP_CAPABILITIES,
            serverInfo: { name: 'yfe-engine', version: String(serverVersion) },
            instructions: MCP_INSTRUCTIONS,
          },
        },
      }
    }
    if (method === 'notifications/cancelled') {
      const key = String(params?.requestId ?? '')
      const controller = mcpInflight.get(key)
      if (controller) {
        mcpInflight.delete(key)
        try { controller.abort() } catch { /* 已结束 */ }
      }
      return {}
    }
    if (isNotification) return {}
    if (method === 'ping') return { reply: { jsonrpc: '2.0', id, result: {} } }
    if (method === 'tools/list') {
      return {
        reply: {
          jsonrpc: '2.0', id,
          result: {
            tools: BRIDGE_TOOLS.map(({ name: toolName, description, inputSchema, annotations }) => ({
              name: toolName, description, inputSchema, ...(annotations ? { annotations } : {}),
            })),
          },
        },
      }
    }
    if (method === 'resources/list') {
      try {
        return { reply: { jsonrpc: '2.0', id, result: { resources: await resources.list() } } }
      } catch (error) {
        return { reply: resourceErrorReply(id, error) }
      }
    }
    if (method === 'resources/templates/list') {
      return { reply: { jsonrpc: '2.0', id, result: { resourceTemplates: resources.templates() } } }
    }
    if (method === 'resources/read') {
      try {
        return { reply: { jsonrpc: '2.0', id, result: { contents: [await resources.read(params?.uri)] } } }
      } catch (error) {
        return { reply: resourceErrorReply(id, error) }
      }
    }
    if (method === 'prompts/list') {
      return { reply: { jsonrpc: '2.0', id, result: { prompts: listPrompts() } } }
    }
    if (method === 'prompts/get') {
      const name = String(params?.name || '')
      const args = params?.arguments && typeof params.arguments === 'object' && !Array.isArray(params.arguments) ? params.arguments : {}
      const prompt = getPrompt(name, args)
      if (!prompt) return { reply: { jsonrpc: '2.0', id, error: { code: -32602, message: `未知提示词：${name}` } } }
      return { reply: { jsonrpc: '2.0', id, result: prompt } }
    }
    if (method === 'tools/call') {
      const name = String(params?.name || '')
      const rawArgs = params?.arguments
      const args = rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? rawArgs : {}
      try {
        const payload = await mcpInvoke(name, args, sess)
        const inner = payload && payload.ok === true && Object.prototype.hasOwnProperty.call(payload, 'result')
          ? payload.result
          : payload
        const failed = !payload || payload.ok !== true || !inner || inner.ok === false
        const text = JSON.stringify(inner ?? { ok: false, code: 'INTERNAL', error: '宿主返回了空结果' }, null, 2)
        return { reply: { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text }], ...(failed ? { isError: true } : {}) } } }
      } catch (error) {
        return { reply: { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: String(error?.message || error) }], isError: true } } }
      }
    }
    return { reply: { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } } }
  }

  async function handleMcpMessage(msg, sess) {
    if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string' || msg.id === undefined || msg.id === null || !MCP_CANCELLABLE.has(msg.method)) {
      return dispatchMcpMessage(msg, sess)
    }
    const key = String(msg.id)
    const controller = new AbortController()
    mcpInflight.set(key, controller)
    try {
      const out = await dispatchMcpMessage(msg, sess)
      // 已取消：停止回包（客户端不再等待），但页面 / 账本里的执行结果保持真实。
      return controller.signal.aborted ? { cancelled: true } : out
    } finally {
      if (mcpInflight.get(key) === controller) mcpInflight.delete(key)
    }
  }

  async function handleMcp(req, res) {
    if (!mcpOriginOk(req)) return sendJson(res, 403, { ok: false, code: 'FORBIDDEN_ORIGIN', error: 'Origin 必须是本机地址（127.0.0.1 / localhost）。' })
    const cors = mcpCorsHeaders(req)
    if (req.method === 'OPTIONS') {
      res.writeHead(204, { 'Cache-Control': 'no-store', ...cors })
      return res.end()
    }
    if (!authorized(req)) return sendJson(res, 401, { ok: false, code: 'UNAUTHORIZED', error: '缺少或错误的 Bearer token。' }, cors)
    if (req.method === 'GET') {
      res.writeHead(405, { Allow: 'POST, DELETE, OPTIONS', 'Cache-Control': 'no-store', ...cors })
      return res.end()
    }
    if (req.method === 'DELETE') {
      const sid = String(req.headers['mcp-session-id'] || '').trim()
      const target = sid ? mcpSessions.get(sid) : null
      if (!sid || !target) return sendJson(res, 404, { ok: false, code: 'SESSION_NOT_FOUND', error: 'MCP 会话不存在或已过期。' }, cors)
      closeMcpSession(target)
      mcpSessions.delete(sid)
      return sendJson(res, 200, { ok: true }, cors)
    }
    if (req.method !== 'POST') {
      res.writeHead(405, { Allow: 'POST, DELETE, OPTIONS', 'Cache-Control': 'no-store', ...cors })
      return res.end()
    }
    const version = String(req.headers['mcp-protocol-version'] || '').trim()
    if (version && !MCP_PROTOCOLS.includes(version)) {
      return sendJson(res, 400, { ok: false, code: 'UNSUPPORTED_PROTOCOL_VERSION', error: `不支持的 MCP 协议版本：${version}（支持 ${MCP_PROTOCOLS.join(' / ')}）` }, cors)
    }
    let body
    try { body = JSON.parse(await readBody(req)) } catch { return sendJson(res, 400, { ok: false, error: '请求体不是有效 JSON' }, cors) }
    const batch = Array.isArray(body)
    const messages = batch ? body : [body]
    const sid = String(req.headers['mcp-session-id'] || '').trim()
    let sess = sid ? mcpSessions.get(sid) : null
    const isInitializeOnly = messages.length > 0 && messages.every(item => item && item.method === 'initialize')
    if (sid && !sess && !isInitializeOnly) {
      return sendJson(res, 404, { ok: false, code: 'SESSION_NOT_FOUND', error: 'MCP 会话不存在或已过期，请重新 initialize。' }, cors)
    }
    if (sess) sess.lastSeen = Date.now()
    const replies = []
    let created = null
    for (const msg of messages) {
      const result = await handleMcpMessage(msg, sess)
      if (result.session) { sess = result.session; created = result.session }
      if (result.reply !== undefined) replies.push(result.reply)
    }
    const headers = { ...cors }
    if (created) headers['Mcp-Session-Id'] = created.id
    if (sess) headers['Mcp-Protocol-Version'] = sess.protocolVersion
    if (!replies.length) {
      res.writeHead(202, { 'Cache-Control': 'no-store', ...headers })
      return res.end()
    }
    const payload = batch ? replies : replies[0]
    const wantsSse = String(req.headers.accept || '').includes('text/event-stream')
    if (wantsSse && !batch) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', ...headers })
      return res.end(`event: message\ndata: ${JSON.stringify(payload)}\n\n`)
    }
    return sendJson(res, 200, payload, headers)
  }

  /** 遗留 HTTP+SSE 传输（MCP 2024-11-05，兼容旧版 Cherry Studio / ChatBox / Dify SSE / Trae SSE）。 */
  function handleMcpSse(req, res) {
    if (!mcpOriginOk(req)) return sendJson(res, 403, { ok: false, code: 'FORBIDDEN_ORIGIN', error: 'Origin 必须是本机地址（127.0.0.1 / localhost）。' })
    const cors = mcpCorsHeaders(req)
    if (req.method === 'OPTIONS') {
      res.writeHead(204, { 'Cache-Control': 'no-store', ...cors })
      return res.end()
    }
    if (!authorized(req)) return sendJson(res, 401, { ok: false, code: 'UNAUTHORIZED', error: '缺少或错误的 Bearer token。' }, cors)
    if (req.method !== 'GET') {
      res.writeHead(405, { Allow: 'GET, OPTIONS', 'Cache-Control': 'no-store', ...cors })
      return res.end()
    }
    const sess = mcpCreateSession('2024-11-05', { name: 'sse-client', version: '' })
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
      ...cors,
    })
    res.write(`event: endpoint\ndata: /messages?sessionId=${encodeURIComponent(sess.id)}\n\n`)
    const timer = setInterval(() => {
      if (!res.writableEnded) {
        try { res.write(': ping\n\n') } catch { closeMcpSession(sess); mcpSessions.delete(sess.id) }
      }
    }, 25_000)
    timer.unref?.()
    sess.sseRes = res
    sess.sseTimer = timer
    const cleanup = () => {
      closeMcpSession(sess)
      mcpSessions.delete(sess.id)
    }
    req.on('close', cleanup)
    res.on('close', cleanup)
  }

  async function handleMcpMessages(req, res, url) {
    if (!mcpOriginOk(req)) return sendJson(res, 403, { ok: false, code: 'FORBIDDEN_ORIGIN', error: 'Origin 必须是本机地址（127.0.0.1 / localhost）。' })
    const cors = mcpCorsHeaders(req)
    if (req.method === 'OPTIONS') {
      res.writeHead(204, { 'Cache-Control': 'no-store', ...cors })
      return res.end()
    }
    if (!authorized(req)) return sendJson(res, 401, { ok: false, code: 'UNAUTHORIZED', error: '缺少或错误的 Bearer token。' }, cors)
    if (req.method !== 'POST') {
      res.writeHead(405, { Allow: 'POST, OPTIONS', 'Cache-Control': 'no-store', ...cors })
      return res.end()
    }
    const sid = String(url.searchParams.get('sessionId') || req.headers['mcp-session-id'] || '').trim()
    const sess = sid ? mcpSessions.get(sid) : null
    if (!sess || !sess.sseRes || sess.sseRes.writableEnded) {
      return sendJson(res, 404, { ok: false, code: 'SESSION_NOT_FOUND', error: 'SSE 会话不存在或已断开，请重新连接 /sse。' }, cors)
    }
    sess.lastSeen = Date.now()
    let body
    try { body = JSON.parse(await readBody(req)) } catch { return sendJson(res, 400, { ok: false, error: '请求体不是有效 JSON' }, cors) }
    const batch = Array.isArray(body)
    const messages = batch ? body : [body]
    res.writeHead(202, { 'Cache-Control': 'no-store', ...cors })
    res.end()
    void (async () => {
      const replies = []
      for (const msg of messages) {
        try {
          if (msg && msg.method === 'initialize') {
            const client = msg.params?.clientInfo && typeof msg.params.clientInfo === 'object'
              ? { name: String(msg.params.clientInfo.name || '').slice(0, 100), version: String(msg.params.clientInfo.version || '').slice(0, 50) }
              : null
            sess.client = client
            sess.protocolVersion = '2024-11-05'
            mcpLastHandshake = { at: Date.now(), client, protocolVersion: '2024-11-05' }
            replies.push({
              jsonrpc: '2.0', id: msg.id,
              result: {
                protocolVersion: '2024-11-05',
                capabilities: MCP_CAPABILITIES,
                serverInfo: { name: 'yfe-engine', version: String(serverVersion) },
                instructions: MCP_INSTRUCTIONS,
              },
            })
            continue
          }
          const result = await handleMcpMessage(msg, sess)
          if (result.reply !== undefined) replies.push(result.reply)
        } catch (error) {
          if (msg && msg.id != null) {
            replies.push({ jsonrpc: '2.0', id: msg.id, error: { code: -32603, message: String(error?.message || error) } })
          }
        }
      }
      if (!replies.length || !sess.sseRes || sess.sseRes.writableEnded) return
      const payload = batch ? replies : replies[0]
      try {
        sess.sseRes.write(`event: message\ndata: ${JSON.stringify(payload)}\n\n`)
      } catch {
        closeMcpSession(sess)
        mcpSessions.delete(sess.id)
      }
    })()
  }

  return {
    info: mcpInfo,
    recordToolAudit,
    audit: () => mcpAudit.slice(),
    auditSlice: limit => mcpAudit.slice(0, limit),
    closeAll() {
      for (const sess of mcpSessions.values()) closeMcpSession(sess)
      mcpSessions.clear()
    },
    handleMcp,
    handleMcpSse,
    handleMcpMessages,
  }
}
