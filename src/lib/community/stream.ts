// ============ 投稿广场 · 实时推送客户端（3.9.1 · 方案 B 的客户端一半）============
//
// 两个载体，一套语义：
//    · 网页：原生 `EventSource`（同源，Cookie 自动带）；
//    · 桌面：主进程 `net:stream:*` 通道（`window.electronNet`），令牌**不出主进程**，
//      渲染层只给一个受限的 `secretRef='cloud:token'`。
//
// 🔴 网页版**不能**给 `EventSource` 设自定义请求头（规范如此），所以带不了
//    `X-YFE-Account-Context`。它的账号隔离比 `/updates`（普通 fetch，能带，切号 409）
//    **弱一档**，靠两件事兜底：
//      ① 连接时绑定会话（服务端按 uid 建房间）；
//      ② 切号 / 退出登录时服务端 `revoke(uid)` 主动掐断。
//    旧页面在这种情况下会拿到 401，客户端**停流并提示刷新页面**，不做无限重试。
//    这条差异必须写进手册，不许对外说成「和别的接口一样安全」。
// 🔴 不做 `Last-Event-ID` 重放：断线期间漏的事件由重连后的 `/updates` 全量校正兜住。
//
// 这个文件必须**能被单独切成一个 chunk**（`community-notify`，见 vite.config.ts），
// 并且只在确实要连流时才 `import()`：它带着事件解析与重连状态机，不该进首屏主包。
import { cloudBase } from '@/lib/cloud/syncApi'
import { WEB } from '@/lib/app/platform'

/** 断线重连退避（毫秒）：1s → 2s → 5s → 15s → 30s（上限） */
const RETRY_MS = [1000, 2000, 5000, 15000, 30000]
/** 连续 3 次握不上手 ⇒ 判定为"这个环境用不了流"，退化轮询，10 分钟后再试 */
const DEGRADE_AFTER = 3
const DEGRADE_RETRY_MS = 10 * 60 * 1000
/** 判定连接已死的静默阈值（只在能看到原始字节的桌面通道上生效） */
const DEAD_AFTER_MS = 60 * 1000

export type StreamStatus = 'connecting' | 'live' | 'degraded' | 'stopped'

export interface StreamHello { serverNow: number; publishedCount: number; heartbeatMs: number }
export interface StreamPublished { id: string; title: string; tags: string[]; at: number }
export interface StreamUnpublished { id: string; reason: string }
export interface StreamComment { postId: string; at: number; commentId: string }
export interface StreamVote { postId: string; up: number; down: number; at: number }

export interface StreamCallbacks {
  onHello?: (p: StreamHello) => void
  onPublished?: (p: StreamPublished) => void
  onUnpublished?: (p: StreamUnpublished) => void
  onComment?: (p: StreamComment) => void
  onVote?: (p: StreamVote) => void
  onStatus?: (status: StreamStatus, detail?: string) => void
  /** 会话已失效（401）：调用方应停流并提示刷新页面，不要自动重试 */
  onAuthLost?: () => void
}

export interface StreamHandle { stop: () => void }

/** 退避序列（纯函数，供测试钉住"不会无限拉长、也不会退化成 0 秒重连"） */
export function nextRetryMs(attempt: number): number {
  const i = Math.max(0, Math.min(RETRY_MS.length - 1, Math.floor(Number(attempt) || 0)))
  return RETRY_MS[i]
}

/**
 * 握手/连接失败的分类（纯函数）。三档而不是两档，是因为它们的处置完全不同：
 *   · `degrade`：服务端明确说"别连了"（开关关闭 / 满员）⇒ 退化轮询、别打扰用户；
 *   · `stop`：会话失效（401/403）⇒ 停流并提示刷新，重试只会一直 401；
 *   · `retry`：网络抖动 / 502 / 超时 ⇒ 按退避重连。
 */
export function classifyStreamFailure(status: number, code = ''): 'retry' | 'degrade' | 'stop' {
  if (status === 401 || status === 403) return 'stop'
  if (code === 'STREAM_FULL' || code === 'STREAM_DISABLED' || code === 'STREAM_CLOSED') return 'degrade'
  // 404 = 旧服务端根本没这个路由（升级顺序：网页先发、服务端后发）。稳定退化轮询，别当网络故障重试
  if (status === 404 || status === 503) return 'degrade'
  return 'retry'
}

/**
 * 切分 SSE 字节流（纯函数）。
 * 返回完整帧与**尚未收完的尾巴**：调用方把尾巴留到下一块再拼，
 * 否则跨 chunk 切开的 `data:` 会被当成坏 JSON 丢掉（实测最容易踩的一处）。
 * 注释行（`:hb`）不是事件，直接丢弃；没有 `data:` 的空事件也丢。
 */
