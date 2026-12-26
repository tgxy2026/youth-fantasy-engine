/**
 * M1｜系列宇宙共享库（Series Codex · 4.1.4）单测
 *
 * 覆盖：
 *   ① 7 类设定打包导出（`yfe-series-pack`）与解析校验（剔除内部键 / 拒绝非法包）；
 *   ② 表单与表格继承回退合并（`inherited` / `overridden` / `local`）；
 *   ③ Copy-on-Write 写时复制（修改子书绝不污染母库）；
 *   ④ 断链规划与实库落盘（`snapshot` 快照化保留 vs `unlink-only` 仅断链）；
 *   ⑤ 真实 `db` 绑定/回退/覆写/断链往返与 `contextSections` 接线契约。
 */
import fs from 'node:fs'
import path from 'node:path'
import * as db from '../src/lib/db'
import type { TableRow } from '../src/lib/types'
import {
  SERIES_CODEX_TABS,
  SERIES_ORIGIN_KEY,
  buildSeriesPack,
  createCopyOnWriteRow,
  isInheritedSeriesRowId,
  mergeSeriesFormData,
  mergeSeriesTableRows,
  parseSeriesPack,
  planSeriesUnlink,
} from '../src/lib/series/seriesCodex'
import {
  bindProjectToMasterProject,
  bindProjectToSeriesPack,
  exportProjectAsSeriesPack,
  getMergedFormDataWithSeries,
  getMergedTableRowsWithSeries,
  overrideInheritedTableRow,
  unlinkProjectSeries,
} from '../src/lib/series/seriesCodexStore'

