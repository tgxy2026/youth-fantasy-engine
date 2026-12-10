// MCP Streamable HTTP（3.8.0 · M2）隔离单测。
//
// 覆盖：Bearer / Origin / Host 拒绝；initialize 协议协商与会话头；notifications 202；
//       tools/list 工具表；tools/call 读 / 写（requestId 校验）；未知会话与非法协议头；
//       GET 405 / DELETE 注销；审计环形与 probe / audit 端点。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createAgentHost, loadConfig } from '../scripts/agent-host/core.mjs'
import { BRIDGE_TOOL_NAMES } from '../scripts/mcp/yfe-agent.mjs'

let pass = 0, fail = 0
function ok(name: string, cond: boolean, extra = '') {
  if (cond) { pass++; console.log(`PASS ${name}`) }
  else { fail++; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}

interface RpcReply {
  jsonrpc?: string
  id?: unknown
  result?: {
    protocolVersion?: string
    tools?: { name: string; annotations?: unknown }[]
    content?: { type: string; text?: string }[]
    isError?: boolean
  }
  error?: { code: number; message: string }
}

interface AuditEntry {
  tool: string
  projectId: string
  chapterId?: string
  ok: boolean
  code: string
  snapshotId: string
  wordCount: number
  previousWordCount: number
}

const projectId = 'p-mcp-1'
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'yfe-mcp-streamable-'))

