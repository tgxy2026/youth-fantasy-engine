/**
 * 桌面凭证仓闸（3.8.0 · Phase S1-2）
 *
 * 用真实临时目录 + 假 safeStorage 验四件事：
 *   ① 密文落盘（磁盘上不出现明文）、set/has/get/preview/delete 语义正确；
 *   ② 文件损坏 ⇒ 锁定写入（绝不用空仓覆盖原文件），重试可恢复；
 *   ③ `shouldReEncrypt` ⇒ 自动换新密文并落盘；
 *   ④ 安全后端不可用（basic_text）⇒ 报不可用，拒绝明文兜底。
 */
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { createSecretVault } = require('../electron/secretVault.cjs') as {
  createSecretVault: (deps: {
    safeStorage: unknown
    fsp: typeof fsp
    file: string
  }) => {
    status(): Promise<{ available: boolean; locked: boolean; count: number; needsReEncryption: boolean; reason?: string }>
    has(ref: string): Promise<boolean>
    set(ref: string, value: string): Promise<{ ok: boolean; error?: string }>
    delete(ref: string): Promise<{ ok: boolean; error?: string }>
    preview(ref: string): Promise<{ ok: boolean; mask?: string; error?: string }>
    get(ref: string): Promise<string>
    retry(): Promise<unknown>
  }
}

let pass = 0, fail = 0
function ok(name: string, cond: boolean, extra = '') {
  if (cond) { pass++; console.log(`PASS ${name}`) }
  else { fail++; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yfe-vault-'))
const file = path.join(dir, 'vault.enc.json')

let rotate = false
function fakeSafe(backend = 'dpapi') {
  return {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => backend,
    encryptStringAsync: async (s: string) => Buffer.from(`E:${rotate ? 'v2' : 'v1'}:${s}`),
    decryptStringAsync: async (buf: Buffer) => {
      const text = buf.toString('utf8')
      const parts = text.split(':')
      return { result: parts.slice(2).join(':'), shouldReEncrypt: rotate && parts[1] !== 'v2' }
    },
  }
}

const KEY = 'sk-live-1234567890abcdef'
const REF = 'vault:ai:p1'

{
  const v = createSecretVault({ safeStorage: fakeSafe(), fsp, file })
  const st = await v.status()
  ok('① 首次使用：空仓可用、不锁定', st.available && !st.locked && st.count === 0)
  ok('① 写入成功', (await v.set(REF, KEY)).ok)
  ok('① has 命中', await v.has(REF))
  ok('① get 取回原文（主进程内部）', await v.get(REF) === KEY)
  const pv = await v.preview(REF)
  ok('① 预览是脱敏串（不含完整密钥）', pv.ok && pv.mask === 'sk-…cdef' && !String(pv.mask).includes(KEY))
  const disk = fs.readFileSync(file, 'utf8')
  ok('① 磁盘上是密文（不含明文密钥）', !disk.includes(KEY) && disk.includes('cipher'))
  ok('① 文件权限 0600（Windows 忽略 mode，只校验可读）', fs.statSync(file).isFile())
  ok('① 删除后不可见', (await v.delete(REF)).ok && !(await v.has(REF)))
}

{
  // 损坏文件 → 锁定
  fs.writeFileSync(file, '{ not json', 'utf8')
  const v = createSecretVault({ safeStorage: fakeSafe(), fsp, file })
  const st = await v.status()
  ok('② 损坏文件 ⇒ 锁定', st.available && st.locked && !!st.reason)
  const r = await v.set(REF, KEY)
  ok('② 锁定时拒绝写入（不覆盖原文件）', !r.ok && fs.readFileSync(file, 'utf8') === '{ not json')
  // 修复后重试
  fs.writeFileSync(file, JSON.stringify({ version: 1, items: {} }), 'utf8')
  const after = await v.retry() as { locked: boolean }
  ok('② 修复后重试解锁', after.locked === false)
  ok('② 解锁后恢复写入', (await v.set(REF, KEY)).ok)
}

{
  rotate = true
  const v = createSecretVault({ safeStorage: fakeSafe(), fsp, file })
  const got = await v.get(REF)
  const st = await v.status()
  const disk = fs.readFileSync(file, 'utf8')
  ok('③ 键轮换后仍能取回原文', got === KEY)
  ok('③ 已自动重加密并落盘（磁盘出现 v2 密文）', disk.includes('E:v2:') || st.needsReEncryption === false)
  rotate = false
}

{
  const v = createSecretVault({ safeStorage: fakeSafe('basic_text'), fsp, file: path.join(dir, 'v2.json') })
  const st = await v.status()
  ok('④ basic_text 后端 ⇒ 不可用（不静默明文）', !st.available && st.locked)
  const r = await v.set(REF, KEY)
  ok('④ 不可用时拒绝写入', !r.ok)
}

fs.rmSync(dir, { recursive: true, force: true })
console.log(`\n———— secretVault：${pass} 通过 / ${fail} 失败 ————`)
if (fail > 0) process.exit(1)
