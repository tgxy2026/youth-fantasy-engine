#!/usr/bin/env node
// ============ 青春幻想引擎 · Agent 可写工具桥（3.4.3）============
//
// 与 `yfe-readonly.mjs` 的区别：本桥**不直接读写数据文件**，所有调用都交给
// 正在运行的引擎宿主（桌面主进程 / 便携本地服务）。宿主再交给页面内存 store 执行。
// 因此：
//   · 不需要（也不允许）由本进程改 JSON；
//   · 每次调用带 requestId，宿主按它做幂等（重试不会重复建卡 / 重复追加）；
//   · 引擎设置里开启「Agent 连接」并授权项目 / 动作后，写入才会被接受。
//
// 用法：
//   node scripts/mcp/yfe-agent.mjs --host-file <agent-host.json>
//   node scripts/mcp/yfe-agent.mjs --data-file <数据文件.json>      # 同目录找 agent-host.json
//   node scripts/mcp/yfe-agent.mjs --portable-root <便携根目录>      # <root>/data/agent-host.json
//   node scripts/mcp/yfe-agent.mjs                                  # 桌面版默认 userData
//
// 说明：host 文件里有**随机 token**（仅桥读取，不会回传给 Agent）；找不到或引擎未启动时，
// 工具调用会如实报错，不会伪造成功。

import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import readline from 'node:readline'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { randomBytes } from 'node:crypto'
import { BRIDGE_TOOLS, BRIDGE_TOOL_NAMES } from '../agent-host/bridgeTools.mjs'
import { getPrompt, listPrompts } from '../agent-host/mcpPrompts.mjs'

export { BRIDGE_TOOLS, BRIDGE_TOOL_NAMES }

export const BRIDGE_VERSION = '0.1.4'
export const HOST_FILE_NAME = 'agent-host.json'
const SUPPORTED_PROTOCOLS = ['2024-11-05', '2025-03-26', '2025-06-18']
// 3.9.0：与 /mcp 宿主保持同一能力声明。
const MCP_CAPABILITIES = { tools: {}, resources: { listChanged: false }, prompts: { listChanged: false } }
// 仅内部 resources/* 使用，不出现在 tools/list。
const INTERNAL_READ_TOOLS = new Set(['yfe_mcp_list_resources', 'yfe_mcp_read_resource'])
const CANCELLABLE_METHODS = new Set(['tools/call', 'resources/list', 'resources/read', 'prompts/get'])
const cancels = new Map()
// 未识别客户端版本时返回本服务支持的最新版本，由客户端决定是否接受。
const DEFAULT_PROTOCOL = '2025-06-18'
const DATA_FILE_NAME = 'youth-fantasy-engine-data.json'
const CALL_TIMEOUT_MS = 60_000

// ---------- 参数与 host 文件定位 ----------

function parseArgs(argv) {
  const out = { hostFile: null, dataFile: null, portableRoot: null }
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--host-file') out.hostFile = argv[++i] || null
    else if (argv[i] === '--data-file') out.dataFile = argv[++i] || null
    else if (argv[i] === '--portable-root') out.portableRoot = argv[++i] || null
  }
  return out
}

function desktopUserDataDir() {
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming')
    return path.join(appData, '青春幻想引擎')
  }
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Application Support', '青春幻想引擎')
  return path.join(os.homedir(), '.config', '青春幻想引擎')
}

/** host 文件位置：--host-file 优先；否则按数据位置推导；再否则桌面 userData。 */
export function resolveHostFile(args) {
  if (args.hostFile) return path.resolve(args.hostFile)
  if (args.dataFile) return path.join(path.dirname(path.resolve(args.dataFile)), HOST_FILE_NAME)
  if (args.portableRoot) return path.join(path.resolve(args.portableRoot), 'data', HOST_FILE_NAME)
  return path.join(desktopUserDataDir(), HOST_FILE_NAME)
}

/**
 * 宿主级失败的统一信封：第三方客户端可直接按 code 分支，不必解析文案。
 * 工具级失败（引擎把失败包在 {ok:true,result} 里）仍原样透传，不受影响。
 */
