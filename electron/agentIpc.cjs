// ============ 连接模式服务 + Agent 可写工具宿主 IPC（3.8.4 · C4/F5 从 main.cjs 拆出）============
//
// 🔴 同一资料范围只允许一个可信宿主：模式记录、Agent 宿主与 API 租约必须来自同一个服务实例。
//    外部进程（MCP 桥）即使猜到端口，没有 host 文件里的随机 token 也调不动。
'use strict'

const path = require('path')
const fs = require('fs')
const fsp = require('fs/promises')
const { createHash, randomUUID } = require('crypto')
const { pathToFileURL } = require('url')

function registerAgentIpc({
  ipcMain, app, getWindow, dialog, shell, secretVault, dataFile, v3Of,
}) {
  let modeService = null
  let modeServiceStarting = null
  let modeClosing = false
  let modeClosed = false
  let acpRuntime = null
  let pageGeneration = 0
  const supportsAcp = process.platform === 'win32' && process.arch === 'x64'
  const modeSwitchControllers = new Map()
  let agentBridgeReady = false
  let agentCallSeq = 0
  const agentCalls = new Map()
  const AGENT_PAGE_TIMEOUT_MS = 40_000
  /** 页面租约的归属由主进程固定，不接受模型 / 外部客户端自报。 */
  const rendererLeaseOwner = event => `engine-renderer:${event.sender.id}:${event.senderFrame.processId}:${event.senderFrame.routingId}:${pageGeneration}`

  function isEngineFrame(event, requireLocalFile = false) {
    const win = getWindow()
    const frame = event.senderFrame
    if (!win || win.isDestroyed() || !frame || event.sender !== win.webContents || frame !== event.sender.mainFrame) return false
    const expected = !requireLocalFile && !app.isPackaged && process.env.ELECTRON_START_URL
      ? new URL(process.env.ELECTRON_START_URL)
      : pathToFileURL(path.join(__dirname, '..', 'dist', 'index.html'))
    const actual = new URL(frame.url)
    return actual.origin === expected.origin && actual.pathname === expected.pathname && actual.protocol === expected.protocol
  }

  function invalidateEnginePage(contents) {
    acpRuntime?.cancelPage(contents.id, pageGeneration)
    pageGeneration++
    agentBridgeReady = false
  }

  function callAgentPage(payload) {
    return new Promise(resolve => {
      const win = getWindow()
      if (!agentBridgeReady || !win || win.isDestroyed()) {
        resolve({ ok: false, code: 'NOT_READY', error: '引擎窗口尚未就绪，请稍等后重试。' })
        return
      }
      const id = `h${++agentCallSeq}`
      const timer = setTimeout(() => {
        agentCalls.delete(id)
        resolve({ ok: false, code: 'OUTCOME_UNKNOWN', error: '页面在 40 秒内未回传结果（结果不明，请先在引擎中核对，不要盲目重复写入）。' })
      }, AGENT_PAGE_TIMEOUT_MS)
      agentCalls.set(id, { resolve, timer })
      win.webContents.send('agent-host:request', { id, payload })
    })
  }

  ipcMain.on('agent-host:ready', e => { if (isEngineFrame(e)) agentBridgeReady = true })
  ipcMain.on('agent-host:result', (e, msg) => {
    if (!isEngineFrame(e) || !msg || typeof msg.id !== 'string') return
    const pending = agentCalls.get(msg.id)
    if (!pending) return
    clearTimeout(pending.timer)
    agentCalls.delete(msg.id)
    pending.resolve(msg.result)
  })

  function agentHostRoot() {
    return app.isPackaged ? process.resourcesPath : path.join(__dirname, '..')
  }

  /** 3.8.0 · S1-2；3.8.4 去掉 process.pid 混入以保持重启令牌稳定，支持显式轮换 */
  async function agentSessionToken(rotate = false) {
    const ref = 'vault:agent:host-token'
    let master = ''
    if (!rotate) {
      try { master = await secretVault.get(ref) } catch { master = '' }
    }
    if (!master) {
      master = randomUUID() + randomUUID()
      const r = await secretVault.set(ref, master)
      if (!r.ok) return ''
    }
    return createHash('sha256').update(`agent:${master}`).digest('hex')
  }

  async function startModeService() {
    if (modeService) return modeService
    if (modeServiceStarting) return modeServiceStarting
    const modulePath = path.join(agentHostRoot(), 'scripts', 'agent-host', 'mode-service.mjs')
    if (!fs.existsSync(modulePath)) return null
    modeServiceStarting = (async () => {
      const module = await import(pathToFileURL(modulePath).href)
      const readonlyModule = path.join(path.dirname(modulePath), 'readonly-tools.mjs')
      const { createReadonlyTools } = await import(pathToFileURL(readonlyModule).href)
      if (supportsAcp && !acpRuntime) {
        const { createAcpRuntime } = await import(pathToFileURL(path.join(path.dirname(modulePath), 'acp-runtime.mjs')).href)
        const { createAntigravityAdapter } = await import(pathToFileURL(path.join(path.dirname(modulePath), 'antigravity-adapter.mjs')).href)
        const root = path.join(app.getPath('userData'), 'acp')
        const connectionEnabled = app.isPackaged || process.argv.includes('--yfe-acp-validation')
          && process.argv.includes(`--user-data-dir=${app.getPath('userData')}`)
        acpRuntime = createAcpRuntime({
          root,
          // ACP 握手时上报的客户端版本：从 app 读，别再写死（3.5.4 那句曾在 3.5.5 包上报错版本）
          appVersion: app.getVersion(),
          adapters: [createAntigravityAdapter({ root, validationEnabled: connectionEnabled, openExternal: url => shell.openExternal(url) })],
        })
      }
      const service = await module.createModeService({
        dataDir: app.getPath('userData'),
        tokenOverride: await agentSessionToken().catch(() => ''),
        serverVersion: app.getVersion(),
        callPage: payload => callAgentPage(payload),
        clientCount: () => (agentBridgeReady ? 1 : 0),
        acp: acpRuntime,
        async callReadonly(body, scope) {
          const live = dataFile()
          if (body?.dataFile != null) {
            const selected = await fsp.realpath(String(body.dataFile)).catch(() => path.resolve(String(body.dataFile)))
            const current = await fsp.realpath(live).catch(() => path.resolve(live))
            if (selected !== current) throw new Error('指定路径与当前桌面实时库不一致。请更新 MCP 配置。')
          }
          const store = v3Of(live)
          const loadLive = store.exists()
            ? () => {
                const r = store.readAll()
                if (r.error || !r.text) throw new Error(r.error || '无法读取当前分域实时库。')
                return JSON.parse(r.text)
              }
            : null
          return createReadonlyTools(live, scope.projects.map(project => project.projectId), loadLive)
            .invoke(body?.tool, body?.parameters)
        },
      })
      modeService = service
      return service
    })().catch(error => {
      modeServiceStarting = null
      throw error
    })
    return modeServiceStarting
  }

  function blockedModeStatus(reason, canRecover) {
    return {
      phase: 'blocked', mode: null, reason, busy: false,
      active: { api: 0, agent: 0, acp: 0 }, ownsLock: false, lock: null, agent: null, canRecover,
    }
  }

  async function currentModeStatus() {
    try {
      const service = await startModeService()
      if (service) return await service.status()
      return blockedModeStatus('当前安装包缺少连接模式服务脚本（scripts/agent-host/mode-service.mjs）。', false)
    } catch (error) {
      return blockedModeStatus(error && error.message ? error.message : String(error), true)
    }
  }

  function agentStatusFromMode(status) {
    const agent = status && status.agent ? status.agent : null
    return {
      running: !!agent && agent.running === true,
      enabled: !!agent && agent.enabled === true,
      port: agent ? agent.port : null,
      bridgeFile: agent ? agent.bridgeFile : null,
      scope: agent && agent.scope ? agent.scope : { projects: [] },
      clients: agent && Number.isInteger(agent.clients) ? agent.clients : 0,
      lastError: agent ? (agent.lastError || '') : (status && status.phase === 'blocked' ? status.reason : ''),
      tokenConfigured: !!agent && agent.tokenConfigured === true,
      mcp: agent && agent.mcp ? agent.mcp : null,
      connectionMode: status ? { phase: status.phase, mode: status.mode, busy: status.busy, reason: status.reason } : null,
    }
  }

  ipcMain.handle('agent-host:status', async () => {
    const status = await currentModeStatus()
    return agentStatusFromMode(status)
  })

  ipcMain.handle('agent-host:mode-status', async e => {
    const status = await currentModeStatus()
    if (!isEngineFrame(e, true) && status.supportedModes) {
      return { ...status, supportedModes: status.supportedModes.filter(mode => mode !== 'acp') }
    }
    return status
  })

  ipcMain.handle('acp:status', async e => {
    if (!isEngineFrame(e, true)) return null
    const owner = rendererLeaseOwner(e)
    await startModeService()
    if (!isEngineFrame(e, true) || rendererLeaseOwner(e) !== owner) return null
    return acpRuntime?.status() ?? null
  })

  ipcMain.handle('acp:select', async (e, id) => {
    try {
      if (!isEngineFrame(e, true) || typeof id !== 'string') throw new Error('ACP Agent 选择请求无效。')
      const owner = rendererLeaseOwner(e)
      const service = await startModeService()
      if (!isEngineFrame(e, true) || rendererLeaseOwner(e) !== owner || !service || !acpRuntime) throw new Error('ACP 页面已失效。')
      const current = await acpRuntime.status()
      if (!current.adapters.some(adapter => adapter.id === id)) throw new Error('未知 ACP Agent。')
      if (!isEngineFrame(e, true) || rendererLeaseOwner(e) !== owner) throw new Error('ACP 页面已失效。')
      if (current.selected !== id) await service.switchAcpAgent(randomUUID(), () => acpRuntime.prepareSelection(id))
      return { ok: true }
    } catch (error) {
      return { ok: false, error: error.message }
    }
  })

  async function withAcpOperation(e, id, perform) {
    try {
      if (modeClosing || !isEngineFrame(e, true) || typeof id !== 'string' || !/^[\w-]{1,100}$/.test(id)) throw new Error('ACP 操作请求无效。')
      const owner = rendererLeaseOwner(e)
      const service = await startModeService()
      if (!isEngineFrame(e, true) || rendererLeaseOwner(e) !== owner || !service || !acpRuntime) throw new Error('ACP 页面已失效。')
      await perform({ service, owner, id })
      return { ok: true }
    } catch (error) {
      return { ok: false, error: error.message }
    }
  }

  ipcMain.handle('acp:install', (e, id) => withAcpOperation(e, id, request => acpRuntime.install(request)))
  ipcMain.handle('acp:setup-isolation', (e, id) => withAcpOperation(e, id, request => acpRuntime.setupIsolation(request)))
  ipcMain.handle('acp:select-binary', (e, id) => withAcpOperation(e, id, request => acpRuntime.selectBinary(request, async () => {
    const selected = await dialog.showOpenDialog(getWindow(), {
      title: '选择官方 Antigravity ACP 主程序',
      properties: ['openFile'],
      filters: [{ name: 'Windows 可执行文件', extensions: ['exe'] }],
    })
    return selected.canceled ? null : selected.filePaths[0]
  })))
  ipcMain.handle('acp:connect', (e, id, login) => withAcpOperation(e, id, request => acpRuntime.connect(request, login === true)))
  ipcMain.handle('acp:disconnect', (e, id) => withAcpOperation(e, id, ({ service }) => acpRuntime.disconnect(service)))
  ipcMain.handle('acp:logout', (e, id) => withAcpOperation(e, id, request => acpRuntime.logout(request)))
  ipcMain.handle('acp:configure', (e, id, patch) => withAcpOperation(e, id, async ({ service }) => {
    if (!patch || typeof patch.value !== 'string') throw new Error('ACP 配置无效。')
    // 运行方式不是会话选项：切换后会话本就要重建，此时 `options` 可能为空，
    // 不能套用下面「必须能对上会话里的值」的校验。
    if (patch.key === 'runAs') {
      if (!['current-user', 'isolated'].includes(patch.value)) throw new Error('ACP 运行方式无效。')
      await acpRuntime.configure(service, { runAs: patch.value })
      return
    }
    if (!['model', 'thinking'].includes(patch.key) || patch.value.length > 256) {
      throw new Error('ACP 模型选项无效。')
    }
    const { options } = await acpRuntime.status()
    if (!options || (patch.value && !options[patch.key]?.values.some(item => item.value === patch.value))) throw new Error('请选择会话中可用的 ACP 选项。')
    await acpRuntime.configure(service, { [patch.key]: patch.value })
  }))

  ipcMain.handle('acp:configure-budget', (e, id, patch) => withAcpOperation(e, id, () => acpRuntime.configureBudget(patch)))

  ipcMain.handle('acp:probe-adapter', async (e, manifest) => {
    try {
      if (!isEngineFrame(e, true) || !manifest || typeof manifest !== 'object' || Array.isArray(manifest)) throw new Error('ACP 探测请求无效。')
      await startModeService()
      if (!isEngineFrame(e, true) || !acpRuntime) throw new Error('ACP 页面已失效。')
      return await acpRuntime.probeAdapter(manifest)
    } catch (error) {
      return { ok: false, error: error.message }
    }
  })

  ipcMain.handle('acp:save-adapter', (e, id, manifest) => withAcpOperation(e, id, () => acpRuntime.saveAdapter(manifest)))
  ipcMain.handle('acp:remove-adapter', (e, id) => withAcpOperation(e, id, () => acpRuntime.removeAdapter(id)))

  ipcMain.handle('acp:cancel', (e, id) => {
    return isEngineFrame(e, true) && acpRuntime?.cancel(rendererLeaseOwner(e), id) === true
  })

  ipcMain.handle('acp:generate', async (e, request) => {
    try {
      if (modeClosing || !isEngineFrame(e, true) || !request || !['continuation', 'rewrite', 'diagnosis', 'pleasure', 'opening', 'briefing', 'summary', 'review', 'ooc', 'advice', 'proofread', 'extract', 'changes', 'organize', 'fill', 'companion', 'help', 'batch-summary', 'creative-bible', 'creative-outline', 'autocontinue', 'chapter-rewrite', 'inspiration-fuse', 'name-suggest', 'ai-assist', 'table-split', 'audit', 'reader-probe', 'sensitive-review', 'bookbreak', 'change-list', 'pace', 'style-infer', 'plan-compare', 'style-fingerprint', 'market-radar', 'char-bio', 'tavern-reply', 'tavern-vars', 'tavern-summary', 'tavern-aux'].includes(request.task) ||
          typeof request.id !== 'string' || !/^[\w-]{1,100}$/.test(request.id) ||
          (request.reuseKey !== undefined && (typeof request.reuseKey !== 'string' || !/^[\w:.-]{1,120}$/.test(request.reuseKey)))) throw new Error('ACP 写作请求无效。')
      const owner = rendererLeaseOwner(e)
      const service = await startModeService()
      const isCurrent = () => isEngineFrame(e, true) && rendererLeaseOwner(e) === owner
      if (!isCurrent() || !service || !acpRuntime) throw new Error('ACP 页面已失效。')
      const text = await acpRuntime.generate({
        service, owner, id: request.id, text: request.text, expectedGeneration: request.generation,
        // 只有显式传 reuseKey 的调用方（编辑器伴写）才复用会话；其它任务仍每任务新会话。
        reuseKey: request.reuseKey,
        onChunk: delta => {
          if (isCurrent()) e.sender.send('acp:chunk', { id: request.id, delta })
        },
      })
      if (!isCurrent()) throw new Error('ACP 页面已失效。')
      return { ok: true, text }
    } catch (error) {
      return { ok: false, error: error.message }
    }
  })

  // 页面把**整段任务**包在租约里（流式响应体消费完毕才释放）。拒绝时明确告知切换模式。
  ipcMain.handle('agent-host:mode-lease', async (e, mode) => {
    try {
      if (modeClosing || !isEngineFrame(e) || mode !== 'api') return { ok: false, error: '此入口仅接受引擎页面的 API 模式租约。' }
      const owner = rendererLeaseOwner(e)
      const service = await startModeService()
      if (!service) return { ok: false, error: '连接模式服务不可用（脚本缺失）。' }
      if (!isEngineFrame(e) || rendererLeaseOwner(e) !== owner) return { ok: false, error: '引擎页面已更换。' }
      return { ok: true, leaseId: service.acquire('api', owner) }
    } catch (error) {
      return { ok: false, error: error && error.message ? error.message : String(error) }
    }
  })

  ipcMain.handle('agent-host:mode-release', async (e, leaseId) => {
    try {
      if (!isEngineFrame(e) || !modeService || typeof leaseId !== 'string' || !leaseId) return { ok: false }
      return { ok: modeService.release(leaseId, rendererLeaseOwner(e)) }
    } catch {
      return { ok: false }
    }
  })

  ipcMain.handle('agent-host:mode-switch', async (e, payload) => {
    const to = payload && payload.to
    const transitionId = payload && payload.transitionId
    let controller
    try {
      if (!isEngineFrame(e)) return { ok: false, error: '无法确认引擎页面。' }
      if (to === 'acp' && !isEngineFrame(e, true)) return { ok: false, error: '请从桌面本地页面切换到 ACP 模式。' }
      const service = await startModeService()
      if (!service) return { ok: false, error: '连接模式服务不可用（脚本缺失）。' }
      controller = new AbortController()
      if (typeof transitionId !== 'string' || !transitionId) return { ok: false, error: '缺少切换标识' }
      if (modeSwitchControllers.has(transitionId)) return { ok: false, error: '该切换标识正在使用' }
      modeSwitchControllers.set(transitionId, controller)
      const status = await service.switchTo(to, transitionId, controller.signal)
      return { ok: true, status }
    } catch (error) {
      return { ok: false, error: error && error.message ? error.message : String(error) }
    } finally {
      if (typeof transitionId === 'string' && modeSwitchControllers.get(transitionId) === controller) modeSwitchControllers.delete(transitionId)
    }
  })

  ipcMain.handle('agent-host:mode-cancel', (e, transitionId) => {
    const controller = modeSwitchControllers.get(transitionId)
    if (!isEngineFrame(e) || !controller || !modeService?.canCancelSwitch(transitionId)) return { ok: false }
    controller.abort()
    return { ok: true }
  })

  ipcMain.handle('agent-host:mode-recover', async (e, payload) => {
    const confirm = payload && payload.confirm === true
    const confirmPid = payload && Number.isInteger(payload.confirmPid) ? payload.confirmPid : null
    try {
      if (!isEngineFrame(e)) return { ok: false, error: '无法确认引擎页面。' }
      let service = modeService
      if (!service) {
        try { service = await startModeService() } catch { service = null }
      }
      if (service) return { ok: true, status: await service.recover({ confirm, confirmPid }) }
      // 服务创建阶段就失败（遗留锁 / 配置不可读）时，先做文件级恢复再重建服务。
      const modulePath = path.join(agentHostRoot(), 'scripts', 'agent-host', 'mode-service.mjs')
      if (!fs.existsSync(modulePath)) return { ok: false, error: '当前安装包缺少连接模式服务脚本。' }
      const module = await import(pathToFileURL(modulePath).href)
      await module.recoverConnectionFiles({
        dataDir: app.getPath('userData'), confirm, confirmPid,
        verifyQuiescent: async () => {
          await acpRuntime?.recover()
          await acpRuntime?.verifyQuiescent()
        },
      })
      modeServiceStarting = null
      service = await startModeService()
      return { ok: true, status: await service.status() }
    } catch (error) {
      return { ok: false, error: error && error.message ? error.message : String(error) }
    }
  })

  ipcMain.handle('agent-host:set-config', async (e, patch) => {
    try {
      if (!isEngineFrame(e)) return { ok: false, error: '无法确认引擎页面。' }
      const service = await startModeService()
      if (!service) return { ok: false, error: '连接模式服务缺失，无法保存配置。' }
      const safe = patch && typeof patch === 'object' ? patch : {}
      return { ok: true, status: service.setAgentConfig({ enabled: safe.enabled, scope: safe.scope }) }
    } catch (error) {
      return { ok: false, error: error && error.message ? error.message : String(error) }
    }
  })

  ipcMain.handle('agent-host:get-token', async e => {
    try {
      if (!isEngineFrame(e)) return { ok: false, error: '无法确认引擎页面。' }
      const service = await startModeService()
      if (!service) return { ok: false, error: '连接模式服务缺失。' }
      return { ok: true, token: service.getAgentToken() }
    } catch (error) {
      return { ok: false, error: error && error.message ? error.message : String(error) }
    }
  })

  ipcMain.handle('agent-host:rotate-token', async e => {
    try {
      if (!isEngineFrame(e)) return { ok: false, error: '无法确认引擎页面。' }
      const service = await startModeService()
      if (!service) return { ok: false, error: '连接模式服务缺失。' }
      const next = await agentSessionToken(true)
      if (!next) return { ok: false, error: '无法更新凭证仓密钥。' }
      const agent = service.setAgentToken(next)
      return { ok: true, token: next, status: agentStatusFromMode(await service.status()), agent }
    } catch (error) {
      return { ok: false, error: error && error.message ? error.message : String(error) }
    }
  })

  ipcMain.handle('agent-host:probe-mcp', async e => {
    if (!isEngineFrame(e)) return { ok: false, summary: '无法确认引擎页面。' }
    const service = await startModeService().catch(() => null)
    if (!service) return { ok: false, summary: '连接模式服务缺失，无法发起 MCP 自检。' }
    const status = await service.status().catch(() => null)
    const port = status && status.agent && Number(status.agent.port) || 0
    if (!port) return { ok: false, summary: '宿主未运行，无法发起 MCP 握手探测。' }
    let token = ''
    try { token = String(service.getAgentToken() || '').trim() } catch { token = '' }
    if (!token) return { ok: false, summary: '未取得连接令牌，仅完成宿主状态刷新。' }
    const mcpUrl = `http://127.0.0.1:${port}/mcp`
    const baseHeaders = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      Authorization: `Bearer ${token}`,
    }
    const parseRpc = async res => {
      const raw = await res.text()
      const prefix = 'event: message\ndata: '
      const body = raw.startsWith(prefix) ? raw.slice(prefix.length).trim() : raw.trim()
      try { return body ? JSON.parse(body) : {} } catch { return {} }
    }
    let sessionId = ''
    try {
      const initRes = await fetch(mcpUrl, {
        method: 'POST',
        headers: baseHeaders,
        body: JSON.stringify({
          jsonrpc: '2.0', id: 1, method: 'initialize',
          params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'yfe-self-probe', version: app.getVersion() } },
        }),
      })
      if (!initRes.ok) return { ok: false, summary: `MCP initialize 失败（HTTP ${initRes.status}）` }
      sessionId = initRes.headers.get('mcp-session-id') || ''
      const initRpc = await parseRpc(initRes)
      const protocolVersion = initRpc && initRpc.result && initRpc.result.protocolVersion || '2025-06-18'
      const sessionHeaders = {
        ...baseHeaders,
        ...(sessionId ? { 'Mcp-Session-Id': sessionId } : {}),
        'MCP-Protocol-Version': protocolVersion,
      }
      await fetch(mcpUrl, {
        method: 'POST',
        headers: sessionHeaders,
        body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
      })
      const listRes = await fetch(mcpUrl, {
        method: 'POST',
        headers: sessionHeaders,
        body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
      })
      const listRpc = await parseRpc(listRes)
      const tools = listRpc && listRpc.result && listRpc.result.tools
      const toolCount = Array.isArray(tools) ? tools.length : 0
      const infoRes = await fetch(mcpUrl, {
        method: 'POST',
        headers: sessionHeaders,
        body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'yfe_host_info', arguments: {} } }),
      })
      const infoRpc = await parseRpc(infoRes)
      const infoText = infoRpc && infoRpc.result && infoRpc.result.content && infoRpc.result.content[0] && infoRpc.result.content[0].text || ''
      let note = ''
      try { note = infoText ? (JSON.parse(infoText)?.value?.note || '') : '' } catch { note = '' }
      const sseCtrl = new AbortController()
      const sseTimer = setTimeout(() => sseCtrl.abort(), 3000)
      let sseReady = false
      try {
        const sseRes = await fetch(`http://127.0.0.1:${port}/sse`, {
          method: 'GET',
          headers: { Accept: 'text/event-stream', Authorization: `Bearer ${token}` },
          signal: sseCtrl.signal,
        })
        if (sseRes.ok && sseRes.body) {
          const reader = sseRes.body.getReader()
          const first = await reader.read()
          const text = first.value ? new TextDecoder().decode(first.value) : ''
          sseReady = text.includes('event: endpoint') && text.includes('/messages?sessionId=')
          await reader.cancel().catch(() => {})
        }
      } catch {
        sseReady = false
      } finally {
        clearTimeout(sseTimer)
        sseCtrl.abort()
      }
      return {
        ok: true,
        protocolVersion,
        toolCount,
        sseReady,
        note,
        summary: `MCP 握手通过（${protocolVersion} · ${toolCount} 个工具 · SSE ${sseReady ? '就绪' : '未检出'}）${note ? `：${note}` : '，当前可正常连接。'}`,
      }
    } catch (error) {
      return { ok: false, summary: `MCP 自检失败：${error && error.message ? error.message : String(error)}` }
    } finally {
      if (sessionId) {
        void fetch(mcpUrl, { method: 'DELETE', headers: { Authorization: `Bearer ${token}`, 'Mcp-Session-Id': sessionId } }).catch(() => {})
      }
    }
  })

  ipcMain.handle('agent-host:write-bridge-script-path', () => {
    const script = path.join(agentHostRoot(), 'scripts', 'mcp', 'yfe-agent.mjs')
    return fs.existsSync(script) ? script : ''
  })

  app.on('will-quit', () => {
    for (const [, pending] of agentCalls) {
      clearTimeout(pending.timer)
      pending.resolve({ ok: false, code: 'NOT_READY', error: '应用正在退出，本次调用未执行。' })
    }
    agentCalls.clear()
    for (const controller of modeSwitchControllers.values()) {
      try { controller.abort() } catch { /* 退出阶段不阻断 */ }
    }
    modeSwitchControllers.clear()
  })

  // 退出前先释放模式锁与监听器；关闭失败也要在限时后退出，遗留锁由下次启动的「安全恢复」处理。
  // 🔴 2026-11-15：这里**不再自己先 stop ACP** —— `modeService.close()` 内部本来就是
  //   「停 ACP → 核对进程静默 → 停宿主 → 释放模式锁」，外面再 stop 一遍等于串行跑两轮。
  //   ACP 还连着时（会话 + 进程树要退）两轮 5 秒根本不够，超时兜底会先 app.quit()，
  //   模式锁来不及释放 ⇒ 下次启动直接「连接模式不可用」，用户每次都得点安全恢复。
  //   改为只调 close()，并把兜底放宽到 15 秒。
  app.on('before-quit', event => {
    if (modeClosed || !modeService) return
    if (modeClosing) { event.preventDefault(); return }
    modeClosing = true
    event.preventDefault()
    const finish = () => { modeClosed = true; app.quit() }
    const timer = setTimeout(finish, 15000)
    Promise.resolve(modeService.close()).catch(() => undefined).finally(() => {
      clearTimeout(timer)
      finish()
    })
  })

  return { invalidateEnginePage, startModeService }
}

module.exports = { registerAgentIpc }
