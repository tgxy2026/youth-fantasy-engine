// ============ 3.9.2 Phase 3：拆书角色分流 & 初稿双档预检 ============
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createAttemptBudget } from '../src/lib/ai/requestLedger'
import {
  runDraftPrechecks,
  runLocalDraftFastCheck,
  runReviewOocPrecheck,
} from '../src/lib/creative/draftPrecheck'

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
  const root = process.cwd()
  const read = (rel: string) => readFileSync(resolve(root, rel), 'utf8')

  // ---------- 1. W1-4：拆书阶段 TaskRole 分流 ----------
  {
    const splitSrc = read('src/lib/aiTasks/bookBreakSplit.ts')
    const extractSrc = read('src/lib/aiTasks/extract.ts')
    const formSrc = read('src/lib/aiTasks/formSummary.ts')
    const orgSrc = read('src/lib/aiTasks/organize.ts')
    const orgRowsSrc = read('src/lib/search/organizeRows.ts')
    const relSrc = read('src/lib/bookbreak/relations.ts')
    const runSrc = read('src/lib/bookbreak/run.ts')

    ok(
      'W1-4 切分与逐块抽取走 utility；全书汇总与关系图谱走 review',
      splitSrc.includes("requireProviderFor('utility')") &&
        extractSrc.includes("requireProviderFor('utility')") &&
        formSrc.includes("requireProviderFor('utility')") &&
        formSrc.includes("requireProviderFor('review')") &&
        orgSrc.includes("requireProviderFor('utility')") &&
        orgSrc.includes("requireProviderFor('review')") &&
        orgRowsSrc.includes('o.role ? { role: o.role } : {}') &&
        runSrc.includes("role: 'review'") &&
        relSrc.includes("role: 'review'"),
    )
  }

  // ---------- 2. W2-3：本地零成本快检（AI 套话 / 句长方差 / 超长段） ----------
  {
    const clicheText =
      '林渊眸中闪过一丝寒芒，嘴角勾起一抹冷笑，缓缓抬起右手。' +
      '他心中暗道事情绝不简单，周围空气仿佛凝固，他只是静静看着对方。\n' +
      '“你们走吧。”他淡淡说道。\n' +
      '“可恶……”反派瞳孔微缩，不由自主退了一步。'
    const res = runLocalDraftFastCheck(clicheText)
    ok(
      'runLocalDraftFastCheck 检出高频 AI 套话并给出警示',
      res.deAiTellHits >= 3 && res.warnings.some(w => w.includes('套话')),
      JSON.stringify(res),
    )

    const monotone = Array.from({ length: 8 }, () => '陈渊走进院子查看药炉情况。').join('\n')
    const monoRes = runLocalDraftFastCheck(monotone)
    ok(
      'runLocalDraftFastCheck 检出单调句长（标准差 < 4）',
      monoRes.sentenceStdDev < 4 && monoRes.warnings.some(w => w.includes('句长变化偏平')),
      JSON.stringify(monoRes),
    )

    const longPara = '青石街巷尽头的铜钟突然敲响三声，摊贩们纷纷收拢竹筐退回廊檐下，街心只余几片枯叶被北风卷着擦过青砖缝隙，茶楼二层半掩着的木窗后面有人把半盏残茶搁在窗棂上，顺手按住了腰间悬着的铁鞘短刀，静静望着城门口涌进来的那一队披着玄色斗篷的骑手。'.repeat(2)
    const longRes = runLocalDraftFastCheck(`${longPara}\n\n${longPara}`)
    ok(
      'runLocalDraftFastCheck 检出 >= 2 个超长段落',
      longRes.longParagraphCount === 2 && longRes.warnings.some(w => w.includes('超长段落')),
      JSON.stringify(longRes),
    )

    const clean =
      '铜锅里的药汁已经熬干了。\n' +
      '“火太急。”陈瑶拿铁钳拨开炭灰，顺手把陶罐挪到灶边，“再等半刻，免得焦底。”\n' +
      '陈渊没接话，弯腰系紧草鞋带子起身出门。院外雾气正重，竹篱笆上挂满露水。'
    const cleanRes = runLocalDraftFastCheck(clean)
    ok(
      'runLocalDraftFastCheck 对自然节奏正文返回 0 警示并计算对话占比',
      cleanRes.warnings.length === 0 && cleanRes.dialogueRatio > 0,
      JSON.stringify(cleanRes),
    )
  }

  // ---------- 3. W2-3：可选 review OOC 预检与预算保护 ----------
  {
    let calls = 0
    const offRes = await runDraftPrechecks('一章正常的草稿正文内容。', {
      enabled: false,
      ctxText: '设定',
      acpText: async () => {
        calls++
        return '[]'
      },
    })
    ok('runDraftPrechecks 默认关闭时不触发任何 OOC 模型请求', calls === 0 && !offRes.oocCheck)

    const budget = createAttemptBudget({ label: 'precheck-test', max: 2 })
    const warnRes = await runReviewOocPrecheck({
      body: '陈渊一掌轰碎山门，动用了尚未学会的元婴神通。',
      ctxText: '陈渊当前修为：炼气三层',
      referenceBlock: '【滚动状态矩阵】第4章：陈渊炼气三层，右臂有伤',
      budget,
      acpText: async () => JSON.stringify([{ issue: '主角炼气三层却动用元婴神通，存在境界与战力 OOC' }]),
    })
    ok(
      'runReviewOocPrecheck 解析审校问题并计入预算',
      warnRes.status === 'warn' && warnRes.issues.length === 1 && warnRes.issues[0].includes('元婴神通') && budget.used === 1,
      JSON.stringify({ warnRes, used: budget.used }),
    )

    const okRes = await runReviewOocPrecheck({
      body: '陈渊忍着右臂隐痛，借石阶掩护缓缓退回山林。',
      ctxText: '陈渊当前修为：炼气三层',
      budget,
      acpText: async () => '[]',
    })
    ok('runReviewOocPrecheck 无冲突时返回 ok 且耗尽 2 次上限', okRes.status === 'ok' && okRes.issues.length === 0 && budget.exhausted)

    let calledOnExhausted = false
    const skipRes = await runReviewOocPrecheck({
      body: '任意正文',
      ctxText: '任意设定',
      budget,
      acpText: async () => {
        calledOnExhausted = true
        return '[]'
      },
    })
    ok('runReviewOocPrecheck 预算耗尽时直接返回 skipped 不发请求', skipRes.status === 'skipped' && !calledOnExhausted)
  }

  // ---------- 4. W2-3 & aiDataSources 全链路接线契约 ----------
  {
    const sessionTypesSrc = read('src/lib/creative/sessionTypes.ts')
    const sessionSrc = read('src/lib/creative/creativeSession.ts')
    const wfSrc = read('src/lib/ai/aiWorkflow.ts')
    const autoSrc = read('src/lib/outline/autoContinue.ts')
    const setupSrc = read('src/components/creative/CreativeSetupSection.tsx')
    const dlgSrc = read('src/components/creative/CreativeDialogs.tsx')
    const dsSrc = read('src/lib/ai/aiDataSources.ts')

    ok(
      'W2-3 oocPrecheck 全链路接线与数据源披露就位',
      sessionTypesSrc.includes('oocPrecheck: false') &&
        sessionSrc.includes('inp.oocPrecheck ? { oocPrecheck: true } : {}') &&
        wfSrc.includes('opts.oocPrecheck ? { oocPrecheck: true } : {}') &&
        autoSrc.includes('runDraftPrechecks') &&
        setupSrc.includes('审稿模型 OOC 预检') &&
        dlgSrc.includes('d.fastCheck') &&
        dlgSrc.includes('d.oocCheck') &&
        dsSrc.includes('rollingState392'),
    )
  }

  console.log(`\n—— workflowPhase3 用例结束：${pass} 通过 / ${fail} 失败`)
  if (fail) process.exit(1)
}

void main()
