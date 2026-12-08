// Caddy 压缩会把 /api/data 的强 ETag 改写成 "…-gzip"；客户端归一化后必须仍认得出同一版本。
import { normalizeEtag, validRevision } from '../src/lib/storage/portableEnv'

let pass = 0
let fail = 0
function ok(name: string, cond: boolean, extra = '') {
  if (cond) { pass++; console.log(`PASS ${name}`) }
  else { fail++; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}

const rev = `"yfe-${'a'.repeat(64)}"`

ok('强 ETag 原样保留', normalizeEtag(rev) === rev)
ok('弱 ETag 去掉 W/', normalizeEtag(`W/${rev}`) === rev)
ok('gzip 后缀还原为正文 revision', normalizeEtag(`${rev.slice(0, -1)}-gzip"`) === rev)
ok('zstd + 弱 ETag 同时还原', normalizeEtag(`W/${rev.slice(0, -1)}-zstd"`) === rev)
ok('缺失 ETag 返回 null', normalizeEtag(null) === null)
ok('非压缩后缀不被误删', normalizeEtag(`"yfe-${'a'.repeat(64)}-custom"`) !== rev)
ok('正文 revision 仍通过严格校验', validRevision(rev))
ok('压缩后缀本身不是合法 revision', !validRevision(`${rev.slice(0, -1)}-gzip"`))

console.log(`portableEtag: ${pass} passed, ${fail} failed`)
if (fail) process.exit(1)
