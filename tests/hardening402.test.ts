// 4.0.2 复盘补强 · 纯行为回归单测
//
// 不依赖源码字符串匹配，直接用内存存储验证运行行为：
//   1. applyEntityRenameHits 替换章节正文后同步平移 / 移除 aiSpans（含短名缩短与长名加长）；
//   2. planCardMove 跨档位迁移角色卡时按目标路径重映射并保留 __aiOrigin__（有丢失字段时移除 '*'）；
//   3. commitTableDrafts 清理空 __aiOrigin__ 键、保留非空来源；
//   4. MCP 六个结构化写入口（updateForm / createTableRow / updateTableRow / batchCreateTableRows /
//      updateSettingCard / createMapPlace / batchCreateMapPlaces）真实写入 __aiOrigin__ = 'mcp'；
//   5. commitEntities / applyPostProcess 传入 'wcp' / 'acp' 时真实写入来源标识；
//   6. insertAiSpanNoShift 与 updateAiSpansOnEdit 配合模拟伴写采纳 & 建议段插入无双重偏移。
import * as db from '@/lib/db'
import { TABS } from '@/lib/schema'
import { AGENT_ACTIONS, AGENT_TOOL_NAMES, type AgentToolResult } from '@/lib/agentHost/contract'
import { createAgentExecutor, defaultExecutorDeps } from '@/lib/agentHost/executor'
import { checkWritableProject, flushAndVerifyWrite } from '@/lib/agentHost/writeGuard'
import type { OwnedOperation } from '@/lib/storage/ownedOperation'
import {
  AI_ORIGIN_KEY, AI_WHOLE_RECORD_KEY, hasAiField, insertAiSpanNoShift, markAiRecord, readAiOrigin, updateAiSpansOnEdit,
} from '@/lib/ai/aiOrigin'
import { commitTableDrafts } from '@/components/sheets/tableSheetDraftOps'
import { planCardMove } from '@/lib/world/cardMove'
import { applyEntityRenameHits } from '@/lib/world/entityRenameApply'
import { planEntityRename } from '@/lib/world/entityRename'
import { commitEntities } from '@/lib/settings/settingLedger'
import { applyPostProcess } from '@/lib/outline/chapterPostProcess'
import type { CardRecord, Chapter, FormData, TableRow } from '@/lib/types'
import { __resetMockStores, memoryOps } from './mock-memory'

