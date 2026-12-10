// MCP Resources / Prompts / 协议级取消（3.9.0 · Phase B）隔离测试。
//
// 覆盖：/mcp、/sse、stdio 三种传输的 initialize 能力声明；resources/templates/list、
//       resources/list、resources/read（含 D 级 / __ 内部字段 / 疑似密钥过滤）；
//       prompts/list、prompts/get（未知提示词 -32602）；未知 URI -32002；
//       未授权项目、HOST_DISABLED、MODE_BLOCKED；notifications/cancelled 不回包且不伪造回滚。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import readline from 'node:readline'
import * as db from '@/lib/db'
import { AGENT_ACTIONS } from '@/lib/agentHost/contract'
import { createAgentExecutor, defaultExecutorDeps } from '@/lib/agentHost/executor'
import { createAgentHost, loadConfig } from '../scripts/agent-host/core.mjs'
import { BRIDGE_TOOL_NAMES } from '../scripts/mcp/yfe-agent.mjs'
import { __resetMockStores, memoryOps } from './mock-memory'

let pass = 0, fail = 0
function ok(name: string, cond: boolean, extra = '') {
  if (cond) { pass++; console.log(`PASS ${name}`) }
  else { fail++; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

interface RpcReply {
  id?: unknown
  result?: {
    capabilities?: { tools?: unknown; resources?: { listChanged?: boolean }; prompts?: { listChanged?: boolean } }
    resources?: { uri: string; name?: string }[]
    resourceTemplates?: { uriTemplate: string }[]
    contents?: { uri: string; mimeType: string; text: string }[]
    prompts?: { name: string }[]
    messages?: { role: string; content: { type: string; text: string } }[]
    tools?: { name: string }[]
  }
  error?: { code: number; message: string; data?: { code?: string } }
}

const projectId = 'p-res'
const otherProjectId = 'p-other'
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'yfe-mcp-resources-'))
const configFile = path.join(tmp, 'agent-host.json')

async function seed() {
  __resetMockStores()
  const now = Date.now()
  await memoryOps.put('projects', { id: projectId, name: '资源测试书', genre: '幻想', intro: '项目简介哨兵', projectType: 'full', createdAt: now, updatedAt: now })
  await memoryOps.put('projects', { id: otherProjectId, name: '未授权书', genre: '', intro: '', projectType: 'full', createdAt: now, updatedAt: now })
  await memoryOps.put('volumes', { id: 'v-res', projectId, order: 0, title: '第一卷', description: '卷简介', createdAt: now })
  await memoryOps.put('chapters', { id: 'ch-1', projectId, volumeId: 'v-res', title: '第一章 起风', summary: '摘要', content: '正文哨兵内容', order: 0, status: 'draft', wordCount: 6, createdAt: now, updatedAt: now })
  await memoryOps.put('chapters', { id: 'ch-2', projectId: 'p-other', volumeId: 'v-other', title: '别的书', summary: '', content: '别人的正文', order: 0, status: 'draft', wordCount: 5, createdAt: now, updatedAt: now })
  await memoryOps.put('cardRecords', { id: 'card-visible', projectId, tabId: 'char-main', name: '林舟', order: 0, createdAt: now, data: { '一、基础信息::姓名': '林舟', '一、基础信息::保密等级': 'B', '一、基础信息::性格': '冷静', __draft: '内部草稿哨兵', secret: 'sk-secret-哨兵' } })
  await memoryOps.put('cardRecords', { id: 'card-pruned', projectId, tabId: 'char-main', name: '弃用角色', order: 1, createdAt: now, data: { '一、基础信息::姓名': '弃用角色', '一、基础信息::保密等级': 'D' } })
  await memoryOps.put('tableRows', { id: 'rel-1', projectId, tabId: 'relations', order: 0, data: { 人物A: '林舟', 人物B: '苏晚', 关系类型: '同门', 内部字段: '不公开哨兵' } })
  await memoryOps.put('tableRows', { id: 'fs-1', projectId, tabId: 'foreshadow', order: 0, data: { 编号: 'F0001', 伏笔内容: '玉佩哨兵', 重要度: '全书级', 状态: '未回收' } })
  await memoryOps.put('tableRows', { id: 'fs-d', projectId, tabId: 'foreshadow', order: 1, data: { 编号: 'F0002', 伏笔内容: '弃用伏笔哨兵', 保密等级: 'D' } })
  await memoryOps.put('formData', { tabId: `${projectId}::worldbase`, data: { '世界::背景': '苍梧大陆哨兵', __draft: '表单内部哨兵' } })
  db.setCurrentProject(projectId)
}

