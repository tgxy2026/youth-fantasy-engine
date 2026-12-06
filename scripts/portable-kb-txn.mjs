// ============ 便携服务 · 知识库跨文件事务（3.8.4 · F1/F5 从 portable-server.mjs 拆出）============
//
// POST /api/kb-txn  { expect: {kbDocs,kbBodies}, next: {kbDocs,kbBodies} }
// GET  /api/kb-txn  诊断 + 尝试恢复（返回日志状态）
'use strict'

import fs from 'node:fs'

const KB_TXN_STORES = ['kbBodies', 'kbDocs'] // 锁顺序与客户端 transactWhole 的排序一致
const KB_REVISION_RE = /^"yfe-[a-f0-9]{64}"$/

/**
 * @param {object} deps
 * @param {string} deps.dataDir
 * @param {string} deps.journalFile
 * @param {(store:string,id:string)=>string|null} deps.resolveBlobPath
 * @param {(store:string,id:string,text:string|null)=>string} deps.blobRevision
 * @param {(path:string,text:string)=>void} deps.atomicWriteBlob
 * @param {(name:string,fn:()=>any)=>any} deps.withBlobLock
 * @param {(from:string,to:string)=>void} deps.renameWithRetry
 * @param {(req:any)=>Promise<Buffer>} deps.readBody
 * @param {(res:any,code:number,obj:any)=>void} deps.sendJson
 * @param {number} deps.maxBody
 */
