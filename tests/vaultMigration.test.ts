/**
 * 5 类凭证迁移闸（3.8.0 · Phase S1-2）
 *
 * 用假 vault + 假 meta/localStorage 逐条验：
 *   ① 5 类全部迁入、明文字段被清空、ref/mask 写对；
 *   ② 幂等：第二次运行只 skipped，不再写；
 *   ③ vault 锁定/不可用 ⇒ 一个字都不改；
 *   ④ 单条写入失败 ⇒ 该条保留明文（不制造"已加密但密钥丢了"）。
 */
import { migrateSecretsToVault, type VaultMigrationDeps } from '../src/lib/vault/migrate'
import type { VaultApi, VaultStatus } from '../src/lib/vault/types'

let pass = 0, fail = 0
function ok(name: string, cond: boolean, extra = '') {
  if (cond) { pass++; console.log(`PASS ${name}`) }
  else { fail++; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}

function makeVault(opts: { locked?: boolean; failRef?: string } = {}) {
  const store = new Map<string, string>()
  const api: VaultApi = {
    async status(): Promise<VaultStatus> {
      return {
        available: !opts.locked, locked: !!opts.locked, backend: 'test',
        count: store.size, needsReEncryption: false,
        ...(opts.locked ? { reason: '测试锁定' } : {}),
      }
    },
    async has(ref) { return store.has(ref) },
    async set(ref, value) {
      if (opts.failRef === ref) return { ok: false, error: '测试写入失败' }
      store.set(ref, value)
      return { ok: true }
    },
    async delete(ref) { store.delete(ref); return { ok: true } },
    async preview(ref) {
      const v = store.get(ref)
      if (!v) return { ok: false, error: '无' }
      return { ok: true, mask: `${v.slice(0, 3)}…${v.slice(-4)}` }
    },
  }
  return { api, store }
}

function makeDeps(vault: VaultApi, seed: Record<string, unknown>, storageSeed: Record<string, string>) {
  // 深拷贝：迁移会就地清理对象字段，不能污染下一组用例的种子
  const meta = new Map<string, unknown>(Object.entries(structuredClone(seed)))
  const ls = new Map<string, string>(Object.entries(storageSeed))
  const deps: VaultMigrationDeps = {
    vault,
    async getMeta<T>(key: string, fallback: T) { return (meta.has(key) ? meta.get(key) : fallback) as T },
    async setMeta(key, value) { meta.set(key, value) },
    storage: {
      getItem: (k: string) => ls.get(k) ?? null,
      setItem: (k: string, v: string) => { ls.set(k, v) },
    } as unknown as Pick<Storage, 'getItem' | 'setItem'>,
  }
  return { deps, meta, ls }
}

const SEED = {
  aiProviders: [
    { id: 'p1', name: 'A', apiKey: 'sk-aaaaaaaaaaaa1111' },
    { id: 'p2', name: 'B', apiKey: '' },
  ],
  'app.search': { provider: 'tavily', apiKey: 'tvly-bbbbbbbbbb2222' },
  transcribeConfig: { baseUrl: 'https://x/v1', apiKey: 'sk-cccccccccccc3333', model: 'whisper-1' },
}
const LS_SEED = {
  'yfe-sync-webdav': JSON.stringify({ baseUrl: 'https://dav', username: 'u', password: 'dav-pass-4444' }),
  'yfe-sync-s3': JSON.stringify({ endpoint: 'https://s3', accessKey: 'AK', secretKey: 's3-secret-5555', bucket: 'b' }),
}

{
  const { api, store } = makeVault()
  const { deps, meta, ls } = makeDeps(api, SEED, LS_SEED)
  const r = await migrateSecretsToVault(deps)
  ok('① 迁移成功且无失败', r.ok && r.failed.length === 0 && !r.locked)
  ok('① 五类引用全部入库', ['vault:ai:p1', 'vault:search', 'vault:transcribe', 'vault:sync:webdav', 'vault:sync:s3']
    .every(ref => store.has(ref)))
  const ai = (meta.get('aiProviders') as Array<Record<string, string>>)[0]
  ok('① AI 明文清空、ref/mask 写好', ai.apiKey === '' && ai.secretRef === 'vault:ai:p1' && ai.keyMask === 'sk-…1111')
  const search = meta.get('app.search') as Record<string, string>
  ok('① 检索明文清空', search.apiKey === '' && search.secretRef === 'vault:search')
  const tr = meta.get('transcribeConfig') as Record<string, string>
  ok('① 转写明文清空', tr.apiKey === '' && tr.secretRef === 'vault:transcribe')
  const dav = JSON.parse(ls.get('yfe-sync-webdav') || '{}') as Record<string, string>
  ok('① WebDAV 密码清空', dav.password === '' && dav.secretRef === 'vault:sync:webdav')
  const s3 = JSON.parse(ls.get('yfe-sync-s3') || '{}') as Record<string, string>
  ok('① S3 secretKey 清空', s3.secretKey === '' && s3.secretRef === 'vault:sync:s3')
  ok('① 未填密钥的 provider 不被硬塞 ref', !(meta.get('aiProviders') as Array<Record<string, string>>)[1].secretRef)

  // ② 幂等
  const before = JSON.stringify([...meta.entries()])
  const r2 = await migrateSecretsToVault(deps)
  ok('② 第二次运行 ok 且只 skipped', r2.ok && r2.migrated.length === 0 && r2.skipped.length >= 4)
  ok('② 配置一字未改', JSON.stringify([...meta.entries()]) === before)
}

{
  const { api } = makeVault({ locked: true })
  const { deps, meta, ls } = makeDeps(api, SEED, LS_SEED)
  const beforeMeta = JSON.stringify([...meta.entries()])
  const beforeLs = JSON.stringify([...ls.entries()])
  const r = await migrateSecretsToVault(deps)
  ok('③ 锁定 ⇒ 不迁移、不报成功', r.locked && !r.ok)
  ok('③ 锁定 ⇒ meta/localStorage 原封不动',
    JSON.stringify([...meta.entries()]) === beforeMeta && JSON.stringify([...ls.entries()]) === beforeLs)
}

{
  const { api } = makeVault({ failRef: 'vault:search' })
  const { deps, meta } = makeDeps(api, SEED, LS_SEED)
  const r = await migrateSecretsToVault(deps)
  const search = meta.get('app.search') as Record<string, string>
  ok('④ 单条失败 ⇒ 该条保留明文（不制造密钥丢失）', search.apiKey === 'tvly-bbbbbbbbbb2222' && !search.secretRef)
  ok('④ 失败被如实记录', !r.ok && r.failed.some(f => f.source === 'app.search'))
}

console.log(`\n———— vaultMigration：${pass} 通过 / ${fail} 失败 ————`)
if (fail > 0) process.exit(1)
