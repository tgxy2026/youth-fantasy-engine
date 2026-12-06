// ============ 便携服务 · 外置大块数据路由（3.8.4 · F1/F5 从 portable-server.mjs 拆出）============
//
// 备份载荷 / 向量 / 知识库各存独立文件，主 JSON 只留元数据。路由与 /api/data 同构：
//   GET    /api/blob?store=&id=       读一条（404 = 还没有）
//   PUT    /api/blob?store=&id=       写一条（body 为该记录的 JSON）
//   DELETE /api/blob?store=&id=       删一条
//   GET    /api/blob/list?store=      列该 store 的全部 id
// 🔴 store / id 一律过白名单（见 resolveBlobPath），否则就是路径穿越。
'use strict'

import fs from 'node:fs'
import path from 'node:path'

/**
 * @param {object} deps
 * @param {(store:string,id:string)=>string|null} deps.resolveBlobPath
 * @param {string} deps.blobDir
 * @param {Set<string>} deps.blobStores
 * @param {RegExp} deps.blobIdRe
 * @param {(store:string,id:string,text:string|null)=>string} deps.blobRevision
 * @param {(name:string,fn:()=>any)=>any} deps.withBlobLock
 * @param {(path:string,text:string)=>void} deps.atomicWriteBlob
 * @param {object} deps.casRoutes
 * @param {object} deps.vecRoutes
 * @param {Set<string>} deps.blobWholeStores
 * @param {{ withKbLocks:Function, recoverKbJournalLocked:Function, kbRecoveryRejection:Function, KB_TXN_SET:Set<string> }} deps.kb
 * @param {(req:any)=>Promise<Buffer>} deps.readBody
 * @param {(res:any,code:number,obj:any)=>void} deps.sendJson
 * @param {number} deps.maxBody
 */
