/**
 * AI 插图工坊 · 生成调度（4.0 · Phase E）
 *
 * 统一入口：校验当前生效后端与隐私模式 → 分派到三适配器之一；
 * 外部 AbortSignal 触发时对 ComfyUI / SD WebUI 发中断（best-effort）。
 * 不落库、不写历史：结果只回给调用方（候选 / 历史元数据由上层决定）。
 */
import {
  activeBackendOf, backendLabel, normalizeIllustrationConfig, illustrationReady, baseUrlOf,
} from '@/lib/illustration/config'
import { urlAllowedForMode } from '@/lib/illustration/net'
import { runComfy, interruptComfy } from '@/lib/illustration/backends/comfy'
import { runSdWebui, interruptSdWebui } from '@/lib/illustration/backends/sdwebui'
import { runOpenAiImages } from '@/lib/illustration/backends/openaiImages'
import type {
  BackendDeps, BackendRequest, BackendResult, IllustrationConfig,
} from '@/lib/illustration/types'

export interface GenerateInput {
  config: IllustrationConfig
  request: BackendRequest
  signal?: AbortSignal
  onProgress?: (message: string) => void
  deps?: Omit<BackendDeps, 'signal' | 'onProgress'>
}

export async function generateIllustration(input: GenerateInput): Promise<BackendResult> {
  const cfg = normalizeIllustrationConfig(input.config)
  // 预检：给作者可读原因而不是发一个注定失败的请求
  const ready = illustrationReady(cfg)
  if (!ready.ok || !ready.kind) return { ok: false, error: ready.reason || '尚未配置插图后端' }
  const kind = ready.kind
  const base = baseUrlOf(cfg, kind)
  if (!urlAllowedForMode(base, cfg.mode)) {
    return {
      ok: false,
      error: cfg.mode === 'local'
        ? `${backendLabel(kind)} 地址不在回环范围：本地模式只允许 127.0.0.1 / localhost / ::1`
        : `${backendLabel(kind)} 地址不是有效的 http(s) URL`,
    }
  }
  if (!activeBackendOf(cfg)) return { ok: false, error: '当前选择的插图后端尚未就绪' }
  if (input.signal?.aborted) return { ok: false, error: '已取消', cancelled: true }

  const deps: BackendDeps = {
    ...(input.deps ?? {}),
    mode: cfg.mode,
    ...(input.signal ? { signal: input.signal } : {}),
    ...(input.onProgress ? { onProgress: input.onProgress } : {}),
  }

  let offAbort: (() => void) | undefined
  if (input.signal) {
    const fireInterrupt = () => {
      if (kind === 'comfyui') void interruptComfy(cfg.comfy, { fetchImpl: input.deps?.fetchImpl })
      else if (kind === 'sdwebui') void interruptSdWebui(cfg.sdwebui, { fetchImpl: input.deps?.fetchImpl })
    }
    if (input.signal.aborted) fireInterrupt()
    else {
      input.signal.addEventListener('abort', fireInterrupt, { once: true })
      offAbort = () => input.signal?.removeEventListener('abort', fireInterrupt)
    }
  }
  try {
    if (kind === 'comfyui') return await runComfy(cfg.comfy, input.request, deps)
    if (kind === 'sdwebui') return await runSdWebui(cfg.sdwebui, input.request, deps)
    return await runOpenAiImages(cfg.openai, input.request, deps)
  } finally {
    offAbort?.()
  }
}
