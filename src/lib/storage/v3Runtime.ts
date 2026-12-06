/**
 * data-v3 · 运行时（Phase S2）
 *
 * 【职责】把「脏域追踪 → 写 WAL → 空闲 Checkpoint」串成一条，供桌面端与便携端共用。
 *   两端只有**传输**不同（IPC / HTTP），逻辑与红线必须一模一样，所以放在这里而不是各写一份。
 *
 * 【三条红线】
 *   ① `flush()` 成功 = 那一批 op 已在磁盘上（WAL）。**不**等于分片已重写 —— 但已经安全了：
 *      下次启动回放 WAL 就是同一份数据。关窗因此只要 WAL 成功即可放人（≤50ms）。
 *   ② `flush()` 失败必须把 op 放回队列，否则那次编辑就静默消失。
 *   ③ Checkpoint 前**先 flush**：分片快照只覆盖「已进 WAL 的序号」，否则断电后
 *      清单会声称某个序号已被 Checkpoint 覆盖，而它其实只存在于内存里。
 */
import type { V3DirtyTracker, V3OpBatch, V3ShardGroup } from '@/lib/storage/v3Dirty'

export interface V3WriteResult {
  ok: boolean
  error?: string
  revision?: string
  /** 引擎分配到的 WAL 末尾序号（Checkpoint 用它声明覆盖范围） */
  endSeq?: number
  conflict?: boolean
  skipped?: boolean
}

export interface V3CheckpointPayload {
  groups: V3ShardGroup[]
  coverSeq: number
  counts: Record<string, number>
  savedAt: number
  expectRevision: string | null
}

/** 传输层：桌面走 IPC、便携走 HTTP。**两端语义必须相同**（失败一律 ok:false，不抛） */
export interface V3Endpoint {
  /** 是否支持同步写（只有桌面 IPC 有：关窗路径要用） */
  readonly supportsSync: boolean
  appendOps(payload: { ops: V3OpBatch['ops']; expectRevision: string | null; savedAt: number }): Promise<V3WriteResult>
  appendOpsSync?(payload: { ops: V3OpBatch['ops']; expectRevision: string | null; savedAt: number }): V3WriteResult
  checkpoint(payload: V3CheckpointPayload): Promise<V3WriteResult>
}

export interface V3RuntimeOptions {
  endpoint: V3Endpoint
  tracker: V3DirtyTracker
  /** 载入时清单里的 revision（条件写用；null = 老库/首次，不做前置校验） */
  revision?: string | null
  /** 空闲多久后 Checkpoint（默认 2500ms：打完一句话停顿时机，不与打字抢 IO） */
  checkpointIdleMs?: number
  onError?: (msg: string) => void
  onRevision?: (rev: string | null) => void
}

export interface V3Runtime {
  notePut(store: string, key: string, value: unknown): void
  noteDel(store: string, key: string, prev?: unknown): void
  /** 是否有未写 WAL 的改动 */
  hasPendingOps(): boolean
  /** 是否有脏分片等 Checkpoint */
  hasDirtyShards(): boolean
  /** 立即把 op 写进 WAL（关窗同步路径走 `flushSync`） */
  flush(): Promise<V3WriteResult>
  flushSync(): V3WriteResult
  /** 安排一次空闲 Checkpoint（重复调用只保留最近一次） */
  scheduleCheckpoint(): void
  /** 立刻 Checkpoint（先 flush） */
  checkpointNow(): Promise<V3WriteResult>
  /** 丢弃全部待写内容（导入 / 换数据文件后必须调用） */
  reset(): void
  dispose(): void
  revision(): string | null
}

