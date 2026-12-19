/**
 * AI 插图工坊 · 配置存取与就绪判定（4.0 · Phase E）
 *
 * 存储：全局 meta 键 `illustrationConfig`（已加入 `SENSITIVE_META_KEYS`：不随云同步 / 数据导出）。
 * 密钥：OpenAI 兼容服务的 API Key 保存时收进 SecretVault（`REF_ILLUSTRATION`），
 *       meta 里只留 `secretRef` + 脱敏掩码；明文输入框保存后清空。
 * 隐私模式：`mode='local'` 时任何后端地址都必须是回环（127.0.0.1 / localhost / ::1）。
 */
import * as db from '@/lib/db'
import { vault } from '@/lib/vault'
import { stashSecret } from '@/lib/vault/storeSecret'
import { REF_ILLUSTRATION } from '@/lib/vault/refs'
import { isHttpUrl, normalizeBaseUrl, urlAllowedForMode } from '@/lib/illustration/net'
import type {
  ComfyConfig, IllustrationBackendKind, IllustrationConfig, OpenAiImagesConfig, SdWebuiConfig,
} from '@/lib/illustration/types'

export const ILLUSTRATION_CONFIG_KEY = 'illustrationConfig'
export const ILLUSTRATION_CONFIG_EVENT = 'yfe:illustration-config'

export const EMPTY_COMFY: ComfyConfig = {
  baseUrl: 'http://127.0.0.1:8188', workflowJson: '',
  positiveNode: '', negativeNode: '', seedNode: '', widthNode: '', heightNode: '', imageNode: '',
}
export const EMPTY_SDWEBUI: SdWebuiConfig = {
  baseUrl: 'http://127.0.0.1:7860', negativePrompt: '', steps: 20, cfgScale: 7, sampler: '',
  width: 0, height: 0, alwaysonScriptsJson: '',
}
export const EMPTY_OPENAI_IMAGES: OpenAiImagesConfig = {
  baseUrl: '', model: '', apiKey: '', size: '', quality: '',
}

export const EMPTY_ILLUSTRATION_CONFIG: IllustrationConfig = {
  mode: 'local',
  activeBackend: '',
  comfy: { ...EMPTY_COMFY },
  sdwebui: { ...EMPTY_SDWEBUI },
  openai: { ...EMPTY_OPENAI_IMAGES },
}

function str(v: unknown, fallback = ''): string {
  return typeof v === 'string' ? v : fallback
}
function num(v: unknown, fallback: number): number {
  const n = typeof v === 'number' ? v : Number(v)
  return Number.isFinite(n) ? n : fallback
}
function rec(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
}
function kindOf(v: unknown): IllustrationBackendKind | '' {
  return v === 'comfyui' || v === 'sdwebui' || v === 'openai' ? v : ''
}

/** 容错归一：缺字段 / 类型不对都回落默认；旧配置缺新字段照常可读 */
export function normalizeIllustrationConfig(raw: unknown): IllustrationConfig {
  const r = rec(raw)
  const c = rec(r.comfy)
  const s = rec(r.sdwebui)
  const o = rec(r.openai)
  const secretRef = str(o.secretRef).trim()
  const keyMask = str(o.keyMask).trim()
  return {
    mode: r.mode === 'cloud' ? 'cloud' : 'local',
    activeBackend: kindOf(r.activeBackend),
    comfy: {
      baseUrl: str(c.baseUrl, EMPTY_COMFY.baseUrl),
      workflowJson: str(c.workflowJson),
      positiveNode: str(c.positiveNode).trim(),
      negativeNode: str(c.negativeNode).trim(),
      seedNode: str(c.seedNode).trim(),
      widthNode: str(c.widthNode).trim(),
      heightNode: str(c.heightNode).trim(),
      imageNode: str(c.imageNode).trim(),
    },
    sdwebui: {
      baseUrl: str(s.baseUrl, EMPTY_SDWEBUI.baseUrl),
      negativePrompt: str(s.negativePrompt),
      steps: Math.max(1, Math.min(150, Math.round(num(s.steps, EMPTY_SDWEBUI.steps)))),
      cfgScale: Math.max(1, Math.min(30, num(s.cfgScale, EMPTY_SDWEBUI.cfgScale))),
      sampler: str(s.sampler).trim(),
      width: Math.max(0, Math.round(num(s.width, 0))),
      height: Math.max(0, Math.round(num(s.height, 0))),
      alwaysonScriptsJson: str(s.alwaysonScriptsJson),
    },
    openai: {
      baseUrl: normalizeBaseUrl(str(o.baseUrl)),
      model: str(o.model).trim(),
      apiKey: str(o.apiKey).trim(),
      ...(secretRef ? { secretRef } : {}),
      ...(keyMask ? { keyMask } : {}),
      size: str(o.size).trim(),
      quality: str(o.quality).trim(),
    },
  }
}

