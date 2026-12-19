// ============ 灵感素材 AI 口径与显式开关（4.0 · Phase D · D-3）============
//
// 钉住：
//   ① 会话级偏好（不作为项目设置落库）：写入 / 读取一致；
//   ② aiDataSources 声明补齐「灵感素材」与「本次不带未用灵感」口径；
//   ③ 上下文过滤只排除 状态=未用 的灵感行（其余照常）；
//   ④ 两个入口（AI 辅助规划 / 创意写作）都有显式开关并读写同一偏好。
import { readFileSync } from 'node:fs'
import path from 'node:path'
import * as db from '../src/lib/db'
import { __resetMockStores } from './mock-memory'
import { createDemoProject } from '../src/lib/app/seedData'
import { readExcludeUnusedIdeas, writeExcludeUnusedIdeas } from '../src/lib/ai/ideasContextPref'
import { CORE_TABLES } from '../src/lib/ai/aiDataSourcesConstants'
import { AI_DATA_SOURCES } from '../src/lib/ai/aiDataSources'
import { sectionOf } from '../src/lib/ai/contextSections'
import { getTab } from '../src/lib/schema'

let pass = 0, fail = 0
const ok = (name: string, cond: boolean, extra = '') => {
  if (cond) { pass++; console.log(`PASS ${name}`) }
  else { fail++; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}
const read = (p: string) => readFileSync(path.join(process.cwd(), p), 'utf8').replaceAll('\r\n', '\n')

async function main() {
  __resetMockStores()

  // ---------- ① 会话级偏好 ----------
  {
    writeExcludeUnusedIdeas(false)
    ok('默认不带时读取 false', readExcludeUnusedIdeas() === false)
    writeExcludeUnusedIdeas(true)
    ok('写入 true 后读到 true', readExcludeUnusedIdeas() === true)
    writeExcludeUnusedIdeas(false)
    ok('写回 false', readExcludeUnusedIdeas() === false)
    const src = read('src/lib/ai/ideasContextPref.ts')
    ok('偏好存 sessionStorage（不落库/不改项目设置）',
      src.includes('sessionStorage') && !/setSetting|setMeta|localStorage/.test(src))
  }

  // ---------- ② 数据来源声明 ----------
  {
    ok('CORE_TABLES 含「灵感素材」（真名）', CORE_TABLES.includes('灵感素材'))
    ok('灵感素材是真页签名', getTab('ideas')?.name === '灵感素材')
    const assist = AI_DATA_SOURCES['ai-assist']
    ok('AI 辅助规划声明写明灵感素材与开关',
      assist.sources.some(s => (s.note ?? '').includes('灵感素材') && (s.note ?? '').includes('本次不带未用灵感')))
    const cw = AI_DATA_SOURCES['creative-writing']
    ok('创意写作声明写明灵感素材与开关',
      cw.sources.some(s => (s.note ?? '').includes('灵感素材') && (s.note ?? '').includes('本次不带未用灵感')))
  }

  // ---------- ③ 实际过滤只排除 未用 行 ----------
  {
    const pid = await createDemoProject()
    db.setCurrentProject(pid)
    const existing = await db.getTableRowsFor(pid, 'ideas')
    for (const r of existing) {
      await db.deleteTableRow(r.id)
    }
    await db.saveTableRow({ id: 'idea-unused', projectId: pid, tabId: 'ideas', order: 1, data: { 编号: 'IDEA9001', 内容: '未用灵感_甲', 类型: '点子', 状态: '未用' } })
    await db.saveTableRow({ id: 'idea-used', projectId: pid, tabId: 'ideas', order: 2, data: { 编号: 'IDEA9002', 内容: '已用灵感_乙', 类型: '桥段', 状态: '已用' } })
    await db.saveTableRow({ id: 'idea-expired', projectId: pid, tabId: 'ideas', order: 3, data: { 编号: 'IDEA9003', 内容: '过期灵感_丙', 类型: '场景', 状态: '已过期' } })
    const tab = getTab('ideas')!
    const normal = await sectionOf(tab, undefined, {})
    const filtered = await sectionOf(tab, undefined, { excludeUnusedIdeas: true })
    ok('默认读到未用灵感', normal.includes('未用灵感_甲') && normal.includes('已用灵感_乙'))
    ok('开启排除后不含未用行', !filtered.includes('未用灵感_甲'))
    ok('已用 / 已过期行照常保留', filtered.includes('已用灵感_乙') && filtered.includes('过期灵感_丙'))
    const aiCtx = read('src/lib/ai/aiContext.ts')
    ok('aiContext 透传 excludeUnusedIdeas 到渲染选项', aiCtx.includes('excludeUnusedIdeas: opts.excludeUnusedIdeas === true'))
    ok('contextSections 只过滤 状态=未用', read('src/lib/ai/contextSections.ts').includes("!== '未用'"))
  }

  // ---------- ④ 入口开关接线 ----------
  {
    const assist = read('src/components/ai/AIAssist.tsx')
    ok('AI 辅助规划有「本次不带未用灵感」勾选并传 excludeUnusedIdeas',
      assist.includes('本次不带未用灵感') && assist.includes('excludeUnusedIdeas: true') && assist.includes('readExcludeUnusedIdeas'))
    const cw = read('src/components/creative/CreativeWritingPanel.tsx')
    ok('创意写作面板有「本次不带未用灵感素材」开关', cw.includes('本次不带未用灵感素材') && cw.includes('writeExcludeUnusedIdeas'))
    const plan = read('src/lib/ai/creativePlanning.ts')
    ok('创意规划读取同一偏好并传入上下文', plan.includes('readExcludeUnusedIdeas') && plan.includes('excludeUnusedIdeas: true'))
  }

  console.log(`\nideasContextPref: ${pass} passed, ${fail} failed`)
  if (fail) process.exit(1)
}

main()
