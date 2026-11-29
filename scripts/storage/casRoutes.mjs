/**
 * 便携服务的 CAS 路由（3.8.0 · Phase S3）
 *
 * 单独成文件的原因：`portable-server.mjs` 已逼近 1200 行硬线（S1 加凭证路由、S2 加分域路由
 * 之前就到 1145），再往里堆内容寻址仓的路由必然破线。这与 S1/S2 的 `portableVaultRoutes`
 * / `v3Routes` 是同一套拆法。
 *
 * 两件事：
 *   ① `blob`：让 `backupPayloads` 的 GET/PUT/DELETE 走内容寻址仓（语义与文件实现逐条对齐：
 *      404 缺失、428 缺版本、409 冲突、500 读失败都不变）；
 *   ② `cas`：完整性校验 + 两阶段回收（plan 只读 / run 才删）。
 */

/**
 * @param {object} deps
 * @param {any} deps.cas             shared/casStore.cjs 的实例
 * @param {(store:string,id:string,text:string|null)=>string} deps.blobRevision 与文件实现同一套版本算法
 * @param {(res:any,code:number,body:any)=>void} deps.sendJson
 * @param {(req:any)=>(Promise<Buffer>)} deps.readBody
 * @param {(key:string,fn:()=>any)=>any} deps.withBlobLock
 * @param {(fn:()=>any)=>any} deps.withWriteLock
 * @param {() => number} deps.maxBody 单条上限（与 /api/blob 一致；用函数是为了避开 TDZ）
 * @param {RegExp} deps.idRe        id 白名单
 * @param {Set<string>} deps.casStores 走 CAS 的外置表
 */
export function createCasRoutes({
  cas, blobRevision, sendJson, readBody, withBlobLock, withWriteLock, maxBody, idRe, casStores,
}) {
  const isCasStore = (store) => typeof store === 'string' && casStores.has(store)

  /** `/api/cas/*`：校验与回收 */
  async function handleCas(req, res, url) {
    if (!url.startsWith('/api/cas/')) return false
    const u = new URL(url, 'http://127.0.0.1')
    if (url.startsWith('/api/cas/verify')) {
      const store = u.searchParams.get('store') || ''
      const id = u.searchParams.get('id') || ''
      if (!isCasStore(store) || !idRe.test(id)) {
        sendJson(res, 400, { ok: false, error: '外置记录的 store / id 不合法' })
        return true
      }
      sendJson(res, 200, cas.verify(store, id))
      return true
    }
    if (url.startsWith('/api/cas/gc/plan') && req.method === 'GET') {
      const g = u.searchParams.get('graceMs')
      sendJson(res, 200, cas.gcPlan(g != null && g !== '' ? { graceMs: Number(g) } : {}))
      return true
    }
    if (url.startsWith('/api/cas/gc/run') && req.method === 'POST') {
      const buf = await readBody(req).catch(() => null)
      if (!buf) { sendJson(res, 413, { ok: false, error: '请求体过大' }); return true }
      let body
      try { body = JSON.parse(buf.toString('utf8')) } catch {
        sendJson(res, 400, { ok: false, error: '请求体不是有效 JSON' })
        return true
      }
      // 清扫要持写锁：与 /api/data 的写串行，避免"刚写进去的块被当成孤儿"
      const grace = body?.graceMs != null ? { graceMs: Number(body.graceMs) } : {}
      return withWriteLock(async () => {
        sendJson(res, 200, await cas.gcRun(body?.hashes, grace))
        return true
      })
    }
    sendJson(res, 405, { ok: false, error: 'method not allowed' })
    return true
  }

  /**
   * `/api/blob` 的 CAS 分支；返回 true 表示已响应。
   * 🔴 语义必须与文件实现完全一致，否则「桌面能恢复、便携说载荷缺失」这种跨端分裂会再出现。
   */
  async function handleBlob(req, res, store, id) {
    if (!isCasStore(store)) return false

    if (req.method === 'GET') {
      const r = await cas.read(store, id)
      if (r.missing) {
        const revision = blobRevision(store, id, null)
        res.setHeader('ETag', revision)
        sendJson(res, 404, { missing: true, revision })
        return true
      }
      if (!r.ok) {
        // 缺块 / 篡改必须回 500：伪装成"还没有"会让调用方把它当空记录覆盖掉（不可逆）
        sendJson(res, 500, { ok: false, error: r.error ?? '外置记录读取失败' })
        return true
      }
      if (r.legacy) void cas.migrateLegacy(store, id).catch(() => undefined)
      const revision = blobRevision(store, id, String(r.text))
      res.setHeader('ETag', revision)
      try {
        sendJson(res, 200, { value: JSON.parse(String(r.text)), revision })
      } catch {
        sendJson(res, 500, { ok: false, error: '外置记录已损坏（JSON 解析失败）' })
      }
      return true
    }

    if (req.method === 'PUT' || req.method === 'POST') {
      const buf = await readBody(req).catch(e => {
        if (e && e.code === 'BODY_TOO_LARGE') return null
        throw e
      })
      if (buf === null) {
        sendJson(res, 413, { ok: false, error: `这条外置记录超过 ${maxBody() >> 20} MiB 上限，未能保存。` })
        return true
      }
      const text = buf.toString('utf8')
      try { JSON.parse(text) } catch {
        sendJson(res, 400, { ok: false, error: '请求体不是有效 JSON' })
        return true
      }
      const expected = req.headers['if-match']
      await withBlobLock(store + '\0' + id, async () => {
        if (expected) {
          const cur = await cas.read(store, id)
          const currentText = cur.ok ? String(cur.text) : null
          const current = blobRevision(store, id, currentText)
          if (expected !== current) {
            sendJson(res, 409, {
              ok: false, code: 'DATA_CONFLICT',
              error: '该外置数据已在另一个窗口更新；请重新读取并合并本次修改（未改动原文件）',
              revision: current,
            })
            return
          }
        }
        const w = await cas.write(store, id, text)
        if (!w.ok) {
          sendJson(res, 500, { ok: false, code: 'WRITE_FAILED', error: w.error ?? '写入失败' })
          return
        }
        const revision = blobRevision(store, id, text)
        res.setHeader('ETag', revision)
        sendJson(res, 200, { ok: true, revision })
      })
      return true
    }

    if (req.method === 'DELETE') {
      const expected = req.headers['if-match']
      if (expected) {
        const cur = await cas.read(store, id)
        const currentText = cur.ok ? String(cur.text) : null
        if (expected !== blobRevision(store, id, currentText)) {
          sendJson(res, 409, { ok: false, code: 'DATA_CONFLICT', error: '该外置数据已在另一个窗口更新；本次删除未执行' })
          return true
        }
      }
      const r = await cas.remove(store, id)
      if (!r.ok) { sendJson(res, 500, { ok: false, error: r.error ?? '删除失败' }); return true }
      sendJson(res, 200, { ok: true, revision: blobRevision(store, id, null) })
      return true
    }

    sendJson(res, 405, { ok: false, error: 'method not allowed' })
    return true
  }

  /** `/api/blob/list` 的 CAS 分支 */
  function handleBlobList(res, store) {
    if (!isCasStore(store)) return false
    const r = cas.listIds(store)
    sendJson(res, 200, { ids: r.ok ? r.ids : [] })
    return true
  }

  return { handleCas, handleBlob, handleBlobList }
}