export function createPortableBlobRoutes({
  resolveBlobPath, blobDir, blobStores, blobIdRe, blobRevision, withBlobLock, atomicWriteBlob,
  casRoutes, vecRoutes, blobWholeStores, kb, readBody, sendJson, maxBody,
}) {
  async function handle(req, res, url) {
    if (!url.startsWith('/api/blob')) return false
    const u = new URL(url, 'http://127.0.0.1')
    const store = u.searchParams.get('store')
    const id = u.searchParams.get('id')

    if (url.startsWith('/api/blob/list')) {
      if (req.method !== 'GET') { sendJson(res, 405, { ok: false, error: 'method not allowed' }); return true }
      if (typeof store !== 'string' || !blobStores.has(store)) {
        sendJson(res, 400, { ok: false, error: '未知的外置 store' })
        return true
      }
      if (casRoutes.handleBlobList(res, store)) return true
      const dir = path.join(blobDir, store)
      const ids = fs.existsSync(dir)
        ? fs.readdirSync(dir).filter(f => f.endsWith('.json')).map(f => f.slice(0, -5)).filter(x => blobIdRe.test(x))
        : []
      if (store === 'vecRows' && ids.length === 0 && await vecRoutes.hasAny()) ids.push('__all__')
      sendJson(res, 200, { ids })
      return true
    }

    const abs = resolveBlobPath(store, id)
    if (!abs) { sendJson(res, 400, { ok: false, error: '外置记录的 store / id 不合法' }); return true }
    // CAS 表（backupPayloads）：语义与文件实现逐条对齐
    if (await casRoutes.handleBlob(req, res, store, id)) return true

    if (req.method === 'GET') {
      let text
      if (fs.existsSync(abs)) {
        try {
          text = fs.readFileSync(abs, 'utf8')
        } catch {
          // 🔴 读失败 ≠ 不存在：回 500 让调用方知道这一条读不出来，不能伪装成可覆盖的空记录
          sendJson(res, 500, { ok: false, error: '外置记录读取失败，未改动原文件' })
          return true
        }
      } else {
        text = store === 'vecRows' && id === '__all__' ? await vecRoutes.synthesizedLegacyText() : null
        if (text === null) {
          // 404 也带版本：客户端首次写整表时才能带前置条件（与 /api/data 的 missing 版同口径）
          const revision = blobRevision(store, id, null)
          res.setHeader('ETag', revision)
          sendJson(res, 404, { missing: true, revision })
          return true
        }
      }
      const revision = blobRevision(store, id, text)
      res.setHeader('ETag', revision)
      try {
        sendJson(res, 200, { value: JSON.parse(text), revision })
      } catch {
        // 🔴 单条损坏只该丢这一条：回 500 让调用方跳过它，不要让整块功能静默瘫痪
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
        sendJson(res, 413, { ok: false, error: `这条外置记录超过 ${maxBody >> 20} MiB 上限，未能保存。` })
        return true
      }
      const text = buf.toString('utf8')
      try { JSON.parse(text) } catch {
        sendJson(res, 400, { ok: false, error: '请求体不是有效 JSON' })
        return true
      }
      const expected = req.headers['if-match']
      /**
       * 整表 store **强制**条件写；per-id store 只有客户端主动带 If-Match 时才校验。
       * 这样旧版页面/旧备份脚本写 backupPayloads 的行为不变，
       * 而向量 / 知识库这两类「读整表再写回」不会被并发标签静默覆盖。
       */
      if (!blobWholeStores.has(store) && !expected) {
        try { atomicWriteBlob(abs, text) } catch (e) {
          sendJson(res, 500, { ok: false, code: 'WRITE_FAILED', error: String(e?.message ?? e) })
          return true
        }
        sendJson(res, 200, { ok: true, revision: blobRevision(store, id, text) })
        return true
      }
      const putLocked = async () => {
        let currentText
        try {
          currentText = fs.existsSync(abs)
            ? fs.readFileSync(abs, 'utf8')
            : (store === 'vecRows' && id === '__all__' ? await vecRoutes.synthesizedLegacyText() : null)
        } catch {
          return sendJson(res, 500, { ok: false, error: '外置记录读取失败，未改动原文件' })
        }
        const current = blobRevision(store, id, currentText)
        if (!expected) {
          return sendJson(res, 428, {
            ok: false,
            code: 'REVISION_REQUIRED',
            error: '该外置整表要求带版本提交；请刷新页面后重试（未改动原文件）',
            revision: current,
          })
        }
        if (expected !== current) {
          return sendJson(res, 409, {
            ok: false,
            code: 'DATA_CONFLICT',
            error: '该外置数据已在另一个窗口更新；请重新读取并合并本次修改（未改动原文件）',
            revision: current,
          })
        }
        try { atomicWriteBlob(abs, text) } catch (e) {
          return sendJson(res, 500, { ok: false, code: 'WRITE_FAILED', error: String(e?.message ?? e) })
        }
        if (store === 'vecRows' && id === '__all__') await vecRoutes.clearShards()
        const revision = blobRevision(store, id, text)
        res.setHeader('ETag', revision)
        return sendJson(res, 200, { ok: true, revision })
      }
      // 知识库单表写也要先收口未决事务，并与跨表事务持同一组锁，防止绕过日志改半个知识库
      if (kb.KB_TXN_SET.has(store)) {
        await kb.withKbLocks(async () => {
          const rec = kb.recoverKbJournalLocked()
          if (!rec.ok) return kb.kbRecoveryRejection(res, rec)
          return putLocked()
        })
        return true
      }
      await withBlobLock(store + '\0' + id, putLocked)
      return true
    }
    if (req.method === 'DELETE') {
      const expected = req.headers['if-match']
      if (!expected) {
        // 整表删除同样必须带版本：否则「先 GET 整表、再删一条、写回」的客户端
        // 可绕过条件写直接删整表（产品目前不用 DELETE 删 whole，但协议不能留后门）。
        if (blobWholeStores.has(store)) {
          let text
          try { text = fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : null } catch {
            sendJson(res, 500, { ok: false, error: '外置记录读取失败，未删除原文件' })
            return true
          }
          sendJson(res, 428, {
            ok: false,
            code: 'REVISION_REQUIRED',
            error: '该外置整表要求带版本删除；请刷新页面后重试（未删除原文件）',
            revision: blobRevision(store, id, text),
          })
          return true
        }
        try { fs.unlinkSync(abs) } catch { /* 已不存在视为成功（删除是幂等的） */ }
        sendJson(res, 200, { ok: true, revision: blobRevision(store, id, null) })
        return true
      }
      const delLocked = async () => {
        let currentText
        try {
          currentText = fs.existsSync(abs)
            ? fs.readFileSync(abs, 'utf8')
            : (store === 'vecRows' && id === '__all__' ? await vecRoutes.synthesizedLegacyText() : null)
        } catch {
          return sendJson(res, 500, { ok: false, error: '外置记录读取失败，未删除原文件' })
        }
        if (currentText === null) {
          return sendJson(res, 200, { ok: true, missing: true, revision: blobRevision(store, id, null) })
        }
        const current = blobRevision(store, id, currentText)
        if (expected !== current) {
          return sendJson(res, 409, {
            ok: false,
            code: 'DATA_CONFLICT',
            error: '该外置数据已在另一个窗口更新；本次删除未执行',
            revision: current,
          })
        }
        try { fs.unlinkSync(abs) } catch { /* 已不存在视为成功 */ }
        if (store === 'vecRows' && id === '__all__') await vecRoutes.clearShards()
        return sendJson(res, 200, { ok: true, revision: blobRevision(store, id, null) })
      }
      if (kb.KB_TXN_SET.has(store)) {
        await kb.withKbLocks(async () => {
          const rec = kb.recoverKbJournalLocked()
          if (!rec.ok) return kb.kbRecoveryRejection(res, rec)
          return delLocked()
        })
        return true
      }
      await withBlobLock(store + '\0' + id, delLocked)
      return true
    }
    sendJson(res, 405, { ok: false, error: 'method not allowed' })
    return true
  }

  return { handle }
}
