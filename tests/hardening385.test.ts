// 3.8.4 · P0 止血修复与核心性能强化回归集：
//   1. WebDAV 传输透传 secretRef（凭证仓迁移后不丢 Basic 鉴权）
//   2. listOpenAIModels / listAnthropicModels / listGeminiModels 透传 secretRef 到流式代理（不报 401）
//   3. desktopStreamFetch 对 HTTP 204 空响应体安全返回 null body（不抛 TypeError）
//   4. capabilityConfigFingerprint 按完整协议区分 openai-chat / anthropic / gemini / openai-responses
//   5. acp-client 多轮长会话累计超过 8 MiB 不断线（单轮上限依然守住）
//   6. acp-runtime warm() 无参调用不因缺少 signal 抛 TypeError
//   7. wcpWorkspace archive 期间抑制 fs.watch 自激推送，新增真实外部文件仍正常推送
//   8. computeBridge Worker 单次异常可自动重建恢复，不再永久死锁主线程
//   9. semantic/store 向量 LRU 缓存命中与写后失效
//  10. projectUploader 有界并发分片上传与致命失败早停
//  11. core.mjs /api/agent/call（stdio）与 /mcp 共用审计时间线且不双记
//  12. cli-adapter configureSession 覆盖 configOptions 与 session/set_model 回退
//  13. ReaderModal toParagraphs 单换行长文自动分段，空行文本保留段内换行
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { gunzipSync } from 'node:zlib'
import { createRequire } from 'node:module'
import { startVisibleInterval } from '../src/lib/app/visibleInterval'
// @ts-expect-error 纯 ESM 服务端工具模块无 .d.ts 声明
import { sendJSON } from '../server/lib/http.mjs'
import { createWebdavTransport } from '../src/lib/sync/webdavTransport'
import { listOpenAIModels } from '../src/lib/aiCore/transport'
import { listAnthropicModels } from '../src/lib/aiCore/protocols/anthropic'
import { listGeminiModels } from '../src/lib/aiCore/protocols/gemini'
import { desktopStreamFetch } from '../src/lib/app/desktopNetStream'
import { capabilityConfigFingerprint } from '../src/lib/ai/capabilityProfile'
import { createAcpClient } from '../scripts/agent-host/acp-client.mjs'
import { createAcpRuntime } from '../scripts/agent-host/acp-runtime.mjs'
import { createCliAcpAdapter } from '../scripts/agent-host/cli-adapter.mjs'
import { createAgentHost } from '../scripts/agent-host/core.mjs'
import { runComputeTask } from '../src/lib/workers/computeBridge'
import {
  loadVectors, makeVecRow, putVectors, removeByRef, clearProjectVectors, setVecBackend,
  type VecBackend, type VecRow,
} from '../src/lib/semantic/store'
import { uploadSnapshot } from '../src/lib/sync/projectUploader'
import { toParagraphs } from '../src/components/reader/ReaderModal'
import { upsertByKey, type StoreOps } from '../src/lib/storage/storeOps'
import { collectSidecarForExport, currentSidecarApi, registerSidecarApi } from '../src/lib/storage/sidecar'
import { AIHttpError } from '../src/lib/aiCore/transport'
import { geminiDriver } from '../src/lib/aiCore/protocols/gemini'
import { responsesDriver } from '../src/lib/aiCore/protocols/openaiResponses'
import { planWcpWorkspace } from '../src/lib/wcp/wcpWorkspaceBuilder'
import { getAllProjectCards, getAllProjectTableRows, getChapterSummariesFor, saveTableRows, setCurrentProject, setStoreOps } from '../src/lib/db'
import { ops as currentDbOps } from '../src/lib/db/core'
import { emitDbChange, onDbChange } from '../src/lib/db/changeBus'
import { acquireSharedSearchEngine, invalidateSharedSearchEngine } from '../src/lib/search/search'
import { createHash } from 'node:crypto'

const nodeRequire = createRequire(import.meta.url)
const { registerWcpWorkspaceIpc } = nodeRequire(path.join(process.cwd(), 'electron/wcpWorkspace.cjs')) as {
  registerWcpWorkspaceIpc: (deps: {
    ipcMain: { handle(ch: string, fn: (...args: unknown[]) => unknown): void }
    dialog: { showOpenDialog(): Promise<{ canceled: boolean; filePaths: string[] }> }
    shell: { openPath(): Promise<string> }
    getDataFile(): string
    ownsCurrentData(): boolean
    installDirsOf(): string[]
  }) => void
}
const { createV3Store } = nodeRequire(path.join(process.cwd(), 'shared/v3Store.cjs')) as {
  createV3Store: (opts: { dir: string; schema: unknown }) => {
    writeAllShards: (data: unknown) => Promise<{ ok: boolean }>
    appendOps: (ops: Array<{ t: 'put' | 'del'; s: string; k: string; v?: unknown }>) => Promise<{ ok: boolean }>
    assemble: () => { data: { stores: Record<string, Array<{ id: string; title?: string }>> } | null }
    close: () => void
  }
}
const V3_SCHEMA = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'shared/storeSchema.json'), 'utf8'))

