/**
 * SecretVault · 引用命名与脱敏（Phase S1-2）
 *
 * `secretRef` 是不透明引用，写进 meta / localStorage 也不会泄露密钥；
 * 命名空间固定，换端时可按前缀识别归属。
 */
import type { SecretRef } from './types'

export const REF_PREFIX = 'vault:'
export const REF_AI = (providerId: string) => `${REF_PREFIX}ai:${providerId}`
export const REF_SEARCH = `${REF_PREFIX}search`
export const REF_TRANSCRIBE = `${REF_PREFIX}transcribe`
export const REF_ILLUSTRATION = `${REF_PREFIX}illustration`
export const REF_SYNC_WEBDAV = `${REF_PREFIX}sync:webdav`
export const REF_SYNC_S3 = `${REF_PREFIX}sync:s3`

const REF_RE = /^vault:[a-z0-9][a-z0-9:_-]{0,80}$/

export function isSecretRef(value: unknown): value is SecretRef {
  return typeof value === 'string' && REF_RE.test(value)
}

/**
 * 脱敏预览：保留首 3 + 末 4，中间用 `…`。
 * 🔴 太短的值（<10）一律只显示 `••••` —— 否则"预览"等于把密钥说出来了。
 */
export function maskSecret(value: string): string {
  const s = String(value ?? '')
  if (!s) return ''
  if (s.length < 10) return '••••'
  return `${s.slice(0, 3)}…${s.slice(-4)}`
}

/**
 * 判断一段导出文本里是否还残留明显明文密钥（测试与导出前自检用）。
 * 🔴 已脱敏的掩码（含 `…` / `•`）不算明文 —— 否则界面上的预览串会让自检永远报警。
 */
export function containsLikelyPlaintextKey(text: string): boolean {
  const re = /"(?:apiKey|password|secretKey)"\s*:\s*"([^"]*)"/g
  for (const m of String(text ?? '').matchAll(re)) {
    const v = m[1]
    if (v.length < 4) continue
    if (v.includes('…') || v.includes('•')) continue
    return true
  }
  return false
}
