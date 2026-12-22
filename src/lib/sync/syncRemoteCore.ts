// ============ 远端同步 · 协议无关引擎（2026-10-13 六维审计 · arch A2 抽公共）============
//
// WebDAV 直连与 S3 兼容直连（3.0.2 新增）的**三态口径 / rev 比对 / 损坏隔离 / 轮询**
// 逐字同构，差别只在「怎么读写远端」这几个原语。原先两份实现各写一遍 ——
// 而这段骨架承载的正是那条唯一防线：
//
//   · 404 / 不存在 → **安全地**视为空库（status 200 + rev 0）
//   · 网络失败 / 认证失败 / 内容损坏 → status 0（上层按「不可用」回退本地，**绝不当空库**）
//
// 🔴 为什么必须收成一处：这条纪律若在两端各写一遍，改一处漏一处的后果是
//    「某一次 push 把云端真实数据覆盖成空库」—— 静默且不可逆。收成一处后，
//    `tests/privateCloudSync.test.ts` 的三态断言只需盯住**这一份**（原先要盯两份）。
//
// ⚠️ 协议侧只提供 {@link RemotePrimitives} 三个原语；**协议差异全部留在原语里**：
//    WebDAV 有 204 / 需要拼 URL；S3 有 bucket / style / SigV4 签名。引擎不关心这些。
import { SYNC_POLL_MS, SYNC_HIDDEN_POLL_MS } from '@/lib/constants'
import { webcrypto } from '@/lib/storage/webcrypto'
import type { RawSyncResponse, SyncTransport } from '@/lib/sync/syncTransport'

/**
 * 一次远端读的结果。
 * 🔴 **必须**把「不存在」与「读失败」分开上报 —— 合成一个 null 就是「一次 push 覆盖云端」的起点。
 *   · `{ ok: true, text: null }` = 远端还没有这个对象（安全视为空库）
 *   · `{ ok: false }`            = 读不到（网络 / 认证 / 5xx）→ 上层按不可用处理
 */
export type RemoteRead = { ok: true; text: string | null; etag?: string } | { ok: false }

/** 轻量 HEAD/元数据探测结果（4.0.3：轮询先探 ETag/Last-Modified/Size，未变更不下载整文件） */
export type RemoteStat =
  | { ok: true; exists: false }
  | { ok: true; exists: true; etag?: string; lastModified?: string; size?: number }
  | { ok: false }

/** 条件写结果（conflict=true 表示服务端 412 Precondition Failed，直接走 409 合并） */
export type RemoteWriteResult = boolean | { ok: boolean; conflict?: boolean; etag?: string }

/** 协议侧要实现的原语（每个协议的差异都收在这里） */
export interface RemotePrimitives {
  /** 可选槽位标识（用于按远端目标隔离持久化基线哈希） */
  slotKey?: string
  /** 可选轻量元数据探测（HEAD） */
  stat?(): Promise<RemoteStat>
  /** 读远端当前内容（不存在 → `text: null`；读失败 → `ok: false`） */
  read(): Promise<RemoteRead>
  /** 写远端（PUT）。传入 `ifMatch` 时若服务端返回 412 应上报 `{ ok: false, conflict: true }` */
  write(text: string, opts?: { ifMatch?: string }): Promise<RemoteWriteResult>
  /**
   * 把**解析不了**的远端内容另存到隔离路径（如 `<path>.corrupt-<stamp>`）。
   * 🔴 实现**不得抛**：隔离失败只该留日志 —— 它的意义是"别让损坏内容被覆盖"，不是让本次同步崩。
   */
  quarantine(text: string): Promise<void>
}

/** 远端 rev 载荷的解析结果（`corrupt` 表示"存在但解析不了"，**不能退化成 rev=0**） */
type ParsedRev = { rev: number; version?: string; enc: string | null } | { corrupt: true }

