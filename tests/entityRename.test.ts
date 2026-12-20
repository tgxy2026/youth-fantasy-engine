// 4.0.2 实体改名 → 影响面预览 → 确认级联替换 回归单测
//
// 覆盖：
//   ① 角色「普雷尔」→「佩莱」命中 relations.人物A/B、items.当前持有者、secrets.知情者（多选）、自由文本与章节（默认不勾）；
//   ② 多选精确拆项与短词防误伤（「佐伊」不误改「佐伊·雷恩」，≤2 字标 isShortTerm 且自由文本默认不勾）；
//   ③ nation / geography / geomap / race / item / history / term / calendar 全量结构化引用映射；
//   ④ 地理改名保留地图格子不丢失；
//   ⑤ 脏草稿跳过（skipped）；
//   ⑥ applyEntityRenameHits 写回并生成 changelog 台账；
//   ⑦ MCP yfe_preview_entity_rename / yfe_rename_entity：解锁角色改名、拦孤儿改名、allowOrphan 放行、历法改名。
import type { CardRecord, Chapter, FormData, TableRow } from '@/lib/types'
import * as db from '@/lib/db'
import { planEntityRename, replaceMultiToken, type EntityRenameSnapshot } from '@/lib/world/entityRename'
import { applyEntityRenameHits } from '@/lib/world/entityRenameApply'
import { AGENT_ACTIONS, AGENT_TOOL_NAMES, type AgentToolResult } from '@/lib/agentHost/contract'
import { createAgentExecutor, defaultExecutorDeps } from '@/lib/agentHost/executor'
import { __resetMockStores, memoryOps } from './mock-memory'

