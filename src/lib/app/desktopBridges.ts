/**
 * 桌面版 preload 桥的**类型契约**（从 `desktop.ts` 拆出的，2026-11-28 · 3.8.0 拆分收尾）。
 *
 * 【为什么拆】`desktop.ts` 正好 1200 行、贴着 structureGates 硬上限。桥的类型声明与运行时
 *   帮助函数混在一起，改一个字段要滚过一千行。类型单独成文件后，主文件只留存储引擎本体。
 *
 * 🔴 这里的字段名与 preload / 主进程一一对应，**改名等于改协议**，必须两端同步。
 * 🔴 `declare global` 随本文件一起生效（被 desktop.ts 导入即进入编译图）。
 */
/** preload 注入的 IPC 接口结构（仅桌面版存在） */
export interface ElectronStoreAPI {
  /**
   * missing=true 表示数据文件尚不存在（首次使用）；与"读取失败"必须区分，见 readDataFileSync。
   * `v3=true` 表示数据来自 data-v3（分片 + WAL 装配），此时日常写盘走 `v3Ops`；
   * `revision` 是清单版本（条件写用），`walSeq` 是当前 WAL 末尾序号。
   */
  load(): Promise<{
    text: string | null; path: string; missing?: boolean; error: string | null
    v3?: boolean; revision?: string | null; walSeq?: number
  }>
  save(text: string): Promise<{ ok: boolean; error: string | null; revision?: string | null }>
  /** 同步写盘；失败时主进程返回 { ok:false } 而**不抛异常**，调用方必须查返回值 */
  saveSync(text: string): { ok: boolean; error: string | null } | undefined
  exportFile(text: string): Promise<string | null>
  /**
   * 把一段 HTML 渲染成 PDF 并保存到用户选择的位置。
   * 🔴 中文必须走这条通道（Chromium 打印引擎用系统字体）；前端 PDF 库会输出豆腐块。
   * @returns 保存后的绝对路径 / null（用户取消）；失败 reject（调用方走 exportPdfDocument 统一处理）
   */
  exportPdf(html: string, defaultName: string): Promise<string | null>
  importFile(): Promise<string | null>
  revealDataFile(): Promise<void>
  dataPath(): Promise<string>
  bridgeScriptPath?(): Promise<string>
  /** 数据文件是否已被改到自定义位置 */
  isCustomPath(): Promise<boolean>
  /** 选择数据文件的新存放位置，返回完整文件路径或 null（取消） */
  chooseDataDir(): Promise<string | null>
  /**
   * 迁移数据文件到新位置；adopted=目标已有数据文件、改用那份。
   * `copied` = 本次一并搬走的外置备份文件数（3.2.2 · 审计 C2；旧主进程不返回，按 0 处理）
   */
  setDataPath(target: string, text: string): Promise<{ ok: boolean; path: string; adopted: boolean; copied?: number; error: string | null; revision?: string | null; v3?: boolean }>
  /** 恢复默认存放位置（同样会搬外置文件，`copied` 含义同上） */
  resetDataPath(text: string): Promise<{ ok: boolean; path: string; adopted: boolean; copied?: number; error: string | null; revision?: string | null; v3?: boolean }>
  // ---- 外置大块数据（sidecar）：备份载荷存独立文件，主 JSON 只留元数据 ----
  /** 读一条外置记录；`missing:true` 表示还没有（不是错误） */
  payloadRead(store: string, id: string): Promise<{ ok: boolean; missing?: boolean; value?: unknown; error?: string }>
  /** 写一条外置记录（text = 该记录的 JSON 串） */
  payloadWrite(store: string, id: string, text: string): Promise<{ ok: boolean; error?: string }>
  /** 删一条外置记录（幂等：已不存在也算成功） */
  payloadDel(store: string, id: string): Promise<{ ok: boolean; error?: string }>
  /** 列该 store 当前全部外置 id */
  payloadList(store: string): Promise<{ ok: boolean; ids: string[]; error?: string }>
  // ---- 内容寻址仓（3.8.0 · S3）----
  /** 校验一条载荷的块完整度（只读） */
  payloadVerify?(store: string, id: string): Promise<{
    ok: boolean; chunks?: number; missing?: number; legacy?: boolean; error?: string
  }>
  /** GC 第一阶段：只读盘点 */
  payloadGcPlan?(opts?: { graceMs?: number }): Promise<CasGcPlan>
  /** GC 第二阶段：清扫悬空块 */
  payloadGcRun?(hashes: string[], opts?: { graceMs?: number }): Promise<CasGcResult>

