/**
 * AI 对话层：统一入口 chat()、输出协议解析、请求预算、用量上报与连通性测试。
 * 具体线协议已下沉至 aiCore/protocols/；新增协议只需加 driver 并注册。
 */

import { reportUsage, type ChatUsage } from '@/lib/aiCore/usage'
import {
  CHAT_TIMEOUT_MS, TEST_TIMEOUT_MS, DEFAULT_TEMPERATURE, precheck,
  injectUserSystemPrompt, protocolOf,
  type AIProvider, type ChatMessage,
} from '@/lib/aiCore/core'
import { driverFor } from '@/lib/aiCore/protocols'
import { type DriverCallOpts, type DriverResult } from '@/lib/aiCore/protocols/contract'
import { samplingOptionsOf } from '@/lib/ai/modelSampling'
import { AICancelled, AIRefusalError } from '@/lib/aiCore/transport'
// 3.8.0 · M1：用途标记 + 备用链故障转移（不切换 401/403/400，详见 roleFailover 头注释）
import { taskRoleOf } from '@/lib/aiCore/roleTag'
import { resolveProviderChainFor } from '@/lib/ai/aiRouting'
import {
  classifyFailover, coolingReasonOf, FAILOVER_REASON_LABEL, isProviderCoolingDown, markProviderCooldown,
} from '@/lib/aiCore/roleFailover'
// 3.2.0 · WQ6：请求生命周期（本轮只做**旁路记录**，不接管超时语义）
import { createLifecycle, transitionLifecycle } from '@/lib/ai/streaming'
// 3.2.0 · WQ5：输出结构与推理需求分开解析（唯一口径）
import { resolveOutputProtocol, type OutputKind, type ReasoningNeed } from '@/lib/ai/outputProtocol'
import { capabilitiesOf } from '@/lib/ai/modelCapabilities'
import { capabilityConfigFingerprint } from '@/lib/ai/capabilityProfile'
import type { CallRequestContext } from '@/lib/ai/callTracking'
import { uid } from '@/lib/app/id'
// 3.4.3：API 与 Agent 互斥 —— 模型请求统一申请 API 模式租约
import { withApiModeLease } from '@/lib/agentHost/modeBridge'
// 3.2.0 · WQ4：请求预算（按**实际模型窗口**核对完整请求，放不下就明确申报）
import { planRequestBudget, AIContextOverflowError } from '@/lib/ai/requestBudget'
import { effectiveWindowOf, lookupWindow, MIN_SANE_WINDOW } from '@/lib/ai/modelCapacity'
// 3.4.2：旧的公共符号仍从本文件再导出，保持既有 import 契约不变
export { OPENAI_SAFE_SAMPLING, MAX_REQUESTS_PER_CALL, shouldDegradeOn400 } from '@/lib/aiCore/protocols/shared'

