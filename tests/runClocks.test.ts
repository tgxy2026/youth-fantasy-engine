// ============ 跑团互动 · 进度时钟与 NPC 议程（4.0 · Phase C C-2/C-3/C-4）============
//
// 钉住：
//   ① 时钟 / 议程的纯函数：白名单、每轮 ±1 限幅、满格不自动改结局、无变化返回原对象；
//   ② 提示词层：有时才出现，含可用 id 清单；缺省整层不出现（3.9.5 prompt 兼容）；
//   ③ 回合接线：裁决里的 clockDeltas / agendaDeltas 由系统统一应用；
//      取消 / 无裁决 / 未知 id / 超限增量都不推进。
import { __resetMockStores } from './mock-memory'
import { runKpTurn } from '../src/lib/run/turn'
import { newRun } from '../src/lib/run/store'
import {
  CLOCK_KINDS, CLOCK_SEGMENTS, CLOCK_KIND_LABELS, normalizeClockSegments, createClock,
  clampClockDelta, addClock, updateClock, dropClock, fullClockIds, applyClockDeltas,
  buildClocksLayer, clockFillText,
} from '../src/lib/run/clocks'
import {
  AGENDA_MAX_PROGRESS, createAgenda, addAgenda, updateAgenda, dropAgenda, applyAgendaDeltas, buildAgendasLayer,
} from '../src/lib/run/agendas'
import { parseKpVerdict } from '../src/lib/run/kp'
import type { AIProvider } from '../src/lib/ai'
import type { RunClock, RunEnding, RunSession } from '../src/lib/run/runTypes'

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

const CLOCK_FIX: RunClock = { id: 'c1', name: '火势', segments: 4, filled: 1, kind: 'danger', note: '仓库随时可能塌' }

