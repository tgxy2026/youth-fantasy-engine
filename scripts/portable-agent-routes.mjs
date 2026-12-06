// ============ 便携服务 · 连接模式与 Agent 页面端点（3.8.4 · F1/F5 从 portable-server.mjs 拆出）============
//
// 两组路由都**只接受同源页面请求**（isSameOriginAgentPage）：
//   /api/mode/*   —— 模式真源在服务进程，页面 state 不能替代；
//   /api/agent/*  —— 页面轮询任务、登记结果。
// 真正的 Agent 桥走 agent-host/core 自己的随机端口，带 host 文件里的 Bearer token。
'use strict'

import { sameOriginPage as isSameOriginAgentPage } from './agent-host/core.mjs'
import { recoverConnectionFiles } from './agent-host/mode-service.mjs'

function agentStatusPayload(status, clients) {
  const agent = status?.agent ?? null
  return {
    running: !!agent?.running,
    enabled: !!agent?.enabled,
    port: agent?.port ?? null,
    bridgeFile: agent?.bridgeFile ?? null,
    scope: agent?.scope ?? { projects: [] },
    clients,
    lastError: agent?.lastError ?? (status?.phase === 'blocked' ? status.reason : ''),
    tokenConfigured: !!agent?.tokenConfigured,
    mcp: agent?.mcp ?? null,
    connectionMode: status ? { phase: status.phase, mode: status.mode, busy: status.busy, reason: status.reason } : null,
  }
}

/**
 * @param {object} deps
 * @param {() => any} deps.getModeService          惰性取值（服务可能尚未创建 / 会被重建）
 * @param {() => Promise<any>} deps.ensureModeService
 * @param {Map<string, AbortController>} deps.switchControllers
 * @param {{ clients: Map<string, unknown>, push:Function, next:Function, settle:Function }} deps.agentQueue
 * @param {string} deps.leaseOwner
 * @param {(rotate?: boolean) => string} deps.rotateAgentToken
 * @param {string} deps.dataDir
 * @param {(req:any,max?:number)=>Promise<Buffer>} deps.readBody
 * @param {(res:any,code:number,obj:any)=>void} deps.sendJson
 */
