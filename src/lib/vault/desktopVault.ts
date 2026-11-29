/**
 * SecretVault · 桌面适配器（Phase S1-2）
 *
 * 只走 preload 暴露的 `window.electronVault`；**没有 get** —— 渲染层拿不到明文。
 * 取密与请求头注入在主进程（netProxy）。
 */
import type { VaultApi, VaultPreviewResult, VaultSetResult, VaultStatus } from './types'

const unavailable = (reason: string): VaultStatus => ({
  available: false, locked: true, backend: 'safeStorage', count: 0, needsReEncryption: false, reason,
})

export const desktopVault: VaultApi = {
  async status() {
    const api = typeof window !== 'undefined' ? window.electronVault : undefined
    if (!api) return unavailable('当前版本没有凭证仓桥（仅桌面安装版可用）')
    try { return await api.status() } catch (e) {
      return unavailable(e instanceof Error ? e.message : String(e))
    }
  },
  async has(ref) {
    const api = typeof window !== 'undefined' ? window.electronVault : undefined
    if (!api) return false
    try { return await api.has(ref) } catch { return false }
  },
  async set(ref, value): Promise<VaultSetResult> {
    const api = typeof window !== 'undefined' ? window.electronVault : undefined
    if (!api) return { ok: false, error: '当前版本没有凭证仓桥' }
    try { return await api.set(ref, value) } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) }
    }
  },
  async delete(ref) {
    const api = typeof window !== 'undefined' ? window.electronVault : undefined
    if (!api) return { ok: false, error: '当前版本没有凭证仓桥' }
    try { return await api.delete(ref) } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) }
    }
  },
  async preview(ref): Promise<VaultPreviewResult> {
    const api = typeof window !== 'undefined' ? window.electronVault : undefined
    if (!api) return { ok: false, error: '当前版本没有凭证仓桥' }
    try { return await api.preview(ref) } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) }
    }
  },
}
