/**
 * data-v3 · 传输层（Phase S2）
 *
 * 桌面 = IPC（有同步通道，关窗用）；便携 = HTTP（`/api/v2/*`，条件写带 If-Match）。
 * 两端都遵守同一条约定：**永不抛**，失败一律 `{ ok:false, error }` —— 让上层如实提示作者。
 */
import type { V3CheckpointPayload, V3Endpoint, V3WriteResult } from '@/lib/storage/v3Runtime'
import type { V3Op } from '@/lib/storage/v3Dirty'

/** 统一收敛成 V3WriteResult（主进程/preload 的类型里 error 可能为 null） */
function norm(r: {
  ok: boolean; error?: string | null; revision?: string | null; endSeq?: number; conflict?: boolean
} | undefined): V3WriteResult {
  if (!r) return { ok: false, error: 'IPC 未返回值' }
  return {
    ok: r.ok === true,
    ...(r.error ? { error: r.error } : {}),
    ...(typeof r.revision === 'string' && r.revision ? { revision: r.revision } : {}),
    ...(typeof r.endSeq === 'number' ? { endSeq: r.endSeq } : {}),
    ...(r.conflict ? { conflict: true } : {}),
  }
}

interface OpsPayload {
  ops: V3Op[]
  expectRevision: string | null
  savedAt: number
}

/** 桌面：走 preload 注入的 store 桥 */
export function desktopV3Endpoint(): V3Endpoint {
  return {
    supportsSync: true,
    async appendOps(p) {
      const api = window.electronStore
      if (!api?.v3Ops) return { ok: false, error: '当前版本的主进程不支持分域存储' }
      return norm(await api.v3Ops(p))
    },
    appendOpsSync(p) {
      const api = window.electronStore
      if (!api?.v3OpsSync) return { ok: false, error: '当前版本的主进程不支持同步写入' }
      return norm(api.v3OpsSync(p))
    },
    async checkpoint(p) {
      const api = window.electronStore
      if (!api?.v3Checkpoint) return { ok: false, error: '当前版本的主进程不支持分域存储' }
      return norm(await api.v3Checkpoint(p))
    },
  }
}

/** 便携：走本地服务的 `/api/v2/*` */
export function portableV3Endpoint(getBaseUrl: () => string): V3Endpoint {
  const url = (p: string) => `${getBaseUrl()}${p}`

  async function post(path: string, body: unknown, expectRevision: string | null): Promise<V3WriteResult> {
    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' }
      if (expectRevision) headers['If-Match'] = expectRevision
      const res = await fetch(url(path), { method: 'POST', headers, body: JSON.stringify(body) })
      const j = (await res.json().catch(() => ({}))) as {
        ok?: boolean; error?: string; revision?: string; endSeq?: number; code?: string
      }
      if (res.status === 409 || res.status === 428) {
        return { ok: false, conflict: true, error: j.error ?? '数据已在另一处更新', revision: j.revision }
      }
      if (!res.ok || j.ok === false) return { ok: false, error: j.error ?? `HTTP ${res.status}`, revision: j.revision }
      return { ok: true, revision: j.revision, endSeq: j.endSeq }
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) }
    }
  }

  /**
   * 关页前的同步写（便携没有主进程，只能靠同步 XHR）。
   * 🔴 只在 `beforeunload / pagehide` 里用：它会阻塞到服务返回，平时用异步那条。
   */
  function appendOpsSync(p: OpsPayload): V3WriteResult {
    try {
      const xhr = new XMLHttpRequest()
      xhr.open('POST', url('/api/v2/ops'), false) // false = 同步
      xhr.setRequestHeader('Content-Type', 'application/json')
      if (p.expectRevision) xhr.setRequestHeader('If-Match', p.expectRevision)
      xhr.send(JSON.stringify({ ops: p.ops, savedAt: p.savedAt }))
      if (xhr.status === 409 || xhr.status === 428) {
        return { ok: false, conflict: true, error: '数据已在另一处更新' }
      }
      if (xhr.status < 200 || xhr.status >= 300) {
        return { ok: false, error: `HTTP ${xhr.status}` }
      }
      const j = JSON.parse(xhr.responseText || '{}') as { ok?: boolean; revision?: string; endSeq?: number; error?: string }
      if (j.ok === false) return { ok: false, error: j.error ?? '写入失败' }
      return { ok: true, revision: j.revision, endSeq: j.endSeq }
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) }
    }
  }

  return {
    supportsSync: true,
    appendOps(p: OpsPayload) {
      return post('/api/v2/ops', { ops: p.ops, savedAt: p.savedAt }, p.expectRevision)
    },
    appendOpsSync,
    checkpoint(p: V3CheckpointPayload) {
      return post('/api/v2/checkpoint', {
        groups: p.groups, coverSeq: p.coverSeq, counts: p.counts, savedAt: p.savedAt,
      }, p.expectRevision)
    },
  }
}