/** 解析远端载荷。空 / 不存在 → 空库；存在却解析不了 → 明确 corrupt */
function parseRev(text: string | null | undefined): ParsedRev {
  if (text == null || !String(text).trim()) return { rev: 0, enc: null }
  try {
    const o = JSON.parse(String(text))
    if (!o || typeof o !== 'object' || Array.isArray(o)) return { corrupt: true }
    const rev = o.rev === undefined ? 0 : Number(o.rev)
    if (!Number.isSafeInteger(rev) || rev < 0) return { corrupt: true }
    return { rev, version: typeof o.version === 'string' ? o.version : undefined, enc: o.enc ?? null }
  } catch {
    return { corrupt: true }
  }
}

function statFingerprint(st: Extract<RemoteStat, { ok: true; exists: true }>): string | null {
  if (st.etag) return `e:${st.etag}`
  if (st.lastModified || st.size !== undefined) return `m:${st.lastModified || ''}|s:${st.size ?? ''}`
  return null
}

/**
 * 由原语组装出一个完整的 {@link SyncTransport}。
 *
 * 与 `syncTransport.ts` 的 `FileTransport`（本地同步目录）语义**完全一致** —— 三者可互换。
 */
export function createRemoteSyncTransport(p: RemotePrimitives): SyncTransport {
  let watchTimer: ReturnType<typeof setTimeout> | null = null
  let watchActive = false
  let visListener: (() => void) | null = null
  let lastSeenRev = -1
  let lastSeenVersion: string | undefined
  let lastSeenStatFp: string | null = null
  let hasSeenRemote = false
  let quarantined = false
  let quarantinedOnce = false

  /** 隔离**只做一次**（一次会话里同一份损坏内容不反复另存，避免把远端刷满） */
  async function quarantineOnce(text: string): Promise<void> {
    if (quarantinedOnce || quarantined) return
    quarantinedOnce = true
    quarantined = true
    await p.quarantine(text)
  }

  return {
    mode: 'file',
    slotKey: p.slotKey,
    setCode() {
      // 远端路径由各协议配置决定槽位；换码不改变远端对象，仅重置隔离状态
      quarantined = false
      quarantinedOnce = false
      lastSeenRev = -1
      lastSeenVersion = undefined
      lastSeenStatFp = null
      hasSeenRemote = false
    },
    async pull(): Promise<RawSyncResponse> {
      const r = await p.read()
      if (!r.ok) return { status: 0 } // 网络失败 / 认证失败 → 不可用（上层回退本地），绝不当空库
      const parsed = parseRev(r.text)
      if ('corrupt' in parsed) {
        await quarantineOnce(r.text ?? '')
        return { status: 0 }
      }
      return { status: 200, rev: parsed.rev, version: parsed.version, enc: parsed.enc }
    },
    async push(baseRev: number, enc: string, baseVersion?: string): Promise<RawSyncResponse> {
      const r = await p.read()
      if (!r.ok) return { status: 0 } // 读不到远端当前状态就不敢写，宁可报不可用
      const cur = parseRev(r.text)
      if ('corrupt' in cur) {
        await quarantineOnce(r.text ?? '')
        return { status: 0 }
      }
      if (cur.rev > baseRev || (cur.rev === baseRev && cur.version !== baseVersion)) {
        return { status: 409, rev: cur.rev, version: cur.version, enc: cur.enc }
      }
      const newRev = baseRev + 1
      const bytes = webcrypto().getRandomValues(new Uint8Array(12))
      const newVersion = `${Date.now().toString(36)}-${[...bytes].map(b => b.toString(16).padStart(2, '0')).join('')}`
      const usedIfMatch = typeof r.etag === 'string' && r.etag.length > 0
      const rawWrite = await p.write(JSON.stringify({ rev: newRev, version: newVersion, enc }), usedIfMatch ? { ifMatch: r.etag } : undefined)
      const writeRes = typeof rawWrite === 'boolean' ? { ok: rawWrite } : rawWrite
      if (!writeRes.ok) {
        if (writeRes.conflict) {
          // 服务端 If-Match 原子拒绝并发写（412）：重拉最新远端交给上层合并
          const latest = await p.read()
          if (!latest.ok) return { status: 0 }
          const lCur = parseRev(latest.text)
          if ('corrupt' in lCur) return { status: 0 }
          return { status: 409, rev: lCur.rev, version: lCur.version, enc: lCur.enc }
        }
        return { status: 0 }
      }
      // 4.0.3：已用 If-Match 完成服务端原子校验时免除全量回读（流量减半、消除最终一致性假 409）
      if (usedIfMatch) {
        lastSeenRev = newRev
        lastSeenVersion = newVersion
        lastSeenStatFp = writeRes.etag ? `e:${writeRes.etag}` : null
        hasSeenRemote = true
        return { status: 200, rev: newRev, version: newVersion }
      }
      // 未携带 If-Match（老对象/不回 ETag 的服务）：保留写后回读校验防并发静默覆盖
      const after = await p.read()
      if (!after.ok) return { status: 0 }
      const a = parseRev(after.text)
      if ('corrupt' in a) return { status: 0 }
      if (a.rev !== newRev || a.version !== newVersion) {
        return { status: 409, rev: a.rev, version: a.version, enc: a.enc }
      }
      lastSeenRev = newRev
      lastSeenVersion = newVersion
      lastSeenStatFp = after.etag ? `e:${after.etag}` : null
      hasSeenRemote = true
      return { status: 200, rev: newRev, version: newVersion }
    },
    startWatch(onRemoteChange: () => void | boolean | Promise<void | boolean>) {
      this.stopWatch()
      watchActive = true
      const isHidden = () => typeof document !== 'undefined' && document.visibilityState === 'hidden'
      const pollOnce = async () => {
        if (!watchActive) return
        let nextFp: string | null = null
        // 4.0.3：先做轻量 HEAD/ETag 探测；未变化时完全跳过全量 GET，避免坚果云等 WebDAV 爆流量/429
        if (typeof p.stat === 'function') {
          const st = await p.stat()
          if (!st.ok) {
            scheduleNext()
            return
          }
          if (!st.exists) {
            lastSeenRev = 0
            lastSeenVersion = undefined
            lastSeenStatFp = null
            hasSeenRemote = true
            scheduleNext()
            return
          }
          nextFp = statFingerprint(st)
          if (hasSeenRemote && nextFp && nextFp === lastSeenStatFp) {
            scheduleNext()
            return
          }
        }
        const r = await p.read()
        if (r.ok) {
          const parsed = parseRev(r.text)
          if ('corrupt' in parsed) {
            await quarantineOnce(r.text ?? '')
          } else if (!hasSeenRemote || parsed.rev !== lastSeenRev || parsed.version !== lastSeenVersion) {
            // 同 syncTransport：先处理、后 latch；回调返回 false ⇒ 不推进，下轮重试
            if (parsed.rev !== 0) {
              const done = await onRemoteChange()
              if (done === false) {
                scheduleNext()
                return
              }
            }
            lastSeenRev = parsed.rev
            lastSeenVersion = parsed.version
            lastSeenStatFp = nextFp ?? (r.etag ? `e:${r.etag}` : null)
            hasSeenRemote = true
          } else if (nextFp) {
            lastSeenStatFp = nextFp
          }
        }
        scheduleNext()
      }
      const scheduleNext = () => {
        if (!watchActive) return
        if (watchTimer) clearTimeout(watchTimer)
        watchTimer = setTimeout(() => { void pollOnce() }, isHidden() ? SYNC_HIDDEN_POLL_MS : SYNC_POLL_MS)
      }
      if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
        visListener = () => {
          if (!isHidden() && watchActive) {
            if (watchTimer) clearTimeout(watchTimer)
            void pollOnce()
          }
        }
        document.addEventListener('visibilitychange', visListener)
      }
      scheduleNext()
    },
    stopWatch() {
      watchActive = false
      if (watchTimer) {
        clearTimeout(watchTimer)
        watchTimer = null
      }
      if (visListener && typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
        document.removeEventListener('visibilitychange', visListener)
      }
      visListener = null
    },
  }
}
