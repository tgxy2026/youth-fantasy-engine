/**
 * 脏域追踪闸（3.8.0 · Phase S2）
 *
 * 这里错一步的后果都是「静默丢稿」，所以逐条钉住：
 *   ① 同一批同主键只留最后一条（连续打字不会把 WAL 撑爆，也不会写回旧值）；
 *   ② 落盘失败必须能原样放回（不丢 op），且失败期间的新值要赢；
 *   ③ 分片名与引擎同口径：无 projectId 的记录落 `_none`，非法字符也不拼进路径；
 *   ④ Checkpoint 切片只取该分片的行。
 */
import { createV3Tracker, shardNameOf } from '../src/lib/storage/v3Dirty'

let pass = 0, fail = 0
function ok(name: string, cond: boolean, extra = '') {
  if (cond) { pass++; console.log(`PASS ${name}`) }
  else { fail++; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}

const chapters = [
  { id: 'c1', projectId: 'p1', text: '一' },
  { id: 'c2', projectId: 'p1', text: '二' },
  { id: 'c3', projectId: 'p2', text: '三' },
  { id: 'c9', text: '孤儿' },
]
const meta = [{ key: 'theme', value: 'dark' }]

const rows: Record<string, Record<string, unknown>[]> = { chapters, meta }
const deps = { isSharded: (s: string) => s === 'chapters', rowsOf: (s: string) => rows[s] ?? [] }

// ---------- ① 同批压缩 ----------
{
  const t = createV3Tracker(deps)
  t.notePut('chapters', 'c1', { id: 'c1', projectId: 'p1', text: '一改' })
  t.notePut('chapters', 'c1', { id: 'c1', projectId: 'p1', text: '一改再改' })
  t.notePut('chapters', 'c2', { id: 'c2', projectId: 'p1', text: '二' })
  ok('① 同主键只留一条', t.pendingOps() === 2, String(t.pendingOps()))
  const batch = t.drainOps()
  ok('① 取走后队列清空', t.pendingOps() === 0)
  const c1 = batch.ops.find(o => o.k === 'c1') as { v: { text: string } }
  ok('① 保留的是最后写入的值', c1?.v.text === '一改再改')

  // ② 失败放回
  t.restoreOps(batch)
  ok('② 失败后 op 回到队列', t.pendingOps() === 2)
  const again = t.drainOps()
  ok('② 放回后仍是压缩前的语义（值不回退）',
    (again.ops.find(o => o.k === 'c1') as { v: { text: string } })?.v.text === '一改再改')
}

// ---------- ③ 分片名 ----------
{
  ok('③ 合法项目名直接用', shardNameOf('p1') === 'p1')
  ok('③ 缺省落 _none', shardNameOf(undefined) === '_none' && shardNameOf('') === '_none')
  ok('③ 非法字符不拼进路径', shardNameOf('../etc') === '_none' && shardNameOf('a/b') === '_none')

  const t = createV3Tracker(deps)
  t.notePut('chapters', 'c3', { id: 'c3', projectId: 'p2' })
  t.notePut('chapters', 'c9', { id: 'c9' })
  t.notePut('meta', 'theme', { key: 'theme', value: 'light' })
  ok('③ 三个分片被记为脏', t.dirtyShardCount() === 3, String(t.dirtyShardCount()))
}

// ---------- ④ 切片 ----------
{
  const t = createV3Tracker(deps)
  t.notePut('chapters', 'c1', { id: 'c1', projectId: 'p1', text: '一' })
  t.notePut('meta', 'theme', { key: 'theme', value: 'dark' })
  const keys = t.drainShards()
  ok('④ 取走脏分片后计数归零', t.dirtyShardCount() === 0)
  const { groups, counts } = t.buildGroups(keys)
  const p1 = groups.find(g => g.store === 'chapters' && g.shard === 'p1')
  ok('④ 只切出该分片的行', !!p1 && p1.rows.length === 2 && p1.rows.every(r => (r as { projectId?: string }).projectId === 'p1'))
  ok('④ 整表 store 给全量', groups.find(g => g.store === 'meta')?.rows.length === 1)
  ok('④ 带上全表计数（清单统计用）', counts.chapters === 4 && counts.meta === 1)
  // 失败放回
  t.restoreShards(keys)
  ok('④ 失败后脏分片可放回', t.dirtyShardCount() === 2)
}

// ---------- ⑤ 删除也要留痕 ----------
{
  const t = createV3Tracker(deps)
  t.noteDel('chapters', 'c3', { id: 'c3', projectId: 'p2' })
  const batch = t.drainOps()
  ok('⑤ 删除进 WAL（否则回放会把记录带回来）', batch.ops.length === 1 && batch.ops[0].t === 'del')
  ok('⑤ 删除归属原分片', t.dirtyShardCount() === 1)
  const keys = t.drainShards()
  ok('⑤ 删除的脏分片是 p2', keys[0].endsWith('p2'), keys[0])
}

// ---------- ⑥ 重置 ----------
{
  const t = createV3Tracker(deps)
  t.notePut('chapters', 'c1', { id: 'c1', projectId: 'p1' })
  t.reset()
  ok('⑥ 重置后不再有待写内容', t.pendingOps() === 0 && t.dirtyShardCount() === 0)
}

console.log(`\n———— v3Dirty：${pass} 通过 / ${fail} 失败 ————`)
if (fail > 0) process.exit(1)
