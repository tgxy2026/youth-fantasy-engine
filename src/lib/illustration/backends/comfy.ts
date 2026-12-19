/**
 * AI 插图工坊 · ComfyUI 本地后端适配器（4.0 · Phase E）
 *
 * 流程：可选 `/upload/image`（参考图）→ 按节点映射改写作者导入的 API 工作流 →
 *       `/prompt` 提交 → 轮询 `/history/{id}` → `/view` 取图 → 魔数 / 体积校验。
 * 取消：外部 AbortSignal 触发时调用 `/interrupt`（由 generate 调度统一挂钩）。
 * 🔴 只做请求构造 / 响应解析 / 错误分类；不落库、不保留服务端原始工作流或本机路径。
 */
import { hasDesktopStream } from '@/lib/app/desktopNetStream'
import { parseComfyWorkflow } from '@/lib/illustration/config'
import {
  acceptImageBytes, dataUrlToFile, httpErrorText, isAbortError, networkErrorText, normalizeBaseUrl, isHttpUrl,
} from '@/lib/illustration/net'
import { localRequest, readJsonSafe, asRecord, asArray } from '@/lib/illustration/backends/transport'
import type { BackendDeps, BackendRequest, BackendResult, ComfyConfig, GeneratedImage } from '@/lib/illustration/types'

type ComfyNode = { class_type?: unknown; inputs?: Record<string, unknown> } & Record<string, unknown>
type ComfyGraph = Record<string, ComfyNode>

export interface ComfyBindingValues {
  prompt: string
  negativePrompt: string
  width: number
  height: number
  seed: number
  imageName?: string
}

function cloneGraph(workflow: Record<string, unknown>): ComfyGraph {
  return JSON.parse(JSON.stringify(workflow)) as ComfyGraph
}

function inputsOf(node: ComfyNode): Record<string, unknown> {
  if (!node.inputs || typeof node.inputs !== 'object') node.inputs = {}
  return node.inputs
}

function setTextInput(node: ComfyNode, value: string): void {
  const inputs = inputsOf(node)
  const key = 'text' in inputs ? 'text' : 'prompt' in inputs ? 'prompt' : 'text'
  inputs[key] = value
}