let pass = 0, fail = 0
function ok(name: string, cond: boolean, extra = '') {
  if (cond) { pass++; console.log(`PASS ${name}`) }
  else { fail++; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}

async function main() {
  // ---------- ① 7 类清单与打包往返 ----------
  ok('① 支持 7 类设定挂载', SERIES_CODEX_TABS.length === 7
    && SERIES_CODEX_TABS.includes('worldbase')
    && SERIES_CODEX_TABS.includes('power')
    && SERIES_CODEX_TABS.includes('nations')
    && SERIES_CODEX_TABS.includes('terms'))

  const pack = buildSeriesPack('series-demo', '苍澜纪元', {
    forms: {
      worldbase: { '世界概述': '灵气复苏的架空大陆', '__freeDraft': '不该进包的内部草稿' },
      power: { '境界体系': '炼气→筑基→金丹' },
    },
    tables: {
      nations: [{ id: 'n1', data: { '名称': '天机阁', '简介': '情报组织', '__aiOrigin': 'api' } }],
      terms: [{ id: 't1', data: { '术语': '灵脉', '释义': '天地灵气汇聚处' } }],
    },
  }, 1700000000000)

  ok('① 打包剔除 __ 内部键并准确计数',
    pack.format === 'yfe-series-pack' && pack.count === 4
    && !('__freeDraft' in (pack.forms.worldbase ?? {}))
    && !('__aiOrigin' in (pack.tables.nations?.[0]?.data ?? {})),
    JSON.stringify(pack))

  const parsed = parseSeriesPack(JSON.stringify(pack))
  ok('① parseSeriesPack JSON 往返成功', parsed.ok && parsed.pack.seriesName === '苍澜纪元' && parsed.pack.count === 4)
  ok('① 非法格式 / 未知 schema 被拒',
    !parseSeriesPack('{bad').ok
    && !parseSeriesPack({ format: 'other', schema: 1 }).ok
    && !parseSeriesPack({ format: 'yfe-series-pack', schema: 99 }).ok)

  // ---------- ② 表单与表格回退合并 ----------
  const fm = mergeSeriesFormData(
    { '世界概述': '子书自定义概述', '本书专有': '外传设定' },
    { '世界概述': '母库概述', '地理格局': '九州四海' },
  )
  ok('② 表单回退：子书空字段继承母库，子书非空标为 overridden，独有标为 local',
    fm.merged['世界概述'] === '子书自定义概述'
    && fm.merged['地理格局'] === '九州四海'
    && fm.origins['世界概述'] === 'overridden'
    && fm.origins['地理格局'] === 'inherited'
    && fm.origins['本书专有'] === 'local',
    JSON.stringify(fm))

  const masterRows = [
    { id: 'm-1', data: { '名称': '青岚宗', '实力': '一流' } },
    { id: 'm-2', data: { '名称': '黑水盟', '实力': '二流' } },
  ]
  const localRows: TableRow[] = [
    { id: 'c-1', projectId: 'child', tabId: 'nations', order: 0, data: { '名称': '青岚宗', '实力': '衰落', [SERIES_ORIGIN_KEY]: 'm-1' } },
    { id: 'c-2', projectId: 'child', tabId: 'nations', order: 1, data: { '名称': '新势力', '实力': '三流' } },
  ]
  const mergedRows = mergeSeriesTableRows(localRows, masterRows, 'child', 'nations')
  ok('② 表格合并：已覆写行屏蔽母库行，未覆写母库行作为虚拟只读行附加',
    mergedRows.length === 3
    && mergedRows[0].seriesOrigin === 'overridden'
    && mergedRows[1].seriesOrigin === 'local'
    && mergedRows[2].seriesOrigin === 'inherited'
    && isInheritedSeriesRowId(mergedRows[2].id)
    && mergedRows[2].data['名称'] === '黑水盟',
    JSON.stringify(mergedRows.map(r => [r.id, r.seriesOrigin, r.data['名称']])))

  // ---------- ③ Copy-on-Write 不污染母库 ----------
  const masterSnapshotRow = { id: 'm-2', data: { '名称': '黑水盟', '实力': '二流' } }
  const cow = createCopyOnWriteRow(masterSnapshotRow, 'child', 'nations', 'c-new', { '实力': '已覆灭' }, 2)
  ok('③ Copy-on-Write 生成子书覆写行且母库对象原封不动',
    cow.id === 'c-new' && cow.projectId === 'child'
    && cow.data['实力'] === '已覆灭' && cow.data[SERIES_ORIGIN_KEY] === 'm-2'
    && masterSnapshotRow.data['实力'] === '二流')

  // ---------- ④ 断链规划 ----------
  const snapPlan = planSeriesUnlink('snapshot', { worldbase: {} }, { nations: localRows }, {
    forms: { worldbase: { '地理格局': '九州四海' } },
    tables: { nations: masterRows },
  }, 'child', () => 'mat-1')
  ok('④ 断链快照化：未覆写表单与表格条目均规划落盘',
    snapPlan.materializedCount === 2 && snapPlan.formsToSave.length === 1 && snapPlan.rowsToAdd.length === 1
    && snapPlan.rowsToAdd[0].data['名称'] === '黑水盟' && !(SERIES_ORIGIN_KEY in snapPlan.rowsToAdd[0].data))
  const onlyPlan = planSeriesUnlink('unlink-only', { worldbase: {} }, { nations: localRows }, {
    forms: { worldbase: { '地理格局': '九州四海' } },
    tables: { nations: masterRows },
  }, 'child', () => 'mat-2')
  ok('④ 仅断链：不额外写入未覆写母库条目', onlyPlan.materializedCount === 0 && onlyPlan.rowsToAdd.length === 0)

  // ---------- ⑤ 实库全链路：绑定本机母库 → 回退读取 → CoW 覆写 → 快照断链 ----------
  const masterProj = await db.createProject('苍澜正传（母库）', '玄幻', '主线')
  const childProj = await db.createProject('苍澜外传（子书）', '玄幻', '外传')
  await db.saveFormDataFor(masterProj.id, 'worldbase', { '世界概述': '苍澜大陆灵气充沛' })
  await db.saveTableRow({ id: 'mr-1', projectId: masterProj.id, tabId: 'nations', order: 0, data: { '名称': '天机阁', '定位': '情报' } })
  await db.saveTableRow({ id: 'mr-2', projectId: masterProj.id, tabId: 'nations', order: 1, data: { '名称': '赤霄门', '定位': '剑宗' } })

  await bindProjectToMasterProject(childProj.id, masterProj)
  const aiForm = await getMergedFormDataWithSeries(childProj.id, 'worldbase', await db.getFormDataFor(childProj.id, 'worldbase'))
  const aiTable = await getMergedTableRowsWithSeries(childProj.id, 'nations', await db.getTableRowsFor(childProj.id, 'nations'))
  ok('⑤ 子书挂载母库后可回退读到表单与表格设定',
    aiForm['世界概述'] === '苍澜大陆灵气充沛' && aiTable.length === 2 && aiTable.every(r => r.seriesOrigin === 'inherited'))

  await overrideInheritedTableRow(childProj.id, 'nations', { id: 'mr-1', data: { '名称': '天机阁', '定位': '情报' } }, { '定位': '暗阁（外传变体）' })
  const masterAfterCow = await db.getTableRowsFor(masterProj.id, 'nations')
  const childAfterCow = await getMergedTableRowsWithSeries(childProj.id, 'nations', await db.getTableRowsFor(childProj.id, 'nations'))
  ok('⑤ CoW 覆写后子书生效且母库零污染',
    masterAfterCow.find(r => r.id === 'mr-1')?.data['定位'] === '情报'
    && childAfterCow.some(r => r.seriesOrigin === 'overridden' && r.data['定位'] === '暗阁（外传变体）')
    && childAfterCow.some(r => r.seriesOrigin === 'inherited' && r.data['名称'] === '赤霄门'))

  const exported = await exportProjectAsSeriesPack(masterProj.id)
  ok('⑤ 导出母库包包含 3 条设定', exported.count === 3)

  const unlinkSnap = await unlinkProjectSeries(childProj.id, 'snapshot')
  const childFinalForm = await db.getFormDataFor(childProj.id, 'worldbase')
  const childFinalRows = await db.getTableRowsFor(childProj.id, 'nations')
  ok('⑤ 快照化断链后继承条目已落入子书，子书完全独立',
    unlinkSnap.materializedCount === 2
    && childFinalForm['世界概述'] === '苍澜大陆灵气充沛'
    && childFinalRows.length === 2)

  // 包导入绑定 + 仅断链验证
  const childProj2 = await db.createProject('苍澜前传（包绑定）', '玄幻', '前传')
  await bindProjectToSeriesPack(childProj2.id, exported)
  const packTable = await getMergedTableRowsWithSeries(childProj2.id, 'nations', [])
  ok('⑤ 通过 yfe-series-pack 绑定后可回退读到母库条目', packTable.length === 2)
  await unlinkProjectSeries(childProj2.id, 'unlink-only')
  const afterOnly = await db.getTableRowsFor(childProj2.id, 'nations')
  ok('⑤ 仅断链后不把未覆写母库行写入子书', afterOnly.length === 0)

  // 静态契约：UI 弹窗存在且懒加载
  const hubSrc = fs.readFileSync(path.resolve('src/components/app/ProjectHub.tsx'), 'utf8')
  const ctxSrc = fs.readFileSync(path.resolve('src/lib/ai/contextSections.ts'), 'utf8')
  ok('⑤ ProjectHub 懒加载 SeriesCodexDialog 且 AI 上下文已接入合并回退',
    hubSrc.includes("import('@/components/series/SeriesCodexDialog')")
    && ctxSrc.includes('getMergedFormDataWithSeries')
    && ctxSrc.includes('getMergedTableRowsWithSeries'))

  console.log(`\nseriesCodex: ${pass} passed, ${fail} failed`)
  if (fail > 0) process.exit(1)
}

main().catch(e => { console.error(e); process.exit(1) })