async function main() {
  __resetMockStores()

  // ---------- 1) 时钟纯函数 ----------
  {
    ok('格数档位为 4/6/8', CLOCK_SEGMENTS.join(',') === '4,6,8')
    ok('类型三档且都有中文标签', CLOCK_KINDS.length === 3 && CLOCK_KINDS.every(k => !!CLOCK_KIND_LABELS[k]))
    ok('格数就近归一到档位（等距取较小档）', normalizeClockSegments(3) === 4 && normalizeClockSegments(7) === 6 && normalizeClockSegments(9) === 8 && normalizeClockSegments(Number.NaN) === 4)
    ok('名称为空不能创建时钟', createClock({ name: '   ' }) === null)
    const c = createClock({ name: '阴谋', segments: 6, kind: 'villain', note: '教团' })!
    ok('新建时钟默认 filled=0 并带 id / 类型 / 备注', !!c.id && c.filled === 0 && c.segments === 6 && c.kind === 'villain' && c.note === '教团')
    ok('单轮增量限幅 -1..1', clampClockDelta(5) === 1 && clampClockDelta(-9) === -1 && clampClockDelta(Number.NaN) === 0)

    const s0: RunSession = { ...newRun('时钟局', MODEL), clocks: [CLOCK_FIX] }
    const r1 = applyClockDeltas(s0, [{ id: 'c1', delta: 5 }])
    ok('超限增量被钳到 +1', r1.session.clocks![0].filled === 2 && r1.applied[0]?.delta === 1, JSON.stringify(r1.applied))
    ok('同一 id 多条合并后仍最多 ±1', applyClockDeltas(s0, [{ id: 'c1', delta: 1 }, { id: 'c1', delta: 1 }]).session.clocks![0].filled === 2)
    const rUnk = applyClockDeltas(s0, [{ id: 'ghost', delta: 1 }])
    ok('未知 id 不推进并回报 unknownIds', rUnk.session === s0 && rUnk.unknownIds.includes('ghost') && rUnk.applied.length === 0)
    ok('零增量 / 空数组原样返回同一对象', applyClockDeltas(s0, []).session === s0 && applyClockDeltas(s0, [{ id: 'c1', delta: 0 }]).session === s0)
    const fullClock: RunClock = { ...CLOCK_FIX, filled: 4 }
    const sFull: RunSession = { ...s0, clocks: [fullClock] }
    const rFull = applyClockDeltas(sFull, [{ id: 'c1', delta: 1 }])
    ok('满格再加不加穿、不产生 applied', rFull.session.clocks![0].filled === 4 && rFull.applied.length === 0)
    ok('时钟推进不改结局字段', r1.session.endings === s0.endings)
    ok('fullClockIds 只列满格', fullClockIds([CLOCK_FIX, fullClock]).join(',') === 'c1')
    ok('updateClock 改 filled 时钳在 0..segments', updateClock([CLOCK_FIX], 'c1', { filled: 99 })[0].filled === 4
      && updateClock([CLOCK_FIX], 'c1', { filled: -3 })[0].filled === 0)
    ok('dropClock / addClock 生效', addClock([], CLOCK_FIX).length === 1 && dropClock([CLOCK_FIX], 'c1').length === 0)
    ok('clockFillText 输出 已填/总数', clockFillText(CLOCK_FIX) === '1/4')
    ok('时钟提示词层：空则空串', buildClocksLayer(undefined) === '' && buildClocksLayer([]) === '')
    const layer = buildClocksLayer([CLOCK_FIX, fullClock])
    ok('时钟提示词层：含名称 / 类型 / 格数 / 备注 / id 用法', layer.includes('火势') && layer.includes('威胁推进')
      && layer.includes('1/4') && layer.includes('仓库随时可能塌') && layer.includes('clockDeltas') && layer.includes('已满'))
  }

  // ---------- 2) 议程纯函数 ----------
  {
    ok('行动者或目标为空不能建议程', createAgenda({ actor: '', goal: 'x' }) === null && createAgenda({ actor: 'x', goal: ' ' }) === null)
    const a = createAgenda({ actor: '阿岚', goal: '拿到账本' })!
    ok('新建议程 progress=0 且未完成', !!a.id && a.progress === 0 && a.done === false)
    ok('updateAgenda 进度钳在 0..10', updateAgenda([a], a.id, { progress: 99 })[0].progress === AGENDA_MAX_PROGRESS
      && updateAgenda([a], a.id, { progress: -5 })[0].progress === 0)
    ok('addAgenda / dropAgenda 生效', addAgenda([], a).length === 1 && dropAgenda([a], a.id).length === 0)

    const s0: RunSession = { ...newRun('议程局', MODEL), agendas: [a] }
    const r1 = applyAgendaDeltas(s0, [{ id: a.id, delta: 9 }])
    ok('议程单轮增量钳到 +1', r1.session.agendas![0].progress === 1 && r1.applied[0]?.delta === 1)
    const rDone = applyAgendaDeltas(s0, [{ id: a.id, delta: 1, done: true }])
    ok('done 可显式标记', rDone.session.agendas![0].done === true && rDone.session.agendas![0].progress === 1)
    const rUnk = applyAgendaDeltas(s0, [{ id: 'ghost', delta: 1 }])
    ok('未知议程 id 忽略并回报', rUnk.session === s0 && rUnk.unknownIds.includes('ghost'))
    const maxed = { ...a, progress: AGENDA_MAX_PROGRESS }
    const rMax = applyAgendaDeltas({ ...s0, agendas: [maxed] }, [{ id: a.id, delta: 1 }])
    ok('进度到 10 不再增长且不自动完成', rMax.session.agendas![0].progress === 10 && rMax.session.agendas![0].done === false)
    ok('议程提示词层空则空串', buildAgendasLayer(undefined) === '' && buildAgendasLayer([]) === '')
    const layer = buildAgendasLayer([a, { ...a, progress: 3, done: true }])
    ok('议程提示词层含行动者 / 目标 / 进度 / 状态 / id 用法', layer.includes('阿岚') && layer.includes('拿到账本')
      && layer.includes('3/10') && layer.includes('已完成') && layer.includes('agendaDeltas'))
  }

  // ---------- 3) 裁决解析的作用域过滤 ----------
  {
    const raw = '{"consequence":"推进","clockDeltas":[{"id":"c1","delta":3},{"id":"nope","delta":1}],"agendaDeltas":[{"id":"a1","delta":-5,"done":true}]}'
    const v = parseKpVerdict(raw, { clockIds: ['c1'], agendaIds: ['a1'] })
    ok('clockDeltas 只保留白名单 id 且限幅 +1',
      !!v && v.clockDeltas?.length === 1 && v.clockDeltas[0].id === 'c1' && v.clockDeltas[0].delta === 1,
      JSON.stringify(v?.clockDeltas))
    ok('agendaDeltas 限幅 -1 且保留 done',
      !!v && v.agendaDeltas?.length === 1 && v.agendaDeltas[0].delta === -1 && v.agendaDeltas[0].done === true,
      JSON.stringify(v?.agendaDeltas))
    const noScope = parseKpVerdict(raw)
    ok('不传作用域时仍只做数值限幅（兼容旧调用）', !!noScope && (noScope.clockDeltas?.length ?? 0) === 2)
    ok('只有 clockDeltas 的裁决也算有效裁决', (() => {
      const only = parseKpVerdict('{"clockDeltas":[{"id":"c1","delta":1}]}')
      return !!only && only.consequence === '' && only.clockDeltas?.[0].delta === 1
    })())
  }

  // ---------- 4) 回合接线 ----------
  {
    const agenda = createAgenda({ actor: '阿岚', goal: '拿到账本' })!
    const withNew: RunSession = {
      ...newRun('推进局', MODEL),
      clocks: [CLOCK_FIX],
      agendas: [agenda],
    }
    const reply = '火苗舔上了货架。\n' + MARK + '\n' + JSON.stringify({
      consequence: '火势扩大', clockDeltas: [{ id: 'c1', delta: 3 }, { id: 'ghost', delta: 1 }],
      agendaDeltas: [{ id: agenda.id, delta: 2, done: true }],
    })
    const { seen, chatFn } = makeChat(reply)
    const r = await runKpTurn(withNew, '我搜查抽屉', {}, { chatFn, resolveProvider: fakeResolve })
    ok('时钟按裁决推进 +1', r.session.clocks![0].filled === 2, String(r.session.clocks![0].filled))
    ok('未知时钟 id 不影响进度', r.session.clocks![0].filled === 2)
    ok('议程按裁决推进 +1 并标记完成', r.session.agendas![0].progress === 1 && r.session.agendas![0].done === true)
    ok('提示词含时钟层 / 议程层 / 可用 id 清单', seen.system.includes('〖进度时钟') && seen.system.includes('可用时钟（id=名称）：c1=火势')
      && seen.system.includes('〖NPC / 势力议程') && seen.system.includes(`可用议程（id=行动者→目标）：${agenda.id}=阿岚→拿到账本`))
    ok('提示词输出契约带 clockDeltas / agendaDeltas 字段', seen.system.includes('"clockDeltas"') && seen.system.includes('"agendaDeltas"'))

    // 满格不自动改结局
    const ending: RunEnding = { id: 'e1', name: '大火', condition: {}, reached: false }
    const fullS: RunSession = {
      ...newRun('满格局', MODEL),
      clocks: [{ ...CLOCK_FIX, filled: 4 }],
      endings: [ending],
    }
    const fullReply = '火势吞没了仓库。\n' + MARK + '\n{"consequence":"火势到顶","clockDeltas":[{"id":"c1","delta":1}]}'
    const fullRes = await runKpTurn(fullS, '我观察四周', {}, { chatFn: makeChat(fullReply).chatFn, resolveProvider: fakeResolve })
    ok('满格后再推进仍停在满格且不改结局', fullRes.session.clocks![0].filled === 4 && fullRes.session.endings[0].reached === false)

    // 取消：绝不推进
    const cancelFn = (async () => { const e = new Error('cancelled'); e.name = 'AICancelled'; throw e }) as never
    const cancelRes = await runKpTurn(withNew, '我搜查抽屉', {}, { chatFn: cancelFn, resolveProvider: fakeResolve })
    ok('取消不推进时钟', cancelRes.cancelled && cancelRes.session.clocks![0].filled === 1)
    ok('取消不推进议程', cancelRes.session.agendas![0].progress === 0 && cancelRes.session.agendas![0].done === false)

    // 无裁决（没有哨兵）也不推进
    const noVerdict = await runKpTurn(withNew, '我搜查抽屉', {}, { chatFn: makeChat('只有叙述，没有裁决。').chatFn, resolveProvider: fakeResolve })
    ok('无裁决不推进时钟 / 议程', noVerdict.verdict === null && noVerdict.session.clocks![0].filled === 1
      && noVerdict.session.agendas![0].progress === 0)

    // 旧局（无新字段）：prompt 不出现新层与新字段（3.9.5 兼容）
    const legacy = newRun('旧局', MODEL)
    const legacyPrompt = makeChat('结局。\n' + MARK + '\n{"consequence":"没事发生"}')
    await runKpTurn(legacy, '我观察四周', {}, { chatFn: legacyPrompt.chatFn, resolveProvider: fakeResolve })
    ok('无时钟 / 议程时 prompt 不出现新层',
      !legacyPrompt.seen.system.includes('〖进度时钟') && !legacyPrompt.seen.system.includes('〖NPC / 势力议程')
      && !legacyPrompt.seen.system.includes('clockDeltas') && !legacyPrompt.seen.system.includes('agendaDeltas'))
  }

  console.log(`\nrunClocks: ${pass} passed, ${fail} failed`)
  if (fail) process.exit(1)
}

main()
