// ============ 4.0.3 · 轻量持久化基线 & 跨重启零假冲突 ============
import type { SyncRow, SyncStores } from '../src/lib/sync/syncCore'

const mem = new Map<string, string>()
;(globalThis as unknown as { localStorage: unknown }).localStorage = {
  getItem: (k: string) => (mem.has(k) ? mem.get(k)! : null),
  setItem: (k: string, v: string) => { mem.set(k, v) },
  removeItem: (k: string) => { mem.delete(k) },
  clear: () => mem.clear(),
  key: () => null,
  length: 0,
}

const {
  buildBaseHashes,
  buildStoresFingerprint,
  saveBaseState,
  loadBaseState,
  clearBaseState,
  hashSyncRecord,
} = await import('../src/lib/sync/syncBaseStore')
const { mergeCaches } = await import('../src/lib/sync/syncMerge')
const { resetTombs } = await import('../src/lib/sync/syncTombstone')

let pass = 0, fail = 0
function ok(name: string, cond: boolean, extra = '') {
  if (cond) { pass++; console.log(`PASS ${name}`) }
  else { fail++; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}

const KF = { chapters: 'id', cardRecords: 'id', projects: 'id' }

resetTombs()
mem.clear()

// ① 哈希忽略键序与顶层 updatedAt
{
  const a = { id: 'c1', title: '甲', content: '正文', updatedAt: 100 }
  const b = { content: '正文', updatedAt: 999, title: '甲', id: 'c1' }
  const c = { id: 'c1', title: '甲', content: '改了正文', updatedAt: 100 }
  ok('① hashSyncRecord 忽略键序与顶层 updatedAt', hashSyncRecord(a) === hashSyncRecord(b))
  ok('① hashSyncRecord 对实质改动敏感', hashSyncRecord(a) !== hashSyncRecord(c))
  const fpA = buildStoresFingerprint({ chapters: [a] }, KF)
  const fpB = buildStoresFingerprint({ chapters: [b] }, KF)
  const fpC = buildStoresFingerprint({ chapters: [c] }, KF)
  ok('① 指纹去重：仅 updatedAt/键序变化指纹不变', fpA === fpB && fpA !== fpC)
}

// ② 持久化往返 + 按槽位隔离
{
  const stores: SyncStores = { chapters: [{ id: 'c1', content: 'v1' }] }
  const hashes = buildBaseHashes(stores, KF)
  saveBaseState('dir::A', { rev: 3, remoteVersion: 'v-3', lastSyncedAt: 123456, hashes })
  const loadedA = loadBaseState('dir::A')
  const loadedB = loadBaseState('dir::B')
  ok('② 持久化基线可完整读回',
    loadedA?.rev === 3 && loadedA.remoteVersion === 'v-3' && loadedA.lastSyncedAt === 123456
    && loadedA.hashes.chapters?.c1 === hashes.chapters.c1)
  ok('② 不同目录槽位相互隔离', loadedB === null)
  clearBaseState('dir::A')
  ok('② clearBaseState 清理指定槽位', loadBaseState('dir::A') === null)
}

// ③ 核心场景：A 机 → B 机 → A 机重启（baseCache={} 但 persistedBaseHashes 存在）零假冲突
{
  resetTombs()
  const v1: SyncStores = { chapters: [{ id: 'c1', title: '一', content: '初稿', updatedAt: 10 } as SyncRow] }
  const v2: SyncStores = { chapters: [{ id: 'c1', title: '一', content: 'B机新稿', updatedAt: 20 } as SyncRow] }
  const baseHashes = buildBaseHashes(v1, KF)
  const conflicts: unknown[] = []
  const out = mergeCaches({}, v2, v1, {
    keyField: KF,
    isLocalOnly: () => false,
    baseHashes,
    onConflict: (c) => conflicts.push(c),
  })
  ok('🔴 ③ A→B→A 重启（无内存 baseCache）凭持久化哈希识别仅云端改动，直接采纳 B 机新稿',
    out.chapters?.[0]?.content === 'B机新稿', JSON.stringify(out.chapters))
  ok('🔴 ③ A→B→A 零假冲突', conflicts.length === 0, JSON.stringify(conflicts))
}

// ④ 真正的离线双改（A 机离线也改了同一正文）仍正确上报冲突且本机优先
{
  resetTombs()
  const v1: SyncStores = { chapters: [{ id: 'c1', title: '一', content: '初稿' } as SyncRow] }
  const localEdit: SyncStores = { chapters: [{ id: 'c1', title: '一', content: 'A机离线稿' } as SyncRow] }
  const serverEdit: SyncStores = { chapters: [{ id: 'c1', title: '一', content: 'B机在线稿' } as SyncRow] }
  const conflicts: unknown[] = []
  const out = mergeCaches({}, serverEdit, localEdit, {
    keyField: KF,
    isLocalOnly: () => false,
    baseHashes: buildBaseHashes(v1, KF),
    onConflict: (c) => conflicts.push(c),
  })
  ok('④ 真正双改仍本机优先并上报冲突',
    out.chapters?.[0]?.content === 'A机离线稿' && conflicts.length === 1,
    `${String(out.chapters?.[0]?.content)} / conflicts=${conflicts.length}`)
}

// ⑤ 安全防线：本机空库 + 残留持久化 baseHashes ⇒ 绝不能把云端整库误判为「全删」
{
  resetTombs()
  const v1: SyncStores = { chapters: [{ id: 'c1', content: '云端书1' } as SyncRow, { id: 'c2', content: '云端书2' } as SyncRow] }
  const out = mergeCaches({}, v1, {}, {
    keyField: KF,
    isLocalOnly: () => false,
    baseHashes: buildBaseHashes(v1, KF),
  })
  ok('🔴 ⑤ 本机整库为空时即使残留持久化 baseHashes 仍完整采纳云端数据',
    out.chapters?.length === 2, JSON.stringify(out.chapters))
}

// ⑥ 4.0.4：WebDAV / S3 slotKey 规范化（首尾斜杠/空白变化不丢失持久化基线）
{
  const { createWebdavTransport } = await import('../src/lib/sync/webdavTransport')
  const { createS3Transport } = await import('../src/lib/sync/s3Transport')
  const w1 = createWebdavTransport({ baseUrl: 'https://dav.example.com/dav/', remotePath: '/yfe/a.yfe', username: '', password: '' })
  const w2 = createWebdavTransport({ baseUrl: ' https://dav.example.com/dav ', remotePath: 'yfe/a.yfe ', username: '', password: '' })
  ok('⑥ 4.0.4 WebDAV slotKey 规范化首尾斜杠与空白', w1.slotKey === w2.slotKey, `${w1.slotKey} vs ${w2.slotKey}`)
  const s1 = createS3Transport({ endpoint: 'https://s3.example.com/', bucket: '/my-bucket/', objectKey: '/yfe/a.yfe', region: 'us-east-1', accessKey: '', secretKey: '' })
  const s2 = createS3Transport({ endpoint: ' https://s3.example.com ', bucket: 'my-bucket', objectKey: 'yfe/a.yfe ', region: 'us-east-1', accessKey: '', secretKey: '' })
  ok('⑥ 4.0.4 S3 slotKey 规范化首尾斜杠与空白', s1.slotKey === s2.slotKey, `${s1.slotKey} vs ${s2.slotKey}`)
}

// ⑦ 4.0.4：ensureInit() 拉取与云端一致后立即记指纹，syncNow() 不得无意义回推
{
  const { createCloudStore } = await import('../src/lib/sync/syncCore')
  const { createSyncCodec } = await import('../src/lib/sync/syncCodec')
  const code = 'test-404-key'
  const codec = createSyncCodec(code)
  const serverPayload = { projects: [{ id: 'p1', name: '云端新书', updatedAt: 100 }] }
  const enc = await codec.encryptObj(serverPayload)
  let pushCount = 0
  const events: string[] = []
  const prevWin = (globalThis as unknown as { window?: unknown }).window
  const prevDoc = (globalThis as unknown as { document?: unknown }).document
  ;(globalThis as unknown as { window: unknown }).window = {
    dispatchEvent: (e: { type?: string }) => { if (e?.type) events.push(e.type) },
    addEventListener: () => {},
  }
  ;(globalThis as unknown as { document: unknown }).document = {
    visibilityState: 'visible',
    addEventListener: () => {},
  }
  const cloud = createCloudStore({
    mode: 'file',
    slotKey: 'test::404',
    setCode() {},
    async pull() { return { status: 200, rev: 5, version: 'v5', enc } },
    async push() { pushCount++; return { status: 200, rev: 6, version: 'v6' } },
    startWatch() {},
    stopWatch() {},
  })
  cloud.onLocalSnapshot(async () => ({}))
  cloud.configure(code)
  const synced = await cloud.syncNow()
  ;(globalThis as unknown as { window?: unknown }).window = prevWin
  ;(globalThis as unknown as { document?: unknown }).document = prevDoc
  ok('⑦ 4.0.4 syncNow() 拉取新数据成功且不触发无意义回推', synced && pushCount === 0, `synced=${synced} pushCount=${pushCount}`)
  ok('⑦ 4.0.4 ensureInit() 合并远端新数据后派发 yfe:sync-data-updated', events.includes('yfe:sync-data-updated'), events.join(','))
}

console.log(`\n———— syncBaseStore：${pass} 通过 / ${fail} 失败 ————`)
if (fail) process.exit(1)
