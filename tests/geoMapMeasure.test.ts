// ============ 地图测距（4.0 Phase B）：轴向距离 / 每格公里换算 / 纯图片禁用 ============
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { G, hexCenter, hexNeighbors } from '../src/components/world/geoMapGeometry'
import { hexAxialDistance, measureCells, measureWorldPoints } from '../src/components/world/geoMapMeasure'

let pass = 0, fail = 0
function ok(name: string, cond: boolean, extra = '') {
  if (cond) { pass++; console.log(`PASS ${name}`) }
  else { fail++; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}
const read = (p: string) => readFileSync(path.join(process.cwd(), p), 'utf8')

function main() {
  // ---------- ① 六边形轴向距离（cube distance）----------
  {
    ok('同格距离 = 0', hexAxialDistance({ gx: 2, gy: 3 }, { gx: 2, gy: 3 }) === 0)
    const center = { gx: 2, gy: 3 }
    const neighbors = hexNeighbors(2, 3)
    ok('相邻 6 个方向距离都为 1', neighbors.length === 6 && neighbors.every(n => hexAxialDistance(center, { gx: n[0], gy: n[1] }) === 1),
      neighbors.map(n => hexAxialDistance(center, { gx: n[0], gy: n[1] })).join(','))
    ok('对称性：A→B 与 B→A 一致', hexAxialDistance({ gx: 0, gy: 0 }, { gx: 4, gy: 2 }) === hexAxialDistance({ gx: 4, gy: 2 }, { gx: 0, gy: 0 }))
    ok('跨奇偶行距离正确（0,0 → 1,1 应为 2）', hexAxialDistance({ gx: 0, gy: 0 }, { gx: 1, gy: 1 }) === 2,
      String(hexAxialDistance({ gx: 0, gy: 0 }, { gx: 1, gy: 1 })))
    ok('较远距离：0,0 → 4,3 应为 6', hexAxialDistance({ gx: 0, gy: 0 }, { gx: 4, gy: 3 }) === 6,
      String(hexAxialDistance({ gx: 0, gy: 0 }, { gx: 4, gy: 3 })))
  }

  // ---------- ② 按每格公里换算与文案 ----------
  {
    const a = { gx: 0, gy: 0 }, b = { gx: 5, gy: 0 }
    ok('每格 1 公里：5 格 = 5 公里', measureCells(a, b, 1).label === '5 格 · 约 5 公里', measureCells(a, b, 1).label)
    ok('每格 0.1 公里：5 格 = 0.5 公里显示为 500 米', measureCells(a, b, 0.1).label === '5 格 · 约 500 米', measureCells(a, b, 0.1).label)
    ok('每格 20 公里：5 格 = 100 公里', measureCells(a, b, 20).label === '5 格 · 约 100 公里', measureCells(a, b, 20).label)
    const zero = measureCells(a, a, 1)
    ok('同格 0 格 · 约 0 米', zero.cells === 0 && zero.km === 0 && zero.label === '0 格 · 约 0 米', zero.label)
    ok('非法每格公里回退 1', measureCells(a, b, NaN).km === 5 && measureCells(a, b, -3).km === 5)
    ok('km 保留精确数值（cells × kmPerCell）', Math.abs(measureCells(a, b, 0.25).km - 1.25) < 1e-9)
  }

  // ---------- ③ 世界坐标 → 最近格 → 距离 ----------
  {
    const p0 = hexCenter(0, 0, G)
    const p3 = hexCenter(3, 0, G)
    const r = measureWorldPoints(p0, p3, 2)
    ok('世界坐标点按唯一换算链落到格中心，3 格 × 2km = 6km',
      r.cells === 3 && r.km === 6 && r.label === '3 格 · 约 6 公里', r.label)
    const odd = hexCenter(2, 3, G)
    const even = hexCenter(1, 2, G)
    ok('跨奇偶行点测距与直接格距离一致',
      measureWorldPoints(odd, even, 1).cells === hexAxialDistance({ gx: 2, gy: 3 }, { gx: 1, gy: 2 }))
  }

  // ---------- ④ 界面 / 隔离源码闸 ----------
  {
    const topbar = read('src/components/world/GeoMapTopbar.tsx')
    const editor = read('src/components/world/GeoMapEditor.tsx')
    const measureLayer = read('src/components/world/GeoMapMeasureLayer.tsx')
    const pointer = read('src/components/world/useGeoMapPointer.ts')
    const model = read('src/components/world/useGeoMapModel.ts')
    const status = read('src/components/world/GeoMapStatusBar.tsx')
    ok('顶栏标尺按钮只在六边形模式显示（纯图片模式隐藏）',
      /!isImageMode[\s\S]{0,900}标尺/.test(topbar))
    ok('测距图元只在六边形模式分支与 measure 工具下渲染，且带结果文案',
      measureLayer.includes('data-layer="map-measure"') && editor.includes("tool === 'measure' && (")
      && measureLayer.includes('measureWorldPoints(start, end, kmPerCell)') && measureLayer.includes('{measure.label}'))
    ok('标尺交互：点第一点 → 移动预览 → 点第二点固定（再点开始新测量）',
      pointer.includes('onMeasurePoint(w)') && pointer.includes('onMeasureHover(vbToWorld(v.x, v.y))')
      && model.includes('setMeasureFixed(true)') && model.includes('if (!measureStart || measureFixed)'))
    ok('纯图片模式不取点不预览：pointer 图片模式早退在 measure 之前',
      pointer.indexOf("if (mapMode === '图片')") < pointer.indexOf("if (tool === 'pin' || tool === 'measure')"))
    ok('测距不落库：measure 纯函数不依赖 db，模型里测距分支不写库',
      !read('src/components/world/geoMapMeasure.ts').includes('@/lib/db')
      && !/handleMeasurePoint[\s\S]{0,500}db\./.test(model))
    ok('状态条有标尺操作提示', status.includes('标尺：点第一点 · 移动预览 · 点第二点固定'))
    ok('Esc / 再点标尺退出：快捷键走 chooseTool(select)，退出时清空测距',
      read('src/components/world/useGeoMapHotkeys.ts').includes("h.chooseTool('select')")
      && model.includes('resetMeasure()'))
  }

  console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} geoMapMeasure ${pass}/${pass + fail}`)
  if (fail) process.exitCode = 1
}

main()
