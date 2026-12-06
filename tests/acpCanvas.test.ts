// ============ 3.5.6 · 情节推演画布 AI 生成接入 ACP ============
//
// 覆盖：画布「生成推演」在 ACP 就绪时不再要求 API 模型；复用 briefing 同一条管线；
// 简报解析与卡片布局判据不变；空报告不得当成可用结果。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { aiBriefing } from '../src/lib/aiTasks/jieWenJi'
import { popPlotUndo, pushPlotUndo, runSequentialWithAbort, withCardEdit } from '../src/components/outline/plotCanvasSession'

let pass = 0
let fail = 0
const ok = (name: string, condition: boolean, extra = '') => {
  if (condition) { pass++; console.log('  PASS', name) }
  else { fail++; console.log('  FAIL', name, extra ? ':: ' + extra : '') }
}

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8')

// ---------- 任务层：简报 ACP 分支 ----------
const prompts: string[] = []
const report = await aiBriefing('【设定】青石巷、青铜剑宗', '章节：第一章\n事件：陈渊捡到青铜铃', {
  acpText: async prompt => {
    prompts.push(prompt)
    return '## 待办伏笔\n- 青铜铃的来历\n## 钩子爽点\n- 铃中剑鸣'
  },
})
ok('简报走 ACP 并原样带回正文', report.report.includes('青铜铃的来历'))
ok('提示词带设定资料与本章要素', prompts[0].includes('青石巷') && prompts[0].includes('陈渊捡到青铜铃'))
ok('提示词带简报系统说明（复用同一套提示词）', /简报/.test(prompts[0]))

let emptyRejected = false
try {
  await aiBriefing('设定', '章节', { acpText: async () => '   ' })
} catch { emptyRejected = true }
ok('空报告直接报错，不冒充可用简报', emptyRejected)

