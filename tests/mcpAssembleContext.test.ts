/**
 * 4.1.4 · MCP 只读上下文装配工具（yfe_assemble_writing_context）与纯本地审计工具
 * （yfe_audit_voiceprint / yfe_audit_repetition）回归测试。
 */
import fs from 'node:fs'
import path from 'node:path'
import { AGENT_TOOL_NAMES, type AgentScope, type AgentToolCall, type AgentToolResult } from '@/lib/agentHost/contract'
import { createAgentExecutor, type AgentExecutorDeps } from '@/lib/agentHost/executor'
import type { ProjectContextOptions, ProjectContextResult } from '@/lib/ai/aiContext'
import type { CardRecord, Chapter, Project, Volume } from '@/lib/types'

let passed = 0
let failed = 0
function ok(name: string, cond: boolean, detail?: string) {
  if (cond) { passed++; console.log(`PASS ${name}`) }
  else { failed++; console.error(`FAIL ${name}${detail ? ` :: ${detail}` : ''}`) }
}

const P1 = 'proj-mcp-ctx-1'
const P2 = 'proj-mcp-ctx-2'

const projects: Project[] = [
  { id: P1, name: '苍澜剑录', genre: '仙侠', intro: '测试', createdAt: 1, updatedAt: 2 },
  { id: P2, name: '他山之石', genre: '奇幻', intro: '他书', createdAt: 1, updatedAt: 2 },
]
const volumes: Volume[] = [
  { id: 'vol-1', projectId: P1, title: '第一卷', description: '', order: 0, createdAt: 1 },
]
const repeatedLine = '青衣剑客立于断崖之上，寒风掠过衣袂发出猎猎声响。'
const chapters: Chapter[] = [
  {
    id: 'ch-1', projectId: P1, volumeId: 'vol-1', order: 0, title: '第一章 启程',
    content: [
      `林渊笑道：“剑意未成，何必急于求成？”`,
      `林渊道：“剑意如水，顺势而为。”`,
      `林渊又说：“剑意难测，切莫轻敌！”`,
      `林渊沉声道：“剑意初成，可破顽石。”`,
      `林渊轻叹：“剑意虽好，终需人心驾驭。”`,
      repeatedLine,
    ].join('\n'),
    summary: '启程', status: '完稿', wordCount: 200, createdAt: 1, updatedAt: 2,
  },
  {
    id: 'ch-2', projectId: P1, volumeId: 'vol-1', order: 1, title: '第二章 伏笔',
    content: `${repeatedLine}\n沈清秋点头：“师兄所言极是。”`,
    summary: '伏笔', status: '草稿', wordCount: 100, createdAt: 3, updatedAt: 4,
  },
  {
    id: 'ch-other', projectId: P2, volumeId: 'vol-other', order: 0, title: '他书第一章',
    content: '属于另一本书', summary: '', status: '草稿', wordCount: 10, createdAt: 1, updatedAt: 1,
  },
]
const cards: CardRecord[] = [
  { id: 'c1', projectId: P1, tabId: 'char-main', name: '林渊', order: 0, data: { 姓名: '林渊', 别名: '渊哥' } },
  { id: 'c2', projectId: P1, tabId: 'char-secondary', name: '已弃用角色', order: 1, data: { 姓名: '已弃用角色', 秘密等级: 'D 弃用' } },
]

function makeExecutor(
  openProjectId: string,
  capturedOpts: ProjectContextOptions[],
  mockResult?: Partial<ProjectContextResult>,
) {
  const deps: AgentExecutorDeps = {
    currentProjectId: () => openProjectId,
    captureOwner: (projectId: string) => ({
      projectId,
      generation: 1,
      assertCurrent: () => {},
      store: {
        getAll: async <T>(storeName: string): Promise<T[]> => {
          if (storeName === 'volumes') return volumes as unknown as T[]
          if (storeName === 'chapters') return chapters as unknown as T[]
          if (storeName === 'cardRecords') return cards as unknown as T[]
          return []
        },
        get: async () => undefined,
        getAllByIndex: async () => [],
        put: async () => {},
        delete: async () => {},
        bulkPut: async () => {},
      },
    }) as unknown as ReturnType<AgentExecutorDeps['captureOwner']>,
    getProjects: async () => projects,
    getVolumes: async () => volumes,
    getChapters: async () => chapters,
    createChapter: async () => {},
    patchChapter: async () => undefined,
    saveCardRecord: async () => {},
    createSnapshot: async () => ({ id: 'snap-1' }),
    syncChapterMaster: async () => {},
    chapterSeqOf: () => 1,
    flush: async () => true,
    unsavedDraft: () => false,
    activeChapterId: () => 'ch-1',
    storageBlockReason: () => '',
    notify: () => {},
    now: () => 1000,
    uid: () => 'u1',
    countWords: t => t.length,
    getTab: () => undefined,
    cardFieldsOf: () => [],
    buildProjectContext: async (opts: ProjectContextOptions = {}): Promise<ProjectContextResult> => {
      capturedOpts.push(opts)
      const isTight = (opts.budget ?? 32000) <= 2500
      const baseText = opts.anchorChapterId === 'ch-1'
        ? '# 上下文（截至第一章）\napi_key: sk-should-be-stripped\n- 设定：青岚宗'
        : '# 上下文（全书）\ntoken: secret-token\n- 设定：青岚宗\n- 第二章伏笔'
      return {
        text: mockResult?.text ?? baseText,
        chars: (mockResult?.text ?? baseText).length,
        sections: mockResult?.sections ?? ['作品概览', '世界设定', '主要角色'],
        dropped: mockResult?.dropped ?? (isTight ? ['物品资源', '地理风物'] : []),
        manifest: mockResult?.manifest ?? ({
          intent: opts.intent ?? 'mcp-writing',
          budget: opts.budget ?? 32000,
          usedChars: 42,
          elapsedMs: 3,
          entries: [{ label: '世界设定', status: 'included', rawChars: 42, keptChars: 42 }],
        } as unknown as ProjectContextResult['manifest']),
        kbRecall: mockResult?.kbRecall,
      }
    },
  }
  return createAgentExecutor(deps)
}

