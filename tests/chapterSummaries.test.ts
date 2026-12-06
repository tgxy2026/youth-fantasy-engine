// ============ 工作台轻量章节摘要（3.8.4 · F1 / C1）============
//
// 盯三件事：
//   ① `getChapterSummariesFor` 只返回元数据：content 恒为空、hasContent 如实反映正文有无；
//   ② 状态-正文不一致提示在摘要对象上仍判得对（不能把省略的正文误判成「正文为空」）；
//   ③ 含标点口径按需补读整章正文仍能算出正确总数（工作台默认不再常驻正文）。
import fs from 'node:fs'
import path from 'node:path'
import * as db from '../src/lib/db'
import type { Chapter } from '../src/lib/types'
import { countWords } from '../src/lib/editor/textStats'
import { __resetMockStores, memoryOps } from './mock-memory'
import { chapterStatusMismatch } from '../src/lib/app/chapterBoardView'

let pass = 0, fail = 0
function ok(name: string, cond: boolean, extra = '') {
  if (cond) { pass++; console.log(`PASS ${name}`) }
  else { fail++; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}
const read = (p: string) => fs.readFileSync(path.join(process.cwd(), p), 'utf8')

__resetMockStores()
const PID = 'p-summary'
const OTHER = 'p-other'
await memoryOps.put('projects', { id: PID, name: '摘要测试', intro: '', cover: '', projectType: 'full', createdAt: 0, updatedAt: 0 })
db.setCurrentProject(PID)

const mkCh = (id: string, projectId: string, order: number, content: string): Chapter => ({
  id, projectId, volumeId: 'v1', order, title: `章-${id}`, content,
  summary: `摘要-${id}`, status: content ? '完稿' : '构思', wordCount: countWords(content),
  createdAt: 0, updatedAt: order,
})

await memoryOps.put('chapters', mkCh('c1', PID, 1, '第一段正文。'))
await memoryOps.put('chapters', mkCh('c2', PID, 0, ''))
await memoryOps.put('chapters', mkCh('c3', OTHER, 0, '别的项目正文'))

// ---------- ① 轻量摘要：元数据在、正文不在 ----------
{
  const list = await db.getChapterSummariesFor(PID)
  ok('① 只返回本项目章节', list.length === 2 && list.every(c => c.projectId === PID))
  ok('① 按卷内序次排序', list.map(c => c.id).join(',') === 'c2,c1', list.map(c => c.id).join(','))
  ok('🔴 ① 正文被省略为空串（不常驻全书正文）', list.every(c => c.content === ''), JSON.stringify(list.map(c => c.content)))
  ok('① 元数据完整（标题 / 摘要 / 状态 / 字数）',
    list.find(c => c.id === 'c1')?.title === '章-c1'
    && list.find(c => c.id === 'c1')?.summary === '摘要-c1'
    && list.find(c => c.id === 'c1')?.status === '完稿'
    && (list.find(c => c.id === 'c1')?.wordCount ?? 0) > 0)
  ok('① hasContent 如实反映正文有无', list.find(c => c.id === 'c1')?.hasContent === true && list.find(c => c.id === 'c2')?.hasContent === false)
}

// ---------- ② 状态-正文不一致：摘要对象不能误报「正文为空」 ----------
{
  const list = await db.getChapterSummariesFor(PID)
  const c1 = list.find(c => c.id === 'c1')!
  const c2 = list.find(c => c.id === 'c2')!
  ok('🔴 ② 完稿 + 摘要标记有正文 ⇒ 不提示（content 为空占位不算空章）', chapterStatusMismatch(c1) === null)
  ok('② 完稿 + 摘要标记无正文 ⇒ 提示', !!chapterStatusMismatch({ ...c2, status: '完稿' }))
}

// ---------- ③ 含标点口径：按需整章读取仍能正确重算 ----------
{
  const full = await db.getChaptersFor(PID)
  const withPunct = full.reduce((s, c) => s + countWords(c.content || '', 'text-punct'), 0)
  const textOnly = full.reduce((s, c) => s + countWords(c.content || ''), 0)
  ok('③ 整章读取带正文（按需路径没被摘要接口替换）', full.some(c => c.content.length > 0))
  ok('③ 含标点总数 ≥ 纯文字总数（口径可切换）', withPunct > textOnly, `${withPunct} / ${textOnly}`)
  ok('③ 摘要对象本身无法算出含标点总数（证明必须按需补读）',
    (await db.getChapterSummariesFor(PID)).reduce((s, c) => s + countWords(c.content || '', 'text-punct'), 0) === 0)
}

// ---------- ④ 接线闸：工作台默认走摘要，含标点才补读整章 ----------
{
  const dash = read('src/components/app/Dashboard.tsx')
  ok('🔴 ④ 工作台加载使用轻量摘要接口', dash.includes('db.getChapterSummariesFor(projectId)'))
  ok('🔴 ④ 工作台默认不再用 getAllChapters 把全书正文搬进状态', !/db\.getAllChapters\(\),\s*\n/.test(dash))
  ok('④ 含标点口径的按需补读存在', /if \(!withPunct\)[\s\S]{0,800}db\.getChaptersFor\(projectId\)/.test(dash))
}

console.log(`\n—— chapterSummaries 用例结束：${pass} 通过 / ${fail} 失败`)
if (fail > 0) process.exitCode = 1
