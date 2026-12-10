/**
 * 3.9.0 · 模型实战体检（C2）。
 *
 * 用**开发集（dev）**里的 2 个轻量场景做一次真实调用，给出参考指标：
 *   · 首字延迟 TTFT / 总耗时
 *   · 吐字速度（字符/秒）
 *   · JSON 一次解析通过
 *   · 设定关键词遵循度
 *   · 本地套话词命中数（基于 `deAiStyle` 的词表）
 *
 * 🔴 红线：
 *   · **绝不读取 `holdout` 保留集** —— 场景只从 `set === 'dev'` 里取，且运行期二次校验；
 *   · 指标只是参考，不构成绩效承诺，也不涉及任何平台检测口径；
 *   · 取消 / 超时 / 失败一律返回 `aborted` 或 `failed`，**不产生可缓存记录**；
 *   · 只有完整成功的记录才允许写 `meta`（由调用方显式调用 `persistSmokeRecord`）。
 */
import { EVAL_SCENARIOS_335, type EvalScenario } from '@/lib/ai/evalDatasets335'
import { parseLooseObject } from '@/lib/ai/aiParse'
import { DEAI_TELL_HARD, DEAI_TELL_SOFT } from '@/lib/ai/deAiStyle'
import {
  CAPABILITY_TTL_MS, capabilityKeyOf, normalizeEndpoint,
} from '@/lib/ai/capabilityProfile'
import { ops } from '@/lib/db/core'
import type { StoreOps } from '@/lib/storage/storeOps'

export const SMOKE_META_PREFIX = 'aiSmoke::'
export const SMOKE_TTL_MS = CAPABILITY_TTL_MS
export const SMOKE_TIMEOUT_MS = 60_000
export const SMOKE_CONTINUATION_CHARS = 300

export const SMOKE_NOTICE =
  '这只是固定开发集上的参考微测：会真实调用模型、消耗真实 Token（可能计费），结果不代表模型优劣、不代表任何平台规则，也不包含检测或通过率结论。'

export type SmokeCaseKind = 'continuation' | 'json-extract'

export interface SmokeCase {
  id: string
  scenarioId: string
  label: string
  kind: SmokeCaseKind
  expectedKeywords: string[]
  system: string
  user: string
  output: 'text' | 'json-object'
}

const DEV_SCENARIOS = new Map(
  EVAL_SCENARIOS_335.filter(scenario => scenario.set === 'dev').map(scenario => [scenario.id, scenario]),
)

function devScenario(id: string): EvalScenario {
  const scenario = DEV_SCENARIOS.get(id)
  if (!scenario) throw new Error(`实战体检只允许使用 dev 开发集场景：${id}`)
  return scenario
}

function materialsOf(scenario: EvalScenario): string {
  return scenario.materials.map(material => `【${material.title}】\n${material.content}`).join('\n\n')
}

const CONTINUATION = devScenario('E-DEV-01')
const EXTRACT = devScenario('E-DEV-02')

export const SMOKE_CASES: readonly SmokeCase[] = [
  {
    id: 'continuation',
    scenarioId: CONTINUATION.id,
    label: '短段续写（设定遵循）',
    kind: 'continuation',
    expectedKeywords: ['陈渊', '长老', '废脉'],
    system: '你是中文网文写作助手。只输出正文，不要解释、不要标题、不要 markdown。',
    user: `${materialsOf(CONTINUATION)}\n\n【前文末尾】\n${CONTINUATION.chapterContext.bodyTail}\n\n`
      + `请接续写一段，不超过 ${SMOKE_CONTINUATION_CHARS} 字；保持人物性格与境界设定，不跳跃到下一章。`,
    output: 'text',
  },
  {
    id: 'json-extract',
    scenarioId: EXTRACT.id,
    label: '结构化抽取（JSON）',
    kind: 'json-extract',
    expectedKeywords: ['苏挽月', '林深'],
    system: '你只需要输出一个 JSON 对象，不要解释、不要 markdown 代码块。',
    user: `${materialsOf(EXTRACT)}\n\n请抽取主要角色，严格输出：{"characters":[{"name":"","role":""}]}`,
    output: 'json-object',
  },
] as const

/** 供测试与诊断：所有场景必须来自 dev，且 id 不重复。 */
export function devOnlyProblems(): string[] {
  const issues: string[] = []
  const ids = new Set<string>()
  for (const item of SMOKE_CASES) {
    if (ids.has(item.id)) issues.push(`重复用例 id：${item.id}`)
    ids.add(item.id)
    const scenario = EVAL_SCENARIOS_335.find(entry => entry.id === item.scenarioId)
    if (!scenario) issues.push(`场景不存在：${item.scenarioId}`)
    else if (scenario.set !== 'dev') issues.push(`场景 ${item.scenarioId} 不是 dev 开发集`)
  }
  return issues
}