export interface ChatOptions {
  /** 禁用兼容性降级重发，适用于不能自动重复调用的任务。 */
  disableCompatibilityRetry?: boolean
  /** 超时毫秒，默认 CHAT_TIMEOUT_MS */
  timeoutMs?: number
  /** 标记结构化 JSON 任务：未显式传 temperature 时自动采用 JSON_TASK_TEMPERATURE（0.3）。 */
  json?: boolean
  /**
   * 输出结构声明（3.2.0 · WQ5）：`text` / `json-object` / `json-schema`。
   * 🔴 与 `reasoning` **分开**声明 —— 「要 JSON」不等于「不许思考」。
   *    不传则按旧口径（`json:true` ⇒ JSON 对象 + 关推理），行为与 3.1.x 逐字一致。
   */
  output?: OutputKind
  /**
   * 推理需求（3.2.0 · WQ5）：`default`（按模型默认）/ `off` / `required`。
   * 声明为 `required` 但端点未确认能「推理＋结构」共存时会**降级为 off 并记一条限制**，
   * 不会静默地既开推理又输出坏 JSON。
   */
  reasoning?: ReasoningNeed
  /**
   * `output: 'json-schema'` 时要下发的 schema（3.2.0 · WQ5）。
   * 🔴 只有端点已确认支持、且本次确实传了 schema 才会真正下发；
   *    缺 schema 时协议层降级为 JSON 对象并留下限制说明，不假装下发了细约束。
   */
  schema?: Record<string, unknown>
  /**
   * 采样温度，默认按 DEFAULT_TEMPERATURE（0.85，偏创意）；
   * 若同时传了 json:true 且未显式给 temperature，则默认改用 JSON_TASK_TEMPERATURE（0.3）。
   * 结构化任务建议只传 json:true，不要各自硬填温度。
   */
  temperature?: number
  /** 额外采样参数（原生键名、数字值）；openaiChat 仅转发白名单键，其余丢弃。 */
  extraOptions?: Record<string, number>
  /**
   * 是否关闭思维链：false 仅用于连通性测试、AI 伴写、酒馆角色扮演与云端 Qwen3 自动关思考；
   * 正文生成与设定补全保持默认 undefined，避免推理质量下降。
   */
  think?: boolean
  /** 外部取消信号（对话面板的「停止」按钮） */
  signal?: AbortSignal
  /** 流式输出回调：提供时开启 SSE 流式，逐块收到模型输出（已剥离思考块）。不提供则走普通一次性返回。 */
  onToken?: (delta: string) => void
  /** 跳过作者自定义系统提示词注入（默认 false = 注入；酒馆在 resolveTavernProvider 独立剥离）。 */
  skipUserSystem?: boolean
  /**
   * 任务意图（3.2.0 · WQ4）：只用于预算/诊断归因，不影响发送内容。
   * 例：`chapter-continue` / `chapter-review` / `setting-extract`。
   */
  intent?: string
  /** 任务声明的输出上限（token）；缺省用全局 `REPLY_RESERVE_TOKENS` */
  outputTokens?: number
  /**
   * 允许超预算发送（**逃生口，默认关闭**）。
   *
   * 🔴 为什么默认要拦：本地 Ollama / 多数兼容端点超窗口时是**静默截断**——
   *    作者以为"资料全给了"，模型其实只看到前半段，输出看着挺像样。
   *    明确报错比这种假完整好。仅在"确认截断可接受"的兼容路径上显式打开，
   *    每一处打开都该在注释里写清为什么。
   */
  allowOverflow?: boolean
  /**
   * 流式空闲超时（毫秒，3.2.0 · WQ6）。缺省 `STREAM_IDLE_TIMEOUT_MS`（120 秒）。
   * 🔴 这是「多久没有**新内容**就判停滞」，不是总时长 —— 长篇连续输出不该被一刀切。
   */
  idleTimeoutMs?: number
  /**
   * 请求上下文（3.2.0 · WQ7）：显式说明「这次调用属于哪个项目 / 哪个任务 / 哪一步」。
   *
   * 🔴 账本按 `request.taskId` 精确归属。不传也能跑，但含义是「调用方没声明归属」：
   *    只有一个任务在跑时走兼容归属；多任务并行时会被如实判为**未归属**，
   *    绝不会塞给最近创建的那个任务（那正是旧全局单归属的错法）。
   *    独立调用（编辑器伴写 / 酒馆）应显式传 `scope: 'independent'`。
   */
  request?: CallRequestContext

}

/** 内部调用参数：统一成对象，避免位置参数越加越乱 */
type CallOpts = DriverCallOpts
type ChatRaw = DriverResult

/** 内部统一分发：按线协议取 driver；未接入的协议明确报错，绝不静默退回 OpenAI 兼容 */
async function chatRaw(config: AIProvider, messages: ChatMessage[], o: CallOpts): Promise<ChatRaw> {
  const protocol = protocolOf(config)
  const driver = driverFor(protocol)
  if (!driver) {
    throw new Error(`暂不支持该线协议（${protocol}）：请到「模型设置 → 模型配置」改选已支持的协议，或升级到包含该协议的新版本。`)
  }
  // 🔴 3.4.3 互斥：整段 driver 调用（含流式响应体）持有 API 租约；
  //    Agent 模式下这里直接拒绝，不会发出任何模型请求。
  return withApiModeLease(() => driver.chat(config, messages, o))
}

/**
 * 统一对话入口：按 provider 的线协议分发。
 *
 * 3.8.0 · M1：解析结果带「用途」标记时（`resolveProviderFor` 产物），
 * 按该用途的备用链做故障转移；未标记的调用行为与改造前逐字一致。
 */
export async function chat(config: AIProvider, messages: ChatMessage[], opts: ChatOptions = {}): Promise<string> {
  const role = taskRoleOf(config)
  if (!role) return chatOnce(config, messages, opts)
  const chain = await resolveProviderChainFor(role).catch(() => [] as AIProvider[])
  const ordered = chain.length ? chain : [config]
  if (!ordered.some(p => p.id === config.id)) ordered.unshift(config)
  return chatWithFailover(ordered, messages, opts)
}

interface FallbackMeta {
  /** 从哪个模型切过来（模型名，供账本 / 统计展示） */
  from: string
  /** 切换原因（人话） */
  reason: string
}

