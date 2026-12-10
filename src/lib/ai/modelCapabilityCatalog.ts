/**
 * 模型能力词典（3.8.0 · M1-B）。
 *
 * 【它解决什么】上下文窗口 / 结构格式 / 固定采样这几件事，过去散在 `modelCapacity`（只认窗口）
 *   与 `detectCapabilities`（只给家族级推断）里，新增型号要改两处。这里收成一张**事实词典**：
 *   一条型号一条事实，供设置页显示与「按建议填写」按钮使用。
 *
 * 【优先级】（规划 §M1-B）
 *   作者手动覆盖 ＞ 同端点同模型未过期的主动实测 ＞ 本词典 ＞ 家族推断 ＞ 保守默认。
 *
 * 🔴 词典事实只是**建议**，不是凭据：
 *    · `structuredOutput` 不会因为命中词典就自动下发 —— 必须作者点「按内置词典填写」或自己选，
 *      那一步才算 `user-config`（`capabilitiesOf` 的既有闸不变）；
 *    · 命中 `disableSampling` 同理，需作者确认后才写进 provider。
 *    · 与实测冲突时以实测为准（`capabilityProfile` 的 30 天记录）。
 */
import { detectCapabilities } from '@/lib/ai/modelCapabilities'
import { MIN_SANE_WINDOW, FALLBACK_WINDOW } from '@/lib/ai/modelCapacity'
import type { CapabilityTestRecord } from '@/lib/ai/capabilityProfile'

/** 词典版本：改动事实表时递增，让旧实测缓存（指纹含能力版本）自然失效 */
export const CATALOG_VERSION = '2026-12-09.1'

export interface CatalogFacts {
  contextWindow?: number
  maxOutput?: number
  /** 端点是否接受结构格式字段（建议值；采用与否由作者确认） */
  structuredOutput?: 'json-object' | 'json-schema'
  /** 固定采样：推理型模型传温度就 400 */
  disableSampling?: boolean
  reasoningWithStructure?: boolean
  note?: string
}

interface CatalogEntry {
  /** 小写匹配串：精确名，或以 `prefix*` 表示前缀匹配 */
  match: string
  label: string
  facts: CatalogFacts
}

/**
 * 事实表（按「先具体、后泛化」排列；前缀条目用 `*` 结尾）。
 * 🔴 数值口径：1K = 1024 tokens；只填官方明确公布且稳定的值，拿不准就不写。
 */
