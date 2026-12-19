/**
 * AI 插图工坊 · 会话状态（4.0 · Phase E，模块级）
 *
 * 为什么放模块级而不是组件 state：生成请求进行中切页签 / 关抽屉不能丢候选与进度；
 * 候选图只活在本会话内存（不落库），作者点「应用」才写进对应槽位。
 */
import { backendModelOf, illustrationReady } from '@/lib/illustration/config'
import { generateIllustration } from '@/lib/illustration/generate'
import { pushIllustrationHistory } from '@/lib/illustration/history'
import { slotSpec } from '@/lib/illustration/specs'
import type { IllustrationConfig, StudioCandidate, StudioSeed } from '@/lib/illustration/types'

export interface IllustrationSessionState {
  open: boolean
  seed: StudioSeed | null
  busy: boolean
  progress: string
  error: string
  candidates: StudioCandidate[]
}

let state: IllustrationSessionState = {
  open: false, seed: null, busy: false, progress: '', error: '', candidates: [],
}
const listeners = new Set<() => void>()

export function subscribeIllustrationSession(fn: () => void): () => void {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}

export function getIllustrationSession(): IllustrationSessionState {
  return state
}

function patch(p: Partial<IllustrationSessionState>): void {
  state = { ...state, ...p }
  for (const fn of [...listeners]) {
    try { fn() } catch { /* 某个订阅者异常不影响其他订阅者 */ }
  }
}

let activeAbort: AbortController | null = null
/** 单调递增会话令牌：切目标 / 新建生成时递增，阻断旧任务的进度/结果/错误回写 */
let runToken = 0

export function openIllustrationStudio(seed: StudioSeed): void {
  const same = !!state.seed && state.seed.targetKey === seed.targetKey && state.seed.slot === seed.slot
  if (!same && (state.busy || activeAbort)) {
    runToken++
    activeAbort?.abort()
    activeAbort = null
  }
  patch({
    open: true,
    seed,
    error: '',
    ...(same ? {} : { candidates: [], busy: false, progress: '' }),
  })
}

export function closeIllustrationStudio(): void {
  patch({ open: false })
}

export function dismissCandidate(id: string): void {
  patch({ candidates: state.candidates.filter(c => c.id !== id) })
}

export function cancelStudioGeneration(): void {
  activeAbort?.abort()
}

export interface StartGenerationInput {
  config: IllustrationConfig
  prompt: string
  negativePrompt: string
  seed?: number
  referenceImage?: { dataUrl: string; name?: string }
}

/** 发起一次生成（并发保护：进行中直接返回 false） */
export async function startStudioGeneration(input: StartGenerationInput): Promise<boolean> {
  if (state.busy) return false
  const seedInfo = state.seed
  if (!seedInfo) return false
  const ready = illustrationReady(input.config)
  if (!ready.ok || !ready.kind) {
    patch({ error: ready.reason || '尚未配置插图后端' })
    return false
  }
  const spec = slotSpec(seedInfo.slot)
  const ctrl = new AbortController()
  activeAbort = ctrl
  const myToken = ++runToken
  patch({ busy: true, error: '', progress: '准备请求…' })
  try {
    const res = await generateIllustration({
      config: input.config,
      request: {
        prompt: input.prompt,
        negativePrompt: input.negativePrompt,
        width: spec.genW,
        height: spec.genH,
        ...(input.seed && input.seed > 0 ? { seed: input.seed } : {}),
        ...(input.referenceImage ? { referenceImage: input.referenceImage } : {}),
      },
      signal: ctrl.signal,
      onProgress: msg => { if (myToken === runToken && state.busy) patch({ progress: msg }) },
    })
    if (myToken !== runToken) return false
    if (!res.ok) {
      patch({ busy: false, progress: '', error: res.error })
      return false
    }
    const now = Date.now()
    const backend = ready.kind
    const model = backendModelOf(input.config, backend)
    const fresh: StudioCandidate[] = res.images.map((img, i) => ({
      id: `${now.toString(36)}-${i}`,
      dataUrl: img.dataUrl, mime: img.mime, bytes: img.bytes,
      prompt: input.prompt, negativePrompt: input.negativePrompt, backend,
      ...(model ? { model } : {}),
      ...(input.seed && input.seed > 0 ? { seed: input.seed } : {}),
      at: now,
    }))
    patch({ busy: false, progress: '', candidates: [...fresh, ...state.candidates].slice(0, 8) })
    pushIllustrationHistory({
      at: now, backend, ...(model ? { model } : {}),
      ...(input.seed && input.seed > 0 ? { seed: input.seed } : {}),
      prompt: input.prompt, negativePrompt: input.negativePrompt,
      width: spec.genW, height: spec.genH, slot: seedInfo.slot,
    })
    return true
  } catch (e) {
    if (myToken !== runToken) return false
    patch({ busy: false, progress: '', error: e instanceof Error ? e.message : String(e) })
    return false
  } finally {
    if (activeAbort === ctrl) activeAbort = null
  }
}
