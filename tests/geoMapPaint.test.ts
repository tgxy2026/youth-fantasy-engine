// ============ 地图格子涂/擦规则 · 纯函数闸（2026-12-15 重写）============
//
// 重写背景：
//   · 统一度量单位：1 格 = 1 公里（「精 / 粗」两档取消，CELL_KM_STEPS / aggregateCells 删除）；
//   · 旧实现的绘制坐标两处错位（selRect 起点用 viewBox、`cellAt` 后又除 cellKm），
//     实测 10km 档点一下画布 480 格直接变 0 格 —— 现在规则收成纯函数，坐标只有一个换算点。
// 本闸钉住：
//   ① applyBrush 涂：祖先约束（必须落在每个已绘制祖先内）、异系占用冲突跳过、已拥有不重复计数；
//   ② applyBrush 擦：子孙占用的格保留并 skipped；
//   ③ rectCells 矩形枚举与超限保护（MAX_BOX_CELLS）；
//   ④ computeCellFillPath 圆角化（Q）与直角默认路径兼容；
//   ⑤ 统一单位：geometry 不再导出 CELL_KM_STEPS / aggregateCells，单格世界边长 G 不变。
import * as geo from '@/components/world/geoMapGeometry'
import {
  applyBrush, rectCells, MAX_BOX_CELLS, type BrushRules,
} from '@/components/world/geoMapPaint'

