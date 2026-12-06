/**
 * 便携端外置载荷通道（HTTP `/api/blob`；3.8.0 · S2 从 fileBackend 拆出）
 *
 * 【为什么拆】`fileBackend.ts` 已经 900 行上下，S2 又要往里加增量 WAL 的接线；
 *   把「外置载荷怎么走 HTTP」整块挪出来，主文件只留 StoreOps 与写盘编排。
 *   既有导入路径（`@/lib/storage/fileBackend` 的 re-export）保持不变。
 */
import type { SidecarApi, SidecarSpec } from '@/lib/storage/sidecar'
import { portableApiBase } from '@/lib/app/platform'

export const PORTABLE_SIDECAR: SidecarSpec = {
  backupPayloads: { layout: 'per-id', keyField: 'id' },
  // 3.8.4 · 第 16 批：同为 cold-cas 的历史载荷，按条外置；旧内联库由 migrateSidecar 无损搬出
  snapshots: { layout: 'per-id', keyField: 'id' },
  revisionPayloads: { layout: 'per-id', keyField: 'id' },
  vecRows: { layout: 'whole', keyField: 'id' },
  kbDocs: { layout: 'whole', keyField: 'id' },
  kbBodies: { layout: 'whole', keyField: 'id' },
}

/** 外置通道的 HTTP 实现（对 `/api/blob`，见 portable-server.mjs） */
const httpSidecarApi: SidecarApi = {
  async read(store, id) {
    const res = await fetch(
      `${portableApiBase()}/api/blob?store=${encodeURIComponent(store)}&id=${encodeURIComponent(id)}`,
      { cache: 'no-store' },
    )
    if (res.status === 404) return undefined
    if (!res.ok) throw new Error(`外置载荷读取失败：HTTP ${res.status}`)
    const j = (await res.json()) as { value?: unknown }
    return j.value
  },
  async write(store, id, value) {
    try {
      const res = await fetch(
        `${portableApiBase()}/api/blob?store=${encodeURIComponent(store)}&id=${encodeURIComponent(id)}`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(value),
        },
      )
      return res.ok
    } catch {
      return false
    }
  },
  /**
   * 带版本读取：整表 store 的读改写必须先拿到内容版本。
   * 🔴 404 也读 `revision`：首写（文件还不存在）同样要带前置条件，否则两个标签同时首写会互相覆盖。
   * 🔴 200 但没有 revision（旧服务）返回 null，`withSidecar` 会退化为无条件写，不假装有保护。
   */
  async readVersioned(store, id) {
    const res = await fetch(
      `${portableApiBase()}/api/blob?store=${encodeURIComponent(store)}&id=${encodeURIComponent(id)}`,
      { cache: 'no-store' },
    )
    const j = (await res.json().catch(() => ({}))) as { value?: unknown; revision?: string }
    const revision = typeof j.revision === 'string' ? j.revision : null
    if (res.status === 404) return { value: undefined, revision }
    if (!res.ok) throw new Error(`外置载荷读取失败：HTTP ${res.status}`)
    return { value: j.value, revision }
  },
  /**
   * 条件写：带 If-Match。冲突（409/428）必须如实返回 `conflict`，不能当成功。
   * 🔴 传输中断无法判断是否已落盘 ⇒ `unknown`，调用方不得盲目重试。
   */
  async writeConditional(store, id, value, expectedRevision) {
    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' }
      if (expectedRevision) headers['If-Match'] = expectedRevision
      const res = await fetch(
        `${portableApiBase()}/api/blob?store=${encodeURIComponent(store)}&id=${encodeURIComponent(id)}`,
        { method: 'PUT', headers, body: JSON.stringify(value) },
      )
      const j = (await res.json().catch(() => ({}))) as { revision?: string }
      const revision = typeof j.revision === 'string' ? j.revision : null
      if (res.status === 409 || res.status === 428) return { ok: false, conflict: true, revision }
      if (!res.ok) return { ok: false, revision }
      return { ok: true, revision }
    } catch {
      return { ok: false, unknown: true }
    }
  },
  async remove(store, id) {
    try {
      const res = await fetch(
        `${portableApiBase()}/api/blob?store=${encodeURIComponent(store)}&id=${encodeURIComponent(id)}`,
        { method: 'DELETE' },
      )
      return res.ok
    } catch {
      return false
    }
  },
  /** 完整性校验（S3）：走 `/api/cas/verify`；服务端不支持时返回 ok，由调用方读一遍兜底 */
  async verify(store, id) {
    try {
      const res = await fetch(`${portableApiBase()}/api/cas/verify?store=${encodeURIComponent(store)}&id=${encodeURIComponent(id)}`, { cache: 'no-store' })
      if (!res.ok) return { ok: true }
      return (await res.json()) as { ok: boolean; chunks?: number; missing?: number; legacy?: boolean; error?: string }
    } catch {
      return { ok: true }
    }
  },
  /** 两阶段回收（S3）：第一阶段只读，第二阶段才删 */
  async gcPlan(opts) {
    try {
      const q = opts?.graceMs != null ? `?graceMs=${Number(opts.graceMs)}` : ''
      const res = await fetch(`${portableApiBase()}/api/cas/gc/plan${q}`, { cache: 'no-store' })
      if (!res.ok) return { ok: false, error: `HTTP ${res.status}` }
      const j = (await res.json()) as { ok: boolean; releasable?: string[]; orphanBytes?: number; releasableBytes?: number; error?: string }
      return { ...j, releasable: j.releasable ?? [] }
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) }
    }
  },
  async gcRun(hashes, opts) {
    try {
      const q = opts?.graceMs != null ? `?graceMs=${Number(opts.graceMs)}` : ''
      const res = await fetch(`${portableApiBase()}/api/cas/gc/run${q}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ hashes, graceMs: opts?.graceMs }),
      })
      if (!res.ok) return { ok: false, deleted: 0, freed: 0, blocked: 0, skipped: 0, error: `HTTP ${res.status}` }
      return (await res.json()) as { ok: boolean; deleted: number; freed: number; blocked: number; skipped: number }
    } catch (e) {
      return { ok: false, deleted: 0, freed: 0, blocked: 0, skipped: 0, error: e instanceof Error ? e.message : String(e) }
    }
  },
  async listIds(store) {
    const res = await fetch(
      `${portableApiBase()}/api/blob/list?store=${encodeURIComponent(store)}`,
      { cache: 'no-store' },
    )
    if (!res.ok) throw new Error(`外置载荷目录读取失败：HTTP ${res.status}`)
    const j = (await res.json()) as { ids?: string[] }
    if (!Array.isArray(j.ids)) throw new Error('外置载荷目录响应无效')
    return j.ids
  },
  /**
   * 知识库两整表的原子提交（服务端 /api/kb-txn：同一把锁核对双版本 + 恢复日志）。
   * 🔴 旧服务没有该端点（404）⇒ `unsupported`，业务层回退旧路径；不得拆成两次条件写冒充原子。
   */
  async commitWhole(entries) {
    const stores = entries.map(e => e.store).sort()
    if (stores.length !== 2 || stores[0] !== 'kbBodies' || stores[1] !== 'kbDocs') {
      return { ok: false, unsupported: true }
    }
    const of = (store: string) => entries.find(e => e.store === store)!
    try {
      const res = await fetch(`${portableApiBase()}/api/kb-txn`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          expect: { kbDocs: of('kbDocs').expectedRevision, kbBodies: of('kbBodies').expectedRevision },
          next: { kbDocs: of('kbDocs').value, kbBodies: of('kbBodies').value },
        }),
      })
      if (res.status === 404) return { ok: false, unsupported: true }
      const j = (await res.json().catch(() => ({}))) as { code?: string; revisions?: Record<string, string | null> }
      if (res.status === 409 && j.code === 'DATA_CONFLICT') return { ok: false, conflict: true }
      if (!res.ok) return { ok: false }
      return { ok: true, revisions: j.revisions }
    } catch {
      return { ok: false, unknown: true }
    }
  },
}

let activeSidecarApi: SidecarApi = httpSidecarApi

/**
 * 测试注入点：把外置通道换成内存实现。
 *
 * 🔴 为什么要有它：Node 单测里**没有便携服务**，`httpSidecarApi` 的 fetch 必然失败
 *    ⇒ 所有走外置的 store 读出来全是空，测试会一片红却与真实逻辑无关。
 *    这里沿用项目既有的「后端注入」套路（`setVecBackend` / `setKbBackend` 就是这么做的），
 *    让单测能在不伪造 `PORTABLE`（const 绑定改不了）的前提下跑通全链路。
 */
export function setPortableSidecarApi(api: SidecarApi): void { activeSidecarApi = api }
/** 复位回 HTTP 实现（测试收尾用） */
export function resetPortableSidecarApi(): void { activeSidecarApi = httpSidecarApi }

/**
 * 🔴 必须是**代理**而不是直接把 `httpSidecarApi` 传进 `withSidecar`：
 *    `withSidecar` 只在模块级调用一次，直接传会把实现**固化**进闭包，
 *    之后 `setPortableSidecarApi` 就再也换不动了（这类"捕获了可变状态"的坑很隐蔽）。
 */
export const sidecarProxy: SidecarApi = {
  read: (s, i) => activeSidecarApi.read(s, i),
  write: (s, i, v) => activeSidecarApi.write(s, i, v),
  remove: (s, i) => activeSidecarApi.remove(s, i),
  listIds: (s) => activeSidecarApi.listIds(s),
  /**
   * 🔴 必须转发可选的版本能力：`withSidecar` 在模块级只拿到这个代理，
   *    若不转发，整表条件写永远退化为无条件写（而测试注入的内存实现却“通过”）。
   *    旧注入实现没有版本能力时回落到普通读/写，并明确给 null（不伪造版本）。
   */
  readVersioned: (s, i) => activeSidecarApi.readVersioned
    ? activeSidecarApi.readVersioned(s, i)
    : activeSidecarApi.read(s, i).then(value => ({ value, revision: null })),
  writeConditional: (s, i, v, expected) => activeSidecarApi.writeConditional
    ? activeSidecarApi.writeConditional(s, i, v, expected)
    : activeSidecarApi.write(s, i, v).then(ok => ({ ok })),
  // 🔴 原子提交没有安全降级：注入实现缺失时如实回 unsupported，绝不能用两次独立写冒充。
  commitWhole: (entries) => activeSidecarApi.commitWhole
    ? activeSidecarApi.commitWhole(entries)
    : Promise.resolve({ ok: false, unsupported: true }),
}