/** 按作者配置的节点 id 改写工作流（缺节点直接报错，不让服务端抛神秘错误） */
export function buildComfyGraph(
  workflow: Record<string, unknown>, cfg: ComfyConfig, values: ComfyBindingValues,
): { ok: true; graph: ComfyGraph } | { ok: false; error: string } {
  const graph = cloneGraph(workflow)
  const need = (id: string): ComfyNode | null => {
    const node = graph[id]
    return node && typeof node === 'object' ? node : null
  }
  if (cfg.positiveNode) {
    const node = need(cfg.positiveNode)
    if (!node) return { ok: false, error: `正向提示词节点 id「${cfg.positiveNode}」不在工作流里` }
    setTextInput(node, values.prompt)
  }
  if (cfg.negativeNode) {
    if (cfg.negativeNode === cfg.positiveNode) return { ok: false, error: '正向与负向提示词不能映射到同一个节点' }
    const node = need(cfg.negativeNode)
    if (!node) return { ok: false, error: `负向提示词节点 id「${cfg.negativeNode}」不在工作流里` }
    setTextInput(node, values.negativePrompt)
  }
  if (cfg.seedNode) {
    const node = need(cfg.seedNode)
    if (!node) return { ok: false, error: `种子节点 id「${cfg.seedNode}」不在工作流里` }
    const inputs = inputsOf(node)
    const key = 'seed' in inputs ? 'seed' : 'noise_seed' in inputs ? 'noise_seed' : 'seed'
    inputs[key] = values.seed
  }
  if (cfg.widthNode) {
    const node = need(cfg.widthNode)
    if (!node) return { ok: false, error: `宽度节点 id「${cfg.widthNode}」不在工作流里` }
    inputsOf(node).width = values.width
  }
  if (cfg.heightNode) {
    const node = need(cfg.heightNode)
    if (!node) return { ok: false, error: `高度节点 id「${cfg.heightNode}」不在工作流里` }
    inputsOf(node).height = values.height
  }
  if (values.imageName && cfg.imageNode) {
    const node = need(cfg.imageNode)
    if (!node) return { ok: false, error: `参考图节点 id「${cfg.imageNode}」不在工作流里` }
    inputsOf(node).image = values.imageName
  }
  return { ok: true, graph }
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.resolve()
  return new Promise(resolve => {
    const onAbort = () => {
      clearTimeout(timer)
      resolve()
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, Math.max(1, ms))
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/** 从 /history 条目的 outputs 里收集图片引用 */
export function collectComfyImages(outputs: unknown): { filename: string; subfolder: string; type: string }[] {
  const out: { filename: string; subfolder: string; type: string }[] = []
  for (const nodeOut of Object.values(asRecord(outputs))) {
    for (const img of asArray(asRecord(nodeOut).images)) {
      const it = asRecord(img)
      if (typeof it.filename === 'string' && it.filename) {
        out.push({
          filename: it.filename,
          subfolder: typeof it.subfolder === 'string' ? it.subfolder : '',
          type: typeof it.type === 'string' ? it.type : 'output',
        })
      }
    }
  }
  return out
}

async function uploadReference(
  base: string, cfg: ComfyConfig, req: BackendRequest, deps: BackendDeps,
): Promise<{ ok: true; name?: string } | { ok: false; error: string }> {
  if (!req.referenceImage || !cfg.imageNode) return { ok: true }
  try {
    const file = dataUrlToFile(req.referenceImage.dataUrl, req.referenceImage.name || 'reference.png')
    const form = new FormData()
    form.append('image', file)
    form.append('overwrite', 'true')
    const res = await localRequest(`${base}/upload/image`, { method: 'POST', body: form }, {
      fetchImpl: deps.fetchImpl, signal: deps.signal,
    })
    if (!res.ok) return { ok: false, error: `参考图上传失败：${httpErrorText(res.status)}` }
    const json = asRecord(await readJsonSafe(res))
    return { ok: true, name: typeof json.name === 'string' && json.name ? json.name : file.name }
  } catch (e) {
    if (isAbortError(e)) return { ok: false, error: '已取消' }
    return { ok: false, error: networkErrorText(e, { local: true, hasDesktopBridge: hasDesktopStream() }) }
  }
}

export async function runComfy(cfg: ComfyConfig, req: BackendRequest, deps: BackendDeps = {}): Promise<BackendResult> {
  const base = normalizeBaseUrl(cfg.baseUrl)
  if (!isHttpUrl(base)) return { ok: false, error: 'ComfyUI 服务地址不是有效的 http(s) URL' }
  if (deps.signal?.aborted) return { ok: false, error: '已取消', cancelled: true }
  const parsed = parseComfyWorkflow(cfg.workflowJson)
  if (!parsed.ok) return { ok: false, error: parsed.error }
  if (req.referenceImage && !cfg.imageNode) {
    return { ok: false, error: '已选择参考图，但还没配置参考图节点 id（imageNode）' }
  }
  const up = await uploadReference(base, cfg, req, deps)
  if (!up.ok) return { ok: false, error: up.error, ...(up.error === '已取消' ? { cancelled: true } : {}) }

  const seed = req.seed ?? Math.floor(Math.random() * 2147483647) + 1
  const built = buildComfyGraph(parsed.workflow, cfg, {
    prompt: req.prompt, negativePrompt: req.negativePrompt,
    width: req.width, height: req.height, seed, imageName: up.name,
  })
  if (!built.ok) return { ok: false, error: built.error }

  try {
    deps.onProgress?.('提交工作流…')
    const promptRes = await localRequest(`${base}/prompt`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: built.graph, client_id: 'youth-fantasy-engine' }),
    }, { fetchImpl: deps.fetchImpl, signal: deps.signal })
    if (!promptRes.ok) return { ok: false, error: `ComfyUI 拒绝了工作流：${httpErrorText(promptRes.status)}` }
    const promptJson = asRecord(await readJsonSafe(promptRes))
    const promptId = typeof promptJson.prompt_id === 'string' ? promptJson.prompt_id : ''
    if (!promptId) return { ok: false, error: 'ComfyUI 没有返回 prompt_id（请确认工作流是 API 格式且节点输入完整）' }

    const interval = Math.max(1, deps.pollIntervalMs ?? 800)
    const deadline = Date.now() + Math.max(1000, deps.pollTimeoutMs ?? 120000)
    while (true) {
      if (deps.signal?.aborted) return { ok: false, error: '已取消', cancelled: true }
      deps.onProgress?.('等待 ComfyUI 出图…')
      const histRes = await localRequest(`${base}/history/${encodeURIComponent(promptId)}`, { method: 'GET' }, {
        fetchImpl: deps.fetchImpl, signal: deps.signal,
      })
      if (!histRes.ok && histRes.status !== 404) {
        return { ok: false, error: `查询 ComfyUI 历史失败：${httpErrorText(histRes.status)}` }
      }
      const hist = asRecord(await readJsonSafe(histRes))
      const entry = asRecord(hist[promptId])
      if (Object.keys(entry).length > 0) {
        const st = asRecord(entry.status)
        if (st.status_str === 'error') {
          return { ok: false, error: 'ComfyUI 执行工作流失败（请到 ComfyUI 控制台查看节点报错）' }
        }
        const refs = collectComfyImages(entry.outputs).slice(0, 4)
        if (refs.length > 0) return await fetchComfyImages(base, refs, deps)
        if (st.completed === true) {
          return { ok: false, error: 'ComfyUI 工作流已执行完成，但没有产出图片（请确认包含 SaveImage / PreviewImage 节点）' }
        }
      }
      if (Date.now() >= deadline) return { ok: false, error: '等待 ComfyUI 出图超时（可检查队列或增大超时）' }
      await delay(interval, deps.signal)
    }
  } catch (e) {
    if (isAbortError(e)) return { ok: false, error: '已取消', cancelled: true }
    return { ok: false, error: networkErrorText(e, { local: true, hasDesktopBridge: hasDesktopStream() }) }
  }
}

