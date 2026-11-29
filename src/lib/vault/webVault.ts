/**
 * SecretVault · 网页兜底适配器（Phase S1-2）
 *
 * 用 WebCrypto AES-GCM 加密后存 IndexedDB；密钥是**不可导出**的 CryptoKey，只以结构化克隆存回 IDB。
 *
 * 🔴 诚实边界（必须原样告知作者）：网页版没有 OS 安全存储，同源脚本仍可调用这里的预览/解密接口；
 *    本层防的是「localStorage / 导出包 / 浏览器配置目录里的静态明文」，不是防同源恶意脚本。
 *    受浏览器安全上下文限制（非 https/localhost 无 crypto.subtle）时，状态会如实报不可用。
 */
import type { VaultApi, VaultPreviewResult, VaultSetResult, VaultStatus } from './types'

const DB_NAME = 'yfe-vault'
const DB_VERSION = 1
const ITEMS = 'items'
const KEYS = 'keys'
const MASTER = 'master'

function idbFactory(): IDBFactory | null {
  try {
    return typeof indexedDB !== 'undefined' ? indexedDB : null
  } catch {
    return null
  }
}

function openDb(): Promise<IDBDatabase> {
  const f = idbFactory()
  if (!f) return Promise.reject(new Error('浏览器不支持 IndexedDB'))
  return new Promise((resolve, reject) => {
    const req = f.open(DB_NAME, DB_VERSION)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains(ITEMS)) db.createObjectStore(ITEMS)
      if (!db.objectStoreNames.contains(KEYS)) db.createObjectStore(KEYS)
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error ?? new Error('IndexedDB 打开失败'))
  })
}

function reqAsPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error ?? new Error('IndexedDB 操作失败'))
  })
}

async function withStore<T>(name: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => Promise<T>): Promise<T> {
  const db = await openDb()
  try {
    const tx = db.transaction(name, mode)
    return await fn(tx.objectStore(name))
  } finally {
    db.close()
  }
}

async function masterKey(create: boolean): Promise<CryptoKey | null> {
  const existing = await withStore<CryptoKey | undefined>(KEYS, 'readonly', s => reqAsPromise(s.get(MASTER) as IDBRequest<CryptoKey | undefined>))
  if (existing) return existing
  if (!create) return null
  const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
  await withStore(KEYS, 'readwrite', s => reqAsPromise(s.put(key, MASTER)))
  return key as CryptoKey
}

const unavailable = (reason: string): VaultStatus => ({
  available: false, locked: true, backend: 'webcrypto', count: 0, needsReEncryption: false, reason,
})

function cryptoReady(): boolean {
  try {
    return typeof crypto !== 'undefined' && !!crypto.subtle
  } catch {
    return false
  }
}

/** 仅供网页端网络层在发请求前取密（同源脚本可得，属已披露的诚实边界） */
export async function webVaultResolve(ref: string): Promise<string> {
  const item = await withStore<{ iv: ArrayBuffer; data: ArrayBuffer } | undefined>(ITEMS, 'readonly', s => reqAsPromise(s.get(ref)))
  if (!item) throw new Error('没有这条凭证')
  const key = await masterKey(false)
  if (!key) throw new Error('设备密钥已丢失')
  return new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: item.iv }, key, item.data))
}

export const webVault: VaultApi = {
  async status() {
    if (!cryptoReady()) return unavailable('当前页面不是安全上下文（需 https 或 localhost），无法使用 WebCrypto')
    if (!idbFactory()) return unavailable('浏览器禁用了本地存储（隐私模式）')
    try {
      const count = await withStore<number>(ITEMS, 'readonly', s => reqAsPromise(s.count()))
      const key = await masterKey(false)
      if (!key && count > 0) return { available: true, locked: true, backend: 'webcrypto', count, needsReEncryption: false, reason: '设备密钥已丢失，无法解密已存凭证' }
      return { available: true, locked: false, backend: 'webcrypto', count, needsReEncryption: false }
    } catch (e) {
      return unavailable(e instanceof Error ? e.message : String(e))
    }
  },

  async has(ref) {
    try {
      const hit = await withStore<unknown>(ITEMS, 'readonly', s => reqAsPromise(s.get(ref)))
      return hit != null
    } catch { return false }
  },

  async set(ref, value): Promise<VaultSetResult> {
    if (!cryptoReady()) return { ok: false, error: '当前页面不是安全上下文，无法加密保存' }
    try {
      const key = await masterKey(true)
      if (!key) return { ok: false, error: '设备密钥不可用' }
      const iv = crypto.getRandomValues(new Uint8Array(12))
      const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(value))
      await withStore(ITEMS, 'readwrite', s => reqAsPromise(s.put({ iv: iv.buffer, data, savedAt: Date.now() }, ref)))
      return { ok: true }
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) }
    }
  },

  async delete(ref) {
    try {
      await withStore(ITEMS, 'readwrite', s => reqAsPromise(s.delete(ref)))
      return { ok: true }
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) }
    }
  },

  async preview(ref): Promise<VaultPreviewResult> {
    try {
      const item = await withStore<{ iv: ArrayBuffer; data: ArrayBuffer } | undefined>(ITEMS, 'readonly', s => reqAsPromise(s.get(ref)))
      if (!item) return { ok: false, error: '没有这条凭证' }
      const key = await masterKey(false)
      if (!key) return { ok: false, error: '设备密钥已丢失' }
      const plain = new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: item.iv }, key, item.data))
      return { ok: true, mask: plain.length < 10 ? '••••' : `${plain.slice(0, 3)}…${plain.slice(-4)}` }
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) }
    }
  },
}