/**
 * 沿调用链逐个尝试。
 * 🔴 只在「还没吐过任何内容」时切换 —— 已输出后再换模型会把两段不同文字拼在一起。
 * 🔴 冷却中的配置排在后面时先跳过；全都冷却时照顺序真实试一次（不把功能锁死）。
 */
async function chatWithFailover(chain: AIProvider[], messages: ChatMessage[], opts: ChatOptions): Promise<string> {
  const anyWarm = chain.some(p => !isProviderCoolingDown(p))
  let lastErr: unknown = null
  let fallback: FallbackMeta | null = null
  for (let i = 0; i < chain.length; i++) {
    const provider = chain[i]
    if (anyWarm && isProviderCoolingDown(provider) && i < chain.length - 1) {
      const why = coolingReasonOf(provider)
      fallback ??= { from: provider.model || provider.id, reason: `冷却中（${why ? FAILOVER_REASON_LABEL[why] : '最近一次失败'}）` }
      continue
    }
    let emitted = false
    const onToken = opts.onToken
      ? (delta: string) => { emitted = true; opts.onToken!(delta) }
      : undefined
    try {
      return await chatOnce(provider, messages, onToken ? { ...opts, onToken } : opts, fallback ?? undefined)
    } catch (e) {
      lastErr = e
      if (emitted) throw e
      const reason = classifyFailover(e)
      if (!reason) throw e
      markProviderCooldown(provider, reason)
      fallback = { from: provider.model || provider.id, reason: FAILOVER_REASON_LABEL[reason] }
    }
  }
  throw lastErr ?? new Error('所有模型都在冷却或不可用，请稍后重试。')
}

