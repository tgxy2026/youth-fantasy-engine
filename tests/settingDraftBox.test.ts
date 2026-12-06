// ============ 3.8.1 · 设定草稿箱覆盖面与「不外发」边界 ============
//
// 这一版把世界设定页签下方的「设定草稿箱」推广到作品信息 / 全书总纲 / 分卷大纲 / 章节细纲，
// 并把制度四页签原来那块精简版也收进同一个组件。真正容易出事的地方不是 UI，而是**边界**：
// 草稿箱在界面上写着「不发给 AI」，可它和正式字段存在同一份 data 里 —— 只要哪条链路
// 「遍历全部键」，那段草稿就会静默漏进提示词 / 语义索引 / 设定集导出。
//
// 所以这里钉三件事：
//   ① 存储键是 `__` 前缀的内部字段（判据只此一处：isInternalFieldKey）；
//   ② 十个带草稿箱的面板都走同一个 SettingDraftBox（防止哪天有人又手抄一份、慢慢长歪）；
//   ③ 已知会「遍历全部键」的链路都显式挡掉内部字段（AI 上下文之外的那几条）。
import fs from 'node:fs'
import path from 'node:path'
import { TABS } from '../src/lib/schema'
import { FREE_DRAFT_KEY, isInternalFieldKey, MULTI_SET_TABS, PARALLEL_SET_TABS, WORLD_SET_TABS } from '../src/lib/world/worldSets'