  // ---- 分域存储（3.8.0 · S2）----
  /** 追加一批增量 op（成功即已写入 WAL） */
  v3Ops?(payload: { ops: unknown[]; expectRevision: string | null; savedAt: number }): Promise<{
    ok: boolean; error?: string | null; revision?: string | null; endSeq?: number; conflict?: boolean
  }>
  /** 关窗同步写 WAL；失败返回 `{ ok:false }` 而不抛 */
  v3OpsSync?(payload: { ops: unknown[]; expectRevision: string | null; savedAt: number }): {
    ok: boolean; error?: string | null; revision?: string | null; endSeq?: number; conflict?: boolean
  } | undefined
  /** 重写脏分片并回收已覆盖的 WAL */
  v3Checkpoint?(payload: {
    groups: { store: string; shard: string; rows: unknown[] }[]
    coverSeq: number
    counts: Record<string, number>
    savedAt: number
    expectRevision: string | null
  }): Promise<{ ok: boolean; error?: string | null; revision?: string | null; conflict?: boolean }>
  /** 3.8.2：导入 / 覆盖前写一份当前数据的救援副本 */
  safetySnapshot?(): Promise<{ ok: boolean; path?: string | null; error?: string }>
  /** 3.8.2：打开安全副本目录 */
  openSafetyDir?(): Promise<{ ok: boolean; path?: string; error?: string }>

  // ---- 可重建本地索引（3.8.0 · S4-2）----
  indexStatus?(): Promise<{ available: boolean; ready: boolean; needsRebuild: boolean; lastError?: string | null }>
  indexRebuild?(): Promise<{ ok: boolean; rebuilt?: boolean; rows?: number; error?: string }>
  indexQueryPage?(store: string, query: unknown): Promise<{
    ok: boolean; unsupported?: boolean; error?: string
    result?: { items: unknown[]; total: number; nextCursor: string | null; hasMore: boolean }
  }>
  indexCount?(store: string, indexName: string, value: unknown): Promise<{
    ok: boolean; unsupported?: boolean; error?: string; count?: number
  }>
  indexFts?(query: unknown): Promise<{
    ok: boolean; unsupported?: boolean; error?: string
    hits?: { store: string; pk: string; projectId: string; tabId: string; title: string; snippet: string }[]
  }>
}

/** CAS 回收盘点结果（第一阶段只读，`releasable` 才允许进第二阶段） */
export interface CasGcPlan {
  ok: boolean
  chunks: number
  referenced: number
  totalBytes: number
  orphanBytes: number
  releasable: string[]
  error?: string
}
/** CAS 清扫结果 */
export interface CasGcResult {
  ok: boolean
  deleted: number
  freed: number
  blocked: number
  skipped: number
  error?: string
}

/** 主进程代发请求的结果（**永不抛**：失败走 ok:false，好让界面如实提示） */
export type NetFetchResult =
  | { ok: true; status: number; statusText: string; text: string }
  | { ok: false; error: string }

/**
 * preload 注入的「主进程代发 HTTP 请求」（联网检索用）。
 * ⚠️ 只有**桌面（Electron）版**有这一层 —— 便携版是单文件 HTML、跑在系统浏览器里，
 *   不存在主进程，因此仍然受同源策略限制（只能用自带 CORS 头的搜索接口）。
 */
export interface NetStreamEvent {
  id: string
  type: 'chunk' | 'end' | 'error'
  chunk?: Uint8Array
  error?: string
}

export interface ElectronNetAPI {
  /** 3.8.0 · S1-3：流式代发；返回响应元信息，数据经 onStreamEvent 推送 */
  streamStart?(payload: {
    id: string
    url: string
    method?: string
    headers?: Record<string, string>
    body?: string | ArrayBuffer
    /** multipart：由主进程组装 FormData（上传音频用） */
    multipart?: { fields?: Record<string, string>; file?: { field?: string; name?: string; mime?: string; bytes: ArrayBuffer }; size?: number }
    secretRef?: string
    auth?: 'bearer' | 'x-api-key' | 'x-goog-api-key'
    timeoutMs?: number
  }): Promise<{ ok: boolean; id?: string; status?: number; statusText?: string; headers?: Record<string, string>; error?: string }>
  streamCancel?(id: string): Promise<{ ok: boolean }>
  onStreamEvent?(cb: (e: NetStreamEvent) => void): () => void
  streamDispose?(): void
  fetch(url: string, init?: {
    method?: string
    headers?: Record<string, string>
    body?: string
    requestId?: string
  }): Promise<NetFetchResult>
  cancel?(requestId: string): Promise<{ ok: boolean }>
  /** 推送网络代理配置（2026-09-28 · 网络代理设置）：仅桌面版可用 */
  /** 用系统默认浏览器打开一个 http/https 链接（2.6.3 · 检查更新下载入口） */
  openExternal(url: string): Promise<{ ok: true } | { ok: false; error: string }>
  setProxy(cfg: {
    enabled: boolean
    /** 代理规则串（如 http://127.0.0.1:7890）；主进程白名单清洗 */
    rules?: string
    /** 直连名单（逗号分隔，如 localhost,127.0.0.1） */
    bypass?: string
  }): Promise<{ ok: true } | { ok: false; error: string }>
}

