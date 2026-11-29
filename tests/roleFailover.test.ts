// 3.8.0 · M1-C：备用模型链 · 故障判定 / 冷却熔断 / 路由持久化 / 端到端转移
//
// 盯四件事：
//   ① 只有网络超时 / 输出停滞 / 429 / 5xx 才切换；401/403/400/500/取消/超预算一律不切换；
//   ② 冷却按「配置 + 模型」隔离、60 秒过期，可手动清除；
//   ③ 备用链持久化：去重、至多 2 个，`saveRouting` 不会把 fallbacks 冲掉；
//   ④ 真起假端点：A 429 → 自动切 B 成功，账本记下「从 A 切来 / 限流」；401 不切换。
import http from 'node:http'
import * as db from '../src/lib/db'
import {
  classifyFailover, coolingReasonOf, markProviderCooldown,
  isProviderCoolingDown, FAILOVER_REASON_LABEL,
} from '../src/lib/aiCore/roleFailover'
import { AIHttpError, AIStreamStalledError, AICancelled } from '../src/lib/aiCore/transport'
import {
  MAX_FALLBACKS, loadRouting, saveRouting, saveFallbacks, resolveProviderChainFor, requireProviderFor,
} from '../src/lib/ai/aiRouting'
import { taskRoleOf } from '../src/lib/aiCore/roleTag'
import { chat } from '../src/lib/aiCore/chat'
import { setUsageSink, type ChatUsage } from '../src/lib/aiCore/usage'
import type { AIProvider } from '../src/lib/aiCore/core'
import { __resetMockStores } from './mock-memory'

let pass = 0, fail = 0
function ok(name: string, cond: boolean, extra = '') {
  if (cond) { pass++; console.log(`PASS ${name}`) }
  else { fail++; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}

const P = (id: string, port: number): AIProvider => ({
  id, name: id, type: 'openai', baseUrl: `http://127.0.0.1:${port}`, apiKey: 'test-key',
  model: `model-${id}`, local: true, contextWindow: 32768,
})

async function seed(providers: AIProvider[], activeId: string | null) {
  await db.setMeta('aiProviders', providers)
  await db.setMeta('aiActiveProviderId', activeId)
  await db.setMeta('aiConfigMigratedToGlobal', true)
}

/** 起一个假 OpenAI 兼容端点；`mode` 决定返回 429 / 401 / 正常 */
function makeServer(mode: 'ok' | '429' | '401', reply = 'ok') {
  const counts = { n: 0 }
  const server = http.createServer((req, res) => {
    counts.n++
    req.resume()
    if (mode === '429') {
      res.writeHead(429, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: { message: 'rate limited' } }))
      return
    }
    if (mode === '401') {
      res.writeHead(401, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: { message: 'invalid api key' } }))
      return
    }
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({
      choices: [{ message: { content: reply }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 3, completion_tokens: 2 },
    }))
  })
  return { server, counts }
}

function listen(server: http.Server): Promise<number> {
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => {
    resolve((server.address() as { port: number }).port)
  }))
}