let pass = 0, fail = 0
const ok = (name: string, cond: boolean, extra = '') => {
  if (cond) { pass++; console.log(`  PASS ${name}${extra ? ' :: ' + extra : ''}`) }
  else { fail++; console.log(`  FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}

function findSrc(): string {
  for (const c of [path.join(process.cwd(), 'src'), path.join(process.cwd(), '..', 'src')]) {
    if (fs.existsSync(c) && fs.statSync(c).isDirectory()) return c
  }
  throw new Error('找不到 src 目录')
}
const SRC = findSrc()
const read = (rel: string) => fs.readFileSync(path.join(SRC, rel), 'utf8')

console.log('\n▶ settingDraftBox')

// ---------- 1. 存储键与内部字段判据 ----------
{
  ok('草稿箱键是 `__` 前缀的内部字段', FREE_DRAFT_KEY.startsWith('__') && isInternalFieldKey(FREE_DRAFT_KEY), FREE_DRAFT_KEY)
  ok('正式字段（模块::字段）不算内部字段', !isInternalFieldKey('一、本卷定位::卷名') && !isInternalFieldKey('作品定位::类型赛道'))
  ok('自定义字段 cf_ 是正式字段，不是内部字段', !isInternalFieldKey('cf_abc123'))
  ok('单下划线不误伤', !isInternalFieldKey('_note') && !isInternalFieldKey('note__x'))
}

// ---------- 2. 四个新页签的形态（表单 / 卡片）与字段名不撞车 ----------
{
  const want: Record<string, 'form' | 'card'> = {
    positioning: 'form',
    master: 'form',
    'volume-outline': 'card',
    'chapter-outline': 'card',
  }
  for (const [id, type] of Object.entries(want)) {
    const tab = TABS.find(t => t.id === id)
    ok(`页签 ${id} 存在且是 ${type}`, !!tab && tab.type === type, tab ? `${tab.name}/${tab.type}` : 'missing')
    // 草稿箱键不在字段模板里 ⇒ 「已填 N 项」、字段改名、AI 字段清单都不会把它当业务字段
    const hit = (tab?.modules ?? []).some(m => m.fields.some(f => `${m.name}::${f.name}` === FREE_DRAFT_KEY || f.name === FREE_DRAFT_KEY))
    ok(`页签 ${id} 的字段模板没有占用草稿箱键`, !hit)
  }
  ok('大纲三页签同属「大纲规划」组', ['master', 'volume-outline', 'chapter-outline']
    .every(id => TABS.find(t => t.id === id)?.group === '大纲规划'))
}

// ---------- 3. 所有带草稿箱的面板共用同一个组件 ----------
{
  // 世界设定/力量体系（母子）+ 政治/经济/信仰/司法（并列）+ 本版新增四个
  ok('多套条目页签仍是 6 张（草稿箱此前已覆盖）', MULTI_SET_TABS.length === 6
    && WORLD_SET_TABS.length === 2 && PARALLEL_SET_TABS.length === 4)

  const panels = [
    'components/sheets/WorldSetSheet.tsx',
    'components/sheets/ParallelSetSheet.tsx',
    'components/sheets/FormSheet.tsx',       // 作品信息 / 全书总纲
    'components/outline/OutlineWorkspace.tsx', // 分卷大纲 / 章节细纲（3.8.4 拆出详情区）
  ]
  for (const rel of panels) {
    const src = read(rel)
    ok(`${rel} 使用共用草稿箱组件`, src.includes("from '@/components/common/SettingDraftBox'") && /<SettingDraftBox\b/.test(src))
    // 手写「设定草稿箱」区块会绕过统一口径（角标 / 帮助 / 字数 / AI 整理），必须清零
    ok(`${rel} 不再手写草稿箱标题`, !src.includes('>设定草稿箱<'))
  }
  const box = read('components/common/SettingDraftBox.tsx')
  ok('组件本体写明「不发给 AI」角标', box.includes('不发给 AI'))
  ok('组件本体无字数上限（maxHeight={0}）', box.includes('maxHeight={0}'))
}

// ---------- 4. 「遍历全部键」的链路必须显式挡掉内部字段 ----------
{
  // AI 上下文（renderForm 的 schema 兜底循环）—— 早已有这道守卫；这里钉住它别被删
  ok('AI 上下文兜底循环挡住内部字段', /isInternalFieldKey\(k\)/.test(read('lib/ai/contextSections.ts')))
  // 语义召回：索引文本会原样注回提示词
  ok('语义索引 renderRow 挡住内部字段', /isInternalFieldKey\(k\)/.test(read('lib/semantic/indexer.ts')))
  // 设定集导出：卡片分支遍历全部键
  ok('设定集导出的卡片分支挡住内部字段', /isInternalFieldKey\(k\)/.test(read('lib/storage/exporter.ts')))
  // 创作轨迹「细纲」节点
  ok('创作轨迹的细纲文本挡住内部字段', /isInternalFieldKey\(k\)/.test(read('lib/ai/trajectory.ts')))
  // 本章固定资料（作者显式固定后才发，但仍然是发给模型）
  ok('本章固定资料的卡片文本挡住内部字段', /isInternalFieldKey\(k\)/.test(read('lib/creative/continuationPlan.ts')))
  // 编号引用扫描（删条目时的「有几处引用」）
  ok('编号引用扫描挡住内部字段', /isInternalFieldKey\(k\)/.test(read('lib/app/codeRefs.ts')))
  // 大纲列表摘要（界面上那一行小字）
  ok('大纲目录摘要挡住内部字段', /isInternalFieldKey\(k\)/.test(read('components/outline/OutlineWorkspace.tsx')))
  // 设定检索列表
  ok('设定检索列表挡住内部字段', /isInternalFieldKey\(k\)/.test(read('components/settings/SettingSearch.tsx')))
}

// ---------- 5. 表单页「已填 N 项 / 起草确认」不能把草稿算进去 ----------
{
  const form = read('components/sheets/FormSheet.tsx')
  ok('起草全份的「已填 N 项」排除内部字段', /filled = Object\.entries\(data\)\.filter\(\(\[k, v\]\) => !isInternalFieldKey\(k\)/.test(form))
  ok('进度条按字段模板统计（不会扫到草稿箱）', form.includes('activeFieldKeys.filter(k => (data[k] ?? "").trim().length > 0)'))
  // 3.8.1 定案只开这两页；「写作规范」等其它表单页不该被顺带长出一块草稿箱
  ok('表单页草稿箱范围是显式清单（仅作品信息 / 全书总纲）',
    form.includes("tab.id === 'positioning' || tab.id === 'master'") && form.includes('{withDraftBox && ('))
}

console.log(`\n  ${pass} passed, ${fail} failed`)
if (fail > 0) process.exit(1)
