/**
 * 便携服务的分域存储路由（3.8.0 · Phase S2）
 *
 * 单独成文件的原因与 S1 的 `portableVaultRoutes.mjs` 一样：`portable-server.mjs` 已经 1170 行，
 * 再往里堆分片/WAL 逻辑必然破 `structureGates` 的 1200 行硬线。
 *
 * 引擎与桌面主进程**共用同一份实现**（`shared/v3Store.cjs`）：分片口径、WAL 格式、清单字段
 * 只要两端有一点不同，就会出现「桌面写进去、便携读不出来」这类最难查的问题。
 *
 * 路由：
 *   POST /api/v2/ops         追加增量 op（If-Match = 清单 revision）
 *   POST /api/v2/checkpoint  重写脏分片并回收 WAL
 * 整库端点（`GET/PUT /api/data`）仍由主服务负责，但它会先问本模块「v3 是否已接管」。
 */
import path from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { createV3Store, V3_DIR } = require('../../shared/v3Store.cjs')

/** 请求体上限（WAL 一批 op 正常只有几 KB；给足余量挡异常大包） */
const MAX_V3_BODY = 32 * 1024 * 1024

/**
 * @param {object} opts
 * @param {string} opts.dataDir   便携数据目录（分域目录放它下面的 data-v3）
 * @param {object} opts.schema    shared/storeSchema.json
 * @param {(res:any, code:number, body:any)=>void} opts.sendJson
 * @param {(req:any)=>(Promise<Buffer|null>)} opts.readBody  返回 null 表示超过上限
 */
export function createPortableV3({ dataDir, schema, sendJson, readBody, onOpsApplied, onCheckpoint }) {
  const store = createV3Store({ dir: path.join(dataDir, V3_DIR), schema })

  const exists = () => store.exists()
  const revision = () => store.currentRevision()
  const readAll = () => store.readAll()
  const replaceAll = (text) => store.replaceAll(text)

  /**
   * 处理 /api/v2/*；返回 true 表示已响应。
   * 🔴 条件写：缺 If-Match 或版本不符一律拒绝（与 /api/data、/api/blob 同口径），
   *    否则两个标签页各写一半 WAL，谁都不是真源。
   */
  async function handle(req, res, url) {
    const route = url.split('?')[0]
    if (route !== '/api/v2/ops' && route !== '/api/v2/checkpoint') return false
    if (req.method !== 'POST') { sendJson(res, 405, { ok: false, error: 'method not allowed' }); return true }
    if (!store.exists()) {
      // 分域存储还没建立（老便携包 / 首次启动）⇒ 让客户端回退整库路径
      sendJson(res, 409, { ok: false, code: 'V3_NOT_READY', error: '分域存储尚未初始化' })
      return true
    }
    const buf = await readBody(req, MAX_V3_BODY).catch(() => null)
    if (!buf) { sendJson(res, 413, { ok: false, error: '请求体过大，未写入' }); return true }
    let body
    try { body = JSON.parse(buf.toString('utf8')) } catch {
      sendJson(res, 400, { ok: false, error: '请求体不是有效 JSON' }); return true
    }
    const expected = req.headers['if-match']
    if (!expected) {
      sendJson(res, 428, {
        ok: false, code: 'REVISION_REQUIRED', revision: revision(),
        error: '请刷新页面后再保存（数据文件现在要求带版本提交，重开本页即可）',
      })
      return true
    }
    if (expected !== revision()) {
      sendJson(res, 409, {
        ok: false, code: 'DATA_CONFLICT', revision: revision(),
        error: '数据文件已在另一个窗口更新；请先导出本窗口草稿，再重新打开并合并',
      })
      return true
    }

    if (route === '/api/v2/ops') {
      if (!Array.isArray(body?.ops)) { sendJson(res, 400, { ok: false, error: '缺少 ops' }); return true }
      const r = await store.appendOps(body.ops, { savedAt: body?.savedAt })
      if (!r.ok) {
        sendJson(res, r.conflict ? 409 : 500, {
          ok: false, code: r.conflict ? 'DATA_CONFLICT' : 'WRITE_FAILED',
          error: r.error ?? '写入失败', revision: r.revision ?? revision(),
        })
        return true
      }
      onOpsApplied?.(body.ops, r.revision)
      sendJson(res, 200, { ok: true, revision: r.revision, endSeq: r.endSeq })
      return true
    }

    // checkpoint
    const groups = Array.isArray(body?.groups) ? body.groups : null
    if (!groups) { sendJson(res, 400, { ok: false, error: '缺少 groups' }); return true }
    const r = await store.checkpoint({
      groups,
      coverSeq: Number(body?.coverSeq) || 0,
      counts: body?.counts && typeof body.counts === 'object' ? body.counts : {},
      savedAt: body?.savedAt,
    })
    if (!r.ok) {
      sendJson(res, r.conflict ? 409 : 500, {
        ok: false, code: r.conflict ? 'DATA_CONFLICT' : 'WRITE_FAILED',
        error: r.error ?? 'Checkpoint 失败', revision: r.revision ?? revision(),
      })
      return true
    }
    onCheckpoint?.(r.revision)
    sendJson(res, 200, { ok: true, revision: r.revision })
    return true
  }

  return { store, exists, revision, readAll, replaceAll, handle }
}
