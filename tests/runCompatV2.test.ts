// ============ 跑团互动 · 4.0 兼容边界（Phase C C-2/C-4）============
//
// 钉住 4.0 升版最容易砸的几件事：
//   ① newRun 不预填新字段（旧版流程字节等价）；
//   ② 保存 / 读取走对象展开：新字段与未知字段都不被裁剪；
//   ③ 旧局（3.9.5 形状）能直接续跑，不会因为缺新字段崩；
//   ④ 检查点快照覆盖新字段，旧检查点缺字段时回滚不炸、按缺省还原，撤销可找回；
//   ⑤ aiDataSources['tavern-run'] 与实际注入的 prompt 字段同步。
import { __resetMockStores } from './mock-memory'
import {
  newRun, saveRun, getRun, addRunCheckpoint, rollbackRunToCheckpoint, undoRunRollback,
  type RunSessionWithUndo,
} from '../src/lib/run/store'
import { runKpTurn } from '../src/lib/run/turn'
import { createClock } from '../src/lib/run/clocks'
import { createAgenda } from '../src/lib/run/agendas'
import { createFact } from '../src/lib/run/facts'
import { sourcesOf } from '../src/lib/ai/aiDataSources'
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

const msg = (id: string, content: string) => ({ id, role: 'user' as const, content, at: 1 })

