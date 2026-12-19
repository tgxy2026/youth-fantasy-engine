// ============ 跑团互动 · 规则包（4.0 · Phase C C-1）============
//
// 钉住：
//   ① 默认规则包 d20-lite 与 3.9.5 的 kp.ts 逐项等价（判定 / 归类 / 难度 / 掷骰 / KP 层逐字）；
//   ② 未知 id 回落默认、不抛；
//   ③ checkAction 的 kind / difficulty / roll / outcome / margin / label 自洽；
//   ④ 固定种子（session.seed）可复现，行动流水记录 seed；未开启则无 seed 字段。
import { __resetMockStores } from './mock-memory'
import { runKpTurn } from '../src/lib/run/turn'
import { newRun } from '../src/lib/run/store'
import {
  DEFAULT_DIFFICULTY, judgeOutcome, rollCheck, kindOf, difficultyFor, buildKpLayer,
} from '../src/lib/run/kp'
import { getRulePack, RULE_PACKS, DEFAULT_RULE_PACK_ID } from '../src/lib/run/rules'
import type { AIProvider } from '../src/lib/ai'
import type { RunSession } from '../src/lib/run/runTypes'

let pass = 0, fail = 0
function ok(name: string, cond: boolean, extra = '') {
  if (cond) { pass++; console.log(`PASS ${name}`) }
  else { fail++; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}

const MODEL = { providerId: 'fake' }
const FAKE_PROVIDER = { id: 'fake', model: 'fake-model', contextWindow: 32768 } as unknown as AIProvider
const fakeResolve = async () => ({ provider: FAKE_PROVIDER, fellBack: false })
const MARK = '〖裁决〗'

function makeChat(reply: string) {
  const seen = { system: '' }
  const chatFn = async (_cfg: AIProvider, msgs: { role: string; content: string }[]) => {
    seen.system = msgs[0].content
    return reply
  }
  return { seen, chatFn: chatFn as never }
}

async function main() {
  __resetMockStores()
  const pack = getRulePack()

  // ---------- 1) 默认包与注册表 ----------
  {
    ok('默认规则包 id 为 d20-lite', pack.id === 'd20-lite' && DEFAULT_RULE_PACK_ID === 'd20-lite', pack.id)
    ok('注册表含默认包', RULE_PACKS.some(p => p.id === pack.id))
    ok('缺省与显式 d20-lite 取到同一对象', getRulePack() === getRulePack('d20-lite'))
    ok('未知 id 回落默认、不抛', getRulePack('no-such-pack') === pack)
    ok('包带展示名与说明', pack.label.trim().length > 0 && pack.description.trim().length > 0)
    ok('schemaNotes 说清难度与结果档', /大成功/.test(pack.schemaNotes()) && /难度/.test(pack.schemaNotes()))
  }

  // ---------- 2) 与 3.9.5 逐项等价 ----------
  {
    let sameJudge = true
    for (let roll = 1; roll <= 100; roll += 7) {
      for (const d of [1, 30, 45, 60, 100]) {
        if (pack.judgeOutcome(roll, d) !== judgeOutcome(roll, d)) sameJudge = false
      }
    }
    ok('judgeOutcome 与旧实现全程一致', sameJudge)

    const samples = ['我观察四周', '问问他昨天在哪', '搜查抽屉', '撬开木箱', '……', '我看看墙上', '搜查这个房间']
    ok('kindOf 与旧实现逐条一致', samples.every(t => pack.kindOf(t) === kindOf(t)))
    ok('difficultyFor 与旧 DEFAULT_DIFFICULTY 一致',
      (['观察', '交谈', '取证', '其他'] as const).every(k => pack.difficultyFor(k) === DEFAULT_DIFFICULTY[k] && pack.difficultyFor(k) === difficultyFor(k)))
    ok('rollCheck 固定 rng 结果一致', (() => {
      const a = pack.rollCheck(50, () => 0.5)
      const b = rollCheck(50, () => 0.5)
      return a.roll === b.roll && a.outcome === b.outcome
    })())
    ok('outcomeTiers 四档齐全', pack.outcomeTiers.length === 4 && pack.outcomeTiers.every(t => !!t.outcome))
    ok('kinds 四类行动', pack.kinds.length === 4)
  }

  // ---------- 3) promptLayer 与 buildKpLayer 逐字一致 ----------
  {
    ok('空参数时 promptLayer 逐字等于 buildKpLayer', pack.promptLayer() === buildKpLayer())
    const opts = {
      companions: [{ charId: 'c1', name: '阿岚', stance: '欠你一条命', knows: ['码头的事'], canHelp: true }],
      pendingSecrets: ['上一任守钟人还活着'],
      clueCount: 2,
    }
    ok('带上下文时 promptLayer 逐字等于 buildKpLayer', pack.promptLayer(opts) === buildKpLayer(opts))
  }

  // ---------- 4) checkAction 自洽 ----------
  {
    const r = pack.checkAction({ text: '我搜查抽屉', rng: () => 0.49 })
    ok('归类为取证', r.kind === '取证', r.kind)
    ok('难度取默认 60', r.difficulty === 60, String(r.difficulty))
    ok('掷值 = floor(0.49×100)+1 = 50', r.roll === 50, String(r.roll))
    ok('结果与 judgeOutcome 一致且为擦边', r.outcome === judgeOutcome(50, 60) && r.outcome === '擦边', r.outcome)
    ok('margin = roll - difficulty = -10', r.margin === -10, String(r.margin))
    ok('label 同时含结果 / 掷值 / 难度', r.label.includes('擦边') && r.label.includes('50') && r.label.includes('60'), r.label)

    const hi = pack.checkAction({ text: '我观察四周', difficulty: 500, rng: () => 0.5 })
    ok('难度越界被钳回 100', hi.difficulty === 100, String(hi.difficulty))
    const bad = pack.checkAction({ text: '我观察四周', difficulty: Number.NaN, rng: () => 0.5 })
    ok('难度非数回落 45', bad.difficulty === 45, String(bad.difficulty))
    const preset = pack.checkAction({ text: '随便做点什么', kind: '交谈', difficulty: 30, rng: () => 0 })
    ok('可指定 kind 与 difficulty', preset.kind === '交谈' && preset.difficulty === 30 && preset.roll === 1)
  }

  // ---------- 5) 回合走规则包 + 固定种子可复现 ----------
  {
    const reply = '你翻开记录本。\n' + MARK + '\n{"consequence":"找到记录"}'
    const runOnce = async (seed?: number) => {
      const s0: RunSession = newRun('规则包局', MODEL)
      if (seed !== undefined) s0.seed = seed
      const { seen, chatFn } = makeChat(reply)
      const r = await runKpTurn(s0, '我搜查抽屉', {}, { chatFn, resolveProvider: fakeResolve })
      return { r, seen }
    }
    const a = await runOnce(20261216)
    const b = await runOnce(20261216)
    ok('同一固定种子两局掷值一致', a.r.check.roll === b.r.check.roll && a.r.check.outcome === b.r.check.outcome,
      `${a.r.check.roll}/${b.r.check.roll}`)
    ok('行动流水记录本轮 seed', a.r.session.actions[0].seed === 20261216, String(a.r.session.actions[0].seed))
    const c = await runOnce()
    ok('未开启固定种子时流水不带 seed 字段', !('seed' in c.r.session.actions[0]))
    // 第二轮种子 = seed + 已行动条数（持续推进且确定）
    const second = await runKpTurn(a.r.session, '我观察四周', {}, { chatFn: makeChat(reply).chatFn, resolveProvider: fakeResolve })
    ok('第二轮 seed = 首轮 seed + 1', second.session.actions[1].seed === 20261217, String(second.session.actions[1].seed))
    ok('提示词仍含 KP 主持层与本轮检定', /守秘人（KP）/.test(a.seen.system) && /〖本轮检定〗/.test(a.seen.system))

    // 未知规则包：回落默认，照常跑通
    const sUnknown: RunSession = { ...newRun('未知规则局', MODEL), rulePack: 'mystery-rules' }
    const { chatFn } = makeChat(reply)
    const u = await runKpTurn(sUnknown, '我搜查抽屉', {}, { chatFn, resolveProvider: fakeResolve })
    ok('未知规则包回落默认并跑通', u.reply.includes('记录本') && u.check.outcome === judgeOutcome(u.check.roll, u.check.difficulty),
      `${u.check.roll}/${u.check.difficulty}/${u.check.outcome}`)
  }

  console.log(`\nrunRules: ${pass} passed, ${fail} failed`)
  if (fail) process.exit(1)
}

main()
