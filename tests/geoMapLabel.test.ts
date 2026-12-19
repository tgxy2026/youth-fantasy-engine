// ============ 地图标签、制图渲染与分图比例尺闸（3.9.5 制图升级）============
//
// 本闸钉住：
//   ① 画布标签为单行干净地名「{mk.name}」，不复活「类别 · N 格」第二行；
//   ② 字号统一按屏幕像素恒定（fsBase = 20、层级 -1.5/级、下限 15，再换算到 fsScreen 11~16px / kSafe），
//      负向：不许复活旧的精/粗两档聚合大格（CELL_KM_STEPS / aggregateCells）；
//   ③ 视觉重心定位（computeVisualCenter）与浏览态有机轮廓（computeOrganicFillPath）；
//   ④ geometry 无 CELL_KM_STEPS / aggregateCells，G 仍 = 36；分图比例尺由 parseKmPerCell 驱动；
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

console.log('—— geoMapLabel：地图标签、视觉重心与分图比例尺闸 ——')

const editor = read('src/components/world/GeoMapEditor.tsx')
const geom = read('src/components/world/geoMapGeometry.ts')
const model = read('src/components/world/useGeoMapModel.ts')
const hotkeys = read('src/components/world/useGeoMapHotkeys.ts')
const pointer = read('src/components/world/useGeoMapPointer.ts')
const layout = read('src/components/world/geoMapLayout.ts')
const hud = read('src/components/world/GeoMapFloatingHud.tsx')
const statusBar = read('src/components/world/GeoMapStatusBar.tsx')
// 4.0 Phase B：GeoMapParts 拆为侧栏 / 弹窗 / 详情，断言口径不变、合并读取源文件
const parts = read('src/components/world/GeoMapParts.tsx')
  + read('src/components/world/GeoMapSidebar.tsx')
  + read('src/components/world/GeoMapDialogs.tsx')
  + read('src/components/world/GeoMapDetailPanel.tsx')

// ---------- ① 标签格式：单行干净地名 ----------
{
  ok('① 画布标签为单行干净地名（{mk.name}）',
    editor.includes('{mk.name}') && editor.includes('dominantBaseline="central"'))
  ok('① 负向：画布上不再渲染「类别 · N 格」第二行',
    !editor.includes('· {vs.count} 格') && !/\} 格<\/text>/.test(editor))
  ok('① 负向：画布内不再印「点击看详情 · 拖动整体平移」操作说明废话',
    !editor.includes('点击看详情 · 拖动整体平移'))
}

// ---------- ② 字号与屏幕恒定：无档位聚合 ----------
{
  ok('② 字号基础值统一 20（不再按精度分档）',
    layout.includes('const fsBase = 20'))
  ok('② 层级递减 1.5/级，下限 15',
    layout.includes('const fs = Math.max(15, fsBase - depth * 1.5)'))
  ok('② 负向：不再有精/粗聚合算式（CELL_KM_STEPS / stepCellKm）',
    !editor.includes('CELL_KM_STEPS') && !editor.includes('stepCellKm') && !editor.includes('aggregateCells'))
  ok('② 标签字号按屏幕像素恒定（11~16px，再除回视图单位 fsView）',
    layout.includes('const fsScreen = Math.min(16, Math.max(11, fs * 0.75))')
    && layout.includes('const fsView = fsScreen / kSafe'))
  ok('② 名字放不下就不硬塞（根范围 / 悬停 / 点状符号仍显示）',
    layout.includes('const showLabel = depth === 0 || active || isPoint || wPx >= needPx')
    && editor.includes('{showLabel && (')
    && editor.includes('fontSize={fsView}'))
}

// ---------- ③ 制图升级与视觉重心 ----------
{
  ok('③ 使用内部视觉重心与子范围避让重心定位地名与点状符号',
    layout.includes('computeVisualCenter(') && layout.includes('computeFreeVisualCenter(') && geom.includes('export function computeVisualCenter('))
  ok('③ 区域层 / 叠加层 / 标注层三层分离且具屏幕防堆叠排布',
    editor.includes('data-layer="map-regions"') && editor.includes('data-layer="map-overlays"') && editor.includes('data-layer="map-labels"') && editor.includes('labelLayouts'))
  ok('③ 浏览态使用有机海岸线填充，绘制态切回精确格网闭环',
    layout.includes('computeOrganicFillPath(') && layout.includes('computeCellFillPath('))
  ok('③ 左上角支持跨图穿透面包屑，详情/画布均提供详图入口',
    hud.includes('地图层级面包屑') && editor.includes('enterChildMap') && editor.includes('navigateBreadcrumb'))
}

// ---------- ④ 单图统一六边形格网 + 分图比例尺 + 纯图片静态模式 ----------
{
  ok('④ geometry 不再导出 CELL_KM_STEPS / aggregateCells，G 仍 = 36',
    !geom.includes('CELL_KM_STEPS') && !geom.includes('aggregateCells') && geom.includes('export const G = 36'))
  ok('④ 模型层通过 worldToHex 完成六边形换算与刚体轴向平移',
    pointer.includes('worldToHex(wx, wy, G)') && pointer.includes('translateHexCell('))
  ok('④ 模型层通过 parseKmPerCell 读取各图独立比例尺（无精/粗聚合档位）',
    model.includes("parseKmPerCell(curMap?.data['每格公里'])") && !model.includes('stepCellKm'))
  ok('④ 纯图片静态模式彻底隔离手绘、新增与快捷键',
    editor.includes('isImageMode') && statusBar.includes('纯图片静态展示模式')
    && pointer.includes("if (mapMode === '图片')") && hotkeys.includes("if (h.mapMode === '图片') return"))
}

// ---------- ⑤ 格数查询入口保留 ----------
{
  ok('⑤ 详情面板仍显示「当前形状：N 格」与按比例尺换算的面积',
    parts.includes('当前形状：<span className="text-amber">{cells} 格</span>') && parts.includes('formatArea(cells, kmPerCell)'))
  ok('⑤ 范围选择器仍显示「已画 N 格」', parts.includes('已画 {it.drawn} 格'))
}

console.log(`\ngeoMapLabel: ${pass} passed, ${fail} failed`)
if (fail > 0) process.exitCode = 1