export async function loadIllustrationConfig(): Promise<IllustrationConfig> {
  try {
    return normalizeIllustrationConfig(await db.getMeta<unknown>(ILLUSTRATION_CONFIG_KEY, EMPTY_ILLUSTRATION_CONFIG))
  } catch {
    return normalizeIllustrationConfig(EMPTY_ILLUSTRATION_CONFIG)
  }
}

/** 保存：先写凭证仓（失败抛出、不静默回退明文），再写 meta；写成功才广播变更 */
export async function saveIllustrationConfig(config: IllustrationConfig): Promise<IllustrationConfig> {
  const next = normalizeIllustrationConfig(config)
  // 校验：只对「当前选中的后端」强制隐私模式回环；其余已填地址只要求是合法 http(s) ——
  // 否则从云端模式切回本地模式时，残留的云端 OpenAI 地址会把保存整个卡死（未选中的后端本就未就绪）
  const activeKind = next.activeBackend
  if (activeKind) {
    const url = baseUrlOf(next, activeKind)
    if (url && !urlAllowedForMode(url, next.mode)) {
      const where = next.mode === 'local' ? '本地模式只允许回环地址（127.0.0.1 / localhost / ::1）' : '地址需为 http(s) URL'
      throw new Error(`${backendLabel(activeKind)} 的服务地址不合规：${where}`)
    }
  }
  for (const kind of ['comfyui', 'sdwebui', 'openai'] as const) {
    if (kind === activeKind) continue
    const url = baseUrlOf(next, kind)
    if (url && !isHttpUrl(url)) throw new Error(`${backendLabel(kind)} 的服务地址不合规：地址需为 http(s) URL`)
  }
  if (next.openai.apiKey) {
    const st = await stashSecret(REF_ILLUSTRATION, next.openai.apiKey, next.openai)
    if (st.secretRef) {
      next.openai.apiKey = ''
      Object.assign(next.openai, st)
    }
  }
  await db.setMeta(ILLUSTRATION_CONFIG_KEY, next)
  if (!next.openai.secretRef && !next.openai.apiKey) void vault.delete(REF_ILLUSTRATION).catch(() => undefined)
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    try { window.dispatchEvent(new CustomEvent(ILLUSTRATION_CONFIG_EVENT)) } catch { /* 事件仅用于刷新按钮态 */ }
  }
  return next
}

export function backendLabel(kind: IllustrationBackendKind): string {
  if (kind === 'comfyui') return 'ComfyUI'
  if (kind === 'sdwebui') return 'SD WebUI'
  return 'OpenAI 兼容 Images API'
}

export function baseUrlOf(cfg: IllustrationConfig, kind: IllustrationBackendKind): string {
  return normalizeBaseUrl(kind === 'comfyui' ? cfg.comfy.baseUrl : kind === 'sdwebui' ? cfg.sdwebui.baseUrl : cfg.openai.baseUrl)
}

