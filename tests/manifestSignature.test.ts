import assert from 'node:assert/strict'
import { test } from 'node:test'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { createRequire } from 'node:module'
import { canonicalManifestPayload, manifestToLatestRelease, parseVersionManifest } from '@/lib/app/versionManifest'

const require = createRequire(import.meta.url)
const { verifyManifestSignature, downloadInstaller } = require(path.resolve('electron/updateDownload.cjs'))

const baseManifest = {
  schema: 1,
  version: '4.0.6',
  releasedAt: '2026-12-24T12:00:00+08:00',
  channel: 'stable',
  minSupported: '',
  notesUrl: 'https://gitee.com/tgxy2026/youth-fantasy-engine/releases/tag/v4.0.6',
  webBuildId: 'v4.0.6+20261224120000',
  assets: [
    {
      kind: 'win-setup',
      name: '青春幻想引擎-Setup-4.0.6.exe',
      size: 123456,
      sha256: 'a'.repeat(64),
      url: 'https://example.com/setup.exe',
    },
  ],
}

test('canonicalManifestPayload 与 electron/updateDownload.cjs 口径一致', () => {
  const parsed = parseVersionManifest(baseManifest)
  assert.ok(parsed)
  const expected = JSON.stringify({
    schema: 1,
    version: '4.0.6',
    releasedAt: '2026-12-24T12:00:00+08:00',
    channel: 'stable',
    minSupported: '',
    webBuildId: 'v4.0.6+20261224120000',
    assets: baseManifest.assets,
  })
  assert.equal(canonicalManifestPayload(parsed), expected)
})

test('清单验签四态：无签名=unverified，篡改/错 keyId/畸形签名=invalid，合法签名=verified', () => {
  // 无签名 → 如实 unverified
  assert.equal(verifyManifestSignature(baseManifest), 'unverified')

  // 畸形签名 → invalid
  assert.equal(verifyManifestSignature({ ...baseManifest, signature: { alg: 'rsa', keyId: 'x', sig: 'bad' } }), 'invalid')
  assert.equal(verifyManifestSignature({ ...baseManifest, signature: 'not-an-object' }), 'invalid')

  // 错误 keyId → invalid
  assert.equal(
    verifyManifestSignature({
      ...baseManifest,
      signature: { alg: 'ed25519', keyId: 'wrong-key', sig: Buffer.alloc(64, 1).toString('base64') },
    }),
    'invalid',
  )

  // 用本机私钥签名（仅做内存验签，绝不打印私钥内容）
  const keyFile = 'F:\\软件项目\\青春幻想引擎\\.yfe-manifest-ed25519.pem'
  const pubMeta = JSON.parse(fs.readFileSync(path.resolve('electron/manifestPublicKey.json'), 'utf8'))
  if (fs.existsSync(keyFile)) {
    const privKey = crypto.createPrivateKey(fs.readFileSync(keyFile, 'utf8'))
    const payload = Buffer.from(canonicalManifestPayload(baseManifest), 'utf8')
    const sig = crypto.sign(null, payload, privKey).toString('base64')
    const signed = { ...baseManifest, signature: { alg: 'ed25519', keyId: pubMeta.keyId, sig } }

    assert.equal(verifyManifestSignature(signed), 'verified')

    // 篡改版本号 → invalid
    assert.equal(verifyManifestSignature({ ...signed, version: '4.0.7' }), 'invalid')
    // 篡改资产 sha256 → invalid
    assert.equal(
      verifyManifestSignature({
        ...signed,
        assets: [{ ...baseManifest.assets[0], sha256: 'b'.repeat(64) }],
      }),
      'invalid',
    )
    // 篡改下载直链 → invalid
    assert.equal(
      verifyManifestSignature({
        ...signed,
        assets: [{ ...baseManifest.assets[0], url: 'https://evil.example.com/setup.exe' }],
      }),
      'invalid',
    )
  }
})

test('验签失败时：manifestToLatestRelease 阻断下载直链，downloadInstaller 硬拒绝', async () => {
  const parsed = parseVersionManifest({
    ...baseManifest,
    signature: { alg: 'ed25519', keyId: 'bad', sig: 'bad' },
  })
  assert.ok(parsed)
  const rel = manifestToLatestRelease(parsed, 'invalid')
  assert.equal(rel.downloadUrl, '')
  assert.equal(rel.sha256, '')
  assert.equal(rel.manifestSignatureStatus, 'invalid')

  const badManifest = {
    ...baseManifest,
    signature: { alg: 'ed25519', keyId: 'wrong-key', sig: Buffer.alloc(64, 2).toString('base64') },
  }
  const res = await downloadInstaller({
    url: 'https://example.com/setup.exe',
    dir: os.tmpdir(),
    fileName: 'setup.exe',
    manifest: badManifest,
  })
  assert.equal(res.ok, false)
  assert.equal(res.reason, 'manifest-signature-invalid')

  // 4.0.6 审计回归：signatureMalformed 即使无 signature 字段也必须判 invalid
  assert.equal(verifyManifestSignature({ ...baseManifest, signatureMalformed: true }), 'invalid')
  // 非规范 base64（带非法尾随字符）必须判 invalid
  assert.equal(
    verifyManifestSignature({
      ...baseManifest,
      signature: { alg: 'ed25519', keyId: 'yfe-2026-12', sig: Buffer.alloc(64, 1).toString('base64') + '!' },
    }),
    'invalid',
  )
  // 无效清单不得透出不可信 body 或 notesUrl
  assert.equal(rel.body, '')
  assert.match(rel.releaseUrl, /gitee\.com/)

  // 合法签名清单与不匹配的下载地址/摘要组合时必须硬拒绝
  const keyFile = 'F:\\软件项目\\青春幻想引擎\\.yfe-manifest-ed25519.pem'
  const pubMeta = JSON.parse(fs.readFileSync(path.resolve('electron/manifestPublicKey.json'), 'utf8'))
  if (fs.existsSync(keyFile)) {
    const privKey = crypto.createPrivateKey(fs.readFileSync(keyFile, 'utf8'))
    const payload = Buffer.from(canonicalManifestPayload(baseManifest), 'utf8')
    const sig = crypto.sign(null, payload, privKey).toString('base64')
    const signed = { ...baseManifest, signature: { alg: 'ed25519', keyId: pubMeta.keyId, sig } }
    const mismatch = await downloadInstaller({
      url: 'https://attacker.example.com/evil.exe',
      dir: os.tmpdir(),
      fileName: 'evil.exe',
      expectedSha256: 'a'.repeat(64),
      manifest: signed,
    })
    assert.equal(mismatch.ok, false)
    assert.equal(mismatch.reason, 'manifest-signature-invalid')
  }
})
