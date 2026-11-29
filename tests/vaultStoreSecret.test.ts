/**
 * 保存配置时的凭证收口（Phase S1-2/S1-3）
 *
 * Node 环境没有 IndexedDB / safeStorage：必须**保持旧行为**（不抛错、不清明文），
 * 否则整套单测与服务端脚本都会因为「凭证仓不可用」而无法保存配置。
 * 已有引用且本次没填新值 ⇒ 保留引用与掩码，不把配置改成空。
 */
import { stashSecret } from '../src/lib/vault/storeSecret'
import { vaultApi } from '../src/lib/vault'
import { webVault } from '../src/lib/vault/webVault'
import { portableVault } from '../src/lib/vault/portableVault'
import { resolveSecretForRequest } from '../src/lib/vault/resolve'

let pass = 0, fail = 0
function ok(name: string, cond: boolean, extra = '') {
  if (cond) { pass++; console.log(`PASS ${name}`) }
  else { fail++; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}

{
  const r = await stashSecret('vault:ai:p1', 'sk-abcdefgh12345678')
  ok('① Node/无凭证仓 ⇒ 不抛错、不退化为引用', Object.keys(r).length === 0, JSON.stringify(r))
}

{
  const r = await stashSecret('vault:ai:p1', '', { secretRef: 'vault:ai:p1', keyMask: 'sk-…5678' })
  ok('② 本次没填新值 ⇒ 保留已有引用', r.secretRef === 'vault:ai:p1')
  ok('② 掩码一并保留（界面占位用）', r.keyMask === 'sk-…5678')
}

{
  const r = await stashSecret('vault:ai:p2', '', null)
  ok('③ 既无明文也无引用 ⇒ 不添加任何字段', Object.keys(r).length === 0)
}

{
  // ④ 网页云端模式（同时注入 __YFE_WEB__ 与 __YFE_PORTABLE__）必须先判 WEB 走 webVault，不能打便携 /api/vault/*
  const prevWin = (globalThis as unknown as { window?: unknown }).window
  const prevFetch = globalThis.fetch
  let fetchedUrl = ''
  globalThis.fetch = (async (input: unknown) => {
    fetchedUrl = String(input)
    return { ok: false, status: 404, json: async () => ({ ok: false, error: '接口不存在' }) } as unknown as Response
  }) as typeof fetch
  try {
    ;(globalThis as unknown as { window: Record<string, unknown> }).window = { __YFE_WEB__: true, __YFE_PORTABLE__: { apiBase: '' } }
    ok('④ 网页云端（WEB+PORTABLE）适配器选 webVault 而非 portableVault', vaultApi() === webVault)
    let resolveErr = ''
    try { await resolveSecretForRequest('vault:ai:p1') } catch (e) { resolveErr = e instanceof Error ? e.message : String(e) }
    ok('④ 网页云端取密不请求 /api/vault/resolve', fetchedUrl === '' && resolveErr.includes('IndexedDB'), `${fetchedUrl} | ${resolveErr}`)

    ;(globalThis as unknown as { window: Record<string, unknown> }).window = { __YFE_PORTABLE__: { apiBase: '' } }
    ok('④ 纯便携（仅 PORTABLE）适配器仍选 portableVault', vaultApi() === portableVault)
    const st = await portableVault.status()
    ok('④ 便携服务 404 JSON 不伪装成解密失败，透传服务报错', st.locked === true && st.reason === '接口不存在', JSON.stringify(st))
  } finally {
    globalThis.fetch = prevFetch
    if (prevWin === undefined) delete (globalThis as unknown as { window?: unknown }).window
    else (globalThis as unknown as { window?: unknown }).window = prevWin
  }
}

console.log(`\n———— vaultStoreSecret：${pass} 通过 / ${fail} 失败 ————`)
if (fail > 0) process.exit(1)
