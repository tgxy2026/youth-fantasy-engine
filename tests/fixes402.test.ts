// 4.0.2 MCP 实机创作体验修复回归单测
//
// 覆盖 5 类实测问题：
//   1. yfe_delete_table_row / yfe_delete_map_place（confirm、expectedUpdatedAt、权限、子级阻止、引用提醒）；
//   2. yfe_update_map_place_cells replace 模式（含 [] 清空与互斥校验）+ yfe_list_map_places includeCells；
//   3. yfe_create_map / yfe_update_map 任意正数比例尺、linkedPlace/parentMap、底图模式/图片、图钉、legacy 缺 updatedAt；
//   4. 跨图「层级归属」独立坐标系不误拦祖先范围 + 重名错误提示明确说明全局唯一；
//   5. yfe_batch_create_table_rows / yfe_batch_create_map_places + 分页 total/limit/hasMore/nextOffset。
import type { TableRow } from '@/lib/types'
import * as db from '@/lib/db'
import { AGENT_ACTIONS, AGENT_TOOL_NAMES, type AgentToolResult } from '@/lib/agentHost/contract'
import { createAgentExecutor, defaultExecutorDeps } from '@/lib/agentHost/executor'
import { cellsHash, parseCells } from '@/lib/agentHost/mapOps'
import { findOrphanChapters, purgeOrphanChapters, summarizeOrphanChapters } from '@/lib/db/chapters'
import { __resetMockStores, memoryOps } from './mock-memory'

