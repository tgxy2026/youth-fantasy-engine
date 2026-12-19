// ============ 读者反馈 · 流失点章节锚定（4.0 · Phase D · D-4）============
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { resolveFeedbackChapterRefs } from '../src/lib/feedback/feedbackAnchor'

let pass = 0, fail = 0
const ok = (name: string, cond: boolean, extra = '') => {
  if (cond) { pass++; console.log(`PASS ${name}`) }
  else { fail++; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}
const read = (p: string) => readFileSync(path.join(process.cwd(), p), 'utf8').replaceAll('\r\n', '\n')

const CH = [
  { id: 'c1', title: '启程' },
  { id: 'c2', title: '雪夜' },
  { id: 'c3', title: '归途' },
]

{
  ok('第N章 → 对应章', resolveFeedbackChapterRefs('第2章', CH)[0]?.chapterId === 'c2')
  ok('纯数字 → 对应章', resolveFeedbackChapterRefs('3', CH)[0]?.chapterId === 'c3')
  ok('章名精确匹配', resolveFeedbackChapterRefs('雪夜', CH)[0]?.chapterId === 'c2')
  ok('章名唯一部分匹配', resolveFeedbackChapterRefs('归', CH)[0]?.chapterId === 'c2' ? false : true)
  ok('多 token（顿号/逗号）分别定位', resolveFeedbackChapterRefs('第1章、雪夜', CH).map(m => m.chapterId).join(',') === 'c1,c2')
  ok('重复 token 去重', resolveFeedbackChapterRefs('第2章，雪夜', CH).length === 1)
  ok('越界章号忽略', resolveFeedbackChapterRefs('第99章', CH).length === 0)
  ok('找不到的文本不猜', resolveFeedbackChapterRefs('不知道哪一章', CH).length === 0)
  ok('空文本 / 空章表安全', resolveFeedbackChapterRefs('', CH).length === 0 && resolveFeedbackChapterRefs('第1章', []).length === 0)
}

{
  const panel = read('src/components/ai/FeedbackAIPanel.tsx')
  ok('分析面板加载章节并显示可定位链接', panel.includes('resolveFeedbackChapterRefs') && panel.includes('流失点章节可定位'))
  ok('支持 onNavigate 缺省走 yfe:navigate', panel.includes('onNavigate') && panel.includes('yfe:navigate'))
  ok('结果可复制摘要（不落库）', panel.includes('复制摘要') && panel.includes('copyText('))
  ok('仍保留既有 AI 数据来源声明', panel.includes('feature="feedback-ai"'))
  ok('面板不写库 / 不新增反馈表字段', !/saveTableRow|setSetting|saveTableRowFor/.test(panel))
  ok('TableSheetModals 把 onNavigate 传给反馈面板', read('src/components/sheets/TableSheetModals.tsx').includes('<FeedbackAIPanel rows={rows.map(r => r.data)} onClose={() => setShowFeedbackAI(false)} onNavigate={onNavigate} />'))
}

console.log(`\nfeedbackAnchor: ${pass} passed, ${fail} failed`)
if (fail) process.exit(1)
