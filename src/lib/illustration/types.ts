/**
 * AI 插图工坊 · 类型契约与槽位（4.0 · Phase E）
 *
 * 全新可插拔模块：不改 58 页签结构、不改任一既有表字段；
 * 入口挂在既有图片槽位（立绘 / 头像 / 图鉴主图 / 地图底图 / 项目封面）。
 *
 * 🔴 分寸：本模块**不内置模型、不下载模型**，只把作者自己的后端
 *    （ComfyUI / SD WebUI / OpenAI 兼容 Images API）接到已有图片槽位上。
 */
export type IllustrationBackendKind = 'comfyui' | 'sdwebui' | 'openai'
export type IllustrationMode = 'local' | 'cloud'
export type IllustrationSlot = 'portrait' | 'avatar' | 'atlas' | 'map' | 'cover'

export interface ComfyConfig {
  baseUrl: string
  /** 作者从 ComfyUI 导出的 API 格式工作流（JSON 文本） */
  workflowJson: string
  /** 以下为节点 id（可留空 = 不注入该参数） */
  positiveNode: string
  negativeNode: string
  seedNode: string
  widthNode: string
  heightNode: string
  /** 参考图上传后写入的 LoadImage 节点 id（可留空 = 不上传参考图） */
  imageNode: string
}

export interface SdWebuiConfig {
  baseUrl: string
  negativePrompt: string
  steps: number
  cfgScale: number
  sampler: string
  /** > 0 时覆盖槽位默认生成尺寸 */
  width: number
  height: number
  /** SD WebUI 扩展（如 ControlNet / ADetailer）参数 JSON，原样作为 alwayson_scripts 透传 */
  alwaysonScriptsJson: string
}

export interface OpenAiImagesConfig {
  baseUrl: string
  model: string
  /** 明文输入框（保存时收进 SecretVault 并清空；Node 单测环境按既有 stashSecret 口径处理） */
  apiKey: string
  /** 密钥迁入凭证仓后的不透明引用 */
  secretRef?: string
  keyMask?: string
  /** 空 = 按槽位比例自动映射（1024x1024 / 1024x1536 / 1536x1024）；否则如 1024x1536 */
  size: string
  quality: string
}

export interface IllustrationConfig {
  /**
   * 隐私模式（默认 local）：
   *  · local —— 只允许连接回环地址（127.0.0.1 / localhost / ::1）；
   *  · cloud —— 允许外部地址；发起前界面明确显示会把提示词与参考图发往哪个地址。
   */
  mode: IllustrationMode
  activeBackend: IllustrationBackendKind | ''
  comfy: ComfyConfig
  sdwebui: SdWebuiConfig
  openai: OpenAiImagesConfig
}

/** 单张已解码并校验过魔数的结果图 */
export interface GeneratedImage {
  dataUrl: string
  mime: string
  bytes: number
}

export interface BackendRequest {
  prompt: string
  negativePrompt: string
  width: number
  height: number
  seed?: number
  referenceImage?: { dataUrl: string; name?: string }
}

export type BackendResult =
  | { ok: true; images: GeneratedImage[] }
  | { ok: false; error: string; cancelled?: boolean }

export type FetchImpl = (url: string, init?: RequestInit) => Promise<Response>

export interface BackendDeps {
  /** 单测注入（本地 mock HTTP / 假响应）；生产不传 */
  fetchImpl?: FetchImpl
  signal?: AbortSignal
  onProgress?: (message: string) => void
  /** 隐私模式（生成调度传入；回环校验 / 远程结果 URL 放行用） */
  mode?: IllustrationMode
  /** 轮询参数（ComfyUI /history；测试可缩短） */
  pollIntervalMs?: number
  pollTimeoutMs?: number
}

/** 入口传给工坊的一段已有资料（角色卡字段 / 条目字段） */
export interface PromptField {
  key: string
  label: string
  value: string
}

/** 打开工坊时的入口上下文快照 */
export interface StudioSeed {
  slot: IllustrationSlot
  /** 目标槽位注册键（应用时必须仍在此槽位所在页面） */
  targetKey: string
  targetLabel: string
  identity?: PromptField[]
  sceneHint?: string
  /** 当前槽位已有图片（data:image/...），供一键作为参考图 */
  currentImage?: string
}

/** 一次生成产出的候选图（只活在本次会话内存，不落库除非作者点「应用」） */
export interface StudioCandidate {
  id: string
  dataUrl: string
  mime: string
  bytes: number
  prompt: string
  negativePrompt: string
  backend: IllustrationBackendKind
  model?: string
  seed?: number
  at: number
}
