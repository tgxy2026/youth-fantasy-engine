// ============ 一键拆书并发/试抽与场景节拍分段写作（3.9.2 Phase 1） ============
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  isLocalEndpoint,
  resolveBookBreakConcurrency,
  isRateLimitReason,
  collectKnownEntityNames,
  runBoundedPool,
} from '../src/lib/bookbreak/concurrency'
import { planSceneBeats } from '../src/lib/outline/sceneBeatDraft'

let pass = 0
let fail = 0
function ok(name: string, cond: boolean, extra = '') {
  if (cond) {
    pass++
    console.log(`PASS ${name}`)
  } else {
    fail++
    console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`)
  }
}

async function main() {
  // ---------- 1. W1-1 端点判定与并发上限 ----------
  ok('isLocalEndpoint 识别 localhost', isLocalEndpoint('http://localhost:11434/v1'))
  ok('isLocalEndpoint 识别 127.0.0.1', isLocalEndpoint('http://127.0.0.1:8080/v1'))
  ok('isLocalEndpoint 识别 IPv6 ::1', isLocalEndpoint('http://[::1]:8000/v1'))
  ok('isLocalEndpoint 识别 0.0.0.0', isLocalEndpoint('http://0.0.0.0:1234'))
  ok('isLocalEndpoint 放行远端云端 URL', !isLocalEndpoint('https://api.deepseek.com/v1'))
  ok('isLocalEndpoint 空值返回 false', !isLocalEndpoint(undefined))

  ok(
    'ACP 通道强制锁 1 并发',
    resolveBookBreakConcurrency({ acp: true, baseUrl: 'https://api.openai.com/v1', requested: 3 }) === 1,
  )
  ok(
    '本地端点强制锁 1 并发',
    resolveBookBreakConcurrency({ acp: false, baseUrl: 'http://127.0.0.1:11434/v1', requested: 3 }) === 1,
  )
  ok(
    '远端端点默认 2 并发',
    resolveBookBreakConcurrency({ baseUrl: 'https://api.openai.com/v1' }) === 2,
  )
  ok(
    '远端端点 clamp 到 [1, 3]',
    resolveBookBreakConcurrency({ baseUrl: 'https://api.openai.com/v1', requested: 10 }) === 3 &&
      resolveBookBreakConcurrency({ baseUrl: 'https://api.openai.com/v1', requested: 0 }) === 1,
  )

  ok('isRateLimitReason 识别 429 / rate limit / quota', isRateLimitReason('HTTP 429 Too Many Requests'))
  ok('isRateLimitReason 不误报普通解析失败', !isRateLimitReason('json parse failed'))

  // ---------- 2. W1-1 已知专名聚合 ----------
  const sampleBatches = [
    {
      entities: [
        { name: '陈渊', aliases: ['阿渊', '小陈', '忽略第三别名', '陈渊'] },
        { name: '白玉京', aliases: [] },
      ],
    },
    {
      entities: [
        { name: '陈渊', aliases: ['重复主角'] },
        { name: '萧景行', aliases: ['白玉京', '萧世子'] },
      ],
    },
  ]
  const names = collectKnownEntityNames(sampleBatches, 80)
  ok(
    'collectKnownEntityNames 去重规范名且跳过与规范名冲突的别名',
    names.length === 3 &&
      names[0] === '陈渊（阿渊/小陈）' &&
      names[1] === '白玉京' &&
      names[2] === '萧景行（萧世子）',
    JSON.stringify(names),
  )
  const manyBatches = [
    {
      entities: Array.from({ length: 120 }, (_, i) => ({ name: `角色${i}` })),
    },
  ]
  ok('collectKnownEntityNames 严格受限于 80 条上限', collectKnownEntityNames(manyBatches, 80).length === 80)

  // ---------- 3. W1-1 有界并发池 + 限流退避 + AbortSignal ----------
  {
    let inFlight = 0
    let maxObserved = 0
    const seen: number[] = []
    const res = await runBoundedPool([0, 1, 2, 3, 4, 5], 2, async item => {
      inFlight++
      if (inFlight > maxObserved) maxObserved = inFlight
      await new Promise(r => setTimeout(r, 12))
      seen.push(item)
      inFlight--
    })
    ok(
      'runBoundedPool 保持上限 2 并发且完整执行',
      maxObserved === 2 && seen.length === 6 && !res.backedOff && res.finalConcurrency === 2,
      `max=${maxObserved}, seen=${seen.length}, res=${JSON.stringify(res)}`,
    )
  }

  {
    let inFlight = 0
    let maxAfterBackoff = 0
    let hitRateLimit = false
    const res = await runBoundedPool([0, 1, 2, 3, 4], 3, async item => {
      inFlight++
      if (hitRateLimit && inFlight > maxAfterBackoff) maxAfterBackoff = inFlight
      await new Promise(r => setTimeout(r, 8))
      const trigger = item === 0
      if (trigger) hitRateLimit = true
      inFlight--
      return trigger ? { rateLimited: true } : undefined
    })
    ok(
      'runBoundedPool 遇限流标记退避为 1 并发',
      res.backedOff && res.finalConcurrency === 1 && maxAfterBackoff <= 1,
      JSON.stringify({ res, maxAfterBackoff }),
    )
  }

  {
    const ac = new AbortController()
    const started: number[] = []
    await runBoundedPool(
      [0, 1, 2, 3, 4],
      2,
      async item => {
        started.push(item)
        if (item === 0) ac.abort()
        await new Promise(r => setTimeout(r, 10))
      },
      ac.signal,
    )
    ok('runBoundedPool 支持 AbortSignal 停止后续派发', started.length <= 2, JSON.stringify(started))
  }

  {
    let rejectedMsg = ''
    try {
      await runBoundedPool([0, 1], 2, item => {
        if (item === 0) throw new Error('sync-boom')
        return Promise.resolve()
      })
    } catch (e) {
      rejectedMsg = e instanceof Error ? e.message : String(e)
    }
    ok('runBoundedPool 捕获 worker 同步异常并拒绝（不永久挂起）', rejectedMsg === 'sync-boom', rejectedMsg)
  }

  // ---------- 4. W2-1 场景节拍拆分与字数守恒 ----------
  {
    const multi = planSceneBeats('1. 黑市暗探\n2. 街口围堵\n3. 断尾求生', 3001)
    const sum = multi.reduce((acc, b) => acc + b.targetWords, 0)
    ok(
      'planSceneBeats 多条细纲拆为对应节拍且字数守恒',
      multi.length === 3 && sum === 3001 && multi[0].goal.includes('黑市暗探') && multi[2].index === 3,
      JSON.stringify(multi),
    )
  }

  {
    const single = planSceneBeats('主角潜入拍卖场夺取残卷', 2850)
    const sum = single.reduce((acc, b) => acc + b.targetWords, 0)
    ok(
      'planSceneBeats 单句细纲退回 3 拍并带 0.3/0.4/0.3 权重与字数守恒',
      single.length === 3 &&
        sum === 2850 &&
        single[0].goal.includes('主角潜入拍卖场夺取残卷') &&
        single[1].targetWords > single[0].targetWords,
      JSON.stringify(single),
    )
  }

  // ---------- 5. W1-3 / W2-1 源码接线契约 ----------
  const root = process.cwd()
  const read = (rel: string) => readFileSync(resolve(root, rel), 'utf8')

  const runSrc = read('src/lib/bookbreak/run.ts')
  const panelSrc = read('src/components/bookbreak/BookBreakPanel.tsx')
  const barSrc = read('src/components/bookbreak/BookBreakRunBar.tsx')
  ok(
    'W1-3 试抽前 3 章参数接线完整且未污染续跑指纹',
    runSrc.includes('dryRunUnits?: number') &&
      panelSrc.includes('dryRunUnits: 3') &&
      barSrc.includes('试抽前 3 章') &&
      !runSrc.match(/bookBreakResumeKey\s*\([^)]*dryRunUnits/),
  )

  const sessionTypesSrc = read('src/lib/creative/sessionTypes.ts')
  const creativeSessionSrc = read('src/lib/creative/creativeSession.ts')
  const workflowSrc = read('src/lib/ai/aiWorkflow.ts')
  const autoContinueSrc = read('src/lib/outline/autoContinue.ts')
  const setupSrc = read('src/components/creative/CreativeSetupSection.tsx')
  ok(
    'W2-1 beatMode 全链路接线与默认关闭 + 节拍持久化',
    sessionTypesSrc.includes('beatMode?: boolean') &&
      sessionTypesSrc.includes('beatMode: false') &&
      creativeSessionSrc.includes('inp.beatMode ? { beatMode: true } : {}') &&
      workflowSrc.includes('opts.beatMode ? { beatMode: true } : {}') &&
      autoContinueSrc.includes('generateChapterByBeats') &&
      autoContinueSrc.includes('mutateChapterBeats') &&
      setupSrc.includes('场景节拍分段精写'),
  )

  console.log(`\n—— bookbreakWorkflow 用例结束：${pass} 通过 / ${fail} 失败`)
  if (fail) process.exit(1)
}

void main()
