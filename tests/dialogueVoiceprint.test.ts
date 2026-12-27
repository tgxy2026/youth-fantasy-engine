/**
 * M3｜纯本地「角色对白声纹对比」单测（4.1.4）
 * 覆盖：唯一归属与歧义跳过、未归属透明度计数、分布指标计算、空态阈值与红线禁词负向断言。
 */
import fs from 'node:fs'
import path from 'node:path'
import { analyzeDialogueVoiceprint } from '../src/lib/audit/dialogueVoiceprint'

let pass = 0, fail = 0
function ok(name: string, cond: boolean, extra = '') {
  if (cond) { pass++; console.log(`PASS ${name}`) }
  else { fail++; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}

const speakers = [
  { id: 'c1', name: '林深', aliases: ['阿深'] },
  { id: 'c2', name: '洛清欢', aliases: ['清欢'] },
]

// ① 构造含唯一归属、上段承接、多人歧义与无主语对白的章节
const lines: string[] = []
for (let i = 0; i < 11; i++) {
  lines.push(`林深淡淡一笑：「剑意未成，何必急于出手？难道你真以为凭这点手段就能拦我！」`)
}
for (let i = 0; i < 10; i++) {
  lines.push(`清欢微微皱眉：「剑意本该如此……师兄切莫轻敌，此事大有蹊跷。」`)
}
// 多人同段歧义（应计入未归属）
lines.push(`林深看了一眼洛清欢：「这句话两人都在叙述里，不能乱归属。」`)
// 紧跟在歧义段后、无主语的纯对话（也应计入未归属）
lines.push(`「这一句同样没有明确归属。」`)

const report = analyzeDialogueVoiceprint(
  [{ title: '第一章', content: lines.join('\n') }],
  speakers,
  { minQuotes: 10 },
)

ok('① 总句数、已归属与未归属计数准确（歧义与无主语自动跳过）',
  report.totalQuotes === 23 && report.assignedQuotes === 21 && report.unassignedQuotes === 2,
  JSON.stringify({ total: report.totalQuotes, assigned: report.assignedQuotes, unassigned: report.unassignedQuotes }))

ok('② 两位达标角色按句数降序排列且均算出句长与标点千字密度',
  report.rows.length === 2
  && report.rows[0].name === '林深' && report.rows[0].quoteCount === 11
  && report.rows[1].name === '洛清欢' && report.rows[1].quoteCount === 10
  && report.rows[0].avgChars > 10
  && report.rows[0].punctPerK.question > 0
  && report.rows[0].punctPerK.exclamation > 0
  && report.rows[1].punctPerK.ellipsis > 0,
  JSON.stringify(report.rows.map(r => ({ n: r.name, q: r.quoteCount, avg: r.avgChars, p: r.punctPerK }))))

ok('③ 高频词组与跨角色高频词重合（「剑意」）准确检出',
  report.rows[0].topPhrases.length > 0
  && report.rows[0].overlaps.some(o => o.otherName === '洛清欢' && o.sharedPhrases.includes('剑意')),
  JSON.stringify(report.rows.map(r => ({ n: r.name, top: r.topPhrases, ov: r.overlaps }))))

// ④ 空态与阈值保护（无 NaN）
const emptyRep = analyzeDialogueVoiceprint([{ title: '空', content: '这里没有任何引号对白。' }], speakers)
ok('④ 无台词返回 0 句与空列表（无 NaN）',
  emptyRep.totalQuotes === 0 && emptyRep.rows.length === 0)

const fewRep = analyzeDialogueVoiceprint(
  [{ title: '短', content: '林深道：「第一句。」\n洛清欢道：「第二句。」' }],
  speakers,
  { minQuotes: 10 },
)
ok('④ 未达 10 句阈值不进入对比表', fewRep.assignedQuotes === 2 && fewRep.rows.length === 0)

// ⑤ 🔴 红线禁词负向断言（对齐 tests/manuscriptCheck.test.ts）
const FORBIDDEN = /命中率|规避|反检测|不合格|合格/
const logicSrc = fs.readFileSync(path.resolve('src/lib/audit/dialogueVoiceprint.ts'), 'utf8')
const uiSrc = fs.readFileSync(path.resolve('src/components/audit/DialogueVoiceprintPanel.tsx'), 'utf8')
ok('🔴 ⑤ M3 源码与 UI 文案严格零红线禁词（无命中率/规避/反检测/合格/不合格）',
  !FORBIDDEN.test(logicSrc) && !FORBIDDEN.test(uiSrc))

console.log(`\ndialogueVoiceprint: ${pass} passed, ${fail} failed`)
if (fail > 0) process.exit(1)
