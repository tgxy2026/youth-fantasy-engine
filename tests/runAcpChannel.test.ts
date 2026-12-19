// ============ 跑团互动 · ACP 通道直连（4.0 · P0-1）============
//
// 问题：runKpTurn 仍走 resolveTavernProvider + 裸 chat，只在 ACP 连接就绪时无法开跑。
// 钉住：
//   ① ACP-only（API 为空）时一轮真实入口能跑：检定 → 发送 → 解析裁决 → 落库；
//   ② 请求走 tavern-reply，模型名取 Agent 名、fellBack=false；
//   ③ 确认器未注入 / ACP 会话未就绪 ⇒ 明确报错，绝不静默回落 API；
//   ④ 源码闸：turn.ts 必须用 pickTavernChat + resolveTavernChatProvider，不再出现 resolveTavernProvider。
import fs from 'node:fs'
import path from 'node:path'
import { __resetMockStores } from './mock-memory'
import { runKpTurn } from '../src/lib/run/turn'
import { newRun } from '../src/lib/run/store'
import { saveProviders } from '../src/lib/ai'
import { __resetTavernAcpSnapshot, setTavernAcpAsk } from '../src/lib/tavern/acpChat'

let pass = 0, fail = 0
function ok(name: string, cond: boolean, extra = '') {
  if (cond) { pass++; console.log(`PASS ${name}`) }
  else { fail++; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}

const MODEL = { providerId: 'missing' }
const MARK = '〖裁决〗'

interface AcpRequest { id: string; task: string; generation: string; text: string }
let requests: AcpRequest[] = []
let generation = 'gen-1'
let statusReady = true
let requiresConnection = false
let generateImpl: (r: AcpRequest) => Promise<{ ok: boolean; text?: string; error?: string }> =
  async () => ({ ok: true, text: '。' })

const fakeBridge = {
  status: async () => ({
    generation,
    selected: 'fake-agent',
    adapters: [{ id: 'fake-agent', name: '假 Agent', available: true }],
    ready: statusReady,
    ...(requiresConnection ? { requiresConnection: true } : {}),
  }),
  generate: async (r: AcpRequest) => {
    requests.push(r)
    return generateImpl(r)
  },
  cancel: async () => true,
  onChunk: () => () => {},
}

const g = globalThis as unknown as { window?: Record<string, unknown> }
g.window = {
  electronAgentHost: {
    modeStatus: async () => ({
      phase: 'stable', mode: 'acp', reason: '', busy: false, active: { api: 0, agent: 0, acp: 0 },
      ownsLock: false, lock: null, canRecover: false,
    }),
  },
  electronAcp: fakeBridge,
}

async function main() {
  __resetMockStores()
  __resetTavernAcpSnapshot()
  await saveProviders([])

  // ---------- 1) 源码闸：跑团入口必须与酒馆其它入口同构 ----------
  {
    const src = fs.readFileSync(path.join(process.cwd(), 'src/lib/run/turn.ts'), 'utf8')
    ok('turn.ts 走 pickTavernChat（tavern-reply）', src.includes("pickTavernChat('tavern-reply'"))
    ok('turn.ts 走 resolveTavernChatProvider', src.includes('resolveTavernChatProvider('))
    ok('turn.ts 套独立归属包装', src.includes('withIndependentAttribution('))
    ok('turn.ts 不再直连 resolveTavernProvider', !src.includes('resolveTavernProvider'))
    ok('turn.ts 不再裸回退 chat', !/\?\?\s*chat\b/.test(src))
    const panel = fs.readFileSync(path.join(process.cwd(), 'src/components/tavern/RunPanel.tsx'), 'utf8')
    ok('RunPanel 向 runKpTurn 传取消信号', panel.includes('AbortController') && panel.includes("{ signal: ac.signal }"))
  }

  // ---------- 2) ACP-only 一轮真实入口 ----------
  {
    requests = []
    statusReady = true
    requiresConnection = false
    __resetTavernAcpSnapshot()
    setTavernAcpAsk(async () => true)
    generateImpl = async () => ({
      ok: true,
      text: '你撬开锁，抽屉里躺着一张潮湿的船票。\n' + MARK
        + '\n{"consequence":"锁被撬开","clue":{"text":"潮湿的船票","source":"取证"}}',
    })
    const r = await runKpTurn(newRun('ACP 跑团局', MODEL), '我搜查抽屉')
    ok('ACP-only 一轮能返回正文', r.reply.includes('潮湿的船票'), r.reply)
    ok('裁决解析并落线索', r.verdict?.consequence === '锁被撬开'
      && r.session.clues.some(c => c.text === '潮湿的船票'))
    ok('模型名取 Agent 名', r.modelName === '假 Agent', r.modelName)
    ok('未标记回退 API', r.fellBack === false)
    ok('请求走 tavern-reply 任务', requests.length === 1 && requests[0].task === 'tavern-reply',
      JSON.stringify(requests.map(x => x.task)))
    ok('发送文本含 KP 层与本轮检定', requests.length === 1
      && /守秘人（KP）/.test(requests[0].text) && /〖本轮检定〗/.test(requests[0].text))
    ok('检定写入行动流水', r.session.actions.length === 1 && typeof r.session.actions[0].roll === 'number')
  }

  // ---------- 3) 确认器未注入：明确报错，绝不回落 API ----------
  {
    requests = []
    __resetMockStores()
    __resetTavernAcpSnapshot()
    setTavernAcpAsk(null)
    let msg = ''
    try { await runKpTurn(newRun('无确认器局', MODEL), '我观察四周') } catch (e) { msg = (e as Error).message }
    ok('确认器未注入 ⇒ 抛错', msg.includes('外发确认尚未初始化'), msg)
    ok('未静默发出请求', requests.length === 0)
  }

  // ---------- 4) ACP 未就绪：明确指引连接已有会话 ----------
  {
    requests = []
    statusReady = false
    requiresConnection = true
    __resetTavernAcpSnapshot()
    setTavernAcpAsk(async () => true)
    let msg = ''
    try { await runKpTurn(newRun('未就绪局', MODEL), '我观察四周') } catch (e) { msg = (e as Error).message }
    ok('ACP 未就绪 ⇒ 指向「连接已有会话」', msg.includes('ACP 会话尚未就绪') && msg.includes('连接已有会话'), msg)
    ok('未就绪不发送请求', requests.length === 0)
    ok('未误导去切回 API 模式', !/切回 API 模式/.test(msg), msg)
    statusReady = true
    requiresConnection = false
    __resetTavernAcpSnapshot()
  }

  console.log(`\nrunAcpChannel: ${pass} passed, ${fail} failed`)
  if (fail) process.exit(1)
}

main()