async function chatOnce(
  config: AIProvider, messages: ChatMessage[], opts: ChatOptions = {}, fallback?: FallbackMeta,
): Promise<string> {
  // 输出结构与推理需求统一由 resolveOutputProtocol 解析；旧 json:true 仍关推理且不下发 wireFormat
  const protocol = resolveOutputProtocol({
    ...(opts.output ? { output: opts.output } : {}),
    ...(opts.reasoning ? { reasoning: opts.reasoning } : {}),
    ...(opts.schema ? { schema: opts.schema } : {}),
    ...(opts.json ? { json: true } : {}),
    ...(opts.think !== undefined ? { think: opts.think } : {}),
    ...(opts.temperature !== undefined ? { temperature: opts.temperature } : {}),
    ...(config.temperature !== undefined ? { providerTemperature: config.temperature } : {}),
    caps: capabilitiesOf(config.model, config, config.baseUrl, capabilityConfigFingerprint(config)),
  })
  const think = protocol.think
  // 🔴 旧口径 `json:true` 即便端点已确认支持结构格式也**不下发** ——
  //    「给新链路加格式」与「保持老调用点逐字节不变」是两件事，不能顺手改前者。
  const wireFormat = protocol.legacyJson ? 'none' : protocol.wireFormat
  // 温度在此处统一解析（唯一真源）：显式 temperature 优先；否则按是否 JSON 任务取默认值。
  // 下游 driver 只管用 o.temperature，不再各自做缺省判断。
  const temperature = protocol.temperature
  // 🔴 兜底注入「作者自定义系统提示词」（2026-10-06）：这里是全项目**唯一**能让「所有 AI 功能
  //    都接上」这句话成立的位置。已显式调过 `composeSystemPrompt` 的链路内容里带标记，
  //    这里会跳过 —— 不会拼两遍，也不会改变既有行为。
  const msgs = opts.skipUserSystem ? messages : injectUserSystemPrompt(messages, config)
  // 3.0 · W1-4：上报本次调用用量（无订阅者时零开销）。
  // 🔴 失败 / 被拒**也记一笔** —— §14 说「拒答也记一笔，便于复盘哪段内容老被拒」；
  //    统计是旁路，绝不打断调用（reportUsage 内部已吞异常）。
  // 3.2.0 · WQ4：**发送前核对完整请求**（方案 §16.5 的固定顺序最后一步）。
  // 窗口取"实际 provider"的值（手填 > 模型识别 > 保守兜底），不用全局最近一次结果。
  const budget = planRequestBudget({
    window: effectiveWindowOf(config),
    windowSource: config.contextWindow != null && config.contextWindow >= MIN_SANE_WINDOW
      ? 'user'
      : (lookupWindow(config.model) ? 'preset' : 'fallback'),
    systemPrompt: msgs.filter(m => m.role === 'system').map(m => m.content).join('\n'),
    body: msgs.filter(m => m.role !== 'system').map(m => m.content).join('\n'),
    ...(opts.outputTokens != null ? { outputTokens: opts.outputTokens } : {}),
  })
  // 🔴 硬上限 = 输入 + 输出预留 + 安全余量 ≤ 窗口。超过它是一定会被截断的，
  //    连"资料额度 0.5"都算不上 —— 此时**必须**报错，不能发出去赌端点仁慈。
  const hardLimit = budget.windowTokens - budget.outputReserveTokens - budget.safetyMarginTokens
  if (!opts.allowOverflow && budget.estimates.input.tokens > hardLimit) {
    throw new AIContextOverflowError(budget)
  }

  const t0 = Date.now()
  // 3.2.0 · WQ7：每次调用一个 callId（调用方没给就现生成）——
  // 🔴 有了它，账本里同一次调用在「用量 / 上下文 / 错误」三处能对上号；
  //    没有它，并行时只能靠时间戳猜，复盘等于没有。
  const request: CallRequestContext = { ...opts.request, callId: opts.request?.callId ?? uid() }
  // 3.2.0 · WQ6（旁路第一步）：建生命周期，只**记录**首字/结局与耗时，暂不参与超时判定。
  // 🔴 为什么先旁路：现有超时是 `fetchWithTimeout` + `readSSE` 的组合，语义经过多轮实测校准；
  //    一次性换成生命周期驱动，风险是把"慢模型被一刀切"这类老问题请回来。
  //    先记录一轮（拿到真实首字分布），下一轮再让它接管。
  let lifecycle = transitionLifecycle(createLifecycle(`${config.model}@${t0}`), 'connecting')
  const wrappedOnToken = opts.onToken
    ? (delta: string) => {
      if (lifecycle.firstByteAt === undefined) {
        lifecycle = transitionLifecycle(lifecycle, 'first-byte', { firstByteAt: Date.now() })
      }
      opts.onToken!(delta)
    }
    : undefined
  const wireProtocol = protocolOf(config)
  // 🔴 未接入的协议在**发送前**就明确报错，绝不静默退回 OpenAI 兼容
  const driver = driverFor(wireProtocol)
  if (!driver) {
    throw new Error(`暂不支持该线协议（${wireProtocol}）：请到「模型设置 → 模型配置」改选已支持的协议，或升级到包含该协议的新版本。`)
  }
  // 3.4.2：按 driver 能力决定实际下发到哪一档（Anthropic 只支持 json-schema）
  const canWire = driver.structuredWire === true
    || (driver.structuredWire === 'json-schema' && wireFormat === 'json-schema')
  const effectiveWireFormat = canWire ? wireFormat : 'none'
  const limitations = effectiveWireFormat === wireFormat
    ? protocol.limitations
    : [...protocol.limitations, '该线协议本版未接入结构化输出字段：本次只靠提示词约束。']
  const usageSource: ChatUsage['source'] = wireProtocol === 'ollama'
    ? 'ollama'
    : wireProtocol === 'openai-chat' ? 'openai' : wireProtocol
  try {
    const raw = await chatRaw(config, msgs, {
      timeoutMs: opts.timeoutMs ?? CHAT_TIMEOUT_MS,
      think,
      signal: opts.signal,
      onToken: wrappedOnToken,
      temperature,
      // 2.9.2：显式传入优先；否则用「模型配置 → 文本生成微调」里填的那组参数。
      // 🔴 不填时 `samplingOptionsOf` 返回 undefined ⇒ 请求体与改动前逐字节一致。
      // 🔴 `json: true` 的结构化任务**不下发**这组参数 —— 温度已被强制成低温（见 ai.ts 的
      //    JSON_TASK_TEMPERATURE）以保解析稳定，惩罚项若照发，作者为「文风」调的参数就会
      //    作用到抽取 / 解析任务上，同样会劣化 JSON 稳定性。这与界面上「结构化任务不受影响」
      //    的承诺同口径（2026-10-09 审计修）。
      //    ⚠️ 只抑制**兜底来源**：显式传入的 `opts.extraOptions` 一律照发 ——
      //       酒馆走的就是显式那一路，它有自己的参数面板，不该被这里改动。
      extraOptions: opts.extraOptions ?? (protocol.output !== 'text' ? undefined : samplingOptionsOf(config)),
      ...(effectiveWireFormat !== 'none' ? { wireFormat: effectiveWireFormat } : {}),
      ...(effectiveWireFormat === 'json-schema' && opts.schema ? { jsonSchema: opts.schema } : {}),
      ...(opts.idleTimeoutMs !== undefined ? { idleTimeoutMs: opts.idleTimeoutMs } : {}),
      ...(opts.outputTokens !== undefined ? { outputTokens: opts.outputTokens } : {}),
      ...(opts.disableCompatibilityRetry ? { disableCompatibilityRetry: true } : {}),
    })
    lifecycle = transitionLifecycle(lifecycle, 'completed')
    const out = raw.content
    // 3.2.0 · WQ7：**真实用量优先**；只有拿不到时才退回估算，并打上 `tokensEstimated`
    // （统计页据此区分"厂商报的数"与"我们估的数"，避免把估算当成账单依据）。
    const real = raw.usage
    const hasRealPrompt = real?.promptTokens !== undefined
    reportUsage({
      model: config.model, ms: Date.now() - t0, source: usageSource, at: Date.now(),
      // 按协议驱动的能力声明记录额度口径
      quota: driver.capabilities.quota,
      request,
      protocol: {
        output: protocol.output,
        reasoning: protocol.reasoning,
        ...(effectiveWireFormat !== 'none' ? { wireFormat: effectiveWireFormat } : {}),
        ...(limitations.length ? { limitations } : {}),
      },
      promptTokens: hasRealPrompt ? real!.promptTokens : budget.estimates.input.tokens,
      ...(real?.completionTokens !== undefined ? { completionTokens: real.completionTokens } : {}),
      ...(real?.finishReason ? { finishReason: real.finishReason } : {}),
      ...(real?.attempts !== undefined ? { attempts: real.attempts } : {}),
      ...(hasRealPrompt && real?.completionTokens !== undefined ? {} : { tokensEstimated: true }),
      // 流式才有首字；非流式整段一次到，首字耗时没有独立意义（不写 0 冒充）。
      ...(lifecycle.firstByteAt !== undefined ? { firstByteMs: lifecycle.firstByteAt - lifecycle.startedAt } : {}),
      ...(fallback ? { fallback } : {}),
    })
    return out
  } catch (e) {
    lifecycle = transitionLifecycle(
      lifecycle,
      e instanceof AICancelled ? 'cancelled' : 'failed',
      { error: e instanceof Error ? e.message : String(e) },
    )
    // 3.0 · W1-4：被内容政策拒绝的调用也记一笔，并标 finishReason ——
    // 统计页据此显示「被拒 N 次」，方便复盘哪段内容老被拒（§14）
    reportUsage({
      model: config.model, ms: Date.now() - t0, source: usageSource, at: Date.now(),
      quota: driver.capabilities.quota,
      // 🔴 失败调用也带同一份 request：同一次逻辑调用的「失败」与「成功」用同一个 taskId
      //    串得起来 —— 只记成功那一次，会让「试了三次才通」看起来像一次就通。
      request,
      // 🔴 统计页的失败次数 / 错误率据此计数；用户主动取消不算失败（不写 failed）。
      ...(e instanceof AICancelled ? {} : { failed: true }),
      ...(e instanceof AIRefusalError ? { finishReason: 'content_filter' } : {}),
      ...(fallback ? { fallback } : {}),
    })
    throw e
  }
}