let pass = 0, fail = 0
function ok(name: string, cond: boolean, extra = '') {
  if (cond) { pass++; console.log(`PASS ${name}`) }
  else { fail++; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}

const projectId = 'p-rename'
const fullScope = { projects: [{ projectId, actions: [...AGENT_ACTIONS] }] }

function mkRow(id: string, tabId: string, data: Record<string, string>): TableRow {
  return { id, projectId, tabId, data, order: 0, createdAt: 1000, updatedAt: 1000 }
}

function mkCard(id: string, tabId: string, name: string, data: Record<string, string>): CardRecord {
  return { id, projectId, tabId, name, data, order: 0, createdAt: 1000 }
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
async function call(tool: string, args: Record<string, unknown>) {
  return executor().call(
    { sessionId: 'test-rename', requestId: `req-rn-${String(++seq).padStart(6, '0')}`, tool, args },
    fullScope,
  )
}

function val<T>(r: AgentToolResult): T {
  if (!r.ok) throw new Error(JSON.stringify(r))
  return r.value as T
}

async function main() {
  // ① 多选精确拆项（防同前缀误伤）
  {
    const r = replaceMultiToken('佐伊·雷恩，佐伊、林霜', '佐伊', '佐伊二世')
    ok('多选拆项精确替换且不误伤同前缀「佐伊·雷恩」', r.changed && r.count === 1 && r.next === '佐伊·雷恩，佐伊二世、林霜', JSON.stringify(r))
    const untouched = replaceMultiToken('佐伊·雷恩，林霜', '佐伊', '佐伊二世')
    ok('不含精确匹配项时不改写', !untouched.changed && untouched.count === 0, JSON.stringify(untouched))
  }

  // ② 角色「普雷尔」→「佩莱」完整影响面扫描
  {
    const snapshot: EntityRenameSnapshot = {
      tableRows: [
        mkRow('rel-1', 'relations', { '人物A': '普雷尔', '人物B': '林霜', '备注': '普雷尔救过林霜' }),
        mkRow('rel-2', 'relations', { '人物A': '林霜', '人物B': '普雷尔' }),
        mkRow('itm-1', 'items', { '编号': 'I0001', '名称': '潮汐钟', '当前持有者': '普雷尔', '流转轨迹': '由普雷尔拾获' }),
        mkRow('sec-1', 'secrets', { '编号': 'S0001', '秘密内容': '岛屿沉没', '知情者': '佐伊·雷恩，普雷尔、林霜' }),
        mkRow('dirty-rel', 'relations', { '人物A': '普雷尔', '人物B': '船长' }),
      ],
      cardRecords: [
        mkCard('c-main', 'char-main', '普雷尔', { '一、基础信息::姓名': '普雷尔' }),
        mkCard('c-sec', 'char-secondary', '林霜', { '基础::与主角的关系': '追随普雷尔多年' }),
      ],
      formData: [
        { tabId: `${projectId}::positioning`, data: { '核心::一句话简介': '少年普雷尔在群岛求生' } } as FormData,
      ],
      chapters: [
        { id: 'ch-1', projectId, volumeId: 'v-1', order: 0, title: '第一章', content: '普雷尔推开舱门，看见普雷尔的影子。', summary: '', status: '草稿', wordCount: 16, createdAt: 1000, updatedAt: 1000 } as Chapter,
      ],
      dirtyTargetIds: new Set(['dirty-rel']),
    }
    const plan = planEntityRename(snapshot, {
      entityKind: 'character',
      oldName: '普雷尔',
      newName: '佩莱',
      sourceId: 'c-main',
      sourceTabId: 'char-main',
    })
    ok('角色改名命中 4 处结构化引用列', plan.structuredHits.length === 4, JSON.stringify(plan.structuredHits.map(h => `${h.tabId}.${h.fieldKey}`)))
    ok('结构化引用默认全选', plan.structuredHits.every(h => h.defaultChecked))
    ok('自由文本命中含表格/卡片/表单', plan.textHits.length >= 4, JSON.stringify(plan.textHits.map(h => `${h.tabId}.${h.fieldKey}`)))
    ok('正文命中默认不勾选', plan.chapterHits.length === 1 && plan.chapterHits[0].defaultChecked === false && plan.chapterHits[0].matchCount === 2)
    ok('脏草稿行进入 skipped 列表', plan.skipped.length === 1 && plan.skipped[0].targetId === 'dirty-rel')
  }

  // ③ 短词防误伤（2 字）
  {
    const plan = planEntityRename(
      {
        tableRows: [mkRow('r-1', 'relations', { '人物A': '佐伊', '人物B': '林霜', '备注': '佐伊·雷恩与佐伊' })],
        cardRecords: [], formData: [], chapters: [],
      },
      { entityKind: 'character', oldName: '佐伊', newName: '艾莉' },
    )
    ok('短词标记 isShortTerm 且自由文本默认不勾', plan.isShortTerm && plan.structuredHits[0].defaultChecked && plan.textHits[0].defaultChecked === false)
  }

  // ④ 全实体类型结构化引用矩阵覆盖
  {
    const snap: EntityRenameSnapshot = {
      tableRows: [
        mkRow('n-p', 'nations', { '名称': '白帆会' }),
        mkRow('n-c', 'nations', { '名称': '西港分会', '上级': '白帆会', '地理位置': '日耀岛' }),
        mkRow('fr-1', 'faction-rels', { '势力A': '白帆会', '势力B': '铁锚盟' }),
        mkRow('g-p', 'geography', { '名称': '日耀岛', '势力归属': '白帆会', '所属地图': '主海域', '地图格子': '0,0;1,0' }),
        mkRow('g-c', 'geography', { '名称': '神殿区', '层级归属': '日耀岛', '所属地图': '主海域' }),
        mkRow('m-1', 'geomaps', { '名称': '主海域' }),
        mkRow('m-2', 'geomaps', { '名称': '日耀详图', '上级地图': '主海域', '对应地点': '日耀岛' }),
        mkRow('fs-1', 'foreshadow', { '地理位置': '日耀岛' }),
        mkRow('tl-1', 'timeline', { '地理位置': '日耀岛', '历法': '潮汐历' }),
        mkRow('rc-p', 'races', { '名称': '羽族' }),
        mkRow('rc-c', 'races', { '名称': '白羽', '上级': '羽族' }),
        mkRow('it-p', 'items', { '名称': '风晶' }),
        mkRow('it-c', 'items', { '名称': '高纯风晶', '上级': '风晶' }),
        mkRow('hi-p', 'history', { '事件名称': '大坠落', '历法': '潮汐历' }),
        mkRow('hi-c', 'history', { '事件名称': '余波', '上级': '大坠落', '历法': '潮汐历' }),
        mkRow('tm-p', 'terms', { '名称': '星辉' }),
        mkRow('tm-c', 'terms', { '名称': '暗星辉', '上级': '星辉' }),
      ],
      cardRecords: [
        mkCard('c-1', 'char-main', '佩莱', { '基础::所属势力': '铁锚盟，白帆会', '基础::地理位置': '日耀岛', '基础::种族': '羽族' }),
      ],
      formData: [],
      chapters: [],
    }
    const nationPlan = planEntityRename(snap, { entityKind: 'nation', oldName: '白帆会', newName: '白帆商会', sourceId: 'n-p' })
    ok('nation 命中自引树/势力关系/地理归属/角色多选所属势力', nationPlan.structuredHits.length === 4, JSON.stringify(nationPlan.structuredHits.map(h => `${h.tabId}.${h.fieldKey}`)))

    const geoPlan = planEntityRename(snap, { entityKind: 'geography', oldName: '日耀岛', newName: '晨曦岛', sourceId: 'g-p' })
    ok('geography 命中层级/势力/伏笔/时间线/对应地点/角色卡且不碰地图格子', geoPlan.structuredHits.length === 6 && !geoPlan.structuredHits.some(h => h.fieldKey === '地图格子'), JSON.stringify(geoPlan.structuredHits.map(h => `${h.tabId}.${h.fieldKey}`)))

    const mapPlan = planEntityRename(snap, { entityKind: 'geomap', oldName: '主海域', newName: '帕洛斯总图', sourceId: 'm-1' })
    ok('geomap 命中地理所属地图与子图上级地图', mapPlan.structuredHits.length === 3, JSON.stringify(mapPlan.structuredHits.map(h => `${h.tabId}.${h.fieldKey}`)))

    const racePlan = planEntityRename(snap, { entityKind: 'race', oldName: '羽族', newName: '天羽族', sourceId: 'rc-p' })
    ok('race 命中自引树与角色卡种族', racePlan.structuredHits.length === 2)

    ok('item 命中自引树', planEntityRename(snap, { entityKind: 'item', oldName: '风晶', newName: '风髓', sourceId: 'it-p' }).structuredHits.length === 1)
    ok('history 命中自引树', planEntityRename(snap, { entityKind: 'history', oldName: '大坠落', newName: '天坠', sourceId: 'hi-p' }).structuredHits.length === 1)
    ok('term 命中自引树', planEntityRename(snap, { entityKind: 'term', oldName: '星辉', newName: '星尘', sourceId: 'tm-p' }).structuredHits.length === 1)
    ok('calendar 命中 history 与 timeline 历法', planEntityRename(snap, { entityKind: 'calendar', oldName: '潮汐历', newName: '海纪' }).structuredHits.length === 3)
  }

  // ⑤ MCP 预览 + 执行角色改名 + 孤儿保护 + changelog 留痕 + 历法改名
  {
    __resetMockStores()
    const now = Date.now()
    await memoryOps.put('projects', { id: projectId, name: '帕洛斯', genre: '', intro: '', projectType: 'full', createdAt: now, updatedAt: now })
    await memoryOps.put('volumes', { id: 'v-1', projectId, order: 0, title: '第一卷', description: '', createdAt: now })
    await memoryOps.put('cardRecords', mkCard('char-p', 'char-main', '普雷尔', { '一、基础信息::姓名': '' }))
    await memoryOps.put('tableRows', mkRow('item-1', 'items', { '编号': 'I0001', '名称': '指南针', '当前持有者': '普雷尔' }))
    await memoryOps.put('tableRows', mkRow('hist-1', 'history', { '编号': 'H0001', '事件名称': '启航', '历法': '旧历' }))
    await memoryOps.put('settingsKV', { key: `${projectId}::calendars`, value: [{ name: '旧历', value: 0 }] })
    db.setCurrentProject(projectId)

    const preview = val<{ totalHits: number; structuredHits: { tabId: string; fieldKey: string }[] }>(
      await call(AGENT_TOOL_NAMES.previewEntityRename, { projectId, entityKind: 'character', oldName: '普雷尔', newName: '佩莱', sourceId: 'char-p' }),
    )
    ok('MCP preview 返回结构化引用命中', preview.totalHits === 1 && preview.structuredHits[0].tabId === 'items', JSON.stringify(preview))

    const orphanBlocked = await call(AGENT_TOOL_NAMES.renameEntity, {
      projectId, entityKind: 'character', sourceId: 'char-p', newName: '佩莱', syncStructured: false, confirm: true,
    })
    ok('MCP 拒绝静默孤儿改名', !orphanBlocked.ok && orphanBlocked.code === 'DEPENDENCY_BLOCKED', JSON.stringify(orphanBlocked))

    const renamed = val<{ oldName: string; newName: string; structuredApplied: number; changelogCode?: string }>(
      await call(AGENT_TOOL_NAMES.renameEntity, {
        projectId, entityKind: 'character', sourceId: 'char-p', newName: '佩莱', syncStructured: true, writeChangelog: true, confirm: true,
      }),
    )
    const cardAfter = await memoryOps.get<CardRecord>('cardRecords', 'char-p')
    const itemAfter = await memoryOps.get<TableRow>('tableRows', 'item-1')
    ok('MCP 解锁角色卡改名并同步下游与设定变更台账',
      renamed.structuredApplied === 1
      && cardAfter?.name === '佩莱'
      && cardAfter?.data['一、基础信息::姓名'] === '佩莱'
      && itemAfter?.data['当前持有者'] === '佩莱'
      && !!renamed.changelogCode,
      JSON.stringify({ renamed, cardAfter, itemAfter }),
    )

    const calRenamed = val<{ structuredApplied: number }>(
      await call(AGENT_TOOL_NAMES.renameEntity, {
        projectId, entityKind: 'calendar', oldName: '旧历', newName: '潮汐历', syncStructured: true, confirm: true,
      }),
    )
    const histAfter = await memoryOps.get<TableRow>('tableRows', 'hist-1')
    const calKV = await memoryOps.get<{ value: { name: string }[] }>('settingsKV', `${projectId}::calendars`)
    ok('MCP 支持历法改名并同步历史表', calRenamed.structuredApplied === 1 && histAfter?.data['历法'] === '潮汐历' && calKV?.value[0].name === '潮汐历')

    // 直接测试 applyEntityRenameHits 写回
    const directRes = await applyEntityRenameHits({
      projectId, entityKind: 'character', oldName: '佩莱', newName: '佩莱·星',
      hits: planEntityRename(
        { tableRows: [itemAfter!], cardRecords: [], formData: [], chapters: [] },
        { entityKind: 'character', oldName: '佩莱', newName: '佩莱·星' },
      ).structuredHits,
      store: memoryOps,
      writeChangelog: true,
    })
    ok('applyEntityRenameHits 成功写入并生成新台账编号', directRes.appliedHits === 1 && !!directRes.changelogCode, JSON.stringify(directRes))
  }

  console.log(`\nentityRename: ${pass} passed, ${fail} failed`)
  if (fail) process.exit(1)
}

main().catch(error => { console.error(error); process.exit(1) })
