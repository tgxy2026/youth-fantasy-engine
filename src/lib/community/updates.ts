// ============ 投稿广场 · 提醒游标与差分（3.9.1 · 方案 A 的客户端一半）============
//
// 【分工】服务端只回**绝对值**（累计发布数 + 自己稿件的互动数），这里负责三件事：
//   ① 把「上次看到哪里」存成游标；② 用绝对值减游标得到角标数字；③ 给出轮询节律。
//   差分放在客户端是有意的：服务端一旦按客户端游标算增量，任何人都能伪造游标，
//   或者干脆被一句「我没看过」骗成零提醒；而绝对值没有这个问题。
//
// 🔴 游标存 `yfe-ui:` 命名空间（`readTextPref/writeTextPref`），**按账号隔离**：
//    共享电脑换账号不该看见上一个人的未读；也**不上行**（不做服务端已读同步，
//    多设备各算各的 —— 手册里明写，不许暗示同步）。
// 🔴 首次运行只建基线、**不弹角标**：新设备/新账号一进来看到「128 条新投稿」，
//    用户第一反应是"这软件怎么回事"，而不是"哦有新内容"。
// 🔴 `seen > count`（换库、清库、回滚、服务端重算）视为**游标失效**：
//    静默重置、不弹角标 —— 宁可少提醒一次，也不误报一串不存在的新内容。
import { readTextPref, writeTextPref } from '@/lib/settings/uiPrefs'
import { fetchUpdates } from '@/lib/community/api'
import type { CommunityUpdatesPayload } from '@/lib/community/api'

/**
 * 拉一次服务端绝对值。
 * 🔴 这一层不是多余的包装：`api.ts` 的请求封装（信封解析 / 通道差异 / 409 语义）
 *    一旦被 `badgeStore` 直接引用，就会把整份社区接口层钉进首屏主包（实测 +3.7 kB）。
 *    经这里转一手，「接口层 + 游标差分」就一起落到同一个 `community-notify` 块，
 *    主包保持原样。**改这里之前先看主包体积**。
 */
export function pullUpdates(seenPosts?: number): Promise<CommunityUpdatesPayload> {
  return fetchUpdates(seenPosts)
}
/** 社区是否具备可用通道（网页恒真；桌面要求已配置云端传输） */
export { communityEndpointReady } from '@/lib/community/api'

/** 游标键前缀（完整键 = `community-seen::<accountKey>`，落在 `yfe-ui:` 命名空间下） */
export const SEEN_PREFIX = 'community-seen::'
/** 前台常驻轮询间隔；失败退避见 `pollDelay` */
export const NORMAL_POLL_MS = 90 * 1000
/** 角标上限：超过显示 99+（再大的数字既没意义也挤不下） */
export const BADGE_MAX = 99

/** 游标：`posts` 是「已看过的累计发布数」，`mine` 是每篇稿件上次看到的互动数 */
export interface SeenState {
  posts: number
  at: number
  mine: Record<string, { c: number; u: number; d: number }>
}

/** 可注入的偏好读写（测试用内存桩；生产用 `readTextPref/writeTextPref`） */
export interface PrefStore {
  read: (key: string) => string | null
  write: (key: string, v: string) => void
}

const defaultPrefs: PrefStore = { read: readTextPref, write: writeTextPref }

export function seenKey(accountKey: string): string {
  return `${SEEN_PREFIX}${accountKey || 'guest'}`
}

/** 读游标。任何异常（坏 JSON / 结构不对 / 存储不可用）一律当"没有游标"处理 */
export function readSeen(accountKey: string, prefs: PrefStore = defaultPrefs): SeenState | null {
  const raw = prefs.read(seenKey(accountKey))
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as Partial<SeenState> | null
    if (!parsed || typeof parsed !== 'object') return null
    const posts = Number(parsed.posts)
    if (!Number.isFinite(posts) || posts < 0) return null
    const mine: SeenState['mine'] = {}
    const src = parsed.mine
    if (src && typeof src === 'object' && !Array.isArray(src)) {
      for (const [id, v] of Object.entries(src as Record<string, unknown>)) {
        const row = v as { c?: unknown; u?: unknown; d?: unknown } | null
        if (!row || typeof row !== 'object') continue
        mine[id] = {
          c: Math.max(0, Number(row.c) || 0),
          u: Math.max(0, Number(row.u) || 0),
          d: Math.max(0, Number(row.d) || 0),
        }
      }
    }
    return { posts: Math.floor(posts), at: Math.max(0, Number(parsed.at) || 0), mine }
  } catch {
    return null
  }
}

export function writeSeen(accountKey: string, state: SeenState, prefs: PrefStore = defaultPrefs): void {
  try { prefs.write(seenKey(accountKey), JSON.stringify(state)) } catch { /* 写不进去只丢跨会话记忆 */ }
}

/** 把一份快照折成"当前值"（基线 / 已读推进都用它） */
export function seenFromSnapshot(snap: CommunityUpdatesPayload): SeenState {
  return {
    posts: Math.max(0, Number(snap.square.publishedCount) || 0),
    at: Math.max(0, Number(snap.serverNow) || 0),
    mine: mineMapOf(snap),
  }
}

