// ============ 地图图钉（4.0 Phase B）：解析容错 / CRUD / 撤销 / 纯图片隔离 ============
import { readFileSync } from 'node:fs'
import path from 'node:path'
import {
  GEO_MAP_PINS_FIELD, GEO_MAP_PINS_VERSION, MAX_PIN_NAME_LEN, MAX_PINS_PER_MAP,
  addGeoMapPin, isPinDangling, nextPinName, parseGeoMapPins, removeGeoMapPin,
  serializeGeoMapPins, updateGeoMapPin, type GeoMapPin,
} from '../src/components/world/geoMapPins'

let pass = 0, fail = 0
function ok(name: string, cond: boolean, extra = '') {
  if (cond) { pass++; console.log(`PASS ${name}`) }
  else { fail++; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}
const read = (p: string) => readFileSync(path.join(process.cwd(), p), 'utf8')
const pin = (id: string, name: string, x = 0, y = 0, geoId?: string): GeoMapPin =>
  ({ id, name, x, y, ...(geoId ? { geoId } : {}) })

function main() {
  // ---------- ① 解析与序列化口径 ----------
  {
    ok('隐藏列名固定为「地点图钉」', GEO_MAP_PINS_FIELD === '地点图钉')
    ok('空值 / 空白 / undefined 返回空且不算损坏',
      parseGeoMapPins(undefined).pins.length === 0 && !parseGeoMapPins(undefined).corrupted
      && !parseGeoMapPins('   ').corrupted)
    const raw = serializeGeoMapPins([
      pin('pin_1', '青云观', 12.5, 8.25, 'g1'),
      pin('pin_2', '渡口', 30, 40),
    ])
    const json = JSON.parse(raw)
    ok('序列化为 { v:1, pins:[…] } 结构', json.v === GEO_MAP_PINS_VERSION && Array.isArray(json.pins) && json.pins.length === 2,
      raw)
    ok('自由图钉不写 geoId；关联图钉保留 geoId 与默认 kind',
      json.pins[1].geoId === undefined && json.pins[0].geoId === 'g1' && json.pins[0].kind === 'default')
    const back = parseGeoMapPins(raw)
    ok('往返一致且不损坏', !back.corrupted && back.pins.length === 2
      && back.pins[0].x === 12.5 && back.pins[0].geoId === 'g1' && back.pins[1].name === '渡口')

    ok('旧版不认识该列 → 缺失即空，无图钉行为不变', parseGeoMapPins('').pins.length === 0)
  }

  // ---------- ② 坏数据容错（不抛异常，保留可用部分并如实标 corrupted）----------
  {
    const cases: [string, string][] = [
      ['非 JSON', '{broken'],
      ['顶层是数组', '[]'],
      ['缺 pins 数组', '{"v":1}'],
      ['pins 不是数组', '{"v":1,"pins":{"a":1}}'],
      ['null', 'null'],
    ]
    for (const [label, raw] of cases) {
      let parsed: ReturnType<typeof parseGeoMapPins> | null = null
      try { parsed = parseGeoMapPins(raw) } catch { parsed = null }
      ok(`坏数据容错：${label} 不抛异常、返回空 + corrupted`, !!parsed && parsed.pins.length === 0 && parsed.corrupted)
    }
    const partial = parseGeoMapPins(JSON.stringify({
      v: 1,
      pins: [
        { id: 'ok', name: '保留', x: 1, y: 2 },
        { id: '', name: '缺 id', x: 1, y: 2 },
        { id: 'badxy', name: '坐标坏', x: 'NaN', y: 2 },
        { id: 'ok', name: '重复 id', x: 3, y: 4 },
        null,
      ],
    }))
    ok('部分坏条目：保留可用项、丢弃坏项并标 corrupted',
      partial.corrupted && partial.pins.length === 1 && partial.pins[0].id === 'ok')
    const huge = parseGeoMapPins(JSON.stringify({
      v: 1,
      pins: Array.from({ length: MAX_PINS_PER_MAP + 5 }, (_, i) => ({ id: `p${i}`, name: `钉${i}`, x: i, y: i })),
    }))
    ok('超上限截断到 MAX_PINS_PER_MAP 并标 corrupted',
      huge.pins.length === MAX_PINS_PER_MAP && huge.corrupted)
    ok('名称清洗：空名回退、超长截断', (() => {
      const p = parseGeoMapPins(JSON.stringify({ v: 1, pins: [{ id: 'a', name: 'x'.repeat(200), x: 0, y: 0 }, { id: 'b', name: '   ', x: 0, y: 0 }] }))
      return p.pins[0].name.length === MAX_PIN_NAME_LEN && p.pins[1].name === '未命名图钉'
    })())
  }

  // ---------- ③ CRUD 纯函数（不改传入）----------
  {
    const base = [pin('a', '图钉 1', 1, 1), pin('b', '图钉 2', 2, 2, 'g1')]
    const added = addGeoMapPin(base, pin('c', '图钉 3', 3, 3))
    ok('add 返回新数组且不改原数组', added.length === 3 && base.length === 2)
    const renamed = updateGeoMapPin(base, 'a', { name: '  青云观  ' })
    ok('update 名称会 trim，其余不变', renamed[0].name === '青云观' && base[0].name === '图钉 1')
    const cleared = updateGeoMapPin(base, 'b', { geoId: '' })
    ok('update geoId 传空 = 解除关联', cleared[1].geoId === undefined)
    const rebound = updateGeoMapPin(base, 'a', { geoId: 'g2' })
    ok('update geoId 绑定关联', rebound[0].geoId === 'g2')
    const removed = removeGeoMapPin(base, 'a')
    ok('remove 删指定 id、返回新数组', removed.length === 1 && removed[0].id === 'b' && base.length === 2)
    ok('达到上限后 add 不再增长', (() => {
      const full = Array.from({ length: MAX_PINS_PER_MAP }, (_, i) => pin(`p${i}`, `钉${i}`))
      return addGeoMapPin(full, pin('new', '新')).length === MAX_PINS_PER_MAP
    })())
  }

  // ---------- ④ 关联失效 / 自动命名 ----------
  {
    const ids = new Set(['g1'])
    ok('geoId 存在不算悬空；不存在算悬空且图钉仍保留', !isPinDangling(pin('a', 'A', 0, 0, 'g1'), ids)
      && isPinDangling(pin('b', 'B', 0, 0, 'gone'), ids))
    ok('自由图钉不算悬空', !isPinDangling(pin('c', 'C'), ids))
    ok('自动命名跳过已占用编号', nextPinName([pin('a', '图钉 1'), pin('b', '图钉 3')]) === '图钉 2')
    ok('无占用时从 图钉 1 开始', nextPinName([]) === '图钉 1')
  }

  // ---------- ⑤ 界面与数据链路源码闸 ----------
  {
    const schema = read('src/lib/schema.ts')
    const model = read('src/components/world/useGeoMapModel.ts')
    const pointer = read('src/components/world/useGeoMapPointer.ts')
    const editor = read('src/components/world/GeoMapEditor.tsx')
    const pinLayer = read('src/components/world/GeoMapPinLayer.tsx')
    const topbar = read('src/components/world/GeoMapTopbar.tsx')
    const card = read('src/components/world/GeoMapPinCard.tsx')
    const pinHook = read('src/components/world/useGeoMapPins.ts')
    ok('schema：《地图》表新增隐藏列「地点图钉」', schema.includes("cH('地点图钉')"))
    ok('图钉数据按地图行保存（geomaps 的「地点图钉」列），不改地图格子',
      pinHook.includes('GEO_MAP_PINS_FIELD') && !pinHook.includes("['地图格子']"))
    ok('画布渲染图钉层且只在六边形模式（纯图片模式不渲染）',
      pinLayer.includes('data-layer="map-pins"') && /!isImageMode && \(\s*<GeoMapPinLayer/.test(editor))
    ok('图钉可点击选中/拖动，pointerup 才落库一次',
      pointer.includes("kind: 'pin'") && pointer.includes("onPinDrop(d.id") && pointer.includes("onPinClick(d.id)"))
    ok('图钉工具点击画布落钉（不落格）', pointer.includes("if (tool === 'pin') { onPinAdd(w); return }") && pointer.includes("if (tool === 'pin' || tool === 'measure')"))
    ok('纯图片模式禁用图钉：图片模式早退分支在 pin 分支之前 + 模式切换清选中',
      pointer.indexOf("if (mapMode === '图片')") < pointer.indexOf("kind === 'pin'")
      && pinHook.includes('useEffect(() => {\n    setSelectedPinId(null)') || pinHook.includes('setSelectedPinId(null)'))
    ok('顶栏图钉按钮只在六边形模式显示', /!isImageMode[\s\S]{0,600}图钉/.test(topbar))
    ok('图钉详情卡：改名 / 关联地点 / 删除 / 关联地点已不存在提示 / 撤销提示',
      card.includes('关联地点已不存在') && card.includes('删除图钉') && card.includes('不关联地点') && card.includes('Ctrl+Z'))
    ok('损坏数据在画布上有明确提示', editor.includes('图钉数据无法解析') && editor.includes('图钉数据有损坏'))
    ok('图钉改动进入撤销栈（kind: pins）', read('src/components/world/useGeoMapPins.ts').includes("kind: 'pins'") && model.includes('applyPinRaw') && model.includes('applyUndoEntry'))
    ok('图钉只在当前地图范围关联（markers 来自当前图，不跨图改数据）', pinHook.includes('const markerIds = useMemo'))
  }

  console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} geoMapPins ${pass}/${pass + fail}`)
  if (fail) process.exitCode = 1
}

main()
