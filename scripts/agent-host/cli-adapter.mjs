// 标准外部 ACP CLI 适配器（3.8.0 · M3）。
// 把「命令 + 参数」声明式清单翻译成 acp-runtime 需要的适配器接口；
// 进程仍走既有 Windows Job Object 启动器，退出核对与树杀语义不变。
import fs from 'node:fs/promises'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { launchWindowsAcpJob, verifyWindowsJobGone } from './acp-job.mjs'
import { applySessionOptions, readSessionOptions } from './acp-options.mjs'

const ID_RE = /^[a-z][a-z0-9-]{0,63}$/
const RESERVED_IDS = new Set(['antigravity'])
const ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/
const MAX_ARGS = 32
const MAX_ARG_LENGTH = 512
const MAX_ENV = 16
const MAX_ENV_VALUE = 1024

function isAbsolute(value) {
  return /^(?:[a-zA-Z]:[\\/]|\\\\|\/)/.test(value)
}

function windowsScriptCommand(command, args) {
  if (process.platform === 'win32' && /\.(?:cmd|bat)$/i.test(command)) {
    return {
      command: process.env.ComSpec || 'C:\\Windows\\System32\\cmd.exe',
      args: ['/d', '/c', command, ...args],
    }
  }
  return { command, args }
}

function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