const ENTRIES: readonly CatalogEntry[] = [
  // ---- 推理 / 固定采样型 ----
  { match: 'deepseek-r1', label: 'DeepSeek R1', facts: { contextWindow: 65536, maxOutput: 32768, structuredOutput: 'json-object', disableSampling: true, note: '推理模型：采样参数被锁死，传温度会 400。' } },
  { match: 'deepseek-reasoner', label: 'DeepSeek Reasoner', facts: { contextWindow: 65536, maxOutput: 32768, structuredOutput: 'json-object', disableSampling: true, note: '推理模型：采样参数被锁死，传温度会 400。' } },
  { match: 'o1*', label: 'OpenAI o1', facts: { contextWindow: 200000, maxOutput: 32768, structuredOutput: 'json-object', disableSampling: true, note: '推理模型：温度 / top_p 固定，传了会报错。' } },
  { match: 'o3*', label: 'OpenAI o3', facts: { contextWindow: 200000, maxOutput: 32768, structuredOutput: 'json-object', disableSampling: true, note: '推理模型：温度 / top_p 固定，传了会报错。' } },
  { match: 'o4*', label: 'OpenAI o4', facts: { contextWindow: 200000, maxOutput: 32768, structuredOutput: 'json-object', disableSampling: true, note: '推理模型：温度 / top_p 固定，传了会报错。' } },
  { match: 'gpt-5*', label: 'GPT-5', facts: { contextWindow: 200000, maxOutput: 32768, structuredOutput: 'json-schema', disableSampling: true, note: '推理模型：采样参数固定，结构输出走 schema。' } },
  { match: 'kimi-k2*', label: 'Kimi K2', facts: { contextWindow: 131072, maxOutput: 16384, structuredOutput: 'json-object', disableSampling: true, note: '固定采样：只接受默认温度。' } },
  { match: 'kimi-k3*', label: 'Kimi K3', facts: { contextWindow: 131072, maxOutput: 16384, structuredOutput: 'json-object', disableSampling: true, note: '固定采样：只接受默认温度。' } },
  // ---- 通用云端 ----
  { match: 'claude-sonnet-4*', label: 'Claude Sonnet 4', facts: { contextWindow: 200000, maxOutput: 16384, structuredOutput: 'json-schema' } },
  { match: 'claude-opus-4*', label: 'Claude Opus 4', facts: { contextWindow: 200000, maxOutput: 16384, structuredOutput: 'json-schema' } },
  { match: 'claude-3-7*', label: 'Claude 3.7', facts: { contextWindow: 200000, maxOutput: 8192, structuredOutput: 'json-schema' } },
  { match: 'claude-3-5*', label: 'Claude 3.5', facts: { contextWindow: 200000, maxOutput: 8192, structuredOutput: 'json-schema' } },
  { match: 'gemini-2.5-pro*', label: 'Gemini 2.5 Pro', facts: { contextWindow: 1048576, maxOutput: 65536, structuredOutput: 'json-schema' } },
  { match: 'gemini-2.5-flash*', label: 'Gemini 2.5 Flash', facts: { contextWindow: 1048576, maxOutput: 65536, structuredOutput: 'json-schema' } },
  { match: 'gpt-4o', label: 'GPT-4o', facts: { contextWindow: 128000, maxOutput: 16384, structuredOutput: 'json-schema' } },
  { match: 'gpt-4.1*', label: 'GPT-4.1', facts: { contextWindow: 1048576, maxOutput: 32768, structuredOutput: 'json-schema' } },
  { match: 'glm-4.5*', label: 'GLM-4.5', facts: { contextWindow: 131072, maxOutput: 16384, structuredOutput: 'json-object' } },
  { match: 'glm-4.6*', label: 'GLM-4.6', facts: { contextWindow: 131072, maxOutput: 16384, structuredOutput: 'json-object' } },
  { match: 'glm-4.7*', label: 'GLM-4.7', facts: { contextWindow: 131072, maxOutput: 16384, structuredOutput: 'json-object' } },
  { match: 'glm-z1*', label: 'GLM-Z1', facts: { contextWindow: 131072, maxOutput: 32768, structuredOutput: 'json-object', note: '推理型变体：以服务商文档的采样限制为准。' } },
  // 3.9.0：补近期公开口径；前缀条目必须排在泛化条目之前（先具体、后泛化）。
  { match: 'qwen3.5*', label: 'Qwen3.5', facts: { contextWindow: 131072, maxOutput: 16384, structuredOutput: 'json-object', note: '混合思考变体：云端通道会自动关闭思考以保证正文可用。' } },
  { match: 'qwen3*', label: 'Qwen3', facts: { contextWindow: 32768, maxOutput: 8192, structuredOutput: 'json-object' } },
  { match: 'qwen2.5*', label: 'Qwen2.5', facts: { contextWindow: 32768, maxOutput: 8192, structuredOutput: 'json-object' } },
  { match: 'gemma-3*', label: 'Gemma 3', facts: { contextWindow: 131072, maxOutput: 8192, structuredOutput: 'json-object' } },
  { match: 'gemma-4*', label: 'Gemma 4', facts: { contextWindow: 131072, maxOutput: 8192, structuredOutput: 'json-object', note: '按公开口径填写；不同托管商的上下文 / 输出上限可能不同。' } },
  { match: 'deepseek-v3*', label: 'DeepSeek V3', facts: { contextWindow: 65536, maxOutput: 8192, structuredOutput: 'json-object' } },
  { match: 'llama3.1*', label: 'Llama 3.1', facts: { contextWindow: 131072, maxOutput: 4096, structuredOutput: 'json-object' } },
  { match: 'llama3*', label: 'Llama 3', facts: { contextWindow: 8192, maxOutput: 2048, structuredOutput: 'json-object' } },
  { match: 'mistral*', label: 'Mistral', facts: { contextWindow: 32768, maxOutput: 4096, structuredOutput: 'json-object' } },
  { match: 'deepseek-chat', label: 'DeepSeek Chat', facts: { contextWindow: 65536, maxOutput: 8192, structuredOutput: 'json-object' } },
]

