import { useEffect, useState } from 'react'
import { Button } from '@/components/common/Button'
import { copyText, showToast } from '@/components/dialogs/dialogs'
import { agentHostStatus, type AgentHostStatus } from '@/lib/agentHost/host'
import type { AgentAction } from '@/lib/agentHost/contract'
import {
  MCP_CLIENTS, MCP_PRESETS, makeMcpClientConfig, mcpEndpoint, type McpClientId,
} from '@/lib/agentHost/mcpClient'
import McpAuditTimeline from '@/components/settings/McpAuditTimeline'

const field = 'mt-1 w-full rounded border border-ink-700 bg-ink-900 px-2 py-1 text-12 text-ink-200'
const labelCls = 'block text-11 text-ink-400'

interface Props {
  status: AgentHostStatus | null
  granted: AgentAction[]
  hasProject: boolean
  onApplyPreset(actions: AgentAction[]): void
}

/** MCP Streamable HTTP 接入：授权预设 / 客户端配置 / 握手探测 / 调用审计。 */
export default function McpAgentPanel({ status, granted, hasProject, onApplyPreset }: Props) {
  const [client, setClient] = useState<McpClientId>('cursor')
  const [token, setToken] = useState('')
  const [config, setConfig] = useState('')
  const [probing, setProbing] = useState(false)
  const [probe, setProbe] = useState<AgentHostStatus | null>(status)

  // 父级每 4s 轮询一次宿主状态；探测结果只是临时覆盖，下一次轮询以父级真源为准。
  useEffect(() => { if (status) setProbe(status) }, [status])

  const live = probe ?? status
  const mcp = live?.mcp ?? null
  const spec = MCP_CLIENTS.find(item => item.id === client) ?? MCP_CLIENTS[0]

  async function refresh() {
    setProbing(true)
    try {
      const next = await agentHostStatus()
      setProbe(next)
      if (next.mcp) showToast('MCP 宿主探测完成', 'success')
      else showToast(next.lastError || '未取得 MCP 宿主信息', 'error')
    } finally {
      setProbing(false)
    }
  }

  function generate() {
    try {
      setConfig(makeMcpClientConfig(client, live?.port ?? null, token))
    } catch (error) {
      setConfig('')
      showToast(error instanceof Error ? error.message : '无法生成配置', 'error')
    }
  }

  let endpoint = ''
  try { endpoint = mcpEndpoint(live?.port ?? null) } catch { /* 宿主未运行 */ }

  return <div className="space-y-3 border-t border-ink-700 pt-3">
    <div className="flex items-baseline justify-between gap-2">
      <p className="text-12 text-ink-100">MCP Streamable HTTP</p>
      <span className="text-11 text-ink-500">{mcp ? mcp.protocols.join(' / ') : '协议：2025-06-18 / 2025-03-26'}</span>
    </div>
    <p className="max-w-3xl text-11 text-ink-500 leading-relaxed">
      与可写连接共用同一端口、令牌和项目授权。客户端直接连 <span className="font-mono">{endpoint || 'http://127.0.0.1:<端口>/mcp'}</span>，
      无需 Node.js；原有的 stdio 桥配置（yfe-agent）继续可用，但同一客户端不要同时配置两种方式。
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
    <div className="flex items-center gap-2">
      <Button size="sm" variant="secondary" onClick={() => void refresh()} disabled={probing}>{probing ? '探测中…' : '握手探测'}</Button>
      <span className="text-11 text-ink-500">{live?.running ? (live.enabled ? '可写连接已开启' : '可写连接未开启，MCP 调用会被拒绝') : '宿主未运行'}</span>
    </div>

    <div className="space-y-1.5">
      <p className="text-12 text-ink-100">授权预设</p>
      <p className="text-11 text-ink-500">一键替换<b>当前项目</b>的写动作授权（保存后生效）；读取工具不受预设限制。</p>
      {!hasProject && <p className="text-11 text-amber">请先在引擎中打开一个项目。</p>}
      <div className="grid gap-2 sm:grid-cols-2">
        {MCP_PRESETS.map(preset => {
          const active = granted.length === preset.actions.length && preset.actions.every(action => granted.includes(action))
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
        <label className={labelCls}>连接令牌（从宿主配置文件复制）
          <input className={field} type="password" autoComplete="off" value={token} onChange={e => { setToken(e.target.value); setConfig('') }} placeholder="agent-host.json 中的 token 字段" />
        </label>
      </div>
      {live?.bridgeFile && <p className="break-all text-11 text-ink-500">宿主配置：{live.bridgeFile}</p>}
      <Button size="sm" variant="secondary" onClick={generate} disabled={!token.trim() || !live?.port}>生成配置</Button>
      {config && <>
        <textarea aria-label="MCP 客户端配置" className={`${field} min-h-32 font-mono`} value={config} readOnly />
        <Button size="sm" variant="secondary" onClick={() => void copyText(config, '配置已复制')}>复制配置</Button>
        <p className="text-11 text-ink-500">{spec.note} 配置含本机令牌，请勿分享。stdio 旧配置仍兼容，但不要在同一客户端重复接入。</p>
      </>}
    </div>

    <McpAuditTimeline status={live} />
  </div>
}
