/**
 * MCP 只读上下文装配与纯本地审计工具（4.1.4）
 *
 * 工具：
 *   · `yfe_assemble_writing_context`：复用 `buildProjectContext` 为外部 MCP Agent 装配写作上下文；
 *   · `yfe_audit_voiceprint`：纯本地零 Token 角色对白声纹对比（M3）；
 *   · `yfe_audit_repetition`：纯本地零 Token 重复与表达观察（A1）。
 *
 * 🔴 安全与边界约束（与 `resourceOps.ts` 一致）：
 *   · 仅允许读取**当前打开且已授权**的项目（未授权返回 `SCOPE_DENIED`，未打开返回 `PROJECT_NOT_OPEN`）；
 *   · 严格排除 D 级弃用条目（`isPrunedForAI`）、`__` 内部字段与疑似密钥行；
 *   · 不包含本机路径、宿主配置或 Bearer token，`includeTempDocs` 强制为 `false`；
 *   · 传入的 `focusChapterId` / `anchorChapterId` / `chapterId` 必须属于当前项目。
 */

import { buildProjectContext as defaultBuildProjectContext, type ProjectContextOptions, type ProjectContextResult } from '@/lib/ai/aiContext'
import { isPrunedForAI } from '@/lib/ai/secrecy'
import { flattenAll } from '@/lib/outline/chapterSeq'
import { analyzeDialogueVoiceprint, type VoiceprintSpeakerInput } from '@/lib/audit/dialogueVoiceprint'
import { analyzeRepetition, type ChapterInput } from '@/lib/audit/repetition'
import { fail, type AgentScope, type AgentToolResult } from '@/lib/agentHost/contract'
import type { AgentExecutorDeps } from '@/lib/agentHost/executor'
import { AgentInputError, str } from '@/lib/agentHost/executorArgs'
import type { CardRecord, Project } from '@/lib/types'

const MIN_BUDGET = 2_000
const MAX_BUDGET = 120_000
const DEFAULT_BUDGET = 32_000
const MAX_TAB_FILTER_LEN = 60
const CHAR_TABS = new Set(['char-main', 'char-secondary', 'char-npc'])

/** 疑似密钥字段行：纵深防御，避免作者手工填进设定卡的密钥经上下文回传。 */
const SENSITIVE_LINE_RE = /^\s*[-·*]?\s*(api_?key|secret|secretref|token|access_?token|password)\s*[：:]/i

function stripSensitiveLines(text: string): string {
  if (!text) return ''
  return text
    .split('\n')
    .filter(line => !SENSITIVE_LINE_RE.test(line))
    .join('\n')
}

function clampInt(raw: unknown, key: string, min: number, max: number, fallback: number): number {
  if (raw === undefined || raw === null) return fallback
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    throw new AgentInputError(`参数 ${key} 必须是有限数字`)
  }
  return Math.max(min, Math.min(max, Math.floor(raw)))
}

function optionalStringArray(args: Record<string, unknown>, key: string): string[] | undefined {
  const raw = args[key]
  if (raw === undefined || raw === null) return undefined
  if (!Array.isArray(raw)) throw new AgentInputError(`参数 ${key} 必须是字符串数组`)
  if (raw.length > MAX_TAB_FILTER_LEN) {
    throw new AgentInputError(`参数 ${key} 超过上限（最多 ${MAX_TAB_FILTER_LEN} 项）`)
  }
  const out: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string' || !item.trim() || item.length > 120) {
      throw new AgentInputError(`参数 ${key} 各项必须是非空字符串（≤120 字符）`)
    }
    out.push(item.trim())
  }
  return out.length ? out : undefined
}

function optionalBool(args: Record<string, unknown>, key: string, fallback: boolean): boolean {
  const raw = args[key]
  if (raw === undefined || raw === null) return fallback
  if (typeof raw !== 'boolean') throw new AgentInputError(`参数 ${key} 必须是布尔值`)
  return raw
}

function splitAliases(raw: string | undefined): string[] {
  if (!raw) return []
  return raw.split(/[、,，/／;；\s]+/).map(s => s.trim()).filter(s => s.length >= 2)
}

export interface ContextOpsEnv {
  deps: AgentExecutorDeps
  projectOf: (projectId: string) => Promise<Project | AgentToolResult>
  buildContext?: (opts: ProjectContextOptions) => Promise<ProjectContextResult>
}

