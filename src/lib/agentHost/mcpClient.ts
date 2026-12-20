// ============ MCP Streamable HTTP 客户端接入（3.8.0 · M2）============
// 纯函数：授权预设 + 各客户端配置文本。宿主侧端点见 scripts/agent-host/core.mjs `/mcp`。
import { AGENT_ACTIONS, type AgentAction } from '@/lib/agentHost/contract'
import { parsePlainObject } from '@/lib/ai/aiParse'

export interface McpAuditEntry {
  id: string
  at: number
  protocol: 'mcp' | 'stdio' | 'http'
  sessionId: string
  tool: string
  projectId: string
  chapterId?: string
  target: string
  ok: boolean
  code: string
  durationMs: number
  snapshotId: string
  /** 设定卡 / 表格行 / 删章的轻量回滚凭证键（仅这三类写工具返回） */
  undoKey?: string
  /** 章节写入后的字数与写入前字数（仅章节写工具返回；其它工具为 0） */
  wordCount: number
  previousWordCount: number
}

export interface McpStatusInfo {
  protocols: string[]
  sessions: number
  lastHandshake: { at: number; client: { name: string; version: string } | null; protocolVersion: string } | null
  recent?: McpAuditEntry[]
}

export type McpPresetId = 'reviewer' | 'settings' | 'coauthor' | 'full'

export interface McpPreset {
  id: McpPresetId
  label: string
  summary: string
  actions: AgentAction[]
}

/** 四种授权预设（按项目应用；只读审阅官不授予任何写动作）。 */
export const MCP_PRESETS: McpPreset[] = [
  {
    id: 'reviewer',
    label: '只读审阅官',
    summary: '只读章节、设定与检查；不能修改任何数据',
    actions: [],
  },
  {
    id: 'settings',
    label: '设定整理助手',
    summary: '整理设定卡、表单与表格；不动正文',
    actions: ['setting:create', 'setting:write', 'form:write', 'table:create', 'table:write'],
  },
  {
    id: 'coauthor',
    label: '章节共创搭档',
    summary: '创建 / 追加 / 覆盖章节正文，并记录灵感',
    actions: ['volume:create', 'volume:write', 'chapter:create', 'chapter:write', 'inspiration:write'],
  },
  {
    id: 'full',
    label: '全权托管',
    summary: `全部 ${AGENT_ACTIONS.length} 项写动作；仅连接完全可信的本地 Agent`,
    actions: [...AGENT_ACTIONS],
  },
]

export type McpTransportKind = 'streamableHttp' | 'sse'

export type McpClientId =
  | 'trae'
  | 'cherry'
  | 'codebuddy'
  | 'lingma'
  | 'comate'
  | 'lobechat'
  | 'chatbox'
  | 'dify'
  | 'cursor'
  | 'cline'
  | 'claude'
  | 'codex'

export interface McpClientSpec {
  id: McpClientId
  label: string
  format: 'json' | 'toml'
  supportsSse?: boolean
  note: string
}

export const MCP_CLIENTS: McpClientSpec[] = [
  { id: 'trae', label: 'Trae IDE（国内/国际版）', format: 'json', supportsSse: true, note: '写入 Trae 设置 → MCP → Raw Config 或 .trae/mcp.json；保存后需在对应智能体配置中勾选此 MCP 服务。' },
  { id: 'cherry', label: 'Cherry Studio', format: 'json', supportsSse: true, note: '在 Cherry Studio「设置 → MCP 服务器 → 从 JSON 导入」粘贴；旧版本可切换为 SSE 传输。' },
  { id: 'codebuddy', label: '腾讯 CodeBuddy / WorkBuddy', format: 'json', supportsSse: true, note: '写入 CodeBuddy MCP 配置或 ~/.workbuddy/mcp.json；添加后请在 MCP 管理中点击「信任 / 启用」。' },
  { id: 'lingma', label: '阿里通义灵码 / Qoder', format: 'json', supportsSse: true, note: '在通义灵码 / Qoder「MCP 设置 → 手动配置 JSON」中合并到 mcpServers；若本地脚本不兼容可改用下方 stdio 桥。' },
  { id: 'comate', label: '百度文心快码（Comate）', format: 'json', supportsSse: true, note: '在 Comate 侧栏「MCP → 手动配置」合并到 mcpServers；也可切换为 SSE 或下方 stdio 桥。' },
  { id: 'lobechat', label: 'LobeChat', format: 'json', supportsSse: true, note: '在 LobeChat「技能 / 自定义 MCP」中导入（Streamable HTTP 使用 streamable-http，或切换为 SSE）。' },
  { id: 'chatbox', label: 'ChatBox', format: 'json', supportsSse: true, note: '在 ChatBox「设置 → MCP」中粘贴或按端到端表单填入 URL 与 Authorization 请求头。' },
  { id: 'dify', label: 'Dify / 本地工作流插件', format: 'json', supportsSse: true, note: '适用于 Dify MCP 插件 JSON（streamable_http / sse）。注意：云端 Dify / 扣子无法直连本机 127.0.0.1；Docker 部署请将 127.0.0.1 替换为宿主机网桥 IP。' },
  { id: 'cursor', label: 'Cursor', format: 'json', supportsSse: true, note: '写入 ~/.cursor/mcp.json 或项目 .cursor/mcp.json。' },
  { id: 'cline', label: 'Cline', format: 'json', supportsSse: true, note: '在 Cline 的 MCP 设置中粘贴，type 为 streamableHttp（或 sse）。' },
  { id: 'claude', label: 'Claude Desktop', format: 'json', supportsSse: false, note: '写入 claude_desktop_config.json 的 mcpServers（本地配置文件仅支持 stdio 桥，需本机已安装 Node.js）。' },
  { id: 'codex', label: 'Codex', format: 'toml', supportsSse: false, note: '写入 config.toml；远程 MCP 需较新版本，旧版请改回 stdio 桥。' },
]