async function fetchComfyImages(
  base: string, refs: { filename: string; subfolder: string; type: string }[], deps: BackendDeps,
): Promise<BackendResult> {
  const images: GeneratedImage[] = []
  let firstError = ''
  for (const ref of refs) {
    const q = `filename=${encodeURIComponent(ref.filename)}&subfolder=${encodeURIComponent(ref.subfolder)}&type=${encodeURIComponent(ref.type)}`
    const res = await localRequest(`${base}/view?${q}`, { method: 'GET' }, { fetchImpl: deps.fetchImpl, signal: deps.signal })
    if (!res.ok) { firstError ||= `取图失败：${httpErrorText(res.status)}`; continue }
    const bytes = new Uint8Array(await res.arrayBuffer())
    const accepted = acceptImageBytes(bytes)
    if (!accepted.ok) { firstError ||= accepted.error; continue }
    images.push(accepted.image)
  }
  if (!images.length) return { ok: false, error: firstError || 'ComfyUI 没有产出可用图片' }
  return { ok: true, images }
}

/** 中断当前生成（best-effort，不抛） */
export async function interruptComfy(cfg: ComfyConfig, opts: { fetchImpl?: BackendDeps['fetchImpl'] } = {}): Promise<void> {
  const base = normalizeBaseUrl(cfg.baseUrl)
  if (!isHttpUrl(base)) return
  try {
    await localRequest(`${base}/interrupt`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
    }, { fetchImpl: opts.fetchImpl })
  } catch { /* 中断是旁路 */ }
}