async function main() {
  console.log('\n—— roleFailover 用例开始 ——')

  // ---------- ① 故障判定 ----------
  {
    ok('429 ⇒ rate-limit', classifyFailover(new AIHttpError(429, 'x')) === 'rate-limit')
    ok('502 / 503 / 504 ⇒ server',
      ['502', '503', '504'].every(s => classifyFailover(new AIHttpError(Number(s), 'x')) === 'server'))
    ok('500 不切换（未列在规划内）', classifyFailover(new AIHttpError(500, 'x')) === null)
    ok('🔴 401 不切换', classifyFailover(new AIHttpError(401, 'x')) === null)
    ok('🔴 403 不切换', classifyFailover(new AIHttpError(403, 'x')) === null)
    ok('🔴 400 不切换（含参数 / 内容拒绝）', classifyFailover(new AIHttpError(400, 'x')) === null)
    ok('停滞 ⇒ stalled', classifyFailover(new AIStreamStalledError(120000, 0)) === 'stalled')
    const timeout = Object.assign(new Error('fetch aborted'), { name: 'AbortError' })
    ok('超时（AbortError）⇒ timeout', classifyFailover(timeout) === 'timeout')
    ok('作者取消 ⇒ 不切换', classifyFailover(new AICancelled()) === null)
    ok('普通错误 ⇒ 不切换', classifyFailover(new Error('boom')) === null)
    ok('网络错误 ⇒ network', classifyFailover(new TypeError('Failed to fetch')) === 'network')
    ok('🔴 协议层转成的中文超时文案也判 timeout',
      classifyFailover(new Error('Ollama 响应超时（超过 120 秒）。')) === 'timeout')
    ok('🔴 无法连接端点 ⇒ network',
      classifyFailover(new Error('无法连接 Ollama：请确认本机已启动 Ollama（ollama serve）且地址正确。')) === 'network')
    ok('原因有中文标签', Object.values(FAILOVER_REASON_LABEL).every(v => v.length > 1))
  }

  // ---------- ② 冷却 ----------
  {
    const p = P('cool', 1)
    ok('初始不冷却', !isProviderCoolingDown(p))
    markProviderCooldown(p, 'timeout', 0)
    ok('标记后冷却', isProviderCoolingDown(p, 0))
    ok('原因可读', coolingReasonOf(p, 0) === 'timeout')
    ok('到期自动失效', !isProviderCoolingDown(p, 10 * 60_000))
    const q = { ...p, model: 'another-model' }
    markProviderCooldown(p, 'timeout', 0)
    ok('冷却按「配置 + 模型」隔离（换模型重试）', !isProviderCoolingDown(q, 0))
  }

  // ---------- ③ 备用链持久化与解析 ----------
  {
    __resetMockStores()
    const a = P('a', 1), b = P('b', 2), c = P('c', 3)
    await seed([a, b, c], 'a')
    await saveRouting({ create: 'a', review: '', utility: '' })

    const saved = await saveFallbacks({ create: ['b', 'b', 'c', 'a'] })
    ok('去重 + 至多 2 个', (saved.create ?? []).join() === 'b,c', JSON.stringify(saved))
    ok('MAX_FALLBACKS = 2', MAX_FALLBACKS === 2)
    const rt = await loadRouting()
    ok('fallbacks 与主路由同存一份', rt.fallbacks?.create?.join() === 'b,c')

    const afterSave = await saveRouting({ create: 'a', review: '', utility: '' })
    ok('🔴 saveRouting 不冲掉已存的备用链', afterSave.fallbacks?.create?.join() === 'b,c')

    const chain = await resolveProviderChainFor('create')
    ok('链 = 主 + 2 备用', chain.map(p => p.id).join() === 'a,b,c', chain.map(p => p.id).join())
    ok('🔴 链上每个配置都带用途标记', chain.every(p => taskRoleOf(p) === 'create'))
    ok('标记不进 JSON（不污染配置形状）', !JSON.stringify(chain[0]).includes('taskRole'))

    const noModel = { ...P('c', 3), model: '' }
    await db.setMeta('aiProviders', [a, b, noModel])
    const chain2 = await resolveProviderChainFor('create')
    ok('配置不全的备用被剔除', chain2.map(p => p.id).join() === 'a,b', chain2.map(p => p.id).join())

    await saveFallbacks({})
    const chain3 = await resolveProviderChainFor('create')
    ok('清空备用 ⇒ 只剩主模型', chain3.map(p => p.id).join() === 'a')
    ok('链长不超过主 + MAX_FALLBACKS', chain.length <= 1 + MAX_FALLBACKS)
  }

  // ---------- ④ 端到端：429 自动切换 + 账本记原因 ----------
  {
    __resetMockStores()
    const sA = makeServer('429'), sB = makeServer('ok', 'from-B')
    const [portA, portB] = [await listen(sA.server), await listen(sB.server)]
    try {
      const a = P('a', portA), b = P('b', portB)
      await seed([a, b], 'a')
      await saveRouting({ create: 'a', review: '', utility: '' })
      await saveFallbacks({ create: ['b'] })

      const usages: ChatUsage[] = []
      setUsageSink(u => usages.push(u))
      const cfg = await requireProviderFor('create')
      const out = await chat(cfg, [{ role: 'user', content: 'hi' }], { disableCompatibilityRetry: true })
      setUsageSink(null)

      ok('切到备用后成功返回', out === 'from-B', out)
      ok('A 被真实请求过 1 次', sA.counts.n === 1, String(sA.counts.n))
      ok('B 被请求 1 次', sB.counts.n === 1, String(sB.counts.n))
      ok('用量记下了实际模型', usages.some(u => u.model === 'model-b'))
      const fb = usages.find(u => u.fallback)?.fallback
      ok('🔴 账本记下「从哪切来 + 原因」', fb?.from === 'model-a' && fb?.reason === '限流 429', JSON.stringify(fb))
      ok('A 进入冷却', isProviderCoolingDown(a))

      // 第二次：A 在冷却 ⇒ 直接走 B，不再浪费一次 429 请求
      const before = sA.counts.n
      const out2 = await chat(cfg, [{ role: 'user', content: 'hi again' }], { disableCompatibilityRetry: true })
      ok('冷却期内跳过 A', out2 === 'from-B' && sA.counts.n === before, `${sA.counts.n} vs ${before}`)
    } finally {
      await new Promise<void>(r => sA.server.close(() => r()))
      await new Promise<void>(r => sB.server.close(() => r()))
    }
  }

  // ---------- ⑤ 端到端：401 立即报错、不掩盖、不切备用 ----------
  {
    __resetMockStores()
    const sD = makeServer('401'), sE = makeServer('ok', 'should-not-run')
    const [portD, portE] = [await listen(sD.server), await listen(sE.server)]
    try {
      const d = P('d', portD), e = P('e', portE)
      await seed([d, e], 'd')
      await saveRouting({ create: '', review: 'd', utility: '' })
      await saveFallbacks({ review: ['e'] })

      const cfg = await requireProviderFor('review')
      let msg = ''
      try {
        await chat(cfg, [{ role: 'user', content: 'hi' }], { disableCompatibilityRetry: true })
      } catch (err) { msg = err instanceof Error ? err.message : String(err) }
      ok('🔴 401 原样抛出（含「密钥」指引）', msg.includes('401') && msg.includes('密钥'), msg.slice(0, 80))
      ok('🔴 401 不切备用', sE.counts.n === 0, String(sE.counts.n))
      ok('401 不写冷却（配置错不该躲）', !isProviderCoolingDown(d))
    } finally {
      await new Promise<void>(r => sD.server.close(() => r()))
      await new Promise<void>(r => sE.server.close(() => r()))
    }
  }

  console.log(`\n${fail === 0 ? '✅' : '❌'} 共 ${pass + fail} 项，通过 ${pass}，失败 ${fail}`)
  if (fail) process.exit(1)
}

void main()