function normalizeModelId(modelId: string): string {
  return String(modelId ?? '').trim().toLowerCase()
    // 中转站常见前缀 `openai/`、`accounts/xx/models/` —— 只用于匹配，不改变原值
    .replace(/^.*\//, '')
}

/** 命中词典（先精确、再按条目顺序前缀匹配）；未命中返回 null */
export function lookupCatalog(modelId: string): { label: string; facts: CatalogFacts } | null {
  const id = normalizeModelId(modelId)
  if (!id) return null
  for (const e of ENTRIES) {
    if (!e.match.endsWith('*') && id === e.match) return { label: e.label, facts: e.facts }
  }
  for (const e of ENTRIES) {
    if (e.match.endsWith('*') && id.startsWith(e.match.slice(0, -1))) return { label: e.label, facts: e.facts }
  }
  return null
}

export type CatalogSource = 'manual' | 'tested' | 'catalog' | 'builtin' | 'default'

export interface ResolvedFacts {
  source: CatalogSource
  sourceLabel: string
  /** 建议 / 生效的上下文窗口 */
  contextWindow: number
  maxOutput?: number
  structuredOutput?: 'json-object' | 'json-schema'
  disableSampling?: boolean
  reasoningWithStructure?: boolean
  /** 词典条目名（命中时） */
  catalogLabel?: string
  note: string
}

/**
 * 按优先级汇总「当前该按什么事实看这个模型」。
 * 🔴 只作展示与「按建议填写」的依据；不会自动改变请求形态（见文件头）。
 */
export function resolveModelFacts(
  modelId: string,
  opts: {
    /** 作者手动覆盖（provider 上的字段） */
    override?: { contextWindow?: number; structuredOutput?: 'json-object' | 'json-schema'; disableSampling?: boolean; reasoningWithStructure?: boolean }
    /** 同端点同模型的实测记录（未过期） */
    tested?: Pick<CapabilityTestRecord, 'jsonObject'> | null
  } = {},
): ResolvedFacts {
  const builtin = detectCapabilities(modelId)
  const catalog = lookupCatalog(modelId)
  const ov = opts.override ?? {}
  const hasManual = ov.contextWindow != null || ov.structuredOutput != null || ov.disableSampling != null
  if (hasManual) {
    return {
      source: 'manual',
      sourceLabel: '作者在模型配置里明确填写',
      contextWindow: ov.contextWindow ?? catalog?.facts.contextWindow ?? builtin.maxContext ?? FALLBACK_WINDOW,
      ...(catalog?.facts.maxOutput !== undefined ? { maxOutput: catalog.facts.maxOutput } : { maxOutput: builtin.maxOutput }),
      ...(ov.structuredOutput ? { structuredOutput: ov.structuredOutput } : {}),
      ...(ov.disableSampling !== undefined ? { disableSampling: ov.disableSampling } : {}),
      ...(ov.reasoningWithStructure !== undefined ? { reasoningWithStructure: ov.reasoningWithStructure } : {}),
      ...(catalog ? { catalogLabel: catalog.label } : {}),
      note: '以模型配置里填写的为准。',
    }
  }
  if (opts.tested) {
    return {
      source: 'tested',
      sourceLabel: '作者主动实测（本机记录，30 天内有效）',
      contextWindow: catalog?.facts.contextWindow ?? builtin.maxContext ?? FALLBACK_WINDOW,
      ...(builtin.maxOutput ? { maxOutput: builtin.maxOutput } : {}),
      note: opts.tested.jsonObject
        ? '实测确认端点可用且能解析 JSON 对象；结构格式与固定采样仍按词典 / 手动配置。'
        : '实测只留下「端点可用」记录；结构格式与固定采样仍按词典 / 手动配置。',
    }
  }
  if (catalog) {
    const cw = catalog.facts.contextWindow
    return {
      source: 'catalog',
      sourceLabel: `内置词典 · ${catalog.label}`,
      contextWindow: cw != null && cw >= MIN_SANE_WINDOW ? cw : FALLBACK_WINDOW,
      ...(catalog.facts.maxOutput !== undefined ? { maxOutput: catalog.facts.maxOutput } : {}),
      ...(catalog.facts.structuredOutput ? { structuredOutput: catalog.facts.structuredOutput } : {}),
      ...(catalog.facts.disableSampling ? { disableSampling: true } : {}),
      ...(catalog.facts.reasoningWithStructure ? { reasoningWithStructure: true } : {}),
      catalogLabel: catalog.label,
      note: catalog.facts.note ?? '词典只作建议：点「按内置词典填写」后才会写进模型配置。',
    }
  }
  return {
    source: 'default',
    sourceLabel: '保守默认（未命中词典）',
    contextWindow: builtin.maxContext || FALLBACK_WINDOW,
    ...(builtin.maxOutput ? { maxOutput: builtin.maxOutput } : {}),
    note: '未命中词典：按保守值显示；建议按服务商文档手填上下文窗口。',
  }
}

