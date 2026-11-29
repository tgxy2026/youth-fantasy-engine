// 标准外部 ACP CLI 适配器 + 运行时注册表（3.8.0 · M3）隔离单测。
//
// 覆盖：清单校验（标识 / 绝对路径 / 参数 / 环境变量）、探测（真实 --version）、
//       Job 启动器参数拼接、注入启动器、清单持久化后的注册表重建、
//       选中 / 切换 / 删除保护与内置适配器共存。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createAcpRuntime } from '../scripts/agent-host/acp-runtime.mjs'
import {
  cliChildArguments, createCliAcpAdapter, normalizeCliManifest, probeCliManifest,
} from '../scripts/agent-host/cli-adapter.mjs'

let pass = 0, fail = 0
function ok(name: string, cond: boolean, extra = '') {
  if (cond) { pass++; console.log(`PASS ${name}`) }
  else { fail++; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}
function throws(fn: () => unknown, includes: string): boolean {
  try { fn() } catch (error) { return String((error as Error).message).includes(includes) }
  return false
}

const node = process.execPath
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yfe-cli-adapter-'))
const manifest = { id: 'fake-cli', name: 'Fake ACP', command: node, args: ['--acp'], diagnosticArgs: ['--version'] }

async function main() {
  // ① 清单校验
  {
    const normalized = normalizeCliManifest(manifest)
    ok('规范化保留 id / 名称 / 绝对命令', normalized.id === 'fake-cli' && normalized.name === 'Fake ACP' && path.isAbsolute(normalized.command))
    ok('内置标识不能被外部清单占用', throws(() => normalizeCliManifest({ ...manifest, id: 'antigravity' }), '标识无效'))
    ok('非法标识被拒绝', throws(() => normalizeCliManifest({ ...manifest, id: 'Fake_CLI' }), '标识无效'))
    ok('相对路径被拒绝', throws(() => normalizeCliManifest({ ...manifest, command: 'node.exe' }), '完整路径'))
    ok('参数必须是字符串数组', throws(() => normalizeCliManifest({ ...manifest, args: [1] }), '启动参数无效'))
    ok('环境变量名必须合法', throws(() => normalizeCliManifest({ ...manifest, env: { 'BAD-KEY': 'x' } }), '环境变量名无效'))
    ok('命令行按需加引号', cliChildArguments(['--acp', '--name', 'a b']) === '--acp --name "a b"', cliChildArguments(['--acp', '--name', 'a b']))
  }

  // ② 探测（真实进程）
  {
    const probe = await probeCliManifest(manifest)
    ok('探测存在的可执行文件并读到版本', probe.ok === true && !!probe.version && /v\d+\./.test(probe.version ?? ''), JSON.stringify(probe))
    const missing = await probeCliManifest({ ...manifest, command: path.join(root, 'no-such.exe') })
    ok('探测缺失文件如实失败', missing.ok === false && (missing.error ?? '').includes('找不到'), JSON.stringify(missing))
    const bad = await probeCliManifest({ ...manifest, id: 'Bad' })
    ok('探测先校验清单', bad.ok === false && (bad.error ?? '').includes('标识无效'), JSON.stringify(bad))
  }

  // ③ 适配器装配（注入启动器，验证参数与生命周期接线）
  {
    let captured: { binary?: string; childArguments?: string; runId?: string; env?: Record<string, string> } = {}
    const adapter = createCliAcpAdapter(manifest, {
      launcher: (args: { binary?: string; childArguments?: string; runId?: string; env?: Record<string, string> }) => {
        captured = args
        return { input: { write() {} }, output: {}, exited: Promise.resolve(0), stop: async () => {} }
      },
      verifyRun: async () => {},
    })
    ok('外部适配器标记 kind=cli 且默认不要求先登录', adapter.kind === 'cli' && adapter.requiresConnection === false)
    const prepared = await adapter.prepareLaunch({ cwd: root })
    ok('prepareLaunch 返回真实命令与环境', prepared.binary === path.resolve(node), JSON.stringify(prepared.binary))
    adapter.launch({ runId: 'run-1', cwd: root, prepared })
    ok('启动器拿到命令 / 参数 / runId', captured.binary === path.resolve(node) && captured.childArguments === '--acp' && captured.runId === 'run-1', JSON.stringify(captured))
    const authAdapter = createCliAcpAdapter({ ...manifest, authMethodId: 'oauth' })
    ok('带登录方式时才要求先连接并提供 authenticate', authAdapter.requiresConnection === true && typeof authAdapter.authenticate === 'function')
    const missingAdapter = createCliAcpAdapter({ ...manifest, command: path.join(root, 'gone.exe') })
    let missingError = ''
    try { await missingAdapter.prepareLaunch({ cwd: root }) } catch (error) { missingError = (error as Error).message }
    ok('连接前确认可执行文件存在', missingError.includes('找不到'))
  }

  // ④ 运行时注册表：内置 + 外部清单共存、持久化、切换 / 删除保护
  {
    const dataRoot = path.join(root, 'runtime')
    const builtin = { id: 'antigravity', name: 'Antigravity', launch: async () => ({}) }
    const runtime = createAcpRuntime({ root: dataRoot, adapters: [builtin] })
    let status = await runtime.status()
    ok('初始只有内置适配器', status.adapters.length === 1 && status.adapters[0].componentVersion === null && status.adapters[0].kind === 'builtin', JSON.stringify(status.adapters))
    ok('内置适配器仍可选中', status.selected === 'antigravity')

    const probe = await runtime.probeAdapter(manifest)
    ok('运行时探测委托清单校验', probe.ok === true && !!probe.version, JSON.stringify(probe))

    await runtime.saveAdapter(manifest)
    status = await runtime.status()
    const cli = status.adapters.find(adapter => adapter.id === 'fake-cli')
    ok('保存后外部适配器出现在列表并带路径', !!cli && cli.kind === 'cli' && cli.command === path.resolve(node) && cli.available === true, JSON.stringify(cli))
    ok('外部清单持久化到 settings.json', JSON.parse(fs.readFileSync(path.join(dataRoot, 'settings.json'), 'utf8')).adapters[0].id === 'fake-cli')

    ok('外部标识不能与内置重复', await runtime.saveAdapter({ ...manifest, id: 'antigravity' }).then(() => false, error => String(error.message).includes('标识无效')))

    const commitSelect = await runtime.prepareSelection('fake-cli')
    await commitSelect()
    status = await runtime.status()
    ok('可切换到外部适配器', status.selected === 'fake-cli' && status.config?.binary === path.resolve(node), JSON.stringify({ selected: status.selected, binary: status.config?.binary }))

    let removeSelected = ''
    try { await runtime.removeAdapter('fake-cli') } catch (error) { removeSelected = (error as Error).message }
    ok('不允许删除当前选中的条目', removeSelected.includes('先切换'), removeSelected)

    const commitBack = await runtime.prepareSelection('antigravity')
    await commitBack()
    await runtime.removeAdapter('fake-cli')
    status = await runtime.status()
    ok('切走后可删除外部条目', status.adapters.length === 1 && status.selected === 'antigravity', JSON.stringify(status.adapters))

    let removeMissing = ''
    try { await runtime.removeAdapter('fake-cli') } catch (error) { removeMissing = (error as Error).message }
    ok('删除不存在的条目会拒绝', removeMissing.includes('没有找到'), removeMissing)

    // 损坏清单必须在读取设置时拒绝，而不是静默隐藏。
    await runtime.saveAdapter(manifest)
    const file = path.join(dataRoot, 'settings.json')
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'))
    saved.adapters[0].command = 'relative.exe'
    fs.writeFileSync(file, JSON.stringify(saved))
    const broken = createAcpRuntime({ root: dataRoot, adapters: [builtin] })
    let brokenError = ''
    try { await broken.status() } catch (error) { brokenError = (error as Error).message }
    ok('损坏的外部清单拒绝启动状态读取', brokenError.includes('外部适配器配置无法核对'), brokenError)
  }

  // ⑤ 两类适配器无缝切换：内置 + 真实 spoke ACP 的外部 CLI 进程跑通 connect / generate
  {
    const { spawn } = await import('node:child_process')
    const script = path.join(root, 'fake-acp.cjs')
    fs.writeFileSync(script, [
      "const readline = require('node:readline')",
      "const send = message => process.stdout.write(JSON.stringify(message) + '\\n')",
      "readline.createInterface({ input: process.stdin }).on('line', line => {",
      '  let msg',
      '  try { msg = JSON.parse(line) } catch { return }',
      "  if (msg.method === 'initialize') return send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentInfo: { name: 'fake' }, agentCapabilities: {} } })",
      "  if (msg.method === 'session/new') return send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'sess-1' } })",
      "  if (msg.method === 'session/prompt') {",
      "    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: msg.params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '你好' } } } })",
      "    return send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } })",
      '  }',
      "  if (msg.id !== undefined) send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'nope' } })",
      '})',
    ].join('\n'))
    const launcher = ({ binary, childArguments }: { binary: string; childArguments: string }) => {
      const args = childArguments ? [childArguments.replace(/^"|"$/g, '')] : []
      const child = spawn(binary, args, { stdio: ['pipe', 'pipe', 'pipe'] })
      const exited = new Promise(resolve => child.once('close', resolve))
      return {
        input: child.stdin,
        output: child.stdout,
        exited,
        stop: async () => { child.kill(); await exited },
      }
    }
    const cliRoot = path.join(root, 'runtime-e2e')
    const runtime = createAcpRuntime({ root: cliRoot, adapters: [{ id: 'antigravity', name: 'Antigravity', launch: async () => ({}) }], adapterDeps: { launcher, verifyRun: async () => {} } })
    await runtime.saveAdapter({ ...manifest, id: 'fake-e2e', name: 'Fake E2E', command: path.resolve(node), args: [script] })
    const commit = await runtime.prepareSelection('fake-e2e')
    await commit()
    const service = { acquire: () => 'lease', release: () => true, blockAcpRuntime: () => {} }
    await runtime.connect({ service, owner: 'test', id: 'op-connect' }, false)
    const generation = (await runtime.status()).generation
    const text = await runtime.generate({ service, owner: 'test', id: 'op-gen', text: '你好', expectedGeneration: generation })
    ok('外部 CLI 与内置适配器切换后可连接并生成', text === '你好', text)
    const switched = await runtime.status()
    ok('连接后仍指向外部适配器', switched.selected === 'fake-e2e' && switched.live === true, JSON.stringify({ selected: switched.selected, live: switched.live }))
    await runtime.stop()
  }

  // ⑥ 长任务会话复用键：只给多段发送的任务，且每次运行独立
  {
    const { longTaskReuseKey } = await import('../src/lib/agentHost/acpRegistry')
    const first = longTaskReuseKey('chapter-rewrite')
    const second = longTaskReuseKey('chapter-rewrite')
    ok('长任务生成复用键且每次运行唯一', typeof first === 'string' && first.startsWith('chapter-rewrite:') && first !== second, `${first} / ${second}`)
    ok('一次性任务不复用会话', longTaskReuseKey('summary') === undefined && longTaskReuseKey('continuation') === undefined)
    const app = fs.readFileSync('src/App.tsx', 'utf8')
    const creative = fs.readFileSync('src/components/creative/useCreativeWritingModel.ts', 'utf8')
    const modals = fs.readFileSync('src/components/editor/EditorModals.tsx', 'utf8')
    const jiewenji = fs.readFileSync('src/components/jiewenji/useJieWenJiModel.ts', 'utf8')
    const bookbreak = fs.readFileSync('src/components/bookbreak/BookBreakPanel.tsx', 'utf8')
    const regen = fs.readFileSync('src/components/editor/regenAcp.ts', 'utf8')
    ok('全部五类长任务调用方均接入复用键',
      app.includes('longTaskReuseKey(task)')
      && creative.includes('longTaskReuseKey(task)')
      && modals.includes("longTaskReuseKey('proofread')")
      && jiewenji.includes("longTaskReuseKey('proofread')")
      && bookbreak.includes("longTaskReuseKey('bookbreak')")
      && regen.includes("longTaskReuseKey('batch-summary')"))
  }

  // ⑦ 冲突内置 ID 写入前被拒绝，不污染 settings.json
  {
    const collideRoot = path.join(root, 'runtime-collide')
    const customRuntime = createAcpRuntime({
      root: collideRoot,
      adapters: [{ id: 'custom-builtin', name: 'Builtin', launch: async () => ({}) }],
    })
    const rejected = await customRuntime.saveAdapter({ ...manifest, id: 'custom-builtin' })
      .then(() => false, error => String(error.message).includes('重复'))
    const intact = await customRuntime.status()
    ok('保存与任意内置标识冲突的外部 CLI 时写前拒绝且不损坏配置', rejected && intact.selected === 'custom-builtin')
  }

  console.log(`\nCLI ACP: ${pass} passed, ${fail} failed`)
  if (fail > 0) process.exit(1)
}

main().catch(error => { console.error(error); process.exit(1) })