const authorizedScope: AgentScope = {
  projects: [{ projectId: P1, actions: ['chapter:write'] }],
}
const emptyScope: AgentScope = { projects: [] }

function errCode(res: AgentToolResult): string {
  return res.ok ? '' : res.code
}

let reqSeq = 0
function toolCall(tool: string, args: Record<string, unknown>): AgentToolCall {
  return { tool, args, sessionId: 'sess-test', requestId: `req-${++reqSeq}` }
}

async function main() {
  // 1. 未授权项目返回 SCOPE_DENIED
  {
    const opts: ProjectContextOptions[] = []
    const exec = makeExecutor(P1, opts)
    const res = await exec.call(toolCall(AGENT_TOOL_NAMES.assembleWritingContext, { projectId: P1 }), emptyScope)
    ok('① 未授权项目返回 SCOPE_DENIED', !res.ok && errCode(res) === 'SCOPE_DENIED', JSON.stringify(res))
  }

  // 2. 未打开项目返回 PROJECT_NOT_OPEN
  {
    const opts: ProjectContextOptions[] = []
    const exec = makeExecutor(P2, opts)
    const res = await exec.call(toolCall(AGENT_TOOL_NAMES.assembleWritingContext, { projectId: P1 }), authorizedScope)
    ok('② 未打开项目返回 PROJECT_NOT_OPEN', !res.ok && errCode(res) === 'PROJECT_NOT_OPEN', JSON.stringify(res))
  }

  // 3. 正常传入 focusChapterId 返回 sections/manifest，强制 includeTempDocs=false 并过滤疑似密钥行
  {
    const opts: ProjectContextOptions[] = []
    const exec = makeExecutor(P1, opts)
    const res = await exec.call(
      toolCall(AGENT_TOOL_NAMES.assembleWritingContext, { projectId: P1, focusChapterId: 'ch-1', onlyTabIds: ['world', 'char-main'] }),
      authorizedScope,
    )
    const val = res.ok ? (res.value as Record<string, unknown>) : null
    ok(
      '③ focusChapterId 正常返回 sections/manifest、禁用临时文档并剥离疑似密钥行',
      !!val
      && val.projectId === P1
      && Array.isArray(val.sections) && (val.sections as string[]).includes('世界设定')
      && !!val.manifest
      && typeof val.text === 'string' && !(val.text as string).includes('secret-token')
      && opts[0]?.includeTempDocs === false
      && opts[0]?.intent === 'mcp-writing'
      && opts[0]?.focusChapterId === 'ch-1',
      JSON.stringify({ res, opts: opts[0] }),
    )
  }

  // 4. anchorChapterId 防剧透透传，且跨项目 focusChapterId / anchorChapterId 返回 NOT_FOUND
  {
    const opts: ProjectContextOptions[] = []
    const exec = makeExecutor(P1, opts)
    const okRes = await exec.call(
      toolCall(AGENT_TOOL_NAMES.assembleWritingContext, { projectId: P1, anchorChapterId: 'ch-1', viewMode: 'character-view', knowerName: '林渊' }),
      authorizedScope,
    )
    const okVal = okRes.ok ? (okRes.value as { text: string }) : null
    ok(
      '④ anchorChapterId 防剧透截断并剥离 api_key 行',
      !!okVal && okVal.text.includes('截至第一章') && !okVal.text.includes('sk-should-be-stripped')
      && opts[0]?.anchorChapterId === 'ch-1' && opts[0]?.viewMode === 'character-view' && opts[0]?.knowerName === '林渊',
    )

    const crossFocus = await exec.call(
      toolCall(AGENT_TOOL_NAMES.assembleWritingContext, { projectId: P1, focusChapterId: 'ch-other' }),
      authorizedScope,
    )
    const crossAnchor = await exec.call(
      toolCall(AGENT_TOOL_NAMES.assembleWritingContext, { projectId: P1, anchorChapterId: 'ch-other' }),
      authorizedScope,
    )
    ok(
      '④ 跨项目 focusChapterId / anchorChapterId 返回 NOT_FOUND',
      errCode(crossFocus) === 'NOT_FOUND' && errCode(crossAnchor) === 'NOT_FOUND',
    )
  }

  // 5. budget 钳制 [2000, 120000]、relatedChapterLimit 钳制 [0, 20] 与超预算 dropped 回报
  {
    const opts: ProjectContextOptions[] = []
    const exec = makeExecutor(P1, opts)
    const lowRes = await exec.call(
      toolCall(AGENT_TOOL_NAMES.assembleWritingContext, { projectId: P1, budget: 100, relatedChapterLimit: -5 }),
      authorizedScope,
    )
    await exec.call(
      toolCall(AGENT_TOOL_NAMES.assembleWritingContext, { projectId: P1, budget: 999999, relatedChapterLimit: 99 }),
      authorizedScope,
    )
    const lowVal = lowRes.ok ? (lowRes.value as { dropped: string[] }) : null
    ok(
      '⑤ budget 与 relatedChapterLimit 安全区间钳制且超预算正确回报 dropped',
      opts[0]?.budget === 2000
      && opts[0]?.relatedChapterLimit === 0
      && opts[1]?.budget === 120000
      && opts[1]?.relatedChapterLimit === 20
      && !!lowVal && lowVal.dropped.length === 2,
      JSON.stringify({ opts, lowVal }),
    )
  }

  // 6. yfe_audit_voiceprint 与 yfe_audit_repetition 纯本地工具
  {
    const exec = makeExecutor(P1, [])
    const vpRes = await exec.call(
      toolCall(AGENT_TOOL_NAMES.auditVoiceprint, { projectId: P1, minQuotes: 3 }),
      authorizedScope,
    )
    const vpVal = vpRes.ok ? (vpRes.value as { rows: Array<{ name: string; quoteCount: number }> }) : null
    ok(
      '⑥ yfe_audit_voiceprint 纯本地返回角色声纹且排除 D 级弃用角色',
      !!vpVal && vpVal.rows.some(r => r.name === '林渊' && r.quoteCount >= 5)
      && !vpVal.rows.some(r => r.name === '已弃用角色'),
      JSON.stringify(vpVal),
    )

    const repRes = await exec.call(
      toolCall(AGENT_TOOL_NAMES.auditRepetition, { projectId: P1, chapterId: 'ch-2', range: 5 }),
      authorizedScope,
    )
    const repVal = repRes.ok ? (repRes.value as { exactGroups: number; coveredChapters: number }) : null
    ok(
      '⑥ yfe_audit_repetition 检出跨章完全重复句',
      !!repVal && repVal.exactGroups >= 1 && repVal.coveredChapters === 2,
      JSON.stringify(repVal),
    )

    const badCh = await exec.call(
      toolCall(AGENT_TOOL_NAMES.auditRepetition, { projectId: P1, chapterId: 'ch-other' }),
      authorizedScope,
    )
    ok('⑥ yfe_audit_repetition 拒绝跨项目 chapterId', errCode(badCh) === 'NOT_FOUND')
  }

  // 7. MCP 桥工具清单与宿主 READ_TOOLS 注册一致
  {
    const needed = ['yfe_assemble_writing_context', 'yfe_audit_voiceprint', 'yfe_audit_repetition']
    const bridgeSrc = fs.readFileSync(path.resolve('scripts/agent-host/bridgeTools.mjs'), 'utf8')
    const allInBridge = needed.every(n => bridgeSrc.includes(`name: '${n}'`))
    const coreSrc = fs.readFileSync(path.resolve('scripts/agent-host/core.mjs'), 'utf8')
    const allInCoreRead = needed.every(n => coreSrc.includes(`READ_TOOLS.add('${n}')`))
    ok('⑦ BRIDGE_TOOLS 与 core.mjs READ_TOOLS 完整登记', allInBridge && allInCoreRead)
  }

  console.log(`\nmcpAssembleContext: ${passed} passed, ${failed} failed`)
  if (failed > 0) process.exit(1)
}

main().catch(err => { console.error(err); process.exit(1) })