let pass = 0, fail = 0
function ok(name: string, cond: boolean, extra = '') {
  if (cond) { pass++; console.log(`PASS ${name}`) }
  else { fail++; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}
const set = (...cells: string[]) => new Set(cells)

console.log('—— geoMapPaint：涂/擦规则 + 圆角闭环 + 统一单位 ——')

// ---------- ① 涂 ----------
{
  const emptyRules: BrushRules = { ancestorSets: [], foreignSets: [], descendantSets: [] }
  const r1 = applyBrush(set('0,0'), ['1,0', '2,0'], 'paint', emptyRules)
  ok('涂格：新格全部加入，added 计数正确', r1.added === 2 && r1.removed === 0 && r1.skipped === 0 && r1.next.has('2,0') && r1.next.size === 3, JSON.stringify(r1))
  ok('已是自己的格不重复计数', applyBrush(set('0,0'), ['0,0'], 'paint', emptyRules).added === 0)
  ok('不修改传入集合（纯函数）', (() => { const cur = set('0,0'); applyBrush(cur, ['1,0'], 'paint', emptyRules); return cur.size === 1 })())

  const withAnc: BrushRules = {
    ancestorSets: [set('0,0', '1,0', '0,1', '1,1')],
    foreignSets: [], descendantSets: [],
  }
  const r2 = applyBrush(set(), ['0,0', '2,2'], 'paint', withAnc)
  ok('涂格必须落在已绘制祖先是之内：界外格跳过', r2.added === 1 && r2.skipped === 1 && r2.next.has('0,0') && !r2.next.has('2,2'), JSON.stringify(r2))

  const withEmptyAnc: BrushRules = { ancestorSets: [set()], foreignSets: [], descendantSets: [] }
  ok('未绘制的祖先不设限（空集合不算约束）', applyBrush(set(), ['9,9'], 'paint', withEmptyAnc).added === 1)

  const withForeign: BrushRules = {
    ancestorSets: [], foreignSets: [set('5,5')], descendantSets: [],
  }
  const r3 = applyBrush(set(), ['5,5', '5,6'], 'paint', withForeign)
  ok('与无祖先关系的其它范围同格冲突 → 跳过', r3.added === 1 && r3.skipped === 1 && !r3.next.has('5,5') && r3.next.has('5,6'))

  const chainAnc = applyBrush(set(), ['9,9'], 'paint', {
    ancestorSets: [set('0,0'), set('9,9')], foreignSets: [], descendantSets: [],
  })
  ok('有多个祖先时需同时满足全部', chainAnc.added === 0 && chainAnc.skipped === 1)
}

// ---------- ② 擦 ----------
{
  const rules: BrushRules = {
    ancestorSets: [], foreignSets: [set('3,3')],
    descendantSets: [set('1,0')],
  }
  const r = applyBrush(set('0,0', '1,0', '2,0'), ['0,0', '1,0', '2,0', '8,8'], 'erase', rules)
  ok('擦除：被子孙占用的格保留并计入 skipped', r.removed === 2 && r.skipped === 1 && r.next.has('1,0') && !r.next.has('0,0') && !r.next.has('2,0'), JSON.stringify(r))
  ok('擦除：不存在的格不计数也不报错', applyBrush(set('0,0'), ['5,5'], 'erase', rules).removed === 0)
  ok('擦除不校验祖先（祖先之外不该有自己的格，但规则不额外拦）', applyBrush(set('9,9'), ['9,9'], 'erase', rules).removed === 1)
}

// ---------- ③ 矩形枚举 ----------
{
  const cells = rectCells(0, 0, 1, 1)
  ok('rectCells 2×2 → 4 格且不重复', Array.isArray(cells) && cells.length === 4 && new Set(cells).size === 4 && cells!.includes('1,1'), String(cells))
  const flipped = rectCells(2, 1, 0, 0)
  ok('rectCells 起终点颠倒仍按外接矩形枚举', flipped?.length === 6 && flipped.includes('0,0') && flipped.includes('2,1'))
  ok('rectCells 超限返回 null（不让一拖把整张画布框进去卡死主线程）', rectCells(0, 0, 100, 100, 100) === null)
  ok('MAX_BOX_CELLS = 20000（与 Agent 单次改格上限同量级）', MAX_BOX_CELLS === 20000)
}

// ---------- ④ 六边形圆角闭环 ----------
{
  const sq = set('0,0', '1,0', '0,1', '1,1')
  const sharp = geo.computeCellFillPath(sq, 10)
  ok('默认（无圆角）保持直边六边形闭环：仍是 1 条、无 Q', sharp.split('M').filter(Boolean).length === 1 && !sharp.includes('Q'))
  const round = geo.computeCellFillPath(sq, 10, 2)
  ok('圆角：2×2 六边形块每个外拐角 Q 圆角化，单条闭环', round.split('M').filter(Boolean).length === 1 && (round.match(/Q/g) ?? []).length >= 10 && round.endsWith(' Z'), round)
  const one = geo.computeCellFillPath(set('2,3'), 10, 2)
  ok('圆角：单格六边形也可圆角（6 个 Q，M…Z）', (one.match(/Q/g) ?? []).length === 6 && one.startsWith('M') && one.endsWith(' Z'), one)
  const ring = set('0,0', '1,0', '2,0', '0,1', '2,1', '0,2', '1,2', '2,2')
  const rRing = geo.computeCellFillPath(ring, 10, 2)
  ok('圆角：环形空洞外围两条 Q 闭环（evenodd 镂空仍成立）', rRing.split('M').filter(Boolean).length === 2 && (rRing.match(/Z/g) ?? []).length === 2, rRing)
  ok('圆角不会产出 NaN', !/NaN|Infinity/.test(rRing + round))
  ok('空集仍返回空串', geo.computeCellFillPath(set(), 10, 2) === '')
}

// ---------- ⑤ 统一度量单位 + 六边形外接盒 ----------
{
  ok('geometry 不再导出 CELL_KM_STEPS（精/粗两档取消）', !('CELL_KM_STEPS' in geo))
  ok('geometry 不再导出 aggregateCells（无聚合大格）', !('aggregateCells' in geo))
  ok('每格水平宽仍为 G = 36', geo.G === 36)

  const shape = geo.shapeOfCells(set('2,3', '3,4'))
  const c0 = geo.hexCenter(2, 3, geo.G)
  const c1 = geo.hexCenter(3, 4, geo.G)
  ok('shapeOfCells 按实际六边形外接盒计算 bbox',
    Math.abs(shape.bbox.x - (c0.x - geo.HEX_W / 2)) < 0.01
    && Math.abs(shape.bbox.y - (c0.y - geo.HEX_R)) < 0.01
    && Math.abs((shape.bbox.x + shape.bbox.w) - (c1.x + geo.HEX_W / 2)) < 0.01
    && Math.abs((shape.bbox.y + shape.bbox.h) - (c1.y + geo.HEX_R)) < 0.01,
    JSON.stringify(shape.bbox))
  ok('shapeOfCells 空集合不炸（bbox 全 0）', geo.shapeOfCells(set()).bbox.w === 0)
}

console.log(`\ngeoMapPaint: ${pass} passed, ${fail} failed`)
if (fail > 0) process.exitCode = 1
