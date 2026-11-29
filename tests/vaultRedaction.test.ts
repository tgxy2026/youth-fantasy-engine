/**
 * 凭证脱敏与出口自检（3.8.0 · Phase S1-2）
 *
 * 掩码必须"看一眼知道是哪把钥匙"但**不能把钥匙说出来**；
 * 导出前自检要能认出残留在 JSON 里的 apiKey / password / secretKey。
 */
import { containsLikelyPlaintextKey, isSecretRef, maskSecret } from '../src/lib/vault/refs'

let pass = 0, fail = 0
function ok(name: string, cond: boolean, extra = '') {
  if (cond) { pass++; console.log(`PASS ${name}`) }
  else { fail++; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}

ok('① 长密钥保留首 3 + 末 4', maskSecret('sk-1234567890abcd') === 'sk-…abcd')
ok('① 短密钥一律全遮', maskSecret('short') === '••••' && maskSecret('') === '')
ok('① 掩码里不含完整密钥', !maskSecret('sk-1234567890abcd').includes('1234567890'))

ok('② 引用白名单只认 vault: 命名空间',
  isSecretRef('vault:ai:p1') && isSecretRef('vault:sync:webdav') && !isSecretRef('sk-123') && !isSecretRef('vault:'))

ok('③ 能认出导出包里的明文密钥',
  containsLikelyPlaintextKey('{"apiKey":"sk-1234567890"}')
  && containsLikelyPlaintextKey('{"password":"dav-pass"}')
  && containsLikelyPlaintextKey('{"secretKey":"s3-secret-12345678"}'))
ok('③ 空值 / 掩码 / 引用不算明文',
  !containsLikelyPlaintextKey('{"apiKey":""}')
  && !containsLikelyPlaintextKey('{"apiKey":"sk-…abcd"}')
  && !containsLikelyPlaintextKey('{"secretRef":"vault:ai:p1"}'))

console.log(`\n———— vaultRedaction：${pass} 通过 / ${fail} 失败 ————`)
if (fail > 0) process.exit(1)
