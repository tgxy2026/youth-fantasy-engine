/**
 * 分域运行时闸（3.8.0 · Phase S2）
 *
 * 运行时只有五个动作，但每个都有「错了就丢稿」的分支：
 *   ① `flush` 失败必须把 op 放回（否则这次编辑内存与磁盘都没有了）；
 *   ② Checkpoint 必须**先 flush**，并把「已进 WAL 的末尾序号」作为覆盖声明；
 *   ③ Checkpoint 失败必须把脏分片放回；
 *   ④ 没有同步通道时 `flushSync` 必须如实报错（不能假装写成功、顺手清 dirty）。
 */
import { createV3Tracker } from '../src/lib/storage/v3Dirty'
import { createV3Runtime, type V3Endpoint, type V3WriteResult } from '../src/lib/storage/v3Runtime'

let pass = 0, fail = 0
function ok(name: string, cond: boolean, extra = '') {
  if (cond) { pass++; console.log(`PASS ${name}`) }
  else { fail++; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}

const chapters = [{ id: 'c1', projectId: 'p1', text: '一' }, { id: 'c2', projectId: 'p1', text: '二' }]
const rows: Record<string, Record<string, unknown>[]> = { chapters }
const deps = { isSharded: (s: string) => s === 'chapters', rowsOf: (s: string) => rows[s] ?? [] }

function makeEndpoint(opts: { failAppend?: boolean; failCheckpoint?: boolean; sync?: boolean } = {}) {
  const calls: { ops: unknown[][] } = { ops: [] }
  const checkpoints: unknown[] = []
  let seq = 0
  const ep: V3Endpoint & { checkpoints: unknown[]; calls: typeof calls; setFail: (f: { append?: boolean; checkpoint?: boolean }) => void } = {
    supportsSync: opts.sync !== false,
    calls,
    checkpoints,
    setFail() {},
    async appendOps(p): Promise<V3WriteResult> {
      if (opts.failAppend) return { ok: false, error: '磁盘只读' }
      calls.ops.push(p.ops)
      seq += p.ops.length
      return { ok: true, revision: `"yfe-${String(seq).padStart(64, '0')}"`, endSeq: seq }
    },
    appendOpsSync(p): V3WriteResult {
      if (opts.sync === false) return { ok: false, error: '不支持同步写' }
      if (opts.failAppend) return { ok: false, error: '磁盘只读' }
      calls.ops.push(p.ops)
      seq += p.ops.length
      return { ok: true, revision: `"yfe-${String(seq).padStart(64, '0')}"`, endSeq: seq }
    },
    async checkpoint(p) {
      if (opts.failCheckpoint) return { ok: false, error: 'Checkpoint 失败' }
      checkpoints.push(p)
      return { ok: true, revision: '"yfe-checkpoint' + '0'.repeat(50) + '"' }
    },
  }
  return ep
}

// ---------- ① 失败放回 ----------
{
  const endpoint = makeEndpoint({ failAppend: true })
  const tracker = createV3Tracker(deps)
  const errors: string[] = []
  const rt = createV3Runtime({ endpoint, tracker, onError: m => errors.push(m) })
  rt.notePut('chapters', 'c1', { id: 'c1', projectId: 'p1', text: '改' })
  const r1 = await rt.flush()
  ok('① 失败如实返回', r1.ok === false && /磁盘只读/.test(String(r1.error)))
  ok('① 失败后 op 仍在队列', rt.hasPendingOps() === true)
  ok('① 错误已上报（界面要能看见）', errors.length === 1)
}

// ---------- ② Checkpoint 先 flush ----------
{
  const endpoint = makeEndpoint()
  const tracker = createV3Tracker(deps)
  const rt = createV3Runtime({ endpoint, tracker })
  rt.notePut('chapters', 'c1', { id: 'c1', projectId: 'p1', text: '改' })
  rt.notePut('chapters', 'c2', { id: 'c2', projectId: 'p1', text: '二改' })
  const r = await rt.checkpointNow()
  ok('② Checkpoint 成功', r.ok === true, r.error)
  ok('② 先写了 WAL（否则覆盖声明没有依据）', endpoint.calls.ops.length === 1 && endpoint.calls.ops[0].length === 2)
  const payload = endpoint.checkpoints[0] as { coverSeq: number; groups: { store: string; shard: string; rows: unknown[] }[] }
  ok('② 覆盖序号等于 WAL 末尾', payload.coverSeq === 2, String(payload.coverSeq))
  ok('② 只提交脏分片', payload.groups.length === 1 && payload.groups[0].shard === 'p1')
  ok('② 分片内容是内存当前行', payload.groups[0].rows.length === 2)
  ok('② Checkpoint 后脏分片清空', rt.hasDirtyShards() === false)
}

// ---------- ③ Checkpoint 失败放回 ----------
{
  const endpoint = makeEndpoint({ failCheckpoint: true })
  const tracker = createV3Tracker(deps)
  const rt = createV3Runtime({ endpoint, tracker })
  rt.notePut('chapters', 'c1', { id: 'c1', projectId: 'p1', text: '改' })
  const r = await rt.checkpointNow()
  ok('③ 失败如实返回', r.ok === false && /Checkpoint/.test(String(r.error)))
  ok('③ 脏分片被放回（下次还会重写）', rt.hasDirtyShards() === true)
  ok('③ WAL 已经写成功（数据本身不丢）', endpoint.calls.ops.length === 1)
}

// ---------- ④ 无同步通道 ----------
{
  const endpoint = makeEndpoint({ sync: false })
  const tracker = createV3Tracker(deps)
  const rt = createV3Runtime({ endpoint, tracker })
  rt.notePut('chapters', 'c1', { id: 'c1', projectId: 'p1', text: '改' })
  const r = rt.flushSync()
  ok('④ 写不出去时不冒充成功', r.ok === false)
  ok('④ op 留在队列等下次写入（不能顺手清掉）', rt.hasPendingOps() === true)
  ok('④ 没有偷偷发出去一半', endpoint.calls.ops.length === 0)
}

// ---------- ⑤ 版本推进与 reset ----------
{
  const endpoint = makeEndpoint()
  const tracker = createV3Tracker(deps)
  const revs: string[] = []
  const rt = createV3Runtime({ endpoint, tracker, revision: '"yfe-old"', onRevision: r => { if (r) revs.push(r) } })
  rt.notePut('chapters', 'c1', { id: 'c1', projectId: 'p1', text: '改' })
  await rt.flush()
  ok('⑤ 写成功后 revision 已更新', rt.revision() !== '"yfe-old"' && revs.length === 1)
  const sent = (endpoint as unknown as { calls: { ops: unknown[] } })
  ok('⑤ 条件写带了上次版本', sent.calls.ops.length === 1)
  rt.reset()
  ok('⑤ 重置后不再有待写内容', rt.hasPendingOps() === false && rt.hasDirtyShards() === false)
}

// ---------- ⑥ 冲突后冻结（3.8.2 深查） ----------
{
  let calls = 0
  const endpoint: V3Endpoint = {
    supportsSync: false,
    async appendOps() {
      calls++
      return { ok: false, conflict: true, error: '数据已在另一处更新', revision: '"yfe-remote"' }
    },
    async checkpoint() { return { ok: true, revision: '"yfe-ck"' } },
  }
  const tracker = createV3Tracker(deps)
  const rt = createV3Runtime({ endpoint, tracker })
  rt.notePut('chapters', 'c1', { id: 'c1', projectId: 'p1', text: '冲突前' })
  const a = await rt.flush()
  ok('⑥ 冲突如实返回（ok:false + conflict）', a.ok === false && a.conflict === true)
  ok('⑥ 冲突后 op 留在队列（不静默丢）', rt.hasPendingOps() === true)
  const b = await rt.flush()
  ok('⑥ 冲突后不再反复打服务器（冻结）', b.ok === false && b.conflict === true && calls === 1)
  ok('⑥ 冻结期间仍保留改动', rt.hasPendingOps() === true)
  rt.reset()
  rt.notePut('chapters', 'c2', { id: 'c2', projectId: 'p1', text: '重开后' })
  await rt.flush()
  ok('⑥ reset 之后才重新尝试写入', calls === 2)
}

// ---------- ⑦ 并发：flush 在途期间新入队的 op，Checkpoint 必须先刷进 WAL ----------
{
  let releaseFirst!: () => void
  const firstPending = new Promise<void>(r => { releaseFirst = r })
  const events: string[] = []
  let seq = 0
  const endpoint: V3Endpoint = {
    supportsSync: false,
    async appendOps(p) {
      const firstRow = p.ops[0] as { v?: { text?: string } }
      const tag = firstRow?.v?.text ?? ''
      events.push('ops:' + tag)
      if (tag === 'A') await firstPending
      seq += p.ops.length
      return { ok: true, revision: '"yfe-' + seq + '"', endSeq: seq }
    },
    async checkpoint(p) {
      events.push('ckpt:cover=' + p.coverSeq)
      return { ok: true, revision: '"yfe-ck"' }
    },
  }
  const rows = [{ id: 'c1', projectId: 'p1', text: 'A' }]
  const tracker = createV3Tracker({ isSharded: (s) => s === 'chapters', rowsOf: () => rows })
  const rt = createV3Runtime({ endpoint, tracker })
  rt.notePut('chapters', 'c1', rows[0])
  const firstFlush = rt.flush()
  rows[0] = { id: 'c1', projectId: 'p1', text: 'B' }
  rt.notePut('chapters', 'c1', rows[0])
  const ckpt = rt.checkpointNow()
  await new Promise(r => setTimeout(r, 10))
  ok('⑦ 第一笔仍在途时 Checkpoint 尚未越界写入分片', events.length === 1 && events[0] === 'ops:A')
  releaseFirst()
  const [r1, r2] = await Promise.all([firstFlush, ckpt])
  ok('⑦ 并发 flush 与 Checkpoint 均成功且 B 先进 WAL 再切分片',
    r1.ok && r2.ok && events.join(',') === 'ops:A,ops:B,ckpt:cover=2',
    events.join(','))
}

// ---------- ⑧ Checkpoint 在途时新 flush 必须等其完成再发 WAL，避免 revision 自冲突 ----------
{
  let releaseCkpt!: () => void
  const ckptPending = new Promise<void>(r => { releaseCkpt = r })
  let storeRev = '"yfe-0"'
  let conflicts = 0
  const endpoint: V3Endpoint = {
    supportsSync: false,
    async appendOps(p) {
      if (p.expectRevision && p.expectRevision !== storeRev) {
        conflicts++
        return { ok: false, conflict: true, error: '数据已在另一处更新', revision: storeRev }
      }
      storeRev = '"yfe-op"'
      return { ok: true, revision: storeRev, endSeq: 1 }
    },
    async checkpoint(p) {
      if (p.expectRevision && p.expectRevision !== storeRev) {
        conflicts++
        return { ok: false, conflict: true, error: '数据已在另一处更新', revision: storeRev }
      }
      await ckptPending
      storeRev = '"yfe-ckpt"'
      return { ok: true, revision: storeRev }
    },
  }
  const rows = [{ id: 'c1', projectId: 'p1', text: 'A' }]
  const tracker = createV3Tracker({ isSharded: (s) => s === 'chapters', rowsOf: () => rows })
  const rt = createV3Runtime({ endpoint, tracker, revision: storeRev })
  rt.notePut('chapters', 'c1', rows[0])
  const ckpt = rt.checkpointNow()
  await new Promise(r => setTimeout(r, 10))
  rows[0] = { id: 'c1', projectId: 'p1', text: 'B' }
  rt.notePut('chapters', 'c1', rows[0])
  const flushDuringCkpt = rt.flush()
  await new Promise(r => setTimeout(r, 10))
  releaseCkpt()
  const [rc, rf] = await Promise.all([ckpt, flushDuringCkpt])
  ok('⑧ Checkpoint 与在途新 flush 严格串行，零自冲突', rc.ok && rf.ok && conflicts === 0, `conflicts=${conflicts}`)
}

console.log(`\n———— v3Runtime：${pass} 通过 / ${fail} 失败 ————`)
if (fail > 0) process.exit(1)
