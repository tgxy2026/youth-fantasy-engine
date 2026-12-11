// ============ 投稿广场 · 提醒游标与差分（3.9.1 · 方案 A 客户端）============
//
// 纯函数回归：不联网、不起服务、不碰真实 localStorage（用内存桩注入）。
// 钉住的都是"错了用户就会觉得软件有病"的那几条：
//   · 新设备/新账号首次只建基线，**不许**弹一串「128 条新投稿」；
//   · 游标比服务端计数还大（换库/清库/回滚）⇒ 静默重置，不许误报；
//   · 广场关闭时不出新稿角标，但游标**不推进**（重开还要提醒）；
//   · 互动计数下调（删评论）不许算成负数；
//   · 轮询退避有上限、429 听服务端的 retryAfter。
import {
  BADGE_MAX, NORMAL_POLL_MS, badgeText, diffBadges, markMineRead, markSquareRead,
  pollDelay, readSeen, seenFromSnapshot, seenKey, writeSeen,
} from '@/lib/community/updates'
import type { CommunityUpdatesPayload } from '@/lib/community/api'
import type { PrefStore, SeenState } from '@/lib/community/updates'

let pass = 0, fail = 0
function ok(name: string, cond: boolean, extra = '') {
  if (cond) { pass++; console.log(`PASS ${name}`) }
  else { fail++; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}

/** 内存偏好桩：与 `readTextPref/writeTextPref` 同签名，但完全在内存里 */
function memPrefs(seed: Record<string, string> = {}): PrefStore & { data: Record<string, string> } {
  const data = { ...seed }
  return {
    data,
    read: (k) => (k in data ? data[k] : null),
    write: (k, v) => { data[k] = v },
  }
}

function snap(p: {
  count?: number; open?: boolean; at?: number; mine?: CommunityUpdatesPayload['mine']
} = {}): CommunityUpdatesPayload {
  return {
    ok: true,
    serverNow: p.at ?? 1_700_000_000_000,
    square: {
      open: p.open !== false,
      latestPublishedAt: 1_600_000_000_000,
      publishedCount: p.count ?? 0,
    },
    mine: p.mine ?? [],
  }
}

console.log('\n—— communityUpdates 用例开始 ——')

// ---- 游标读写 ----
{
  const prefs = memPrefs()
  ok('① 没存过 ⇒ 没有游标（不是空对象）', readSeen('u1', prefs) === null)
  writeSeen('u1', { posts: 3, at: 100, mine: { p_1: { c: 2, u: 1, d: 0 } } }, prefs)
  const back = readSeen('u1', prefs)
  ok('① 写入后能原样读回', !!back && back.posts === 3 && back.mine.p_1.c === 2 && back.mine.p_1.u === 1)
  ok('① 不同账号互不影响（共享电脑换号不串未读）', readSeen('u2', prefs) === null)
  ok('① 键名按账号隔离且带命名空间前缀', seenKey('u1') === 'community-seen::u1' && seenKey('') === 'community-seen::guest')

  prefs.write(seenKey('bad'), 'not-json')
  ok('① 坏 JSON 当成没有游标（不抛、不误报）', readSeen('bad', prefs) === null)
  prefs.write(seenKey('neg'), JSON.stringify({ posts: -5, mine: {} }))
  ok('① 负数游标视为损坏', readSeen('neg', prefs) === null)
  prefs.write(seenKey('weird'), JSON.stringify({ posts: 2, mine: { p_9: { c: 'x', u: null, d: 3 } } }))
  const weird = readSeen('weird', prefs)
  ok('① 脏字段被折成 0 而不是 NaN', !!weird && weird.mine.p_9.c === 0 && weird.mine.p_9.u === 0 && weird.mine.p_9.d === 3)
}

// ---- 首次基线 ----
{
  const d = diffBadges(null, snap({ count: 128 }))
  ok('② 首次运行只建基线、不弹角标', d.baseline === true && d.square === 0 && d.mine === 0)
  ok('② 基线把游标推到当前累计数', d.next.posts === 128)
  ok('② 基线把"我的"互动也记下来（否则第一次互动就误报）',
    diffBadges(null, snap({ mine: [{ postId: 'p1', comments: 4, up: 2, down: 1, lastCommentAt: 1, lastVoteAt: 1 }] })).next.mine.p1.c === 4)
}

// ---- 增量与上限 ----
{
  const prev: SeenState = { posts: 128, at: 1, mine: {} }
  const d = diffBadges(prev, snap({ count: 131 }))
  ok('③ 新稿数 = 服务端累计 − 游标', d.square === 3 && d.baseline === false)
  ok('③ 游标推进到最新', d.next.posts === 131)
  ok('③ 没有新稿时不显示', diffBadges(prev, snap({ count: 128 })).square === 0)
  ok('④ 99+ 收敛（100 显示 99+）', badgeText(100) === `${BADGE_MAX}+` && badgeText(99) === '99')
  ok('④ 0 不显示、负数也不显示', badgeText(0) === '' && badgeText(-3) === '')
}

// ---- 游标失效 ----
{
  const prev: SeenState = { posts: 200, at: 1, mine: {} }
  const d = diffBadges(prev, snap({ count: 12 }))
  ok('⑤ 游标比服务端大 ⇒ 静默重置（不误报 0 条以外的任何数）', d.reset === true && d.square === 0)
  ok('⑤ 重置后游标落在服务端当前值', d.next.posts === 12)
}

// ---- 广场关闭 ----
{
  const prev: SeenState = { posts: 10, at: 1, mine: {} }
  const d = diffBadges(prev, snap({ count: 15, open: false }))
  ok('⑥ 广场关闭 ⇒ 不出新稿角标', d.square === 0)
  ok('⑥ 关闭期间游标**不推进**（重开后仍会提醒这 5 篇）', d.next.posts === 10)
  const reopen = diffBadges(d.next, snap({ count: 15, open: true }))
  ok('⑥ 重新开放后把这批补出来', reopen.square === 5)
}

// ---- 我的互动差分 ----
{
  const prev: SeenState = { posts: 0, at: 1, mine: { p1: { c: 3, u: 1, d: 0 } } }
  const d = diffBadges(prev, snap({
    mine: [
      { postId: 'p1', comments: 5, up: 3, down: 1, lastCommentAt: 9, lastVoteAt: 9 },
      { postId: 'p2', comments: 1, up: 0, down: 0, lastCommentAt: 9, lastVoteAt: 0 },
    ],
  }))
  // p1: 评论 +2、赞踩 (3+1)-(1+0)=+3 ⇒ 5；p2 新稿件第一次出现：评论 1 + 0 ⇒ 1
  ok('⑦ 评论与赞踩分开累加后求和', d.mine === 6, `mine=${d.mine}`)
  ok('⑦ 游标更新到最新互动数', d.next.mine.p1.c === 5 && d.next.mine.p1.u === 3 && d.next.mine.p2.c === 1)
}

// ---- 互动计数下调 ----
{
  const prev: SeenState = { posts: 0, at: 1, mine: { p1: { c: 5, u: 4, d: 0 } } }
  const d = diffBadges(prev, snap({ mine: [{ postId: 'p1', comments: 3, up: 1, down: 0, lastCommentAt: 1, lastVoteAt: 1 }] }))
  ok('⑧ 删除评论/撤赞后不出现负数', d.mine === 0)
  ok('⑧ 游标跟着下调（否则下次涨回来会被算成新互动）', d.next.mine.p1.c === 3 && d.next.mine.p1.u === 1)
  const back = diffBadges(d.next, snap({ mine: [{ postId: 'p1', comments: 4, up: 1, down: 0, lastCommentAt: 2, lastVoteAt: 2 }] }))
  ok('⑧ 涨回一条只算一条（不是 4 条）', back.mine === 1)
}

// ---- 已读推进 ----
{
  const prev: SeenState = { posts: 5, at: 1, mine: { p1: { c: 1, u: 0, d: 0 } } }
  const cur = snap({ count: 9, mine: [{ postId: 'p1', comments: 3, up: 2, down: 0, lastCommentAt: 5, lastVoteAt: 5 }] })
  const afterSquare = markSquareRead(prev, cur)
  ok('⑨ 打开广场只清新稿游标', afterSquare.posts === 9)
  ok('⑨ 打开广场不清互动游标（T4：已读语义不误清）', afterSquare.mine.p1.c === 1)
  const afterMine = markMineRead(afterSquare, cur)
  ok('⑨ 进入「我的」才清互动游标', afterMine.mine.p1.c === 3 && afterMine.mine.p1.u === 2)
  ok('⑨ 清完再做差分就是 0 / 0（不会跳回来）',
    diffBadges(afterMine, cur).square === 0 && diffBadges(afterMine, cur).mine === 0)
  const fresh = markSquareRead(null, cur)
  ok('⑨ 没有游标时清读只建基线（不抛）', fresh.posts === 9 && fresh.mine.p1.c === 3)
}

// ---- 游标裁剪 ----
{
  const prev: SeenState = { posts: 1, at: 1, mine: { gone: { c: 9, u: 9, d: 9 }, alive: { c: 0, u: 0, d: 0 } } }
  // 服务端这次只回 alive：gone 已被删除，不该继续留在游标里（留着只会越攒越大）
  const next = seenFromSnapshot(snap({ mine: [{ postId: 'alive', comments: 2, up: 0, down: 0, lastCommentAt: 1, lastVoteAt: 0 }] }))
  ok('⑩ 已删除的稿件从游标里裁掉（否则越攒越大）', !('gone' in next.mine) && next.mine.alive.c === 2)
  ok('⑩ 旧游标里的条目不再参与（新游标只看当前响应）', !('gone' in prev && 'gone' in next.mine))
  // 游标取**当前观测值**：基线记 2，之后涨到 3 只算新增的 1 条
  const grown = diffBadges(next, snap({ mine: [{ postId: 'alive', comments: 3, up: 0, down: 0, lastCommentAt: 2, lastVoteAt: 0 }] }))
  ok('⑩ 游标取当前值（不是历史最高），涨回只算新增', grown.mine === 1)
}

// ---- 轮询节律 ----
{
  ok('⑪ 正常 90 秒一轮', pollDelay(0) === NORMAL_POLL_MS && NORMAL_POLL_MS === 90_000)
  ok('⑪ 连续失败退避 2 → 5 → 15 分钟', pollDelay(1) === 120_000 && pollDelay(2) === 300_000 && pollDelay(3) === 900_000)
  ok('⑪ 退避有上限（再失败也不超过 15 分钟）', pollDelay(50) === 900_000)
  ok('⑪ 429 时按 retryAfter（但至少 30 秒）', pollDelay(0, 45) === 45_000 && pollDelay(0, 3) === 30_000)
  ok('⑪ retryAfter 过大也收敛到 15 分钟', pollDelay(0, 99999) === 900_000)
}

console.log(`\ncommunityUpdates: ${pass} passed, ${fail} failed`)
if (fail) process.exitCode = 1
