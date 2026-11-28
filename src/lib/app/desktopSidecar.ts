/**
 * 桌面外置大块数据的 IPC 通道（从 `desktop.ts` 拆出的，2026-11-28 · 3.8.0 拆分收尾）。
 *
 * 🔴 桌面版**只外置 backupPayloads**，与便携版（还外置向量 / 知识库）**不同**，这是刻意的：
 *    桌面端的语义向量与参考资料本来就在**两个独立 IndexedDB 库**里（`-vec` / `-kb`），
 *    刻意不入整库 JSON（见 storage/portableVecKb.ts 头部的红线说明）⇒ 桌面端没有这个包袱。
 *
 * 🔴 代理必须是**懒转发**：`withSidecar` 只在模块级调用一次，直接传实现会把测试注入固化掉。
 */
import type { SidecarApi, SidecarSpec } from '@/lib/storage/sidecar'
import { desktopIpcApi } from './desktopIpc'

export const DESKTOP_SIDECAR: SidecarSpec = {
  backupPayloads: { layout: 'per-id', keyField: 'id' },
}

/** 外置通道的 IPC 实现（对应 main.cjs 的 `payload:*`） */
const ipcSidecarApi: SidecarApi = {
  async read(store, id) {
    const r = await desktopIpcApi().payloadRead(store, id)
    if (r.missing) return undefined
    if (!r.ok) throw new Error('外置载荷读取失败')
    return r.value
  },
  async write(store, id, value) {
    try {
      const r = await desktopIpcApi().payloadWrite(store, id, JSON.stringify(value))
      return r.ok
    } catch {
      return false
    }
  },
  async remove(store, id) {
    try {
      const r = await desktopIpcApi().payloadDel(store, id)
      return r.ok
    } catch {
      return false
    }
  },
  async listIds(store) {
    const r = await desktopIpcApi().payloadList(store)
    if (!r.ok || !Array.isArray(r.ids)) throw new Error('外置载荷目录读取失败')
    return r.ids
  },
}

let activeSidecarApi: SidecarApi = ipcSidecarApi
/** 测试注入点：换成内存实现（单测进程里没有主进程 IPC） */
export function setDesktopSidecarApi(a: SidecarApi): void { activeSidecarApi = a }
/** 复位回 IPC 实现（测试收尾用） */
export function resetDesktopSidecarApi(): void { activeSidecarApi = ipcSidecarApi }

/** 🔴 必须是代理：`withSidecar` 只在模块级调用一次，直接传会把实现固化进闭包 */
export const sidecarProxy: SidecarApi = {
  read: (s, i) => activeSidecarApi.read(s, i),
  write: (s, i, v) => activeSidecarApi.write(s, i, v),
  remove: (s, i) => activeSidecarApi.remove(s, i),
  listIds: (s) => activeSidecarApi.listIds(s),
  /**
   * 版本能力必须经代理转发（与 fileBackend 同构）：桌面目前只外置 per-id 的备份载荷，
   * 不走整表条件写；但若将来把整表 store 也外置，漏转发会让 CAS 静默退化为无条件写。
   * 旧实现没有版本能力时给 null / 普通写，不伪造版本。
   */
  readVersioned: (s, i) => activeSidecarApi.readVersioned
    ? activeSidecarApi.readVersioned(s, i)
    : activeSidecarApi.read(s, i).then(value => ({ value, revision: null })),
  writeConditional: (s, i, v, expected) => activeSidecarApi.writeConditional
    ? activeSidecarApi.writeConditional(s, i, v, expected)
    : activeSidecarApi.write(s, i, v).then(ok => ({ ok })),
}