/**
 * preload 注入的「窗口控制」（2.5.1 · B2 真·全屏切换）。
 * 只有三个受控口子：设置 / 查询 / 状态推送；F11 与 ESC 的按键判定在渲染层（见 installFullscreenShortcuts）。
 */
export interface ElectronWindowAPI {
  /** 设置真全屏（无边框）；返回实际全屏态。命名随 Electron 官方 `win.setFullScreen`（大写 S） */
  setFullScreen(on: boolean): Promise<boolean>
  /** 查询当前全屏态 */
  isFullscreen(): Promise<boolean>
  /** 订阅全屏态变化（主进程推送，系统级全屏变化也会来）；返回退订函数 */
  onFullscreenChange(cb: (on: boolean) => void): () => void
}

/**
 * preload 注入的「应用内下载安装包」（2.9.0）。口子 5 个 + 1 个进度订阅；**目标目录与文件名清洗都在主进程**
 * （渲染层给文件名，不给路径）。
 */
export interface UpdateDownloadProgress {
  received: number
  total: number
  /** 0–100；服务器没给 content-length 时为 0（界面改显示已下载字节数） */
  percent: number
}

/** 下载结果：`verified`=已按清单 sha256 校验通过（false=清单没给摘要，界面须写"未校验"）；
 *  `reason='sha256-mismatch'`=摘要不符且 `.part` 已删（不是网络失败，重试或换渠道即可）。 */
export type UpdateDownloadResult =
  | { ok: true; path: string; size: number; verified: boolean }
  | { ok: false; cancelled?: true; reason?: string; error: string }

export type ManifestSignatureStatus = 'verified' | 'unverified' | 'invalid'

export interface ElectronUpdateAPI {
  /** 校验更新清单 Ed25519 签名（4.0.6 · T1.1） */
  verifyManifest?(manifest: unknown): Promise<ManifestSignatureStatus>
  download(url: string, fileName: string, expectedSha256?: string, manifest?: unknown): Promise<UpdateDownloadResult>
  /** 取消进行中的下载（没有在下载时返回 ok:false） */
  cancel(): Promise<{ ok: boolean }>
  /** 拉起刚下好的安装器；closeApp=true 则随后退出本程序（覆盖更新须旧文件不被占用） */
  launchInstaller(filePath: string, closeApp: boolean): Promise<{ ok: true } | { ok: false; error: string }>
  /** 在资源管理器里定位安装包（不想立刻装时用） */
  revealFile(filePath: string): Promise<{ ok: true } | { ok: false; error: string }>
  /** 退出本程序（安装前腾出被占用的文件） */
  quitApp(): Promise<{ ok: true }>
  /** 订阅下载进度（主进程节流推送）；返回退订函数 */
  onProgress(cb: (p: UpdateDownloadProgress) => void): () => void
}

/** 3.1.2 · 应用图标（桌面快捷方式）切换：预设清单 / 当前生效 / 应用 / 还原 */
export interface AppIconPreset {
  key: string
  label: string
  /** 256 预览图（dataURL）；取不到时为 null（界面显示文字占位） */
  preview: string | null
}

export interface AppIconResult {
  ok: boolean
  /** 非 Windows 平台为 false —— 界面应隐藏入口而不是弹失败 */
  supported?: boolean
  key?: string
  iconPath?: string
  /** 实际写入成功的快捷方式文件名 */
  applied?: string[]
  /** 写失败的快捷方式（含原因）—— 部分成功时如实上报 */
  failed?: string[]
  error?: string
}

export interface ElectronAppIconAPI {
  supported(): Promise<boolean>
  presets(): Promise<AppIconPreset[]>
  current(): Promise<{ key: string | null; saved: string | null; shortcuts: { path: string; exists: boolean }[] }>
  apply(key: string): Promise<AppIconResult>
  reset(): Promise<AppIconResult>
}

/** 3.8.0 · S1-2 凭证仓桥（**没有 get**：明文不出主进程） */
export interface ElectronVaultAPI {
  status(): Promise<{ available: boolean; locked: boolean; backend: string; count: number; needsReEncryption: boolean; reason?: string }>
  has(ref: string): Promise<boolean>
  set(ref: string, value: string): Promise<{ ok: boolean; error?: string }>
  delete(ref: string): Promise<{ ok: boolean; error?: string }>
  preview(ref: string): Promise<{ ok: boolean; mask?: string; error?: string }>
  retry(): Promise<{ available: boolean; locked: boolean; backend: string; count: number; needsReEncryption: boolean; reason?: string }>
}

declare global {
  interface Window {
    electronStore?: ElectronStoreAPI
    electronNet?: ElectronNetAPI
    electronWindow?: ElectronWindowAPI
    electronUpdate?: ElectronUpdateAPI
    electronAppIcon?: ElectronAppIconAPI
    electronVault?: ElectronVaultAPI
  }
}