const HARD_WORDS = Object.values(DEAI_TELL_HARD).flat()

/** 本地套话命中数（词表去重统计，不做语义判断）。 */
export function countDeAiTells(text: string): number {
  const value = String(text ?? '')
  let hits = 0
  for (const word of HARD_WORDS) if (value.includes(word)) hits++
  for (const word of DEAI_TELL_SOFT) if (value.includes(word)) hits++
  return hits
}

export interface SmokeChatInput {
  caseId: string
  scenarioId: string
  system: string
  user: string
  output: 'text' | 'json-object'
  signal: AbortSignal
}

export type SmokeChatFn = (input: SmokeChatInput) => Promise<{ text: string; ttftMs?: number }>

export interface SmokeCaseMetrics {
  chars: number
  ttftMs: number
  totalMs: number
  charsPerSec: number
  jsonPass?: boolean
  keywordHitRate: number
  deAiTellCount: number
}

export interface SmokeCaseResult {
  id: string
  label: string
  state: 'ok' | 'failed'
  metrics?: SmokeCaseMetrics
  error?: string
}

export interface SmokeTarget {
  endpoint: string
  modelId: string
  protocol?: string
  configFingerprint?: string
}

export interface SmokeCacheRecord {
  key: string
  endpointKey: string
  modelId: string
  protocol: string
  configFingerprint: string
  at: number
  expiresAt: number
  summary: {
    ttftMs: number
    charsPerSec: number
    jsonPass: boolean
    keywordHitRate: number
    deAiTellCount: number
  }
  cases: { id: string; label: string; metrics: SmokeCaseMetrics }[]
}

export interface SmokeBenchmarkResult {
  state: 'ok' | 'aborted' | 'failed'
  message: string
  cases: SmokeCaseResult[]
  /** 仅 `state === 'ok'` 且调用方提供 target 时存在；由调用方决定是否持久化 */
  record?: SmokeCacheRecord
}

function average(values: number[]): number {
  if (!values.length) return 0
  return values.reduce((sum, value) => sum + value, 0) / values.length
}

function round(value: number, digits = 1): number {
  const factor = 10 ** digits
  return Math.round(value * factor) / factor
}

function evaluate(text: string, item: SmokeCase, totalMs: number, ttftMs?: number): SmokeCaseMetrics {
  const value = String(text ?? '')
  const hits = item.expectedKeywords.filter(keyword => value.includes(keyword)).length
  let jsonPass: boolean | undefined
  if (item.kind === 'json-extract') {
    try {
      const parsed = parseLooseObject(value) as unknown
      jsonPass = !!parsed && typeof parsed === 'object'
    } catch {
      jsonPass = false
    }
  }
  const seconds = Math.max(0.001, totalMs / 1000)
  const resolvedTtft = Number.isFinite(ttftMs) && (ttftMs as number) >= 0 ? (ttftMs as number) : totalMs
  return {
    chars: value.length,
    ttftMs: Math.round(resolvedTtft),
    totalMs: Math.round(totalMs),
    charsPerSec: round(value.length / seconds),
    ...(jsonPass === undefined ? {} : { jsonPass }),
    keywordHitRate: round(hits / Math.max(1, item.expectedKeywords.length), 2),
    deAiTellCount: countDeAiTells(value),
  }
}

function buildRecord(target: SmokeTarget, cases: SmokeCaseResult[], at: number): SmokeCacheRecord {
  const metrics = cases.map(item => item.metrics).filter((item): item is SmokeCaseMetrics => !!item)
  const configFingerprint = String(target.configFingerprint ?? '')
  return {
    key: capabilityKeyOf({ endpoint: target.endpoint, modelId: target.modelId, configFingerprint }),
    endpointKey: normalizeEndpoint(target.endpoint),
    modelId: String(target.modelId ?? ''),
    protocol: String(target.protocol ?? ''),
    configFingerprint,
    at,
    expiresAt: at + SMOKE_TTL_MS,
    summary: {
      ttftMs: Math.round(average(metrics.map(item => item.ttftMs))),
      charsPerSec: round(average(metrics.map(item => item.charsPerSec))),
      jsonPass: metrics.some(item => item.jsonPass === true),
      keywordHitRate: round(average(metrics.map(item => item.keywordHitRate)), 2),
      deAiTellCount: metrics.reduce((sum, item) => sum + item.deAiTellCount, 0),
    },
    cases: cases
      .filter((item): item is SmokeCaseResult & { metrics: SmokeCaseMetrics } => !!item.metrics)
      .map(item => ({ id: item.id, label: item.label, metrics: item.metrics })),
  }
}

