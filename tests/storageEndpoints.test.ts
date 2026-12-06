// ============ 存储传输适配层（3.8.4 · C2/F5）============
//
// 覆盖 core 拆分后新纳入高风险扫描的四个薄适配层：
//   · desktopV3Endpoint / portableV3Endpoint：IPC 与 HTTP 的失败一律 ok:false，不抛；
//   · createV3Glue：未启用时跳过写盘，启用后 revision 与 ops 原样交给运行时；
//   · createPortableIndexOps：v3 未启用必须拒绝，成功后透传分页 / 计数 / FTS；
//   · desktopVault：缺少 preload 桥必须失败关闭，不把异常抛给界面。
import {
  desktopV3Endpoint,
  portableV3Endpoint,
} from '../src/lib/storage/v3Endpoint'
import { createV3Glue } from '../src/lib/storage/v3Glue'
import { createPortableIndexOps } from '../src/lib/storage/portableIndexHttp'
import { desktopVault } from '../src/lib/vault/desktopVault'

let pass = 0, fail = 0
function ok(name: string, cond: boolean, extra = '') {
  if (cond) { pass++; console.log(`PASS ${name}`) }
  else { fail++; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}

const g = globalThis as unknown as {
  window?: Record<string, unknown>
  fetch?: unknown
  XMLHttpRequest?: unknown
}

function fakeResponse(status: number, body: unknown) {
  return {
    status,
    ok: status >= 200 && status < 300,
    json: async () => body,
  }
}

type FetchCall = { url: string; init: RequestInit }
function installFetch(handler: (url: string, init: RequestInit) => unknown) {
  const calls: FetchCall[] = []
  g.fetch = async (url: string, init: RequestInit = {}) => {
    calls.push({ url, init })
    return handler(url, init)
  }
  return calls
}

const OPS = [{ t: 'put' as const, s: 'chapters', k: 'c1', v: { id: 'c1', text: '一' } }]

// ---------- ① 桌面 IPC 适配 ----------
{
  g.window = {}
  const ep = desktopV3Endpoint()
  ok('① 桌面端点声明支持同步写', ep.supportsSync === true)
  ok('① 缺少 preload 桥时异步写明确失败', (await ep.appendOps({ ops: OPS, expectRevision: null, savedAt: 1 })).error?.includes('不支持分域存储') === true)
  ok('① 缺少同步桥时同步写明确失败', ep.appendOpsSync?.({ ops: OPS, expectRevision: null, savedAt: 1 }).error?.includes('不支持同步写入') === true)
  ok('① 缺少 checkpoint 桥时明确失败', (await ep.checkpoint({ groups: [], coverSeq: 0, counts: {}, savedAt: 1, expectRevision: null })).error?.includes('不支持分域存储') === true)

  const seen: unknown[] = []
  g.window = {
    electronStore: {
      v3Ops: async (p: unknown) => { seen.push(p); return { ok: true, error: null, revision: 'r-1', endSeq: 2 } },
      v3OpsSync: (p: unknown) => { seen.push(p); return { ok: true, revision: 'r-2' } },
      v3Checkpoint: async (p: unknown) => { seen.push(p); return { ok: false, error: '冲突', conflict: true } },
    },
  }
  const ep2 = desktopV3Endpoint()
  const a = await ep2.appendOps({ ops: OPS, expectRevision: '"r-0"', savedAt: 2 })
  ok('① 异步写透传 revision / endSeq 并去掉 null error', a.ok && a.revision === 'r-1' && a.endSeq === 2 && !('error' in a))
  const s = ep2.appendOpsSync?.({ ops: OPS, expectRevision: null, savedAt: 3 })
  ok('① 同步写透传 revision', !!s && s.ok && s.revision === 'r-2')
  const c = await ep2.checkpoint({ groups: [], coverSeq: 0, counts: {}, savedAt: 4, expectRevision: null })
  ok('① checkpoint 保留 conflict 与错误说明', !c.ok && c.conflict === true && c.error === '冲突')
  ok('① 三次调用都直达 preload', seen.length === 3)
}

// ---------- ② 便携 HTTP 适配 ----------
{
  let calls = installFetch((url, _init) => {
    if (url.endsWith('/api/v2/ops')) return fakeResponse(200, { ok: true, revision: 'rev-http', endSeq: 7 })
    if (url.endsWith('/api/v2/checkpoint')) return fakeResponse(200, { ok: true, revision: 'rev-cp' })
    return fakeResponse(500, { ok: false, error: '未知端点' })
  })
  const ep = portableV3Endpoint(() => 'http://127.0.0.1:5199')
  const r = await ep.appendOps({ ops: OPS, expectRevision: '"rev-0"', savedAt: 10 })
  const headers = (calls[0].init.headers ?? {}) as Record<string, string>
  ok('② 便携异步写成功并透传 revision / endSeq', r.ok && r.revision === 'rev-http' && r.endSeq === 7)
  ok('② 有 expectRevision 时带 If-Match', headers['If-Match'] === '"rev-0"')
  ok('② 请求体只含 ops / savedAt（不带 expectRevision）',
    (() => { const b = JSON.parse(String(calls[0].init.body)); return b.ops?.length === 1 && b.savedAt === 10 && !('expectRevision' in b) })())

  const cp = await ep.checkpoint({ groups: [], coverSeq: 9, counts: { chapters: 1 }, savedAt: 11, expectRevision: null })
  const cpHeaders = (calls[1].init.headers ?? {}) as Record<string, string>
  ok('② checkpoint 成功且无 expectRevision 时不带 If-Match', cp.ok && !('If-Match' in cpHeaders))
  ok('② checkpoint 请求体保留覆盖声明',
    (() => { const b = JSON.parse(String(calls[1].init.body)); return b.coverSeq === 9 && b.counts.chapters === 1 })())

  calls = installFetch(() => fakeResponse(409, { ok: false, error: '数据已在另一处更新', revision: 'rev-other' }))
  const conflict = await ep.appendOps({ ops: OPS, expectRevision: '"rev-0"', savedAt: 1 })
  ok('② 409 收敛成 conflict（不抛）', !conflict.ok && conflict.conflict === true && conflict.revision === 'rev-other')

  calls = installFetch(() => fakeResponse(500, { ok: false, error: '磁盘只读' }))
  const failed = await ep.appendOps({ ops: OPS, expectRevision: null, savedAt: 1 })
  ok('② HTTP 500 带服务端错误说明', !failed.ok && failed.error === '磁盘只读')

  installFetch(() => { throw new Error('网络断开') })
  const broken = await ep.appendOps({ ops: OPS, expectRevision: null, savedAt: 1 })
  ok('② 网络异常收敛成 error 文本（不抛）', !broken.ok && broken.error === '网络断开')

  // 同步 XHR 只在关页路径使用：确认 open 的 async=false、If-Match 与状态码翻译
  const xhrCalls: { url?: string; async?: boolean; headers: Record<string, string>; body?: string }[] = []
  let nextXhr: { status: number; body: unknown } = { status: 200, body: { ok: true, revision: 'rev-sync', endSeq: 3 } }
  class FakeXHR {
    status = 0
    responseText = ''
    private meta: { url?: string; async?: boolean; headers: Record<string, string>; body?: string } = { headers: {} }
    open(_method: string, url: string, async: boolean) { this.meta.url = url; this.meta.async = async }
    setRequestHeader(k: string, v: string) { this.meta.headers[k] = v }
    send(body: string) {
      this.meta.body = body
      xhrCalls.push(this.meta)
      this.status = nextXhr.status
      this.responseText = JSON.stringify(nextXhr.body)
    }
  }
  g.XMLHttpRequest = FakeXHR
  const syncOk = ep.appendOpsSync?.({ ops: OPS, expectRevision: '"rev-0"', savedAt: 12 })
  ok('② 同步写成功且使用同步 XHR', !!syncOk && syncOk.ok && syncOk.revision === 'rev-sync')
  ok('② 同步 XHR 为 false（阻塞到服务返回）且带 If-Match',
    xhrCalls[0]?.async === false && xhrCalls[0]?.headers['If-Match'] === '"rev-0"')

  nextXhr = { status: 409, body: {} }
  const syncConflict = ep.appendOpsSync?.({ ops: OPS, expectRevision: null, savedAt: 1 })
  ok('② 同步 409 收敛成 conflict', !!syncConflict && !syncConflict.ok && syncConflict.conflict === true)

  nextXhr = { status: 503, body: {} }
  const syncFailed = ep.appendOpsSync?.({ ops: OPS, expectRevision: null, savedAt: 1 })
  ok('② 同步非 2xx 如实报 HTTP 状态', !!syncFailed && !syncFailed.ok && syncFailed.error === 'HTTP 503')

  nextXhr = { status: 200, body: { ok: false, error: '写入失败' } }
  const syncRejected = ep.appendOpsSync?.({ ops: OPS, expectRevision: null, savedAt: 1 })
  ok('② 同步响应 ok:false 不冒充成功', !!syncRejected && !syncRejected.ok && syncRejected.error === '写入失败')
}

// ---------- ③ 引擎胶水 ----------
{
  const ops: { ops: unknown[]; expectRevision: string | null }[] = []
  const revisions: string[] = []
  const errors: string[] = []
  const glue = createV3Glue({
    endpoint: {
      supportsSync: true,
      async appendOps(p) { ops.push({ ops: p.ops, expectRevision: p.expectRevision }); return { ok: true, revision: 'rev-glue', endSeq: 1 } },
      appendOpsSync() { return { ok: true, revision: 'rev-sync' } },
      async checkpoint() { return { ok: true } },
    },
    rowsOf: store => (store === 'chapters' ? [{ id: 'c1', projectId: 'p1', text: '一' }] : []),
    onRevision: rev => revisions.push(rev),
    onError: m => errors.push(m),
  })
  ok('③ 未启用时 flush / flushSync 均跳过', (await glue.flush()).skipped === true && glue.flushSync().skipped === true)
  ok('③ 未启用时 active=false', glue.active() === false)

  glue.start('"rev-load"')
  ok('③ start 后 active=true', glue.active() === true)
  glue.notePut('chapters', 'c1', { id: 'c1', projectId: 'p1', text: '改' })
  const flushed = await glue.flush()
  ok('③ flush 把 op 交给端点并回传 revision', flushed.ok && flushed.revision === 'rev-glue')
  ok('③ expectRevision 来自装载清单', ops[0]?.expectRevision === '"rev-load"')
  ok('③ 新 revision 回传给上层', revisions.includes('rev-glue'))

  glue.dispose()
  ok('③ dispose 后回到未启用（继续走整库老路径）', glue.active() === false)
  ok('③ dispose 后 flush 跳过', (await glue.flush()).skipped === true)
}

// ---------- ④ 便携索引通道 ----------
{
  g.window = { __YFE_PORTABLE__: { apiBase: 'http://127.0.0.1:5199' } }
  let flushed = 0
  const inactive = createPortableIndexOps({ isV3Active: () => false, flushPending: async () => { flushed++ } })
  let inactiveError = ''
  try { await inactive.queryPage('chapters', {} as never) } catch (e) { inactiveError = e instanceof Error ? e.message : String(e) }
  ok('④ v3 未启用时查询直接拒绝', inactiveError === 'v3 未启用' && flushed === 0)

  const calls = installFetch((url, _init) => {
    if (url.endsWith('/api/index/query')) return fakeResponse(200, { ok: true, result: { items: [{ id: 'c1' }], total: 1, nextCursor: null, hasMore: false } })
    if (url.endsWith('/api/index/count')) return fakeResponse(200, { ok: true, count: 3 })
    if (url.endsWith('/api/index/fts')) return fakeResponse(200, { ok: true, hits: [{ store: 'chapters', pk: 'c1', projectId: 'p1', tabId: '', title: '第一章', snippet: '一' }] })
    return fakeResponse(500, { ok: false, error: '未知端点' })
  })
  const active = createPortableIndexOps({ isV3Active: () => true, flushPending: async () => { flushed++ } })
  const page = await active.queryPage<{ id: string }>('chapters', {} as never)
  ok('④ 查询前先 flush 待写 WAL', flushed === 1)
  ok('④ 分页结果原样透传', page.total === 1 && page.items[0]?.id === 'c1')
  ok('④ 计数结果原样透传', (await active.countByIndex('chapters', 'projectId', 'p1')) === 3)
  ok('④ FTS 结果原样透传', (await active.searchFts({ text: '一' } as never))[0]?.pk === 'c1')
  ok('④ 三个请求都打到便携服务基址', calls.every(c => c.url.startsWith('http://127.0.0.1:5199/api/index/')))

  installFetch(() => fakeResponse(200, { ok: false, error: '索引不可用' }))
  let queryError = ''
  try { await active.queryPage('chapters', {} as never) } catch (e) { queryError = e instanceof Error ? e.message : String(e) }
  ok('④ 服务端拒绝时抛出可读错误', queryError === '索引不可用')
}

// ---------- ⑤ 桌面凭证仓适配 ----------
{
  g.window = {}
  const missing = await desktopVault.status()
  ok('⑤ 缺少 preload 桥时 status 失败关闭（不可用 + 说明）',
    missing.available === false && missing.locked === true && !!missing.reason?.includes('凭证仓桥'))
  ok('⑤ 缺少桥时 has 返回 false', (await desktopVault.has('ai.key')) === false)
  const setMissing = await desktopVault.set('ai.key', 'sk-1')
  ok('⑤ 缺少桥时 set 明确失败', !setMissing.ok && !!setMissing.error?.includes('凭证仓桥'))

  g.window = {
    electronVault: {
      status: async () => ({ available: true, locked: false, backend: 'safeStorage', count: 2, needsReEncryption: false }),
      has: async () => true,
      set: async () => ({ ok: true }),
      delete: async () => ({ ok: true }),
      preview: async () => ({ ok: true, preview: 'sk-…' }),
    },
  }
  const st = await desktopVault.status()
  ok('⑤ 有桥时 status 原样透传', st.available === true && st.count === 2)
  ok('⑤ has / set / delete / preview 原样透传',
    (await desktopVault.has('ai.key')) === true
    && (await desktopVault.set('ai.key', 'sk-1')).ok === true
    && (await desktopVault.delete('ai.key')).ok === true
    && (await desktopVault.preview('ai.key')).ok === true)

  g.window = {
    electronVault: {
      status: async () => { throw new Error('safeStorage 不可用') },
      has: async () => { throw new Error('坏') },
      set: async () => { throw new Error('写失败') },
      delete: async () => { throw new Error('删失败') },
      preview: async () => { throw new Error('读失败') },
    },
  }
  const stBroken = await desktopVault.status()
  ok('⑤ status 异常收敛成失败关闭并保留原因', stBroken.available === false && stBroken.reason === 'safeStorage 不可用')
  ok('⑤ has 异常返回 false（不抛）', (await desktopVault.has('ai.key')) === false)
  ok('⑤ 写 / 删 / 预览异常收敛成错误文本',
    (await desktopVault.set('ai.key', 'x')).error === '写失败'
    && (await desktopVault.delete('ai.key')).error === '删失败'
    && (await desktopVault.preview('ai.key')).error === '读失败')
}

console.log(`\nstorageEndpoints: ${pass} passed, ${fail} failed`)
if (fail > 0) process.exitCode = 1