function hostFailure(code, error, extra) {
  const failure = { ok: false, code, error, ...(extra || {}) }
  const err = new Error(error)
  err.failure = failure
  return err
}

function loadHost(file) {
  let raw
  try { raw = JSON.parse(fs.readFileSync(file, 'utf8')) } catch {
    throw hostFailure('HOST_CONFIG_MISSING', `找不到 Agent 宿主配置：${file}。请先在青春幻想引擎「模型设置 → Agent 连接」中开启连接（桌面版需要引擎正在运行）。`)
  }
  if (!raw || typeof raw !== 'object' || typeof raw.token !== 'string' || raw.token.length < 32 || !Number.isInteger(raw.port) || raw.port <= 0) {
    throw hostFailure('HOST_CONFIG_INCOMPLETE', 'Agent 宿主配置不完整（缺少 port / token）。请在引擎中重新开启 Agent 连接。')
  }
  return raw
}

function sessionId() {
  return 'mcp-' + randomBytes(8).toString('hex')
}

function generatedRequestId() {
  return 'auto-' + randomBytes(12).toString('hex')
}

const REQUEST_ID_RE = /^[A-Za-z0-9_-]{8,64}$/

async function callHost(host, tool, args, requestId, signal) {
  let res
  try {
    res = await fetch(`http://127.0.0.1:${host.port}/api/agent/call`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${host.token}` },
      body: JSON.stringify({ call: { sessionId: SESSION_ID, requestId, tool, args } }),
      // 取消只停止等待；宿主里已进入页面的执行不受影响，账本仍记录真实结果。
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(CALL_TIMEOUT_MS)]) : AbortSignal.timeout(CALL_TIMEOUT_MS),
    })
  } catch (error) {
    throw hostFailure('HOST_UNREACHABLE', `连不上引擎宿主（127.0.0.1:${host.port}）：${error && error.message ? error.message : String(error)}。请确认青春幻想引擎正在运行且已开启 Agent 连接。`)
  }
  let body
  try { body = await res.json() } catch {
    throw hostFailure('HOST_BAD_RESPONSE', `宿主返回了非 JSON 响应（HTTP ${res.status}）`)
  }
  if (!res.ok && body && body.code === 'UNAUTHORIZED') {
    throw hostFailure('HOST_UNAUTHORIZED', '宿主拒绝了连接 token（可能引擎已重新生成配置）。请在引擎中重新开启 Agent 连接并更新配置。')
  }
  return body
}

async function requestStatus(host, requestId) {
  let res
  try {
    res = await fetch(`http://127.0.0.1:${host.port}/api/agent/request/${encodeURIComponent(requestId)}`, {
      headers: { Authorization: `Bearer ${host.token}` },
      signal: AbortSignal.timeout(15_000),
    })
  } catch (error) {
    throw hostFailure('HOST_UNREACHABLE', `连不上引擎宿主：${error && error.message ? error.message : String(error)}`)
  }
  let body
  try { body = await res.json() } catch {
    throw hostFailure('HOST_BAD_RESPONSE', `宿主返回了非 JSON 响应（HTTP ${res.status}）`)
  }
  if (body && body.request && body.request.state === 'unknown') {
    return { ...body, actionRequired: '上一次写入结果不明：请先在引擎中核对，不要复用同一 requestId 重复写入。' }
  }
  return body
}

/**
 * 查询宿主实时状态（ISSUE-01）。host 文件只是配置快照：引擎切回 API 模式后
 * enabled 仍为 true，必须问宿主才能知道当前模式是否允许 Agent 调用。
 * 只返回状态字段，绝不回传 token / 文件路径。
 */
async function hostStatus(host) {
  let res
  try {
    res = await fetch(`http://127.0.0.1:${host.port}/api/agent/status`, {
      headers: { Authorization: `Bearer ${host.token}` },
      signal: AbortSignal.timeout(10_000),
    })
  } catch { return { kind: 'unreachable' } }
  if (res.status === 401) return { kind: 'unauthorized' }
  let body
  try { body = await res.json() } catch { return { kind: 'unreachable' } }
  if (!res.ok || !body || body.ok !== true) return { kind: 'unreachable' }
  return { kind: 'live', body }
}

