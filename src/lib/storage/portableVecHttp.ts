/**
 * 便携向量二进制分片 · HTTP 通道（`/api/vec/*`；3.8.0 · Phase S4-3）
 *
 * 与 `portableVecKb.ts` 分离，使 `portableVecKb.ts` 保持简洁并兼容既有单测桩注入。
 */
import type { VecBackend, VecIndex, VecRow, VecStats } from '@/lib/semantic/store'
import { decodeVecWire, encodeVecWire } from '@/lib/storage/vecWireCodec'

function apiBase(): string {
  const m = typeof window !== 'undefined' ? window.__YFE_PORTABLE__ : null
  if (m && typeof m === 'object' && typeof m.apiBase === 'string' && m.apiBase) return m.apiBase
  return ''
}

export class VecRouteUnsupportedError extends Error {}

/** 整库导入前/后清空便携端已迁移的二进制向量分片（静默兼容无 `/api/vec` 路由的场景） */
export async function clearAllPortableVec(): Promise<void> {
  try {
    await fetch(`${apiBase()}/api/vec/clearAll`, { method: 'POST' })
  } catch { /* 忽略：由服务端或下次迁移收敛 */ }
}

export function createPortableVecHttpBackend(baseOverride?: () => string): VecBackend {
  const base = baseOverride ?? apiBase

  async function req(route: string, init?: RequestInit): Promise<Response> {
    const res = await fetch(`${base()}${route}`, init)
    if (res.status === 404) throw new VecRouteUnsupportedError('服务端未开启向量二进制路由')
    return res
  }

  return {
    async load(projectId: string): Promise<VecRow[]> {
      const res = await req(`/api/vec/load?projectId=${encodeURIComponent(projectId)}`, { cache: 'no-store' })
      if (!res.ok) throw new Error(`向量读取失败：HTTP ${res.status}`)
      return decodeVecWire(await res.arrayBuffer())
    },
    async bulkPut(rows: VecRow[]): Promise<void> {
      if (!rows.length) return
      const wire = encodeVecWire(rows)
      const res = await req('/api/vec/put', {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: wire as unknown as BodyInit,
      })
      if (!res.ok) throw new Error(`向量写入失败：HTTP ${res.status}`)
    },
    async delByRef(projectId: string, refId: string): Promise<void> {
      const res = await req('/api/vec/delByRef', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ projectId, refId }),
      })
      if (!res.ok) throw new Error(`向量删除失败：HTTP ${res.status}`)
    },
    async clearProject(projectId: string): Promise<void> {
      const res = await req('/api/vec/clearProject', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ projectId }),
      })
      if (!res.ok) throw new Error(`清空向量失败：HTTP ${res.status}`)
    },
    async stats(projectId: string): Promise<VecStats | null> {
      const res = await req(`/api/vec/stats?projectId=${encodeURIComponent(projectId)}`, { cache: 'no-store' })
      if (!res.ok) throw new Error(`统计向量失败：HTTP ${res.status}`)
      const j = (await res.json()) as { ok: boolean; stats?: VecStats | null }
      return j.stats ?? null
    },
    async index(projectId: string): Promise<VecIndex> {
      const res = await req(`/api/vec/index?projectId=${encodeURIComponent(projectId)}`, { cache: 'no-store' })
      if (!res.ok) throw new Error(`索引向量导读失败：HTTP ${res.status}`)
      const j = (await res.json()) as { hashes?: Record<string, string>; refs?: string[] }
      return {
        hashes: new Map(Object.entries(j.hashes ?? {})),
        refs: new Set(j.refs ?? []),
      }
    },
  }
}
