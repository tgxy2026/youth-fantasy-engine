/**
 * 保存配置时的凭证收口（Phase S1-2/S1-3）
 *
 * Node 环境没有 IndexedDB / safeStorage：必须**保持旧行为**（不抛错、不清明文），
 * 否则整套单测与服务端脚本都会因为「凭证仓不可用」而无法保存配置。
 * 已有引用且本次没填新值 ⇒ 保留引用与掩码，不把配置改成空。
 */
import { stashSecret } from '../src/lib/vault/storeSecret'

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

console.log(`\n———— vaultStoreSecret：${pass} 通过 / ${fail} 失败 ————`)
if (fail > 0) process.exit(1)
