import { useState } from 'react'
import { Button } from '@/components/common/Button'
import { confirmDialog, showToast } from '@/components/dialogs/dialogs'

export interface CliAdapterInfo {
  id: string
  name: string
  command?: string
}

interface CliAdapterStatus {
  adapters: (CliAdapterInfo & { available: boolean; componentVersion: string | null; kind?: 'builtin' | 'cli' })[]
  selected: string | null
}

interface CliAdapterApi {
  probeAdapter(manifest: Record<string, unknown>): Promise<{ ok: boolean; error?: string; version?: string; warning?: string }>
  saveAdapter(id: string, manifest: Record<string, unknown>): Promise<{ ok: boolean; error?: string }>
  removeAdapter(id: string): Promise<{ ok: boolean; error?: string }>
}

const field = 'w-full rounded-lg border border-ink-700 bg-ink-900 px-2.5 h-8 text-12 text-ink-100 disabled:opacity-50'

const CLI_TEMPLATES = [
  { id: 'gemini-cli', name: 'Gemini CLI', args: '--experimental-acp', authMethodId: '' },
  { id: 'qwen-code', name: 'Qwen Code', args: '--acp', authMethodId: '' },
  { id: 'opencode-acp', name: 'OpenCode ACP', args: 'acp', authMethodId: '' },
] as const

/**
 * 3.8.0 · M3：标准外部 ACP CLI 适配器（声明式清单）。
 * 只登记本机可执行文件与参数；进程仍由宿主 Job Object 启动 / 回收，不经过页面。
 */
