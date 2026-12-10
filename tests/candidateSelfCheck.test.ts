// 3.9.0 · Stage 3B / C2：候选稿零额度初检
//
// 盯四件事：
//   ① 套话词（硬/软）、敏感词、常见错别字都能统计出来；
//   ② 空文本 / 正常文本给出干净的零命中结果；
//   ③ 超长候选按 6 万字限幅，不因异常长文拖慢；
//   ④ 界面与模块都不得出现「过检测 / 降 AI 率」这类误导话术。
import { readFileSync } from 'node:fs'
import * as path from 'node:path'
import { CANDIDATE_CHECK_LIMIT, inspectCandidateText } from '@/lib/revision/candidateSelfCheck'

let pass = 0, fail = 0
function ok(name: string, cond: boolean, extra = '') {
  if (cond) { pass++; console.log(`PASS ${name}`) }
  else { fail++; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}

function main() {
  {
    const text = '他缓缓抬头，突然心中暗道不好。帐号被盗，冰毒的事不能再拖。'
    const result = inspectCandidateText(text)
    ok('① 硬套话命中（心中暗道 / 缓缓）',
      result.hardHits.some(hit => hit.word === '心中暗道') && result.hardHits.some(hit => hit.word === '缓缓'),
      JSON.stringify(result.hardHits))
    ok('① 软套话命中（突然）', result.softCount >= 1, String(result.softCount))
    ok('① 敏感词命中（冰毒）', result.sensitive.some(hit => hit.word === '冰毒'), JSON.stringify(result.sensitive))
    ok('① 常见错字命中（帐号 → 账号）', result.typos.some(hit => hit.word === '帐号' && hit.suggest === '账号'), JSON.stringify(result.typos))
    ok('① 套话高频词最多 3 条', result.topWords.length > 0 && result.topWords.length <= 3, JSON.stringify(result.topWords))
    ok('① 非干净稿 clean=false', result.clean === false)
    ok('① 字数为原文长度', result.chars === text.length)
  }

  {
    const clean = inspectCandidateText('他推门出去，风很冷，街上没有人。')
    ok('② 正常文本零命中且 clean=true', clean.clean && clean.hardCount === 0 && clean.softCount === 0
      && clean.sensitiveCount === 0 && clean.typoCount === 0)
    const empty = inspectCandidateText('')
    ok('② 空文本：全零且 clean=true', empty.clean && empty.topWords.length === 0 && empty.chars === 0)
  }

  {
    const long = `${'干净正文。'.repeat(Math.ceil(CANDIDATE_CHECK_LIMIT / 5) + 100)}冰毒`
    const result = inspectCandidateText(long)
    ok('③ 超长候选标记截断', result.truncated === true && result.chars === long.length)
    ok('③ 截断区间之外的敏感词不计入', result.sensitiveCount === 0, JSON.stringify(result.sensitive))
  }

  {
    const result = inspectCandidateText('这里出现了自定义风险词。', ['自定义风险词'])
    ok('③ 支持自定义敏感词', result.sensitive.some(hit => hit.word === '自定义风险词'), JSON.stringify(result.sensitive))
  }

  {
    const files = [
      'src/lib/revision/candidateSelfCheck.ts',
      'src/components/revision/CandidateSelfCheckChip.tsx',
    ]
    for (const file of files) {
      const source = readFileSync(path.join(process.cwd(), file), 'utf8')
      ok(`🔴 ④ ${path.basename(file)} 不含「过检测」`, !source.includes('过检测'))
      ok(`🔴 ④ ${path.basename(file)} 不含「降 AI 率」`, !source.includes('降 AI 率'))
    }
  }

  console.log(`\n———— candidateSelfCheck：${pass} 通过 / ${fail} 失败 ————`)
  if (fail > 0) process.exitCode = 1
}

main()
