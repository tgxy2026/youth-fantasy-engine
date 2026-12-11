// ============ 投稿广场 · 角标状态仓冒烟（3.9.1）============
//
// 补的是审计盲区：`badgeStore.ts` 的全部分支都活在"什么时候该发请求"上，
// 而六维静态扫描看不见"游客是否会偷偷轮询"，`communityStream.test.ts` 也只做了源码断言。
// 这里用**真实模块 + 桩环境**钉住最要紧的四条：
//   ① 游客（有 window、无账号）⇒ **一次请求都不发**，只排一次 15 秒重探；
//   ② `installCommunityBadge()` 幂等：重复调用不重复挂监听；
//   ③ 没有账号时 `markSquareBadgeRead/markMineBadgeRead/refreshCommunityBadgeNow` 不抛、不发请求；
//   ④ 初始快照是"零 + 未就绪 + 实时关闭"，界面据此不渲染任何角标。
//
// 🔴 用真实定时器替换（只记录不执行）：否则 15 秒重探会让测试进程多挂 15 秒，
//    而连跑多份用例时会互相拖慢。等待自己用 `realSetTimeout`。
import realSetTimeoutRef from 'node:timers'

type Timer = ReturnType<typeof setTimeout>

let pass = 0, fail = 0
function ok(name: string, cond: boolean, extra = '') {
  if (cond) { pass++; console.log(`PASS ${name}`) }
  else { fail++; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}

const realSetTimeout = realSetTimeoutRef.setTimeout
const realClearTimeout = realSetTimeoutRef.clearTimeout
const scheduled: number[] = []
let fetchCalls = 0
const winListeners = new Map<string, Set<unknown>>()

const g = globalThis as unknown as Record<string, unknown>
g.window = {
  // 游客：有 window、没有 __YFE_USER__、__YFE_GUEST__ 为真
  __YFE_GUEST__: true,
  addEventListener: (k: string, fn: unknown) => {
    const set = winListeners.get(k) ?? new Set<unknown>()
    set.add(fn)
    winListeners.set(k, set)
  },
  removeEventListener: () => { /* 不测卸载 */ },
  location: { href: 'http://localhost/', reload: () => { /* 不会被调用 */ } },
}
g.document = { addEventListener: () => { /* visibilitychange 不在本用例范围 */ }, visibilityState: 'visible' }
g.localStorage = { getItem: () => null, setItem: () => { /* 只读用例 */ }, removeItem: () => { /* 同上 */ } }
g.fetch = async () => {
  fetchCalls += 1
  throw new Error('游客不该发提醒请求')
}
// 只记录不执行：断掉 15 秒重探与任何轮询对测试进程的拖拽
g.setTimeout = ((_fn: () => void, ms?: number) => {
  scheduled.push(Number(ms) || 0)
  return 0 as unknown as Timer
}) as unknown as typeof setTimeout
g.clearTimeout = (((_id: Timer) => { /* 假定时器无需清理 */ }) as unknown as typeof clearTimeout)

// 桩装好之后再加载模块（badgeStore 在 import 期就会读平台常量）
const mod = await import('@/lib/community/badgeStore')
await new Promise((r) => realSetTimeout(r, 0))

console.log('\n—— communityBadgeStore 用例开始 ——')

const idle = mod.getSnapshot()
ok('① 初始快照为零：不发角标', idle.square === 0 && idle.mine === 0)
ok('① 初始未就绪（无基线时不渲染角标）', idle.ready === false)
ok('① 初始实时通道为 off', idle.stream === 'off' && idle.needsReload === false)

let threw = ''
try { mod.installCommunityBadge() } catch (e) { threw = e instanceof Error ? e.message : String(e) }
ok('② install 不抛（main.tsx 在启动期直接调用它）', threw === '', threw)
ok('③ 游客：一次提醒请求都没发', fetchCalls === 0, `fetch=${fetchCalls}`)
ok('③ 游客：只排了一次 15 秒重探（不是高频轮询）', scheduled.length === 1 && scheduled[0] === 15000, JSON.stringify(scheduled))

// 幂等：重复 install 不应重复挂监听（否则每挂一次就多一轮重探）
try { mod.installCommunityBadge(); mod.installCommunityBadge() } catch { /* 上面已断言不抛 */ }
ok('④ 重复 install 不重复挂监听', (winListeners.get('online')?.size ?? 0) === 1, `online=${winListeners.get('online')?.size}`)
ok('④ 重复 install 没有额外排程', scheduled.length === 1, JSON.stringify(scheduled))

// 清读 / 立即校正：没有账号时应静默返回，不抛也不请求
let clearThrew = ''
try {
  mod.markSquareBadgeRead()
  mod.markMineBadgeRead()
  mod.refreshCommunityBadgeNow()
} catch (e) { clearThrew = e instanceof Error ? e.message : String(e) }
ok('⑤ 无账号时清角标/立即校正都不抛', clearThrew === '', clearThrew)
ok('⑤ 清完之后仍是零角标', mod.getSnapshot().square === 0 && mod.getSnapshot().mine === 0)
ok('⑤ 清完后仍未发任何请求（游客零请求是硬约束）', fetchCalls === 0, `fetch=${fetchCalls}`)

// 恢复真实定时器，避免影响同进程后续用例（本文件通常是最后一段）
g.setTimeout = realSetTimeout as unknown as typeof setTimeout
g.clearTimeout = realClearTimeout as unknown as typeof clearTimeout

console.log(`\ncommunityBadgeStore: ${pass} passed, ${fail} failed`)
if (fail) process.exitCode = 1