/** 本机 MCP Streamable HTTP 端点（与写入连接同一端口）。 */
export function mcpEndpoint(port: number | null): string {
  if (!port) throw new Error('宿主尚未运行，无法生成连接地址')
  return `http://127.0.0.1:${port}/mcp`
}

/** 本机遗留 HTTP+SSE 端点（兼容仅支持 SSE 的旧版国内客户端 / 插件）。 */
export function mcpSseEndpoint(port: number | null): string {
  if (!port) throw new Error('宿主尚未运行，无法生成连接地址')
  return `http://127.0.0.1:${port}/sse`
}

function bearer(token: string): string {
  const trimmed = token.trim()
  if (!trimmed) throw new Error('请先填入或获取连接令牌')
  return `Bearer ${trimmed}`
}

export interface McpStdioFallback {
  node?: string
  script?: string
  hostFile?: string
  portableRoot?: string
}

/** 生成客户端配置文本。令牌可由页面自动获取或从 agent-host.json 复制。 */
export function makeMcpClientConfig(
  client: McpClientId,
  port: number | null,
  token: string,
  stdio?: McpStdioFallback,
  transport: McpTransportKind = 'streamableHttp',
): string {
  if (client === 'claude') {
    const script = (stdio?.script ?? '').trim()
    if (!script) throw new Error('Claude Desktop 本地配置需要 stdio 桥脚本路径，请在下方「客户端连接配置」确认脚本路径')
    const node = (stdio?.node ?? '').trim() || 'node'
    const args = [script]
    if (stdio?.hostFile?.trim()) args.push('--host-file', stdio.hostFile.trim())
    else if (stdio?.portableRoot?.trim()) args.push('--portable-root', stdio.portableRoot.trim())
    return JSON.stringify({ mcpServers: { 'yfe-agent': { command: node, args } } }, null, 2)
  }
  const url = transport === 'sse' ? mcpSseEndpoint(port) : mcpEndpoint(port)
  const auth = bearer(token)
  if (client === 'codex') {
    return [
      '[mcp_servers.yfe_engine]',
      `url = ${JSON.stringify(mcpEndpoint(port))}`,
      `http_headers = { Authorization = ${JSON.stringify(auth)} }`,
      '# 若当前 Codex 只支持 stdio，请删除本节，改用「可写桥脚本」生成的 yfe_agent 配置。',
      '',
    ].join('\n')
  }
  if (client === 'dify') {
    return JSON.stringify({
      'yfe-engine': {
        transport: transport === 'sse' ? 'sse' : 'streamable_http',
        url,
        headers: { Authorization: auth },
        timeout: 60,
      },
    }, null, 2)
  }
  const type = transport === 'sse'
    ? 'sse'
    : client === 'cursor'
      ? undefined
      : client === 'lobechat'
        ? 'streamable-http'
        : client === 'lingma' || client === 'comate'
          ? 'http'
          : 'streamableHttp'
  const entry: Record<string, unknown> = {
    ...(type ? { type } : {}),
    url,
    headers: { Authorization: auth },
  }
  return JSON.stringify({ mcpServers: { 'yfe-engine': entry } }, null, 2)
}

export interface McpProbeResult {
  ok: boolean
  summary: string
  protocolVersion?: string
  toolCount?: number
  sseReady?: boolean
  note?: string
}