// ---- 连通性测试 ----

export interface AITestResult {
  ok: boolean
  /** 往返总耗时（毫秒） */
  latencyMs: number
  /** 其中「模型加载进显存」的耗时（毫秒，仅本地 Ollama 有值） */
  loadMs: number
  /** 成功时模型的实际回文（已剥离思考块） */
  reply: string
  /** 失败时的中文可读原因 */
  error: string
}

/**
 * 真实发一次最小对话，验证「配置能否正常拉起该模型并交互」。
 * 不抛异常——统一返回结构化结果，便于 UI 直接渲染成功 / 失败反馈。
 */
export async function testProvider(config: AIProvider): Promise<AITestResult> {
  const pre = precheck(config)
  if (pre) return { ok: false, latencyMs: 0, loadMs: 0, reply: '', error: pre }
  const t0 = Date.now()
  try {
    // 连通性测试：只要两个字，用创意温度无妨（此处不涉及结构化解析）
    const raw = await chatRaw(config, [{ role: 'user', content: '请只回复两个字：ok' }], { timeoutMs: TEST_TIMEOUT_MS, think: false, temperature: DEFAULT_TEMPERATURE })
    const text = raw.content.trim()
    const latencyMs = Date.now() - t0
    if (!text) return { ok: false, latencyMs, loadMs: raw.loadMs, reply: '', error: '模型返回了空内容，可能未正确加载，建议重试或更换模型。' }
    return { ok: true, latencyMs, loadMs: raw.loadMs, reply: text, error: '' }
  } catch (e) {
    return { ok: false, latencyMs: Date.now() - t0, loadMs: 0, reply: '', error: e instanceof Error ? e.message : String(e) }
  }
}