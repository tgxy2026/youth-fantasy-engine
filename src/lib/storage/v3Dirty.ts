/**
 * data-v3 · 脏域追踪（Phase S2）
 *
 * 【职责】把 StoreOps 的每次 `put / del / bulkPut / bulkDel` 记成**增量 op**，并记住
 *   「哪些分片被改脏了」。写盘因此只剩两件事：追加 WAL（几十字节）与空闲时重写脏分片。
 *
 * 【为什么不用 diff】事后对整表做 diff 要遍历全表（500 章 / 万条台账），成本与整库
 *   stringify 同量级 —— 那就白改。调用点本来就精确知道改了哪条，顺手记一条成本最低。
 *
 * 🔴 三个必须守住的语义：
 *   ① **op 是绝对量**（put 带整条记录、del 带主键），不是增量补丁 ——
 *      WAL 回放与 Checkpoint 任意交错都得到同一结果（幂等）。
 *   ② **同一批内同主键只留最后一条**（连续打字会产生几十条同一章的 put）。
 *      跨批不合并：批与批之间的顺序由 WAL 文件名序号保证。
 *   ③ **回收（ack）必须发生在落盘成功之后**：先删再写，一旦写失败那批改动就没了。
 */
import { SHARD_NONE_VALUE } from '@/lib/storage/schemaRegistry'

export type V3Op = { t: 'put'; s: string; k: string; v: unknown } | { t: 'del'; s: string; k: string }

/** 一次 Checkpoint 要重写的一个分片 */
export interface V3ShardGroup {
  store: string
  shard: string
  rows: unknown[]
}

export interface V3DirtyDeps {
  /** 该表是否按项目分片（与引擎同口径：indexes 含 projectId） */
  isSharded: (store: string) => boolean
  /** 取该表当前全部行（Checkpoint 时按分片切片用） */
  rowsOf: (store: string) => Record<string, unknown>[]
}

/** 分片名：与 electron/v3Store.cjs 的 shardOf 必须逐字一致 */
export function shardNameOf(value: unknown): string {
  const s = String(value ?? '')
  return /^[A-Za-z0-9_-]{1,64}$/.test(s) ? s : SHARD_NONE_VALUE
}

export interface V3OpBatch {
  ops: V3Op[]
  startSeq: number
  endSeq: number
}

export interface V3DirtyTracker {
  /** 记一条 upsert（value 为整条记录） */
  notePut(store: string, key: string, value: unknown): void
  /** 记一条删除；prev 用于定位它属于哪个分片（拿不到就归 `_none`，下次整表重写时自然收敛） */
  noteDel(store: string, key: string, prev?: unknown): void
  /** 是否有待写 WAL 的 op */
  pendingOps(): number
  /** 取走本批 op（调用方落盘成功后**不必**回传；失败必须 `restore`） */
  drainOps(): V3OpBatch
  /** 落盘失败：把这批 op 放回队首（同主键已有更新时保留更新的那条） */
  restoreOps(batch: V3OpBatch): void
  /** 是否有脏分片待 Checkpoint */
  dirtyShardCount(): number
  /** 取走脏分片快照（失败时用 `restoreShards` 放回） */
  drainShards(): string[]
  restoreShards(keys: string[]): void
  /** 按脏分片从内存切出待写分片；`counts` 是这些表的全量行数（清单统计用） */
  buildGroups(keys: string[]): { groups: V3ShardGroup[]; counts: Record<string, number> }
  /** 全部清空（导入 / 换数据文件后必须调用：旧 op 属于另一份数据） */
  reset(): void
}

/** `store\u0000shard` 作为脏分片的键（store 名不含 \u0000，安全） */
const shardKey = (store: string, shard: string) => `${store}\u0000${shard}`
const opKey = (op: { s: string; k: string }) => `${op.s}\u0000${op.k}`

export function createV3Tracker(deps: V3DirtyDeps): V3DirtyTracker {
  /** 本批待写 WAL 的 op：同主键只留最后一条，保持首次出现的位置 */
  const pending = new Map<string, V3Op>()
  let seq = 0
  /** 脏分片（按出现的先后顺序，便于测试断言稳定） */
  const dirtyShards = new Set<string>()

  const shardOfRecord = (store: string, rec: unknown): string => {
    if (!deps.isSharded(store)) return SHARD_NONE_VALUE
    const v = (rec as Record<string, unknown> | null | undefined)?.projectId
    return shardNameOf(v)
  }

  return {
    notePut(store, key, value) {
      if (!key) return // 没有主键的记录无法定位，写进 WAL 只会污染数据（与 bulkPut 的既有取舍一致）
      seq++
      pending.set(opKey({ s: store, k: key }), { t: 'put', s: store, k: key, v: value })
      dirtyShards.add(shardKey(store, shardOfRecord(store, value)))
    },
    noteDel(store, key, prev) {
      if (!key) return
      seq++
      pending.set(opKey({ s: store, k: key }), { t: 'del', s: store, k: key })
      dirtyShards.add(shardKey(store, shardOfRecord(store, prev)))
    },
    pendingOps() {
      return pending.size
    },
    drainOps() {
      const ops = [...pending.values()]
      const endSeq = seq
      const startSeq = endSeq - ops.length + 1
      pending.clear()
      return { ops, startSeq: Math.max(1, startSeq), endSeq: Math.max(1, endSeq) }
    },
    restoreOps(batch) {
      // 逆序放回：让「失败期间新产生的 op」仍然覆盖旧的那条（最后写入者胜）
      for (const op of [...batch.ops].reverse()) {
        const k = opKey(op)
        if (!pending.has(k)) pending.set(k, op)
      }
    },
    dirtyShardCount() {
      return dirtyShards.size
    },
    drainShards() {
      const keys = [...dirtyShards]
      dirtyShards.clear()
      return keys
    },
    restoreShards(keys) {
      for (const k of keys) dirtyShards.add(k)
    },
    buildGroups(keys) {
      const groups: V3ShardGroup[] = []
      const stores = new Set<string>()
      for (const k of keys) {
        const [store, shard] = k.split('\u0000')
        if (!store || !shard) continue
        stores.add(store)
        const rows = deps.isSharded(store)
          ? deps.rowsOf(store).filter(r => shardNameOf(r?.projectId) === shard)
          : deps.rowsOf(store)
        groups.push({ store, shard, rows })
      }
      const counts: Record<string, number> = {}
      for (const s of stores) counts[s] = deps.rowsOf(s).length
      return { groups, counts }
    },
    reset() {
      pending.clear()
      dirtyShards.clear()
      // seq 不归零：WAL 文件名靠它单调递增，回退会让新文件覆盖旧文件
    },
  }
}