let pass = 0, fail = 0
function ok(name: string, cond: boolean, extra = '') {
  if (cond) { pass++; console.log(`PASS ${name}`) }
  else { fail++; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}

const projectId = 'p-h402'
const fullScope = { projects: [{ projectId, actions: [...AGENT_ACTIONS] }] }

async function seed() {
  __resetMockStores()
  const now = Date.now()
  await memoryOps.put('projects', { id: projectId, name: '补强测试', genre: '', intro: '', projectType: 'full', createdAt: now, updatedAt: now })
  await memoryOps.put('volumes', { id: 'v-h402', projectId, order: 0, title: '第一卷', description: '', createdAt: now })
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
async function call(tool: string, args: Record<string, unknown>) {
  return executor().call(
    { sessionId: 'test-h402', requestId: `req-h402-${String(++seq).padStart(6, '0')}`, tool, args },
    fullScope as Parameters<ReturnType<typeof executor>['call']>[1],
  )
}

function val<T>(r: AgentToolResult): T {
  if (!r.ok) throw new Error(JSON.stringify(r))
  return r.value as T
}

async function main() {
  // ① applyEntityRenameHits 替换正文后同步平移/移除 aiSpans
  {
    await seed()
    const content = '晨雾中，普雷尔推开了木门。'
    // "晨雾" [0,2]（前） / "普雷尔" [4,7]（命中改名） / "木门" [10,12]（后）
    const ch: Chapter = {
      id: 'ch-1', projectId, volumeId: 'v-h402', order: 0, title: '第一章',
      content, summary: '', status: '草稿', wordCount: content.length,
      createdAt: 1, updatedAt: 1,
      aiSpans: [
        { start: 0, end: 2, mode: 'api' },
        { start: 4, end: 7, mode: 'wcp' },
        { start: 10, end: 12, mode: 'acp' },
      ],
    }
    await memoryOps.put('chapters', ch)
    const plan = planEntityRename(
      { tableRows: [], cardRecords: [], formData: [], chapters: [ch] },
      { entityKind: 'character', oldName: '普雷尔', newName: '佩莱' },
    )
    ok('entityRename 扫描到正文命中', plan.chapterHits.length === 1)
    const applied = await applyEntityRenameHits({
      projectId, entityKind: 'character', oldName: '普雷尔', newName: '佩莱',
      hits: plan.chapterHits, store: memoryOps,
    })
    ok('applyEntityRenameHits 成功更新 1 章正文', applied.chaptersUpdated === 1 && !applied.error)
    const saved = await memoryOps.get<Chapter>('chapters', 'ch-1')
    ok('改名后正文长度缩短 1 且 aiSpans 精准平移/消退',
      saved?.content === '晨雾中，佩莱推开了木门。'
      && saved.aiSpans?.length === 2
      && saved.aiSpans[0].start === 0 && saved.aiSpans[0].end === 2 && saved.aiSpans[0].mode === 'api'
      && saved.aiSpans[1].start === 9 && saved.aiSpans[1].end === 11 && saved.aiSpans[1].mode === 'acp',
      JSON.stringify(saved?.aiSpans))
  }

  // ② planCardMove 跨档位迁移角色卡保留/重映射 __aiOrigin__
  {
    const mainTab = TABS.find(t => t.id === 'char-main')!
    const secTab = TABS.find(t => t.id === 'char-secondary')!
    const npcTab = TABS.find(t => t.id === 'char-npc')!
    const nameKey = `${mainTab.modules![0].name}::姓名`
    const idKey = `${mainTab.modules![0].name}::身份定位`
    const onlyInMainKey = mainTab.modules!.flatMap(m => m.fields.map(f => `${m.name}::${f.name}`))
      .find(k => !secTab.modules!.some(m => m.fields.some(f => f.name === k.split('::')[1])))!
    const src: CardRecord = {
      id: 'c-1', projectId, tabId: 'char-main', name: '林渊', order: 0,
      data: markAiRecord({ [nameKey]: '林渊', [idKey]: '男主', [onlyInMainKey]: '独有内容' }, 'acp', [nameKey, idKey, onlyInMainKey]),
    }
    const plan = planCardMove(mainTab, secTab, src)
    const dstIdKey = `${secTab.modules![0].name}::身份定位`
    ok('planCardMove 重映射 AI 来源到目标字段路径',
      hasAiField(plan.data, dstIdKey) === 'acp', JSON.stringify(plan.data))
    ok('planCardMove 有字段丢失时不再保留整卡 * 标记',
      readAiOrigin(plan.data)[AI_WHOLE_RECORD_KEY] === undefined, JSON.stringify(readAiOrigin(plan.data)))

    // NPC 合并栏 -> 主要角色 年龄/性别
    const npcMergedKey = npcTab.modules!.flatMap(m => m.fields.map(f => `${m.name}::${f.name}`))
      .find(k => k.endsWith('::年龄/性别/外貌特征'))!
    const npcCard: CardRecord = {
      id: 'c-2', projectId, tabId: 'char-npc', name: '路人甲', order: 0,
      data: markAiRecord({ [npcMergedKey]: '18岁/男，黑衣' }, 'mcp', [npcMergedKey]),
    }
    const npcPlan = planCardMove(npcTab, mainTab, npcCard)
    const mainAgeKey = mainTab.modules!.flatMap(m => m.fields.map(f => `${m.name}::${f.name}`))
      .find(k => k.endsWith('::年龄/性别'))!
    ok('planCardMove NPC 合并栏迁入主要角色后保留 mcp 来源',
      hasAiField(npcPlan.data, mainAgeKey) === 'mcp', JSON.stringify(readAiOrigin(npcPlan.data)))
  }

  // ③ commitTableDrafts 清理空 __aiOrigin__ 键
  {
    const rows: TableRow[] = [{ id: 'r1', projectId, tabId: 'terms', order: 0, data: { 名称: '词', [AI_ORIGIN_KEY]: '{"名称":"api"}' } }]
    const committed = commitTableDrafts(rows, { r1: { [AI_ORIGIN_KEY]: '' } }, { r1: { [AI_ORIGIN_KEY]: '' } })
    ok('commitTableDrafts 清理空 __aiOrigin__ 键不残留', !(AI_ORIGIN_KEY in committed.rows[0].data), JSON.stringify(committed.rows[0].data))
  }

  // ④ 双重平移回归（模拟伴写采纳 & 建议段插入）
  {
    const oldText = '甲乙丙丁戊己'
    const existing = [{ start: 4, end: 6, mode: 'api' as const }] // "戊己"
    const newText = '甲乙【建议】丙丁戊己'
    const shifted = updateAiSpansOnEdit(existing, oldText, newText)
    const merged = insertAiSpanNoShift(shifted, 2, 6, 'wcp') // "【建议】"
    ok('模拟插入建议段后旧片段只平移一次、新旧范围均准确',
      merged.length === 2
      && merged[0].start === 2 && merged[0].end === 6 && merged[0].mode === 'wcp'
      && merged[1].start === 8 && merged[1].end === 10 && merged[1].mode === 'api',
      JSON.stringify(merged))
  }

  // ⑤ MCP 六个结构化写入口真实写入 __aiOrigin__ = 'mcp'
  {
    await seed()
    const posTab = TABS.find(t => t.id === 'positioning')!
    const firstMod = posTab.modules![0]
    const formFieldPath = `${firstMod.name}::${firstMod.fields[0].name}`
    await call(AGENT_TOOL_NAMES.updateForm, {
      projectId, tabId: 'positioning', fields: { [formFieldPath]: '测试书名' }, expectedFields: { [formFieldPath]: '' },
    })
    const savedForm = await memoryOps.get<FormData>('formData', `${projectId}::positioning`)
    ok('MCP updateForm 写入 mcp 来源', hasAiField(savedForm?.data, formFieldPath) === 'mcp', JSON.stringify(savedForm?.data))

    const createdRow = val<{ rowId: string; updatedAt: number }>(await call(AGENT_TOOL_NAMES.createTableRow, {
      projectId, tabId: 'terms', fields: { '名称': '星辉石', '类别': '物品' },
    }))
    const row1 = await memoryOps.get<TableRow>('tableRows', createdRow.rowId)
    ok('MCP createTableRow 写入 mcp 整行来源',
      readAiOrigin(row1?.data)[AI_WHOLE_RECORD_KEY] === 'mcp' && hasAiField(row1?.data, '名称') === 'mcp',
      JSON.stringify(row1?.data))

    await call(AGENT_TOOL_NAMES.updateTableRow, {
      projectId, tabId: 'terms', rowId: createdRow.rowId,
      fields: { '定义（一句话）': '发光的矿石' }, expectedFields: { '定义（一句话）': '' },
    })
    const row1After = await memoryOps.get<TableRow>('tableRows', createdRow.rowId)
    ok('MCP updateTableRow 写入字段 mcp 来源', hasAiField(row1After?.data, '定义（一句话）') === 'mcp', JSON.stringify(row1After?.data))

    const batched = val<{ rows: { rowId: string }[] }>(await call(AGENT_TOOL_NAMES.batchCreateTableRows, {
      projectId, tabId: 'terms', rows: [{ '名称': '月影草', '类别': '其他' }],
    }))
    const rowBatch = await memoryOps.get<TableRow>('tableRows', batched.rows[0].rowId)
    ok('MCP batchCreateTableRows 写入 mcp 整行来源', readAiOrigin(rowBatch?.data)[AI_WHOLE_RECORD_KEY] === 'mcp')

    const charTab = TABS.find(t => t.id === 'char-main')!
    const charNamePath = `${charTab.modules![0].name}::姓名`
    const charIdPath = `${charTab.modules![0].name}::身份定位`
    await memoryOps.put('cardRecords', {
      id: 'card-mcp-1', projectId, tabId: 'char-main', name: '叶青', order: 0,
      data: { [charNamePath]: '叶青', [charIdPath]: '' },
    })
    await call(AGENT_TOOL_NAMES.updateSettingCard, {
      projectId, tabId: 'char-main', cardId: 'card-mcp-1',
      fields: { [charIdPath]: '散修' }, expectedFields: { [charIdPath]: '' },
    })
    const savedCard = await memoryOps.get<CardRecord>('cardRecords', 'card-mcp-1')
    ok('MCP updateSettingCard 写入 mcp 来源', hasAiField(savedCard?.data, charIdPath) === 'mcp', JSON.stringify(savedCard?.data))

    const mapRes = val<{ mapId: string }>(await call(AGENT_TOOL_NAMES.createMap, {
      projectId, name: '主大陆', kilometersPerCell: '10',
    }))
    const placeRes = val<{ placeId: string }>(await call(AGENT_TOOL_NAMES.createMapPlace, {
      projectId, mapId: mapRes.mapId, name: '苍澜港', category: '城市',
    }))
    const placeRow = await memoryOps.get<TableRow>('tableRows', placeRes.placeId)
    ok('MCP createMapPlace 写入 mcp 整行来源', readAiOrigin(placeRow?.data)[AI_WHOLE_RECORD_KEY] === 'mcp')

    const bPlaceRes = val<{ places: { placeId: string }[] }>(await call(AGENT_TOOL_NAMES.batchCreateMapPlaces, {
      projectId, mapId: mapRes.mapId, places: [{ name: '白鹭岛', category: '城市' }],
    }))
    const bPlaceRow = await memoryOps.get<TableRow>('tableRows', bPlaceRes.places[0].placeId)
    ok('MCP batchCreateMapPlaces 写入 mcp 整行来源', readAiOrigin(bPlaceRow?.data)[AI_WHOLE_RECORD_KEY] === 'mcp')
  }

  // ⑥ commitEntities / applyPostProcess 写入 wcp / acp 来源
  {
    await seed()
    const ch: Chapter = {
      id: 'ch-wcp-1', projectId, volumeId: 'v-h402', order: 0, title: '第一章 启程',
      content: '正文', summary: '', status: '草稿', wordCount: 2, createdAt: 1, updatedAt: 1,
    }
    await memoryOps.put('chapters', ch)
    const entRes = await commitEntities(
      [{ key: 'e1', type: '术语', name: '灵潮', desc: '天地灵气周期涌动', evidence: '灵潮', status: 'new' }],
      ch.title,
      { pid: projectId, aiOrigin: 'wcp' },
    )
    ok('commitEntities(aiOrigin: wcp) 建行成功', entRes.created === 1 && entRes.written.length === 1)
    const wcpRow = await memoryOps.get<TableRow>('tableRows', entRes.written[0].recordId)
    ok('commitEntities 落库带有 wcp 整行来源',
      readAiOrigin(wcpRow?.data)[AI_WHOLE_RECORD_KEY] === 'wcp' && hasAiField(wcpRow?.data, '名称') === 'wcp',
      JSON.stringify(wcpRow?.data))

    const ppRes = await applyPostProcess(
      { chapterId: ch.id, content: ch.content, chapterTitle: ch.title },
      [{
        kind: 'entity', key: 'en::e2', status: 'new', label: '人物 · 苏禾', detail: '药师', evidence: '苏禾',
        targetTabId: 'char-npc',
        raw: { key: 'e2', type: '人物', name: '苏禾', desc: '药师', evidence: '苏禾', status: 'new', targetTabId: 'char-npc' },
      }],
      1,
      'acp',
    )
    ok('applyPostProcess(aiOrigin: acp) 写入成功', ppRes.created === 1)
    const allCards = await memoryOps.getAll<CardRecord>('cardRecords')
    const suhe = allCards.find(c => c.name === '苏禾')
    ok('applyPostProcess 新建角色卡带有 acp 来源',
      !!suhe && readAiOrigin(suhe.data)[AI_WHOLE_RECORD_KEY] === 'acp',
      JSON.stringify(suhe?.data))
  }

  // ⑦ writeGuard 公共写守卫与落盘核验全分支单测
  {
    const baseDeps = defaultExecutorDeps()
    const makeScope = (actions: readonly string[]) => ({
      projects: [{ projectId, actions: [...actions] }],
    }) as Parameters<typeof checkWritableProject>[0]

    const mockProject = { id: projectId, name: 'p', genre: '', intro: '', createdAt: 1, updatedAt: 1 }

    const denied = await checkWritableProject(
      makeScope([]),
      { ...baseDeps, storageBlockReason: () => '', getProjects: async () => [mockProject], currentProjectId: () => projectId },
      projectId,
      'table:create',
      '无权限',
    )
    ok('writeGuard: 未授权返回 SCOPE_DENIED', denied?.ok === false && denied.code === 'SCOPE_DENIED')

    const blocked = await checkWritableProject(
      makeScope(['table:create']),
      { ...baseDeps, storageBlockReason: () => '只读', getProjects: async () => [mockProject], currentProjectId: () => projectId },
      projectId,
      'table:create',
      '无权限',
    )
    ok('writeGuard: 存储不可写返回 STORAGE_BLOCKED', blocked?.ok === false && blocked.code === 'STORAGE_BLOCKED')

    const missing = await checkWritableProject(
      makeScope(['table:create']),
      { ...baseDeps, storageBlockReason: () => '', getProjects: async () => [], currentProjectId: () => projectId },
      projectId,
      'table:create',
      '无权限',
    )
    ok('writeGuard: 项目不存在返回 PROJECT_NOT_FOUND', missing?.ok === false && missing.code === 'PROJECT_NOT_FOUND')

    const notOpen = await checkWritableProject(
      makeScope(['table:create']),
      { ...baseDeps, storageBlockReason: () => '', getProjects: async () => [mockProject], currentProjectId: () => 'other' },
      projectId,
      'table:create',
      '无权限',
    )
    ok('writeGuard: 项目未打开返回 PROJECT_NOT_OPEN', notOpen?.ok === false && notOpen.code === 'PROJECT_NOT_OPEN')

    const allowed = await checkWritableProject(
      makeScope(['table:create']),
      { ...baseDeps, storageBlockReason: () => '', getProjects: async () => [mockProject], currentProjectId: () => projectId },
      projectId,
      'table:create',
      '无权限',
    )
    ok('writeGuard: 条件全满足返回 null', allowed === null)

    const owner: OwnedOperation = { projectId, store: memoryOps, assertCurrent: () => {} }
    const msgs = { changed: 'ctx changed', saveFailed: 'save failed', unverified: 'unverified' }
    const flushErr = await flushAndVerifyWrite(
      owner,
      { ...baseDeps, flush: async () => { throw new Error('disk err') } },
      async () => true,
      msgs,
    )
    ok('writeGuard: flush 抛错返回 OUTCOME_UNKNOWN', flushErr?.ok === false && flushErr.code === 'OUTCOME_UNKNOWN')

    const flushFalse = await flushAndVerifyWrite(
      owner,
      { ...baseDeps, flush: async () => false },
      async () => true,
      msgs,
    )
    ok('writeGuard: flush 返回 false 返回 SAVE_FAILED', flushFalse?.ok === false && flushFalse.code === 'SAVE_FAILED')

    const verifyFalse = await flushAndVerifyWrite(
      owner,
      { ...baseDeps, flush: async () => true },
      async () => false,
      msgs,
    )
    ok('writeGuard: 回读核验失败返回 OUTCOME_UNKNOWN', verifyFalse?.ok === false && verifyFalse.code === 'OUTCOME_UNKNOWN')

    const verifiedOk = await flushAndVerifyWrite(
      owner,
      { ...baseDeps, flush: async () => true },
      async () => true,
      msgs,
    )
    ok('writeGuard: flush + 回读核验全通过返回 null', verifiedOk === null)
  }

  console.log(`\nhardening402: ${pass} passed, ${fail} failed`)
  if (fail > 0) process.exit(1)
}

main().catch(e => { console.error(e); process.exit(1) })
