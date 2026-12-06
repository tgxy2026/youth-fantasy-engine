// ============ 云同步 · 载荷加密 / 混淆（与传输层无关）============
//
// 3.8.4 · 第 14 批 F2/F5：自 `sync/syncCore.ts` 抽出。
// 🔴 `createSyncCodec(code)` 持有闭包里的同步口令；工厂本身无状态，单测可直接构造。
import { webcrypto, hasWebCrypto } from '@/lib/storage/webcrypto'
import type { SyncPayload } from '@/lib/sync/syncPayload'

const hasSubtle = hasWebCrypto
const SYNC_SALT = 'yfe-cloud-sync-v1'

function bytesToB64(bytes: Uint8Array): string {
  let bin = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    // 用 apply 而非展开：单块 32768 个参数，展开写法在部分引擎上会撞「参数过多」
    bin += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + chunk)))
  }
  return btoa(bin)
}
function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

async function deriveKey(c: string): Promise<CryptoKey> {
  const enc = new TextEncoder()
  const subtle = webcrypto().subtle
  const material = await subtle.importKey('raw', enc.encode(c), 'PBKDF2', false, ['deriveKey'])
  return subtle.deriveKey(
    { name: 'PBKDF2', salt: enc.encode(SYNC_SALT), iterations: 100000, hash: 'SHA-256' },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  ) as Promise<CryptoKey>
}

// HTTP 公网降级：XOR 混淆（非密码学强度，仅防服务器磁盘明文）
function xorKeystream(c: string): Uint8Array {
  const seed = new TextEncoder().encode(c + '::yfe-sync')
  const key = new Uint8Array(256)
  for (let i = 0; i < 256; i++) {
    let b = seed[i % seed.length]
    b = (b ^ ((i * 167) & 0xff) ^ ((i >>> 3) & 0xff)) & 0xff
    key[i] = b
  }
  return key
}

interface SyncCodec {
  encryptObj(obj: unknown): Promise<string>
  decryptObj(s: string): Promise<SyncPayload>
}

export function createSyncCodec(code: string): SyncCodec {
  async function aesEncrypt(obj: unknown): Promise<string> {
    const iv = webcrypto().getRandomValues(new Uint8Array(12))
    const data = new TextEncoder().encode(JSON.stringify(obj))
    const buf = await webcrypto().subtle.encrypt({ name: 'AES-GCM', iv }, await deriveKey(code), data)
    const ct = new Uint8Array(buf)
    const combined = new Uint8Array(iv.length + ct.length)
    combined.set(iv, 0)
    combined.set(ct, iv.length)
    return 'a1:' + bytesToB64(combined)
  }
  async function aesDecrypt(s: string): Promise<SyncPayload> {
    const combined = b64ToBytes(s.slice(3))
    const iv = combined.subarray(0, 12)
    const data = combined.subarray(12)
    const buf = await webcrypto().subtle.decrypt({ name: 'AES-GCM', iv }, await deriveKey(code), data)
    return JSON.parse(new TextDecoder().decode(buf))
  }
  function xorObfuscate(obj: unknown): string {
    const data = new TextEncoder().encode(JSON.stringify(obj))
    const key = xorKeystream(code)
    const out = new Uint8Array(data.length)
    for (let i = 0; i < data.length; i++) out[i] = data[i] ^ key[i & 255]
    return 'x1:' + bytesToB64(out)
  }
  function xorDeobfuscate(s: string): SyncPayload {
    const data = b64ToBytes(s.slice(3))
    const key = xorKeystream(code)
    const out = new Uint8Array(data.length)
    for (let i = 0; i < data.length; i++) out[i] = data[i] ^ key[i & 255]
    return JSON.parse(new TextDecoder().decode(out))
  }

  return {
    async encryptObj(obj: unknown): Promise<string> {
      if (hasSubtle) return aesEncrypt(obj)
      return xorObfuscate(obj)
    },
    async decryptObj(s: string): Promise<SyncPayload> {
      if (s.startsWith('a1:')) return await aesDecrypt(s)
      if (s.startsWith('x1:')) return xorDeobfuscate(s)
      return JSON.parse(s)
    },
  }
}