export function createExecutorContextOps({ deps, projectOf, buildContext }: ContextOpsEnv) {
  const runBuildContext = buildContext ?? defaultBuildProjectContext

  async function requireAuthorizedProject(projectId: string, scope: AgentScope): Promise<Project | AgentToolResult> {
    if (!scope.projects.some(item => item.projectId === projectId)) {
      return fail('SCOPE_DENIED', `当前连接未授权项目：${projectId}。请在引擎「模型设置 → Agent 连接」中授权后再读取。`)
    }
    return projectOf(projectId)
  }

  async function assembleWritingContext(args: Record<string, unknown>, scope: AgentScope): Promise<AgentToolResult> {
    const projectId = str(args, 'projectId', 200)
    const project = await requireAuthorizedProject(projectId, scope)
    if ('ok' in project) return project

    const focusChapterId = str(args, 'focusChapterId', 200, false).trim() || undefined
    const anchorChapterId = str(args, 'anchorChapterId', 200, false).trim() || undefined
    const intent = str(args, 'intent', 120, false).trim() || 'mcp-writing'
    const budget = clampInt(args.budget, 'budget', MIN_BUDGET, MAX_BUDGET, DEFAULT_BUDGET)
    const onlyTabIds = optionalStringArray(args, 'onlyTabIds')
    const excludeTabIds = optionalStringArray(args, 'excludeTabIds')
    const relatedChapterLimit = clampInt(args.relatedChapterLimit, 'relatedChapterLimit', 0, 20, 8)
    const knowerName = str(args, 'knowerName', 120, false).trim() || undefined
    const includeChapterList = optionalBool(args, 'includeChapterList', true)

    let viewMode: 'character-view' | 'director-view' | undefined
    if (args.viewMode !== undefined && args.viewMode !== null) {
      if (args.viewMode !== 'character-view' && args.viewMode !== 'director-view') {
        return fail('BAD_REQUEST', '参数 viewMode 仅支持 character-view 或 director-view')
      }
      viewMode = args.viewMode
    }

    const owner = deps.captureOwner(projectId)
    owner.assertCurrent()

    if (focusChapterId || anchorChapterId) {
      const chapters = (await deps.getChapters(owner)).filter(c => c.projectId === projectId)
      owner.assertCurrent()
      const ids = new Set(chapters.map(c => c.id))
      if (focusChapterId && !ids.has(focusChapterId)) {
        return fail('NOT_FOUND', `焦点章节不存在或不属于当前项目：${focusChapterId}`)
      }
      if (anchorChapterId && !ids.has(anchorChapterId)) {
        return fail('NOT_FOUND', `锚点章节不存在或不属于当前项目：${anchorChapterId}`)
      }
    }

    const assembled = await runBuildContext({
      intent,
      budget,
      onlyTabIds,
      excludeTabIds,
      focusChapterId,
      relatedChapterLimit,
      viewMode,
      anchorChapterId,
      knowerName,
      includeChapterList,
      includeTempDocs: false,
    })
    owner.assertCurrent()

    const safeText = stripSensitiveLines(assembled.text)
    return {
      ok: true,
      value: {
        projectId,
        text: safeText,
        chars: safeText.length,
        sections: assembled.sections,
        dropped: assembled.dropped,
        manifest: assembled.manifest,
        ...(assembled.kbRecall?.length ? { kbRecall: assembled.kbRecall } : {}),
      },
    }
  }

  async function auditVoiceprint(args: Record<string, unknown>, scope: AgentScope): Promise<AgentToolResult> {
    const projectId = str(args, 'projectId', 200)
    const project = await requireAuthorizedProject(projectId, scope)
    if ('ok' in project) return project

    const minQuotes = clampInt(args.minQuotes, 'minQuotes', 1, 100, 10)
    const owner = deps.captureOwner(projectId)
    owner.assertCurrent()

    const [volumes, chapters, cards] = await Promise.all([
      deps.getVolumes(owner),
      deps.getChapters(owner),
      owner.store.getAll<CardRecord>('cardRecords'),
    ])
    owner.assertCurrent()

    const ordered = flattenAll(
      volumes.filter(v => v.projectId === projectId),
      chapters.filter(c => c.projectId === projectId),
    )
    const speakers: VoiceprintSpeakerInput[] = cards
      .filter(c => c.projectId === projectId && CHAR_TABS.has(c.tabId) && !isPrunedForAI(c.data))
      .map(c => ({
        id: c.id,
        name: c.name,
        aliases: splitAliases(c.data?.['别名/昵称'] || c.data?.['别称'] || c.data?.['外号']),
      }))
      .filter(s => s.name.trim().length > 0)

    const report = analyzeDialogueVoiceprint(
      ordered.map(ch => ({ title: ch.title, content: ch.content || '' })),
      speakers,
      { minQuotes },
    )
    return { ok: true, value: { projectId, ...report } }
  }

  async function auditRepetition(args: Record<string, unknown>, scope: AgentScope): Promise<AgentToolResult> {
    const projectId = str(args, 'projectId', 200)
    const project = await requireAuthorizedProject(projectId, scope)
    if ('ok' in project) return project

    const wantedChapterId = str(args, 'chapterId', 200, false).trim() || undefined
    const range = clampInt(args.range, 'range', 1, 30, 10)
    const owner = deps.captureOwner(projectId)
    owner.assertCurrent()

    const [volumes, chapters] = await Promise.all([
      deps.getVolumes(owner),
      deps.getChapters(owner),
    ])
    owner.assertCurrent()

    const ordered = flattenAll(
      volumes.filter(v => v.projectId === projectId),
      chapters.filter(c => c.projectId === projectId),
    )
    let targetId = wantedChapterId
    if (targetId) {
      if (!ordered.some(c => c.id === targetId)) {
        return fail('NOT_FOUND', `章节不存在或不属于当前项目：${targetId}`)
      }
    } else {
      const lastNonEmpty = [...ordered].reverse().find(c => (c.content || '').trim().length > 0)
      targetId = lastNonEmpty?.id ?? ordered[ordered.length - 1]?.id ?? ''
    }

    const inputs: ChapterInput[] = ordered.map((ch, idx) => ({
      id: ch.id,
      title: ch.title,
      content: ch.content || '',
      order: idx,
    }))
    const report = analyzeRepetition({ chapters: inputs, currentChapterId: targetId, range })
    return { ok: true, value: { projectId, chapterId: targetId, ...report } }
  }

  return { assembleWritingContext, auditVoiceprint, auditRepetition }
}