let pass = 0, fail = 0
function ok(name: string, cond: boolean, extra = '') {
  if (cond) { pass++; console.log(`PASS ${name}`) }
  else { fail++; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}

const projectId = 'p-402'
const fullScope = { projects: [{ projectId, actions: [...AGENT_ACTIONS] }] }
const writeOnlyScope = { projects: [{ projectId, actions: ['table:create', 'table:write'] as const }] }

async function seed() {
  __resetMockStores()
  const now = Date.now()
  await memoryOps.put('projects', { id: projectId, name: '帕洛斯测试', genre: '', intro: '', projectType: 'full', createdAt: now, updatedAt: now })
  await memoryOps.put('volumes', { id: 'v-402', projectId, order: 0, title: '第一卷', description: '', createdAt: now })
  db.setCurrentProject(projectId)
}

function executor() {
  const base = defaultExecutorDeps()
  return createAgentExecutor({
    ...base,
    flush: async () => true,
    unsavedDraft: () => false,
    activeChapterId: () => null,
    storageBlockReason: () => '',
    notify: () => {},
  })
}

let seq = 0
async function call(tool: string, args: Record<string, unknown>, scope: { projects: { projectId: string; actions: readonly string[] }[] } = fullScope) {
  return executor().call(
    { sessionId: 'test-402', requestId: `req-402-${String(++seq).padStart(6, '0')}`, tool, args },
    scope as Parameters<ReturnType<typeof executor>['call']>[1],
  )
}

function val<T>(r: AgentToolResult): T {
  if (!r.ok) throw new Error(JSON.stringify(r))
  return r.value as T
}

async function main() {
  // ① 删除表格行 & 批量创建表格行 & 分页字段
  {
    await seed()
    const batch = await call(AGENT_TOOL_NAMES.batchCreateTableRows, {
      projectId,
      tabId: 'terms',
      rows: [
        { '名称': '浮空石', '类别': '物品' },
        { '名称': '风帆艇', '类别': '法宝' },
        { '名称': '潮汐钟', '类别': '其他' },
      ],
    })
    const bVal = val<{ count: number; rows: { rowId: string; code?: string; updatedAt: number }[] }>(batch)
    ok('批量创建表格行成功且顺序自动编号', bVal.count === 3 && new Set(bVal.rows.map(r => r.code)).size === 3, JSON.stringify(batch))

    const page = val<{ total: number; offset: number; limit: number; hasMore: boolean; nextOffset: number | null; rows: { id: string; updatedAt: number }[] }>(
      await call(AGENT_TOOL_NAMES.listTableRows, { projectId, tabId: 'terms', offset: 0, limit: 2 }),
    )
    ok('表格分页返回 total/limit/hasMore/nextOffset', page.total === 3 && page.limit === 2 && page.hasMore === true && page.nextOffset === 2, JSON.stringify(page))

    const over = await call(AGENT_TOOL_NAMES.listTableRows, { projectId, tabId: 'terms', limit: 200 })
    ok('表格分页 limit>100 返回清晰提示', !over.ok && over.code === 'BAD_REQUEST' && over.error.includes('offset'), JSON.stringify(over))

    const target = page.rows[0]
    const noConfirm = await call(AGENT_TOOL_NAMES.deleteTableRow, {
      projectId, tabId: 'terms', rowId: target.id, expectedUpdatedAt: target.updatedAt, confirm: false,
    })
    ok('删除表格行缺少 confirm:true 被拒', !noConfirm.ok && noConfirm.code === 'BAD_REQUEST')

    const denied = await call(AGENT_TOOL_NAMES.deleteTableRow, {
      projectId, tabId: 'terms', rowId: target.id, expectedUpdatedAt: target.updatedAt, confirm: true,
    }, writeOnlyScope)
    ok('删除表格行缺少 table:delete 授权被拒', !denied.ok && denied.code === 'SCOPE_DENIED')

    const delOk = await call(AGENT_TOOL_NAMES.deleteTableRow, {
      projectId, tabId: 'terms', rowId: target.id, expectedUpdatedAt: target.updatedAt, confirm: true,
    })
    ok('删除表格行成功并从库中移除', delOk.ok && !(await memoryOps.get('tableRows', target.id)), JSON.stringify(delOk))
  }

  // ②③④⑤ 地图扩展能力、replace/clear、跨图层级、图钉、legacy 缺 updatedAt、批量建地点、删地点
  {
    await seed()
    // 模拟升级生成的无 updatedAt 默认图 MAP0001
    await memoryOps.put('tableRows', {
      id: 'legacy-map-1',
      projectId,
      tabId: 'geomaps',
      data: { '编号': 'MAP0001', '名称': '默认地图', '每格公里': '1', '说明': '升级自动创建' },
      order: 0,
      createdAt: 1700000000000,
    } as TableRow)

    const listedLegacy = val<{ maps: { id: string; updatedAt: number; name: string }[] }>(
      await call(AGENT_TOOL_NAMES.listMaps, { projectId }),
    )
    const legacy = listedLegacy.maps.find(m => m.id === 'legacy-map-1')
    ok('升级默认图缺少 updatedAt 时回退返回整数 updatedAt', !!legacy && Number.isInteger(legacy.updatedAt) && legacy.updatedAt === 1700000000000, JSON.stringify(legacy))

    const renameLegacy = await call(AGENT_TOOL_NAMES.updateMap, {
      projectId, mapId: 'legacy-map-1', expectedName: '默认地图', expectedUpdatedAt: legacy!.updatedAt,
      name: '帕洛斯群岛', kilometersPerCell: '20', description: '主海域图',
    })
    ok('升级默认图支持改名与非 1/10 比例尺', renameLegacy.ok && (renameLegacy.value as { kilometersPerCell: string }).kilometersPerCell === '20', JSON.stringify(renameLegacy))

    // 批量建主图地点（含批内 parent 引用）
    const mainPlaces = val<{ count: number; places: { placeId: string; name: string; code?: string; updatedAt: number }[] }>(
      await call(AGENT_TOOL_NAMES.batchCreateMapPlaces, {
        projectId,
        mapId: 'legacy-map-1',
        places: [
          { name: '帕洛斯主岛', category: '区域' },
          { name: '日耀空岛', category: '城市', parent: '帕洛斯主岛' },
        ],
      }),
    )
    ok('批量创建地图地点并支持批内父级引用（含层级编号 G0001 → G0001-001）',
      mainPlaces.count === 2 && mainPlaces.places[0].code === 'G0001' && mainPlaces.places[1].code === 'G0001-001',
      JSON.stringify(mainPlaces))

    // 单条建子地点 → 续 G0001-002
    const secondChild = val<{ placeId: string; code?: string }>(
      await call(AGENT_TOOL_NAMES.createMapPlace, {
        projectId, mapId: 'legacy-map-1', name: '月影港', category: '城市', parent: '帕洛斯主岛',
      }),
    )
    ok('单条 createMapPlace 建子地点按父级续号 G0001-002', secondChild.code === 'G0001-002', JSON.stringify(secondChild))

    const mainIslandId = mainPlaces.places[0].placeId
    const paintedMain = val<{ cells: number; cellsHash: string; updatedAt: number }>(
      await call(AGENT_TOOL_NAMES.updateMapPlaceCells, {
        projectId, placeId: mainIslandId, expectedUpdatedAt: mainPlaces.places[0].updatedAt,
        expectedCellsHash: cellsHash(new Set()), replace: ['0,0', '1,0', '0,1'],
      }),
    )
    ok('格子 replace 模式写入成功', paintedMain.cells === 3, JSON.stringify(paintedMain))

    // 创建子地图（0.05km 比例尺 + 跨图穿透 linkedPlace / parentMap）
    const subMap = val<{ mapId: string; code?: string; kilometersPerCell: string; linkedPlace: string; parentMap: string; updatedAt: number }>(
      await call(AGENT_TOOL_NAMES.createMap, {
        projectId, name: '日耀空岛详图', kilometersPerCell: '0.05',
        linkedPlace: '日耀空岛', parentMap: '帕洛斯群岛',
        backgroundMode: '图片',
        backgroundImage: 'data:image/png;base64,iVBORw0KGgo=',
      }),
    )
    ok('子地图支持 0.05 比例尺/穿透字段/底图且保持 MAP0002 平铺编号',
      subMap.code === 'MAP0002' && subMap.kilometersPerCell === '0.05' && subMap.linkedPlace === '日耀空岛' && subMap.parentMap === '帕洛斯群岛',
      JSON.stringify(subMap))

    // 全局重名报错需明确提示全局唯一与加前后缀
    const dupPlace = await call(AGENT_TOOL_NAMES.createMapPlace, { projectId, mapId: subMap.mapId, name: '日耀空岛' })
    ok('重名报错明确说明全局唯一与建议', !dupPlace.ok && dupPlace.error.includes('全局唯一'), JSON.stringify(dupPlace))

    // 跨图层级归属：手工造一个「所属地图=日耀空岛详图、层级归属=帕洛斯主岛」的根节点，涂远端坐标应放行
    const crossRow: TableRow = {
      id: 'cross-root-1',
      projectId,
      tabId: 'geography',
      data: { '编号': 'G0099', '名称': '日耀神殿区', '类别': '区域', '所属地图': '日耀空岛详图', '层级归属': '帕洛斯主岛', '地图格子': '' },
      order: 99,
      createdAt: 1000,
      updatedAt: 1000,
    }
    await memoryOps.put('tableRows', crossRow)
    const crossPaint = await call(AGENT_TOOL_NAMES.updateMapPlaceCells, {
      projectId, placeId: crossRow.id, expectedUpdatedAt: 1000,
      expectedCellsHash: cellsHash(new Set()), replace: ['24,14', '25,14'],
    })
    ok('跨图层级归属不拿主图坐标拦截子图涂格', crossPaint.ok === true, JSON.stringify(crossPaint))

    // includeCells 读取实际坐标 + replace: [] 清空
    const subList = val<{ hasMore: boolean; nextOffset: number | null; places: { id: string; cellList?: string[]; cellsHash: string; updatedAt: number }[] }>(
      await call(AGENT_TOOL_NAMES.listMapPlaces, { projectId, mapId: subMap.mapId, includeCells: true }),
    )
    const fetchedCross = subList.places.find(p => p.id === crossRow.id)
    ok('listMapPlaces includeCells 返回实际坐标', !!fetchedCross && JSON.stringify(fetchedCross.cellList) === '["24,14","25,14"]', JSON.stringify(fetchedCross))

    const cleared = await call(AGENT_TOOL_NAMES.updateMapPlaceCells, {
      projectId, placeId: crossRow.id, expectedUpdatedAt: fetchedCross!.updatedAt,
      expectedCellsHash: fetchedCross!.cellsHash, replace: [],
    })
    const clearedVal = val<{ cells: number; updatedAt: number; cellsHash: string }>(cleared)
    ok('replace:[] 清空全部格子成功', clearedVal.cells === 0 && parseCells((await memoryOps.get<TableRow>('tableRows', crossRow.id))?.data['地图格子']).size === 0, JSON.stringify(cleared))

    // mix replace + add 被拒
    const badMix = await call(AGENT_TOOL_NAMES.updateMapPlaceCells, {
      projectId, placeId: crossRow.id, expectedUpdatedAt: clearedVal.updatedAt,
      expectedCellsHash: clearedVal.cellsHash, replace: ['1,1'], add: ['2,2'],
    })
    ok('replace 与 add 混用被拒', !badMix.ok && badMix.code === 'BAD_REQUEST')

    // 图钉设置 / 读取 / 清空
    const setPins = val<{ pinCount: number; updatedAt: number; warnings?: string[] }>(
      await call(AGENT_TOOL_NAMES.updateMapPins, {
        projectId, mapId: subMap.mapId, expectedUpdatedAt: subMap.updatedAt,
        pins: [
          { name: '观测塔', x: 120.5, y: 88.2, geoId: crossRow.id },
          { name: '悬空钉', x: 10, y: 20, geoId: 'missing-geo-id' },
        ],
      }),
    )
    ok('更新图钉成功并提示悬空 geoId', setPins.pinCount === 2 && (setPins.warnings?.length ?? 0) === 1, JSON.stringify(setPins))

    const mapsWithPins = val<{ maps: { id: string; pinCount: number; pins?: { name: string }[] }[] }>(
      await call(AGENT_TOOL_NAMES.listMaps, { projectId, includePins: true }),
    )
    const sm = mapsWithPins.maps.find(m => m.id === subMap.mapId)
    ok('listMaps includePins 返回图钉列表', sm?.pinCount === 2 && sm.pins?.[0]?.name === '观测塔', JSON.stringify(sm))

    // 删除有子级的地点被拒；删除被对应地点引用的叶子地点给出 warning 并删除
    const delParentBlocked = await call(AGENT_TOOL_NAMES.deleteMapPlace, {
      projectId, placeId: mainIslandId, expectedUpdatedAt: paintedMain.updatedAt, confirm: true,
    })
    ok('删除仍有子级的地点返回 DEPENDENCY_BLOCKED', !delParentBlocked.ok && delParentBlocked.code === 'DEPENDENCY_BLOCKED', JSON.stringify(delParentBlocked))

    const childPlace = mainPlaces.places[1]
    const delChild = await call(AGENT_TOOL_NAMES.deleteMapPlace, {
      projectId, placeId: childPlace.placeId, expectedUpdatedAt: childPlace.updatedAt, confirm: true,
    })
    ok('删除被对应地点引用的地点成功并附 warning', delChild.ok && ((delChild.value as { warnings?: string[] }).warnings?.length ?? 0) === 1, JSON.stringify(delChild))

    // 删掉中间子项 G0001-001 后再建子地点 → 补空号 G0001-001
    const refilledChild = val<{ placeId: string; code?: string }>(
      await call(AGENT_TOOL_NAMES.createMapPlace, {
        projectId, mapId: 'legacy-map-1', name: '晨曦港', category: '城市', parent: '帕洛斯主岛',
      }),
    )
    ok('删除 G0001-001 后再建子地点自动补空号 G0001-001', refilledChild.code === 'G0001-001', JSON.stringify(refilledChild))

    // 父地图改名级联子地图「上级地图」
    const mainNow = await memoryOps.get<TableRow>('tableRows', 'legacy-map-1')
    const renamedMain = val<{ childMapsUpdated: number }>(
      await call(AGENT_TOOL_NAMES.updateMap, {
        projectId, mapId: 'legacy-map-1', expectedName: '帕洛斯群岛', expectedUpdatedAt: mainNow!.updatedAt, name: '帕洛斯总图',
      }),
    )
    const subNow = await memoryOps.get<TableRow>('tableRows', subMap.mapId)
    ok('主图改名级联更新子图上级地图', renamedMain.childMapsUpdated === 1 && subNow?.data['上级地图'] === '帕洛斯总图', JSON.stringify({ renamedMain, parent: subNow?.data['上级地图'] }))
  }

  // ⑥ 孤儿章特征识别（示范残留预警）与安全清理（绝不误删现存项目章节）
  {
    await seed()
    await memoryOps.put('chapters', { id: 'live-1', projectId, volumeId: 'v-402', order: 0, title: '正文第一章', content: '有效内容', summary: '', status: '草稿', wordCount: 4, createdAt: 1, updatedAt: 1 })
    await memoryOps.put('chapters', { id: 'orp-1', projectId: 'deleted-demo', volumeId: 'v-old', order: 0, title: '第1章 废脉', content: '示范1', summary: '', status: '完稿', wordCount: 3, createdAt: 1, updatedAt: 1 })
    await memoryOps.put('chapters', { id: 'orp-2', projectId: 'deleted-demo', volumeId: 'v-old', order: 1, title: '第2章 塔灵', content: '示范2', summary: '', status: '完稿', wordCount: 3, createdAt: 1, updatedAt: 1 })
    await memoryOps.put('chapters', { id: 'orp-3', projectId: 'deleted-demo', volumeId: 'v-old', order: 2, title: '第30章 剑锁中州', content: '示范30', summary: '', status: '完稿', wordCount: 4, createdAt: 1, updatedAt: 1 })
    const found = await findOrphanChapters()
    const sum = summarizeOrphanChapters(found)
    ok('孤儿章识别区分空归属与已删项目残留并标记疑似示范项目',
      sum.total === 3 && sum.emptyPidCount === 0 && sum.danglingPidCount === 3 && sum.looksLikeDemo === true,
      JSON.stringify(sum),
    )
    const purged = await purgeOrphanChapters(['live-1', 'orp-1', 'orp-2', 'orp-3'])
    ok('purgeOrphanChapters 仅清理孤儿章且绝不误删现存项目章节',
      purged === 3 && !!(await memoryOps.get('chapters', 'live-1')) && !(await memoryOps.get('chapters', 'orp-1')),
    )
  }

  // ⑦ 4.0.3 MCP 表格单条 / 批量建子条目（含同批先建父后建子 + 孙级 + 顶层续号）
  {
    await seed()
    const batchGeo = val<{ count: number; rows: { rowId: string; code?: string }[] }>(
      await call(AGENT_TOOL_NAMES.batchCreateTableRows, {
        projectId,
        tabId: 'geography',
        rows: [
          { 名称: '苍澜大陆', 类别: '大陆' },
          { 名称: '中州', 类别: '区域', 层级归属: '苍澜大陆' },
          { 名称: '北境', 类别: '区域', 层级归属: '苍澜大陆' },
          { 名称: '望剑城', 类别: '城市', 层级归属: '中州' },
        ],
      }),
    )
    const gotCodes = batchGeo.rows.map(r => r.code)
    ok('batchCreateTableRows 同批建父/子/兄弟/孙 → G0001/G0001-001/G0001-002/G0001-001-001',
      JSON.stringify(gotCodes) === '["G0001","G0001-001","G0001-002","G0001-001-001"]',
      JSON.stringify(gotCodes))

    const topNext = val<{ code?: string }>(
      await call(AGENT_TOOL_NAMES.createTableRow, {
        projectId, tabId: 'geography', fields: { 名称: '海外仙岛', 类别: '大陆' },
      }),
    )
    ok('混合层级编号后再建顶层条目 → G0002', topNext.code === 'G0002', JSON.stringify(topNext))

    const nationParent = val<{ code?: string }>(
      await call(AGENT_TOOL_NAMES.createTableRow, {
        projectId, tabId: 'nations', fields: { 名称: '青岚宗', 类别: '宗门' },
      }),
    )
    const nationChild = val<{ code?: string }>(
      await call(AGENT_TOOL_NAMES.createTableRow, {
        projectId, tabId: 'nations', fields: { 名称: '青岚外门', 类别: '宗门', 上级: '青岚宗' },
      }),
    )
    ok('createTableRow nations 建父/子 → N0001 / N0001-001',
      nationParent.code === 'N0001' && nationChild.code === 'N0001-001',
      JSON.stringify({ nationParent, nationChild }))
  }

  console.log(`\nfixes402: ${pass} passed, ${fail} failed`)
  if (fail) process.exit(1)
}

main().catch(error => { console.error(error); process.exit(1) })
