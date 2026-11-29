/**
 * 5 类凭证 → SecretVault 的无感迁移（Phase S1-2）
 *
 * 覆盖：`aiProviders[*].apiKey`、`app.search.apiKey`、`transcribeConfig.apiKey`、
 *       `localStorage['yfe-sync-webdav'].password`、`localStorage['yfe-sync-s3'].secretKey`。
 * （agent-host 随机 token 由主进程 / 便携服务在启动时处理，不走渲染层迁移。）
 *
 * 🔴 顺序纪律：**先写入 vault 并回读确认，才允许清明文**。
 *    任一步失败就保留原文（旧功能仍可用），只记录 failed，并让界面显示降级提示 ——
 *    绝不出现「配置显示已加密、实际密钥已丢」。
 *
 * 🔴 幂等：已有 `secretRef` 且 vault 里有值 ⇒ 跳过；明文仍在而 ref 也有 ⇒ 只清多余的明文。
 */
import * as db from '@/lib/db'
import { REF_AI, REF_SEARCH, REF_SYNC_S3, REF_SYNC_WEBDAV, REF_TRANSCRIBE, isSecretRef, maskSecret } from './refs'
import { SYNC_S3_KEY, SYNC_WEBDAV_KEY } from './storageKeys'
import { vaultApi } from './index'
import type { VaultApi } from './types'

const K_AI = 'aiProviders'
const K_SEARCH = 'app.search'
const K_TRANSCRIBE = 'transcribeConfig'

type Carrier = { apiKey?: string; password?: string; secretKey?: string; secretRef?: string; keyMask?: string }
type AiProviderLike = Carrier & { id: string }

export interface VaultMigrationReport {
  ok: boolean
  locked: boolean
  /** 本次真正迁入的引用 */
  migrated: string[]
  /** 已有引用、无需动作 */
  skipped: string[]
  failed: { source: string; reason: string }[]
}

export interface VaultMigrationDeps {
  vault: VaultApi
  getMeta<T>(key: string, fallback: T): Promise<T>
  setMeta(key: string, value: unknown): Promise<void>
  storage: Pick<Storage, 'getItem' | 'setItem'>
}

function defaultDeps(): VaultMigrationDeps {
  return {
    vault: vaultApi(),
    getMeta: (key, fallback) => db.getMeta(key, fallback),
    setMeta: (key, value) => db.setMeta(key, value),
    storage: window.localStorage,
  }
}

async function migrateCarrier(
  source: string,
  carrier: Carrier,
  ref: string,
  deps: VaultMigrationDeps,
  out: VaultMigrationReport,
  field: 'apiKey' | 'password' | 'secretKey',
): Promise<boolean> {
  const plain = String(carrier[field] ?? '')
  const has = await deps.vault.has(ref)
  if (plain.trim()) {
    const r = await deps.vault.set(ref, plain)
    if (!r.ok) { out.failed.push({ source, reason: r.error ?? '写入凭证仓失败' }); return false }
  } else if (!has) {
    // 没有明文也没有密文：这条配置本来就没填密钥，不算失败
    return false
  }
  // 回读确认后才清明文（`has` 对加密仓只是存在性；桌面端另由主进程保证写入成功才返回 ok）
  const confirmed = await deps.vault.has(ref)
  if (!confirmed) { out.failed.push({ source, reason: '写入后回读不到该凭证' }); return false }
  const pv = await deps.vault.preview(ref)
  carrier.secretRef = ref
  carrier.keyMask = pv.ok ? (pv.mask ?? '') : (plain ? maskSecret(plain) : carrier.keyMask ?? '')
  carrier[field] = ''
  out.migrated.push(ref)
  return true
}

export async function migrateSecretsToVault(deps: VaultMigrationDeps = defaultDeps()): Promise<VaultMigrationReport> {
  const out: VaultMigrationReport = { ok: false, locked: false, migrated: [], skipped: [], failed: [] }
  const status = await deps.vault.status()
  if (!status.available || status.locked) {
    out.locked = true
    out.failed.push({ source: 'vault', reason: status.reason ?? '凭证仓不可用或已锁定' })
    return out
  }

  // ① AI 模型
  try {
    const list = await deps.getMeta<AiProviderLike[]>(K_AI, [])
    let changed = false
    if (Array.isArray(list)) {
      for (const p of list) {
        if (!p || typeof p.id !== 'string') continue
        const ref = REF_AI(p.id)
        if (!p.apiKey?.trim() && isSecretRef(p.secretRef) && await deps.vault.has(p.secretRef)) {
          out.skipped.push(p.secretRef)
          continue
        }
        const touched = await migrateCarrier(`aiProviders:${p.id}`, p, ref, deps, out, 'apiKey')
        if (touched) changed = true
      }
    }
    if (changed) await deps.setMeta(K_AI, list)
  } catch (e) {
    out.failed.push({ source: 'aiProviders', reason: e instanceof Error ? e.message : String(e) })
  }

  // ② 联网检索
  try {
    const s = await deps.getMeta<Carrier | null>(K_SEARCH, null)
    if (s && typeof s === 'object') {
      if (!s.apiKey?.trim() && isSecretRef(s.secretRef) && await deps.vault.has(s.secretRef)) {
        out.skipped.push(s.secretRef)
      } else if (await migrateCarrier('app.search', s, REF_SEARCH, deps, out, 'apiKey')) {
        await deps.setMeta(K_SEARCH, s)
      }
    }
  } catch (e) {
    out.failed.push({ source: 'app.search', reason: e instanceof Error ? e.message : String(e) })
  }

  // ③ 语音转写
  try {
    const t = await deps.getMeta<Carrier | null>(K_TRANSCRIBE, null)
    if (t && typeof t === 'object') {
      if (!t.apiKey?.trim() && isSecretRef(t.secretRef) && await deps.vault.has(t.secretRef)) {
        out.skipped.push(t.secretRef)
      } else if (await migrateCarrier('transcribeConfig', t, REF_TRANSCRIBE, deps, out, 'apiKey')) {
        await deps.setMeta(K_TRANSCRIBE, t)
      }
    }
  } catch (e) {
    out.failed.push({ source: 'transcribeConfig', reason: e instanceof Error ? e.message : String(e) })
  }

  // ④⑤ 私有网盘（localStorage）
  for (const [key, ref, field] of [
    [SYNC_WEBDAV_KEY, REF_SYNC_WEBDAV, 'password'] as const,
    [SYNC_S3_KEY, REF_SYNC_S3, 'secretKey'] as const,
  ]) {
    try {
      const raw = deps.storage.getItem(key)
      if (!raw) continue
      const cfg = JSON.parse(raw) as Carrier
      if (!cfg || typeof cfg !== 'object') continue
      if (!String(cfg[field] ?? '').trim() && isSecretRef(cfg.secretRef) && await deps.vault.has(cfg.secretRef)) {
        out.skipped.push(cfg.secretRef)
        continue
      }
      if (await migrateCarrier(key, cfg, ref, deps, out, field)) {
        deps.storage.setItem(key, JSON.stringify(cfg))
      }
    } catch (e) {
      out.failed.push({ source: key, reason: e instanceof Error ? e.message : String(e) })
    }
  }

  out.ok = out.failed.length === 0
  return out
}
