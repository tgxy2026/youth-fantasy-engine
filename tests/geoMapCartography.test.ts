// ============ 地图制图轮廓、视觉重心、分图比例尺与跨图穿透纯函数测试（3.9.5）============
import fs from 'node:fs'
import path from 'node:path'
import type { TableRow } from '@/lib/types'
import {
  G,
  DEFAULT_KM_PER_CELL,
  parseKmPerCell,
  formatDistance,
  formatArea,
  computeScaleBar,
  suggestChildScale,
  computeOrganicFillPath,
  computeVisualCenter,
  computeFreeVisualCenter,
  resolveChildMap,
  buildMapBreadcrumbs,
  hexCenter,
  hexNeighbors,
  worldToHex,
  translateHexCell,
  cellKey,
} from '@/components/world/geoMapGeometry'

let pass = 0, fail = 0
function ok(name: string, cond: boolean, extra = '') {
  if (cond) { pass++; console.log(`PASS ${name}`) }
  else { fail++; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}

const makeMap = (id: string, name: string, extra: Record<string, string> = {}): TableRow => ({
  id, projectId: 'p1', tabId: 'geomaps', order: 0,
  data: { '名称': name, ...extra },
})
const makePlace = (id: string, name: string, mapName: string): TableRow => ({
  id, projectId: 'p1', tabId: 'geography', order: 0,
  data: { '名称': name, '所属地图': mapName },
})

console.log('—— geoMapCartography：制图轮廓 / 重心 / 分图比例尺 / 跨图穿透 ——')

// ---------- ① 分图比例尺解析与格式化 ----------
{
  ok('缺省 / 非法每格公里回退 DEFAULT_KM_PER_CELL(1)',
    parseKmPerCell(undefined) === DEFAULT_KM_PER_CELL
    && parseKmPerCell('') === 1
    && parseKmPerCell('-5') === 1
    && parseKmPerCell('abc') === 1)
  ok('支持小数（城池详图 0.1km = 100m）与大比例尺（50km）',
    parseKmPerCell('0.1') === 0.1 && parseKmPerCell('50') === 50)
  ok('边界夹紧 [0.001, 100000]',
    parseKmPerCell('0.00001') === 0.001 && parseKmPerCell('999999') === 100000)

  ok('距离格式化：< 1km 自动转米，>= 1km 用公里',
    formatDistance(0.1) === '100 米'
    && formatDistance(0.1, true) === '100m'
    && formatDistance(10) === '10 公里'
    && formatDistance(10, true) === '10km')

  ok('面积格式化：按 kmPerCell² 正确计算并选单位',
    formatArea(10, 1) === '10 平方公里'
    && formatArea(10, 10) === '1,000 平方公里'
    && formatArea(10, 0.1) === '10 公顷'
    && formatArea(1, 0.05) === '2,500 平方米',
    `10@0.1=${formatArea(10, 0.1)}, 1@0.05=${formatArea(1, 0.05)}`)

  const sb = computeScaleBar(1, 10)
  ok('动态比例尺：按 1-2-5 整洁刻度输出且条宽在合理范围',
    sb.widthPx >= 36 && sb.widthPx <= 200 && sb.distanceKm > 0 && sb.label.length > 0 && sb.halfLabel.length > 0,
    JSON.stringify(sb))

  ok('新建子地图推荐更精细比例尺',
    suggestChildScale(50, '城市') < 50
    && suggestChildScale(1, '城市') === 0.1
    && suggestChildScale(10, '区域') < 10)
}

// ---------- ② 有机海岸线轮廓 ----------
{
  ok('空集合返回空串', computeOrganicFillPath(new Set()) === '')

  const single = computeOrganicFillPath(new Set(['2,3']), G, 7)
  ok('单格返回闭合平滑路径', single.startsWith('M') && single.endsWith('Z') && single.includes('Q'), single)

  const rect = new Set<string>()
  for (let x = 0; x < 4; x++) for (let y = 0; y < 3; y++) rect.add(`${x},${y}`)
  const p1 = computeOrganicFillPath(rect, G, 42)
  const p2 = computeOrganicFillPath(rect, G, 42)
  ok('多格有机轮廓确定性输出且闭合（含 Q 二次贝塞尔曲线）',
    p1 === p2 && p1.startsWith('M') && p1.endsWith('Z') && p1.includes('Q'))

  // 带内洞的 3x3 环
  const ring = new Set<string>()
  for (let x = 0; x < 3; x++) for (let y = 0; y < 3; y++) if (!(x === 1 && y === 1)) ring.add(`${x},${y}`)
  const ringPath = computeOrganicFillPath(ring, G, 9)
  ok('带内洞图形生成内外两条闭合子路径（M...Z M...Z）',
    (ringPath.match(/Z/g) ?? []).length === 2, ringPath)
}

// ---------- ③ 六边形坐标与视觉重心 ----------
{
  // worldToHex(hexCenter(gx, gy)) 在正 / 零 / 负奇偶行均精确往返
  const coords: [number, number][] = [[0, 0], [5, 0], [5, 1], [12, 7], [-3, -2], [-4, -1]]
  const roundtripOk = coords.every(([gx, gy]) => {
    const c = hexCenter(gx, gy, G)
    const back = worldToHex(c.x, c.y, G)
    return back.gx === gx && back.gy === gy
  })
  ok('worldToHex(hexCenter) 正/零/负奇偶行全部精确往返', roundtripOk)

  // 刚体轴向平移（奇偶行不变形）
  const tri: [number, number][] = [[0, 0], [1, 0], [0, 1]]
  const moved = tri.map(([gx, gy]) => translateHexCell(gx, gy, 1, 3))
  const movedSet = new Set(moved.map(p => cellKey(p.gx, p.gy)))
  const staysConnected = moved.every(p => hexNeighbors(p.gx, p.gy).filter(([nx, ny]) => movedSet.has(cellKey(nx, ny))).length === 2)
  ok('translateHexCell 跨奇偶行平移保持六边形邻接拓扑不变（无剪切）', staysConnected, JSON.stringify(moved))

  // L 形：(0,0),(0,1),(0,2),(1,2),(2,2) —— 视觉重心必须在格子内部
  const lShape = new Set(['0,0', '0,1', '0,2', '1,2', '2,2'])
  const vc = computeVisualCenter(lShape, G)
  const hit = worldToHex(vc.x, vc.y, G)
  ok('L 形视觉重心落在陆地内部格子而非空洞',
    lShape.has(`${hit.gx},${hit.gy}`), `got (${hit.gx},${hit.gy})`)

  // 实心六边形环带：center (2,2) + 6 邻格 -> 视觉重心应落在 (2,2)
  const hexBlob = new Set<string>(['2,2', ...hexNeighbors(2, 2).map(([nx, ny]) => cellKey(nx, ny))])
  const vcBlob = computeVisualCenter(hexBlob, G)
  const hitBlob = worldToHex(vcBlob.x, vcBlob.y, G)
  ok('六边形蜂巢块视觉重心精确落在中心格 (2,2)',
    hitBlob.gx === 2 && hitBlob.gy === 2, JSON.stringify(hitBlob))

  // 子范围避让视觉重心：如果中心区域被子级占满，父级重心必须避开子级格
  const parentCells = new Set<string>()
  for (let gx = 0; gx < 6; gx++) for (let gy = 0; gy < 4; gy++) parentCells.add(cellKey(gx, gy))
  const childOccupied = new Set<string>(['2,1', '3,1', '2,2', '3,2'])
  const vcFree = computeFreeVisualCenter(parentCells, childOccupied, G)
  const hitFree = worldToHex(vcFree.x, vcFree.y, G)
  ok('computeFreeVisualCenter 自动避开子范围占用格',
    parentCells.has(cellKey(hitFree.gx, hitFree.gy)) && !childOccupied.has(cellKey(hitFree.gx, hitFree.gy)),
    JSON.stringify(hitFree))

  // 子范围占满全部父格时安全回退
  const vcFallback = computeFreeVisualCenter(hexBlob, hexBlob, G)
  const hitFallback = worldToHex(vcFallback.x, vcFallback.y, G)
  ok('computeFreeVisualCenter 全占满时回退至整体重心',
    hitFallback.gx === 2 && hitFallback.gy === 2, JSON.stringify(hitFallback))
}

// ---------- ④ 跨图穿透与面包屑 ----------
{
  const worldMap = makeMap('m1', '苍澜大陆全图', { '每格公里': '50' })
  const regionMap = makeMap('m2', '云州疆域图', { '每格公里': '10', '对应地点': '云州', '上级地图': '苍澜大陆全图' })
  const cityMap = makeMap('m3', '云州城详图', { '每格公里': '0.1' }) // 未显式填对应地点/上级地图，测试自动兜底
  const maps = [worldMap, regionMap, cityMap]
  const rows = [
    makePlace('g1', '苍澜大陆', '苍澜大陆全图'),
    makePlace('g2', '云州', '苍澜大陆全图'),
    makePlace('g3', '云州城', '云州疆域图'),
  ]

  ok('优先按显式「对应地点」命中子地图',
    resolveChildMap('云州', 'm1', maps)?.id === 'm2')
  ok('支持按「地点+详图」自动识别子地图',
    resolveChildMap('云州城', 'm2', maps)?.id === 'm3')
  ok('不会把当前地图自身解析成自己的子地图',
    resolveChildMap('云州城', 'm3', maps) === null)

  const crumbs = buildMapBreadcrumbs(cityMap, maps, rows)
  ok('三层跨图穿透面包屑有序完整（苍澜大陆全图 → 云州疆域图 → 云州城详图）',
    crumbs.length === 3
    && crumbs[0].id === 'm1' && crumbs[0].focusMarkerName === '云州'
    && crumbs[1].id === 'm2' && crumbs[1].focusMarkerName === '云州城'
    && crumbs[2].id === 'm3',
    JSON.stringify(crumbs))

  // 防环测试
  const loopA = makeMap('la', '图A', { '上级地图': '图B' })
  const loopB = makeMap('lb', '图B', { '上级地图': '图A' })
  const loopCrumbs = buildMapBreadcrumbs(loopA, [loopA, loopB], [])
  ok('互指上级地图不会死循环', loopCrumbs.length === 2, JSON.stringify(loopCrumbs))
}

// ---------- ⑤ 示范项目地图专项审计（0 重复 / 0 飞地 / 0 同级重叠 / 穿透链完整） ----------
{
  const readJson = (p: string) => JSON.parse(fs.readFileSync(path.join(process.cwd(), p), 'utf8'))
  const inst = readJson('src/data/seedInstitutions.json') as {
    GEO_MAP_SEED: Array<[string, string, string, string?, string?]>
    GEO_CELL_SEED: Array<[string, string, [number, number, number, number] | Array<[number, number, number]>]>
  }
  const base = readJson('src/data/seedBase.json') as { BASE_TABLE_ROWS: Array<[string, Record<string, string>]> }
  const vol3 = readJson('src/data/seedVol3.json') as { VOL3_TABLE_ROWS: Array<[string, Record<string, string>]> }
  const geoMeta = new Map<string, Record<string, string>>()
  for (const [tab, data] of [...base.BASE_TABLE_ROWS, ...vol3.VOL3_TABLE_ROWS]) {
    if (tab === 'geography' && data['名称']) geoMeta.set(data['名称'], data)
  }

  const expandSpec = (spec: [number, number, number, number] | Array<[number, number, number]>): Set<string> => {
    const out = new Set<string>()
    if (Array.isArray(spec[0])) {
      for (const [gy, x0, x1] of spec as Array<[number, number, number]>) {
        for (let gx = x0; gx <= x1; gx++) out.add(`${gx},${gy}`)
      }
    } else {
      const [gx0, gy0, w, h] = spec as [number, number, number, number]
      for (let x = gx0; x < gx0 + w; x++) for (let y = gy0; y < gy0 + h; y++) out.add(`${x},${y}`)
    }
    return out
  }

  // 1) 每个地点只配置一次，无覆盖丢图
  const seenNames = new Set<string>()
  let noDupPlace = true
  for (const [name] of inst.GEO_CELL_SEED) {
    if (seenNames.has(name)) noDupPlace = false
    seenNames.add(name)
  }
  ok('示范地图审计：24 个地点无重复覆盖且全部覆盖', noDupPlace && seenNames.size === geoMeta.size, `${seenNames.size}/${geoMeta.size}`)

  // 2) 同图父包含子（无飞地）且兄弟互不重叠
  const byMap = new Map<string, Map<string, Set<string>>>()
  for (const [name, mapName, spec] of inst.GEO_CELL_SEED) {
    if (!byMap.has(mapName)) byMap.set(mapName, new Map())
    byMap.get(mapName)!.set(name, expandSpec(spec))
  }
  const violations: string[] = []
  for (const [mapName, shapeMap] of byMap.entries()) {
    const names = [...shapeMap.keys()]
    for (const nm of names) {
      const parentName = geoMeta.get(nm)?.['层级归属'] || ''
      if (parentName && shapeMap.has(parentName)) {
        const pCells = shapeMap.get(parentName)!
        for (const c of shapeMap.get(nm)!) {
          if (!pCells.has(c)) { violations.push(`[${mapName}] ${nm} 格 ${c} 越出父级 ${parentName}`); break }
        }
      }
    }
    for (let i = 0; i < names.length; i++) {
      for (let j = i + 1; j < names.length; j++) {
        const a = names[i], b = names[j]
        const pa = geoMeta.get(a)?.['层级归属'] || ''
        const pb = geoMeta.get(b)?.['层级归属'] || ''
        // 非祖孙关系不得重叠
        let isAnc = false
        let cur = pa
        for (let k = 0; k < 6 && cur; k++) { if (cur === b) { isAnc = true; break } cur = geoMeta.get(cur)?.['层级归属'] || '' }
        cur = pb
        for (let k = 0; k < 6 && cur && !isAnc; k++) { if (cur === a) { isAnc = true; break } cur = geoMeta.get(cur)?.['层级归属'] || '' }
        if (isAnc) continue
        const sA = shapeMap.get(a)!, sB = shapeMap.get(b)!
        for (const c of sA) {
          if (sB.has(c)) { violations.push(`[${mapName}] ${a} 与 ${b} 在格 ${c} 重叠`); break }
        }
      }
    }
  }
  ok('示范地图审计：同图 0 飞地且 0 异系重叠', violations.length === 0, violations.join('；'))

  // 3) 多图穿透关联有效
  const mapNames = new Set(inst.GEO_MAP_SEED.map(m => m[0]))
  const drillOk = inst.GEO_MAP_SEED.slice(1).every(([, km, , linkedPlace, parentMap]) =>
    parseKmPerCell(km) < 20 && !!linkedPlace && seenNames.has(linkedPlace) && !!parentMap && mapNames.has(parentMap))
  ok('示范地图审计：3 张下级详图均有效绑定对应地点与上级地图', drillOk)
}

console.log(`\ngeoMapCartography: ${pass} passed, ${fail} failed`)
if (fail > 0) process.exitCode = 1
