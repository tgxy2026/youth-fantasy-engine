// ============ 投稿广场 · 角标状态仓（3.9.1）============
//
// 【为什么是模块级 store 而不是 React state】
//   角标要被四处同时读到：项目中心按钮、侧栏页签、广场顶部提示条、「我的」子标签。
//   把状态放在 App 里就得层层 props，而 `src/App.tsx` **已经 799 行、贴着结构闸 800**，
//   再挂一个 hook 就顶闸了。模块级快照 + `useSyncExternalStore` 让各处只读订阅，
//   零 props、零 App 改动 —— 与 `installWebTabGuard()` / `registerChangeWatch()` 同一形态，
//   从 `src/main.tsx` 按 `install*()` 约定装配。
//
// 🔴 角标数字**只由服务端绝对值差分得出**（`lib/community/updates.ts`）：
//    SSE 事件只负责"立刻触发一次校正"，不自己记增量。自己累加会在断线、重放、
//    漏事件时和服务端对不上，且出错后无法自愈；拉一次绝对值永远能自愈。
// 🔴 未登录 / 游客 / 便携版 / 社区不可用 ⇒ **不挂载、零请求**（`bootstrap` 直接返回）。
// 🔴 任何失败都不弹错、不影响写作：角标保持最近已知值，接口 404（旧服务端）
//    直接关掉本模块 24 小时。
import type { CommunityUpdatesPayload } from '@/lib/community/api'
import {
  communityEndpointReady, diffBadges, markMineRead, markSquareRead, pollDelay, pullUpdates,
  readSeen, writeSeen,
} from '@/lib/community/updates'
import type { SeenState } from '@/lib/community/updates'
import type { StreamHandle, StreamStatus } from '@/lib/community/stream'
import { WEB, WEB_CLOUD, WEB_GUEST } from '@/lib/app/platform'
import { PORTABLE } from '@/lib/storage/fileBackend'
import { getSyncAccountId } from '@/lib/app/syncBoot'
import { DESKTOP_ACCOUNT_EVENT } from '@/lib/cloud/desktopLogin'

export interface CommunityBadgeSnapshot {
  /** 广场新投稿未读（0 = 不显示；渲染层负责 99+） */
  square: number
  /** 我的稿件互动未读（评论 + 赞踩增量） */
  mine: number
  /** 基线是否已建立：无基线时不显示任何角标（避免新设备一进来看到"128 条新"） */
  ready: boolean
  /** 实时通道状态；`off` = 未启用（未登录 / 便携版 / 已停） */
  stream: 'off' | StreamStatus
  /** 账号已变化或会话失效：界面应提示"请刷新页面"，不再自动重试 */
  needsReload: boolean
  at: number
}

const IDLE: CommunityBadgeSnapshot = { square: 0, mine: 0, ready: false, stream: 'off', needsReload: false, at: 0 }
/** 事件触发的校正最小间隔：避免一小时内几百条事件把 /updates 打到 429 */
const EVENT_POLL_MIN_MS = 5000
/** 回到前台/窗口聚焦时的最小间隔（防抖） */
const FOCUS_MIN_MS = 15000
/** 尚未登录时的重探间隔与次数（桌面版启动时云端账号可能还在解析中） */
const BOOT_RETRY_MS = 15000
const BOOT_RETRY_MAX = 20

let snapshot: CommunityBadgeSnapshot = IDLE
const listeners = new Set<() => void>()
/** 最近一次服务端快照：清未读时要用它的绝对值推进游标，而不是读本机时钟猜 */
let lastSnap: CommunityUpdatesPayload | null = null
let lastPollAt = 0
let accountKey = ''
let timer: ReturnType<typeof setTimeout> | null = null
let failures = 0
let bootTries = 0
let installed = false
let stopped = false
let streamHandle: StreamHandle | null = null
let streamWanted = false
/** 旧服务端（404）时本会话/24h 内不再探活 */
let disabledUntil = 0
/**
 * 「用户已经点开看过了，但这一刻还没有可用的服务端快照」。
 * 🔴 必须单独记：首次轮询还没回来时用户就打开了广场，若只把界面数字清成 0，
 *    紧接着的那次轮询会把同一批稿件重新算成"新"——角标当场又跳回来。
 *    置位后下一次轮询把游标直接推到当前值，这批稿件就不再提醒。
 */
