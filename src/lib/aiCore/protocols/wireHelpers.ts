/**
 * 官方协议 driver（Anthropic / Gemini / Responses）共用的请求与 SSE 读取主干。
 * 独立于 `shared.ts`，避免与 `transport.ts` 形成循环依赖（`transport → shared`）。
 */
import {
  AICancelled, AIHttpError, describeApiError, isAbortError, isCancelled, isStreamStalled,
  readSSE, secs, STREAM_IDLE_TIMEOUT_MS, type AIStreamStalledError, type SseLineParser, type StreamReport,
} from '@/lib/aiCore/transport'
import { markSamplingRejected } from '@/lib/aiCore/samplingGuard'
import { fetchWithWireDegrade, type WireFlags } from '@/lib/aiCore/protocols/shared'

/**
 * 请求执行 + 400 可选参数降级 + 采样拒收记忆 + HTTP 错误映射。
 * 保留各协议自定义的文案（label / connectError / authError），收敛重复主干。
 */
export async function executeWireFetch(
  doFetch: (flags: WireFlags, streaming: boolean) => Promise<Response>,
  startFlags: WireFlags,
  opts: {
    streaming: boolean
    singleAttempt?: boolean
    timeoutMs: number
    label: string
    connectError: string
    authError: (status: number) => string
    samplingAllowed: boolean
    providerId: string
    model: string
  },
): Promise<{ res: Response; flags: WireFlags; attempts: number }> {
  let out: { res: Response; flags: WireFlags; attempts: number; lastErrorText: string }
  try {
    out = await fetchWithWireDegrade(doFetch, startFlags, {
      streaming: opts.streaming,
      singleAttempt: opts.singleAttempt,
    })
    // 因"温度被拒"而撤掉采样 ⇒ 记住，本会话后续调用不再白发一次
    if (opts.samplingAllowed && out.flags.sampling === false) {
      markSamplingRejected(opts.providerId, opts.model)
    }
  } catch (e) {
    if (isCancelled(e)) throw e
    if (isAbortError(e)) throw new Error(`${opts.label} 响应超时（超过 ${secs(opts.timeoutMs)} 秒）：请检查网络与接口地址。`)
    throw new Error(opts.connectError)
  }
  if (!out.res.ok) {
    const txt = out.lastErrorText || await out.res.text().catch(() => '')
    if (out.res.status === 401 || out.res.status === 403) {
      throw new AIHttpError(out.res.status, opts.authError(out.res.status))
    }
    throw new AIHttpError(out.res.status, describeApiError(out.res.status, txt))
  }
  return { res: out.res, flags: out.flags, attempts: out.attempts }
}

/** SSE 读取与异常翻译（取消 / 停滞保留 partialText / 超时 / 服务端 errorMessage）。 */
export async function readWireSSE(
  res: Response,
  onJson: (obj: unknown) => void,
  opts: {
    label: string
    timeoutMs: number
    idleTimeoutMs?: number
    signal?: AbortSignal
    parseLine: SseLineParser
    onFirstByte: () => void
    getPartialText: () => string
  },
): Promise<StreamReport> {
  let report: StreamReport = { sawDone: false, chunks: 0 }
  try {
    report = await readSSE(res, onJson, opts.onFirstByte, {
      idleTimeoutMs: opts.idleTimeoutMs ?? STREAM_IDLE_TIMEOUT_MS,
      signal: opts.signal,
      parseLine: opts.parseLine,
    })
  } catch (e) {
    if (opts.signal?.aborted) throw new AICancelled()
    if (isStreamStalled(e)) { (e as AIStreamStalledError).partialText = opts.getPartialText(); throw e }
    if (isAbortError(e)) throw new Error(`${opts.label} 响应超时（超过 ${secs(opts.timeoutMs)} 秒）：请检查网络与接口地址。`)
    throw e
  }
  if (report.errorMessage) throw new Error(`${opts.label} 在生成过程中报错：${report.errorMessage}`)
  return report
}
