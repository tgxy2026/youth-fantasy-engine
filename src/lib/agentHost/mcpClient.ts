// ============ MCP Streamable HTTP 客户端接入（3.8.0 · M2）============
// 纯函数：授权预设 + 各客户端配置文本。宿主侧端点见 scripts/agent-host/core.mjs `/mcp`。
import { AGENT_ACTIONS, type AgentAction } from '@/lib/agentHost/contract'

export interface McpAuditEntry {
  id: string
  at: number
  protocol: 'mcp'
  sessionId: string
  tool: string
  projectId: string
  chapterId?: string
  target: string
  ok: boolean
  code: string
  durationMs: number
  snapshotId: string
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
    summary: '全部 21 项写动作；仅连接完全可信的本地 Agent',
    actions: [...AGENT_ACTIONS],
  },
]

export type McpClientId = 'cursor' | 'claude' | 'cline' | 'cherry' | 'codex'

export interface McpClientSpec {
  id: McpClientId
  label: string
  format: 'json' | 'toml'
  note: string
}

export const MCP_CLIENTS: McpClientSpec[] = [
  { id: 'cursor', label: 'Cursor', format: 'json', note: '写入 ~/.cursor/mcp.json 或项目 .cursor/mcp.json。' },
  { id: 'claude', label: 'Claude Desktop', format: 'json', note: '写入 claude_desktop_config.json 的 mcpServers（需支持远程 MCP 的版本）。' },
  { id: 'cline', label: 'Cline', format: 'json', note: '在 Cline 的 MCP 设置中粘贴，type 为 streamableHttp。' },
  { id: 'cherry', label: 'Cherry Studio', format: 'json', note: '在 Cherry Studio 的 MCP 服务里粘贴，type 为 streamableHttp。' },
  { id: 'codex', label: 'Codex', format: 'toml', note: '写入 config.toml；远程 MCP 需较新版本，旧版请改回 stdio 桥。' },
]

/** 本机 MCP 端点（与写入连接同一端口）。 */
export function mcpEndpoint(port: number | null): string {
  if (!port) throw new Error('宿主尚未运行，无法生成连接地址')
  return `http://127.0.0.1:${port}/mcp`
}

function bearer(token: string): string {
  return `Bearer ${token.trim()}`
}

/** 生成客户端配置文本。令牌由用户从宿主配置文件（agent-host.json）的 token 字段复制。 */
export function makeMcpClientConfig(client: McpClientId, port: number | null, token: string): string {
  const url = mcpEndpoint(port)
  const auth = bearer(token)
  if (client === 'codex') {
    return [
      '[mcp_servers.yfe_engine]',
      `url = ${JSON.stringify(url)}`,
      `http_headers = { Authorization = ${JSON.stringify(auth)} }`,
      '# 若当前 Codex 只支持 stdio，请删除本节，改用「可写桥脚本」生成的 yfe_agent 配置。',
      '',
    ].join('\n')
  }
  const type = client === 'cursor' ? undefined : client === 'claude' ? 'http' : 'streamableHttp'
  const entry: Record<string, unknown> = {
    ...(type ? { type } : {}),
    url,
    headers: { Authorization: auth },
  }
  return JSON.stringify({ mcpServers: { 'yfe-engine': entry } }, null, 2)
}
