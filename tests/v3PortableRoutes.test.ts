/**
 * 便携端分域存储路由闸（3.8.0 · Phase S2）
 *
 * 便携版没有主进程，分片/WAL 请求全走本地 HTTP。这里直接用真实路由模块 + 真实临时目录，
 * 钉住四件事：
 *   ① v3 未建立时 `/api/v2/*` 必须明确回「未就绪」，让前端安全回退整库路径；
 *   ② 缺 `If-Match` ⇒ 428，版本不符 ⇒ 409（两个标签页不能各写一半）；
 *   ③ 版本相符时才写入，且写入后 revision 必须变化；
 *   ④ Checkpoint 之后 WAL 被回收、数据仍可装配。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const schema = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'shared/storeSchema.json'), 'utf8'))

let pass = 0, fail = 0
function ok(name: string, cond: boolean, extra = '') {
  if (cond) { pass++; console.log(`PASS ${name}${extra ? ' :: ' + extra : ''}`) }
  else { fail++; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}

// 动态 import：路径用变量拼，避免被打包器静态内联（与 blobMove 测试同一手法）
const rel = ['..', 'scripts', 'storage', 'v3Routes.mjs'].join('/')
const mod = await import(new URL(rel, import.meta.url).href) as {
  createPortableV3: (o: {
    dataDir: string
    schema: unknown
    sendJson: (res: unknown, code: number, body: unknown) => void
    readBody: (req: unknown) => Promise<Buffer>
  }) => {
    store: { migrateFromV2(input: string): Promise<{ ok: boolean }>; readAll(): { text: string | null }; close?(): void; info(): { walFiles: number } }
    handle: (req: unknown, res: unknown, url: string) => Promise<boolean>
    revision(): string | null
  }
}

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yfe-v3-routes-'))

type Captured = { code: number; body: Record<string, unknown> }
function makeRes(sink: Captured[]) {
  return {
    setHeader: () => undefined,
    sink,
  }
}
function makeReq(method: string, body: unknown, headers: Record<string, string> = {}) {
  return { method, headers, __body: JSON.stringify(body) }
}

function build() {
  const sink: Captured[] = []
  const v3 = mod.createPortableV3({
    dataDir: root,
    schema,
    sendJson: (_res, code, body) => { sink.push({ code, body: body as Record<string, unknown> }) },
    readBody: async (req) => Buffer.from((req as { __body: string }).__body, 'utf8'),
  })
  return { v3, sink }
}

const legacy = {
  app: 'youth-fantasy-engine',
  kind: 'portable-data',
  fileVersion: 2,
  savedAt: 1,
  stores: { chapters: [{ id: 'c1', projectId: 'p1', text: '一' }] },
}

// ---------- ① 未就绪 ----------
{
  const { v3, sink } = build()
  const handled = await v3.handle(makeReq('POST', { ops: [] }), makeRes(sink), '/api/v2/ops')
  ok('① 路由被接管', handled === true)
  ok('① 未建立 v3 ⇒ 409 V3_NOT_READY（前端据此回退整库路径）',
    sink[0]?.code === 409 && sink[0]?.body.code === 'V3_NOT_READY', JSON.stringify(sink[0]))
}

// ---------- ②③ 条件写 ----------
{
  const { v3, sink } = build()
  await v3.store.migrateFromV2(JSON.stringify(legacy))
  const rev = v3.revision()

  await v3.handle(makeReq('POST', { ops: [{ t: 'put', s: 'chapters', k: 'c2', v: { id: 'c2', projectId: 'p1', text: '二' } }] }),
    makeRes(sink), '/api/v2/ops')
  ok('② 缺 If-Match ⇒ 428', sink.at(-1)?.code === 428, JSON.stringify(sink.at(-1)))

  await v3.handle(makeReq('POST', { ops: [{ t: 'put', s: 'chapters', k: 'c3', v: { id: 'c3', projectId: 'p1', text: '三' } }] },
    { 'if-match': '"yfe-stale"' }), makeRes(sink), '/api/v2/ops')
  ok('② 版本不符 ⇒ 409', sink.at(-1)?.code === 409, JSON.stringify(sink.at(-1)))

  await v3.handle(makeReq('POST', { ops: [{ t: 'put', s: 'chapters', k: 'c4', v: { id: 'c4', projectId: 'p1', text: '四' } }] },
    { 'if-match': String(rev) }), makeRes(sink), '/api/v2/ops')
  ok('③ 版本相符 ⇒ 200', sink.at(-1)?.code === 200, JSON.stringify(sink.at(-1)))
  ok('③ revision 已推进', typeof sink.at(-1)?.body.revision === 'string' && sink.at(-1)?.body.revision !== rev)

  const rows = JSON.parse(String(v3.store.readAll().text)).stores.chapters as { id: string }[]
  ok('③ 写入可被装配读回', rows.some(r => r.id === 'c4'), JSON.stringify(rows.map(r => r.id)))

  // 旧版本号不能再用（它是上一版）
  await v3.handle(makeReq('POST', { ops: [{ t: 'put', s: 'chapters', k: 'c5', v: { id: 'c5' } }] },
    { 'if-match': String(rev) }), makeRes(sink), '/api/v2/ops')
  ok('③ 写成功后旧版本号失效（防重放覆盖）', sink.at(-1)?.code === 409)
}

// ---------- ④ Checkpoint ----------
{
  const { v3, sink } = build()
  await v3.store.migrateFromV2(JSON.stringify(legacy))
  await v3.handle(makeReq('POST', { ops: [{ t: 'put', s: 'chapters', k: 'c1', v: { id: 'c1', projectId: 'p1', text: '改' } }] },
    { 'if-match': String(v3.revision()) }), makeRes(sink), '/api/v2/ops')
  const cover = Number(sink.at(-1)?.body.endSeq)
  ok('④ 拿到可覆盖的 WAL 末尾序号', cover >= 1, String(cover))
  await v3.handle(makeReq('POST', {
    groups: [{ store: 'chapters', shard: 'p1', rows: [{ id: 'c1', projectId: 'p1', text: '改' }] }],
    coverSeq: cover, counts: { chapters: 1 },
  }, { 'if-match': String(v3.revision()) }), makeRes(sink), '/api/v2/checkpoint')
  ok('④ Checkpoint 成功', sink.at(-1)?.code === 200, JSON.stringify(sink.at(-1)))
  ok('④ WAL 已回收', v3.store.info().walFiles === 0, JSON.stringify(v3.store.info()))
  ok('④ 数据仍在', String(v3.store.readAll().text).includes('"改"'))

  // 缺 groups 被拒
  await v3.handle(makeReq('POST', {}, { 'if-match': String(v3.revision()) }), makeRes(sink), '/api/v2/checkpoint')
  ok('④ 非法请求被拒（400）', sink.at(-1)?.code === 400)
}

v3HookCleanup()
function v3HookCleanup() {
  // 引擎可能持有 WAL 句柄：先关再删（Windows 上被占用删不掉）
  try { fs.rmSync(root, { recursive: true, force: true }) } catch { /* 清理失败不影响结论 */ }
}

console.log(`\n———— v3PortableRoutes：${pass} 通过 / ${fail} 失败 ————`)
if (fail > 0) process.exit(1)