function normalizeEnv(raw) {
  if (raw === undefined) return {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('环境变量必须是键值对象。')
  const entries = Object.entries(raw)
  if (entries.length > MAX_ENV) throw new Error(`环境变量最多 ${MAX_ENV} 项。`)
  const env = {}
  for (const [key, value] of entries) {
    if (!ENV_KEY_RE.test(key)) throw new Error(`环境变量名无效：${key}`)
    if (typeof value !== 'string' || value.length > MAX_ENV_VALUE) throw new Error(`环境变量 ${key} 的值无效。`)
    env[key] = value
  }
  return env
}

function normalizeArgs(raw, label) {
  if (raw === undefined) return []
  if (!Array.isArray(raw) || raw.length > MAX_ARGS || raw.some(value => typeof value !== 'string' || value.length > MAX_ARG_LENGTH)) {
    throw new Error(`${label}无效（最多 ${MAX_ARGS} 项，每项不超过 ${MAX_ARG_LENGTH} 字符）。`)
  }
  return [...raw]
}

/**
 * 校验并规范化外部 ACP 清单。任何不确定项都拒绝，不猜测路径或参数。
 * @param {unknown} raw
 */
export function normalizeCliManifest(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('外部 ACP 配置无效。')
  const source = raw
  const id = typeof source.id === 'string' ? source.id.trim() : ''
  if (!ID_RE.test(id) || RESERVED_IDS.has(id)) throw new Error('外部 ACP 标识无效（小写字母开头，仅字母 / 数字 / 短横线，且不能与内置 Agent 重名）。')
  const name = typeof source.name === 'string' ? source.name.trim() : ''
  if (!name || name.length > 60) throw new Error('请填写 1~60 字的 Agent 名称。')
  const command = typeof source.command === 'string' ? source.command.trim() : ''
  if (!isAbsolute(command)) throw new Error('请填写 ACP 可执行文件的完整路径（绝对路径）。')
  const args = normalizeArgs(source.args, '启动参数')
  const diagnosticArgs = normalizeArgs(source.diagnosticArgs, '探测参数')
  const env = normalizeEnv(source.env)
  const authMethodId = typeof source.authMethodId === 'string' ? source.authMethodId.trim() : ''
  if (authMethodId.length > 120) throw new Error('登录方式标识过长。')
  return { id, name, command: path.resolve(command), args, diagnosticArgs, env, authMethodId }
}

function quoteArg(value) {
  if (/^[A-Za-z0-9_./:\\-]+$/.test(value)) return value
  return '"' + value.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1') + '"'
}

/** Windows 命令行拼接（Job 启动器把整串作为 -ChildArguments 传入）。 */
export function cliChildArguments(args) {
  return args.map(quoteArg).join(' ')
}

/** 探测安装：文件存在 + 可执行 + 版本输出（失败不抛，返回原因）。 */
export async function probeCliManifest(raw, { spawnImpl = spawn, timeoutMs = 4000 } = {}) {
  let manifest
  try { manifest = normalizeCliManifest(raw) } catch (error) {
    return { ok: false, error: messageOf(error) }
  }
  let stat
  try { stat = await fs.stat(manifest.command) } catch {
    return { ok: false, error: `找不到可执行文件：${manifest.command}` }
  }
  if (!stat.isFile()) return { ok: false, error: '指定路径不是文件。' }
  const version = await readVersion(manifest, spawnImpl, timeoutMs)
  return {
    ok: true,
    command: manifest.command,
    size: stat.size,
    ...(version.version ? { version: version.version } : {}),
    ...(version.error ? { warning: version.error } : {}),
  }
}

async function readVersion(manifest, spawnImpl, timeoutMs) {
  const args = manifest.diagnosticArgs.length ? manifest.diagnosticArgs : ['--version']
  const spec = windowsScriptCommand(manifest.command, args)
  return await new Promise(resolve => {
    let child
    let settled = false
    let text = ''
    const finish = result => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      try { child?.kill() } catch { /* 已退出 */ }
      resolve(result)
    }
    const timer = setTimeout(() => finish({ error: '探测超时（未响应 --version），仍可尝试连接。' }), timeoutMs)
    try {
      child = spawnImpl(spec.command, spec.args, {
        env: { ...process.env, ...manifest.env },
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    } catch (error) {
      clearTimeout(timer)
      return resolve({ error: `无法启动探测：${messageOf(error)}` })
    }
    child.on?.('error', error => finish({ error: `无法启动探测：${messageOf(error)}` }))
    const collect = chunk => { if (text.length < 4096) text += chunk.toString('utf8') }
    child.stdout?.on?.('data', collect)
    child.stderr?.on?.('data', collect)
    child.on?.('close', () => {
      const first = text.split(/\r?\n/).map(line => line.trim()).find(Boolean) ?? ''
      finish({ version: first.slice(0, 200) })
    })
  })
}

/**
 * 由清单创建适配器。
 * @param {unknown} raw 清单
 * @param {{launcher?: Function, verifyRun?: Function}} [deps] 测试可注入；生产用 Job 启动器。
 */
export function createCliAcpAdapter(raw, { launcher = launchWindowsAcpJob, verifyRun = verifyWindowsJobGone } = {}) {
  const manifest = normalizeCliManifest(raw)
  const spec = windowsScriptCommand(manifest.command, manifest.args)
  const childArguments = cliChildArguments(spec.args)
  const adapter = {
    id: manifest.id,
    name: manifest.name,
    kind: 'cli',
    manifest,
    // 标准 CLI 不绑定 Antigravity 的 OAuth；是否要求先连接由清单里的登录方式决定。
    requiresConnection: !!manifest.authMethodId,
    verifyRun,
    async prepareLaunch({ cwd, signal }) {
      signal?.throwIfAborted()
      const info = await fs.stat(manifest.command).catch(() => null)
      if (!info?.isFile()) throw new Error(`找不到 ACP 可执行文件：${manifest.command}`)
      return {
        binary: manifest.command,
        cwd,
        env: { ...process.env, ...manifest.env },
        oauth: null,
        sandbox: null,
        cleanup: async () => {},
      }
    },
    launch({ runId, cwd, prepared }) {
      const target = windowsScriptCommand(prepared.binary, manifest.args)
      return launcher({ runId, binary: target.command, cwd, env: prepared.env, childArguments })
    },
    async configureSession({ client, session, config, signal }) {
      const hasConfigModel = !!readSessionOptions(session).model
      const desiredModel = config?.model
      const availableModels = session?.models?.availableModels
      if (desiredModel && !hasConfigModel && Array.isArray(availableModels)) {
        const matched = availableModels.some(item => (item?.modelId ?? item?.id ?? item) === desiredModel)
        if (!matched) throw new Error('所选模型已不可用，请刷新 ACP 选项。')
        if (session?.models?.currentModelId !== desiredModel) {
          await client.request('session/set_model', { sessionId: session.sessionId, modelId: desiredModel }, undefined, signal)
        }
        return applySessionOptions(client, session, { ...config, model: '' }, signal)
      }
      return applySessionOptions(client, session, config, signal)
    },
  }
  if (manifest.authMethodId) {
    adapter.authenticate = ({ client, signal }) => client.request('authenticate', { methodId: manifest.authMethodId }, 300_000, signal)
  }
  return adapter
}

/** 已保存清单 → 适配器列表（逐项校验；无效项直接拒绝，不静默丢弃）。 */
export function createCliAcpAdapters(list, deps) {
  if (!Array.isArray(list)) throw new Error('外部 ACP 列表无效。')
  return list.map(item => createCliAcpAdapter(item, deps))
}
