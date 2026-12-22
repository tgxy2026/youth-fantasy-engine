// 同步传输层抽象（#031 云盘中转同步）。
// 只做一件事：把「字节怎么落地 / 怎么读回来」与加密、载荷结构、rev 三路合并解耦。
//  - FileTransport：唯一在用的实现 —— 读写用户选定同步目录里的 .yfe 文件，
//    由 OneDrive / 百度网盘 / 坚果云 / WPS 云盘 等客户端负责跨设备搬运，全程不经过任何服务器。
//  - IdleTransport：未开启同步时的占位实现（一切操作按「不可用」上报，上层据此回退本机存储）。
//    ⚠️ 2026-09 服务器下线后移除：原先这里放的是走 /api/sync 的 HttpTransport（依赖服务器的中心化同步）。
// 加密、载荷结构、rev 三路合并、#030 空推防护均已迁至 syncCore.ts（本文件不再承担），
// 这里只负责「字节怎么落地 / 怎么读回来」，并把「文件不存在」与「读取失败」如实分开上报。

import { SYNC_POLL_MS, SYNC_HIDDEN_POLL_MS, CLOUD_DIR_PUSH_DEBOUNCE_MS, CLOUD_DIR_PUSH_MAX_WAIT_MS } from '@/lib/constants'
import { webcrypto } from '@/lib/storage/webcrypto'

export interface RawSyncResponse {
  status: number // 200 成功 / 401 码失效 / 409 冲突 / 413 过大 / 422 空推拒绝 / 0 网络异常（仅 http）
  rev?: number
  /** 同一 rev 下区分并发写入；旧同步文件缺少此字段时为 undefined。 */
  version?: string
  enc?: string | null
}

export interface SyncTransport {
  mode: 'none' | 'file'
  /** 可选槽位标识（用于按同步目标隔离持久化基线哈希）。 */
  slotKey?: string
  /** 可选空闲推送防抖间隔（ms）；未设置时沿用 SAVE_DEBOUNCE_MS。 */
  pushDebounceMs?: number
  /** 可选持续编辑时的最长等待推送间隔（ms）。 */
  pushMaxWaitMs?: number
  /** 告知当前密钥（派生文件槽位名；固定文件名模式下不影响槽位）。 */
  setCode(code: string): void
  /**
   * 拉取远端快照。
   * 文件模式无 401/429：文件**不存在**视为空库（status 200 + rev 0）；
   * 文件**读取失败或内容损坏**则返回 status 0 —— 上层按「不可用/离线」回退本地，
   * 绝不会当成空库（那会导致后续 push 覆盖云端真实数据）。HTTP 模式 status 0 = 网络异常。
   */
  pull(): Promise<RawSyncResponse>
  /**
   * 推送快照：baseRev 本地基线 rev，enc 加密载荷。
   * 文件模式下若远端读不到或已损坏，返回 status 0（拒绝写入）而非盲写覆盖。
   */
  /** baseVersion 为可选兼容参数；既有 transport mock / 调用方仍以第二参传 enc。 */
  push(baseRev: number, enc: string, baseVersion?: string): Promise<RawSyncResponse>
  /** 启动远端变更监听（文件模式定时轮询；HTTP 模式无操作）。 */
  /**
   * 轮询远端 rev。
   * 🔴 `onRemoteChange` **可以返回 false**，含义是「这次变更没能处理成功」——
   *    此时 latched 的 rev / version **不推进**，下一轮轮询仍会判定 changed 并再次回调
   *    （3.1.1 第四轮审计：此前 latch 在回调**之前**就更新，回调里的异常被吞掉后
   *     `changed` 恒为 false ⇒ 那批远端改动**永远收不到**，而注释却写着「下次轮询重试」）。
   */
  startWatch(onRemoteChange: () => void | boolean | Promise<void | boolean>): void
  stopWatch(): void
}

// ============ 云盘文件中转 · 共享常量（#032）============
/**
 * 内置默认加密密钥（网页版云盘模式 / 桌面 / 便携版共用）。
 *
 * 为什么不需要用户填密码：文件同步走的是用户自己的网盘，不过任何服务器，
 * 加密只需要两端一致即可 —— 故用内置常量：所有设备同一密钥 → 指向同一目录就能互通。
 *
 * 安全边界（必须在 UI 如实告知用户）：此密钥是公开的源码常量，加密强度等同于「混淆」，
 * 仅防云盘明文扫描与误看，**不足以对抗蓄意破解**。机密稿件请放在私人目录、不要共享。
 */