async function main() {
  __resetMockStores()

  // ---------- 1) newRun 不加新字段 ----------
  {
    const s = newRun('旧形状局', MODEL)
    const NEW_KEYS = ['rulePack', 'scenario', 'clocks', 'agendas', 'facts', 'seed'] as const
    const leaked = NEW_KEYS.filter(k => Object.prototype.hasOwnProperty.call(s, k))
    ok('newRun 不预填任何 4.0 可选字段', leaked.length === 0, leaked.join(','))
    ok('newRun 的 companions/clues/secrets/endings/actions 仍为空数组',
      s.companions.length === 0 && s.clues.length === 0 && s.secrets.length === 0 && s.endings.length === 0 && s.actions.length === 0)
  }

  // ---------- 2) 保存 / 读取：新字段与未知字段都不裁剪 ----------
  {
    const clock = createClock({ name: '火势', segments: 6, kind: 'danger' })!
    const agenda = createAgenda({ actor: '阿岚', goal: '拿到账本' })!
    const fact = createFact({ text: '钥匙在钟座下', knownBy: 'kp' })!
    const s0: RunSession = {
      ...newRun('新字段局', MODEL),
      rulePack: 'd20-lite',
      scenario: { title: '雨夜寻人', premise: '有人失踪。', goal: '找到他。', acts: [{ title: '问询', purpose: '走访' }] },
      clocks: [clock],
      agendas: [agenda],
      facts: [fact],
      seed: 42,
    }
    ;(s0 as RunSession & { futureField?: string }).futureField = 'keep-me'
    await saveRun(s0)
    const back = await getRun(s0.id) as (RunSession & { futureField?: string }) | null
    ok('读取保留场景卡 / 时钟 / 议程 / 事实', !!back?.scenario && back.scenario.title === '雨夜寻人'
      && back.clocks?.length === 1 && back.clocks[0].segments === 6
      && back.agendas?.[0].actor === '阿岚' && back.facts?.[0].knownBy === 'kp')
    ok('读取保留 rulePack / seed', back?.rulePack === 'd20-lite' && back?.seed === 42)
    ok('读取保留未知字段（不裁剪）', back?.futureField === 'keep-me')

    // 模拟旧版只改标题后整对象保存（展开保留未知字段）
    const saved2 = await saveRun({ ...back!, title: '旧版改名' })
    const back2 = await getRun(s0.id) as (RunSession & { futureField?: string }) | null
    ok('旧逻辑保存不改新字段', saved2.scenario?.title === '雨夜寻人' && back2?.clocks?.length === 1 && back2?.futureField === 'keep-me')
  }

  // ---------- 3) 旧局（3.9.5 形状）直接续跑 ----------
  {
    const legacy = newRun('旧局', MODEL)
    const seen = { system: '' }
    const chatFn = (async (_cfg: AIProvider, msgs: { role: string; content: string }[]) => {
      seen.system = msgs[0].content
      return '雾气散开。\n' + MARK + '\n{"consequence":"看清了路"}'
    }) as never
    const r = await runKpTurn(legacy, '我观察四周', {}, { chatFn, resolveProvider: fakeResolve })
    ok('旧局一轮能跑通并落流水', r.reply.includes('雾气散开') && r.session.actions.length === 1 && r.session.actions[0].consequence === '看清了路')
    ok('旧局不凭空产生新字段', r.session.clocks === undefined && r.session.scenario === undefined && r.session.agendas === undefined)
    ok('旧局 prompt 不出现 4.0 新层', !seen.system.includes('〖这一幕（场景卡）〗') && !seen.system.includes('〖进度时钟'))
  }

  // ---------- 4) 检查点 / 回滚 / 撤销覆盖新字段 ----------
  {
    const clock = createClock({ name: '火势', segments: 4 })!
    const clock2 = createClock({ name: '追兵', segments: 6 })!
    const agenda = createAgenda({ actor: '阿岚', goal: '拿账本' })!
    const fact = createFact({ text: '钥匙在钟座下', knownBy: 'kp' })!
    const base: RunSessionWithUndo = {
      ...newRun('存档局', MODEL),
      scenario: { title: '雨夜寻人', premise: '有人失踪。', goal: '找到他。' },
      clocks: [clock], agendas: [agenda], facts: [fact],
      messages: [msg('m1', '我推门')],
    }
    const withCp = addRunCheckpoint(base, '一档')
    const cp = withCp.checkpoints![0]
    ok('检查点快照包含场景卡 / 时钟 / 议程 / 事实', cp.scenario?.title === '雨夜寻人' && cp.clocks?.length === 1
      && cp.agendas?.length === 1 && cp.facts?.length === 1)
    cp.clocks![0].filled = 99
    ok('检查点里的时钟是深拷贝（外部改动不串）', base.clocks![0].filled === 0)

    const later: RunSessionWithUndo = {
      ...withCp,
      clocks: [clock, clock2],
      agendas: [{ ...agenda, progress: 4 }],
      messages: [msg('m1', '我推门'), msg('m2', '我搜查')],
    }
    const rb = rollbackRunToCheckpoint(later, cp.id)!
    ok('回滚恢复时钟 / 议程 / 场景卡到存档时', rb.clocks?.length === 1 && rb.clocks[0].name === '火势'
      && rb.agendas?.[0].progress === 0 && rb.scenario?.title === '雨夜寻人' && rb.messages.length === 1)
    ok('撤销快照捕获回滚前的新字段', rb.undoSnapshot?.clocks?.length === 2 && rb.undoSnapshot?.agendas?.[0].progress === 4)
    const undone = undoRunRollback(rb)
    ok('撤销回滚找回时钟 / 议程', undone.clocks?.length === 2 && undone.agendas?.[0].progress === 4 && undone.messages.length === 2)
  }

  // ---------- 5) 旧检查点缺新字段：按缺省还原且不报错 ----------
  {
    const oldBase: RunSessionWithUndo = { ...newRun('旧档局', MODEL), messages: [msg('m1', '旧消息')] }
    const oldCp = addRunCheckpoint(oldBase, '旧档').checkpoints![0]
    ok('旧局检查点不含新字段', !('scenario' in oldCp) && !('clocks' in oldCp) && !('agendas' in oldCp) && !('facts' in oldCp))

    const clock = createClock({ name: '火势', segments: 4 })!
    const modern: RunSessionWithUndo = {
      ...oldBase,
      scenario: { title: '后来才写的', premise: 'p', goal: 'g' },
      clocks: [clock],
      agendas: [createAgenda({ actor: '阿岚', goal: '拿账本' })!],
      facts: [createFact({ text: '一条事实', knownBy: 'all' })!],
      messages: [msg('m1', '旧消息'), msg('m2', '新消息')],
      checkpoints: [oldCp],
    }
    const rb = rollbackRunToCheckpoint(modern, oldCp.id)
    ok('旧检查点回滚成功且不抛', !!rb && rb.messages.length === 1)
    ok('旧检查点缺字段 ⇒ 新字段按缺省清空', !!rb && rb.scenario === undefined && rb.clocks === undefined
      && rb.agendas === undefined && rb.facts === undefined)
    const undone = undoRunRollback(rb!)
    ok('撤销后把清空的新字段找回', undone.clocks?.length === 1 && undone.scenario?.title === '后来才写的'
      && undone.agendas?.length === 1 && undone.facts?.length === 1 && undone.messages.length === 2)
    ok('不存在的检查点仍返回 null', rollbackRunToCheckpoint(modern, 'no-such-cp') === null)
  }

  // ---------- 6) 数据来源声明与 prompt 同步 ----------
  {
    const src = sourcesOf('tavern-run')
    ok('tavern-run 声明仍存在', !!src && src.sources.length >= 5, String(src?.sources.length ?? 'null'))
    const groups = (src?.sources ?? []).map(s => s.group).join('|')
    ok('声明里补上场景卡 / 时钟 / 议程 / 事实台账', groups.includes('场景卡') && groups.includes('进度时钟')
      && groups.includes('NPC 议程') && groups.includes('事实台账'), groups)
    const allItemsNote = (src?.sources ?? []).map(s => s.note ?? '').join('|')
    ok('声明写明「空字段整层不出现」', allItemsNote.includes('空字段') || allItemsNote.includes('只在对应字段有内容时出现'))
    ok('声明仍如实写「线索正文不进提示词」', allItemsNote.includes('线索正文不进提示词'))
  }

  console.log(`\nrunCompatV2: ${pass} passed, ${fail} failed`)
  if (fail) process.exit(1)
}

main()