let pass = 0, fail = 0
function ok(name: string, cond: boolean, extra = '') {
  if (cond) { pass++; console.log(`PASS ${name}`) }
  else { fail++; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}

async function run() {
  // 1. WebDAV secretRef 透传
  {
    const prevWin = Object.getOwnPropertyDescriptor(globalThis, 'window')
    const captured: Array<{ url: string; opts: Record<string, unknown> }> = []
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        electronStore: {
          webdav: async (url: string, opts: Record<string, unknown>) => {
            captured.push({ url, opts })
            return { ok: true, status: 404, text: '' }
          },
        },
      },
    })
    try {
      const tr = createWebdavTransport({
        baseUrl: 'https://dav.example.com/root',
        remotePath: 'novel.yfe',
        username: 'author',
        password: '',
        secretRef: 'vault:sync:webdav',
        trustSelfSigned: false,
      })
      const r = await tr.pull()
      ok('WebDAV read 成功返回空库 404', r.status === 200 && r.enc === null)
      ok('WebDAV callPath 透传 secretRef', captured.length === 1 && captured[0].opts.secretRef === 'vault:sync:webdav', JSON.stringify(captured[0]))
    } finally {
      if (prevWin) Object.defineProperty(globalThis, 'window', prevWin)
      else delete (globalThis as { window?: unknown }).window
    }
  }

  // 2 & 3. listModels 全部接入 vaultRequest + desktopStreamFetch 处理 204 空响应体
  {
    const prevWin = Object.getOwnPropertyDescriptor(globalThis, 'window')
    const streamCalls: Array<{ url: string; secretRef?: string; auth?: string }> = []
    let eventCb: ((e: { id: string; type: 'chunk' | 'end' | 'error'; chunk?: Uint8Array; error?: string }) => void) | null = null
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        electronAgentHost: {
          modeAcquire: async () => ({ ok: true, leaseId: 'lease-hardening-1' }),
          modeRelease: async () => ({ ok: true }),
        },
        electronNet: {
          streamStart: async (opts: { id: string; url: string; secretRef?: string; auth?: string }) => {
            streamCalls.push({ url: opts.url, secretRef: opts.secretRef, auth: opts.auth })
            if (opts.url.endsWith('/empty204')) {
              return { ok: true, status: 204, statusText: 'No Content', headers: {} }
            }
            const payload = opts.url.includes('generativelanguage')
              ? JSON.stringify({ models: [{ name: 'models/gemini-2.5-flash', supportedGenerationMethods: ['generateContent'] }] })
              : JSON.stringify({ data: [{ id: 'model-a' }] })
            queueMicrotask(() => {
              eventCb?.({ id: opts.id, type: 'chunk', chunk: new TextEncoder().encode(payload) })
              eventCb?.({ id: opts.id, type: 'end' })
            })
            return { ok: true, status: 200, statusText: 'OK', headers: { 'content-type': 'application/json' } }
          },
          streamCancel: async () => undefined,
          onStreamEvent: (cb: (e: { id: string; type: 'chunk' | 'end' | 'error'; chunk?: Uint8Array; error?: string }) => void) => { eventCb = cb; return () => { eventCb = null } },
        },
      },
    })
    try {
      const mOpen = await listOpenAIModels({ baseUrl: 'https://api.example.com/v1', apiKey: '', secretRef: 'vault:ai:openai' })
      const mAnth = await listAnthropicModels({ baseUrl: 'https://api.anthropic.com', apiKey: '', secretRef: 'vault:ai:anth' })
      const mGem = await listGeminiModels({ baseUrl: 'https://generativelanguage.googleapis.com', apiKey: '', secretRef: 'vault:ai:gem' })
      ok('OpenAI listModels 走 SecretVault', mOpen[0] === 'model-a' && streamCalls[0]?.secretRef === 'vault:ai:openai' && streamCalls[0]?.auth === 'bearer')
      ok('Anthropic listModels 走 SecretVault', mAnth[0] === 'model-a' && streamCalls[1]?.secretRef === 'vault:ai:anth' && streamCalls[1]?.auth === 'x-api-key')
      ok('Gemini listModels 走 SecretVault', mGem[0] === 'gemini-2.5-flash' && streamCalls[2]?.secretRef === 'vault:ai:gem' && streamCalls[2]?.auth === 'x-goog-api-key')

      const res204 = await desktopStreamFetch('https://api.example.com/empty204', {}, { secretRef: 'vault:ai:openai' })
      ok('desktopStreamFetch 204 返回 null body 不抛 TypeError', res204.status === 204 && res204.body === null)
    } finally {
      if (prevWin) Object.defineProperty(globalThis, 'window', prevWin)
      else delete (globalThis as { window?: unknown }).window
    }
  }

  // 4. capabilityConfigFingerprint 协议隔离
  {
    const fOpenai = capabilityConfigFingerprint({ type: 'openai', protocol: 'openai-chat' })
    const fResp = capabilityConfigFingerprint({ type: 'openai', protocol: 'openai-responses' })
    const fAnth = capabilityConfigFingerprint({ type: 'openai', protocol: 'anthropic' })
    const fGem = capabilityConfigFingerprint({ type: 'openai', protocol: 'gemini' })
    ok('capabilityConfigFingerprint 区分四种非 Ollama 协议', new Set([fOpenai, fResp, fAnth, fGem]).size === 4)
  }

  // 5. acp-client 多轮长会话累计超过 8 MiB 不断线
  {
    const input = new PassThrough()
    const output = new PassThrough()
    const exited = new Promise<void>(() => {})
    input.on('data', (raw: Buffer) => {
      for (const line of raw.toString('utf8').split('\n')) {
        if (!line.trim()) continue
        const msg = JSON.parse(line) as { id?: number; method?: string; params?: { sessionId?: string } }
        if (msg.method === 'session/prompt' && msg.id != null) {
          const text = '字'.repeat(160_000) // ~480 KB UTF-8 (< 512 KB per turn)
          output.write(JSON.stringify({
            jsonrpc: '2.0',
            method: 'session/update',
            params: { sessionId: msg.params?.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } },
          }) + '\n')
          output.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } }) + '\n')
        }
      }
    })
    const client = createAcpClient({ input, output, exited, clientVersion: '3.8.5' })
    let multiOk = true
    for (let i = 0; i < 20; i++) {
      const reply = await client.prompt({ sessionId: `s-${i}`, text: 'hello' })
      if (!reply || reply.length !== 160_000) { multiOk = false; break }
    }
    ok('acp-client 连续 20 轮累计超 9.6 MiB 输出不误杀', multiOk && !client.isFailed())
  }

  // 6. acp-runtime warm() 无 signal 不崩溃
  {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yfe-acp-warm-'))
    try {
      const out = new PassThrough()
      const inp = new PassThrough()
      inp.on('data', (raw: Buffer) => {
        for (const line of raw.toString('utf8').split('\n')) {
          if (!line.trim()) continue
          const msg = JSON.parse(line) as { id?: number; method?: string }
          if (msg.method === 'initialize' && msg.id != null) {
            out.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } }) + '\n')
          }
        }
      })
      const runtime = createAcpRuntime({
        root,
        adapters: [{
          id: 'antigravity',
          name: 'Antigravity',
          launch: async () => ({
            input: inp,
            output: out,
            exited: new Promise<void>(() => {}),
            stop: async () => undefined,
          }),
        }],
      })
      await runtime.warm()
      ok('acp-runtime warm() 传入 undefined signal 不崩溃', true)
      await runtime.stop()
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  }

  // 7. wcpWorkspace archive 抑制 inbox fs.watch 误弹窗
  {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yfe-wcp-watch-'))
    try {
      const handlers = new Map<string, (...args: unknown[]) => Promise<unknown>>()
      const events: Array<Record<string, unknown>> = []
      const sender = {
        isDestroyed: () => false,
        send: (_ch: string, payload: Record<string, unknown>) => events.push(payload),
      }
      registerWcpWorkspaceIpc({
        ipcMain: { handle: (ch, fn) => { handlers.set(ch, fn as (...args: unknown[]) => Promise<unknown>) } },
        dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
        shell: { openPath: async () => '' },
        getDataFile: () => path.join(root, 'data.json'),
        ownsCurrentData: () => true,
        installDirsOf: () => [],
      })
      const wsRoot = path.join(root, 'wcp-workspaces')
      const folder = 'demo-book'
      const inbox = path.join(wsRoot, folder, 'inbox')
      fs.mkdirSync(inbox, { recursive: true })
      const replyName = 'turn-1.yfe-reply.json'
      fs.writeFileSync(path.join(inbox, replyName), JSON.stringify({ schemaVersion: 1 }), 'utf8')
      await handlers.get('wcpWorkspace:watchInbox')!({ sender }, { root: wsRoot, folder })
      await handlers.get('wcpWorkspace:archive')!({}, { root: wsRoot, folder, jsonName: replyName, source: 'inbox' })
      await new Promise(resolve => setTimeout(resolve, 400))
      ok('wcpWorkspace 归档移动文件时不误发 inbox 新产物弹窗', events.length === 0, JSON.stringify(events))
      await handlers.get('wcpWorkspace:unwatchInbox')!({}, {})
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  }

  // 8. computeBridge Worker 异常后自动重建恢复
  {
    const prevWorker = Object.getOwnPropertyDescriptor(globalThis, 'Worker')
    let spawned = 0
    let terminated = 0
    class MockWorker {
      private listeners = new Map<string, Array<(ev: unknown) => void>>()
      id = ++spawned
      addEventListener(type: string, fn: (ev: unknown) => void) {
        const list = this.listeners.get(type) ?? []
        list.push(fn)
        this.listeners.set(type, list)
      }
      postMessage(msg: { id: number }) {
        queueMicrotask(() => {
          if (this.id === 1) {
            for (const fn of this.listeners.get('error') ?? []) fn({})
          } else {
            for (const fn of this.listeners.get('message') ?? []) fn({ data: { id: msg.id, ok: true, result: [{ idx: 0, score: 0.9 }] } })
          }
        })
      }
      terminate() { terminated++ }
    }
    Object.defineProperty(globalThis, 'Worker', { configurable: true, value: MockWorker })
    try {
      const r1 = await runComputeTask('semantic:scoreVectors', { queryVec: [1, 0], items: [{ idx: 0, vec: new Float32Array([1, 0]).buffer }], minScore: 0.1 })
      const r2 = await runComputeTask('semantic:scoreVectors', { queryVec: [1, 0], items: [{ idx: 0, vec: new Float32Array([1, 0]).buffer }], minScore: 0.1 })
      ok('computeBridge 首次 Worker 崩溃后自动终止并重建恢复', spawned === 2 && terminated === 1 && r1.length === 1 && r2[0]?.score === 0.9, JSON.stringify({ spawned, terminated, r1, r2 }))
    } finally {
      if (prevWorker) Object.defineProperty(globalThis, 'Worker', prevWorker)
      else delete (globalThis as { Worker?: unknown }).Worker
    }
  }

  // 9. semantic/store LRU 缓存命中与写后失效
  {
    let loads = 0
    const rows = new Map<string, VecRow[]>()
    const be: VecBackend = {
      async load(pid) { loads++; return [...(rows.get(pid) ?? [])] },
      async bulkPut(next) {
        for (const r of next) {
          const cur = (rows.get(r.projectId) ?? []).filter(x => x.id !== r.id)
          cur.push(r)
          rows.set(r.projectId, cur)
        }
      },
      async delByRef(pid, refId) { rows.set(pid, (rows.get(pid) ?? []).filter(x => x.refId !== refId)) },
      async clearProject(pid) { rows.delete(pid) },
      async stats() { return null },
      async index() { return { hashes: new Map(), refs: new Set() } },
    }
    setVecBackend(be)
    try {
      const v1 = makeVecRow({
        projectId: 'cache-p1', kind: 'chapter', refId: 'ch-1', chunkIdx: 0,
        text: 'hello', title: 'ch1', hash: 'h1', vec: new Float32Array([1, 0]).buffer,
        dim: 2, model: 'm1', secret: false,
      })
      await putVectors([v1])
      await loadVectors('cache-p1')
      await loadVectors('cache-p1')
      const cachedOnce = loads === 1
      await putVectors([{ ...v1, id: `${v1.id}-b`, refId: 'ch-2', chunkIdx: 1 }])
      await loadVectors('cache-p1')
      const invalidatedOnPut = loads === 2
      await removeByRef('cache-p1', 'ch-2')
      await loadVectors('cache-p1')
      const invalidatedOnDel = loads === 3
      await clearProjectVectors('cache-p1')
      await loadVectors('cache-p1')
      const invalidatedOnClear = loads === 4 && (await loadVectors('cache-p1')).length === 0
      ok('semantic/store 命中项目缓存并在写入/删引用/清空后精确失效', cachedOnce && invalidatedOnPut && invalidatedOnDel && invalidatedOnClear, JSON.stringify({ loads }))
    } finally {
      setVecBackend(null)
    }
  }

  // 10. projectUploader 有界并发与致命早停
  {
    let inflight = 0
    let maxInflight = 0
    const payloadHash = (s: string) => createHash('sha256').update(s).digest('hex')
    const objects = Array.from({ length: 6 }, (_, i) => {
      const payload = `obj-${i}`
      return { kind: 'chapters' as const, hash: payloadHash(payload), bytes: Buffer.byteLength(payload), payload }
    })
    const built = {
      manifest: {
        protocol: 1 as const, createdAt: 1, project: { name: 'book', genre: 'fantasy' }, counts: {}, tombstones: [],
        objects: objects.map(o => ({ kind: o.kind, hash: o.hash, bytes: o.bytes, records: 1 })), assets: [],
      },
      objects,
      assets: [],
    }
    const r = await uploadSnapshot({
      cloudProjectId: 'c1', built, baseRevision: 0, opId: 'op-conc',
      transport: {
        async putObject() {
          inflight++
          maxInflight = Math.max(maxInflight, inflight)
          await new Promise(resolve => setTimeout(resolve, 25))
          inflight--
          return { ok: true }
        },
        async commit() { return { ok: true, status: 200, revision: 1, snapshotId: 'snap-1' } as never },
      },
    })
    let failPuts = 0
    const rStop = await uploadSnapshot({
      cloudProjectId: 'c1', built, baseRevision: 0, opId: 'op-stop', retries: 0,
      transport: {
        async putObject() {
          failPuts++
          return { ok: false, code: 'FORBIDDEN' }
        },
        async commit() { throw new Error('must not commit') },
      },
    })
    ok('projectUploader 多对象按有界并发（>1 路）提交且致命失败早停',
      r.ok && maxInflight > 1 && maxInflight <= 4 && !rStop.ok && rStop.status === 'error' && failPuts < objects.length,
      JSON.stringify({ r, maxInflight, rStop, failPuts }))
  }

  // 11. core.mjs /api/agent/call（stdio）写入 MCP 审计时间线（与 /mcp 不重复记）
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yfe-core-audit-'))
    const host = createAgentHost({
      configFile: path.join(dir, 'agent-host.json'),
      callPage: async (payload: unknown) => {
        const call = (payload as { call?: { tool?: string } })?.call
        return {
          ok: true,
          value: { tool: call?.tool ?? '', snapshotId: 'snap-std-1', wordCount: 500, previousWordCount: 400 },
        }
      },
    })
    try {
      const listenPort = await host.start()
      host.setConfig({ enabled: true, scope: { projects: [{ projectId: 'p1', actions: ['chapter:write'] }] } })
      const token = host.getToken()
      const rStd = await fetch(`http://127.0.0.1:${listenPort}/api/agent/call`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ call: { sessionId: 'stdio-sess', requestId: 'stdio_req_1234', tool: 'yfe_append_chapter', args: { projectId: 'p1', chapterId: 'c1', text: 'abc' } } }),
      })
      const recentAfterStdio = host.mcpInfo().recent
      const rMcp = await fetch(`http://127.0.0.1:${listenPort}/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          jsonrpc: '2.0', id: 1, method: 'tools/call',
          params: { name: 'yfe_list_projects', arguments: {} },
        }),
      })
      const recentAfterMcp = host.mcpInfo().recent
      ok('core.mjs stdio /api/agent/call 接入审计时间线且 /mcp 不双记',
        rStd.status === 200 && rMcp.status === 200 && recentAfterStdio.length === 1 && recentAfterStdio[0].protocol === 'stdio' && recentAfterStdio[0].snapshotId === 'snap-std-1' && recentAfterMcp.length === 2 && recentAfterMcp[0].protocol === 'mcp',
        JSON.stringify({ len1: recentAfterStdio.length, p1: recentAfterStdio[0]?.protocol, len2: recentAfterMcp.length, p2: recentAfterMcp[0]?.protocol }))
    } finally {
      await host.stop()
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }

  // 12. cli-adapter configureSession 覆盖 configOptions 与 session/set_model
  {
    const adapter = createCliAcpAdapter({ id: 'cli-test', name: 'CLI Test', command: process.execPath })
    const sent: Array<{ method: string; params: Record<string, unknown> }> = []
    await adapter.configureSession?.({
      client: {
        async request(method: string, params: Record<string, unknown>) {
          sent.push({ method, params })
          if (method === 'session/set_config_option') {
            return {
              sessionId: 's1',
              configOptions: [{ id: 'model', category: 'model', currentValue: 'm2', options: [{ value: 'm1', name: 'M1' }, { value: 'm2', name: 'M2' }] }],
            }
          }
          return {}
        },
      },
      session: {
        sessionId: 's1',
        configOptions: [{ id: 'model', category: 'model', currentValue: 'm1', options: [{ value: 'm1', name: 'M1' }, { value: 'm2', name: 'M2' }] }],
      },
      config: { model: 'm2' },
    })
    await adapter.configureSession?.({
      client: {
        async request(method: string, params: Record<string, unknown>) {
          sent.push({ method, params })
          return {}
        },
      },
      session: {
        sessionId: 's2',
        models: { availableModels: [{ modelId: 'deepseek-r1' }] },
      },
      config: { model: 'deepseek-r1' },
    })
    ok('cli-adapter configureSession 同时支持 configOptions 与 session/set_model 回退',
      sent.some(x => x.method === 'session/set_config_option' && x.params.value === 'm2') &&
      sent.some(x => x.method === 'session/set_model' && x.params.modelId === 'deepseek-r1'),
      JSON.stringify(sent))
  }

  // 13. ReaderModal toParagraphs 单换行与空行分段
  {
    const single = toParagraphs('第一段。\n第二段。\r\n第三段。')
    const double = toParagraphs('第一段第一行\n第一段第二行\n\n第二段。')
    ok('ReaderModal toParagraphs 单换行分段且保留空行文本段内换行',
      single.length === 3 && double.length === 2 && double[0].includes('\n'),
      JSON.stringify({ single, double }))
  }

  // 14. upsertByKey O(N+M) 主键合并与跳过空主键
  {
    const base = [{ id: '1', v: 'a' }, { id: '2', v: 'b' }]
    const next = upsertByKey(base, [{ id: '2', v: 'b2' }, { id: '3', v: 'c' }, { id: '', v: 'bad' }], r => r.id)
    ok('upsertByKey 原地替换并追加、跳过空主键且不改原数组',
      base[1].v === 'b' && next.length === 3 && next[1].v === 'b2' && next[2].id === '3',
      JSON.stringify({ base, next }))
  }

  // 15. collectSidecarForExport 并发逐条容错与顺序保留
  {
    const prevApi = currentSidecarApi()
    registerSidecarApi({
      async listIds() { return ['ok-1', 'bad-2', 'ok-3'] },
      async read(_s, id) {
        await new Promise(r => setTimeout(r, id === 'ok-1' ? 20 : 5))
        if (id === 'bad-2') throw new Error('corrupt')
        return { id }
      },
      async write() { return true },
      async remove() { return true },
    })
    const emptyOps: StoreOps = {
      async getAll() { return [] },
      async get() { return undefined },
      async put() {},
      async del() {},
      async getAllByIndex() { return [] },
      async bulkPut() {},
      async bulkDel() {},
    }
    try {
      const res = await collectSidecarForExport(emptyOps, { backupPayloads: { layout: 'per-id', keyField: 'id' } })
      const ids = (res.data.backupPayloads as Array<{ id: string }>).map(x => x.id)
      ok('collectSidecarForExport 有界并发读取并保留有效序与单条坏损记录',
        !res.complete && res.issues.length === 1 && res.issues[0].id === 'bad-2' && ids.join(',') === 'ok-1,ok-3',
        JSON.stringify({ res }))
    } finally {
      registerSidecarApi(prevApi)
    }
  }

  // 16. geminiDriver / openaiResponsesDriver 401/403 抛出 AIHttpError
  {
    const prevFetch = globalThis.fetch
    globalThis.fetch = (async () => new Response('unauthorized', { status: 401 })) as typeof fetch
    try {
      let gErr: unknown = null
      let rErr: unknown = null
      try {
        await geminiDriver.chat({ id: 'g', name: 'G', type: 'openai', protocol: 'gemini', baseUrl: 'https://g.example.com', apiKey: 'k', model: 'gemini-2.5-flash' }, [{ role: 'user', content: 'hi' }], { timeoutMs: 2000, think: false, temperature: 0.7 })
      } catch (e) { gErr = e }
      try {
        await responsesDriver.chat({ id: 'r', name: 'R', type: 'openai', protocol: 'openai-responses', baseUrl: 'https://r.example.com/v1', apiKey: 'k', model: 'gpt-4o' }, [{ role: 'user', content: 'hi' }], { timeoutMs: 2000, think: false, temperature: 0.7 })
      } catch (e) { rErr = e }
      ok('Gemini 与 OpenAI Responses 在 401/403 时抛出 AIHttpError',
        gErr instanceof AIHttpError && gErr.status === 401 && rErr instanceof AIHttpError && rErr.status === 401,
        JSON.stringify({ g: gErr instanceof Error ? gErr.constructor.name : gErr, r: rErr instanceof Error ? rErr.constructor.name : rErr }))
    } finally {
      globalThis.fetch = prevFetch
    }
  }

  // 17. cli-adapter Windows .cmd 启动包装与 WCP 3.8.4 默认版本
  {
    let captured: { binary?: string; childArguments?: string } = {}
    const cmdAdapter = createCliAcpAdapter(
      { id: 'qwen-cli', name: 'Qwen', command: path.join(process.cwd(), 'package.json').replace(/package\.json$/, 'qwen.cmd'), args: ['--acp'] },
      { launcher: (a: { binary?: string; childArguments?: string }) => { captured = a; return { input: {}, output: {}, exited: Promise.resolve(0), stop: async () => {} } } },
    )
    cmdAdapter.launch({ runId: 'r-cmd', cwd: process.cwd(), prepared: { binary: cmdAdapter.manifest.command, env: {} } })
    const cmdOk = process.platform === 'win32'
      ? (/cmd\.exe$/i.test(captured.binary ?? '') && (captured.childArguments ?? '').includes('/d /c') && (captured.childArguments ?? '').includes('--acp'))
      : captured.binary === cmdAdapter.manifest.command
    const ws = planWcpWorkspace({
      projectId: 'p1', projectName: 'book', scene: 'chapter-continue',
      sections: [], includeFullChapters: false,
    })
    ok('cli-adapter 支持 Windows .cmd 且 wcpWorkspaceBuilder 默认 engineVersion 为 3.8.4',
      cmdOk && ws.manifest.engineVersion === '3.8.4',
      JSON.stringify({ captured, engineVersion: ws.manifest.engineVersion }))
  }

  // 18. getAllProjectCards / getAllProjectTableRows 按当前项目隔离过滤
  {
    const cards = [
      { id: 'c1', projectId: 'proj-a', tabId: 'chars', name: 'A', data: {}, order: 0, createdAt: 1 },
      { id: 'c2', projectId: 'proj-b', tabId: 'chars', name: 'B', data: {}, order: 0, createdAt: 1 },
    ]
    const rows = [
      { id: 'r1', projectId: 'proj-a', tabId: 'terms', data: {}, order: 0, createdAt: 1 },
      { id: 'r2', projectId: 'proj-b', tabId: 'terms', data: {}, order: 0, createdAt: 1 },
    ]
    const memStore: StoreOps = {
      async getAll<T>(store: string) {
        if (store === 'cardRecords') return cards as T[]
        if (store === 'tableRows') return rows as T[]
        return [] as T[]
      },
      async get() { return undefined },
      async put() {},
      async del() {},
      async getAllByIndex() { return [] },
      async bulkPut() {},
      async bulkDel() {},
    }
    const prevOps = currentDbOps
    setStoreOps(memStore)
    setCurrentProject('proj-a')
    try {
      const gotCards = await getAllProjectCards()
      const gotRows = await getAllProjectTableRows()
      setCurrentProject('')
      const emptyCards = await getAllProjectCards()
      ok('getAllProjectCards / getAllProjectTableRows 按当前项目精准过滤且空项目直接返空',
        gotCards.length === 1 && gotCards[0].id === 'c1' && gotRows.length === 1 && gotRows[0].id === 'r1' && emptyCards.length === 0,
        JSON.stringify({ gotCards, gotRows, emptyCards }))
    } finally {
      setCurrentProject('')
      setStoreOps(prevOps)
    }
  }

  // 19. saveTableRows 单次 bulkPut 批量写并逐行触发 changeBus
  {
    let bulkCalls = 0
    const putMap = new Map<string, unknown>()
    const memStore: StoreOps = {
      async getAll() { return [] },
      async get<T>(_s: string, k: string) { return putMap.get(k) as T | undefined },
      async put() {},
      async del() {},
      async getAllByIndex() { return [] },
      async bulkPut(_s: string, vals: unknown[]) {
        bulkCalls++
        for (const v of vals) putMap.set((v as { id: string }).id, v)
      },
      async bulkDel() {},
    }
    const events: string[] = []
    const off = onDbChange(ev => events.push(ev.recordId))
    const prevOps = currentDbOps
    setStoreOps(memStore)
    setCurrentProject('p-batch')
    try {
      await saveTableRows([
        { id: 'r1', projectId: 'p-batch', tabId: 'races', data: { '名称': '人族' }, order: 0, createdAt: 1 },
        { id: 'r2', projectId: 'p-batch', tabId: 'races', data: { '名称': '精灵' }, order: 1, createdAt: 1 },
      ])
      ok('saveTableRows 单次 bulkPut 批量写入并逐行通知 changeBus',
        bulkCalls === 1 && putMap.size === 2 && events.join(',') === 'r1,r2',
        JSON.stringify({ bulkCalls, size: putMap.size, events }))
    } finally {
      off()
      setCurrentProject('')
      setStoreOps(prevOps)
    }
  }

  // 20. v3Store assemble WAL O(1) 索引回放精确覆盖与删除收口
  {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yfe-v3-wal-'))
    const store = createV3Store({ dir: path.join(root, 'data-v3'), schema: V3_SCHEMA })
    try {
      await store.writeAllShards({
        app: 'youth-fantasy-engine',
        kind: 'portable-data',
        fileVersion: 2,
        savedAt: 1,
        stores: {
          volumes: [
            { id: 'v1', projectId: 'p1', order: 0, title: '第一卷', description: '', createdAt: 1 },
            { id: 'v2', projectId: 'p1', order: 1, title: '第二卷', description: '', createdAt: 1 },
          ],
        },
      })
      await store.appendOps([
        { t: 'put', s: 'volumes', k: 'v2', v: { id: 'v2', projectId: 'p1', order: 1, title: '第二卷改', description: '', createdAt: 1 } },
        { t: 'put', s: 'volumes', k: 'v3', v: { id: 'v3', projectId: 'p1', order: 2, title: '第三卷', description: '', createdAt: 1 } },
        { t: 'del', s: 'volumes', k: 'v1' },
      ])
      store.close()
      const assembled = store.assemble()
      const vols = assembled.data?.stores.volumes ?? []
      ok('v3Store assemble 索引回放后删除/替换/追加顺序准确且无 null 残留',
        vols.length === 2 && vols[0]?.id === 'v2' && vols[0]?.title === '第二卷改' && vols[1]?.id === 'v3',
        JSON.stringify(vols))
    } finally {
      store.close()
      fs.rmSync(root, { recursive: true, force: true })
    }
  }

  // 21. bookbreak:previewSplit 通过计算调度器完成切分预览
  {
    const sample = `第1章 风起\n${'林夜站在青云石阶上远望。\n'.repeat(12)}\n第2章 剑鸣\n${'剑气凌空斩落山巅。\n'.repeat(12)}`
    const res = await runComputeTask('bookbreak:previewSplit', { raw: sample })
    ok('bookbreak:previewSplit 正确识别章节并返回切分统计',
      res.mode === 'chapters' && res.chapters.length === 2 && res.stats.chars === sample.length,
      JSON.stringify(res.stats))
  }

  // 22. acquireSharedSearchEngine 同项目跨开关复用，写库变更后自动失效重建
  {
    invalidateSharedSearchEngine()
    setCurrentProject('p-search-cache')
    try {
      const lease1 = acquireSharedSearchEngine({ type: 'full', features: [] })
      lease1.release()
      const lease2 = acquireSharedSearchEngine({ type: 'full', features: [] })
      const reused = lease2.engine === lease1.engine
      emitDbChange({ pid: 'p-search-cache', kind: 'chapter', tabId: '', recordId: 'c1', contentChanged: true })
      lease2.release()
      const lease3 = acquireSharedSearchEngine({ type: 'full', features: [] })
      const rebuiltAfterWrite = lease3.engine !== lease1.engine
      lease3.release()
      ok('acquireSharedSearchEngine 同上下文复用实例并在 emitDbChange 后自动失效重建',
        reused && rebuiltAfterWrite,
        JSON.stringify({ reused, rebuiltAfterWrite }))
    } finally {
      invalidateSharedSearchEngine()
      setCurrentProject('')
    }
  }

  // 23. 第 7 批源码契约（社区并发/审核/无障碍 + 拆书原文框高度 + 云包装器 v2 透传）
  {
    const read = (p: string) => fs.readFileSync(path.join(process.cwd(), p), 'utf8')
    const publish = read('src/components/community/PublishPanel.tsx')
    const admin = read('src/components/community/AdminPanel.tsx')
    const square = read('src/components/community/CommunitySquare.tsx')
    const feed = read('src/components/community/FeedPanel.tsx')
    const bookbreak = read('src/components/bookbreak/BookBreakPanel.tsx')
      + read('src/components/bookbreak/BookBreakInputSections.tsx')
    const core = read('src/lib/db/core.ts')

    ok('PublishPanel 卸载即作废在途回执（mountedRef + 序号自增）',
      /mountedRef\.current = false/.test(publish) && /seqRef\.current \+= 1/.test(publish)
      && /!mountedRef\.current \|\| seq !== seqRef\.current/.test(publish))
    ok('PublishPanel 解锁仍只认当前这一次提交',
      /if \(mountedRef\.current && seq === seqRef\.current\) setBusy\(false\)/.test(publish))

    ok('AdminPanel decide 仅成功才关抽屉清理由',
      /const ok = await run\(/.test(admin) && /if \(!ok\) return[\s\S]{0,80}setOpenItem\(null\)/.test(admin))
    ok('AdminPanel 过期提示写在刷新之后（不被 loadQueue 的 setError 清掉）',
      /await loadQueue\(tab\)\s*\n\s*setError\('内容已更新/.test(admin))

    ok('CommunitySquare 浮层交给 overlayScope（不自造 Escape/焦点锁）',
      /registerDialog\(scope/.test(square) && /createPortal\(/.test(square)
      && !/addEventListener\('keydown'/.test(square))
    ok('CommunitySquare 面板是遮罩的子元素（背景 inert 隔离的结构前提）',
      /ref=\{panelRef\}[\s\S]{0,200}role="dialog" aria-modal="true"/.test(square))

    ok('帖子详情为本人评论提供就地删除入口（复用 deleteComment + 危险二次确认）',
      /deleteComment\(c\.id\)/.test(feed) && /c\.myComment && canWrite/.test(feed)
      && /confirmDialog\([\s\S]{0,200}danger: true/.test(feed))

    const rawBox = /<textarea[\s\S]{0,900}?把小说原文粘贴到这里[\s\S]{0,400}?\/>/.exec(bookbreak)?.[0] ?? ''
    ok('拆书原文框有基准高 + 高度上限 + 容器内滚动',
      /h-56/.test(rawBox) && /maxHeight: `min\(\$\{foldVh\('60vh'\)\}, 32rem\)`/.test(rawBox)
      && /overflow-y-auto/.test(rawBox) && /resize-y/.test(rawBox),
      rawBox.slice(0, 200))
    ok('拆书原文框不换成随内容撑高的 AutoTextarea',
      rawBox.startsWith('<textarea') && !/<AutoTextarea[\s\S]{0,300}value=\{raw\}/.test(bookbreak))

    ok('云同步包装器补齐 queryPage / countByIndex / searchFts 透传',
      /optionalOrLocal\('queryPage'/.test(core) && /optionalOrLocal\('countByIndex'/.test(core)
      && /optionalOrLocal\('searchFts'/.test(core))

    const conflictCenter = read('src/components/app/SyncConflictCenter.tsx')
    ok('冲突中心走通用恢复入口并展示字段级差异',
      /restoreServerRecordFromConflict/.test(conflictCenter) && /conflictFieldDiff\(current\)/.test(conflictCenter)
      && /fieldDiff\.total/.test(conflictCenter))
  }

  // 24. getChapterSummariesFor 剥离正文但保留 hasContent 与顺序；Dashboard punctTotal 不再自取消
  {
    const prevOps = currentDbOps
    const chapters = [
      { id: 'c1', projectId: 'p-sum', volumeId: 'v1', order: 1, title: '第二章', content: '   \n\t  ', summary: 's2', status: '草稿', wordCount: 0, createdAt: 1, updatedAt: 1 },
      { id: 'c0', projectId: 'p-sum', volumeId: 'v1', order: 0, title: '第一章', content: '青云剑鸣，灵潮涌动。', summary: 's1', status: '完稿', wordCount: 9, createdAt: 1, updatedAt: 1 },
      { id: 'c-other', projectId: 'p-other', volumeId: 'v1', order: 0, title: '他书', content: '不应混入', summary: '', status: '草稿', wordCount: 4, createdAt: 1, updatedAt: 1 },
    ]
    const stubStore: StoreOps = {
      getAll: async <T,>(s: string) => (s === 'chapters' ? chapters : []) as T[],
      get: async () => undefined,
      put: async () => {},
      del: async () => {},
      getAllByIndex: async () => [],
      bulkPut: async () => {},
      bulkDel: async () => {},
    }
    setStoreOps(stubStore)
    try {
      const summaries = await getChapterSummariesFor('p-sum')
      ok('getChapterSummariesFor 仅取目标项目、按序返回、清空 content 且保留 hasContent',
        summaries.length === 2
        && summaries[0].id === 'c0' && summaries[0].content === '' && summaries[0].hasContent === true && summaries[0].wordCount === 9
        && summaries[1].id === 'c1' && summaries[1].content === '' && summaries[1].hasContent === false,
        JSON.stringify(summaries.map(s => ({ id: s.id, len: s.content.length, has: s.hasContent, wc: s.wordCount }))))
    } finally {
      setStoreOps(prevOps)
    }
    const dash = fs.readFileSync(path.join(process.cwd(), 'src/components/app/Dashboard.tsx'), 'utf8')
    ok('Dashboard 开启 withPunct 的按需补算不依赖自身状态变量导致误取消',
      /db\.getChapterSummariesFor\(projectId\)/.test(dash)
      && /\[withPunct, projectId, refreshKey\]/.test(dash)
      && !/punctState/.test(dash))
  }

  // 25. WCP 一键回流：已在带回流弹窗的页签时就地接管并清空挂起状态，不强切到正文编辑
  {
    const wcpWatch = fs.readFileSync(path.join(process.cwd(), 'src/components/wcp/useWcpInboxWatch.ts'), 'utf8')
    const appSrc = fs.readFileSync(path.join(process.cwd(), 'src/App.tsx'), 'utf8')
    ok('requestOpenWcpInbox 仅在当前页未接管时保留挂起标记，接管页立即 preventDefault 消费',
      /cancelable:\s*true/.test(wcpWatch)
      && /const handled = ev\.defaultPrevented/.test(wcpWatch)
      && /e\.preventDefault\(\)[\s\S]{0,60}pendingOpenRequest = false/.test(wcpWatch)
      && /if \(!requestOpenWcpInbox\(\)\) setActiveTab\('editor'\)/.test(appSrc))
  }

  // 26. 冷启动首屏静态依赖与拆包边界守卫（防止重型懒加载模块回流首屏）
  {
    const appSrc = fs.readFileSync(path.join(process.cwd(), 'src/App.tsx'), 'utf8')
    const wcpSyncSrc = fs.readFileSync(path.join(process.cwd(), 'src/components/wcp/useWcpWorkspaceSync.ts'), 'utf8')
    const wcpWatchSrc = fs.readFileSync(path.join(process.cwd(), 'src/components/wcp/useWcpInboxWatch.ts'), 'utf8')
    const viteSrc = fs.readFileSync(path.join(process.cwd(), 'vite.config.ts'), 'utf8')
    const staticImportsOf = (src: string) => {
      const specs: Array<{ spec: string; typeOnly: boolean }> = []
      const re = /^import\s+(type\s+)?(?:[^'"\n;]*\n?)*?from\s+['"]([^'"]+)['"]/gm
      let m: RegExpExecArray | null
      while ((m = re.exec(src))) specs.push({ spec: m[2], typeOnly: Boolean(m[1]) })
      return specs
    }
    const appImports = staticImportsOf(appSrc)
    ok('App.tsx 不静态引入 creativeSession / IllustrationStudio / wcpWorkspaceSync',
      !appImports.some(i => i.spec === '@/lib/creative/creativeSession')
      && !appImports.some(i => i.spec === '@/components/illustration/IllustrationStudio')
      && !appImports.some(i => i.spec === '@/lib/wcp/wcpWorkspaceSync'))
    const hasStaticWcpValueImport = (src: string) =>
      staticImportsOf(src).some(i => !i.typeOnly && i.spec.startsWith('@/lib/wcp/'))
    ok('WCP 全局 hook 不含非 type 静态 @/lib/wcp/ 导入',
      !hasStaticWcpValueImport(wcpSyncSrc) && !hasStaticWcpValueImport(wcpWatchSrc))
    const runtimeSrc = fs.readFileSync(path.join(process.cwd(), 'src/components/app/usePlatformRuntime.ts'), 'utf8')
    const guideHostSrc = fs.readFileSync(path.join(process.cwd(), 'src/components/help/usePageGuideHost.ts'), 'utf8')
    const guideHookSrc = fs.readFileSync(path.join(process.cwd(), 'src/components/help/usePageGuide.ts'), 'utf8')
    ok('usePlatformRuntime 不静态引入 agentHost/host，引导 hook 不含非 type 静态 guides 导入',
      !staticImportsOf(runtimeSrc).some(i => !i.typeOnly && i.spec === '@/lib/agentHost/host')
      && !staticImportsOf(guideHostSrc).some(i => !i.typeOnly && i.spec === '@/lib/help/guides')
      && !staticImportsOf(guideHookSrc).some(i => !i.typeOnly && i.spec === '@/lib/help/guides'))
    ok('vite.config.ts 不再将混合目录打包进 creative-core / ai-tasks / wcp-core / help-core',
      !/name:\s*'(?:creative-core|ai-tasks|wcp-core|help-core)'/.test(viteSrc))
  }

  // 27. 可见性感知定时器：后台跳过轮询、切回前台立即补刷、卸载清理
  {
    const g = globalThis as unknown as { document?: unknown }
    const prevDoc = g.document
    const listeners = new Map<string, Set<() => void>>()
    const fakeDoc = {
      hidden: true,
      addEventListener(type: string, fn: () => void) {
        let set = listeners.get(type); if (!set) { set = new Set(); listeners.set(type, set) }
        set.add(fn)
      },
      removeEventListener(type: string, fn: () => void) { listeners.get(type)?.delete(fn) },
    }
    g.document = fakeDoc
    try {
      let ticks = 0
      const stop = startVisibleInterval(() => { ticks++ }, 25)
      await new Promise(r => setTimeout(r, 70))
      const hiddenTicks = ticks
      fakeDoc.hidden = false
      for (const fn of listeners.get('visibilitychange') ?? []) fn()
      const afterVisibleTicks = ticks
      stop()
      await new Promise(r => setTimeout(r, 50))
      ok('startVisibleInterval 后台跳过唤醒、切回前台立即补刷且清理后停止',
        hiddenTicks === 0 && afterVisibleTicks === 1 && ticks <= 1,
        `hidden=${hiddenTicks} visible=${afterVisibleTicks} final=${ticks}`)
    } finally {
      g.document = prevDoc
    }
  }

  // 28. 服务端 JSON 响应按需 gzip 压缩（小包直发、大包压缩且可无损解压）
  {
    const invoke = (obj: unknown, acceptEncoding = '') => {
      let status = 0
      let headers: Record<string, unknown> = {}
      let sent: Buffer = Buffer.alloc(0)
      const res = {
        req: { headers: acceptEncoding ? { 'accept-encoding': acceptEncoding } : {} },
        writeHead(s: number, h: Record<string, unknown>) { status = s; headers = h },
        end(b: string | Buffer) { sent = Buffer.isBuffer(b) ? b : Buffer.from(b, 'utf8') },
      }
      sendJSON(res, 200, obj)
      return { status, headers, sent }
    }
    const small = invoke({ ok: true, msg: '短消息' }, 'gzip, deflate')
    const bigObj = { items: Array.from({ length: 120 }, (_, i) => ({ id: i, text: '青春幻想引擎中文长文本内容压缩验证。' })) }
    const bigRaw = invoke(bigObj, '')
    const bigGz = invoke(bigObj, 'gzip, deflate')
    ok('sendJSON 小包不压缩，大包按 Accept-Encoding 启用 gzip 并大幅瘦身',
      small.status === 200 && !small.headers['Content-Encoding']
      && !bigRaw.headers['Content-Encoding']
      && bigGz.headers['Content-Encoding'] === 'gzip'
      && bigGz.headers['Vary'] === 'Accept-Encoding'
      && bigGz.sent.length < bigRaw.sent.length * 0.5
      && JSON.stringify(JSON.parse(gunzipSync(bigGz.sent).toString('utf8'))) === JSON.stringify(bigObj),
      `raw=${bigRaw.sent.length}B gz=${bigGz.sent.length}B`)
  }

  console.log(`\n———— hardening385：${pass} 通过 / ${fail} 失败 ————`)
  if (fail > 0) process.exit(1)
}

run().catch(e => { console.error(e); process.exit(1) })