export const DEFAULT_CLOUD_KEY = 'YFE-CLOUD-FILE-SYNC-V1'

/** 云盘同步文件名（固定，便于用户在云盘目录里认出它）。 */
export const CLOUD_FILE_NAME = '青春幻想引擎-同步数据.yfe'

/**
 * 网页版目录句柄里的一个**文件**句柄（只声明本项目用到的成员）。
 * 只在本文件用 → **不 export**（`audit-dead` 的「多余 export」清单是刻意压着的）。
 */
interface FsaFileHandle {
  getFile(): Promise<{ text(): Promise<string> }>
  createWritable(): Promise<{ write(text: string): Promise<void>; close(): Promise<void> }>
}

/**
 * 网页版目录句柄（只声明本项目用到的成员）。
 *
 * 🔴 为什么不用标准库的 `FileSystemDirectoryHandle`（2026-09-20 收窄 any 时的**真发现**）：
 *    本项目调用的 `requestPermission()` 是 **Chromium 的早期实现**，标准 `FileSystemHandle`
 *    类型里**并没有它** —— 换成标准类型后这行直接报「属性不存在」。而原先的 `any` 把这个
 *    「实现与标准的差异」彻底藏住了。故在此显式声明成**可选成员**，调用点用 `?.` 兜底：
 *    既说清了「它可能不存在」，也保留了「不支持就跳过」的现有行为。
 */
/** 同上：只在本文件用 → 不 export（它经由 `SyncDirHandle` 联合对外可见，但外部无需直接命名它） */
interface FsaDirHandle {
  requestPermission?(opts: { mode: string }): Promise<unknown>
  getFileHandle(name: string, opts?: { create?: boolean }): Promise<FsaFileHandle>
}

/**
 * preload 注入的 IPC 桥（`electron/main.cjs` 定义）。
 *
 * 🔴 本项目内**没有**它的类型来源（主进程是 CJS，不在前端 tsconfig 里），故按**用到的成员**
 *    声明最小形状。三个方法全是**可选** —— 老版本主进程可能没有它们，调用点一律用
 *    `typeof x === 'function'` 运行时把守（这是真实约束，不是保守）。
 */
export interface ElectronStoreBridge {
  /** 新契约返回 `{ok,text}` / `{ok,reason}`；旧契约（2.0.1 及更早）返回 `string | null` */
  syncRead?(p: string): Promise<unknown> | unknown
  /** 主进程写失败时**返回 `{ok:false}` 而不抛** —— 不查返回值就等于「以为写成功了」 */
  syncWrite?(p: string, text: string): Promise<unknown> | unknown
  chooseSyncDir?(): Promise<string | null>
}

/**
 * Node `fs` 模块的**最小形状**（只声明本项目用到的三个 promises 方法）。
 * 只在本文件用 → **不 export**（`ElectronStoreBridge` 相反：desktopCloudSync 要用它）。
 */
interface NodeFsBackend {
  promises: {
    readFile(p: string, enc: 'utf8'): Promise<string>
    writeFile(p: string, text: string, enc: 'utf8'): Promise<void>
    rename(from: string, to: string): Promise<void>
  }
}

/**
 * 同步目录句柄：桌面版是**字符串路径**（经 IPC 桥 / fs），网页版是 `FsaDirHandle`。
 * 两者没有公共类型 —— 用联合表达，调用点按 `typeof h === 'string'` 分支各自收窄。
 */
export type SyncDirHandle = string | FsaDirHandle

