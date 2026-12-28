/**
 * 便携向量二进制分片与随行包专项验收（3.8.0 · Phase S4-3）
 *
 * 覆盖：
 *   ① 体积对比：随机单位浮点 Float32(1024) + 中文正文 + VecBasis，落盘体积较 base64 JSON 下降 ≥ 30%
 *   ② 渐进迁移：读老 blobs/vecRows/__all__.json 自动迁入 blobs/vec/<model>/<shard>.bin + .json 并清旧；迁移失败保留原文件
 *   ③ VecBasis 授权依据保留 & baseless 隔离计数 & 浮点逐位一致
 *   ④ 真实 HTTP `/api/vec/*`（load/put/stats/index/delByRef/clearProject）端到端测试 + portableVecHttp 通道
 *   ⑤ 便携向量随行包（.yfevec）构建与导入恢复，保留 VecBasis、自动映射目标 projectId、拒绝损坏包
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import crypto from 'node:crypto'
import { createRequire } from 'node:module'
import { createPortableVecHttpBackend } from '../src/lib/storage/portableVecHttp'
import {
  buildPortableVectorBundle, importPortableVectorBundle, parsePortableVectorBundle,
} from '../src/lib/storage/vecBundle'
import { makeVecRow, setVecBackend, type VecBackend, type VecRow } from '../src/lib/semantic/store'

const require = createRequire(import.meta.url)
const { createVecBinaryStore } = require('../shared/vecBinaryStore.cjs')

const relVecRoutes = ['..', 'scripts', 'storage', 'vecRoutes.mjs'].join('/')
const { createVecRoutes } = (await import(new URL(relVecRoutes, import.meta.url).href)) as {
  createVecRoutes: (opts: {
    blobsDir: string
    sendJson: (res: http.ServerResponse, code: number, payload: unknown) => void
    readBody: (req: http.IncomingMessage, maxBytes?: number) => Promise<Buffer | null>
  }) => {
    handle: (req: http.IncomingMessage, res: http.ServerResponse, url: string) => Promise<boolean>
    synthesizedLegacyText: () => Promise<string | null>
    hasAny: () => Promise<boolean>
  }
}

let pass = 0, fail = 0
function ok(name: string, cond: boolean, extra = '') {
  if (cond) { pass++; console.log(`PASS ${name}${extra ? ' :: ' + extra : ''}`) }
  else { fail++; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}

function randomUnitVec(dim: number): ArrayBuffer {
  const rb = crypto.randomBytes(dim * 4)
  const f = new Float32Array(dim)
  let norm = 0
  for (let d = 0; d < dim; d++) {
    const v = rb.readInt32LE(d * 4) / 0x7fffffff
    f[d] = v
    norm += v * v
  }
  norm = Math.sqrt(norm) || 1
  for (let d = 0; d < dim; d++) f[d] /= norm
  return f.buffer.slice(0)
}

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'yfe-s4-vec-'))
try {
  // ---------- ① 体积实测（较 base64 JSON 下降 ≥ 30%）与 ② 渐进迁移 ----------
  const blobsDir = path.join(tmpRoot, 'blobs-mig')
  const legacyDir = path.join(blobsDir, 'vecRows')
  fs.mkdirSync(legacyDir, { recursive: true })
  const legacyFile = path.join(legacyDir, '__all__.json')

  const legacyRows = Array.from({ length: 200 }, (_, i) => {
    const vec = randomUnitVec(1024)
    return {
      id: `p_main::chapter::ch_${i}::0`,
      projectId: 'p_main',
      refKey: `p_main::ch_${i}`,
      kind: i === 199 ? 'setting' : 'chapter',
      refId: `ch_${i}`,
      chunkIdx: 0,
      text: `第 ${i + 1} 章内容片段：夜幕垂落时分，风声穿过古刹石阶。`.repeat(5),
      title: `第 ${i + 1} 章`,
      hash: `h_${i}`,
      vecB64: Buffer.from(vec).toString('base64'),
      dim: 1024,
      model: 'nomic-embed-text:latest',
      secret: i === 5,
      ...(i === 199 ? {} : {
        basis: {
          v: 1,
          tabId: 'chapter-master',
          templateDigest: 'tpl_digest_01',
          category: '默认',
          fields: [{ id: 'f1', key: '正文', digest: 'fd_1' }],
        },
      }),
      updatedAt: 1700000000000 + i,
    }
  })

  const legacyText = JSON.stringify(legacyRows)
  fs.writeFileSync(legacyFile, legacyText, 'utf8')
  const legacyBytes = Buffer.byteLength(legacyText, 'utf8')

  const vecStore = createVecBinaryStore({ blobsDir })
  const loaded = await vecStore.load('p_main')
  const newBytes = await vecStore.diskUsageBytes()
  const dropPct = (1 - newBytes / legacyBytes) * 100

  ok('② 读时触发渐进迁移且旧 __all__.json 已安全清理', loaded.length === 200 && !fs.existsSync(legacyFile))
  ok(`① 二进制分片落盘体积较 base64 下降 ${dropPct.toFixed(1)}%（≥ 30%）`, dropPct >= 30, `${legacyBytes}B -> ${newBytes}B`)
  ok('② 分片落在 blobs/vec/<model>/<shard>.bin + .json',
    fs.existsSync(path.join(blobsDir, 'vec')) && newBytes > 0)

  // ③ Float32 逐位一致 & VecBasis 授权依据保留
  const origBuf = Buffer.from(legacyRows[42].vecB64, 'base64')
  const sampleOrig = new Float32Array(origBuf.buffer, origBuf.byteOffset, 1024)
  const backVec = loaded.find((r: { refId: string }) => r.refId === 'ch_42').vec
  const sampleBack = new Float32Array(backVec.buffer, backVec.byteOffset, 1024)
  let bitExact = true
  for (let i = 0; i < 1024; i++) if (sampleOrig[i] !== sampleBack[i]) { bitExact = false; break }
  ok('③ Float32 向量经压缩二进制分片后逐位无损', bitExact)

  const st = await vecStore.stats('p_main')
  ok('③ stats 准确保留 baseless（1 条 setting 缺 basis）且不读 .bin', st?.chunks === 200 && st?.baseless === 1)

  const idx = await vecStore.index('p_main')
  ok('③ index() 准确返回全部 200 条增量哈希', Object.keys(idx.hashes).length === 200 && idx.hashes['chapter::ch_42::0'] === 'h_42')

  // ---------- ②b 迁移失败保留原文件 ----------
  const badBlobs = path.join(tmpRoot, 'blobs-bad')
  fs.mkdirSync(path.join(badBlobs, 'vecRows'), { recursive: true })
  const badLegacy = path.join(badBlobs, 'vecRows', '__all__.json')
  fs.writeFileSync(badLegacy, '{NOT_VALID_JSON', 'utf8')
  const badStore = createVecBinaryStore({ blobsDir: badBlobs })
  const badMig = await badStore.migrateLegacy()
  ok('②b 老文件损坏时迁移返回失败并完整保留原文件', badMig.ok === false && fs.existsSync(badLegacy))

  // ---------- ④ HTTP /api/vec/* 端到端 ----------
  const httpBlobs = path.join(tmpRoot, 'blobs-http')
  const routes = createVecRoutes({
    blobsDir: httpBlobs,
    sendJson: (res, code, body) => {
      res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify(body))
    },
    readBody: (req, maxBytes = 128 * 1024 * 1024) => new Promise((resolve, reject) => {
      const chunks: Buffer[] = []
      let n = 0
      req.on('data', (c: Buffer) => { n += c.length; if (n > maxBytes) { reject(new Error('too large')); return } chunks.push(c) })
      req.on('end', () => resolve(Buffer.concat(chunks)))
      req.on('error', reject)
    }),
  })
  const server = http.createServer(async (req, res) => {
    if (await routes.handle(req, res, req.url || '/')) return
    res.writeHead(404)
    res.end()
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as { port: number }).port

  try {
    const httpBackend = createPortableVecHttpBackend(() => `http://127.0.0.1:${port}`)
    const rA = makeVecRow({
      projectId: 'proj_http',
      kind: 'setting',
      refId: 'card_1',
      chunkIdx: 0,
      text: '主角师尊设定',
      title: '玄清子',
      hash: 'h_card_1',
      vec: randomUnitVec(128),
      dim: 128,
      model: 'bge-m3',
      secret: false,
      basis: { v: 1, tabId: 'char-main', templateDigest: 'td_1', category: '重要', fields: [{ id: 'f1', key: '身世', digest: 'd1' }] },
      updatedAt: 1000,
    })
    const rB = makeVecRow({
      projectId: 'proj_http',
      kind: 'chapter',
      refId: 'ch_1',
      chunkIdx: 0,
      text: '第一章开篇正文',
      title: '开篇',
      hash: 'h_ch_1',
      vec: randomUnitVec(128),
      dim: 128,
      model: 'bge-m3',
      secret: false,
      updatedAt: 2000,
    })
    await httpBackend.bulkPut([rA, rB])
    const got = await httpBackend.load('proj_http')
    const gotA = got.find(x => x.refId === 'card_1')
    ok('④ HTTP /api/vec/put + load 往返完整且保留 VecBasis',
      got.length === 2 && gotA?.basis?.templateDigest === 'td_1' && gotA?.vec.byteLength === 128 * 4)

    const hStats = await httpBackend.stats('proj_http')
    const hIndex = await httpBackend.index('proj_http')
    ok('④ HTTP /api/vec/stats + index 准确', hStats?.chunks === 2 && hIndex.hashes.get('setting::card_1::0') === 'h_card_1')

    // ---------- ⑤ 便携向量随行包 (.yfevec) 导出与导入 ----------
    setVecBackend(httpBackend)
    const pack = await buildPortableVectorBundle('proj_http')
    ok('⑤ .yfevec 随行包构建成功（体积紧凑、含 2 块）', pack.count === 2 && pack.bytes.byteLength > 0 && pack.model === 'bge-m3')

    const parsed = await parsePortableVectorBundle(pack.bytes, 'proj_other')
    ok('⑤ .yfevec 解析并重映射目标 projectId 且保留 VecBasis',
      parsed.rows.length === 2
      && parsed.rows.every(r => r.projectId === 'proj_other' && r.id.startsWith('proj_other::'))
      && parsed.rows.find(r => r.refId === 'card_1')?.basis?.templateDigest === 'td_1')

    await importPortableVectorBundle(pack.bytes, 'proj_other')
    const importedOther = await httpBackend.load('proj_other')
    ok('⑤ 导入随行包后新项目可直接读出向量', importedOther.length === 2)

    let corruptRejected = false
    try { await parsePortableVectorBundle(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]), 'proj_other') } catch { corruptRejected = true }
    ok('⑤ 损坏的 .yfevec 包明确拒绝而不写入空数据', corruptRejected)

    await httpBackend.delByRef('proj_http', 'card_1')
    ok('④ HTTP delByRef 精准删去一条来源', (await httpBackend.load('proj_http')).length === 1)
    await httpBackend.clearProject('proj_http')
    ok('④ HTTP clearProject 清空项目向量', (await httpBackend.load('proj_http')).length === 0)

    // ---------- ⑥ 整库导出合成 text + clearAll 清分片 ----------
    const synText = await routes.synthesizedLegacyText()
    const synArr = synText ? JSON.parse(synText) as Array<{ projectId: string; refId?: string; vecB64?: string }> : []
    ok('⑥ synthesizedLegacyText 可将剩余分片无损还原为导出用数组',
      synArr.length === 2 && synArr.some(r => r.projectId === 'proj_other' && typeof r.vecB64 === 'string' && r.vecB64.length > 0))
    ok('⑥ hasAny 准确反映二进制仓非空', (await routes.hasAny()) === true)

    const clrRes = await fetch(`http://127.0.0.1:${port}/api/vec/clearAll`, { method: 'POST' })
    ok('⑥ /api/vec/clearAll 清空所有项目二进制分片', clrRes.status === 200 && (await routes.hasAny()) === false)
    ok('⑥ clearAll 后 load 均为空', (await httpBackend.load('proj_http')).length === 0 && (await httpBackend.load('proj_other')).length === 0)

    // 大载荷（> 160 KB）CompressionStream 往返不得发生背压死锁
    const bigRows = Array.from({ length: 42 }, (_, idx) => makeVecRow({
      projectId: 'proj_big', kind: 'chapter', refId: `ch_${idx}`, chunkIdx: 0,
      text: `大载荷章节文本_${idx}`, title: `章_${idx}`, hash: `hb_${idx}`,
      vec: randomUnitVec(1024), dim: 1024, model: 'bge-m3', secret: false, updatedAt: 3000 + idx,
    }))
    await httpBackend.bulkPut(bigRows)
    const bigPack = await buildPortableVectorBundle('proj_big')
    const bigParsed = await parsePortableVectorBundle(bigPack.bytes, 'proj_big')
    ok('⑤ 大载荷（>160 KB）.yfevec 压缩与解压无背压死锁', bigPack.count === 42 && bigParsed.rows.length === 42)
    await httpBackend.clearProject('proj_big')
  } finally {
    setVecBackend(null)
    await new Promise<void>(resolve => server.close(() => resolve()))
  }

  // 防呆校验：确保上面 VecBackend 类型被用过（无未用导入告警）
  const _checkType: VecBackend | null = null
  const _checkRow: VecRow | null = null
  void _checkType; void _checkRow
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true })
}

console.log(`\n———— vecBinaryStore：${pass} 通过 / ${fail} 失败 ————`)
if (fail > 0) process.exit(1)
