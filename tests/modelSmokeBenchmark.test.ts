// 3.9.0 · 模型实战体检（C2）纯逻辑测试：只用 dev、指标、取消不污染缓存、无违禁话术。
import fs from 'node:fs'
import path from 'node:path'
import {
  SMOKE_CASES, SMOKE_NOTICE, countDeAiTells, devOnlyProblems, runModelSmokeBenchmark,
  loadSmokeRecord, persistSmokeRecord, clearSmokeRecords, type SmokeTarget,
} from '../src/lib/ai/modelSmokeBenchmark'
import { EVAL_SCENARIOS_335 } from '../src/lib/ai/evalDatasets335'
import { __resetMockStores, memoryOps } from './mock-memory'

let pass = 0, fail = 0
function ok(name: string, cond: boolean, extra = '') {
  if (cond) { pass++; console.log(`PASS ${name}`) }
  else { fail++; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}

const target: SmokeTarget = {
  endpoint: 'https://api.example.com/v1',
  modelId: 'synthetic-model',
  protocol: 'openai',
  configFingerprint: 'cfg-1',
}

function fakeChat(seen: string[]) {
  return async (input: Parameters<Parameters<typeof runModelSmokeBenchmark>[0]['chat']>[0]) => {
    seen.push(`${input.caseId}:${input.scenarioId}`)
    if (input.caseId === 'continuation') {
      return { text: '陈渊收回手，长老沉默片刻，只留下一句废脉的判词。', ttftMs: 40 }
    }
    return { text: '{"characters":[{"name":"苏挽月","role":"执行董事"},{"name":"林深","role":"精算师"}]}', ttftMs: 30 }
  }
}

async function main() {
  ok('体检用例全部来自 dev 开发集', devOnlyProblems().length === 0, devOnlyProblems().join('; '))
  ok('体检恰好 2 个用例', SMOKE_CASES.length === 2, String(SMOKE_CASES.length))
  ok('用例场景均存在于 dev 且不碰 holdout', SMOKE_CASES.every(item => {
    const scenario = EVAL_SCENARIOS_335.find(s => s.id === item.scenarioId)
    return scenario?.set === 'dev' && !item.scenarioId.startsWith('E-HLD-')
  }))

  // 套话统计
  ok('套话统计能识别一级词与二级词', countDeAiTells('他缓缓抬头，嘴角勾起一抹笑，仿佛一切如常。') >= 3, String(countDeAiTells('他缓缓抬头，嘴角勾起一抹笑，仿佛一切如常。')))
  ok('干净文本套话为 0', countDeAiTells('他把碗放下，起身出门。') === 0)

  // 正常跑：指标与缓存记录
  {
    const seen: string[] = []
    let clock = 0
    const result = await runModelSmokeBenchmark({
      chat: fakeChat(seen), target, now: () => { clock += 100; return clock },
    })
    ok('体检成功', result.state === 'ok', JSON.stringify(result).slice(0, 300))
    ok('只请求 dev 用例', seen.length === 2 && seen.every(item => !item.includes('E-HLD-')), seen.join(','))
    ok('两个用例都完成', result.cases.length === 2 && result.cases.every(item => item.state === 'ok'))
    const continuation = result.cases.find(item => item.id === 'continuation')?.metrics
    const extract = result.cases.find(item => item.id === 'json-extract')?.metrics
    ok('续写指标：TTFT / 总耗时 / 速度', !!continuation && continuation.ttftMs === 40 && continuation.totalMs === 100 && continuation.charsPerSec > 0, JSON.stringify(continuation))
    ok('续写关键词遵循度为 100%', continuation?.keywordHitRate === 1, JSON.stringify(continuation))
    ok('JSON 抽取一次解析通过', extract?.jsonPass === true, JSON.stringify(extract))
    ok('干净输出套话为 0', continuation?.deAiTellCount === 0 && extract?.deAiTellCount === 0)
    ok('成功结果带可缓存记录', !!result.record && result.record.key.length > 0 && result.record.summary.jsonPass === true)
    ok('缓存记录不包含正文', !JSON.stringify(result.record).includes('陈渊收回手'))
  }

  // 取消：不产生记录
  {
    const controller = new AbortController()
    const pending = runModelSmokeBenchmark({
      chat: input => new Promise((_, reject) => {
        input.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
      }),
      signal: controller.signal,
      target,
    })
    controller.abort()
    const result = await pending
    ok('取消返回 aborted 且不产生缓存记录', result.state === 'aborted' && !result.record, JSON.stringify(result))
  }

  // 超时：不产生记录
  {
    const result = await runModelSmokeBenchmark({
      chat: input => new Promise((_, reject) => {
        input.signal.addEventListener('abort', () => reject(new Error('timeout')), { once: true })
      }),
      timeoutMs: 30,
      target,
    })
    ok('超时返回 aborted 且不产生缓存记录', result.state === 'aborted' && !result.record, JSON.stringify(result))
  }

  // 失败：不产生记录
  {
    const result = await runModelSmokeBenchmark({
      chat: async () => { throw new Error('synthetic failure') },
      target,
    })
    ok('异常返回 failed 且不产生缓存记录', result.state === 'failed' && !result.record && result.message.includes('synthetic failure'), JSON.stringify(result))
  }

  // 缓存按端点 + 模型 + 指纹隔离，可单独清除
  {
    __resetMockStores()
    const seen: string[] = []
    let clock = 0
    const result = await runModelSmokeBenchmark({ chat: fakeChat(seen), target, now: () => { clock += 100; return clock } })
    ok('缓存测试先拿到成功记录', result.state === 'ok' && !!result.record)
    if (result.record) {
      await persistSmokeRecord(result.record, memoryOps)
      const withinTtl = result.record.at + 1000
      const hit = await loadSmokeRecord(target, memoryOps, withinTtl)
      const miss = await loadSmokeRecord({ ...target, modelId: 'other-model' }, memoryOps, withinTtl)
      ok('同目标能读到缓存', hit?.key === result.record.key && hit?.summary.jsonPass === true)
      ok('换模型不命中缓存', miss === null)
      const removed = await clearSmokeRecords(memoryOps)
      ok('缓存可单独清除', removed >= 1 && await loadSmokeRecord(target, memoryOps, withinTtl) === null, String(removed))
    }
  }

  // 文案红线：不得出现检测 / 通过率话术
  {
    const text = [SMOKE_NOTICE, ...SMOKE_CASES.map(item => `${item.system}\n${item.user}`)].join('\n')
    for (const bad of ['过检测', '降 AI 率', '降低AI率', '绕过检测', '检测率']) {
      ok(`体检文案不含「${bad}」`, !text.includes(bad))
    }
    const source = fs.readFileSync(path.resolve('src/lib/ai/modelSmokeBenchmark.ts'), 'utf8')
    ok('源码不含违禁检测话术', !['过检测', '降 AI 率', '绕过检测'].some(word => source.includes(word)))
  }

  console.log(`\nmodelSmokeBenchmark: ${pass} passed, ${fail} failed`)
  if (fail > 0) process.exitCode = 1
}

void main()
