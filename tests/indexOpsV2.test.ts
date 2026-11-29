/**
 * StoreOps v2 可选分页 + FTS5 + 真实消费链路验收（3.8.0 · Phase S4-2）
 *
 * 覆盖：
 *   ① Portable HTTP 真实服务（/api/index/status|query|count|fts|rebuild）端到端测试
 *   ② withSidecar 非外置表透传 queryPage/countByIndex/searchFts；外置表拒走索引回落
 *   ③ indexFallback 优雅回落：IDB/内存无索引后端不抛错、排序与游标连续、支持双字中文检索
 *   ④ 真实消费路径：listProjectAiRunsPage（aiRuns 台账分页）与 searchChaptersByFts（章节 FTS5 检索）
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { createRequire } from 'node:module'
import { withSidecar, type SidecarApi } from '../src/lib/storage/sidecar'
import type { FtsSearchQuery, StoreOps, StorePageQuery } from '../src/lib/storage/storeOps'
import { countStoreByIndex, queryStorePage, searchStoreFts } from '../src/lib/storage/indexFallback'
import * as db from '../src/lib/db'
import { setStoreOps } from '../src/lib/db'
import { searchChaptersFtsQuick } from '../src/lib/search/search'

const relIndexRoutes = ['..', 'scripts', 'storage', 'indexRoutes.mjs'].join('/')
const { createPortableIndex } = (await import(new URL(relIndexRoutes, import.meta.url).href)) as {
  createPortableIndex: (opts: {
    dataDir: string
    cacheRoot?: string
    schema: unknown
    getSource: () => { revision: string; loadStores: () => Record<string, unknown[]> | null }
    sendJson: (res: http.ServerResponse, code: number, payload: unknown) => void
    readBody: (req: http.IncomingMessage, maxBytes?: number) => Promise<Buffer | null>
  }) => {
    handle: (req: http.IncomingMessage, res: http.ServerResponse, url: string) => Promise<boolean>
    close: () => void
  }
}

const require = createRequire(import.meta.url)
const STORE_SCHEMA = require('../shared/storeSchema.json')
const { createV3Store } = require('../shared/v3Store.cjs')

let pass = 0, fail = 0
function ok(name: string, cond: boolean, extra = '') {
  if (cond) { pass++; console.log(`PASS ${name}`) }
  else { fail++; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}

async function reqJson(port: number, method: string, route: string, body?: unknown) {
  const res = await fetch(`http://127.0.0.1:${port}${route}`, {
    method,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  })
  return { status: res.status, json: (await res.json()) as Record<string, unknown> }
}

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'yfe-s4-v2ops-'))
try {
  // ---------- ① Portable HTTP 真实 /api/index/* 探针 ----------
  const dataDir = path.join(tmpRoot, 'portable-data')
  const cacheDir = path.join(tmpRoot, 'portable-cache')
  const v3 = createV3Store({ dir: path.join(dataDir, 'data-v3'), schema: STORE_SCHEMA })

  const runs = Array.from({ length: 120 }, (_, i) => ({
    id: `run_${String(i).padStart(3, '0')}`,
    projectId: i % 3 === 0 ? 'p_other' : 'p1',
    kind: 'continue',
    title: `调用 #${i}`,
    status: 'done',
    startedAt: 1700000000000 + i * 1000,
    finishedAt: 1700000002000 + i * 1000,
    error: '',
    calls: [],
    candidates: [],
  }))
  const chapters = [
    { id: 'c1', projectId: 'p1', volumeId: 'v1', title: '第一章 破晓', summary: '青铜古殿苏醒', content: '少年在雨夜拾起一枚古老符文。', order: 0, wordCount: 16, updatedAt: 1 },
    { id: 'c2', projectId: 'p1', volumeId: 'v1', title: '第二章 剑鸣', summary: '', content: '剑鸣响彻云霄，苍穹裂开一道光。', order: 1, wordCount: 16, updatedAt: 2 },
  ]
  await v3.migrateFromV2(JSON.stringify({
    app: 'youth-fantasy-engine',
    kind: 'portable-data',
    fileVersion: 2,
    savedAt: Date.now(),
    stores: { projects: [{ id: 'p1', name: '测试书' }], aiRuns: runs, chapters },
  }))

  const pIndex = createPortableIndex({
    dataDir,
    cacheRoot: cacheDir,
    schema: STORE_SCHEMA,
    getSource: () => ({ revision: v3.currentRevision() || '', loadStores: () => v3.assemble()?.data?.stores ?? null }),
    sendJson: (res: http.ServerResponse, code: number, payload: unknown) => {
      res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify(payload))
    },
    readBody: (req: http.IncomingMessage, maxBytes = 1024 * 1024) => new Promise((resolve, reject) => {
      const chunks: Buffer[] = []
      let total = 0
      req.on('data', (c: Buffer) => {
        total += c.length
        if (total > maxBytes) { reject(new Error('too large')); return }
        chunks.push(c)
      })
      req.on('end', () => resolve(Buffer.concat(chunks)))
      req.on('error', reject)
    }),
  })

  const server = http.createServer(async (req, res) => {
    if (await pIndex.handle(req, res, req.url || '/')) return
    res.writeHead(404)
    res.end()
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as { port: number }).port

  try {
    const st1 = await reqJson(port, 'GET', '/api/index/status')
    ok('① 便携 /api/index/status 可达', st1.status === 200 && st1.json.available === true)

    // 首次 query 自动触发 ensureSynced 建库
    const q1 = await reqJson(port, 'POST', '/api/index/query', {
      store: 'aiRuns',
      query: { index: 'projectId', value: 'p1', orderBy: 'startedAt', order: 'desc', limit: 30 },
    })
    const res1 = q1.json.result as { items: { id: string; startedAt: number }[]; total: number; nextCursor: string | null; hasMore: boolean }
    ok('① 便携 /api/index/query 返回分页结果与总数', q1.status === 200 && res1.total === 80 && res1.items.length === 30 && res1.hasMore)

    const q2 = await reqJson(port, 'POST', '/api/index/query', {
      store: 'aiRuns',
      query: { index: 'projectId', value: 'p1', orderBy: 'startedAt', order: 'desc', after: res1.nextCursor, limit: 30 },
    })
    const res2 = q2.json.result as { items: { id: string; startedAt: number }[]; hasMore: boolean }
    ok('① 便携游标翻页严格递减无重叠', res2.items.length === 30 && res1.items[29].startedAt > res2.items[0].startedAt && res2.hasMore)

    const cnt = await reqJson(port, 'POST', '/api/index/count', { store: 'aiRuns', index: 'projectId', value: 'p1' })
    ok('① 便携 /api/index/count 精确计数', cnt.status === 200 && cnt.json.count === 80)

    const fts = await reqJson(port, 'POST', '/api/index/fts', { projectId: 'p1', query: '古老符文', stores: ['chapters'] })
    const hits = (fts.json.hits || []) as { pk: string }[]
    ok('① 便携 /api/index/fts 命中目标章', fts.status === 200 && hits.some(h => h.pk === 'c1'))

    const fts2 = await reqJson(port, 'POST', '/api/index/fts', { projectId: 'p1', query: '剑鸣', stores: ['chapters'] })
    ok('① 便携 /api/index/fts 中文双字命中', fts2.status === 200 && ((fts2.json.hits || []) as { pk: string }[]).some(h => h.pk === 'c2'))

    const reb = await reqJson(port, 'POST', '/api/index/rebuild', {})
    ok('① 便携 /api/index/rebuild 手动全量重建成功', reb.status === 200 && reb.json.ok === true)

    // ---------- ② withSidecar + ④ 真实业务消费（通过便携 HTTP 代理包装） ----------
    const baseViaHttp: StoreOps = {
      async getAll<T>(store: string): Promise<T[]> {
        const s = v3.assemble()?.data?.stores?.[store] || []
        return s as T[]
      },
      async get<T>(store: string, key: string): Promise<T | undefined> {
        const s = (v3.assemble()?.data?.stores?.[store] || []) as Record<string, unknown>[]
        return s.find(r => r.id === key || r.key === key) as T | undefined
      },
      async put() { /* 只读测试 */ },
      async del() { /* 只读测试 */ },
      async getAllByIndex<T>(store: string, indexName: string, value: unknown): Promise<T[]> {
        const s = (v3.assemble()?.data?.stores?.[store] || []) as Record<string, unknown>[]
        return s.filter(r => r[indexName] === value) as T[]
      },
      async bulkPut() { /* 只读测试 */ },
      async bulkDel() { /* 只读测试 */ },
      async queryPage<T>(store: string, query: StorePageQuery) {
        const r = await reqJson(port, 'POST', '/api/index/query', { store, query })
        return r.json.result as { items: T[]; total: number; nextCursor: string | null; hasMore: boolean }
      },
      async countByIndex(store: string, indexName: string, value: unknown) {
        const r = await reqJson(port, 'POST', '/api/index/count', { store, index: indexName, value })
        return Number(r.json.count)
      },
      async searchFts(query: FtsSearchQuery) {
        const r = await reqJson(port, 'POST', '/api/index/fts', query)
        return (r.json.hits || []) as { store: string; pk: string; projectId: string; tabId: string; title: string; snippet: string }[]
      },
    }
    const noopSidecar: SidecarApi = {
      async read() { return undefined },
      async write() { return true },
      async remove() { return true },
      async listIds() { return [] },
    }
    const wrapped = withSidecar(baseViaHttp, noopSidecar, { backupPayloads: { layout: 'per-id', keyField: 'id' } })
    const wp = await wrapped.queryPage!('aiRuns', { index: 'projectId', value: 'p1', orderBy: 'startedAt', order: 'desc', limit: 10 })
    ok('② withSidecar 透传非外置表 queryPage', wp.total === 80 && wp.items.length === 10)
    let sidecarThrew = false
    try { await wrapped.queryPage!('backupPayloads', { limit: 10 }) } catch { sidecarThrew = true }
    ok('② withSidecar 拒绝外置表走索引分页', sidecarThrew)

    // 切 db ops 到 wrapped 跑真实消费路径
    setStoreOps(wrapped)
    db.setCurrentProject('p1')

    const ledger1 = await db.listProjectAiRunsPage('p1', { limit: 25 })
    const ledger2 = await db.listProjectAiRunsPage('p1', { after: ledger1.nextCursor, limit: 25 })
    ok('④ listProjectAiRunsPage（SQLite 链路）分页准确',
      ledger1.total === 80 && ledger1.items.length === 25 && ledger2.items.length === 25
      && ledger1.items[24].startedAt > ledger2.items[0].startedAt)

    const chHits = await db.searchChaptersByFts('p1', '青铜古殿')
    const quick = await searchChaptersFtsQuick('古老符文')
    ok('④ searchChaptersByFts + searchChaptersFtsQuick（FTS5 链路）命中并算出正文偏移',
      chHits.some(h => h.chapter.id === 'c1')
      && quick.some(q => q.chapterId === 'c1' && typeof q.matchAt === 'number' && q.matchAt >= 0))
  } finally {
    pIndex.close()
    await new Promise<void>(resolve => server.close(() => resolve()))
  }

  // ---------- ③ 无索引内存 / IDB 后端优雅回落 ----------
  const memoryNoIndexOps: StoreOps = {
    async getAll<T>(store: string): Promise<T[]> {
      if (store === 'aiRuns') return runs as unknown as T[]
      if (store === 'chapters') return chapters as unknown as T[]
      return []
    },
    async get<T>(store: string, key: string): Promise<T | undefined> {
      const all = await this.getAll<Record<string, unknown>>(store)
      return all.find(r => r.id === key) as T | undefined
    },
    async put() {},
    async del() {},
    async getAllByIndex<T>(store: string, indexName: string, value: unknown): Promise<T[]> {
      const all = await this.getAll<Record<string, unknown>>(store)
      return all.filter(r => r[indexName] === value) as T[]
    },
    async bulkPut() {},
    async bulkDel() {},
  }
  const fb1 = await queryStorePage<{ id: string; startedAt: number }>(memoryNoIndexOps, 'aiRuns', {
    index: 'projectId', value: 'p1', orderBy: 'startedAt', order: 'desc', limit: 30,
  })
  const fb2 = await queryStorePage<{ id: string; startedAt: number }>(memoryNoIndexOps, 'aiRuns', {
    index: 'projectId', value: 'p1', orderBy: 'startedAt', order: 'desc', after: fb1.nextCursor, limit: 30,
  })
  ok('③ 无索引后端 queryStorePage 回落有序且游标连续',
    fb1.total === 80 && fb1.items.length === 30 && fb2.items.length === 30
    && fb1.items[29].startedAt > fb2.items[0].startedAt)
  ok('③ 无索引后端 countStoreByIndex 回落准确', (await countStoreByIndex(memoryNoIndexOps, 'aiRuns', 'projectId', 'p1')) === 80)
  const fbFts = await searchStoreFts(memoryNoIndexOps, { projectId: 'p1', query: '剑鸣', stores: ['chapters'] })
  ok('③ 无索引后端 searchStoreFts 回落可命中', fbFts.some(h => h.pk === 'c2'))

  setStoreOps(memoryNoIndexOps)
  const fbLedger = await db.listProjectAiRunsPage('p1', { limit: 15 })
  const fbQuick = await searchChaptersFtsQuick('剑鸣')
  ok('④ 消费函数在无索引后端同样正常回落不报错',
    fbLedger.total === 80 && fbLedger.items.length === 15 && fbQuick.some(q => q.chapterId === 'c2'))
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true })
}

console.log(`\n———— indexOpsV2：${pass} 通过 / ${fail} 失败 ————`)
if (fail > 0) process.exit(1)