// ---------- 工具定义 ----------

// ---------- MCP stdio ----------

const SESSION_ID = sessionId()
const ARGS = parseArgs(process.argv.slice(2))
const HOST_FILE = resolveHostFile(ARGS)

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + '\n')
}
const reply = (id, result) => send({ jsonrpc: '2.0', id, result })
const replyError = (id, code, message) => send({ jsonrpc: '2.0', id, error: { code, message } })

async function invoke(name, args, hostFile = HOST_FILE, signal = null) {
  const host = loadHost(hostFile)
  if (name === 'yfe_host_info') {
    const snapshotScope = host.scope ?? { projects: [] }
    const live = await hostStatus(host)
    if (live.kind !== 'live') {
      return {
        ok: true,
        value: {
          available: false,
          port: host.port,
          enabled: host.enabled === true,
          scope: snapshotScope,
          connectionMode: null,
          note: live.kind === 'unauthorized'
            ? '宿主拒绝了连接 token（引擎可能已重新生成配置）。请在引擎中重新开启 Agent 连接并更新配置。'
            : '连不上引擎宿主（引擎可能未运行）。enabled / scope 只是本机配置快照，不代表当前状态；请启动引擎并在「模型设置 → Agent 连接」中开启连接。',
        },
      }
    }
    const enabled = live.body.enabled === true
    const connectionMode = live.body.connectionMode ?? null
    const modeBlocked = !!connectionMode && (connectionMode.phase !== 'stable' || connectionMode.mode !== 'agent')
    let note = ''
    if (!enabled) note = '引擎中尚未开启 Agent 写入连接（调用会被拒绝）。请在引擎「模型设置 → Agent 连接」中开启并授权项目。'
    else if (modeBlocked) note = `当前运行模式不允许 Agent 调用（phase=${connectionMode.phase}，mode=${connectionMode.mode ?? '无'}${connectionMode.reason ? `，${connectionMode.reason}` : ''}）。业务调用会返回 MODE_BLOCKED；请在引擎「模型设置 → API 调用」中切回 MCP 模式并等待切换完成。`
    return {
      ok: true,
      value: {
        available: true,
        port: typeof live.body.port === 'number' ? live.body.port : host.port,
        enabled,
        scope: live.body.scope ?? snapshotScope,
        connectionMode,
        note,
      },
    }
  }
  if (name === 'yfe_request_status') {
    const requestId = args?.requestId
    if (!REQUEST_ID_RE.test(String(requestId ?? ''))) throw hostFailure('INVALID_ARGUMENT', '参数 requestId 不合法（8~64 位字母 / 数字 / 下划线 / 短横线）')
    const body = await requestStatus(host, requestId)
    // 统一成功信封（ISSUE-02）：数据放 value；保留 request 别名兼容旧客户端。
    if (body && body.ok === true) return { ...body, value: body.request ?? null }
    return body
  }
  if (INTERNAL_READ_TOOLS.has(name)) {
    const body = await callHost(host, name, args, generatedRequestId(), signal)
    if (body && body.ok === false) {
      const { ok, ...rest } = body
      throw hostFailure(body.code || 'HOST_ERROR', body.error || body.code || '宿主拒绝了本次资源读取', rest)
    }
    return body?.result ?? body
  }
  const tool = BRIDGE_TOOLS.find(t => t.name === name)
  if (!tool) throw hostFailure('UNKNOWN_TOOL', `未知工具：${name}`)
  let requestId = typeof args?.requestId === 'string' ? args.requestId : ''
  if (tool.action) {
    if (!REQUEST_ID_RE.test(requestId)) throw hostFailure('INVALID_ARGUMENT', '写工具必须提供合法 requestId（8~64 位字母 / 数字 / 下划线 / 短横线）')
  } else {
    requestId = generatedRequestId()
  }
  const cleaned = { ...args }
  if (tool.action) delete cleaned.requestId
  const body = await callHost(host, name, cleaned, requestId)
  if (body && body.ok === false) {
    const { ok, ...rest } = body
    throw hostFailure(body.code || 'HOST_ERROR', body.error || body.code || '宿主拒绝了本次调用', rest)
  }
  if (body && body.replayed) {
    return { ...(body.result ?? {}), replayed: true, requestId }
  }
  return body?.result ?? body
}

