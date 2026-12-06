// ============ Agent 写入 · 轻量回滚凭证与恢复精准性（3.8.4 · M2）============
//
// 覆盖：
//   · 设定卡 / 表格行写入后登记只含改动字段旧值与新值的凭证；
//   · 章节删除登记回收站凭证，恢复后正文完整回来；
//   · 跨项目、凭证失效、目标缺失、写入后又被修改时一律拒绝覆盖；
//   · 界面时间线有同步 busy 闸与禁用态，快速连点不会重复执行。
import fs from 'node:fs'
import path from 'node:path'
import type { Chapter, Volume } from '@/lib/types'
import * as db from '@/lib/db'
import { AGENT_ACTIONS, AGENT_TOOL_NAMES } from '@/lib/agentHost/contract'
import { createAgentExecutor, defaultExecutorDeps } from '@/lib/agentHost/executor'
import {
  clearAgentUndo, getAgentUndo, planChapterRestore, planSettingCardRollback, planTableRowRollback,
} from '@/lib/agentHost/agentUndo'
import { getActivePack, modulesFor } from '@/lib/schemaTemplates/index'
import { __resetMockStores, memoryOps } from './mock-memory'

let pass = 0, fail = 0
function ok(name: string, cond: boolean, extra = '') {
  if (cond) { pass++; console.log(`PASS ${name}`) }
  else { fail++; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}

const projectId = 'p-undo'
const volumeId = 'v-undo'
const scope = { projects: [{ projectId, actions: [...AGENT_ACTIONS] }] }

async function seed() {
  __resetMockStores()
  clearAgentUndo()
  const now = Date.now()
  await memoryOps.put('projects', {
    id: projectId, name: '回滚测试书', genre: '', intro: '', projectType: 'full', createdAt: now, updatedAt: now,
  })
  const volume: Volume = { id: volumeId, projectId, order: 0, title: '第一卷', description: '', createdAt: now }
  await memoryOps.put('volumes', volume)
  db.setCurrentProject(projectId)
}

function executor() {
  return createAgentExecutor({
    ...defaultExecutorDeps(),
    flush: async () => true,
    unsavedDraft: () => false,
    storageBlockReason: () => '',
    notify: () => {},
  })
}

async function call(requestId: string, tool: string, args: Record<string, unknown>) {
  return executor().call({ sessionId: 'test-session', requestId, tool, args }, scope)
}

async function main() {
  // ---------- ① 设定卡：凭证只含改动字段，回滚精准 ----------
  {
    await seed()
    const module = modulesFor('worldbase', getActivePack())?.[0]
    const field = module?.fields[0]
    if (!module || !field) throw new Error('合成世界设定需要模板字段')
    const fieldPath = `${module.name}::${field.name}`
    const created = await call('req-undo-setup-card', AGENT_TOOL_NAMES.createWorldSet, {
      projectId, tabId: 'worldbase', name: '回滚子世界', fields: { [fieldPath]: '旧设定' },
    })
    const cardId = created.ok ? (created.value as { cardId: string }).cardId : ''
    const requestId = 'req-undo-setting-1'
    const updated = await call(requestId, AGENT_TOOL_NAMES.updateSettingCard, {
      projectId, tabId: 'worldbase', cardId, fields: { [fieldPath]: '新设定' }, expectedFields: { [fieldPath]: '旧设定' },
    })
    const undo = getAgentUndo(requestId)
    ok('设定卡写入成功后登记回滚凭证', updated.ok && !!undo && undo.kind === 'setting-card', JSON.stringify(updated))
    ok('工具结果带 undoKey 供审计时间线关联', updated.ok && (updated.value as { undoKey?: string }).undoKey === requestId)
    ok('凭证只记录本次改动字段的旧值 / 新值',
      undo?.kind === 'setting-card' && undo.oldFields[fieldPath] === '旧设定' && undo.newFields[fieldPath] === '新设定'
      && Object.keys(undo.oldFields).length === 1)
    const current = (await db.getCardRecordsFor(projectId, undo?.kind === 'setting-card' ? undo.tabId : '')).find(record => record.id === cardId)
    const plan = undo?.kind === 'setting-card'
      ? planSettingCardRollback(undo, projectId, projectId, current)
      : { ok: false as const, error: '凭证类型错误' }
    ok('回滚计划把字段恢复为写入前旧值', plan.ok && plan.value.data[fieldPath] === '旧设定', JSON.stringify(plan))
    if (plan.ok) await db.saveCardRecord(plan.value)
    const restored = (await db.getCardRecordsFor(projectId, undo?.kind === 'setting-card' ? undo.tabId : '')).find(record => record.id === cardId)
    ok('回滚落库后设定卡字段恢复精准', restored?.data[fieldPath] === '旧设定' && restored?.name === '回滚子世界')

    // 目标在这之后又被改过 ⇒ 拒绝覆盖
    if (undo?.kind === 'setting-card') {
      const later = { ...restored!, data: { ...restored!.data, [fieldPath]: '作者后来改的' } }
      await memoryOps.put('cardRecords', later)
      const blocked = planSettingCardRollback(undo, projectId, projectId, later)
      ok('设定卡在写入后又被修改时拒绝回滚', blocked.ok === false && blocked.error.includes('又被修改'))
      const crossProject = planSettingCardRollback(undo, 'p-other', projectId, later)
      ok('设定卡跨项目凭证被拒绝', crossProject.ok === false && crossProject.error.includes('不属于同一项目'))
      const missing = planSettingCardRollback(undo, projectId, projectId, undefined)
      ok('设定卡目标缺失时拒绝回滚', missing.ok === false && missing.error.includes('不存在'))
      const wrongOpen = planSettingCardRollback(undo, projectId, 'p-other', later)
      ok('未切回目标项目时拒绝回滚', wrongOpen.ok === false && wrongOpen.error.includes('切回'))
    }
  }

  // ---------- ② 表格行：含自动跟随的结束时间也能回滚 ----------
  {
    await seed()
    const created = await call('req-undo-setup-row', AGENT_TOOL_NAMES.createTableRow, {
      projectId, tabId: 'nations', fields: { 名称: '回滚势力' },
    })
    const row = (await memoryOps.getAll<{ id: string; tabId: string }>('tableRows')).find(item => item.tabId === 'nations')
    const requestId = 'req-undo-table-1'
    const updated = await call(requestId, AGENT_TOOL_NAMES.updateTableRow, {
      projectId, tabId: 'nations', rowId: row?.id, fields: { 备注: '新备注' }, expectedFields: { 备注: '' },
    })
    const undo = getAgentUndo(requestId)
    ok('表格行写入成功后登记回滚凭证', created.ok && updated.ok && undo?.kind === 'table-row')
    ok('表格行工具结果带 undoKey', updated.ok && (updated.value as { undoKey?: string }).undoKey === requestId)
    ok('表格行凭证只含本次字段旧值 / 新值',
      undo?.kind === 'table-row' && undo.oldFields['备注'] === '' && undo.newFields['备注'] === '新备注'
      && Object.keys(undo.oldFields).length === 1)
    const current = (await db.getTableRowsFor(projectId, 'nations')).find(item => item.id === (undo?.kind === 'table-row' ? undo.rowId : ''))
    const plan = undo?.kind === 'table-row'
      ? planTableRowRollback(undo, projectId, projectId, current)
      : { ok: false as const, error: '凭证类型错误' }
    ok('表格行回滚计划恢复旧值', plan.ok && plan.value.data['备注'] === '', JSON.stringify(plan))
    if (plan.ok) await db.saveTableRow(plan.value)
    const restored = (await db.getTableRowsFor(projectId, 'nations')).find(item => item.id === row?.id)
    ok('表格行回滚落库后旧值恢复、名称保留', restored?.data['备注'] === '' && restored?.data['名称'] === '回滚势力')

    if (undo?.kind === 'table-row') {
      const later = { ...restored!, data: { ...restored!.data, 备注: '作者后来改的' } }
      await memoryOps.put('tableRows', later)
      const blocked = planTableRowRollback(undo, projectId, projectId, later)
      ok('表格行在写入后又被修改时拒绝回滚', blocked.ok === false && blocked.error.includes('又被修改'))
      const crossProject = planTableRowRollback(undo, 'p-other', projectId, later)
      ok('表格行跨项目凭证被拒绝', crossProject.ok === false && crossProject.error.includes('不属于同一项目'))
      const missing = planTableRowRollback(undo, projectId, projectId, undefined)
      ok('表格行目标缺失时拒绝回滚', missing.ok === false && missing.error.includes('不存在'))
    }
  }

  // ---------- ③ 章节删除：回收站凭证与恢复 ----------
  {
    await seed()
    const created = await call('req-undo-setup-chapter', AGENT_TOOL_NAMES.createChapter, {
      projectId, title: '将被删除的章', content: '这一章会被删掉，然后回滚恢复。',
    })
    const chapterId = created.ok ? (created.value as { chapterId: string }).chapterId : ''
    const chapter = await memoryOps.get<Chapter>('chapters', chapterId)
    const requestId = 'req-undo-delete-1'
    const deleted = await call(requestId, AGENT_TOOL_NAMES.deleteChapter, {
      projectId, chapterId, expectedUpdatedAt: chapter?.updatedAt,
    })
    const undo = getAgentUndo(requestId)
    ok('删章成功后登记回收站回滚凭证', deleted.ok && undo?.kind === 'chapter-delete')
    ok('删章工具结果带 undoKey', deleted.ok && (deleted.value as { undoKey?: string }).undoKey === requestId)
    const trash = (await db.listTrash()).find(item => item.id === chapterId)
    const missingChapter = await db.getChapter(chapterId)
    const plan = undo?.kind === 'chapter-delete'
      ? planChapterRestore(undo, projectId, projectId, trash, missingChapter)
      : { ok: false as const, error: '凭证类型错误' }
    ok('删章回滚计划认得同一项目、同一删除时刻', plan.ok === true, JSON.stringify(plan))
    if (plan.ok) await db.restoreFromTrash(chapterId)
    const restored = await db.getChapter(chapterId)
    ok('从回收站恢复后正文完整回来', restored?.content === '这一章会被删掉，然后回滚恢复。' && restored?.title === '将被删除的章')

    if (undo?.kind === 'chapter-delete') {
      const crossProject = planChapterRestore(undo, 'p-other', projectId, trash, undefined)
      ok('删章跨项目凭证被拒绝', crossProject.ok === false && crossProject.error.includes('不属于同一项目'))
      const missingTrash = planChapterRestore(undo, projectId, projectId, undefined, undefined)
      ok('回收站目标缺失时拒绝恢复', missingTrash.ok === false && missingTrash.error.includes('回收站'))
      const already = planChapterRestore(undo, projectId, projectId, trash, { id: chapterId })
      ok('同 ID 章节已存在时拒绝覆盖', already.ok === false && already.error.includes('已经存在'))
    }
  }

  // ---------- ④ 宿主审计回传 undoKey + 时间线防连点 ----------
  {
    const root = process.cwd()
    const host = fs.readFileSync(path.join(root, 'scripts/agent-host/mcpStreamable.mjs'), 'utf8')
    ok('宿主审计从工具结果提取 undoKey', host.includes('undoKey: String(inner?.value?.undoKey'))
    const timeline = fs.readFileSync(path.join(root, 'src/components/settings/McpAuditTimeline.tsx'), 'utf8')
    ok('时间线包含设定卡 / 表格行 / 删章三类回滚入口',
      timeline.includes("'yfe_update_setting_card'") && timeline.includes("'yfe_update_table_row'") && timeline.includes("'yfe_delete_chapter'"))
    ok('时间线回滚前校验当前项目归属', timeline.includes('db.getCurrentProjectId() !== entry.projectId'))
    ok('时间线用同步 ref 闸 + 按钮禁用防连点',
      timeline.includes('if (busyRef.current) return') && timeline.includes('busyRef.current = true')
      && timeline.includes('disabled={busy === entry.id}'))
  }

  console.log(`\nagentUndo: ${pass} passed, ${fail} failed`)
  if (fail > 0) process.exitCode = 1
}

await main()