// ---------- 画布组件接线（静态契约） ----------
const canvas = read('src/components/outline/PlotCanvas.tsx')
ok('画布按写作就绪判断（API 或 ACP）', /writingReady\s*=\s*ai\.ready \|\| !!acpWriting\?\.ready/.test(canvas))
ok('生成入口用 writingReady 拦截', /if \(!writingReady \|\| generating\) return/.test(canvas))
ok('按钮禁用条件同步为 writingReady', /disabled=\{!writingReady \|\| generating != null\}/.test(canvas))
ok('ACP 闸门任务标识复用 briefing（同一条管线）', canvas.includes('acpGatedText') && canvas.includes("task: 'briefing'"))
ok('闸门文案如实写明只发章节要素/摘要与设定资料', /所选各章的章节要素（或压缩摘要）与设定资料/.test(canvas))
ok('整批只确认一次', /askOnce:\s*true/.test(canvas))
ok('简报调用透传 acpText', /aiBriefing\(projCtx, ctx, \{[\s\S]{0,160}acpText \? \{ acpText \}/.test(canvas))
ok('简报调用透传取消信号', /aiBriefing\(projCtx, ctx, \{[\s\S]{0,160}signal: controller\.signal/.test(canvas))
ok('卡片解析与布局判据未变（parseBriefing + 每章一列）', canvas.includes('parseBriefing(res.report') && canvas.includes('colX = baseX + i * 360'))
ok('生成期仍有「30–90 秒」耐心提示（不冒充卡死）', canvas.includes('30–90 秒'))
ok('画布仍复用同一 AI 管线（不另起孤岛）', canvas.includes("from '@/lib/ai/aiTasks'") && !canvas.includes('requireProviderFor'))

// ---------- 3.8.4 · C2：生成可中止 + 本地单步撤销 ----------
{
  ok('生成持有 AbortController 并传给简报', /const controller = new AbortController\(\)/.test(canvas)
    && /genAbortRef\.current = controller/.test(canvas) && /signal: controller\.signal/.test(canvas))
  ok('卸载时中止在途生成', /genAbortRef\.current\?\.abort\(\)/.test(canvas))
  ok('生成中提供明确的中止按钮', /中止生成（保留已完成）/.test(canvas) && /genAbortRef\.current\?\.abort\(\)/.test(canvas))
  ok('中止后不再发后续请求（顺序任务在每次开始前检查 signal）', await (async () => {
    const ctrl = new AbortController()
    let calls = 0
    const out = await runSequentialWithAbort([1, 2, 3], ctrl.signal, async n => {
      calls++
      if (n === 1) ctrl.abort()
      return n
    })
    return calls === 1 && out.aborted && out.results.length === 1
  })())
  ok('撤销清空可完整还原卡片与连线', (() => {
    const cards = [{ id: 'a' }, { id: 'b' }]
    const conns: [string, string][] = [['a', 'b']]
    const stack = pushPlotUndo([], { cards, conns })
    const popped = popPlotUndo(stack)
    return !!popped && popped.rest.length === 0
      && popped.snapshot.cards.length === 2 && popped.snapshot.conns.length === 1
  })())
  ok('撤销只维护会话栈（不写 DB / localStorage）', /undoRef/.test(canvas) && !/undo.*localStorage|undo.*setSetting/i.test(canvas))
}

// ---------- 3.8.4 · C2：卡片标题/要点内联编辑 + 接入撤销 ----------
{
  const base = [
    { id: 'a', chapter: '第一章', text: '陈渊捡到青铜铃' },
    { id: 'b', chapter: '第二章', text: '铃中有剑鸣' },
  ]
  const same = withCardEdit(base, 'a', '第一章', '陈渊捡到青铜铃')
  ok('内容没变 ⇒ 不产生新数组、不占撤销步', same.changed === false && same.cards === base)

  const edited = withCardEdit(base, 'a', '第一章 改', '陈渊捡到青铜铃并听见剑鸣')
  ok('🔴 只改目标卡，别的卡一个字段都不动',
    edited.changed === true && edited.cards !== base
    && edited.cards[0].chapter === '第一章 改' && edited.cards[0].text.includes('剑鸣')
    && edited.cards[1].chapter === '第二章' && edited.cards[1].text === '铃中有剑鸣')
  ok('标题与要点可单独改（改要点时标题保持原样）',
    withCardEdit(base, 'b', '第二章', '新的要点').cards[1].chapter === '第二章')
  ok('找不到卡 id ⇒ 原样返回', withCardEdit(base, 'nope', 'x', 'y').changed === false)

  ok('🔴 双击标题/要点都能进入内联编辑', /onDoubleClick=\{e => \{ e\.stopPropagation\(\); beginCardEdit\(c, 'title'\) \}\}/.test(canvas)
    && /onDoubleClick=\{e => \{ e\.stopPropagation\(\); beginCardEdit\(c, 'body'\) \}\}/.test(canvas))
  ok('卡片上有编辑按钮（不必知道双击也行）', /data-card-edit-btn="1"/.test(canvas) && /编辑标题与要点/.test(canvas))
  ok('🔴 Enter / 失焦提交、Esc 取消（Esc 的失焦不能再提交）',
    /onBlur=\{onEditBlur\}/.test(canvas)
    && /e\.key === 'Escape'/.test(canvas) && /cancelEditRef\.current = true/.test(canvas)
    && /if \(cancelEditRef\.current\) \{ cancelEditRef\.current = false; return \}/.test(canvas))
  ok('要点里 Shift+Enter 可换行（普通 Enter 才提交）',
    /field === 'title' \|\| !e\.shiftKey/.test(canvas))
  ok('🔴 提交前先压撤销快照（一步撤销能还原编辑）',
    /withCardEdit\(cardsRef\.current[\s\S]{0,120}?if \(!changed\) return[\s\S]{0,80}?rememberCanvas\(\)[\s\S]{0,80}?setCards\(next\)/.test(canvas))
  ok('🔴 编辑中的卡片不响应拖拽（在输入框里选字不会把卡拖走）',
    /editingRef\.current\?\.id === id\) return/.test(canvas))
  ok('输入框自己不发起卡片拖拽/平移', /data-card-edit="title"/.test(canvas) && /data-card-edit="body"/.test(canvas)
    && /onPointerDown=\{e => e\.stopPropagation\(\)\}/.test(canvas))
  ok('🔴 同卡内标题与要点互切焦点时保留编辑态（不因失焦误关）',
    /data-plot-card=\{c\.id\}/.test(canvas)
    && /relatedTarget/.test(canvas)
    && /closest\('\[data-plot-card\]'\)\?\.contains/.test(canvas))
}

console.log(`\n—— acpCanvas 用例结束：${pass} 通过 / ${fail} 失败`)
if (fail > 0) process.exit(1)