/**
 * 执行体检。`chat` 由 UI 注入（生产用 `aiCore.chat`，单测可 mock）。
 * 🔴 超时 / 取消 / 任一用例异常 ⇒ `aborted` / `failed`，`record` 不出现。
 */
export async function runModelSmokeBenchmark(input: {
  chat: SmokeChatFn
  signal?: AbortSignal
  timeoutMs?: number
  target?: SmokeTarget
  now?: () => number
}): Promise<SmokeBenchmarkResult> {
  const now = input.now ?? (() => Date.now())
  const timeoutMs = input.timeoutMs ?? SMOKE_TIMEOUT_MS
  const ctrl = new AbortController()
  let cancelled = false
  let timedOut = false
  const timer = setTimeout(() => { timedOut = true; ctrl.abort() }, timeoutMs)
  const onAbort = () => { cancelled = true; ctrl.abort() }
  if (input.signal) {
    if (input.signal.aborted) cancelled = true
    else input.signal.addEventListener('abort', onAbort, { once: true })
  }

  const cases: SmokeCaseResult[] = []
  try {
    if (ctrl.signal.aborted) {
      return { state: 'aborted', message: '已取消：本次不产生缓存记录。', cases: [] }
    }
    for (const item of SMOKE_CASES) {
      if (ctrl.signal.aborted) break
      const started = now()
      try {
        const result = await input.chat({
          caseId: item.id,
          scenarioId: item.scenarioId,
          system: item.system,
          user: item.user,
          output: item.output,
          signal: ctrl.signal,
        })
        if (ctrl.signal.aborted) break
        const totalMs = Math.max(1, now() - started)
        cases.push({ id: item.id, label: item.label, state: 'ok', metrics: evaluate(result?.text ?? '', item, totalMs, result?.ttftMs) })
      } catch (error) {
        if (ctrl.signal.aborted) break
        const message = error instanceof Error ? error.message : String(error)
        cases.push({ id: item.id, label: item.label, state: 'failed', error: message })
      }
      if (cases.some(item => item.state === 'failed')) break
    }
  } finally {
    clearTimeout(timer)
    input.signal?.removeEventListener('abort', onAbort)
  }

  if (timedOut) return { state: 'aborted', message: `超过 ${Math.round(timeoutMs / 1000)} 秒未完成，已停止；本次不产生缓存记录。`, cases: [] }
  if (cancelled || ctrl.signal.aborted) return { state: 'aborted', message: '已取消：本次不产生缓存记录。', cases: [] }
  const failed = cases.find(item => item.state === 'failed')
  if (failed) return { state: 'failed', message: `用例「${failed.label}」失败：${failed.error ?? '未知错误'}。本次不产生缓存记录。`, cases }
  if (!cases.length) return { state: 'failed', message: '没有任何用例完成；本次不产生缓存记录。', cases: [] }

  return {
    state: 'ok',
    message: '体检完成：以上指标只作参考，不代表模型优劣或平台规则。',
    cases,
    ...(input.target ? { record: buildRecord(input.target, cases, now()) } : {}),
  }
}

// ============ 缓存（与 capabilityProfile 同源隔离：端点 + 模型 + 指纹） ============

export function isSmokeRecordFresh(record: SmokeCacheRecord | null | undefined, now = Date.now()): boolean {
  return !!record && Number.isFinite(record.expiresAt) && record.expiresAt > now && !!record.key
}

export async function loadSmokeRecord(
  target: SmokeTarget,
  store: StoreOps = ops,
  now = Date.now(),
): Promise<SmokeCacheRecord | null> {
  const key = capabilityKeyOf({ endpoint: target.endpoint, modelId: target.modelId, configFingerprint: target.configFingerprint ?? '' })
  try {
    const row = await store.get<{ key: string; value?: SmokeCacheRecord }>('meta', `${SMOKE_META_PREFIX}${key}`)
    return isSmokeRecordFresh(row?.value, now) ? row?.value ?? null : null
  } catch {
    return null
  }
}

/** 仅 `state === 'ok'` 的结果可调用；取消 / 超时 / 失败不应到达这里。 */
export async function persistSmokeRecord(record: SmokeCacheRecord, store: StoreOps = ops): Promise<void> {
  await store.put('meta', { key: `${SMOKE_META_PREFIX}${record.key}`, value: record }).catch(() => {})
}

export async function clearSmokeRecords(store: StoreOps = ops): Promise<number> {
  try {
    const rows = await store.getAll<{ key: string }>('meta')
    const keys = rows.filter(row => typeof row?.key === 'string' && row.key.startsWith(SMOKE_META_PREFIX)).map(row => row.key)
    for (const key of keys) await store.del('meta', key)
    return keys.length
  } catch {
    return 0
  }
}