function mcpFetch(port: number, token: string, body: unknown, sessionId = ''): Promise<Response> {
  return fetch(`http://127.0.0.1:${port}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', Authorization: `Bearer ${token}`, ...(sessionId ? { 'Mcp-Session-Id': sessionId } : {}) },
    body: JSON.stringify(body),
  })
}

async function initialize(port: number, token: string): Promise<{ sid: string; reply: RpcReply }> {
  const res = await mcpFetch(port, token, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', clientInfo: { name: 'res-test', version: '1' }, capabilities: {} } })
  const reply = await res.json() as RpcReply
  return { sid: res.headers.get('mcp-session-id') || '', reply }
}

async function rpc(port: number, token: string, sid: string, id: number, method: string, params?: unknown): Promise<RpcReply> {
  const res = await mcpFetch(port, token, { jsonrpc: '2.0', id, method, ...(params !== undefined ? { params } : {}) }, sid)
  return await res.json() as RpcReply
}

/** 真正走 stdio：发一批请求，按 id 收集回复。 */
function stdioBatch(hostFile: string, messages: Record<string, unknown>[]): Promise<Map<number, RpcReply>> {
  const child = spawn(process.execPath, ['scripts/mcp/yfe-agent.mjs', '--host-file', hostFile], { stdio: ['pipe', 'pipe', 'pipe'] })
  const output = readline.createInterface({ input: child.stdout })
  return new Promise((resolve, reject) => {
    const replies = new Map<number, RpcReply>()
    const timer = setTimeout(() => reject(new Error('MCP stdio 测试超时')), 15_000)
    output.on('line', line => {
      let msg: RpcReply
      try { msg = JSON.parse(line) as RpcReply } catch { return }
      if (typeof msg.id === 'number') replies.set(msg.id, msg)
      if (replies.size >= messages.length) {
        clearTimeout(timer)
        output.close()
        child.stdin.end()
        resolve(replies)
      }
    })
    child.once('error', reject)
    for (const msg of messages) child.stdin.write(JSON.stringify(msg) + '\n')
  })
}

async function main() {
  await seed()
  const executor = createAgentExecutor(defaultExecutorDeps())
  const host = createAgentHost({
    configFile,
    callPage: async payload => {
      const p = payload as { call: Parameters<typeof executor.call>[0]; scope: Parameters<typeof executor.call>[1] }
      return executor.call(p.call, p.scope)
    },
    clientCount: () => 1,
  })
  const port = await host.start()
  const token = loadConfig(host.configFile).token
  host.setConfig({ enabled: true, scope: { projects: [{ projectId, actions: [...AGENT_ACTIONS] }] } })
  const { sid, reply: initReply } = await initialize(port, token)

  // ① initialize 能力声明与 tools/list 不泄漏内部资源工具
  {
    const caps = initReply.result?.capabilities
    ok('initialize 声明 resources / prompts 能力', caps?.resources?.listChanged === false && caps?.prompts?.listChanged === false, JSON.stringify(caps))
    const tools = await rpc(port, token, sid, 2, 'tools/list')
    ok('tools/list 仍为桥工具全集', tools.result?.tools?.length === BRIDGE_TOOL_NAMES.length, String(tools.result?.tools?.length))
    ok('tools/list 不暴露内部资源工具', tools.result?.tools?.every(tool => !tool.name.startsWith('yfe_mcp_')) === true, JSON.stringify(tools.result?.tools?.map(tool => tool.name).filter(name => name.startsWith('yfe_mcp_'))))
  }

  // ② resources/templates/list 与 resources/list
  let bibleUri = '', characterUri = '', foreshadowUri = ''
  {
    const templates = await rpc(port, token, sid, 3, 'resources/templates/list')
    const resourceTemplates = templates.result?.resourceTemplates ?? []
    ok('resources/templates/list 返回 4 个模板', resourceTemplates.length === 4 && resourceTemplates.some(item => item.uriTemplate.includes('/chapter/')), JSON.stringify(resourceTemplates))
    const list = await rpc(port, token, sid, 4, 'resources/list')
    const uris = list.result?.resources?.map(item => item.uri) ?? []
    bibleUri = `yfe://project/${encodeURIComponent(projectId)}/bible`
    characterUri = `yfe://project/${encodeURIComponent(projectId)}/characters`
    foreshadowUri = `yfe://project/${encodeURIComponent(projectId)}/foreshadows`
    ok('resources/list 含项目列表与三类项目资源', uris.includes('yfe://projects') && uris.includes(bibleUri) && uris.includes(characterUri) && uris.includes(foreshadowUri), JSON.stringify(uris))
    ok('resources/list 含已打开项目的章节资源', uris.some(uri => uri.endsWith('/chapter/ch-1')), JSON.stringify(uris))
    ok('resources/list 不列未授权项目', uris.every(uri => !uri.includes(otherProjectId)), JSON.stringify(uris))
  }

  // ③ resources/read：内容、过滤与安全
  {
    const projects = await rpc(port, token, sid, 5, 'resources/read', { uri: 'yfe://projects' })
    const projectsText = projects.result?.contents?.[0]?.text ?? ''
    ok('读取项目列表含当前项目与授权状态', projectsText.includes('资源测试书') && projectsText.includes('当前打开：是') && projectsText.includes('已授权：是'), projectsText.slice(0, 200))

    const bible = await rpc(port, token, sid, 6, 'resources/read', { uri: bibleUri })
    const bibleText = bible.result?.contents?.[0]?.text ?? ''
    ok('设定圣经含世界设定与角色卡名', bibleText.includes('苍梧大陆哨兵') && bibleText.includes('林舟'), bibleText.slice(0, 300))
    ok('设定圣经排除 D 级、__ 内部字段与疑似密钥', !bibleText.includes('弃用角色') && !bibleText.includes('内部草稿哨兵') && !bibleText.includes('sk-secret-哨兵') && !bibleText.includes('表单内部哨兵'), bibleText)

    const chars = await rpc(port, token, sid, 7, 'resources/read', { uri: characterUri })
    const charsText = chars.result?.contents?.[0]?.text ?? ''
    ok('角色档案含角色字段与可见关系列', charsText.includes('林舟') && charsText.includes('苏晚') && charsText.includes('同门'), charsText.slice(0, 300))
    ok('角色档案排除 D 级、内部字段、隐藏列与疑似密钥', !charsText.includes('弃用角色') && !charsText.includes('内部草稿哨兵') && !charsText.includes('sk-secret-哨兵') && !charsText.includes('不公开哨兵'), charsText)

    const fs2 = await rpc(port, token, sid, 8, 'resources/read', { uri: foreshadowUri })
    const fsText = fs2.result?.contents?.[0]?.text ?? ''
    ok('伏笔资源含未回收伏笔并排除 D 级', fsText.includes('玉佩哨兵') && !fsText.includes('弃用伏笔哨兵'), fsText)

    const chapter = await rpc(port, token, sid, 9, 'resources/read', { uri: `yfe://project/${encodeURIComponent(projectId)}/chapter/ch-1` })
    ok('章节资源返回已保存正文', (chapter.result?.contents?.[0]?.text ?? '').includes('正文哨兵内容'), chapter.result?.contents?.[0]?.text)

    const unknown = await rpc(port, token, sid, 10, 'resources/read', { uri: 'yfe://project/p-res/nope' })
    ok('未知资源 URI → JSON-RPC -32002', unknown.error?.code === -32002, JSON.stringify(unknown.error))

    const denied = await rpc(port, token, sid, 11, 'resources/read', { uri: `yfe://project/${otherProjectId}/bible` })
    ok('未授权项目 → -32000 且 code=SCOPE_DENIED', denied.error?.code === -32000 && denied.error?.data?.code === 'SCOPE_DENIED', JSON.stringify(denied.error))
  }

  // ④ prompts
  {
    const list = await rpc(port, token, sid, 12, 'prompts/list')
    const names = list.result?.prompts?.map(item => item.name) ?? []
    ok('prompts/list 返回 4 个提示词', names.length === 4 && ['yfe_polish_deai', 'yfe_outline_deduce', 'yfe_logic_audit', 'yfe_char_bio_extract'].every(name => names.includes(name)), JSON.stringify(names))
    const prompt = await rpc(port, token, sid, 13, 'prompts/get', { name: 'yfe_polish_deai', arguments: { projectId, chapterId: 'ch-1' } })
    const text = prompt.result?.messages?.[0]?.content?.text ?? ''
    ok('prompts/get 返回 user 文本并拼接 ID', prompt.result?.messages?.[0]?.role === 'user' && text.includes(projectId) && text.includes('ch-1') && text.includes('去 AI 味'), text.slice(0, 200))
    const unknown = await rpc(port, token, sid, 14, 'prompts/get', { name: 'no_such_prompt' })
    ok('未知提示词 → -32602', unknown.error?.code === -32602, JSON.stringify(unknown.error))
  }

  // ⑤ notifications/cancelled：不回包，且写入账本保持真实结果
  {
    const slowCalls: string[] = []
    const slowHost = createAgentHost({
      configFile: path.join(tmp, 'slow-host.json'),
      callPage: async payload => {
        const p = payload as { call: { tool: string } }
        slowCalls.push(p.call.tool)
        if (p.call.tool === 'yfe_mcp_list_resources' || p.call.tool === 'yfe_replace_chapter') await sleep(250)
        return { ok: true, value: { resources: [] } }
      },
      clientCount: () => 1,
    })
    const slowPort = await slowHost.start()
    const slowToken = loadConfig(slowHost.configFile).token
    slowHost.setConfig({ enabled: true, scope: { projects: [{ projectId, actions: ['chapter:write'] }] } })
    const slowInit = await initialize(slowPort, slowToken)

    const pendingRead = mcpFetch(slowPort, slowToken, { jsonrpc: '2.0', id: 77, method: 'resources/list' }, slowInit.sid)
    await sleep(60)
    const cancelRead = await mcpFetch(slowPort, slowToken, { jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 77, reason: 'test' } }, slowInit.sid)
    const cancelledRead = await pendingRead
    ok('取消 resources/list 后不回包（202）', cancelRead.status === 202 && cancelledRead.status === 202, `${cancelRead.status}/${cancelledRead.status}`)

    const pendingWrite = mcpFetch(slowPort, slowToken, {
      jsonrpc: '2.0', id: 78, method: 'tools/call',
      params: { name: 'yfe_replace_chapter', arguments: { projectId, chapterId: 'ch-1', content: '取消测试', expectedUpdatedAt: 1, requestId: 'req-cancel-write-01' } },
    }, slowInit.sid)
    await sleep(60)
    await mcpFetch(slowPort, slowToken, { jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 78 } }, slowInit.sid)
    const cancelledWrite = await pendingWrite
    ok('取消写请求后不回包（202）', cancelledWrite.status === 202, String(cancelledWrite.status))
    await sleep(400)
    const record = slowHost.ledger.get('req-cancel-write-01') as { state?: string } | undefined
    ok('取消不伪造回滚：账本仍记录真实成功', record?.state === 'success', JSON.stringify(record))
    ok('取消后页面仍执行了在途写入', slowCalls.includes('yfe_replace_chapter'), JSON.stringify(slowCalls))
    await slowHost.stop()
  }

  // ⑥ MODE_BLOCKED
  {
    let blocked = false
    const gate = {
      snapshot: () => ({ phase: 'stable', mode: 'agent', busy: false, reason: '' }),
      acquire: () => { blocked = true; throw new Error('mode blocked') },
      release: () => true,
    }
    const modeHost = createAgentHost({ configFile: path.join(tmp, 'mode-host.json'), callPage: async () => ({ ok: true, value: {} }), clientCount: () => 1, modeGate: gate })
    const modePort = await modeHost.start()
    const modeToken = loadConfig(modeHost.configFile).token
    modeHost.setConfig({ enabled: true, scope: { projects: [{ projectId, actions: ['chapter:write'] }] } })
    const modeInit = await initialize(modePort, modeToken)
    const list = await rpc(modePort, modeToken, modeInit.sid, 30, 'resources/list')
    ok('API 模式闸下 resources/list → -32000 MODE_BLOCKED', blocked && list.error?.code === -32000 && list.error?.data?.code === 'MODE_BLOCKED', JSON.stringify(list.error))
    await modeHost.stop()
  }

  // ⑦ /sse 传输的能力与资源读取
  {
    const sseRes = await fetch(`http://127.0.0.1:${port}/sse`, { headers: { Accept: 'text/event-stream', Authorization: `Bearer ${token}` } })
    ok('/sse 建立事件流', sseRes.status === 200, String(sseRes.status))
    const reader = sseRes.body!.getReader()
    const decoder = new TextDecoder()
    let buf = ''
    const events: { event: string; data: string }[] = []
    const nextEvent = async (): Promise<{ event: string; data: string }> => {
      while (!events.length) {
        const sep = buf.indexOf('\n\n')
        if (sep >= 0) {
          const block = buf.slice(0, sep)
          buf = buf.slice(sep + 2)
          let event = 'message'
          const data: string[] = []
          for (const line of block.split('\n')) {
            if (line.startsWith(':')) continue
            if (line.startsWith('event:')) event = line.slice(6).trim()
            else if (line.startsWith('data:')) data.push(line.slice(5).trim())
          }
          if (data.length) events.push({ event, data: data.join('\n') })
          continue
        }
        const chunk = await reader.read()
        if (chunk.value) buf += decoder.decode(chunk.value, { stream: true })
        if (chunk.done) throw new Error('SSE stream closed early')
      }
      return events.shift()!
    }
    const endpoint = await nextEvent()
    const msgUrl = `http://127.0.0.1:${port}${endpoint.data}`
    const post = (body: unknown) => fetch(msgUrl, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify(body) })
    ok('SSE 下发 endpoint', endpoint.event === 'endpoint', JSON.stringify(endpoint))
    await post({ jsonrpc: '2.0', id: 40, method: 'initialize', params: { protocolVersion: '2024-11-05', clientInfo: { name: 'sse-res', version: '1' } } })
    const sseInit = JSON.parse((await nextEvent()).data) as RpcReply
    ok('SSE initialize 声明 resources / prompts', sseInit.result?.capabilities?.resources?.listChanged === false && sseInit.result?.capabilities?.prompts?.listChanged === false, JSON.stringify(sseInit.result?.capabilities))
    await post({ jsonrpc: '2.0', id: 41, method: 'resources/read', params: { uri: bibleUri } })
    const sseRead = JSON.parse((await nextEvent()).data) as RpcReply
    ok('SSE resources/read 返回设定圣经', (sseRead.result?.contents?.[0]?.text ?? '').includes('林舟'), JSON.stringify(sseRead).slice(0, 300))
    await reader.cancel()
  }

  // ⑧ stdio 桥：能力、资源、提示词、错误码
  {
    const replies = await stdioBatch(configFile, [
      { jsonrpc: '2.0', id: 50, method: 'initialize', params: { protocolVersion: '2025-06-18', clientInfo: { name: 'stdio-res', version: '1' }, capabilities: {} } },
      { jsonrpc: '2.0', id: 51, method: 'resources/templates/list' },
      { jsonrpc: '2.0', id: 52, method: 'resources/list' },
      { jsonrpc: '2.0', id: 53, method: 'resources/read', params: { uri: bibleUri } },
      { jsonrpc: '2.0', id: 54, method: 'prompts/list' },
      { jsonrpc: '2.0', id: 55, method: 'prompts/get', params: { name: 'yfe_logic_audit', arguments: { projectId } } },
      { jsonrpc: '2.0', id: 56, method: 'resources/read', params: { uri: 'yfe://project/p-res/nope' } },
      { jsonrpc: '2.0', id: 57, method: 'tools/list' },
    ])
    const stdioInit = replies.get(50)
    ok('stdio initialize 声明 resources / prompts', stdioInit?.result?.capabilities?.resources?.listChanged === false && stdioInit?.result?.capabilities?.prompts?.listChanged === false, JSON.stringify(stdioInit?.result?.capabilities))
    ok('stdio resources/templates/list 返回 4 个模板', replies.get(51)?.result?.resourceTemplates?.length === 4)
    ok('stdio resources/list 含项目资源', (replies.get(52)?.result?.resources ?? []).some(item => item.uri === bibleUri))
    ok('stdio resources/read 返回设定圣经并过滤 D 级', (replies.get(53)?.result?.contents?.[0]?.text ?? '').includes('林舟') && !(replies.get(53)?.result?.contents?.[0]?.text ?? '').includes('弃用角色'))
    ok('stdio prompts/list 返回 4 个提示词', replies.get(54)?.result?.prompts?.length === 4)
    ok('stdio prompts/get 拼接项目 ID', (replies.get(55)?.result?.messages?.[0]?.content?.text ?? '').includes(projectId))
    ok('stdio 未知资源 → -32002', replies.get(56)?.error?.code === -32002, JSON.stringify(replies.get(56)?.error))
    ok('stdio tools/list 不暴露内部资源工具', replies.get(57)?.result?.tools?.every(tool => !tool.name.startsWith('yfe_mcp_')) === true)
  }

  // ⑨ HOST_DISABLED：连接关闭后资源读取失败关闭
  {
    host.setConfig({ enabled: false })
    const disabled = await rpc(port, token, sid, 60, 'resources/list')
    ok('关闭连接后 resources/list → -32000 HOST_DISABLED', disabled.error?.code === -32000 && disabled.error?.data?.code === 'HOST_DISABLED', JSON.stringify(disabled.error))
    host.setConfig({ enabled: true })
  }

  await host.stop()
  console.log(`\nMCP_RESOURCES_RESULTS {"planned":${pass + fail},"passed":${pass},"failed":${fail}}`)
  if (fail > 0) process.exitCode = 1
}

void main().finally(() => {
  try {
    const resolved = fs.realpathSync(tmp)
    if (path.dirname(resolved) === fs.realpathSync(os.tmpdir()) && path.basename(resolved).startsWith('yfe-mcp-resources-')) fs.rmSync(resolved, { recursive: true, force: true })
  } catch { /* 清理失败不影响测试结果 */ }
})