let squareClearPending = false
let mineClearPending = false

function emit(patch: Partial<CommunityBadgeSnapshot>): void {
  const next: CommunityBadgeSnapshot = { ...snapshot, ...patch }
  const changed = (Object.keys(patch) as Array<keyof CommunityBadgeSnapshot>).some((k) => snapshot[k] !== next[k])
  if (!changed) return
  snapshot = next
  for (const fn of listeners) { try { fn() } catch { /* 单个订阅者出错不能拖垮其他人 */ } }
}

export function subscribe(fn: () => void): () => void {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}

export function getSnapshot(): CommunityBadgeSnapshot {
  return snapshot
}

/** 当前账号标识（空串 = 不该挂载：游客 / 便携版 / 未登录云端） */
function currentAccountKey(): string {
  if (typeof window === 'undefined') return ''
  if (PORTABLE && !WEB_CLOUD && !WEB_GUEST) return ''
  if (WEB) {
    const w = window as unknown as { __YFE_USER__?: { id?: string }; __YFE_GUEST__?: boolean }
    if (w.__YFE_GUEST__) return ''
    return w.__YFE_USER__?.id ? String(w.__YFE_USER__.id) : ''
  }
  try {
    const id = getSyncAccountId()
    return id ? `cloud:${id}` : ''
  } catch {
    return ''
  }
}

function clearTimer(): void {
  if (timer) { clearTimeout(timer); timer = null }
}

function schedule(ms: number): void {
  if (stopped) return
  clearTimer()
  timer = setTimeout(() => { timer = null; void poll() }, Math.max(1000, ms))
}

/**
 * 拉一次绝对值并对齐游标。这是**唯一**改变角标数字的路径。
 * 失败分三类，处置完全不同（见 `pollDelay` 与 404 分支）。
 */
async function poll(): Promise<void> {
  if (stopped || !accountKey) return
  if (Date.now() < disabledUntil) return
  const startedAt = Date.now()
  try {
    const snap = await pullUpdates()
    lastSnap = snap
    lastPollAt = startedAt
    const prev: SeenState | null = readSeen(accountKey)
    const diff = diffBadges(prev, snap)
    // 🔴 先写游标再展示：万一写盘失败，下次还会算成"新"，不会把没提醒的内容永久吞掉
    let next = diff.next
    let square = diff.square
    let mine = diff.mine
    if (squareClearPending) {
      // 用户已经点开看过了，只是那会儿还没有快照：这批不再提醒
      next = markSquareRead(next, snap)
      square = 0
      squareClearPending = false
    }
    if (mineClearPending) {
      next = markMineRead(next, snap)
      mine = 0
      mineClearPending = false
    }
    writeSeen(accountKey, next)
    failures = 0
    emit({ square, mine, ready: true, at: snap.serverNow })
    schedule(pollDelay(0))
  } catch (e) {
    // 🔴 只按字段判，不 `instanceof CommunityError`：那会把整份社区接口层静态拉进主包
    const err = e as { status?: number; code?: string; retryAfter?: number } | null
    const status = Number(err?.status) || 0
    const code = String(err?.code || '')
    if (status === 401 || code === 'UNAUTHORIZED') {
      // 会话失效 / 已切号：停流 + 提示刷新，不再自动重试（继续试只会一直 401）
      stopStream()
      emit({ needsReload: true, stream: 'off' })
      return
    }
    if (status === 404) {
      // 旧服务端没有这个接口：本模块直接关闭，24 小时不再探活，功能不报错
      disabledUntil = Date.now() + 24 * 3600 * 1000
      stopStream()
      emit({ square: 0, mine: 0, ready: false, stream: 'off' })
      return
    }
    if (code === 'RATE_LIMITED' && Number(err?.retryAfter) > 0) {
      schedule(pollDelay(0, Number(err?.retryAfter)))
      return
    }
    failures += 1
    // 失败不打扰：角标保持最近已知值，只是这一轮没更新（T5）
    schedule(pollDelay(failures))
  }
}

/** 事件触发的校正：有最小间隔，避免被密集事件打到限流 */
function requestEventPoll(): void {
  if (stopped || !accountKey) return
  const since = Date.now() - lastPollAt
  if (since >= EVENT_POLL_MIN_MS) { void poll(); return }
  schedule(EVENT_POLL_MIN_MS - since)
}