/**
 * 只取「当前实际存在的稿件」的互动数。
 * 🔴 删掉的稿件要从游标里移除：留着它只会让游标越攒越大，
 *    而它的 id 再也不会出现在响应里，永远不会再被读到。
 * 🔴 游标一律取**当前观测值**（不取 min/max）：
 *    · 涨了 ⇒ 游标跟着涨，下次才不会把同一批互动再算一次；
 *    · 跌了（删评论 / 撤赞）⇒ 游标跟着跌，之后涨回来才只算新增的那几条。
 *    取 min 会让游标永远停在历史最高点，删完再涨就永远不提醒了。
 */
function mineMapOf(snap: CommunityUpdatesPayload): SeenState['mine'] {
  const next: SeenState['mine'] = {}
  for (const row of snap.mine || []) {
    next[row.postId] = {
      c: Math.max(0, Number(row.comments) || 0),
      u: Math.max(0, Number(row.up) || 0),
      d: Math.max(0, Number(row.down) || 0),
    }
  }
  return next
}

export interface BadgeDiff {
  /** 首次运行 / 游标失效 ⇒ 只建基线，不显示角标 */
  baseline: boolean
  /** 游标比服务端计数还大 ⇒ 已静默重置（给上层记一行日志用，不弹提示） */
  reset: boolean
  square: number
  mine: number
  next: SeenState
}

/**
 * 差分。纯函数：给定「上次的游标」与「这次的服务端快照」，算出角标与新的游标。
 *
 * `square`：广场关闭时恒为 0（前端不显示新稿角标），但**游标不推进** ——
 *   重新开放后那批稿件仍会算作"还没看"，不会被悄悄吃掉。
 * `mine`：评论与赞踩分开累加后求和；都取 `max(0, …)`，计数下调不会被算成负数。
 */
export function diffBadges(prev: SeenState | null, snap: CommunityUpdatesPayload): BadgeDiff {
  const count = Math.max(0, Number(snap.square?.publishedCount) || 0)
  if (!prev) {
    return { baseline: true, reset: false, square: 0, mine: 0, next: seenFromSnapshot(snap) }
  }
  if (prev.posts > count) {
    // 服务端计数比我们记的还少：换库 / 清库 / 回滚。静默重置，绝不误报。
    return { baseline: true, reset: true, square: 0, mine: 0, next: seenFromSnapshot(snap) }
  }
  const open = snap.square?.open !== false
  const square = open ? clampCount(count - prev.posts) : 0
  let mine = 0
  for (const row of snap.mine || []) {
    const old = prev.mine?.[row.postId] || { c: 0, u: 0, d: 0 }
    const c = Math.max(0, Number(row.comments) || 0)
    const u = Math.max(0, Number(row.up) || 0)
    const d = Math.max(0, Number(row.down) || 0)
    mine += Math.max(0, c - old.c) + Math.max(0, (u + d) - (old.u + old.d))
  }
  return {
    baseline: false,
    reset: false,
    square,
    mine: clampCount(mine),
    next: {
      // 广场关闭时不推进 posts（见函数注释）；mine 照常推进（互动与广场开关无关）
      posts: open ? count : prev.posts,
      at: Math.max(0, Number(snap.serverNow) || prev.at),
      mine: mineMapOf(snap),
    },
  }
}

/** 打开广场 ⇒ 新稿角标清零（只清 square，「我的」要进「我的」才清） */
export function markSquareRead(seen: SeenState | null, snap: CommunityUpdatesPayload): SeenState {
  const base = seen || seenFromSnapshot(snap)
  return { ...base, posts: Math.max(0, Number(snap.square?.publishedCount) || 0), at: Math.max(0, Number(snap.serverNow) || base.at) }
}

/** 进入「我的」⇒ 互动角标清零 */
export function markMineRead(seen: SeenState | null, snap: CommunityUpdatesPayload): SeenState {
  const base = seen || seenFromSnapshot(snap)
  return { ...base, mine: mineMapOf(snap), at: Math.max(0, Number(snap.serverNow) || base.at) }
}

/** 角标文本：0 不显示、>99 显示 `99+` */
export function badgeText(n: number): string {
  const v = Math.max(0, Math.floor(Number(n) || 0))
  if (v <= 0) return ''
  return v > BADGE_MAX ? `${BADGE_MAX}+` : String(v)
}

/**
 * 下一次轮询的等待时间。
 * @param failures 连续失败次数（成功后调用方复位 0）
 * @param retryAfterSec 服务端 429 给的 `retryAfter`（秒），有就听它的
 *   · 正常 90 秒；
 *   · 连续失败 2 → 5 → 15 分钟（**上限 15 分钟**，不再无限拉长）；
 *   · 429 时按 `retryAfter`，但不低于 30 秒、不高于 15 分钟 —— 服务端说 3 秒就 3 秒太容易被刷。
 */
export function pollDelay(failures: number, retryAfterSec = 0): number {
  const wait = Number(retryAfterSec) || 0
  if (wait > 0) return Math.min(15 * 60 * 1000, Math.max(30 * 1000, wait * 1000))
  if (failures <= 0) return NORMAL_POLL_MS
  if (failures === 1) return 2 * 60 * 1000
  if (failures === 2) return 5 * 60 * 1000
  return 15 * 60 * 1000
}

function clampCount(n: number): number {
  const v = Math.floor(Number(n) || 0)
  return v > 0 ? v : 0
}