// ============ 工具 ============
async function sha256Hex(s: string): Promise<string> {
  const data = new TextEncoder().encode(s)
  const buf = await webcrypto().subtle.digest('SHA-256', data)
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

// ============ 占位传输（未开启同步时）============
/**
 * 未开启云盘同步时的占位实现。
 *
 * 为什么需要它：`createCloudStore` 必须先拿到一个 transport 才能构造实例，而同步目录是
 * 用户之后才选的（由 `setTransport` 替换）。占位实现把一切操作**如实上报为「不可用」**（status 0），
 * 上层据此回退本机存储 —— 绝不返回「空库」，否则一次 push 就会覆盖掉云端真实快照。
 */
export function createIdleTransport(): SyncTransport {
  return {
    mode: 'none',
    setCode() {
      /* 未开启同步：无需派生槽位 */
    },
    async pull() {
      return { status: 0 }
    },
    async push() {
      return { status: 0 }
    },
    startWatch() {
      /* 未开启同步：无远端可监听 */
    },
    stopWatch() {
      /* 同上 */
    },
  }
}

// ============ 文件传输（云盘中转方案）============
// handle 可为 FileSystemDirectoryHandle（浏览器 FSA）或文件夹路径字符串（桌面 Electron 渲染进程 node fs 兜底）。
// fixedName：指定固定文件名（桌面/便携版云盘同步用，便于用户在云盘目录里认出它）；
// 不传则回退到 sha256(密钥) 命名（多套数据共用同一目录时按密钥分槽，避免互相覆盖）。
/**
 * 本地文件传输。
 * @param handle 目录句柄：桌面版是**字符串路径**（经 IPC / fs），网页版是
 *   `FileSystemDirectoryHandle` —— 用 `SyncDirHandle` 联合表达，函数内收窄成 `fsa` 可空引用。
 *   ⚠️ 为什么不留 `const isFsa = typeof handle !== 'string'` 靠它窄化：TS 的「布尔别名窄化」
 *      只作用于 const 引用，而 `handle` 是**函数参数**，别名对它不生效 —— 必须显式收窄一次。
 */
export function createFileTransport(handle: SyncDirHandle, fixedName?: string): SyncTransport {
  const fsa = typeof handle === 'string' ? null : handle
  let code = ''
  let slot: string | null = fixedName || null
  let watchTimer: ReturnType<typeof setTimeout> | null = null
  let watchActive = false
  let visListener: (() => void) | null = null
  let lastSeenVersion: string | undefined = undefined
  let lastSeenVersionRev = -1
  let hasSeenRemote = false

  /** 4.0.3：针对网盘客户端扫文件导致的瞬态占用（EBUSY/EPERM/EAGAIN/NotReadableError）做短退避重试 */
  const BUSY_RE = /\b(EBUSY|EPERM|EAGAIN|EACCES|NotReadableError|resource busy|being used by another process)\b/i
  const RETRY_DELAYS = [300, 900]
  const sleepMs = (ms: number) => new Promise(r => setTimeout(r, ms))

  async function slotName(): Promise<string> {
    if (!slot) slot = (await sha256Hex(code || 'x')) + '.yfe'
    return slot
  }

  async function ensurePerm(): Promise<void> {
    if (fsa) {
      try {
        await fsa.requestPermission?.({ mode: 'readwrite' })
      } catch {
        /* 权限弹窗被拒/不支持时静默继续，读写失败会被上层当作离线 */
      }
    }
  }

  // ---- 读取结果三态（2026-09-14 审计 P0-2 加固）----
  // 旧实现把「文件不存在」与「读取失败」一并 return null，上层据此认为「云端为空」，
  // 随后一次 push 就把本地内容整体覆盖掉云端真实快照。读取失败必须与空库严格分开。
  type RawRead = { ok: true; text: string | null } | { ok: false; reason: string }

  const errText = (e: unknown): string => (e instanceof Error ? `${e.name}: ${e.message}` : String(e))
  /** 仅「文件不存在」类错误可安全视为空库；其余一律按读失败处理 */
  const isNotFoundErr = (e: unknown): boolean => {
    if (!e || typeof e !== 'object') return false
    const n = (e as { name?: string }).name
    const c = (e as { code?: string }).code
    return n === 'NotFoundError' || c === 'ENOENT'
  }

  // ---- 浏览器 FSA 读写 ----
  async function fsaRead(name: string): Promise<RawRead> {
    try {
      await ensurePerm()
      // 只在 fsa 分支被调用（见下方 `fsa ? fsaRead : nodeRead`），故此处 fsa 必然非空
      const fh = await fsa!.getFileHandle(name)
      const f = await fh.getFile()
      return { ok: true, text: await f.text() }
    } catch (e) {
      // NotFoundError：首次同步尚无文件 → 空库；
      // NotAllowedError（权限被拒）/ NotReadableError（被占用）→ 读失败，交给上层拒绝写入
      if (isNotFoundErr(e)) return { ok: true, text: null }
      return { ok: false, reason: errText(e) }
    }
  }
  async function fsaWrite(name: string, text: string): Promise<void> {
    await ensurePerm()
    // 同上：只在 fsa 分支被调用
    const fh = await fsa!.getFileHandle(name, { create: true })
    const w = await fh.createWritable()
    await w.write(text)
    await w.close()
  }

  // ---- 桌面文件读写 ----
  // 优先走 Electron 主进程 IPC（preload 注入 window.electronStore.syncRead/syncWrite）：
  //   桌面版渲染进程 nodeIntegration=false，globalThis.require('fs') 不可用，必须经 IPC 桥。
  // 其次回退到渲染进程内 require('fs')（极旧打包/特殊配置下），再其次失败。
  // 类型见 `ElectronStoreBridge`：本项目内无来源，按用到的成员声明最小形状。
  let electronBackend: ElectronStoreBridge | null = null
  function getElectronBackend(): ElectronStoreBridge | null {
    if (electronBackend !== null) return electronBackend
    try {
      electronBackend = (typeof window !== 'undefined' && (window as { electronStore?: ElectronStoreBridge }).electronStore) || null
    } catch {
      electronBackend = null
    }
    return electronBackend
  }
  // 类型见 `NodeFsBackend`；`false` 表示「探过但不可用」（渲染进程 nodeIntegration=false 时的常态）。
  let nodeFs: NodeFsBackend | false | null = null
  function getNodeFs(): NodeFsBackend | false | null {
    if (nodeFs !== null) return nodeFs
    try {
      // `require` 不在 DOM 类型里，只能经 globalThis 动态取；取不到就置 false ——
      // 与原实现（抛 TypeError → catch → false）结果一致
      nodeFs = (globalThis as { require?: (m: string) => NodeFsBackend }).require?.('fs') ?? false
    } catch {
      nodeFs = false
    }
    return nodeFs
  }
  async function nodeRead(p: string): Promise<RawRead> {
    const eb = getElectronBackend()
    if (eb && typeof eb.syncRead === 'function') {
      try {
        const raw: unknown = await eb.syncRead(p)
        // 新契约（electron/main.cjs）：{ ok,text } / { ok,reason }
        if (raw && typeof raw === 'object' && 'ok' in raw) {
          const r = raw as { ok?: boolean; text?: string | null; reason?: unknown }
          return r.ok ? { ok: true, text: r.text ?? null } : { ok: false, reason: String(r.reason ?? '读取失败') }
        }
        const r = raw
        // 旧契约（2.0.1 及更早的主进程）：string | null —— 无法区分空库与读失败，
        // 维持旧行为（当空库），待主进程随下次打包一并更新后自动走新契约。
        return { ok: true, text: r == null ? null : String(r) }
      } catch (e) {
        return { ok: false, reason: errText(e) }
      }
    }
    const fs = getNodeFs()
    // 无可用的文件后端：宁可如实报「读失败」而拒绝推送，也不要当空库去覆盖云端
    if (!fs) return { ok: false, reason: 'node fs 后端不可用' }
    try {
      return { ok: true, text: await fs.promises.readFile(p, 'utf8') }
    } catch (e) {
      if (isNotFoundErr(e)) return { ok: true, text: null }
      return { ok: false, reason: errText(e) }
    }
  }
  async function nodeWrite(p: string, text: string): Promise<void> {
    const eb = getElectronBackend()
    if (eb && typeof eb.syncWrite === 'function') {
      // 🔴 主进程写失败时**返回 {ok:false} 而不抛**。不查返回值就等于「以为写成功了」：
      //    写后回读 rev 不匹配 → 上层走 409 重试 → 重试耗尽后 pushNow 返回 conflict（不抛）
      //    → 界面状态永远停在「同步中」，而目录里一个字都没写进去（目录不可写/磁盘满时最常见）。
      const raw: unknown = await eb.syncWrite(p, text)
      // 🔴 2026-10-02 六维审计 P1：口径三态化。主进程新契约恒返回 `{ok:true}` / `{ok:false}`，
      //    但「什么都没返回」时旧实现**静默当成功** —— 与读侧自相矛盾（nodeRead 拿不到后端会如实
      //    报错，写侧却假装写成功）。一次没写进去的 push 被当成成功 ⇒ 上层不再重试、界面停在
      //    「同步中」，而目录里一个字都没有（目录不可写 / 磁盘满 / IPC 桥异常时最常见）。
      if (raw == null) throw new Error('sync write failed: 主进程未返回结果')
      if (typeof raw === 'object') {
        const r = raw as { ok?: boolean; error?: unknown }
        if (r.ok !== true) throw new Error('sync write failed: ' + (r.error || '未知原因'))
      }
      return
    }
    const fs = getNodeFs()
    // 与 nodeRead 同一条纪律：拿不到可写后端就如实报错，绝不静默「成功」
    if (!fs) throw new Error('node fs 后端不可用（同步文件未写入）')
    const tmp = p + '.tmp'
    await fs.promises.writeFile(tmp, text, 'utf8')
    try {
      await fs.promises.rename(p, p + '.bak')
    } catch {
      /* 首次写入无旧文件，忽略 */
    }
    await fs.promises.rename(tmp, p)
  }

  async function readRaw(name: string): Promise<RawRead> {
    let last: RawRead = { ok: false, reason: '读取失败' }
    for (let i = 0; i <= RETRY_DELAYS.length; i++) {
      last = fsa ? await fsaRead(name) : await nodeRead(String(handle) + '/' + name)
      if (last.ok || i === RETRY_DELAYS.length || !BUSY_RE.test(last.reason)) return last
      await sleepMs(RETRY_DELAYS[i])
    }
    return last
  }
  async function writeRaw(name: string, text: string): Promise<void> {
    let lastErr: unknown
    for (let i = 0; i <= RETRY_DELAYS.length; i++) {
      try {
        if (fsa) await fsaWrite(name, text)
        else await nodeWrite(String(handle) + '/' + name, text)
        return
      } catch (e) {
        lastErr = e
        if (i === RETRY_DELAYS.length || !BUSY_RE.test(errText(e))) throw e
        await sleepMs(RETRY_DELAYS[i])
      }
    }
    throw lastErr
  }

  type ParsedRev = { rev: number; version?: string; enc: string | null } | { corrupt: true }

  function parseRev(text: string | null): ParsedRev {
    // 文件不存在 / 空文件（写入被中断、被清空等）→ 空库，安全
    if (text == null || !text.trim()) return { rev: 0, enc: null }
    try {
      const o = JSON.parse(text)
      if (!o || typeof o !== 'object' || Array.isArray(o)) return { corrupt: true }
      const rev = o.rev === undefined ? 0 : Number(o.rev)
      if (!Number.isSafeInteger(rev) || rev < 0) return { corrupt: true }
      return {
        rev,
        version: typeof o.version === 'string' ? o.version : undefined,
        enc: o.enc ?? null,
      }
    } catch {
      // 内容存在却解析不了 → 明确标记 corrupt，**不再退化成 rev=0**。
      // 旧实现在此处返回 rev=0，等于对外宣称「云端是空的」，是「一次 push 覆盖云端真实数据」
      // 的直接成因（见 2026-09-14 审计 P0-2）。
      return { corrupt: true }
    }
  }

  // 损坏文件只隔离一次：避免 8 秒轮询每次都写一份备份把目录塞满
  let quarantined = false
  async function quarantine(name: string, text: string): Promise<void> {
    if (quarantined) return
    quarantined = true
    try {
      // 原样另存为 .corrupt-<时间戳>：数据虽当前解析不了，也要留给用户/后续人工抢救的余地，
      // 绝不能让它在被覆盖后无从追查。
      await writeRaw(`${name}.corrupt-${Date.now()}`, text)
      console.warn(`[sync] 同步文件无法解析，已另存备份并暂停写入以免覆盖云端数据：${name}`)
    } catch (e) {
      console.warn('[sync] 损坏同步文件备份失败：', errText(e))
    }
  }

  return {
    mode: 'file',
    slotKey: typeof handle === 'string' ? `dir::${handle}::${fixedName || ''}` : `fsa::${fixedName || ''}`,
    pushDebounceMs: CLOUD_DIR_PUSH_DEBOUNCE_MS,
    pushMaxWaitMs: CLOUD_DIR_PUSH_MAX_WAIT_MS,
    setCode(c: string) {
      code = c
      slot = fixedName || null // 固定文件名模式下不因换码而改变槽位
      quarantined = false      // 换码/换槽位后重新评估新槽位的健康状况
      lastSeenVersion = undefined
      lastSeenVersionRev = -1
      hasSeenRemote = false
    },
    async pull() {
      const name = await slotName()
      const r = await readRaw(name)
      // 读失败 → status 0（上层按「不可用/离线」回退本地，见 syncCore.ensureInit），绝不当空库
      if (!r.ok) return { status: 0 }
      const p = parseRev(r.text)
      if ('corrupt' in p) {
        await quarantine(name, r.text ?? '')
        return { status: 0 }
      }
      return { status: 200, rev: p.rev, version: p.version, enc: p.enc }
    },
    async push(baseRev: number, enc: string, baseVersion?: string) {
      const name = await slotName()
      const r = await readRaw(name)
      // 读不到远端当前状态就不敢写：宁可报不可用，也不能盲写覆盖
      if (!r.ok) return { status: 0 }
      const cur = parseRev(r.text)
      if ('corrupt' in cur) {
        await quarantine(name, r.text ?? '')
        return { status: 0 }
      }
      // 远端已比本地基线新 → 冲突，交还 409 让上层合并后重试
      if (cur.rev > baseRev || (cur.rev === baseRev && cur.version !== baseVersion)) {
        return { status: 409, rev: cur.rev, version: cur.version, enc: cur.enc }
      }
      // 走到这里必有 cur.rev <= baseRev，故新 rev 恒为 baseRev + 1
      const newRev = baseRev + 1
      const newVersion = `${Date.now().toString(36)}-${[...webcrypto().getRandomValues(new Uint8Array(12))].map(b => b.toString(16).padStart(2, '0')).join('')}`
      await writeRaw(name, JSON.stringify({ rev: newRev, version: newVersion, enc }))
      // 写后回读校验：若被他人中途覆盖（竞态），按冲突处理触发合并重试（仅确认 200 后才推进已见版本）
      const afterRaw = await readRaw(name)
      if (!afterRaw.ok) return { status: 0 }
      const after = parseRev(afterRaw.text)
      if ('corrupt' in after) return { status: 0 }
      if (after.rev !== newRev || after.version !== newVersion) {
        return { status: 409, rev: after.rev, version: after.version, enc: after.enc }
      }
      lastSeenVersion = newVersion
      lastSeenVersionRev = newRev
      hasSeenRemote = true
      return { status: 200, rev: newRev, version: newVersion }
    },
    startWatch(onRemoteChange: () => void | boolean | Promise<void | boolean>) {
      this.stopWatch()
      watchActive = true
      const isHidden = () => typeof document !== 'undefined' && document.visibilityState === 'hidden'
      const pollOnce = async () => {
        if (!watchActive) return
        const name = await slotName()
        const r = await readRaw(name)
        // 读失败：本轮跳过。绝不能把它当成「远端变成空库」而更新 lastSeenRev
        if (r.ok) {
          const p = parseRev(r.text)
          if ('corrupt' in p) {
            await quarantine(name, r.text ?? '')
          } else {
            const changed = !hasSeenRemote || p.rev !== lastSeenVersionRev || p.version !== lastSeenVersion
            if (changed) {
              // 🔴 先处理、后 latch：回调返回 false = 本次没处理成功 ⇒ 不推进 latch，下轮继续重试
              if (p.rev !== 0) {
                const done = await onRemoteChange()
                if (done === false) {
                  scheduleNext()
                  return
                }
              }
              lastSeenVersionRev = p.rev
              lastSeenVersion = p.version
              hasSeenRemote = true
            }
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