async function main() {
  const calls: { call: { tool: string; requestId: string; args: Record<string, unknown> } }[] = []
  const host = createAgentHost({
    configFile: path.join(tmp, 'agent-host.json'),
    callPage: async payload => {
      const p = payload as { call: { tool: string; requestId: string; args: Record<string, unknown> } }
      calls.push(p)
      if (p.call.tool === 'yfe_replace_chapter') {
        return { ok: true, value: { chapterId: String(p.call.args.chapterId ?? ''), wordCount: 1200, previousWordCount: 900, snapshotId: 'snap-before-ai' } }
      }
      return { ok: true, value: { echo: p.call.tool } }
    },
    clientCount: () => 1,
  })
  const port = await host.start()
  const token = loadConfig(host.configFile).token
  const base = `http://127.0.0.1:${port}/mcp`
  const auth = { Authorization: `Bearer ${token}` }

  async function rpc(body: unknown, headers: Record<string, string> = {}, sessionId = ''): Promise<Response> {
    return fetch(base, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        ...auth,
        ...(sessionId ? { 'Mcp-Session-Id': sessionId } : {}),
        ...headers,
      },
      body: JSON.stringify(body),
    })
  }

  // ① 鉴权 / Origin
  {
    const noToken = await fetch(base, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
    })
    ok('无 token → 401', noToken.status === 401, String(noToken.status))
    const badToken = await rpc({ jsonrpc: '2.0', id: 1, method: 'ping' }, { Authorization: 'Bearer wrong-token' })
    ok('错误 token → 401', badToken.status === 401, String(badToken.status))
    const badOrigin = await rpc({ jsonrpc: '2.0', id: 1, method: 'ping' }, { Origin: 'http://evil.example' })
    ok('非法 Origin → 403', badOrigin.status === 403, String(badOrigin.status))
    const localOrigin = await rpc({ jsonrpc: '2.0', id: 1, method: 'ping' }, { Origin: `http://127.0.0.1:${port}` })
    ok('本机 Origin 放行', localOrigin.status === 200, String(localOrigin.status))
  }

  // ② initialize：SSE + 会话头 + 协议协商
  let sessionId = ''
  {
    const res = await rpc({
      jsonrpc: '2.0', id: 1, method: 'initialize',
      params: { protocolVersion: '2025-06-18', clientInfo: { name: 'test-client', version: '1.0.0' }, capabilities: {} },
    }, { Accept: 'application/json, text/event-stream' })
    const text = await res.text()
    ok('initialize 返回 SSE message 事件', res.status === 200 && (res.headers.get('content-type') || '').includes('text/event-stream') && text.startsWith('event: message\ndata: '), text.slice(0, 120))
    sessionId = res.headers.get('mcp-session-id') || ''
    ok('initialize 下发 Mcp-Session-Id', sessionId.startsWith('mcp-sess-'), sessionId)
    ok('initialize 回协商版本头', res.headers.get('mcp-protocol-version') === '2025-06-18', String(res.headers.get('mcp-protocol-version')))
    const reply = JSON.parse(text.slice('event: message\ndata: '.length)) as RpcReply
    ok('initialize 结果含 protocolVersion / serverInfo', reply.result?.protocolVersion === '2025-06-18' && !!reply.result && JSON.stringify(reply.result).includes('yfe-engine'), JSON.stringify(reply))
    ok('宿主 status() 暴露 MCP 会话信息', (host.status().mcp as { protocols?: string[] } | undefined)?.protocols?.includes('2025-06-18') === true, JSON.stringify(host.status().mcp))
    const handshake = host.mcpInfo().lastHandshake as { client?: { name?: string } | null } | null
    ok('握手信息记录客户端名称', handshake?.client?.name === 'test-client', JSON.stringify(handshake))

    const initialized = await rpc({ jsonrpc: '2.0', method: 'notifications/initialized' }, {}, sessionId)
    ok('notifications/initialized → 202', initialized.status === 202, String(initialized.status))

    const unknownProtocol = await rpc({
      jsonrpc: '2.0', id: 2, method: 'initialize', params: { protocolVersion: '1999-01-01', clientInfo: { name: 'old', version: '0' } },
    })
    const unknownText = await unknownReply(unknownProtocol)
    ok('未知协议版本回落到最新支持版本', unknownText.result?.protocolVersion === '2025-06-18', JSON.stringify(unknownText))
  }

  // ③ tools/list 与协议头校验
  {
    const list = await rpc({ jsonrpc: '2.0', id: 3, method: 'tools/list' }, {}, sessionId)
    const body = await list.json() as RpcReply
    ok('tools/list 返回全部桥工具', body.result?.tools?.length === BRIDGE_TOOL_NAMES.length, String(body.result?.tools?.length))
    ok('工具带 annotations', body.result?.tools?.every(tool => !!tool.annotations) === true, JSON.stringify(body.result?.tools?.[0]))

    const badVersion = await rpc({ jsonrpc: '2.0', id: 4, method: 'tools/list' }, { 'MCP-Protocol-Version': '1999-01-01' }, sessionId)
    ok('不支持的 MCP-Protocol-Version → 400', badVersion.status === 400, String(badVersion.status))

    const unknownSession = await rpc({ jsonrpc: '2.0', id: 5, method: 'tools/list' }, {}, 'mcp-sess-does-not-exist')
    ok('未知会话 → 404', unknownSession.status === 404, String(unknownSession.status))
  }

  // ④ tools/call：未开启连接 → 工具级错误
  {
    const disabled = await rpc({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'yfe_list_chapters', arguments: { projectId } } }, {}, sessionId)
    const body = await disabled.json() as RpcReply
    ok('未开启连接 → isError + HOST_DISABLED', body.result?.isError === true && (body.result?.content?.[0]?.text ?? '').includes('HOST_DISABLED'), JSON.stringify(body))
  }

  host.setConfig({ enabled: true, scope: { projects: [{ projectId, actions: ['chapter:write'] }] } })

  // ⑤ tools/call 读 / 写
  {
    const read = await rpc({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'yfe_list_chapters', arguments: { projectId } } }, {}, sessionId)
    const readBody = await read.json() as RpcReply
    ok('读工具经 MCP 成功', readBody.result?.isError !== true && (readBody.result?.content?.[0]?.text ?? '').includes('yfe_list_chapters'), JSON.stringify(readBody))
    ok('读工具不要求 requestId', calls.length === 1 && calls[0].call.tool === 'yfe_list_chapters', JSON.stringify(calls))

    const noRequestId = await rpc({ jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'yfe_replace_chapter', arguments: { projectId, chapterId: 'ch-1', content: 'x', expectedUpdatedAt: 1 } } }, {}, sessionId)
    const noIdBody = await noRequestId.json() as RpcReply
    ok('写工具缺 requestId → INVALID_ARGUMENT', noIdBody.result?.isError === true && (noIdBody.result?.content?.[0]?.text ?? '').includes('INVALID_ARGUMENT'), JSON.stringify(noIdBody))

    const write = await rpc({
      jsonrpc: '2.0', id: 9, method: 'tools/call',
      params: { name: 'yfe_replace_chapter', arguments: { projectId, chapterId: 'ch-1', content: '新正文', expectedUpdatedAt: 1, requestId: 'req-mcp-write-01' } },
    }, {}, sessionId)
    const writeBody = await write.json() as RpcReply
    ok('写工具经 MCP 成功', writeBody.result?.isError !== true && (writeBody.result?.content?.[0]?.text ?? '').includes('snap-before-ai'), JSON.stringify(writeBody))
    ok('requestId 透传给宿主、不留在 args 中', calls.at(-1)?.call.requestId === 'req-mcp-write-01' && !('requestId' in (calls.at(-1)?.call.args ?? {})), JSON.stringify(calls.at(-1)))
    const replay = await rpc({
      jsonrpc: '2.0', id: 10, method: 'tools/call',
      params: { name: 'yfe_replace_chapter', arguments: { projectId, chapterId: 'ch-1', content: '新正文', expectedUpdatedAt: 1, requestId: 'req-mcp-write-01' } },
    }, {}, sessionId)
    const replayBody = await replay.json() as RpcReply
    const replayText = replayBody.result?.content?.[0]?.text ?? ''
    ok('同一 requestId 重放不重复执行且保留 replayed/requestId', replayBody.result?.isError !== true && calls.filter(call => call.call.tool === 'yfe_replace_chapter').length === 1 && replayText.includes('"replayed": true') && replayText.includes('req-mcp-write-01'), replayText)
  }

  // ⑥ 审计与 probe
  {
    const audit = await fetch(`http://127.0.0.1:${port}/api/agent/audit?limit=10`, { headers: auth }).then(r => r.json()) as { ok: boolean; entries: AuditEntry[] }
    ok('审计端点返回调用记录', audit.ok === true && audit.entries.length >= 3, JSON.stringify(audit.entries?.length))
    const latest = audit.entries.find(entry => entry.tool === 'yfe_replace_chapter' && entry.snapshotId === 'snap-before-ai')
    ok('审计含项目 / 章节 / 快照 id', latest?.projectId === projectId && latest?.chapterId === 'ch-1' && latest?.snapshotId === 'snap-before-ai', JSON.stringify(latest))
    ok('审计带写前 / 写后字数差异', latest?.previousWordCount === 900 && latest?.wordCount === 1200, JSON.stringify(latest))
    ok('审计不含正文', !JSON.stringify(audit).includes('新正文'), JSON.stringify(audit).slice(0, 200))
    const probe = await fetch(`http://127.0.0.1:${port}/api/agent/mcp/probe`, { headers: auth }).then(r => r.json()) as { ok: boolean; protocols: string[]; sessions: number; enabled: boolean }
    ok('probe 返回协议 / 会话 / 开关', probe.ok === true && probe.protocols.length >= 2 && probe.protocols.includes('2025-06-18') && probe.protocols.includes('2024-11-05') && probe.sessions >= 1 && probe.enabled === true, JSON.stringify(probe))
    const recent = host.mcpInfo().recent as unknown as AuditEntry[]
    ok('status.mcp.recent 供界面时间线读取', recent.length >= 3 && recent[0].tool === 'yfe_replace_chapter', JSON.stringify(recent.slice(0, 2)))
  }

  // ⑥-b yfe_host_info 与 yfe_request_status 信封完整性（3.8.4：防止 payload.result 缺失导致 content[0].text 为空）
  {
    const hostInfo = await rpc({ jsonrpc: '2.0', id: 101, method: 'tools/call', params: { name: 'yfe_host_info', arguments: {} } }, {}, sessionId)
    const hostInfoBody = await hostInfo.json() as RpcReply
    const hostInfoJson = JSON.parse(hostInfoBody.result?.content?.[0]?.text ?? 'null') as { ok?: boolean; value?: { available?: boolean; port?: number } } | null
    ok('yfe_host_info 经 MCP 返回完整 JSON 信封', hostInfoBody.result?.isError !== true && hostInfoJson?.ok === true && hostInfoJson?.value?.available === true && hostInfoJson?.value?.port === port, JSON.stringify(hostInfoBody))

    const reqStatus = await rpc({ jsonrpc: '2.0', id: 102, method: 'tools/call', params: { name: 'yfe_request_status', arguments: { requestId: 'req-mcp-write-01' } } }, {}, sessionId)
    const reqStatusBody = await reqStatus.json() as RpcReply
    const reqStatusJson = JSON.parse(reqStatusBody.result?.content?.[0]?.text ?? 'null') as { ok?: boolean; value?: { state?: string } } | null
    ok('yfe_request_status 经 MCP 返回完整 JSON 信封', reqStatusBody.result?.isError !== true && reqStatusJson?.ok === true && reqStatusJson?.value?.state === 'success', JSON.stringify(reqStatusBody))
  }

  // ⑦ 方法与会话生命周期
  {
    const get = await fetch(base, { headers: auth })
    ok('GET /mcp → 405', get.status === 405, String(get.status))
    const del = await fetch(base, { method: 'DELETE', headers: { ...auth, 'Mcp-Session-Id': sessionId } })
    ok('DELETE 注销会话', del.status === 200, String(del.status))
    const afterDelete = await rpc({ jsonrpc: '2.0', id: 11, method: 'tools/list' }, {}, sessionId)
    ok('注销后旧会话 → 404', afterDelete.status === 404, String(afterDelete.status))
    const fresh = await rpc({ jsonrpc: '2.0', id: 12, method: 'initialize', params: { protocolVersion: '2025-06-18', clientInfo: { name: 'n2', version: '1' } } })
    const freshSid = fresh.headers.get('mcp-session-id') || ''
    await fresh.text()
    const unknownMethod = await rpc({ jsonrpc: '2.0', id: 13, method: 'sampling/createMessage' }, {}, freshSid)
    const unknownBody = await unknownMethod.json() as RpcReply
    ok('未知方法 → JSON-RPC -32601', unknownMethod.status === 200 && unknownBody.error?.code === -32601, JSON.stringify(unknownBody))
    await fetch(base, { method: 'DELETE', headers: { ...auth, 'Mcp-Session-Id': freshSid } })
  }

  // ⑧ 纯通知 POST → 202，无 JSON 回复
  {
    const init = await rpc({ jsonrpc: '2.0', id: 20, method: 'initialize', params: { protocolVersion: '2025-03-26', clientInfo: { name: 'n', version: '1' } } })
    const sid = init.headers.get('mcp-session-id') || ''
    await init.text()
    const notify = await rpc({ jsonrpc: '2.0', method: 'notifications/initialized' }, {}, sid)
    ok('仅通知 → 202 且协商版本头为 2025-03-26', notify.status === 202 && notify.headers.get('mcp-protocol-version') === '2025-03-26', `${notify.status} ${notify.headers.get('mcp-protocol-version')}`)
    const other = await rpc({ jsonrpc: '2.0', method: 'notifications/cancelled', params: {} }, {}, sid)
    ok('其它通知也接受 202', other.status === 202, String(other.status))
  }

  // ⑨ 3.8.4 兼容性回归：CORS / 跨端口回环 Origin / 2024-11-05 / 重连旧会话 initialize / 端口复用与令牌轮换
  {
    const inspectorCors = await fetch(base, { method: 'OPTIONS', headers: { Origin: 'http://127.0.0.1:6274' } })
    ok('本机其他端口 OPTIONS CORS 预检放行 204', inspectorCors.status === 204 && inspectorCors.headers.get('access-control-allow-origin') === 'http://127.0.0.1:6274', String(inspectorCors.status))
    const evilCors = await fetch(base, { method: 'OPTIONS', headers: { Origin: 'http://evil.example' } })
    ok('外部 Origin OPTIONS 仍返回 403', evilCors.status === 403, String(evilCors.status))
    const inspectorPing = await rpc({ jsonrpc: '2.0', id: 21, method: 'ping' }, { Origin: 'http://localhost:6274' })
    ok('本机其他端口带 token 请求放行', inspectorPing.status === 200, String(inspectorPing.status))

    const legacyHeader = await rpc({ jsonrpc: '2.0', id: 22, method: 'tools/list' }, { 'MCP-Protocol-Version': '2024-11-05' })
    ok('支持 2024-11-05 MCP-Protocol-Version 头', legacyHeader.status === 200, String(legacyHeader.status))

    const reconnectInit = await rpc({
      jsonrpc: '2.0', id: 23, method: 'initialize',
      params: { protocolVersion: '2025-06-18', clientInfo: { name: 'reconnect', version: '1' } },
    }, {}, 'mcp-sess-stale-old')
    const reconnectText = await unknownReply(reconnectInit) as { result?: { serverInfo?: { version?: string } } }
    const reconnectSid = reconnectInit.headers.get('mcp-session-id') || ''
    ok('携带过期会话重发 initialize 创建新会话且带当前版本', reconnectInit.status === 200 && reconnectSid.startsWith('mcp-sess-') && reconnectSid !== 'mcp-sess-stale-old' && reconnectText.result?.serverInfo?.version !== '3.8.0', JSON.stringify(reconnectText))

    const trailingSlash = await fetch(`${base}/`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...auth, 'Mcp-Session-Id': reconnectSid },
      body: JSON.stringify({ jsonrpc: '2.0', id: 24, method: 'ping' }),
    })
    ok('/mcp/ 尾部斜杠兼容', trailingSlash.status === 200, String(trailingSlash.status))

    const rotatedToken = 'rotated-token-0123456789abcdef0123456789abcdef'
    host.setToken(rotatedToken)
    const oldTokenDenied = await rpc({ jsonrpc: '2.0', id: 25, method: 'ping' }, {}, reconnectSid)
    await oldTokenDenied.text()
    ok('轮换令牌后旧令牌立即返回 401', oldTokenDenied.status === 401, String(oldTokenDenied.status))
    const newTokenOk = await rpc({ jsonrpc: '2.0', id: 26, method: 'ping' }, { Authorization: `Bearer ${rotatedToken}` })
    await newTokenOk.text()
    ok('轮换令牌后新令牌立即生效', newTokenOk.status === 200, String(newTokenOk.status))
  }

  await host.stop()
  await new Promise(r => setTimeout(r, 20))
  const stoppedCfg = loadConfig(host.configFile)
  ok('stop() 清零运行 port 但保留 lastPort', stoppedCfg.port === 0 && stoppedCfg.lastPort === port, JSON.stringify(stoppedCfg))
  const restartedPort = await host.start()
  ok('重启优先复用 lastPort', restartedPort === port, `expected ${port}, got ${restartedPort}`)

  // ⑩ 3.8.4：遗留 HTTP+SSE（/sse + /messages）兼容（适配国内存量客户端与插件）
  {
    const curToken = loadConfig(host.configFile).token
    const sseAuth = { Authorization: `Bearer ${curToken}` }
    const noTokSse = await fetch(`http://127.0.0.1:${restartedPort}/sse`, { headers: { Connection: 'close' } })
    await noTokSse.text()
    ok('SSE 无 token → 401', noTokSse.status === 401, String(noTokSse.status))

    const badMsg = await fetch(`http://127.0.0.1:${restartedPort}/messages?sessionId=missing`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Connection: 'close', ...sseAuth },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
    })
    await badMsg.text()
    ok('/messages 未知 sessionId → 404', badMsg.status === 404, String(badMsg.status))

    const sseRes = await fetch(`http://127.0.0.1:${restartedPort}/sse`, {
      headers: { Accept: 'text/event-stream', ...sseAuth },
    })
    ok('GET /sse 返回 text/event-stream 200', sseRes.status === 200 && (sseRes.headers.get('content-type') || '').includes('text/event-stream'), String(sseRes.status))

    const reader = sseRes.body!.getReader()
    const decoder = new TextDecoder()
    let sseBuf = ''
    const events: { event: string; data: string }[] = []
    const nextSseEvent = async (): Promise<{ event: string; data: string }> => {
      while (!events.length) {
        const sep = sseBuf.indexOf('\n\n')
        if (sep >= 0) {
          const block = sseBuf.slice(0, sep)
          sseBuf = sseBuf.slice(sep + 2)
          let event = 'message'
          const dataLines: string[] = []
          for (const line of block.split('\n')) {
            if (line.startsWith(':')) continue
            if (line.startsWith('event:')) event = line.slice(6).trim()
            else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim())
          }
          if (dataLines.length) events.push({ event, data: dataLines.join('\n') })
          continue
        }
        const { value, done } = await reader.read()
        if (value) sseBuf += decoder.decode(value, { stream: true })
        if (done) throw new Error('SSE stream closed early')
      }
      return events.shift()!
    }

    const endpointEvt = await nextSseEvent()
    ok('SSE 首包下发 event: endpoint', endpointEvt.event === 'endpoint' && endpointEvt.data.startsWith('/messages?sessionId='), JSON.stringify(endpointEvt))

    const msgUrl = `http://127.0.0.1:${restartedPort}${endpointEvt.data}`
    const sseInit = await fetch(msgUrl, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...sseAuth },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', clientInfo: { name: 'cherry-legacy', version: '1.0' } } }),
    })
    ok('POST /messages initialize 返回 202', sseInit.status === 202, String(sseInit.status))
    const initMsg = await nextSseEvent()
    const initRpc = JSON.parse(initMsg.data) as RpcReply
    ok('SSE 推送 initialize 响应（2024-11-05）', initMsg.event === 'message' && initRpc.id === 1 && initRpc.result?.protocolVersion === '2024-11-05', initMsg.data)

    const sseCall = await fetch(msgUrl, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...sseAuth },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'yfe_host_info', arguments: {} } }),
    })
    ok('POST /messages tools/call 返回 202', sseCall.status === 202, String(sseCall.status))
    const callMsg = await nextSseEvent()
    const callRpc = JSON.parse(callMsg.data) as RpcReply
    const callJson = JSON.parse(callRpc.result?.content?.[0]?.text ?? 'null') as { ok?: boolean; value?: { available?: boolean } } | null
    ok('SSE 推送 yfe_host_info 完整结果', callRpc.id === 2 && callRpc.result?.isError !== true && callJson?.ok === true && callJson?.value?.available === true, callMsg.data)

    await reader.cancel()
  }

  await host.stop()
  console.log(`\nMCP Streamable HTTP: ${pass} passed, ${fail} failed`)
  if (fail > 0) process.exit(1)
}

async function unknownReply(res: Response): Promise<RpcReply> {
  const text = await res.text()
  const prefix = 'event: message\ndata: '
  return JSON.parse(text.startsWith(prefix) ? text.slice(prefix.length) : text) as RpcReply
}

main().catch(error => { console.error(error); process.exit(1) })