export default function AcpCliAdapters({ status, api, disabled, onChanged }: {
  status: CliAdapterStatus
  api: CliAdapterApi
  disabled: boolean
  onChanged(): Promise<void>
}) {
  const custom = status.adapters.filter(adapter => adapter.kind === 'cli')
  const [draft, setDraft] = useState({ id: '', name: '', command: '', args: '', authMethodId: '' })
  const [busy, setBusy] = useState('')
  const [probe, setProbe] = useState<{ version?: string; warning?: string } | null>(null)

  const manifest = (): Record<string, unknown> => ({
    id: draft.id.trim(),
    name: draft.name.trim(),
    command: draft.command.trim(),
    args: draft.args.split('\n').map(line => line.trim()).filter(Boolean),
    authMethodId: draft.authMethodId.trim(),
  })

  async function runProbe() {
    setBusy('probe')
    setProbe(null)
    try {
      const result = await api.probeAdapter(manifest())
      if (!result.ok) throw new Error(result.error || '探测失败。')
      setProbe({ version: result.version, warning: result.warning })
      showToast(result.version ? `可执行文件可用：${result.version}` : '可执行文件存在，但未读到版本', 'success')
    } catch (error) {
      showToast(error instanceof Error ? error.message : '探测失败。', 'error')
    } finally { setBusy('') }
  }

  async function save() {
    setBusy('save')
    try {
      const result = await api.saveAdapter(crypto.randomUUID(), manifest())
      if (!result.ok) throw new Error(result.error || '保存外部 ACP 失败。')
      setDraft({ id: '', name: '', command: '', args: '', authMethodId: '' })
      setProbe(null)
      await onChanged()
      showToast('外部 ACP 已保存；在「ACP Agent」下拉中选择后连接', 'success')
    } catch (error) {
      showToast(error instanceof Error ? error.message : '保存外部 ACP 失败。', 'error')
    } finally { setBusy('') }
  }

  async function remove(adapter: CliAdapterInfo) {
    if (!await confirmDialog({
      title: `删除 ${adapter.name}？`,
      message: '只移除引擎里的这条外部 ACP 配置，不会卸载或删除该程序本身。',
      confirmText: '删除',
      danger: true,
    })) return
    setBusy(adapter.id)
    try {
      const result = await api.removeAdapter(adapter.id)
      if (!result.ok) throw new Error(result.error || '删除失败。')
      await onChanged()
      showToast('外部 ACP 已删除', 'success')
    } catch (error) {
      showToast(error instanceof Error ? error.message : '删除失败。', 'error')
    } finally { setBusy('') }
  }

  return <details className="group rounded-lg border border-ink-700 bg-ink-900/40" open={custom.length === 0 || undefined}>
    <summary className="flex cursor-pointer list-none flex-wrap items-center gap-x-3 px-3 py-2.5 text-12 [&::-webkit-details-marker]:hidden">
      <span className="font-medium text-ink-200">外部 ACP CLI</span>
      <span className="text-ink-400">{custom.length ? `已登记 ${custom.length} 个` : '可选 · 接入标准 ACP 命令行程序'}</span>
    </summary>
    <div className="space-y-3 border-t border-ink-700 px-3 py-2.5">
      <p className="text-11 leading-relaxed text-ink-500">
        填写本机可执行文件（支持 <code className="font-mono">.exe / .cmd / .bat</code>）的完整路径与启动参数；程序须通过 stdin/stdout 讲 ACP（换行 JSON-RPC）。
        进程由宿主启动并随应用回收，与内置 Antigravity 一样受模式互斥约束。只登记<b className="text-ink-300">可信</b>程序。
      </p>
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-11 text-ink-500">常用参数模板：</span>
        {CLI_TEMPLATES.map(tpl => (
          <Button key={tpl.id} size="sm" variant="secondary" disabled={disabled || busy !== ''}
            onClick={() => {
              setDraft(d => ({ ...d, id: tpl.id, name: tpl.name, args: tpl.args, authMethodId: tpl.authMethodId }))
              setProbe(null)
            }}>
            {tpl.name}
          </Button>
        ))}
      </div>
      {custom.length > 0 && <div className="space-y-1.5">
        {custom.map(adapter => <div key={adapter.id} className="flex flex-wrap items-center gap-2 rounded border border-ink-700/70 px-2.5 py-1.5 text-11">
          <span className="text-ink-200">{adapter.name}</span>
          <span className="font-mono text-ink-500">{adapter.id}</span>
          <span className="min-w-0 flex-1 truncate font-mono text-ink-500" title={adapter.command}>{adapter.command}</span>
          {status.selected === adapter.id && <span className="text-amber">当前</span>}
          <Button size="sm" variant="secondary" disabled={disabled || busy !== '' || status.selected === adapter.id}
            title={status.selected === adapter.id ? '请先切换到其它 Agent' : undefined}
            onClick={() => void remove(adapter)}>{busy === adapter.id ? '删除中…' : '删除'}</Button>
        </div>)}
      </div>}
      <div className="grid gap-2 sm:grid-cols-2">
        <label className="grid gap-1 text-11 text-ink-400">标识（小写字母 / 数字 / 短横线）
          <input className={field} value={draft.id} disabled={disabled || busy !== ''} placeholder="my-acp"
            onChange={event => { setDraft({ ...draft, id: event.target.value }); setProbe(null) }} />
        </label>
        <label className="grid gap-1 text-11 text-ink-400">显示名称
          <input className={field} value={draft.name} disabled={disabled || busy !== ''} placeholder="我的 ACP Agent"
            onChange={event => { setDraft({ ...draft, name: event.target.value }); setProbe(null) }} />
        </label>
      </div>
      <label className="grid gap-1 text-11 text-ink-400">可执行文件完整路径
        <input className={field} value={draft.command} disabled={disabled || busy !== ''} placeholder="C:\\Tools\\agent.exe 或 .cmd"
          onChange={event => { setDraft({ ...draft, command: event.target.value }); setProbe(null) }} />
      </label>
      <label className="grid gap-1 text-11 text-ink-400">启动参数（每行一个）
        <textarea className={`${field} min-h-16 py-1.5 font-mono`} value={draft.args} disabled={disabled || busy !== ''} placeholder="--acp"
          onChange={event => { setDraft({ ...draft, args: event.target.value }); setProbe(null) }} />
      </label>
      <label className="grid gap-1 text-11 text-ink-400">登录方式标识（可选，ACP authenticate 的 methodId）
        <input className={field} value={draft.authMethodId} disabled={disabled || busy !== ''} placeholder="留空 = 不需要单独登录"
          onChange={event => { setDraft({ ...draft, authMethodId: event.target.value }); setProbe(null) }} />
      </label>
      {probe && <p className="text-11 text-emerald-400">{probe.version || '可执行文件可用'}{probe.warning ? `（${probe.warning}）` : ''}</p>}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="secondary" disabled={disabled || busy !== '' || !draft.command.trim()}
          onClick={() => void runProbe()}>{busy === 'probe' ? '探测中…' : '探测'}</Button>
        <Button size="sm" variant="primary" disabled={disabled || busy !== '' || !draft.id.trim() || !draft.name.trim() || !draft.command.trim()}
          onClick={() => void save()}>{busy === 'save' ? '保存中…' : '保存并登记'}</Button>
      </div>
    </div>
  </details>
}