export function createPortableKbTxn({
  journalFile, resolveBlobPath, blobRevision, atomicWriteBlob, withBlobLock,
  renameWithRetry, readBody, sendJson, maxBody,
}) {
  const KB_TXN_SET = new Set(KB_TXN_STORES)

  /** 知识库整表写必须同时持有两把文件锁（顺序固定），与单表条件写互斥 */
  function withKbLocks(action) {
    return withBlobLock('kbBodies\0__all__', () => withBlobLock('kbDocs\0__all__', action))
  }

  function kbWholePath(store) { return resolveBlobPath(store, '__all__') }

  /** 读知识库整表当前文本与版本；读失败抛出（调用方回 500，不能当缺失） */
  function readKbCurrent(store) {
    const abs = kbWholePath(store)
    const text = fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : null
    return { text, revision: blobRevision(store, '__all__', text) }
  }

  function writeKbJournal(text) {
    const tmp = `${journalFile}.${process.pid}.tmp`
    try {
      fs.writeFileSync(tmp, text, 'utf8')
      renameWithRetry(tmp, journalFile)
    } catch (e) {
      try { fs.unlinkSync(tmp) } catch { /* 名字固定但只有持锁者会写，残留会被下次覆盖 */ }
      throw new Error(`写入知识库事务日志失败：${e.message}`)
    }
  }

  /**
   * 恢复中断的知识库事务。**必须在 withKbLocks 内调用**。
   * 返回 { ok } / { ok:false, blocked:true }（发现并发修改或日志损坏，拒绝覆盖）/
   * { ok:false }（暂时性读写失败，日志保留，下次重试）。
   */
  function recoverKbJournalLocked() {
    if (!fs.existsSync(journalFile)) return { ok: true }
    let journal
    try {
      journal = JSON.parse(fs.readFileSync(journalFile, 'utf8'))
    } catch {
      return { ok: false, blocked: true, error: '知识库事务日志损坏，无法自动恢复；请人工核对 data/.kb-txn.json 后处理' }
    }
    const files = journal?.files
    if (journal?.version !== 1 || !Array.isArray(files) || files.length < 1 || files.length > 2) {
      return { ok: false, blocked: true, error: '知识库事务日志格式未知，无法自动恢复；请人工核对 data/.kb-txn.json 后处理' }
    }
    const seenStores = new Set()
    for (const f of files) {
      if (!KB_TXN_SET.has(f?.store) || seenStores.has(f.store) || typeof f.afterText !== 'string'
        || typeof f.beforeRevision !== 'string' || !KB_REVISION_RE.test(f.beforeRevision)
        || f.afterRevision !== blobRevision(f.store, '__all__', f.afterText)) {
        return { ok: false, blocked: true, error: '知识库事务日志未通过完整性校验，拒绝按它改写数据；请人工核对 data/.kb-txn.json' }
      }
      seenStores.add(f.store)
    }
    const pending = []
    for (const f of files) {
      let current
      try { current = readKbCurrent(f.store) } catch {
        return { ok: false, error: '知识库文件读取失败，事务恢复暂缓（日志已保留）' }
      }
      if (current.revision === f.afterRevision) continue
      if (current.revision !== f.beforeRevision) {
        return { ok: false, blocked: true, error: `知识库文件「${f.store}」在事务中断后被其他操作修改，自动恢复会覆盖它；已保留日志并暂停知识库写入，请人工核对` }
      }
      pending.push(f)
    }
    try {
      for (const f of pending) atomicWriteBlob(kbWholePath(f.store), f.afterText)
    } catch (e) {
      return { ok: false, error: `知识库事务恢复写入失败（日志保留，下次重试）：${e.message}` }
    }
    try { fs.unlinkSync(journalFile) } catch { /* 下次恢复看到全部目标态会再删 */ }
    return { ok: true, recovered: files.length }
  }

  /** 恢复失败时给知识库写入的统一拒绝响应（失败关闭，不改数据） */
  function kbRecoveryRejection(res, rec) {
    return sendJson(res, rec.blocked ? 409 : 503, {
      ok: false,
      code: rec.blocked ? 'KB_RECOVERY_BLOCKED' : 'KB_RECOVERY_PENDING',
      error: rec.error ?? '知识库事务恢复未完成',
    })
  }

  async function handle(req, res, url) {
    if (url.split('?')[0] !== '/api/kb-txn') return false
    if (req.method === 'GET') {
      withKbLocks(() => {
        const rec = recoverKbJournalLocked()
        sendJson(res, 200, { ...rec, journalPresent: fs.existsSync(journalFile) })
      })
      return true
    }
    if (req.method !== 'POST') {
      sendJson(res, 405, { ok: false, error: 'method not allowed' })
      return true
    }
    const buf = await readBody(req).catch(e => {
      if (e && e.code === 'BODY_TOO_LARGE') return null
      throw e
    })
    if (buf === null) {
      sendJson(res, 413, { ok: false, error: `知识库事务超过 ${maxBody >> 20} MiB 上限，未能提交。` })
      return true
    }
    let body
    try { body = JSON.parse(buf.toString('utf8')) } catch {
      sendJson(res, 400, { ok: false, error: '请求体不是有效 JSON' })
      return true
    }
    for (const store of KB_TXN_STORES) {
      if (typeof body?.expect?.[store] !== 'string' || !KB_REVISION_RE.test(body.expect[store])
        || !Array.isArray(body?.next?.[store])) {
        sendJson(res, 400, { ok: false, error: '知识库事务必须同时给出 kbDocs 与 kbBodies 的前置版本和新表' })
        return true
      }
    }
    withKbLocks(() => {
      const rec = recoverKbJournalLocked()
      if (!rec.ok) return kbRecoveryRejection(res, rec)
      const current = {}
      try {
        for (const store of KB_TXN_STORES) current[store] = readKbCurrent(store)
      } catch {
        return sendJson(res, 500, { ok: false, error: '知识库文件读取失败，未改动原文件' })
      }
      for (const store of KB_TXN_STORES) {
        if (body.expect[store] !== current[store].revision) {
          return sendJson(res, 409, {
            ok: false, code: 'DATA_CONFLICT',
            error: '知识库已在另一个窗口更新；请重新读取并合并本次修改（未改动原文件）',
            revisions: { kbDocs: current.kbDocs.revision, kbBodies: current.kbBodies.revision },
          })
        }
      }
      const changed = KB_TXN_STORES
        .map(store => ({ store, text: JSON.stringify(body.next[store]) }))
        .filter(f => f.text !== current[f.store].text)
      if (!changed.length) {
        return sendJson(res, 200, { ok: true, revisions: { kbDocs: current.kbDocs.revision, kbBodies: current.kbBodies.revision } })
      }
      const journal = {
        version: 1,
        createdAt: Date.now(),
        files: changed.map(f => ({
          store: f.store,
          beforeRevision: current[f.store].revision,
          afterRevision: blobRevision(f.store, '__all__', f.text),
          afterText: f.text,
        })),
      }
      try { writeKbJournal(JSON.stringify(journal)) } catch (e) {
        // 日志写不进去 ⇒ 一个数据文件都不动（没有日志就没有可恢复性）
        return sendJson(res, 500, { ok: false, code: 'WRITE_FAILED', error: String(e?.message ?? e) })
      }
      try {
        for (const f of changed) atomicWriteBlob(kbWholePath(f.store), f.text)
      } catch (e) {
        // 部分文件可能已替换：日志保留，启动 / 下次知识库操作按前态→目标态收口
        return sendJson(res, 500, {
          ok: false, code: 'KB_TXN_PENDING',
          error: `知识库跨文件提交中断，已保留恢复日志；下次操作或重启会自动完成或提示核对：${e?.message ?? e}`,
        })
      }
      try { fs.unlinkSync(journalFile) } catch { /* 残留日志会在下次恢复时确认目标态后删除 */ }
      return sendJson(res, 200, {
        ok: true,
        revisions: {
          kbDocs: blobRevision('kbDocs', '__all__', JSON.stringify(body.next.kbDocs)),
          kbBodies: blobRevision('kbBodies', '__all__', JSON.stringify(body.next.kbBodies)),
        },
      })
    })
    return true
  }

  return { handle, withKbLocks, recoverKbJournalLocked, kbRecoveryRejection, KB_TXN_SET, journalFile }
}
