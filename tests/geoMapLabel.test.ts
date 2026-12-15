// ============ 地图标签与统一度量闸（2026-12-15 重写；前身 3.1.2 geoMapLabel）============
//
// 口径变迁：
//   · 2026-10-17 主人定：单行「名称（类别）」、不显示格数；字号随层级递减；
//   · 2026-10-29 主人验收：字号按屏幕恒定（11~16px），小范围放不下就不硬塞；
//   · 2026-12-15 主人：**取消「精 / 粗」两档，统一一个度量单位（1 格 = 1 公里）** ——
//     字号不再按档位分 20 / 13，统一取 20 一档；geometry 不再导出 CELL_KM_STEPS / aggregateCells。
// 本闸钉住：
//   ① 画布标签仍为单行「名称（类别）」，不复活「类别 · N 格」第二行；
//   ② 字号统一 1 格 = 1 公里档：fsBase 20、层级 -1.5/级、下限 15；负向：不许再有 cellKm 档位分叉；
//   ③ 屏幕恒定换算（11~16px）与选中提示行偏移仍用 fsView；
//   ④ geometry 不再有 CELL_KM_STEPS / aggregateCells，G 仍 = 36；模型层不读「每格公里」；
//   ⑤ 格数查询入口保留（详情面板「当前形状：N 格」、范围选择器「已画 N 格」）。
import fs from 'node:fs'
import path from 'node:path'

let pass = 0, fail = 0
function ok(name: string, cond: boolean, extra = '') {
  if (cond) { pass++; console.log(`PASS ${name}`) }
  else { fail++; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}

const ROOT = process.cwd()
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), 'utf8')

console.log('—— geoMapLabel：统一单位下的地图标签与字号闸 ——')

const editor = read('src/components/world/GeoMapEditor.tsx')

// ---------- ① 标签格式：单行「名称（类别）」 ----------
{
  ok('① 画布标签为单行「名称（类别）」（主人示例口径：苍澜大陆（大陆））',
    editor.includes('>{mk.name}（{mk.category}）</text>'))
  ok('① 负向：画布上不再渲染「类别 · N 格」第二行',
    !editor.includes('· {vs.count} 格') && !/\} 格<\/text>/.test(editor))
}

// ---------- ② 统一度量：字号只有一档（去掉 cellKm 分叉） ----------
{
  ok('② 字号基础值统一 20（1 格 = 1 公里档，不再按精度分档）',
    editor.includes('const fsBase = 20'))
  ok('② 层级递减 1.5/级，下限 15',
    editor.includes('const fs = Math.max(15, fsBase - depth * 1.5)'))
  ok('② 负向：不再有 cellKm 档位算式（精 20 / 粗 13）',
    !editor.includes('cellKm') && !editor.includes('CELL_KM_STEPS') && !editor.includes('stepCellKm'))
  ok('② 负向：不再有旧的固定字号 Math.max(11, 16 - depth * 2)',
    !editor.includes('Math.max(11, 16 - depth * 2)'))
}

// ---------- ③ 屏幕恒定 + 选中提示偏移 ----------
{
  ok('③ 选中提示行偏移跟随换算后的字号（fsView + 3，不再是 fs * 2 + 3）',
    editor.includes('y={shape.bbox.y - 5 / kSafe + fsView + 3 / kSafe}') && !editor.includes('fs * 2 + 3'))
  ok('⑥ 标签字号按屏幕像素恒定（11~16px，再除回视图单位 fsView）',
    editor.includes('const fsScreen = Math.min(16, Math.max(11, fs * 0.75))')
    && editor.includes('const fsView = fsScreen / kSafe'))
  ok('⑥ 名字放不下就不硬塞（按字数估宽；根范围 / 悬停仍显示）',
    editor.includes('const needPx = (mk.name.length + mk.category.length + 3) * fsScreen * 0.6')
    && editor.includes('const showLabel = depth === 0 || active || wPx >= needPx')
    && editor.includes('{showLabel && (')
    && editor.includes('fontSize={fsView}'))
}

// ---------- ④ 统一单位：geometry 无档位 / 无聚合 ----------
{
  const geom = read('src/components/world/geoMapGeometry.ts')
  ok('④ 统一 1 格 = 1 公里：geometry 不再导出 CELL_KM_STEPS / aggregateCells',
    !geom.includes('CELL_KM_STEPS') && !geom.includes('aggregateCells') && geom.includes('export const G = 36'))
  const model = read('src/components/world/useGeoMapModel.ts')
  ok('④ 模型层不再读「每格公里」、不再切档',
    !model.includes('每格公里') && !model.includes('cellKm') && !model.includes('stepCellKm'))
}

// ---------- ⑤ 格数查询入口保留 ----------
{
  const parts = read('src/components/world/GeoMapParts.tsx')
  ok('⑤ 详情面板仍显示「当前形状：N 格」',
    parts.includes('当前形状：<span className="text-amber">{cells} 格</span>'))
  ok('⑤ 范围选择器仍显示「已画 N 格」', parts.includes('已画 {it.drawn} 格'))
}

console.log(`\ngeoMapLabel: ${pass} passed, ${fail} failed`)
if (fail > 0) process.exitCode = 1
