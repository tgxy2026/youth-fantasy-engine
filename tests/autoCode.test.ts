// ============ 自动编号：补最小空号（2026-09-29）============
//
// 规则变更：旧版是「最大序号 +1」＋已删除编号不复用（退役池）；
// 社区反馈删错了想补回来补不回来，现改为**顺序补缺**：
//   0001~0005 全在 → 0006；删 0005 → 新增 0005；删 0003 → 新增 0003。
// 这些断言是那条产品决策的唯一钉子 —— 别让它悄悄退回「最大 +1」。
import fs from 'node:fs'
import path from 'node:path'
import { findSelfParentCol, nextAutoCode, nextAutoCodeForTab, nextChildCode } from '../src/lib/ai/autoCode'
import { getTab, GEO_MAPS_TAB } from '../src/lib/schema'
import type { TableRow } from '../src/lib/types'

let pass = 0, fail = 0
function ok(name: string, cond: boolean, extra = '') {
  if (cond) { pass++; console.log(`PASS ${name}`) }
  else { fail++; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}
const row = (id: string, code: string): TableRow =>
  ({ id, projectId: 'p', tabId: 'geography', data: { 编号: code }, order: 0 }) as unknown as TableRow

const codes = (...list: string[]) => list.map((c, i) => row(`r${i}`, c))

// ---------- 顺序补缺（核心）----------
{
  ok('空表 → 0001（用表默认前缀 G）', nextAutoCode('geography', []) === 'G0001', nextAutoCode('geography', []))
  ok('0001~0005 全在 → 0006（顺延）',
    nextAutoCode('geography', codes('G0001', 'G0002', 'G0003', 'G0004', 'G0005')) === 'G0006')
  ok('删掉末尾 0005 → 新增仍是 0005（补末尾空位）',
    nextAutoCode('geography', codes('G0001', 'G0002', 'G0003', 'G0004')) === 'G0005')
  ok('🔴 删掉中间 0003 → 新增是 0003（补中间缺口）',
    nextAutoCode('geography', codes('G0001', 'G0002', 'G0004', 'G0005')) === 'G0003',
    nextAutoCode('geography', codes('G0001', 'G0002', 'G0004', 'G0005')))
  ok('多个缺口时补最小的那个',
    nextAutoCode('geography', codes('G0001', 'G0003', 'G0007')) === 'G0002')
  ok('只删了 0001 → 新增补 0001',
    nextAutoCode('geography', codes('G0002', 'G0003')) === 'G0001')
}

// ---------- 前缀 ----------
{
  ok('用表默认前缀（nations → N）', nextAutoCode('nations', []) === 'N0001')
  ok('前缀 IDEA（灵感素材）也能补缺',
    nextAutoCode('ideas', codes('IDEA0001', 'IDEA0003')) === 'IDEA0002')
  ok('表内编号带别的前缀时沿用该前缀',
    nextAutoCode('geography', codes('X0001', 'X0002')) === 'X0003')
}

// ---------- 草稿优先 + 健壮性 ----------
{
  const rows = codes('G0001', 'G0002')
  ok('未落盘草稿参与计算（草稿改了编号也算已占用）',
    nextAutoCode('geography', rows, { r0: { 编号: 'G0009' } }) === 'G0003')
  ok('空编号行不影响（跳过）', nextAutoCode('geography', [...rows, row('rx', '')]) === 'G0003')
  ok('编号无数字部分（纯字母）不影响续号',
    nextAutoCode('geography', [...rows, row('ry', 'GABC')]) === 'G0003')
}
{
  // 自定义编号列名
  const rows = [{ id: 'a', projectId: 'p', tabId: 'geography', data: { 序号: 'G0002' }, order: 0 }] as unknown as TableRow[]
  ok('支持自定义编号列名', nextAutoCode('geography', rows, {}, '序号') === 'G0001')
}

const rowsWithName = (id: string, code: string, name: string, parent = '', tabId = 'geography', displayCol = '名称', parentCol = '层级归属'): TableRow =>
  ({ id, projectId: 'p', tabId, data: { 编号: code, [displayCol]: name, [parentCol]: parent }, order: 0 }) as unknown as TableRow

// ---------- 子条目编号（补最小未使用正整数 · 4.0.3）----------
{
  ok('子条目：无子项 → -001', nextChildCode('G0001', []) === 'G0001-001')
  ok('子条目：已有 -001/-002 → -003',
    nextChildCode('G0001', codes('G0001', 'G0001-001', 'G0001-002')) === 'G0001-003')
  ok('🔴 子条目：删掉中间 -002 → 补 -002（防原 siblingCount+1 撞号）',
    nextChildCode('G0001', codes('G0001', 'G0001-001', 'G0001-003')) === 'G0001-002')
  ok('子条目：删掉首个 -001 → 补 -001',
    nextChildCode('G0001', codes('G0001', 'G0001-002', 'G0001-003')) === 'G0001-001')
  ok('子条目：孙级 G0001-001-001 不干扰父级直接子序号',
    nextChildCode('G0001', codes('G0001', 'G0001-001', 'G0001-001-001')) === 'G0001-002')
  ok('子条目：未落盘草稿占用的子编号不可抢用',
    nextChildCode('G0001', codes('G0001', 'G0001-001'), { r0: { 编号: 'G0001-002' } }) === 'G0001-003')
  ok('子条目：父级无编号回退名称（含正则特殊字符）也能正确补号',
    nextChildCode('东海(秘境)+', codes('东海(秘境)+-001', '东海(秘境)+-003')) === '东海(秘境)+-002')
}

// ---------- 混合平铺与层级编号下的顶层续号（4.0.3）----------
{
  ok('混用 G0001 与 G0001-001/-002 → 顶层续 G0003',
    nextAutoCode('geography', codes('G0001', 'G0001-001', 'G0001-002', 'G0002')) === 'G0003')
  ok('混用层级子编号时顶层仍补最小空号 G0002',
    nextAutoCode('geography', codes('G0001', 'G0001-001', 'G0003')) === 'G0002')
  ok('自定义顶层前缀混用子编号 → 沿用 X 前缀续 X0002',
    nextAutoCode('geography', codes('X0001', 'X0001-001')) === 'X0002')
  ok('仅有子编号 G0001-001 时顶层从 G0001 开始',
    nextAutoCode('geography', codes('G0001-001')) === 'G0001')
  ok('无父级编号回退产生的 北域-001 不干扰顶层 G 前缀（未传 parentCol）',
    nextAutoCode('geography', codes('北域-001', 'G0001')) === 'G0002')
  ok('仅有 北域-001 时顶层回到默认 G0001（不误沿用 北域-）',
    nextAutoCode('geography', codes('北域-001')) === 'G0001')
  ok('带 parentCol 时子编号 北域-001 不干扰自定义前缀 X',
    nextAutoCode('geography', [
      rowsWithName('p1', 'X0001', '南域'),
      rowsWithName('p2', '', '北域'),
      rowsWithName('c1', '北域-001', '北城', '北域'),
    ], {}, '编号', { parentCol: '层级归属' }) === 'X0002')
}

// ---------- hierarchy / nextAutoCodeForTab（4.0.3）----------
{
  const geoTab = getTab('geography')!
  const nationTab = getTab('nations')!
  const historyTab = getTab('history')!
  const geoRows = [
    rowsWithName('g1', 'G0001', '中州'),
    rowsWithName('g2', 'G0001-001', '望剑城', '中州'),
    rowsWithName('g3', 'G0001-003', '天机城', '中州'),
  ]
  ok('findSelfParentCol 正确识别 geography / nations / history / geomaps',
    findSelfParentCol(geoTab) === '层级归属'
    && findSelfParentCol(nationTab) === '上级'
    && findSelfParentCol(historyTab) === '上级'
    && findSelfParentCol(GEO_MAPS_TAB) === null)
  ok('nextAutoCodeForTab：geography 删中间子项补空号 G0001-002',
    nextAutoCodeForTab(geoTab, geoRows, { 名称: '落星城', 层级归属: '中州' }) === 'G0001-002')
  ok('nextAutoCodeForTab：父级不存在时回退平铺编号 G0002',
    nextAutoCodeForTab(geoTab, geoRows, { 名称: '孤岛', 层级归属: '不存在的大陆' }) === 'G0002')
  ok('nextAutoCodeForTab：草稿修改父级名称/编号优先',
    nextAutoCodeForTab(geoTab, [rowsWithName('g1', '', '旧名')], { 名称: '子城', 层级归属: '新名' }, { g1: { 名称: '新名', 编号: 'G0007' } }) === 'G0007-001')
  ok('nextAutoCodeForTab：history 使用 事件名称 + 上级',
    nextAutoCodeForTab(historyTab, [rowsWithName('h1', 'H0001', '上古大战', '', 'history', '事件名称', '上级')], { 事件名称: '初战', 上级: '上古大战' }) === 'H0001-001')
  ok('nextAutoCodeForTab：nations 使用 名称 + 上级',
    nextAutoCodeForTab(nationTab, [rowsWithName('n1', 'N0001', '青岚宗', '', 'nations', '名称', '上级')], { 名称: '外门', 上级: '青岚宗' }) === 'N0001-001')
  ok('nextAutoCodeForTab：geomaps 保持平铺 MAP0001',
    nextAutoCodeForTab(GEO_MAPS_TAB, [], { 名称: '详图', 上级地图: '总图' }) === 'MAP0001')

  // 静态接线闸：UI addChild 与 5 处 MCP 调用点统一走 nextAutoCodeForTab
  const root = process.cwd()
  const files = [
    'src/components/sheets/useTableTree.ts',
    'src/lib/agentHost/batchTableOps.ts',
    'src/lib/agentHost/executorWriteOps.ts',
    'src/lib/agentHost/mapExtraOps.ts',
    'src/lib/agentHost/mapOps.ts',
  ]
  for (const rel of files) {
    const src = fs.readFileSync(path.join(root, rel), 'utf8')
    ok(`静态接线：${rel} 使用 nextAutoCodeForTab 且无直调 nextAutoCode(`,
      src.includes('nextAutoCodeForTab(') && !/\bnextAutoCode\(/.test(src))
  }
}

console.log(`\nautoCode: ${pass} passed, ${fail} failed`)
if (fail > 0) process.exit(1)
