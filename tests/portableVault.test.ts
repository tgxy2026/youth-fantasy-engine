/**
 * 便携凭证仓闸（3.8.0 · Phase S1-2）
 *
 * 验：默认免密的独立文件、set/preview/get/delete、损坏锁写、写入失败不更新内存。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { createPortableVault } = require('../scripts/storage/portableVault.mjs') as {
  createPortableVault: (deps: { dataDir: string }) => {
    status(): { available: boolean; locked: boolean; count: number; reason?: string }
    has(ref: string): boolean
    set(ref: string, value: string): { ok: boolean; error?: string }
    delete(ref: string): { ok: boolean; error?: string }
    preview(ref: string): { ok: boolean; mask?: string; error?: string }
    get(ref: string): string
    file: string
  }
}

let pass = 0, fail = 0
function ok(name: string, cond: boolean, extra = '') {
  if (cond) { pass++; console.log(`PASS ${name}`) }
  else { fail++; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yfe-pvault-'))
const REF = 'vault:search'
const KEY = 'search-key-abcdef123456'

{
  const v = createPortableVault({ dataDir: dir })
  ok('① 首次可用且为空', v.status().available && !v.status().locked && v.status().count === 0)
  ok('① 独立文件路径在 data 目录', v.file === path.join(dir, '.vault.local.json'))
  ok('① 写入成功', v.set(REF, KEY).ok)
  ok('① has / get / preview 正确',
    v.has(REF) && v.get(REF) === KEY && v.preview(REF).mask === 'sea…3456')
  const disk = JSON.parse(fs.readFileSync(v.file, 'utf8')) as { protection: string; items: Record<string, { value: string }> }
  ok('① 免密模式显式标记（不伪装加密）', disk.protection === 'none' && disk.items[REF]?.value === KEY)
  ok('① 删除后不可见', v.delete(REF).ok && !v.has(REF))
}

{
  fs.writeFileSync(path.join(dir, '.vault.local.json'), '{bad', 'utf8')
  const v = createPortableVault({ dataDir: dir })
  ok('② 损坏 ⇒ 锁定', v.status().locked && !!v.status().reason)
  ok('② 锁定时拒绝写入且不改原文件',
    !v.set(REF, KEY).ok && fs.readFileSync(v.file, 'utf8') === '{bad')
}

{
  // 写失败不更新内存：把 dataDir 换成一个「文件」占位，mkdir 必失败
  const blocker = path.join(dir, 'blocked')
  fs.writeFileSync(blocker, 'x', 'utf8')
  const v = createPortableVault({ dataDir: path.join(blocker, 'sub') })
  const r = v.set(REF, KEY)
  ok('③ 写盘失败返回 ok:false', !r.ok)
  ok('③ 失败后内存里也没有这条（不会假装保存）', !v.has(REF))
}

fs.rmSync(dir, { recursive: true, force: true })
console.log(`\n———— portableVault：${pass} 通过 / ${fail} 失败 ————`)
if (fail > 0) process.exit(1)