export function parseSseFrames(buffer: string): { frames: Array<{ name: string; data: unknown }>; rest: string } {
  const frames: Array<{ name: string; data: unknown }> = []
  let rest = buffer
  for (;;) {
    const idx = rest.indexOf('\n\n')
    if (idx < 0) break
    const block = rest.slice(0, idx)
    rest = rest.slice(idx + 2)
    if (!block || block.startsWith(':')) continue
    const name = /^event: (.+)$/m.exec(block)?.[1] || 'message'
    const raw = /^data: (.+)$/m.exec(block)?.[1]
    if (raw === undefined) continue
    let data: unknown = raw
    try { data = JSON.parse(raw) } catch { data = raw }
    frames.push({ name, data })
  }
  return { frames, rest }
}

function streamUrl(): string {
  return `${cloudBase()}/api/community/stream`
}

/** 桌面通道的最小类型面（preload 已暴露；这里不引 electron 类型） */
interface ElectronNetLike {
  streamStart?: (payload: {
    id: string; url: string; method?: string; headers?: Record<string, string>; secretRef?: string
  }) => Promise<{ ok: boolean; status?: number; error?: string }>
  streamCancel?: (id: string) => Promise<unknown>
  onStreamEvent?: (cb: (msg: { id: string; type: string; chunk?: Uint8Array; error?: string }) => void) => () => void
}

function electronNet(): ElectronNetLike | null {
  if (typeof window === 'undefined') return null
  const net = (window as unknown as { electronNet?: ElectronNetLike }).electronNet
  return net && typeof net.streamStart === 'function' ? net : null
}

/**
 * 开始订阅。返回 `{ stop }`；调用方负责在切号/退出登录/组件卸载时 stop。
 * 🔴 每次 stop 都取消在途请求：桌面走 `streamCancel`，网页关掉 `EventSource`。
 *    顺序上必须先取消**再**清令牌 —— 反了的话取消请求会因为令牌已清而 401，取消本身失败。
 */
