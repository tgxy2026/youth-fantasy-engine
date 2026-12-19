// ============ 跑团互动 · 场景卡与模板（4.0 · Phase C C-2/C-5）============
//
// 钉住：
//   ① 3 个最小模板只给骨架（标题 / 前提 / 目标 / 幕结构），不含剧情裁决；
//   ② 校验规则（必填 / 长度上限 / 幕数上限）挡住提示词预算膨胀；
//   ③ 场景层只渲染 scenario，不重复地点 / 时间 / 在场（那些走既有 scene）；
//   ④ 回合接线：有时才出现、缺省整层不出现；scenario 与 scene 并存时不重复渲染。
import { __resetMockStores } from './mock-memory'
import { runKpTurn } from '../src/lib/run/turn'
import { newRun } from '../src/lib/run/store'
import {
  SCENARIO_TEMPLATES, cloneScenarioTemplate, cloneScenario, scenarioFromScript, validateScenario,
  parseActsText, actsToText, buildScenarioLayer,
} from '../src/lib/run/scenario'
import type { AIProvider } from '../src/lib/ai'
import type { RunScenario, RunSession } from '../src/lib/run/runTypes'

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

  // ---------- 1) 内置模板 ----------
  {
    ok('内置 3 个最小模板（调查 / 密室 / 追踪）', SCENARIO_TEMPLATES.length === 3)
    ok('模板 id 唯一', new Set(SCENARIO_TEMPLATES.map(t => t.id)).size === 3)
    ok('每个模板都通过校验', SCENARIO_TEMPLATES.every(t => validateScenario(t.scenario).length === 0),
      SCENARIO_TEMPLATES.map(t => `${t.id}:${validateScenario(t.scenario).join('/')}`).join('|'))
    ok('每个模板都有前提 / 目标 / 至少两幕', SCENARIO_TEMPLATES.every(t =>
      t.scenario.title.trim().length > 0 && t.scenario.premise.trim().length > 0
      && t.scenario.goal.trim().length > 0 && (t.scenario.acts?.length ?? 0) >= 2))

    const clone = cloneScenarioTemplate('investigate')!
    ok('cloneScenarioTemplate 返回深拷贝', clone !== SCENARIO_TEMPLATES[0].scenario && clone.acts !== SCENARIO_TEMPLATES[0].scenario.acts)
    clone.title = '被改掉'
    clone.acts![0].title = '被改掉'
    ok('改克隆体不污染模板常量', SCENARIO_TEMPLATES[0].scenario.title !== '被改掉'
      && SCENARIO_TEMPLATES[0].scenario.acts![0].title !== '被改掉')
    ok('未知模板 id 返回 null', cloneScenarioTemplate('no-such') === null)
    const src: RunScenario = { title: 'a', premise: 'b', goal: 'c' }
    const copy = cloneScenario(src)
    copy.title = 'z'
    ok('cloneScenario 不共享引用', src.title === 'a')
  }

  // ---------- 2) 校验与文本往返 ----------
  {
    const emptyErrs = validateScenario({ title: '', premise: '', goal: '' })
    ok('空场景卡报三条必填错误', emptyErrs.length === 3 && emptyErrs.some(e => e.includes('标题'))
      && emptyErrs.some(e => e.includes('前提')) && emptyErrs.some(e => e.includes('目标')), emptyErrs.join('；'))
    ok('超长标题被拦（≤60）', validateScenario({ title: '字'.repeat(61), premise: 'p', goal: 'g' }).some(e => e.includes('标题')))
    ok('超长前提被拦（≤600）', validateScenario({ title: 't', premise: '字'.repeat(601), goal: 'g' }).some(e => e.includes('前提')))
    ok('超长目标被拦（≤300）', validateScenario({ title: 't', premise: 'p', goal: '字'.repeat(301) }).some(e => e.includes('目标')))
    const manyActs = Array.from({ length: 7 }, (_, i) => ({ title: `第${i}幕`, purpose: '' }))
    ok('超过 6 幕被拦', validateScenario({ title: 't', premise: 'p', goal: 'g', acts: manyActs }).some(e => e.includes('幕')))
    ok('空幕标题被拦', validateScenario({ title: 't', premise: 'p', goal: 'g', acts: [{ title: ' ', purpose: 'x' }] }).some(e => e.includes('缺标题')))

    const acts = parseActsText('接案｜拿到第一手线索\n\n追查 | 走访街坊\n收尾')
    ok('幕文本解析：支持全角 / 半角竖线并忽略空行', acts.length === 3 && acts[0].title === '接案'
      && acts[0].purpose === '拿到第一手线索' && acts[1].purpose === '走访街坊' && acts[2].purpose === '')
    ok('actsToText 与 parseActsText 往返一致', actsToText(acts).split('\n').length === 3
      && parseActsText(actsToText(acts))[0].purpose === '拿到第一手线索')

    const fromScript = scenarioFromScript({ name: '雾港夜话', situation: '雨夜的码头', goal: '找到走失的船' })
    ok('从剧本转骨架：取名称 / 情境 / 目标', fromScript.title === '雾港夜话' && fromScript.premise === '雨夜的码头'
      && fromScript.goal === '找到走失的船' && !fromScript.acts)
    ok('剧本名为空有占位', scenarioFromScript({ name: '  ', situation: '', goal: '' }).title === '未命名剧本')
  }

  // ---------- 3) 场景层渲染 ----------
  {
    ok('无场景卡 ⇒ 空串', buildScenarioLayer(undefined) === '' && buildScenarioLayer(null) === '')
    ok('空白场景卡 ⇒ 空串', buildScenarioLayer({ title: ' ', premise: '', goal: '' }) === '')
    const tpl = SCENARIO_TEMPLATES[0].scenario
    const layer = buildScenarioLayer(tpl)
    ok('场景层含标题 / 前提 / 目标 / 幕结构', layer.includes('〖这一幕（场景卡）〗') && layer.includes(`标题：${tpl.title}`)
      && layer.includes(`前提：${tpl.premise}`) && layer.includes(`目标：${tpl.goal}`) && layer.includes('幕结构：'))
    ok('场景层不重复地点 / 时间 / 在场（那是 scene 的活）',
      !layer.includes('地点：') && !layer.includes('时间：') && !layer.includes('在场：'))
    const big: RunScenario = {
      title: '字'.repeat(60),
      premise: '字'.repeat(600),
      goal: '字'.repeat(300),
      acts: Array.from({ length: 6 }, () => ({ title: '字'.repeat(40), purpose: '字'.repeat(200) })),
    }
    ok('最大合法场景卡仍在预算内（场景层 < 3000 字）', validateScenario(big).length === 0 && buildScenarioLayer(big).length < 3000,
      String(buildScenarioLayer(big).length))
  }

  // ---------- 4) 回合接线 ----------
  {
    const reply = '你推开吱呀作响的门。\n' + MARK + '\n{"consequence":"你进了屋"}'
    const scenario: RunScenario = {
      title: '雨夜寻人', premise: '码头有人失踪。', goal: '天亮前找到他。',
      acts: [{ title: '问询', purpose: '走访船工' }, { title: '对质', purpose: '面对船主' }],
    }
    const withScenario: RunSession = { ...newRun('场景局', MODEL), scenario }
    const a = makeChat(reply)
    await runKpTurn(withScenario, '我观察四周', {}, { chatFn: a.chatFn, resolveProvider: fakeResolve })
    ok('有场景卡 ⇒ system 出现场景层', a.seen.system.includes('〖这一幕（场景卡）〗')
      && a.seen.system.includes('标题：雨夜寻人') && a.seen.system.includes('幕结构：') && a.seen.system.includes('问询'))

    const without = makeChat(reply)
    await runKpTurn(newRun('无场景局', MODEL), '我观察四周', {}, { chatFn: without.chatFn, resolveProvider: fakeResolve })
    ok('无场景卡 ⇒ system 不出现场景层', !without.seen.system.includes('〖这一幕（场景卡）〗'))

    const both: RunSession = {
      ...withScenario,
      scene: { place: '码头', time: '雨夜', present: ['阿岚'], description: '雾气很重' },
    }
    const b = makeChat(reply)
    await runKpTurn(both, '我观察四周', {}, { chatFn: b.chatFn, resolveProvider: fakeResolve })
    ok('场景卡与既有 scene 并存时各渲染一次', b.seen.system.includes('〖这一幕（场景卡）〗')
      && b.seen.system.includes('地点：码头') && b.seen.system.includes('时间：雨夜')
      && b.seen.system.includes('在场：阿岚') && (b.seen.system.match(/地点：码头/g) ?? []).length === 1)
  }

  console.log(`\nrunScenario: ${pass} passed, ${fail} failed`)
  if (fail) process.exit(1)
}

main()
