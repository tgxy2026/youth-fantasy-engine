// ============ 便携服务 · 整库数据路由（3.8.4 · F1/F5 从 portable-server.mjs 拆出）============
//
// GET  /api/data   —— v3 已接管就装配分片（含空清单自愈与完整性核对），否则读老 JSON
// PUT  /api/data   —— 条件写（If-Match）；v3 写分片，老库整库替换前可留救援副本
'use strict'

import fs from 'node:fs'

/**
 * @param {object} deps
 * @param {string} deps.dataFile
 * @param {object} deps.portableV3
 * @param {object} deps.portableIndex
 * @param {(res:any,code:number,obj:any)=>void} deps.sendJson
 * @param {(req:any,max?:number)=>Promise<Buffer>} deps.readBody
 * @param {number} deps.maxBody
 * @param {(text:string|null)=>string} deps.dataRevision
 * @param {()=>string} deps.currentRevision
 * @param {(fn:()=>any)=>any} deps.withWriteLock
 * @param {(text:string)=>void} deps.atomicWrite
 * @param {()=>{ok:boolean,error?:string}} deps.snapshotBeforeReplace
 */
export function createPortableDataRoutes({
  dataFile, portableV3, portableIndex, sendJson, readBody, maxBody,
  dataRevision, currentRevision, withWriteLock, atomicWrite, snapshotBeforeReplace,
}) {
  async function route(req, res, url) {
    if (req.method === 'GET') {
      // 读失败必须明确 500：把异常直接抛出去会让整个服务进程退出，
      // 作者只会看到「页面连不上」，无从知道是数据文件读不出来。
      // 3.8.0 · S2：v3 已接管就直接装配（分片 + WAL 回放）；否则读整库文件并在首次顺手升级
      try {
        if (!portableV3.exists() && fs.existsSync(dataFile)) {
          const legacy = fs.readFileSync(dataFile, 'utf8')
          if (legacy.trim()) await portableV3.store.migrateFromV2(legacy)
        }
      } catch { /* 升级失败不影响读取：下面照旧读老文件 */ }
      if (portableV3.exists()) {
        /**
         * 🔴 3.8.2 修复：空清单不能当「空库」读（历史 bug 会让所有写入被静默丢弃）。
         *   ① 分片还在 → 从分片重建清单；② 分片没有但老 JSON 有内容 → 用老库重建；
         *   ③ 两者都没有（真空库）→ 按空库返回，首次写入由引擎自动登记表；
         *   ④ 老库有内容却读不出来 → 明确 500，让前端锁写盘，绝不用空库覆盖。
         */
        if (portableV3.store.info().stores === 0) {
          const heal = portableV3.store.rebuildManifest()
          // 同上：分片文件存在但读不出来时不许 force（会先删分片）
          if (!heal.ok && portableV3.store.info().shardFiles === 0 && fs.existsSync(dataFile)) {
            try {
              const legacy = fs.readFileSync(dataFile, 'utf8')
              const o = JSON.parse(legacy)
              if (o?.stores && Object.keys(o.stores).length) await portableV3.store.migrateFromV2(legacy, { force: true })
            } catch { /* 下面统一判定 */ }
          }
          if (portableV3.store.info().stores === 0) {
            let legacyHasData = false
            let legacyBad = false
            if (fs.existsSync(dataFile)) {
              try {
                const o = JSON.parse(fs.readFileSync(dataFile, 'utf8'))
                legacyHasData = !!(o?.stores && Object.keys(o.stores).length)
              } catch { legacyBad = true }
            }
            if (legacyBad || legacyHasData) {
              return sendJson(res, 500, {
                ok: false,
                error: '本地数据索引为空（manifest 没有登记任何表），且分片与老库都无法恢复。为免覆盖原文件，已暂停写入。',
              })
            }
          }
        }
        const r0 = portableV3.readAll()
        const integrity = portableV3.store.integrityCheck(r0.text ? JSON.parse(r0.text) : null)
        if (!integrity.ok) {
          const detail = (integrity.missing || []).slice(0, 4).map(x => `${x.store}（清单 ${x.expected} 行 / 实际 ${x.actual} 行）`).join('；')
          return sendJson(res, 500, {
            ok: false,
            error: `本地数据分片缺失或损坏${detail ? `：${detail}` : ''}。为免用空表覆盖，已暂停写入；请从自动备份恢复。`,
          })
        }
        const r = r0
        if (r.error) return sendJson(res, 500, { ok: false, error: `数据读取失败，未改动原文件：${r.error}` })
        const revision = portableV3.revision()
        res.setHeader('ETag', revision)
        if (r.missing || r.text === null) {
          return sendJson(res, 404, { missing: true, path: dataFile, revision, v3: true })
        }
        portableIndex.ensureSynced({ revision, fallbackText: r.text })
        return sendJson(res, 200, { text: r.text, path: dataFile, revision, v3: true })
      }
      let text = null
      try {
        if (fs.existsSync(dataFile)) text = fs.readFileSync(dataFile, 'utf8')
      } catch {
        return sendJson(res, 500, { ok: false, error: '数据文件读取失败，未改动原文件' })
      }
      const revision = dataRevision(text)
      res.setHeader('ETag', revision)
      if (text === null) {
        // 404 = 首次使用（文件还不存在），前端据此按空库启动，**不是错误**；版本照给，后续写入才能带前置条件
        return sendJson(res, 404, { missing: true, path: dataFile, revision, v3: false })
      }
      portableIndex.ensureSynced({ revision, fallbackText: text })
      return sendJson(res, 200, { text, path: dataFile, revision, v3: false })
    }
    if (req.method === 'PUT' || req.method === 'POST') {
      const buf = await readBody(req).catch(e => {
        if (e && e.code === 'BODY_TOO_LARGE') return null
        throw e
      })
      if (buf === null) {
        // 413 用完整句子：作者看到的是「库太大了」而不是「软件坏了」
        return sendJson(res, 413, {
          ok: false,
          error: `数据超过 ${maxBody >> 20} MiB 上限，未能保存。请用「导出数据文件」留档，再清理旧的自动备份后重试。`,
        })
      }
      const text = buf.toString('utf8')
      // 最小校验：必须是本软件的 PortableData（kind 必查），挡住误写；
      // 🔴 3.8.2：空库一律拒绝 —— 它会覆盖已有数据/分片，且旧逻辑会留下空索引导致后续保存被吞。
      try {
        const o = JSON.parse(text)
        if (!o || o.kind !== 'portable-data') {
          return sendJson(res, 400, { ok: false, error: '不是有效的便携数据（缺少 kind="portable-data"）' })
        }
        if (!o.stores || typeof o.stores !== 'object' || !Object.keys(o.stores).length) {
          return sendJson(res, 400, { ok: false, error: '拒绝写入空库（没有任何项目与设定）：这会清空已有数据。' })
        }
      } catch {
        return sendJson(res, 400, { ok: false, error: '请求体不是有效 JSON' })
      }
      // ---- 条件写：缺前置条件 428、版本不符 409（都不动磁盘）----
      const expected = req.headers['if-match']
      // 3.8.0 · S2：v3 已接管 ⇒ 整库 PUT 也写进分片（不能只更新老 JSON，否则两套数据分叉）
      if (portableV3.exists()) {
        return withWriteLock(async () => {
          const current = portableV3.revision()
          if (!expected) {
            return sendJson(res, 428, {
              ok: false, code: 'REVISION_REQUIRED', revision: current,
              error: '请刷新页面后再保存（数据文件现在要求带版本提交，重开本页即可）',
            })
          }
          if (expected !== current) {
            return sendJson(res, 409, {
              ok: false, code: 'DATA_CONFLICT', revision: current,
              error: '数据文件已在另一个窗口更新；请先导出本窗口草稿，再重新打开并合并',
            })
          }
          const r = await portableV3.replaceAll(text)
          if (!r.ok) {
            return sendJson(res, 500, { ok: false, code: 'WRITE_FAILED', error: r.error ?? '写入失败' })
          }
          const revision = portableV3.revision()
          portableIndex.rebuildFromText(text, revision)
          res.setHeader('ETag', revision)
          return sendJson(res, 200, { ok: true, path: dataFile, revision })
        })
      }
      return withWriteLock(() => {
        let current
        try { current = currentRevision() } catch {
          return sendJson(res, 500, { ok: false, error: '数据文件读取失败，未改动原文件' })
        }
        if (!expected) {
          return sendJson(res, 428, {
            ok: false, code: 'REVISION_REQUIRED',
            error: '请刷新页面后再保存（数据文件现在要求带版本提交，重开本页即可）',
            revision: current,
          })
        }
        if (expected !== current) {
          return sendJson(res, 409, {
            ok: false, code: 'DATA_CONFLICT',
            error: '数据文件已在另一个窗口更新；请先导出本窗口草稿，再重新打开并合并',
            revision: current,
          })
        }
        try {
          if (req.headers['x-yfe-replace'] === '1') {
            const snap = snapshotBeforeReplace()
            if (!snap.ok) {
              return sendJson(res, 500, {
                ok: false, code: 'WRITE_FAILED',
                error: `替换前安全副本创建失败，已取消替换：${snap.error ?? '未知错误'}`,
              })
            }
          }
          atomicWrite(text)
        } catch (e) {
          /**
           * 🔴 这里必须自己接住：抛出去会变成「未处理的 Promise 拒绝」，HTTP 响应永远不发，
           *    前端就一直停在「正在保存」（实测 large 连续保存第 3 次，探针干等 180 秒）。
           *    回 500 + 明确文案，前端才能如实报「保存失败、数据未改动」。
           */
          return sendJson(res, 500, { ok: false, code: 'WRITE_FAILED', error: String(e?.message ?? e) })
        }
        const revision = dataRevision(text)
        portableIndex.rebuildFromText(text, revision)
        res.setHeader('ETag', revision)
        return sendJson(res, 200, { ok: true, path: dataFile, revision })
      })
    }
    sendJson(res, 405, { ok: false, error: 'method not allowed' })
  }

  async function handle(req, res, url) {
    if (!url.startsWith('/api/data')) return false
    await route(req, res, url)
    return true
  }

  return { handle }
}