export function createPortableAgentRoutes({
  getModeService, ensureModeService, switchControllers, agentQueue, leaseOwner,
  rotateAgentToken, dataDir, readBody, sendJson,
}) {
  const parseBody = async (req) => JSON.parse((await readBody(req)).toString('utf8') || '{}')

  async function handleMode(req, res, url) {
    const route = url.split('?')[0]
    if (!isSameOriginAgentPage(req)) {
      return sendJson(res, 403, { ok: false, error: 'forbidden: 连接模式端点只接受本页同源请求' })
    }
    const service = getModeService()
    try {
      if (route === '/api/mode/status' && req.method === 'GET') {
        let current = service
        if (!current) {
          try { current = await ensureModeService() } catch { current = null }
        }
        if (!current) return sendJson(res, 200, { ok: true, phase: 'blocked', mode: null, reason: '连接模式服务尚未就绪', busy: false, active: { api: 0, agent: 0 }, canRecover: true })
        return sendJson(res, 200, { ok: true, ...await current.status() })
      }
      if (!service) {
        // 服务创建失败（遗留锁 / 配置不可读）：恢复入口仍需可用，先做文件级恢复再重建。
        if (route === '/api/mode/recover' && req.method === 'POST') {
          const body = await parseBody(req)
          await recoverConnectionFiles({ dataDir, confirm: body.confirm === true, confirmPid: Number.isInteger(body.confirmPid) ? body.confirmPid : null })
          const recreated = await ensureModeService()
          return sendJson(res, 200, { ok: true, status: await recreated.status() })
        }
        return sendJson(res, 503, { ok: false, error: '连接模式服务尚未就绪，请稍后重试。' })
      }
      if (route === '/api/mode/lease' && req.method === 'POST') {
        const body = await parseBody(req)
        if (body.mode !== 'api') return sendJson(res, 400, { ok: false, error: '页面仅可申请 API 模式租约。' })
        const leaseId = service.acquire('api', leaseOwner)
        return sendJson(res, 200, { ok: true, leaseId })
      }
      if (route === '/api/mode/release' && req.method === 'POST') {
        const body = await parseBody(req)
        const id = typeof body.leaseId === 'string' ? body.leaseId : ''
        return sendJson(res, 200, { ok: service.release(id, leaseOwner) })
      }
      if (route === '/api/mode/switch' && req.method === 'POST') {
        const body = await parseBody(req)
        const transitionId = typeof body.transitionId === 'string' ? body.transitionId : ''
        if (!transitionId) return sendJson(res, 400, { ok: false, error: '缺少切换标识' })
        if (switchControllers.has(transitionId)) return sendJson(res, 200, { ok: false, error: '该切换标识正在使用' })
        const controller = new AbortController()
        switchControllers.set(transitionId, controller)
        try {
          return sendJson(res, 200, { ok: true, status: await service.switchTo(body.to, transitionId, controller.signal) })
        } finally {
          if (switchControllers.get(transitionId) === controller) switchControllers.delete(transitionId)
        }
      }
      if (route === '/api/mode/cancel' && req.method === 'POST') {
        const body = await parseBody(req)
        const controller = switchControllers.get(body.transitionId)
        const accepted = !!controller && service.canCancelSwitch(body.transitionId)
        if (accepted) controller.abort()
        return sendJson(res, 200, { ok: accepted })
      }
      if (route === '/api/mode/recover' && req.method === 'POST') {
        const body = await parseBody(req)
        const status = await service.recover({
          confirm: body.confirm === true,
          confirmPid: Number.isInteger(body.confirmPid) ? body.confirmPid : null,
        })
        return sendJson(res, 200, { ok: true, status })
      }
    } catch (error) {
      return sendJson(res, 200, { ok: false, error: error?.message ?? String(error) })
    }
    return sendJson(res, 404, { ok: false, error: 'unknown mode api' })
  }

  async function handleAgent(req, res, url) {
    const route = url.split('?')[0]
    if (!getModeService()) return sendJson(res, 503, { ok: false, error: 'Agent 宿主尚未就绪，请稍后重试。' })
    if (!isSameOriginAgentPage(req)) {
      return sendJson(res, 403, { ok: false, error: 'forbidden: Agent 页面端点只接受本页同源请求' })
    }
    if (route === '/api/agent/status' && req.method === 'GET') {
      const service = getModeService()
      const status = service ? await service.status() : null
      return sendJson(res, 200, { ok: true, ...agentStatusPayload(status, agentQueue.clients.size) })
    }
    if (route === '/api/agent/config' && req.method === 'POST') {
      const buf = await readBody(req)
      let body
      try { body = JSON.parse(buf.toString('utf8')) } catch { return sendJson(res, 400, { ok: false, error: '请求体不是有效 JSON' }) }
      return sendJson(res, 200, { ok: true, status: getModeService().setAgentConfig(body) })
    }
    if (route === '/api/agent/token' && req.method === 'GET') {
      return sendJson(res, 200, { ok: true, token: getModeService().getAgentToken() })
    }
    if (route === '/api/agent/token' && req.method === 'POST') {
      const next = rotateAgentToken(true)
      if (!next) return sendJson(res, 500, { ok: false, error: '无法更新便携凭证仓密钥。' })
      const service = getModeService()
      service.setAgentToken(next)
      const status = await service.status()
      return sendJson(res, 200, {
        ok: true,
        token: next,
        status: agentStatusPayload(status, agentQueue.clients.size),
      })
    }
    if (route === '/api/agent/next' && req.method === 'GET') {
      const u = new URL(url, 'http://127.0.0.1')
      const item = agentQueue.next(u.searchParams.get('clientId') || '')
      return sendJson(res, 200, { ok: true, request: item })
    }
    if (route === '/api/agent/result' && req.method === 'POST') {
      const buf = await readBody(req)
      let body
      try { body = JSON.parse(buf.toString('utf8')) } catch { return sendJson(res, 400, { ok: false, error: '请求体不是有效 JSON' }) }
      if (!body || typeof body.id !== 'string') return sendJson(res, 400, { ok: false, error: '缺少任务 id' })
      return sendJson(res, 200, { ok: agentQueue.settle(body.id, body.clientId, body.result) })
    }
    return sendJson(res, 404, { ok: false, error: 'unknown agent api' })
  }

  /** @returns {Promise<boolean>} true = 已处理；false = 不属于本模块 */
  async function handle(req, res, url) {
    if (url.startsWith('/api/mode/')) {
      await handleMode(req, res, url)
      return true
    }
    if (url.startsWith('/api/agent/')) {
      await handleAgent(req, res, url)
      return true
    }
    return false
  }

  return { handle }
}
