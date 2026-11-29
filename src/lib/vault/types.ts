/**
 * SecretVault · 契约类型（Phase S1-2）
 *
 * 🔴 渲染层永远拿不到桌面端密钥明文：桌面适配器只提供 status/has/set/delete/preview，
 *    真正的取密与请求头注入在主进程（`electron/secretVault.cjs` + `electron/netProxy.cjs`）。
 *    便携与网页端受运行环境限制，由各自适配器诚实实现（便携服务端 / WebCrypto）。
 */
export type SecretRef = string

export interface VaultStatus {
  /** 当前环境是否具备可用的凭证仓（桌面 safeStorage / 便携服务 / 网页 WebCrypto） */
  available: boolean
  /** 读取或解密失败 → 只读锁定：禁止 set/delete，避免覆盖原加密文件 */
  locked: boolean
  /** 后端名（safeStorage / portable-file / webcrypto），仅用于界面如实展示 */
  backend: string
  /** 已保存条目数（不含值） */
  count: number
  /** 安全存储键轮换，需重加密（桌面 safeStorage 专用） */
  needsReEncryption: boolean
  /** 不可用 / 锁定的原因（给作者看） */
  reason?: string
}

export interface VaultSetResult {
  ok: boolean
  error?: string
}

export interface VaultPreviewResult {
  ok: boolean
  /** 脱敏预览（如 `sk-…a1b2`）；取不到时为空 */
  mask?: string
  error?: string
}

export interface VaultApi {
  status(): Promise<VaultStatus>
  has(ref: SecretRef): Promise<boolean>
  set(ref: SecretRef, value: string): Promise<VaultSetResult>
  delete(ref: SecretRef): Promise<VaultSetResult>
  /** 只返回脱敏串，绝不返回明文（桌面端尤其如此） */
  preview(ref: SecretRef): Promise<VaultPreviewResult>
}