function stopStream(): void {
  streamWanted = false
  try { streamHandle?.stop() } catch { /* 已断开 */ }
  streamHandle = null
}

async function startStream(): Promise<void> {
  if (streamHandle || !accountKey || Date.now() < disabledUntil) return
  streamWanted = true
  try {
    // 单独 chunk（vite.config.ts 的 `community-notify`）：流客户端不该进首屏主包
    const mod = await import('@/lib/community/stream')
    if (!streamWanted || stopped) return
    const handle = mod.startCommunityStream({
      // 所有事件都只做一件事：立刻校正一次绝对值。事件本身不参与累加。
      onHello: () => { requestEventPoll() },
      onPublished: () => { requestEventPoll() },
      onUnpublished: () => { requestEventPoll() },
      onComment: () => { requestEventPoll() },
      onVote: () => { requestEventPoll() },
      onStatus: (status) => { emit({ stream: status }) },
      onAuthLost: () => { stopStream(); emit({ needsReload: true, stream: 'off' }) },
    })
    /**
     * 🔴 赋值后再补一次检查：`onAuthLost` 可能在 `startCommunityStream` 内**同步**触发
     *    （握手立即 401 的分支）。那一刻 `streamHandle` 还是 null，`stopStream()` 停不掉它，
     *    于是刚建立的连接会"泄漏"到下一次换号。这里把句柄收下、发现已不想要就当场停。
     */
    streamHandle = handle
    if (!streamWanted) { handle.stop(); streamHandle = null }
  } catch {
    // 动态 chunk 拉不到（离线 / 旧缓存）：当作没有流，角标靠轮询照常工作
    streamHandle = null
  }
}

/** 装配：只在确实该挂载时才会真的发请求 */
function bootstrap(): void {
  if (stopped) return
  if (Date.now() < disabledUntil) return
  const key = currentAccountKey()
  if (!key || !communityEndpointReady()) {
    // 没有账号（游客 / 便携版）或社区不可用：保持零请求，过一会儿再看一次
    bootTries += 1
    if (bootTries <= BOOT_RETRY_MAX) schedule(BOOT_RETRY_MS)
    return
  }
  bootTries = 0
  accountKey = key
  emit({ needsReload: false })
  void poll()
  void startStream()
}

/**
 * 从 `main.tsx` 装配（与 `installWebTabGuard()` / `registerChangeWatch()` 同一约定）。
 * 幂等：重复调用不会叠加监听器。
 */
export function installCommunityBadge(): void {
  if (installed || typeof window === 'undefined') return
  installed = true
  /** 账号可能变化的三处入口：联网恢复、桌面版换号、回到前台 */
  const onAccountMaybeChanged = () => {
    const key = currentAccountKey()
    if (key !== accountKey) {
      // 换号 / 退出登录：先停流（服务端也会 revoke），再重建基线（新账号不该看见旧账号的未读）
      stopStream()
      clearTimer()
      accountKey = key
      lastSnap = null
      failures = 0
      emit({ square: 0, mine: 0, ready: false, needsReload: false })
    }
    bootstrap()
  }
  window.addEventListener('online', onAccountMaybeChanged)
  window.addEventListener(DESKTOP_ACCOUNT_EVENT, onAccountMaybeChanged)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return
    if (Date.now() - lastPollAt < FOCUS_MIN_MS) return
    requestEventPoll()
  })
  bootstrap()
}

/** 立即校正一次（广场加载完、投稿/评论成功后调用） */
export function refreshCommunityBadgeNow(): void {
  requestEventPoll()
}

/** 打开广场 ⇒ 清「新投稿」角标（只清 square；「我的」要进「我的」才清） */
export function markSquareBadgeRead(): void {
  emit({ square: 0 })
  if (!accountKey) return
  const snap = lastSnap
  const seen = readSeen(accountKey)
  if (snap) writeSeen(accountKey, markSquareRead(seen, snap))
  else squareClearPending = true
}

/** 进入「我的」⇒ 清互动角标 */
export function markMineBadgeRead(): void {
  emit({ mine: 0 })
  if (!accountKey) return
  const snap = lastSnap
  const seen = readSeen(accountKey)
  if (snap) writeSeen(accountKey, markMineRead(seen, snap))
  else mineClearPending = true
}