/** 探测遗留 HTTP+SSE 端点（/sse 首包必须下发 event: endpoint）。 */
async function probeSseHandshake(port: number, auth: string): Promise<boolean> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 3000)
  try {
    const res = await fetch(mcpSseEndpoint(port), {
      headers: { Accept: 'text/event-stream', Authorization: `Bearer ${auth}` },
      signal: controller.signal,
    })
    if (!res.ok || !res.body) return false
    const reader = res.body.getReader()
    const decoder = new TextDecoder()
    let buf = ''
    for (let i = 0; i < 6; i++) {
      const { value, done } = await reader.read()
      if (value) buf += decoder.decode(value, { stream: true })
      if (buf.includes('event: endpoint') && buf.includes('/messages?sessionId=')) return true
      if (done) break
    }
    return false
  } catch {
    return false
  } finally {
    clearTimeout(timer)
    controller.abort()
  }
}

/** 对本机 /mcp 与 /sse 端点执行一次真实握手自检。 */
export async function probeMcpEndpoint(port: number | null, token: string): Promise<McpProbeResult> {
  // 3.8.4：打包版 Electron 渲染层走 file:// 源，直接 fetch 会触发 Origin 校验 403；优先经主进程本地探测。
  if (typeof window !== 'undefined') {
    const desktopProbe = (window as unknown as {
      electronAgentHost?: { probeMcp?: () => Promise<McpProbeResult> }
    }).electronAgentHost?.probeMcp
    if (typeof desktopProbe === 'function') {
      try {
        return await desktopProbe()
      } catch (error) {
        return { ok: false, summary: `MCP 自检失败：${error instanceof Error ? error.message : String(error)}` }
      }
    }
  }
  if (!port) return { ok: false, summary: '宿主未运行，无法发起 MCP 握手探测。' }
  const auth = token.trim()
  if (!auth) return { ok: false, summary: '未取得连接令牌，仅完成宿主状态刷新。' }
  const url = mcpEndpoint(port)
  const baseHeaders: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
    Authorization: `Bearer ${auth}`,
  }
  const parseRpc = async (res: Response): Promise<Record<string, unknown>> => {
    const raw = await res.text()
    const prefix = 'event: message\ndata: '
    const body = raw.startsWith(prefix) ? raw.slice(prefix.length).trim() : raw.trim()
    return parsePlainObject(body) ?? {}
  }
  let sessionId = ''
  try {
    const initRes = await fetch(url, {
      method: 'POST',
      headers: baseHeaders,
      body: JSON.stringify({
        jsonrpc: '2.0', id: 1, method: 'initialize',
        params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'yfe-self-probe', version: '1.0' } },
      }),
    })
    if (!initRes.ok) return { ok: false, summary: `MCP initialize 失败（HTTP ${initRes.status}）` }
    sessionId = initRes.headers.get('mcp-session-id') ?? ''
    const initRpc = await parseRpc(initRes)
    const initResult = initRpc.result as { protocolVersion?: string } | undefined
    const protocolVersion = initResult?.protocolVersion ?? '2025-06-18'
    const sessionHeaders = {
      ...baseHeaders,
      ...(sessionId ? { 'Mcp-Session-Id': sessionId } : {}),
      'MCP-Protocol-Version': protocolVersion,
    }
    await fetch(url, {
      method: 'POST',
      headers: sessionHeaders,
      body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
    })
    const listRes = await fetch(url, {
      method: 'POST',
      headers: sessionHeaders,
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
    })
    const listRpc = await parseRpc(listRes)
    const tools = (listRpc.result as { tools?: unknown[] } | undefined)?.tools
    const toolCount = Array.isArray(tools) ? tools.length : 0

    const infoRes = await fetch(url, {
      method: 'POST',
      headers: sessionHeaders,
      body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'yfe_host_info', arguments: {} } }),
    })
    const infoRpc = await parseRpc(infoRes)
    const infoText = (infoRpc.result as { content?: { text?: string }[] } | undefined)?.content?.[0]?.text ?? ''
    const parsedInfo = infoText ? (parsePlainObject(infoText) as { ok?: boolean; value?: { enabled?: boolean; note?: string } } | null) : null
    const note = parsedInfo?.value?.note || ''
    const sseReady = await probeSseHandshake(port, auth)
    return {
      ok: true,
      protocolVersion,
      toolCount,
      sseReady,
      note,
      summary: `MCP 握手通过（${protocolVersion} · ${toolCount} 个工具 · SSE ${sseReady ? '就绪' : '未检出'}）${note ? `：${note}` : '，当前可正常连接。'}`,
    }
  } catch (error) {
    return { ok: false, summary: `MCP 自检失败：${error instanceof Error ? error.message : String(error)}` }
  } finally {
    if (sessionId) {
      void fetch(url, { method: 'DELETE', headers: { Authorization: `Bearer ${auth}`, 'Mcp-Session-Id': sessionId } }).catch(() => undefined)
    }
  }
}