function bridgeResourceError(id, error) {
  const failure = error && error.failure
  const code = failure?.code
  const rpcCode = code === 'NOT_FOUND' ? -32002 : -32000
  const message = failure?.error || (error && error.message) || String(error)
  return { jsonrpc: '2.0', id, error: { code: rpcCode, message, ...(failure ? { data: failure } : {}) } }
}

async function handleOne(msg) {
  if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
    return msg && msg.id != null ? { jsonrpc: '2.0', id: msg.id, error: { code: -32600, message: 'Invalid Request' } } : null
  }
  const { id, method, params } = msg
  if (method === 'notifications/cancelled') {
    const key = String(params?.requestId ?? '')
    const controller = cancels.get(key)
    if (controller) {
      cancels.delete(key)
      try { controller.abort() } catch { /* 已结束 */ }
    }
    return null
  }
  if (id == null) return null
  const controller = CANCELLABLE_METHODS.has(method) ? new AbortController() : null
  if (controller) cancels.set(String(id), controller)
  try {
    if (method === 'initialize') {
      const wanted = params?.protocolVersion
      return {
        jsonrpc: '2.0', id,
        result: {
          protocolVersion: SUPPORTED_PROTOCOLS.includes(wanted) ? wanted : DEFAULT_PROTOCOL,
          capabilities: MCP_CAPABILITIES,
          serverInfo: { name: 'yfe-agent-bridge', version: BRIDGE_VERSION },
          instructions: '先列出项目并确认当前打开的目标项目。读取反映已保存的数据；写入需要引擎内对应项目与动作的授权。每次新写入使用唯一 requestId；重试同一请求使用原 requestId，结果不明时先查询状态并在引擎中核对。修改章节前先读取最新 updatedAt；不要覆盖未保存草稿。',
        },
      }
    }
    if (method === 'ping') return { jsonrpc: '2.0', id, result: {} }
    if (method === 'tools/list') {
      return {
        jsonrpc: '2.0', id,
        result: { tools: BRIDGE_TOOLS.map(({ name, description, inputSchema, annotations }) => ({ name, description, inputSchema, ...(annotations ? { annotations } : {}) })) },
      }
    }
    if (method === 'resources/list') {
      try {
        const payload = await invoke('yfe_mcp_list_resources', {}, HOST_FILE, controller?.signal)
        if (!payload || payload.ok !== true) throw hostFailure(payload?.code || 'HOST_ERROR', payload?.error || '资源列表读取失败')
        return { jsonrpc: '2.0', id, result: { resources: Array.isArray(payload.value?.resources) ? payload.value.resources : [] } }
      } catch (error) {
        if (controller?.signal.aborted) return null
        return bridgeResourceError(id, error)
      }
    }
    if (method === 'resources/templates/list') {
      const { RESOURCE_TEMPLATES } = await import('../agent-host/mcpResources.mjs')
      return { jsonrpc: '2.0', id, result: { resourceTemplates: RESOURCE_TEMPLATES } }
    }
    if (method === 'resources/read') {
      try {
        const payload = await invoke('yfe_mcp_read_resource', { uri: params?.uri }, HOST_FILE, controller?.signal)
        if (!payload || payload.ok !== true) throw hostFailure(payload?.code || 'HOST_ERROR', payload?.error || '资源读取失败')
        const value = payload.value
        if (!value || typeof value.text !== 'string') throw hostFailure('INTERNAL', '资源内容为空')
        return {
          jsonrpc: '2.0', id,
          result: { contents: [{ uri: typeof value.uri === 'string' && value.uri ? value.uri : params?.uri, mimeType: typeof value.mimeType === 'string' && value.mimeType ? value.mimeType : 'text/markdown', text: value.text }] },
        }
      } catch (error) {
        if (controller?.signal.aborted) return null
        return bridgeResourceError(id, error)
      }
    }
    if (method === 'prompts/list') {
      return { jsonrpc: '2.0', id, result: { prompts: listPrompts() } }
    }
    if (method === 'prompts/get') {
      const name = String(params?.name || '')
      const args = params?.arguments && typeof params.arguments === 'object' && !Array.isArray(params.arguments) ? params.arguments : {}
      const prompt = getPrompt(name, args)
      if (!prompt) return { jsonrpc: '2.0', id, error: { code: -32602, message: `未知提示词：${name}` } }
      return { jsonrpc: '2.0', id, result: prompt }
    }
    if (method === 'tools/call') {
      const name = params?.name
      const tool = BRIDGE_TOOLS.find(t => t.name === name)
      if (!tool) {
        return { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify({ ok: false, code: 'UNKNOWN_TOOL', error: `未知工具：${name}` }, null, 2) }], isError: true } }
      }
      const rawArgs = params?.arguments
      const toolArgs = rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? rawArgs : {}
      try {
        const result = await invoke(name, toolArgs, HOST_FILE, controller?.signal)
        return { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }], ...(result?.ok === false ? { isError: true } : {}) } }
      } catch (error) {
        if (controller?.signal.aborted) return null
        const text = error && error.failure ? JSON.stringify(error.failure, null, 2) : ((error && error.message) || String(error))
        return { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text }], isError: true } }
      }
  }
  return { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } }
  } finally {
    if (controller && cancels.get(String(id)) === controller) cancels.delete(String(id))
  }
}

