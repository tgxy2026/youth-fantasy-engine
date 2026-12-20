/**
 * 便携服务 · 外置文件原语（3.8.0 · S3 从 portable-server.mjs 抽出）
 *
 * 抽出来的原因：`portable-server.mjs` 已经贴着 1200 行硬线，而 S1（凭证）、S2（分域）、
 * S3（CAS）三轮都要往里加东西。这里把「路径校验 / 版本算法 / 按记录串行 / 原子写」
 * 四个外置文件原语集中起来 —— 它们本来就是一组，且被两条路由共用。
 *
 * 🔴 三条语义不能变（改了就等于改协议）：
 *   ① `resolvePath` 任何不合法都返回 null（store 白名单 + id 字符集 + 归一化不出根）；
 *   ② `revision` 必须把 store / id 一起算进哈希，否则不同 store 的同内容会版本撞车；
 *   ③ `atomicWrite` 的 tmp 名必须每次唯一（pid + 递增序号），否则并发写会互相截断。
 */
import path from 'node:path'
import { createHash } from 'node:crypto'
import { mkdirSync, writeFileSync, unlinkSync } from 'node:fs'

/**
 * @param {object} deps
 * @param {string} deps.blobDir          外置根目录（`<data>/blobs`）
 * @param {Set<string>} deps.blobStores  允许外置的 store 白名单
 * @param {string} deps.owner            目录身份（用于版本哈希，防跨目录撞车）
 * @param {(from:string,to:string)=>void} deps.renameWithRetry  Windows 上 rename 可能 EPERM，需要重试
 */
export function createBlobFs({ blobDir, blobStores, owner, renameWithRetry }) {
  /** id 字符集：uid / `__all__` / 媒体分片 ID（允许单个内部点号，严格拦截 `..`、首尾点号与分隔符） */
  const BLOB_ID_RE = /^[A-Za-z0-9_-](?:[A-Za-z0-9_-]|\.(?=[A-Za-z0-9_-])){0,95}$/

  function resolvePath(store, id) {
    if (typeof store !== 'string' || !blobStores.has(store)) return null
    if (typeof id !== 'string' || !BLOB_ID_RE.test(id)) return null
    const abs = path.normalize(path.join(blobDir, store, `${id}.json`))
    const rel = path.relative(blobDir, abs)
    if (rel.startsWith('..') || path.isAbsolute(rel)) return null
    return abs
  }

  /** 强 ETag：文件不存在 = `missing` 版本（与 GET 404 同值），首次写入也能带前置条件 */
  function revision(store, id, text) {
    const body = text === null ? 'missing' : 'text\0' + text
    return '"yfe-' + createHash('sha256')
      .update(owner + '\0blob\0' + store + '\0' + id + '\0' + body)
      .digest('hex') + '"'
  }

  /**
   * 按记录串行（键 = store/id）。
   * 🔴 不能复用整库写锁：知识库/向量整表几十 MB，塞进整库队列会让保存正文排在大文件后面；
   *    但同一条记录的两个条件写必须串行，否则两边都看到同一版本、都以为自己有权落盘。
   */
  const queues = new Map()
  function withLock(key, action) {
    const prev = queues.get(key) || Promise.resolve()
    const run = prev.catch(() => {}).then(action)
    const tail = run.catch(() => {})
    queues.set(key, tail)
    void tail.finally(() => { if (queues.get(key) === tail) queues.delete(key) })
    return run
  }

  let seq = 0
  function atomicWrite(abs, text) {
    const tmp = `${abs}.${process.pid}.${++seq}.tmp`
    mkdirSync(path.dirname(abs), { recursive: true })
    try {
      writeFileSync(tmp, text, 'utf8')
      renameWithRetry(tmp, abs)
    } catch (e) {
      try { unlinkSync(tmp) } catch { /* 清理失败无所谓：名字唯一，不会污染后续写 */ }
      throw new Error(`写入外置记录失败（可能被网盘客户端占用）：${e.message}`)
    }
  }

  return { BLOB_ID_RE, resolvePath, revision, withLock, atomicWrite }
}
