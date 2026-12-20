import { useEffect, useState } from 'react'
import { Button } from '@/components/common/Button'
import { confirmDialog, copyText, showToast } from '@/components/dialogs/dialogs'
import {
  agentHostStatus, agentHostToken, rotateAgentHostToken, type AgentHostStatus,
} from '@/lib/agentHost/host'
import type { AgentAction } from '@/lib/agentHost/contract'
import {
  MCP_CLIENTS, MCP_PRESETS, makeMcpClientConfig, mcpEndpoint, mcpSseEndpoint, probeMcpEndpoint,
  type McpClientId, type McpProbeResult, type McpStdioFallback, type McpTransportKind,
} from '@/lib/agentHost/mcpClient'
import McpAuditTimeline from '@/components/settings/McpAuditTimeline'

const field = 'mt-1 w-full rounded border border-ink-700 bg-ink-900 px-2 py-1 text-12 text-ink-200'
const labelCls = 'block text-11 text-ink-400'

interface Props {
  status: AgentHostStatus | null
  granted: AgentAction[]
  hasProject: boolean
  stdio?: McpStdioFallback
  onApplyPreset(actions: AgentAction[]): void
}

/** MCP Streamable HTTP 接入：授权预设 / 客户端配置 / 握手探测 / 调用审计。 */
export default function McpAgentPanel({ status, granted, hasProject, stdio, onApplyPreset }: Props) {
  const [client, setClient] = useState<McpClientId>('trae')
  const [transport, setTransport] = useState<McpTransportKind>('streamableHttp')
  const [token, setToken] = useState('')
  const [config, setConfig] = useState('')
  const [probing, setProbing] = useState(false)
  const [rotating, setRotating] = useState(false)
  const [probe, setProbe] = useState<AgentHostStatus | null>(status)
  const [probeResult, setProbeResult] = useState<McpProbeResult | null>(null)

  // 父级每 4s 轮询一次宿主状态；探测结果只是临时覆盖，下一次轮询以父级真源为准。
  useEffect(() => { if (status) setProbe(status) }, [status])

  const live = probe ?? status
  const mcp = live?.mcp ?? null
  const spec = MCP_CLIENTS.find(item => item.id === client) ?? MCP_CLIENTS[0]
  const isStdioClient = client === 'claude'

  async function fillToken(): Promise<string> {
    const res = await agentHostToken()
    if (!res.ok || !res.token) {
      showToast(res.error ?? '无法读取连接令牌', 'error')
      return ''
    }
    setToken(res.token)
    setConfig('')
    return res.token
  }

  async function rotateToken() {
    const confirmed = await confirmDialog({
      title: '轮换 MCP 连接令牌？',
      message: '轮换后，之前复制给外部客户端的 Streamable HTTP 配置将立即失效（stdio 桥读取本机配置不受影响），需重新生成并粘贴配置。',
      confirmText: '轮换',
      danger: true,
    })
    if (!confirmed) return
    setRotating(true)
    try {
      const res = await rotateAgentHostToken()
      if (!res.ok || !res.token) {
        showToast(res.error ?? '轮换令牌失败', 'error')
        return
      }
      setToken(res.token)
      if (res.status) setProbe(res.status)
      setConfig('')
      showToast('已生成新的连接令牌，请重新生成并更新外部客户端配置', 'success')
    } finally {
      setRotating(false)
    }
  }

  async function refresh() {
    setProbing(true)
    try {
      const next = await agentHostStatus()
      setProbe(next)
      if (!next.mcp) {
        setProbeResult(null)
        showToast(next.lastError || '未取得 MCP 宿主信息', 'error')
        return
      }
      let tok = token.trim()
      if (!tok) {
        const tokenRes = await agentHostToken()
        if (tokenRes.ok && tokenRes.token) tok = tokenRes.token
      }
      const checked = await probeMcpEndpoint(next.port ?? null, tok)
      setProbeResult(checked)
      showToast(checked.ok ? 'MCP 连通自检完成' : checked.summary, checked.ok ? 'success' : 'error')
    } finally {
      setProbing(false)
    }
  }

  async function generate() {
    try {
      let tok = token
      if (!isStdioClient && !tok.trim()) {
        tok = await fillToken()
        if (!tok) return
      }
      setConfig(makeMcpClientConfig(client, live?.port ?? null, tok, stdio, transport))
    } catch (error) {
      setConfig('')
      showToast(error instanceof Error ? error.message : '无法生成配置', 'error')
    }
  }

  let endpoint = ''
  let sseEndpoint = ''
  try {
    endpoint = mcpEndpoint(live?.port ?? null)
    sseEndpoint = mcpSseEndpoint(live?.port ?? null)
  } catch { /* 宿主未运行 */ }

  return <div className="space-y-3 border-t border-ink-700 pt-3">
    <div className="flex items-baseline justify-between gap-2">
      <p className="text-12 text-ink-100">MCP Streamable HTTP / SSE</p>
      <span className="text-11 text-ink-500">{mcp ? mcp.protocols.join(' / ') : '协议：2025-06-18 / 2025-03-26 / 2024-11-05'}</span>
    </div>
    <p className="max-w-3xl text-11 text-ink-500 leading-relaxed">
      与可写连接共用同一端口、令牌和项目授权。重启引擎会尽量复用上次端口并保持令牌稳定；支持 Streamable HTTP（<span className="font-mono">{endpoint || 'http://127.0.0.1:<端口>/mcp'}</span>）与旧版 SSE（<span className="font-mono">{sseEndpoint || 'http://127.0.0.1:<端口>/sse'}</span>），适配 Trae、Cherry Studio、CodeBuddy、通义灵码、文心快码、LobeChat、ChatBox、Cursor 等客户端。同一客户端不要同时接入两种方式。
    </p>
    <div className="grid gap-2 text-11 sm:grid-cols-3">
      <div className="rounded-lg border border-ink-700 yfe-surface-3 px-3 py-2">
        <p className="text-ink-500">端点</p>
        <p className={`mt-0.5 font-mono ${endpoint ? 'text-emerald-400' : 'text-amber'}`}>{endpoint || '宿主未运行'}</p>
      </div>
      <div className="rounded-lg border border-ink-700 yfe-surface-3 px-3 py-2">
        <p className="text-ink-500">会话</p>
        <p className="mt-0.5 text-ink-200">{mcp ? `${mcp.sessions} 个活动会话` : '—'}</p>
      </div>
      <div className="rounded-lg border border-ink-700 yfe-surface-3 px-3 py-2">
        <p className="text-ink-500">最近握手</p>
        <p className="mt-0.5 truncate text-ink-200">
          {mcp?.lastHandshake
            ? `${mcp.lastHandshake.client?.name || '未知客户端'} · ${mcp.lastHandshake.protocolVersion}`
            : '尚无客户端握手'}
        </p>
      </div>
    </div>
    <div className="flex flex-wrap items-center gap-2">
      <Button size="sm" variant="secondary" onClick={() => void refresh()} disabled={probing}>{probing ? '自检中…' : '连通自检'}</Button>
      <span className="text-11 text-ink-500">{live?.running ? (live.enabled ? '可写连接已开启' : '可写连接未开启，MCP 调用会被拒绝') : '宿主未运行'}</span>
    </div>
    {probeResult && <p className={`text-11 ${probeResult.ok && !probeResult.note ? 'text-emerald-400' : 'text-amber'}`}>{probeResult.summary}</p>}

    <div className="space-y-1.5">
      <p className="text-12 text-ink-100">授权预设</p>
      <p className="text-11 text-ink-500">一键应用<b>当前项目</b>的写动作授权；若处于 MCP 模式将自动开启连接并保存（读取工具不受预设限制）。</p>
      {!hasProject && <p className="text-11 text-amber">请先在引擎中打开一个项目。</p>}
      <div className="grid gap-2 sm:grid-cols-2">
        {MCP_PRESETS.map(preset => {
          const active = !!live?.enabled && granted.length === preset.actions.length && preset.actions.every(action => granted.includes(action))
          return <button
            key={preset.id}
            type="button"
            disabled={!hasProject}
            onClick={() => onApplyPreset(preset.actions)}
            className={`rounded-lg border px-3 py-2 text-left transition ${active ? 'border-amber/60 bg-amber/10' : 'border-ink-700 yfe-surface-3 hover:border-ink-500'} ${hasProject ? '' : 'cursor-not-allowed opacity-50'}`}
          >
            <span className="flex items-center justify-between gap-2">
              <span className="text-12 text-ink-100">{preset.label}</span>
              {active && <span className="shrink-0 text-11 text-amber">当前</span>}
            </span>
            <span className="mt-0.5 block text-11 text-ink-500">{preset.summary}</span>
            <span className="mt-0.5 block text-11 text-ink-600">{preset.actions.length} 项写动作</span>
          </button>
        })}
      </div>
    </div>

    <div className="space-y-2">
      <p className="text-12 text-ink-100">客户端配置</p>
      <div className="grid gap-2 sm:grid-cols-2">
        <label className={labelCls}>客户端<select className={field} value={client} onChange={e => { setClient(e.target.value as McpClientId); setConfig('') }}>
          {MCP_CLIENTS.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
        </select></label>
        {spec.supportsSse && <label className={labelCls}>传输协议<select className={field} value={transport} onChange={e => { setTransport(e.target.value as McpTransportKind); setConfig('') }}>
          <option value="streamableHttp">Streamable HTTP（/mcp · 推荐）</option>
          <option value="sse">HTTP + SSE（/sse · 兼容旧版客户端/插件）</option>
        </select></label>}
        {!isStdioClient && <label className={`${labelCls} ${spec.supportsSse ? 'sm:col-span-2' : ''}`}>连接令牌（可自动填入）
          <input className={field} type="password" autoComplete="off" value={token} onChange={e => { setToken(e.target.value); setConfig('') }} placeholder="点下方「自动填入令牌」或粘贴 token" />
        </label>}
      </div>
      {live?.bridgeFile && <p className="break-all text-11 text-ink-500">宿主配置：{live.bridgeFile}</p>}
      <p className="text-11 text-ink-500 leading-relaxed">
        未列出的客户端（如 Antigravity 等新工具）无需在下拉里选模板：切到 MCP 模式 + 开启连接 + 保存项目授权，即可使用通用 Streamable HTTP（<span className="font-mono">/mcp</span>）或 stdio 桥接入。
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="secondary" onClick={() => void generate()} disabled={isStdioClient ? !(stdio?.script ?? '').trim() : !live?.port}>生成配置</Button>
        {!isStdioClient && <>
          <Button size="sm" variant="secondary" onClick={() => void fillToken()} disabled={!live?.running}>自动填入令牌</Button>
          <Button size="sm" variant="secondary" onClick={() => void rotateToken()} disabled={!live?.running || rotating}>{rotating ? '轮换中…' : '轮换令牌'}</Button>
        </>}
      </div>
      {config && <>
        <textarea aria-label="MCP 客户端配置" className={`${field} min-h-32 font-mono`} value={config} readOnly />
        <Button size="sm" variant="secondary" onClick={() => void copyText(config, '配置已复制')}>复制配置</Button>
        <p className="text-11 text-ink-500">{spec.note} {isStdioClient ? '' : '配置含本机令牌，请勿分享。'}</p>
      </>}
    </div>

    <McpAuditTimeline status={live} />
  </div>
}