export function createV3Runtime(opts: V3RuntimeOptions): V3Runtime {
  const idleMs = opts.checkpointIdleMs ?? 2500
  let rev: string | null = opts.revision ?? null
  let lastFlushedSeq = 0
  let flushing: Promise<V3WriteResult> | null = null
  let ckptPromise: Promise<V3WriteResult> | null = null
  let checkpointing = false
  let timer: ReturnType<typeof setTimeout> | null = null
  let disposed = false
  /**
   * 🔴 3.8.2 深查：遇到 `DATA_CONFLICT` 后**停止自动重试**。
   *    旧实现把冲突当成普通失败：`rev` 不更新、每次防抖/手动保存都再撞一次，
   *    界面上只看到「保存出错」，作者继续打字、最后关窗 —— 这批改动随进程消失。
   *    现在冲突后冻结写入（不覆盖另一端），由界面引导导出/重开；`reset/start` 才解除。
   */
  let conflicted = false

  const fail = (error: string): V3WriteResult => {
    opts.onError?.(error)
    return { ok: false, error }
  }

  const applyResult = (r: V3WriteResult): V3WriteResult => {
    if (r.ok && typeof r.revision === 'string') { rev = r.revision; opts.onRevision?.(rev) }
    if (typeof r.endSeq === 'number') lastFlushedSeq = Math.max(lastFlushedSeq, r.endSeq)
    return r
  }

  const doFlush = async (): Promise<V3WriteResult> => {
    if (disposed) return { ok: false, error: '存储已关闭' }
    if (conflicted) {
      return { ok: false, conflict: true, error: '数据已在另一处更新：本窗口已暂停保存，请先导出留档再重新打开' }
    }
    const batch = opts.tracker.drainOps()
    if (!batch.ops.length) return { ok: true, skipped: true }
    let r: V3WriteResult
    try {
      r = await opts.endpoint.appendOps({ ops: batch.ops, expectRevision: rev, savedAt: Date.now() })
    } catch (e) {
      r = { ok: false, error: e instanceof Error ? e.message : String(e) }
    }
    if (!r.ok) {
      // 🔴 失败必须放回：不放回＝这次编辑从内存到磁盘都没有了
      opts.tracker.restoreOps(batch)
      if (r.conflict) { conflicted = true; return { ...fail(r.error ?? '写入失败'), conflict: true } }
      return fail(r.error ?? '写入失败')
    }
    return applyResult(r)
  }

  const runtime: V3Runtime = {
    notePut(store, key, value) { opts.tracker.notePut(store, key, value) },
    noteDel(store, key, prev) { opts.tracker.noteDel(store, key, prev) },
    hasPendingOps() { return opts.tracker.pendingOps() > 0 },
    hasDirtyShards() { return opts.tracker.dirtyShardCount() > 0 },

    async flush() {
      // Serialize with any in-flight flush or checkpoint RPC so callers never observe completion
      // before newly-queued ops hit WAL and ops/checkpoint never race on expectRevision.
      let last: V3WriteResult = { ok: true, skipped: true }
      while (!disposed && !conflicted) {
        if (ckptPromise) {
          last = await ckptPromise
          if (!last.ok) return last
          continue
        }
        if (flushing) {
          last = await flushing
          if (!last.ok) return last
          continue
        }
        if (opts.tracker.pendingOps() === 0) return last
        const current = doFlush().finally(() => {
          if (flushing === current) flushing = null
        })
        flushing = current
        last = await current
        if (!last.ok) return last
      }
      if (disposed) return { ok: false, error: '存储已关闭' }
      return { ok: false, conflict: true, error: '数据已在另一处更新：本窗口已暂停保存，请先导出留档再重新打开' }
    },

    flushSync() {
      if (disposed) return { ok: false, error: '存储已关闭' }
      if (conflicted) return { ok: false, conflict: true, error: '数据已在另一处更新：本窗口已暂停保存，请先导出留档再重新打开' }
      const batch = opts.tracker.drainOps()
      if (!batch.ops.length) return { ok: true, skipped: true }
      if (!opts.endpoint.appendOpsSync) {
        // 没有同步通道（便携/网页）：退回异步，由调用方在 unload 前尽力等待
        void doFlush()
        return { ok: false, error: '当前形态不支持同步写盘' }
      }
      const r = opts.endpoint.appendOpsSync({ ops: batch.ops, expectRevision: rev, savedAt: Date.now() })
      if (!r.ok) {
        opts.tracker.restoreOps(batch)
        if (r.conflict) { conflicted = true; return { ...fail(r.error ?? '写入失败'), conflict: true } }
        return fail(r.error ?? '写入失败')
      }
      return applyResult(r)
    },

    scheduleCheckpoint() {
      if (disposed) return
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => { timer = null; void runtime.checkpointNow() }, idleMs)
      // Node 单测环境：不让定时器把进程吊住
      const t = timer as unknown as { unref?: () => void }
      if (typeof t?.unref === 'function') t.unref()
    },

    async checkpointNow() {
      if (disposed) return { ok: false, error: '存储已关闭' }
      if (checkpointing) return { ok: false, error: 'Checkpoint 进行中' }
      checkpointing = true
      try {
        // 🔴 先 flush：分片的覆盖声明必须建立在「这些改动已经在 WAL 里」之上
        const f = await runtime.flush()
        if (!f.ok) return f
        const keys = opts.tracker.drainShards()
        if (!keys.length) return { ok: true, skipped: true }
        const { groups, counts } = opts.tracker.buildGroups(keys)
        // 全部是空分片也要发（那是「这条记录被删了」的唯一表达）
        const rpc = opts.endpoint.checkpoint({
          groups, coverSeq: lastFlushedSeq, counts, savedAt: Date.now(), expectRevision: rev,
        }).catch((e: unknown) => ({ ok: false, error: e instanceof Error ? e.message : String(e) }) as V3WriteResult)
        ckptPromise = rpc
        let r: V3WriteResult
        try {
          r = await rpc
        } finally {
          if (ckptPromise === rpc) ckptPromise = null
        }
        if (!r.ok) {
          opts.tracker.restoreShards(keys)
          if (r.conflict) { conflicted = true; return { ...fail(r.error ?? 'Checkpoint 失败'), conflict: true } }
          return fail(r.error ?? 'Checkpoint 失败')
        }
        return applyResult(r)
      } finally {
        checkpointing = false
      }
    },

    reset() {
      opts.tracker.reset()
      lastFlushedSeq = 0
      conflicted = false
    },

    dispose() {
      disposed = true
      if (timer) { clearTimeout(timer); timer = null }
    },

    revision() { return rev },
  }

  return runtime
}
