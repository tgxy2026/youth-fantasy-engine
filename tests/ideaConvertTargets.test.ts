// ============ 灵感转化 · 新目标表（4.0 · Phase D · D-2）============
//
// 钉住：
//   ① 新增「名词术语 / 物品资源」两个目标；每个目标的承接列 / 来源标记列都是 schema 真实列；
//   ② 正文写进承接列，名称一律留空（不拿正文首句冒充条目名），重要列留空只提示不阻断；
//   ③ 目标行写 `来源：IDEAxxxx`（terms 写「命名备注」、items 写「备注」）；
//   ④ 同一来源重复转同一目标 ⇒ 复用已有行、不再建；旧目标行为不变。
import {
  IDEA_TARGETS, ideaSourceRef, ideaTargetOf, planIdeaConversion,
} from '../src/lib/forms/ideasConvert'
import { getTab } from '../src/lib/schema'
import type { TableRow } from '../src/lib/types'

let pass = 0, fail = 0
const ok = (n: string, c: boolean | undefined, e = '') => {
  if (c) { pass++; console.log('PASS', n) }
  else { fail++; console.log('FAIL', n, '::', e) }
}
const row = (tabId: string, id: string, data: Record<string, string>, order = 0): TableRow => ({
  id, projectId: 'p', tabId, order, data,
})
const colsOf = (tabId: string) => (getTab(tabId)?.columns ?? []).map(c => c.name)

function main() {
  const terms = ideaTargetOf('terms')
  const items = ideaTargetOf('items')
  ok('新增名词术语 / 物品资源目标', !!terms && !!items)
  ok('目标表顺序：既有三个在前，新两个在后',
    IDEA_TARGETS.map(t => t.tabId).join(',') === 'foreshadow,subplots,hookpoints,terms,items')

  // ---------- 配置与 schema 对齐 ----------
  for (const t of IDEA_TARGETS) {
    const cols = colsOf(t.tabId)
    ok(`${t.tabId}：承接列「${t.field}」是真实列`, cols.includes(t.field), cols.join(','))
    const noteCol = t.noteField ?? '备注'
    ok(`${t.tabId}：来源标记列「${noteCol}」是真实列`, cols.includes(noteCol), cols.join(','))
  }
  ok('terms 承接列是「定义（一句话）」、来源写「命名备注」',
    terms?.field === '定义（一句话）' && terms?.noteField === '命名备注')
  ok('items 承接列是「能力/效果」、来源写「备注」',
    items?.field === '能力/效果' && (items?.noteField ?? '备注') === '备注')

  // ---------- 转名词术语 ----------
  {
    const text = '他袖中的青铜灯原是上古祭器，灯芯以鲛人脂为燃料'
    const plan = planIdeaConversion({
      source: { id: 'i1', code: 'IDEA0005', text },
      target: terms!, targetRows: [], columns: colsOf('terms'),
    })
    ok('terms 计划成功', plan.ok, plan.reason)
    ok('正文写进「定义（一句话）」', plan.fields['定义（一句话）'] === text)
    ok('编号按 T 前缀补最小空号', plan.fields['编号'] === 'T0001', plan.fields['编号'])
    ok('默认类别 / 状态写入', plan.fields['类别'] === '其他' && plan.fields['状态'] === '使用中')
    ok('来源标记写进「命名备注」', plan.fields['命名备注'] === ideaSourceRef('IDEA0005'))
    ok('🔴 不猜名称：名称列留空', !('名称' in plan.fields))
    ok('重要列留空给提示（名称 / 首次出现章节）',
      plan.emptyImportant.includes('名称') && plan.emptyImportant.includes('首次出现章节'))
    ok('预览覆盖写入的全部列', plan.preview.length === Object.keys(plan.fields).length)

    // 重复转换 ⇒ 复用
    const again = planIdeaConversion({
      source: { id: 'i1', code: 'IDEA0005', text },
      target: terms!,
      targetRows: [row('terms', 'r1', { '编号': 'T0001', '定义（一句话）': text, '命名备注': '来源：IDEA0005' }, 1)],
      columns: colsOf('terms'),
    })
    ok('同一来源重复转 terms ⇒ 复用已有条目', again.ok && again.reused?.id === 'r1' && again.reused?.code === 'T0001')
    ok('复用时不产生新字段', Object.keys(again.fields).length === 0)
  }

  // ---------- 转物品资源 ----------
  {
    const text = '可短暂照见说谎者影子的青铜镜'
    const plan = planIdeaConversion({
      source: { id: 'i2', code: 'IDEA0009', text },
      target: items!, targetRows: [], columns: colsOf('items'),
    })
    ok('items 计划成功', plan.ok, plan.reason)
    ok('正文写进「能力/效果」', plan.fields['能力/效果'] === text)
    ok('编号按 I 前缀', plan.fields['编号'] === 'I0001', plan.fields['编号'])
    ok('默认类别写入', plan.fields['类别'] === '其他')
    ok('来源标记写进「备注」', plan.fields['备注'] === ideaSourceRef('IDEA0009'))
    ok('🔴 不猜名称：物品名称留空', !('名称' in plan.fields))
    ok('物品重要列留空提示（名称 / 品级 / 来源/出处）',
      ['名称', '品级', '来源/出处'].every(c => plan.emptyImportant.includes(c)))
    const reuse = planIdeaConversion({
      source: { id: 'i2', code: 'IDEA0009', text },
      target: items!,
      targetRows: [row('items', 'r9', { 编号: 'I0001', '能力/效果': text, 备注: '来源：IDEA0009' }, 1)],
      columns: colsOf('items'),
    })
    ok('同一来源重复转 items ⇒ 复用', reuse.reused?.id === 'r9')
  }

  // ---------- 旧目标行为不变 ----------
  {
    const fs = planIdeaConversion({
      source: { id: 'i3', code: 'IDEA0003', text: '血纹随谎言加深' },
      target: ideaTargetOf('foreshadow')!, targetRows: [],
      columns: colsOf('foreshadow'),
    })
    ok('伏笔目标仍写「备注」来源标记', fs.ok && fs.fields['备注'] === '来源：IDEA0003')
    const missing = planIdeaConversion({
      source: { id: 'i4', code: 'IDEA0004', text: 'x' },
      target: terms!, targetRows: [], columns: ['编号', '名称', '备注'],
    })
    ok('缺承接列仍整批拒绝（不建半行）', !missing.ok && !!missing.reason.includes('定义（一句话）'))
  }

  console.log(`\nideaConvertTargets: ${pass} passed, ${fail} failed`)
  if (fail) process.exit(1)
}

main()
