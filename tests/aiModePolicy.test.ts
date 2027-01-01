// ============ 全局 AI 功能模式（全部可用 / 仅辅助创作）单测与守卫 · 4.1.8 ============
import fs from 'node:fs'
import path from 'node:path'
import * as db from '@/lib/db'
import type { Chapter, Volume } from '@/lib/types'
import { AGENT_ACTIONS, AGENT_TOOL_NAMES } from '@/lib/agentHost/contract'
import { createAgentExecutor, defaultExecutorDeps } from '@/lib/agentHost/executor'
import {
  AI_ASSIST_ONLY_HINT,
  AI_ASSIST_ONLY_MCP_HINT,
  AI_MODE_POLICY_EVENT,
  AI_MODE_POLICY_STORAGE_KEY,
  DIRECT_GEN_FEATURE_LABELS,
  MCP_DIRECT_GEN_TOOLS,
  isAiAssistOnly,
  isMcpToolBlockedByPolicy,
  normalizeAiModePolicy,
  readAiModePolicy,
  setAiModePolicy,
  subscribeAiModePolicy,
} from '@/lib/ai/aiModePolicy'
import { __resetMockStores, memoryOps } from './mock-memory'

let pass = 0, fail = 0
function ok(name: string, cond: boolean, extra = '') {
  if (cond) { pass++; console.log(`PASS ${name}`) }
  else { fail++; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}

function readSrc(rel: string): string {
  return fs.readFileSync(path.join(process.cwd(), rel), 'utf8')
}

async function main() {
  // 1. 纯 Node 环境默认安全回退
  ok('纯 Node 默认策略为 all', readAiModePolicy() === 'all' && !isAiAssistOnly())
  ok('非法值归一化为 all', normalizeAiModePolicy('other') === 'all' && normalizeAiModePolicy(null) === 'all')
  ok('assist-only 归一化正确', normalizeAiModePolicy('assist-only') === 'assist-only')
  ok('直接生成禁用清单恰好 10 项', DIRECT_GEN_FEATURE_LABELS.length === 10, String(DIRECT_GEN_FEATURE_LABELS.length))
  ok('MCP 禁用列表恰好 3 个写正文工具',
    MCP_DIRECT_GEN_TOOLS.length === 3
    && MCP_DIRECT_GEN_TOOLS.includes('yfe_create_chapter')
    && MCP_DIRECT_GEN_TOOLS.includes('yfe_append_chapter')
    && MCP_DIRECT_GEN_TOOLS.includes('yfe_replace_chapter'))
  ok('仅辅助模式下拦截 3 个写正文工具、放行元数据/卷/删除工具',
    isMcpToolBlockedByPolicy('yfe_create_chapter', 'assist-only')
    && isMcpToolBlockedByPolicy('yfe_append_chapter', 'assist-only')
    && isMcpToolBlockedByPolicy('yfe_replace_chapter', 'assist-only')
    && !isMcpToolBlockedByPolicy('yfe_update_chapter_info', 'assist-only')
    && !isMcpToolBlockedByPolicy('yfe_create_volume', 'assist-only')
    && !isMcpToolBlockedByPolicy('yfe_delete_chapter', 'assist-only')
    && !isMcpToolBlockedByPolicy('yfe_create_chapter', 'all'))

  // 2. 模拟浏览器 localStorage + 事件往返（并验证真实 executor 拦截与放行）
  const origWindow = (globalThis as Record<string, unknown>).window
  const store = new Map<string, string>()
  const eventTarget = new EventTarget()
  const mockWindow = {
    localStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v) },
      removeItem: (k: string) => { store.delete(k) },
      clear: () => { store.clear() },
    },
    addEventListener: eventTarget.addEventListener.bind(eventTarget),
    removeEventListener: eventTarget.removeEventListener.bind(eventTarget),
    dispatchEvent: eventTarget.dispatchEvent.bind(eventTarget),
  }
  ;(globalThis as Record<string, unknown>).window = mockWindow

  try {
    let notified = 0
    const unsub = subscribeAiModePolicy(() => { notified++ })

    ok('初始未落盘时默认为 all', readAiModePolicy() === 'all' && !isAiAssistOnly())
    setAiModePolicy('assist-only')
    ok('切换 assist-only 后落盘并通知订阅者',
      store.get(AI_MODE_POLICY_STORAGE_KEY) === 'assist-only'
      && readAiModePolicy() === 'assist-only'
      && isAiAssistOnly()
      && notified === 1,
      `val=${store.get(AI_MODE_POLICY_STORAGE_KEY)} notified=${notified}`)

    // 验证真实 Agent 执行器行为
    __resetMockStores()
    const now = Date.now()
    const projectId = 'p-policy'
    const volumeId = 'v-policy'
    await memoryOps.put('projects', {
      id: projectId, name: '策略测试书', genre: '', intro: '', projectType: 'full', createdAt: now, updatedAt: now,
    })
    const vol: Volume = { id: volumeId, projectId, order: 0, title: '第一卷', description: '', createdAt: now }
    await memoryOps.put('volumes', vol)
    const ch: Chapter = {
      id: 'c-policy', projectId, volumeId, order: 0, title: '第一章', content: '原文',
      summary: '', status: '草稿', wordCount: 2, createdAt: now, updatedAt: now,
    }
    await memoryOps.put('chapters', ch)
    db.setCurrentProject(projectId)

    const base = defaultExecutorDeps()
    const exec = createAgentExecutor({
      ...base,
      flush: async () => true,
      unsavedDraft: () => false,
      activeChapterId: () => null,
      storageBlockReason: () => '',
      notify: () => {},
    })
    const fullScope = { projects: [{ projectId, actions: [...AGENT_ACTIONS] }] }

    const rCreate = await exec.call({ sessionId: 's', requestId: 'r1', tool: AGENT_TOOL_NAMES.createChapter, args: { projectId, title: '新章', content: '内容' } }, fullScope)
    const rAppend = await exec.call({ sessionId: 's', requestId: 'r2', tool: AGENT_TOOL_NAMES.appendChapter, args: { projectId, chapterId: ch.id, content: '续写', expectedUpdatedAt: ch.updatedAt } }, fullScope)
    const rReplace = await exec.call({ sessionId: 's', requestId: 'r3', tool: AGENT_TOOL_NAMES.replaceChapter, args: { projectId, chapterId: ch.id, content: '替换', expectedUpdatedAt: ch.updatedAt } }, fullScope)
    ok('仅辅助模式下 executor 拒绝 create/append/replace 并返回 SCOPE_DENIED',
      !rCreate.ok && rCreate.code === 'SCOPE_DENIED' && rCreate.error === AI_ASSIST_ONLY_MCP_HINT
      && !rAppend.ok && rAppend.code === 'SCOPE_DENIED'
      && !rReplace.ok && rReplace.code === 'SCOPE_DENIED')

    const rVol = await exec.call({ sessionId: 's', requestId: 'r4', tool: AGENT_TOOL_NAMES.createVolume, args: { projectId, title: '第二卷' } }, fullScope)
    const rMeta = await exec.call({ sessionId: 's', requestId: 'r5', tool: AGENT_TOOL_NAMES.updateChapterInfo, args: { projectId, chapterId: ch.id, title: '第一章改名', expectedUpdatedAt: ch.updatedAt } }, fullScope)
    const rRead = await exec.call({ sessionId: 's', requestId: 'r6', tool: AGENT_TOOL_NAMES.readChapter, args: { projectId, chapterId: ch.id } }, fullScope)
    ok('仅辅助模式下 executor 放行 createVolume / updateChapterInfo / readChapter',
      rVol.ok && rMeta.ok && rRead.ok,
      JSON.stringify({ rVol: rVol.ok, rMeta: rMeta.ok, rRead: rRead.ok }))

    // 切回 all 后恢复正常写入
    setAiModePolicy('all')
    ok('切回 all 后恢复可用并再次通知', !isAiAssistOnly() && notified === 2)
    const rCreateOk = await exec.call({ sessionId: 's', requestId: 'r7', tool: AGENT_TOOL_NAMES.createChapter, args: { projectId, title: '新章二', content: '恢复写入' } }, fullScope)
    ok('切回 all 后 executor 允许 createChapter', rCreateOk.ok, JSON.stringify(rCreateOk))

    // 外部派发事件也触发订阅
    eventTarget.dispatchEvent(new CustomEvent(AI_MODE_POLICY_EVENT))
    ok('外部派发事件可同步通知订阅者', notified === 3)
    unsub()
  } finally {
    if (origWindow === undefined) delete (globalThis as Record<string, unknown>).window
    else (globalThis as Record<string, unknown>).window = origWindow
  }

  // 3. 源码接线守卫（覆盖设置面板与全部 10 项禁用入口）
  const modelSettings = readSrc('src/components/settings/ModelSettingsPanel.tsx')
  const policySection = readSrc('src/components/settings/AiModePolicySection.tsx')
  ok('模型设置挂载 AiModePolicySection', modelSettings.includes('AiModePolicySection') && policySection.includes('仅辅助创作（禁用直接生成）'))

  ok('创意写作会话与面板已接线',
    readSrc('src/lib/creative/creativeSession.ts').includes('isAiAssistOnly()')
    && readSrc('src/components/creative/useCreativeWritingModel.ts').includes('!assistOnly && writingReady')
    && readSrc('src/components/creative/CreativeSetupSection.tsx').includes('disabled={assistOnly}')
    && readSrc('src/components/creative/CreativeSetupSection.tsx').includes('AI_ASSIST_ONLY_HINT'))

  ok('整章改写会话与面板已接线',
    readSrc('src/lib/creative/rewriteSession.ts').includes('isAiAssistOnly()')
    && readSrc('src/components/creative/CreativeRewriteSection.tsx').includes('disabled={assistOnly || !writingReady'))

  ok('优化工单自动修订已接线（诊断未禁）',
    readSrc('src/components/tools/OptimizeTicketPanel.tsx').includes('isAiAssistOnly()')
    && readSrc('src/components/tools/OptimizeTicketPanel.tsx').includes('disabled={assistOnly || !writingReady || exe.running || !runnable.length}')
    && readSrc('src/components/tools/OptimizeTicketPanel.tsx').includes('disabled={gen.running}'))

  const jwModel = readSrc('src/components/jiewenji/useJieWenJiModel.ts')
  const jwLines = jwModel.split(/\r?\n/).length
  ok('颉文姬改稿与续写已接线且模型文件不超过 800 行',
    jwModel.includes('isAiAssistOnly()')
    && jwLines <= 800
    && readSrc('src/components/jiewenji/JieWenJiEdit.tsx').includes('disabled={assistOnly || !writingReady || !selText || rewrite.loading}')
    && readSrc('src/components/jiewenji/JieWenJiEdit.tsx').includes('disabled={assistOnly || !writingReady || cont.loading'),
    `lines=${jwLines}`)

  ok('编辑器 AI 伴写已接线',
    readSrc('src/components/editor/useNovelEditorGhost.ts').includes('!assistOnly && (aiReady || acp?.ready === true)')
    && readSrc('src/components/editor/useNovelEditorGhost.ts').includes('if (isAiAssistOnly()) return')
    && readSrc('src/components/editor/NovelEditorCompanionMenu.tsx').includes('useAiModePolicy()'))

  ok('编辑器选区快捷条与场景节拍展开已接线（WCP/朗读/批注等未禁）',
    readSrc('src/components/editor/EditorSelectionBar.tsx').includes('disabled={!rewriteAllowed}')
    && readSrc('src/components/editor/ChapterBeatsBar.tsx').includes('disabled={assistOnly || !writingReady}')
    && readSrc('src/components/editor/useEditorEnhancements.ts').includes('if (isAiAssistOnly()) { showToast(AI_ASSIST_ONLY_HINT'))

  ok('角色小传 AI 起草/续写已接线',
    readSrc('src/components/world/CharacterBioPage.tsx').includes('disabled={assistOnly || !writingReady || composing}')
    && readSrc('src/components/world/useCharacterBioNodes.ts').includes('isAiAssistOnly()'))

  ok('MCP 执行器已接入策略拦截',
    readSrc('src/lib/agentHost/executor.ts').includes('isMcpToolBlockedByPolicy(call.tool)'))

  // 确认文案不为空
  ok('提示文案完整', AI_ASSIST_ONLY_HINT.includes('仅辅助创作') && AI_ASSIST_ONLY_MCP_HINT.includes('仅辅助创作'))

  console.log(`\n${pass} passed, ${fail} failed`)
  if (fail > 0) process.exit(1)
}

main().catch(e => { console.error(e); process.exit(1) })
