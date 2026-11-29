/**
 * SecretVault · 便携适配器（Phase S1-2）
 *
 * 便携版没有 Electron safeStorage：由本地 Node 服务（`scripts/storage/portableVault.mjs`）
 * 托管 `data/.vault.local.json`，页面同源调用 `/api/vault/*`。
 *
 * 🔴 诚实边界：同一台机器上的同源脚本仍可调用本地服务的接口 —— 这里防的是
 *    「密钥随整库 JSON / 导出包 / U 盘拷贝外泄」，不是防本机恶意进程。
 */
import type { VaultApi, VaultPreviewResult, VaultSetResult, VaultStatus } from './types'

function base(): string {
  const m = typeof window !== 'undefined' ? window.__YFE_PORTABLE__ : null
  return m && typeof m === 'object' && typeof m.apiBase === 'string' ? m.apiBase : ''
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${base()}${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init?.headers || {}) },
  })
  const body = (await res.json().catch(() => null)) as T | null
  if (!body) throw new Error(`本地凭证服务无响应（HTTP ${res.status}）`)
  return body
}

const offline = (reason: string): VaultStatus => ({
  available: false, locked: true, backend: 'portable-file', count: 0, needsReEncryption: false, reason,
})

/** 仅供便携端网络层取密（本地同源服务；属已披露的诚实边界） */
export async function portableVaultResolve(ref: string): Promise<string> {
  const r = await call<{ ok: boolean; value?: string; error?: string }>(`/api/vault/resolve?ref=${encodeURIComponent(ref)}`)
  if (!r.ok || typeof r.value !== 'string') throw new Error(r.error || '无法读取凭证')
  return r.value
}

export const portableVault: VaultApi = {
  async status() {
    try { return await call<VaultStatus>('/api/vault/status') } catch (e) {
      return offline(e instanceof Error ? e.message : '本地凭证服务不可达')
    }
  },
  async has(ref) {
    try { return !!(await call<{ has: boolean }>(`/api/vault/has?ref=${encodeURIComponent(ref)}`)).has } catch { return false }
  },
  async set(ref, value): Promise<VaultSetResult> {
    try { return await call<VaultSetResult>('/api/vault/set', { method: 'POST', body: JSON.stringify({ ref, value }) }) } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) }
    }
  },
  async delete(ref) {
    try { return await call<VaultSetResult>('/api/vault/delete', { method: 'POST', body: JSON.stringify({ ref }) }) } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) }
    }
  },
  async preview(ref): Promise<VaultPreviewResult> {
    try { return await call<VaultPreviewResult>(`/api/vault/preview?ref=${encodeURIComponent(ref)}`) } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) }
    }
  },
}
