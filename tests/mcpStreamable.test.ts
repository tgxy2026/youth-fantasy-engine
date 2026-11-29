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
    ok('同一 requestId 重放不重复执行', replayBody.result?.isError !== true && calls.filter(call => call.call.tool === 'yfe_replace_chapter').length === 1, JSON.stringify(calls))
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
    ok('probe 返回协议 / 会话 / 开关', probe.ok === true && probe.protocols.length === 2 && probe.sessions >= 1 && probe.enabled === true, JSON.stringify(probe))
    const recent = host.mcpInfo().recent as unknown as AuditEntry[]
    ok('status.mcp.recent 供界面时间线读取', recent.length >= 3 && recent[0].tool === 'yfe_replace_chapter', JSON.stringify(recent.slice(0, 2)))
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
    const unknownMethod = await rpc({ jsonrpc: '2.0', id: 13, method: 'resources/list' }, {}, freshSid)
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