/** 解析工作流 JSON（对象；失败返回原因） */
export function parseComfyWorkflow(text: string): { ok: true; workflow: Record<string, unknown> } | { ok: false; error: string } {
  const raw = String(text ?? '').trim()
  if (!raw) return { ok: false, error: '还没有导入 ComfyUI 工作流 JSON（从 ComfyUI 用 Save (API Format) 导出）' }
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, error: '工作流 JSON 不是 API 格式的对象（应形如 { "节点id": { class_type, inputs } }）' }
    }
    const obj = parsed as Record<string, unknown>
    if (!Object.keys(obj).length) return { ok: false, error: '工作流 JSON 是空的' }
    // 兼容包装：若作者贴了 { prompt: {...} } 形态，取内层
    const inner = (obj as { prompt?: unknown }).prompt
    if (inner && typeof inner === 'object' && !Array.isArray(inner) && !('class_type' in obj)) {
      return { ok: true, workflow: inner as Record<string, unknown> }
    }
    return { ok: true, workflow: obj }
  } catch {
    return { ok: false, error: '工作流 JSON 解析失败：请确认粘贴的是完整 JSON' }
  }
}

/** 单后端就绪判定：返回空串 = 就绪，否则原因 */
export function backendReason(cfg: IllustrationConfig, kind: IllustrationBackendKind): string {
  const url = baseUrlOf(cfg, kind)
  if (!url) return '还没填服务地址'
  if (!isHttpUrl(url)) return '服务地址不是有效的 http(s) URL'
  if (!urlAllowedForMode(url, cfg.mode)) {
    return cfg.mode === 'local'
      ? '本地模式只允许回环地址（127.0.0.1 / localhost / ::1）—— 要用外部地址请切到云端模式'
      : '服务地址不合法'
  }
  if (kind === 'comfyui') {
    const w = parseComfyWorkflow(cfg.comfy.workflowJson)
    if (!w.ok) return w.error
    const pos = cfg.comfy.positiveNode
    if (pos && !(pos in w.workflow)) return `正向提示词节点 id「${pos}」不在工作流里`
    return ''
  }
  if (kind === 'sdwebui') return ''
  if (!cfg.openai.model) return '还没填模型名'
  if (cfg.mode === 'cloud' && !cfg.openai.apiKey && !cfg.openai.secretRef) {
    return '云端模式需要 API Key（保存后加密存入本机凭证仓）'
  }
  return ''
}

export function backendReady(cfg: IllustrationConfig, kind: IllustrationBackendKind): boolean {
  return backendReason(cfg, kind) === ''
}

/** 当前生效后端：activeBackend 为空或未就绪 → null */
export function activeBackendOf(cfg: IllustrationConfig): IllustrationBackendKind | null {
  const k = cfg.activeBackend
  if (!k) return null
  return backendReady(cfg, k) ? k : null
}

/** 工坊 / 入口按钮的统一就绪判定 */
export function illustrationReady(cfg: IllustrationConfig): { ok: boolean; kind: IllustrationBackendKind | null; reason: string } {
  const k = cfg.activeBackend
  if (!k) return { ok: false, kind: null, reason: '还没选择当前使用的插图后端' }
  const reason = backendReason(cfg, k)
  if (reason) return { ok: false, kind: k, reason: `${backendLabel(k)}：${reason}` }
  return { ok: true, kind: k, reason: '' }
}

/** 生成历史里标注用的后端模型名 */
export function backendModelOf(cfg: IllustrationConfig, kind: IllustrationBackendKind): string | undefined {
  if (kind === 'openai') return cfg.openai.model || undefined
  if (kind === 'sdwebui') return cfg.sdwebui.sampler || undefined
  return undefined
}

/** 供界面显示的提示：云端模式下明示发送目标 */
export function sendTargetNotice(cfg: IllustrationConfig, kind: IllustrationBackendKind): string {
  const url = baseUrlOf(cfg, kind) || '（未填地址）'
  if (cfg.mode === 'local') return `本地模式：只连接回环地址 ${url}，提示词与参考图不会离开本机。`
  return `云端模式：提示词${kind === 'openai' ? '与（若有）参考图' : ''}将发送到 ${url} —— 确认后再生成。`
}