export function startCommunityStream(cb: StreamCallbacks): StreamHandle {
  let stopped = false
  let attempt = 0
  let retryTimer: ReturnType<typeof setTimeout> | null = null
  let watchdog: ReturnType<typeof setInterval> | null = null
  let lastByteAt = Date.now()
  let es: EventSource | null = null
  let netId = ''
  let unsubscribe: (() => void) | null = null

  const status = (s: StreamStatus, detail?: string) => { if (!stopped) cb.onStatus?.(s, detail) }

  function clearTimers() {
    if (retryTimer) { clearTimeout(retryTimer); retryTimer = null }
    if (watchdog) { clearInterval(watchdog); watchdog = null }
  }

  function schedule(forceDegrade = false) {
    if (stopped) return
    clearTimers()
    /**
     * 🔴 连续失败到 DEGRADE_AFTER 次就必须**降级**（10 分钟再试），不能继续按 30 秒上限重连：
     *    服务端已经明确"这个环境连不上"（旧服务端 404 / 代理拦截 / 满员），
     *    每 30 秒一次只会让日志噪声和电量消耗都变成长期问题。角标靠轮询照常工作。
     */
    if (forceDegrade || attempt >= DEGRADE_AFTER) {
      status('degraded')
      retryTimer = setTimeout(() => { retryTimer = null; attempt = 0; connect() }, DEGRADE_RETRY_MS)
      return
    }
    const wait = nextRetryMs(attempt)
    attempt += 1
    status('connecting')
    retryTimer = setTimeout(() => { retryTimer = null; connect() }, wait)
  }

  function dispatch(name: string, data: unknown) {
    const d = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>
    switch (name) {
      case 'hello':
        attempt = 0
        status('live')
        cb.onHello?.({
          serverNow: Number(d.serverNow) || 0,
          publishedCount: Math.max(0, Number(d.publishedCount) || 0),
          heartbeatMs: Math.max(1000, Number(d.heartbeatMs) || 25000),
        })
        return
      case 'post.published':
        cb.onPublished?.({
          id: String(d.id || ''),
          title: String(d.title || ''),
          tags: Array.isArray(d.tags) ? d.tags.map((t) => String(t)) : [],
          at: Number(d.at) || 0,
        })
        return
      case 'post.unpublished':
        cb.onUnpublished?.({ id: String(d.id || ''), reason: String(d.reason || 'takedown') })
        return
      case 'mine.comment':
        cb.onComment?.({ postId: String(d.postId || ''), at: Number(d.at) || 0, commentId: String(d.commentId || '') })
        return
      case 'mine.vote':
        cb.onVote?.({
          postId: String(d.postId || ''), up: Math.max(0, Number(d.up) || 0),
          down: Math.max(0, Number(d.down) || 0), at: Number(d.at) || 0,
        })
        return
      case 'revoked':
        // 服务端因为你换了账号/退出登录主动断开：停流，由上层决定后续（通常提示刷新）
        cb.onAuthLost?.()
        stop()
        return
      case 'close':
        // 服务端重启：走正常退避重连，不当作错误
        schedule(false)
        return
      default:
    }
  }

  function connectWeb() {
    if (typeof EventSource === 'undefined') { status('degraded', 'no-eventsource'); return }
    status('connecting')
    try {
      es = new EventSource(streamUrl())
    } catch {
      schedule()
      return
    }
    es.addEventListener('hello', (e) => dispatch('hello', parseData(e)))
    es.addEventListener('post.published', (e) => dispatch('post.published', parseData(e)))
    es.addEventListener('post.unpublished', (e) => dispatch('post.unpublished', parseData(e)))
    es.addEventListener('mine.comment', (e) => dispatch('mine.comment', parseData(e)))
    es.addEventListener('mine.vote', (e) => dispatch('mine.vote', parseData(e)))
    es.addEventListener('revoked', () => dispatch('revoked', {}))
    es.addEventListener('close', () => dispatch('close', {}))
    es.onerror = () => {
      // 🔴 浏览器内建重连不可关，只能自己接管：先关掉再按我们的退避重排，
      //    否则会出现"浏览器的 3 秒重连"和"我们的 30 秒退避"同时打在服务端上。
      try { es?.close() } catch { /* 已关闭 */ }
      es = null
      if (stopped) return
      schedule()
    }
  }

  function connectDesktop(net: ElectronNetLike) {
    status('connecting')
    netId = `cmn-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
    lastByteAt = Date.now()
    let buf = ''
    unsubscribe = net.onStreamEvent?.((msg) => {
      if (msg.id !== netId) return
      lastByteAt = Date.now()
      if (msg.type === 'chunk' && msg.chunk) {
        buf += new TextDecoder().decode(msg.chunk)
        const { frames, rest } = parseSseFrames(buf)
        buf = rest
        for (const f of frames) dispatch(f.name, f.data)
        return
      }
      if (msg.type === 'end') { schedule(false); return }
      if (msg.type === 'error') { schedule(false) }
    }) || null
    // 静默判死：桌面通道能看到原始字节，所以 `:hb` 心跳是真能看出"连接还活着"的
    watchdog = setInterval(() => {
      if (stopped) return
      if (Date.now() - lastByteAt < DEAD_AFTER_MS) return
      try { net.streamCancel?.(netId) } catch { /* 已断开 */ }
      schedule(false)
    }, 15 * 1000)

    void (net.streamStart?.({
      id: netId,
      url: streamUrl(),
      method: 'GET',
      headers: { Accept: 'text/event-stream' },
      // 🔴 唯一受限的云凭证 ref：主进程会校验「目标 origin === 登录服务器」并覆盖 Authorization，
      //    渲染层拿不到令牌原文，也不能自己指定别的 `cloud:*`。
      secretRef: 'cloud:token',
    }) ?? Promise.resolve({ ok: false, status: 0 })).then((res) => {
      if (stopped) return
      if (res && res.ok) return
      const kind = classifyStreamFailure(Number('status' in res ? res.status : 0) || 0, '')
      if (kind === 'stop') { cb.onAuthLost?.(); stop(); return }
      schedule(kind === 'degrade')
    }).catch(() => { if (!stopped) schedule() })
  }

  function connect() {
    if (stopped) return
    const net = electronNet()
    if (!WEB && net) { connectDesktop(net); return }
    connectWeb()
  }

  function stop() {
    if (stopped) return
    clearTimers()
    try { es?.close() } catch { /* 已关闭 */ }
    es = null
    unsubscribe?.()
    unsubscribe = null
    if (netId) { try { void electronNet()?.streamCancel?.(netId) } catch { /* 已断开 */ } }
    netId = ''
    // 顺序：先清理再置位 —— 否则 `status()` 里的 `!stopped` 守卫会把最后这条状态吞掉
    status('stopped')
    stopped = true
  }

  connect()
  return { stop }
}

/** `EventSource` 的 `event.data` 是字符串，统一按 JSON 解析（失败就当空对象，不抛） */
function parseData(e: MessageEvent): unknown {
  try { return JSON.parse(String((e as MessageEvent).data || '{}')) } catch { return {} }
}
