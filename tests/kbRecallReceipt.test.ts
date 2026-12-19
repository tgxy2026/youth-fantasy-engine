// ============ 参考资料 · 命中回执（4.0 · Phase D · D-5）============
//
// 钉住：
//   ① buildKbBlock 注入时通过可选 onReceipt 回报结构化摘要（标题 + 片段 + 分数），摘要截 160 字不抄全文；
//   ② 无命中 / 未发召回 / 召回抛错 ⇒ 不调用回执、不抛错；回执回调自己抛错也不影响注入（永不抛契约）；
//   ③ 运行账本快照字段（AiContextSnapshot.kbRecall）与 aiContext 接线存在源码闸。
import { readFileSync } from 'node:fs'
import path from 'node:path'
import * as db from '../src/lib/db'
import { createDemoProject } from '../src/lib/app/seedData'
import { buildKbBlock } from '../src/lib/search/kbInject'
import { kbReceiptOf, type KbReceiptHit } from '../src/lib/search/knowledgeBase'

let pass = 0, fail = 0
const ok = (name: string, cond: boolean, extra = '') => {
  if (cond) { pass++; console.log(`PASS ${name}`) }
  else { fail++; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}
const read = (p: string) => readFileSync(path.join(process.cwd(), p), 'utf8').replaceAll('\r\n', '\n')

const FAKE_HITS = [
  { refId: 'd1', chunkIdx: 0, score: 0.91, title: '设定集', text: '长'.repeat(300) + '尾句' },
  { refId: 'd1', chunkIdx: 2, score: 0.72, title: '设定集', text: '第二段摘录' },
]

async function main() {
  const pid = await createDemoProject()
  db.setCurrentProject(pid)

  // ---------- ① kbReceiptOf 纯映射 ----------
  {
    const hs = kbReceiptOf(FAKE_HITS as never)
    ok('回执条数与原命中一致', hs.length === 2)
    ok('回执含标题 / 段号 / 分数', hs[0].title === '设定集' && hs[0].chunkIdx === 0 && hs[0].score === 0.91)
    ok('回执片段截到 160 字（不抄全文）', hs[0].snippet.length === 160 && !hs[0].snippet.includes('尾句'))
    ok('无标题时回落「参考资料」', kbReceiptOf([{ ...FAKE_HITS[1], title: '' }] as never)[0].title === '参考资料')
  }

  // ---------- ② buildKbBlock onReceipt 接线 ----------
  {
    let received = false
    let receipts: KbReceiptHit[] = []
    const block = await buildKbBlock({
      fallbackQuery: '书名：测试书\n简介：一个故事',
      onReceipt: hs => { received = true; receipts = hs },
      deps: {
        resolveConfig: async () => null,
        recall: (async () => FAKE_HITS) as never,
      },
    })
    ok('有命中时注入块非空', block.includes('参考资料') && block.includes('设定集'))
    const got: KbReceiptHit[] = receipts
    ok('有命中时回调一次并带两条摘要', received && got.length === 2)
    ok('回执带分数且摘要截断', got[0]?.score === 0.91 && got[0]?.snippet.length === 160)
  }
  {
    let called = 0
    await buildKbBlock({
      fallbackQuery: '有查询',
      onReceipt: () => { called++ },
      deps: { resolveConfig: async () => null, recall: (async () => []) as never },
    })
    ok('无命中不落空回执', called === 0)
  }
  {
    let called = 0
    const block = await buildKbBlock({
      fallbackQuery: '',
      onReceipt: () => { called++ },
      deps: { resolveConfig: async () => null, recall: (async () => FAKE_HITS) as never },
    })
    ok('没有查询文本时既不发召回也不回执', called === 0 && block === '')
  }
  {
    let called = 0
    const block = await buildKbBlock({
      fallbackQuery: '有查询',
      onReceipt: () => { called++ },
      deps: {
        resolveConfig: async () => null,
        recall: (async () => { throw new Error('recall boom') }) as never,
      },
    })
    ok('召回抛错 ⇒ 不阻断（返回空串）且不回执', block === '' && called === 0)
  }
  {
    const block = await buildKbBlock({
      fallbackQuery: '有查询',
      onReceipt: () => { throw new Error('receipt boom') },
      deps: { resolveConfig: async () => null, recall: (async () => FAKE_HITS) as never },
    })
    ok('回执回调自己抛错也不影响注入（永不抛契约）', block.includes('设定集'))
  }

  // ---------- ③ 源码闸：回执写入运行账本快照 ----------
  {
    const ctx = read('src/lib/ai/aiContext.ts')
    const types = read('src/lib/ai/aiRunTypes.ts')
    const inject = read('src/lib/search/kbInject.ts')
    ok('aiContext 向 buildKbBlock 传 onReceipt', ctx.includes('onReceipt:') && ctx.includes('kbRecall'))
    ok('上下文快照类型有可选 kbRecall 字段', types.includes('kbRecall?:'))
    ok('上下文选项支持 kbReceipt 回调', ctx.includes('kbReceipt?:'))
    ok('kbInject 的 onReceipt 只在有命中时调用且隔离异常', inject.includes('hits.length > 0 && opts.onReceipt')
      && inject.includes('/* 回执是旁路 */'))
    ok('kbInject 不改 buildKbBlock 签名（仍然是异步函数返回 string）', /export async function buildKbBlock\(opts: KbInjectOptions\): Promise<string>/.test(inject))
  }

  console.log(`\nkbRecallReceipt: ${pass} passed, ${fail} failed`)
  if (fail) process.exit(1)
}

main()