async function handlePayload(payload) {
  if (Array.isArray(payload)) {
    if (!payload.length) { replyError(null, -32600, 'Invalid Request'); return }
    const out = []
    for (const item of payload) {
      try {
        const res = await handleOne(item)
        if (res) out.push(res)
      } catch (error) {
        process.stderr.write(`[yfe-agent] handler error: ${(error && error.stack) || error}\n`)
        if (item && item.id != null) out.push({ jsonrpc: '2.0', id: item.id, error: { code: -32603, message: 'Internal error' } })
      }
    }
    if (out.length) send(out)
    return
  }
  try {
    const res = await handleOne(payload)
    if (res) send(res)
  } catch (error) {
    process.stderr.write(`[yfe-agent] handler error: ${(error && error.stack) || error}\n`)
    if (payload && payload.id != null) replyError(payload.id, -32603, 'Internal error')
  }
}

function start() {
  const rl = readline.createInterface({ input: process.stdin, terminal: false })
  let inFlight = 0
  let stdinClosed = false
  const maybeExit = () => { if (stdinClosed && inFlight === 0) process.exit(0) }
  rl.on('line', line => {
    if (!line.trim()) return
    let msg
    try { msg = JSON.parse(line) } catch { replyError(null, -32700, 'Parse error'); return }
    inFlight++
    void handlePayload(msg).finally(() => {
      inFlight--
      maybeExit()
    })
  })
  rl.on('close', () => {
    stdinClosed = true
    maybeExit()
  })
  process.stderr.write(`[yfe-agent] bridge ${BRIDGE_VERSION} ready, host file: ${HOST_FILE}\n`)
}

function isExecutedDirectly() {
  const entry = process.argv[1]
  if (!entry) return false
  try {
    const selfPath = fileURLToPath(import.meta.url)
    const realSelf = fs.realpathSync(selfPath)
    const realEntry = fs.realpathSync(path.resolve(entry))
    return process.platform === 'win32'
      ? realSelf.toLowerCase() === realEntry.toLowerCase()
      : realSelf === realEntry
  } catch {
    return pathToFileURL(path.resolve(entry)).href === import.meta.url
  }
}
if (isExecutedDirectly()) start()

export { callHost, loadHost, invoke }
