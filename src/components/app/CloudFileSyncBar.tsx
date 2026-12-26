import { useEffect, useRef, useState } from 'react'
import { startVisibleInterval } from '@/lib/app/visibleInterval'
import { Cloud, FolderOpen, LogOut, History, Server, HardDrive, AlertTriangle, ChevronDown, RefreshCw, Layers } from 'lucide-react'
import { Modal } from '@/components/dialogs/Modal'
import HelpPopover from '@/components/common/HelpPopover'
import { showToast, confirmDialog } from '@/components/dialogs/dialogs'
import { Button } from '@/components/common/Button'
import { enableDesktopCloudSync, disableDesktopCloudSync, isDesktopCloudSyncActive } from '@/lib/db'
import { getDesktopDataFilePath } from '@/lib/app/desktop'
import { STATUS_META } from '@/lib/sync/syncStatusMeta'
import {
  chooseDesktopCloudDir,
  getDesktopCloudStatus,
  getDesktopCloudBackupMeta,
  restoreDesktopFromCloudBackup,
  isDesktopCloudEnabled,
  getDesktopCloudTargetName,
  getDesktopCloudMode,
  getDesktopLastSyncedAt,
  getDesktopDeviceId,
  syncNowDesktopCloud,
  scanDesktopConflictCopies,
  mergeDesktopConflictCopy,
  getWebdavConfig,
  saveWebdavConfig,
  getS3Config,
  saveS3Config,
  type SyncStatus, type SyncDirHandle, type SyncMode, type ConflictCopyFile,
} from '@/lib/sync/desktopCloudSync'
import { testWebdav } from '@/lib/sync/webdavTransport'
import { testS3 } from '@/lib/sync/s3Transport'
import SyncConflictCenter from '@/components/app/SyncConflictCenter'

/** 行内按钮基线样式（主组件与子表单共用）。 */
const rowBtn =
  'flex h-8 flex-1 items-center justify-center gap-1.5 rounded-lg border px-2 text-12 transition-colors disabled:opacity-60 '

/**
 * 「云盘文件同步」操作条（#032：改为选目录即用；3.0.2：新增私有网盘 / NAS 直连）。
 *
 * 三档传输模式（全程**不依赖我们的服务器**）：
 *  ① 目录中转：加密文件落在本地网盘同步目录，由 OneDrive / WPS / 百度网盘 客户端搬运
 *  ② WebDAV 直连：直接读写私人网盘 / NAS（坚果云 / Nextcloud / 群晖 / 极空间 …）
 *  ③ S3 兼容直连：MinIO / Cloudflare R2 / 阿里云 OSS / 腾讯云 COS …
 *
 * 两种形态：
 * - variant='panel'：用于左下角「数据坞」DataDock 内，等宽铺满、行距宽松。
 * - variant='sidebar'：用于侧栏底部内嵌，紧凑排版、不铺满宽度（避免撑破侧栏）。
 */
export default function CloudFileSyncBar({ variant = 'panel' }: { variant?: 'panel' | 'sidebar' }) {
  const [busy, setBusy] = useState(false)
  const [detailsOpen, setDetailsOpen] = useState(false)

  // 冲突告知：冲突副本由 db/core.ts 的 saveConflictCopy 落到**当前平台本地存储**的 meta
  // （key 以 syncConflict: 开头，受 isExcludedMetaKey 保护、永不上云）。
  useEffect(() => {
    const onConflict = () =>
      showToast('检测到同步冲突：云端那一版已另存为本地副本，你的本地修改未被覆盖', 'error', 6000)
    const onSaveError = () =>
      showToast('同步冲突副本保存失败：请立即导出项目备份并检查本机存储空间', 'error', 10000)
    window.addEventListener('yfe:sync-conflict', onConflict)
    window.addEventListener('yfe:sync-conflict-save-error', onSaveError)
    return () => {
      window.removeEventListener('yfe:sync-conflict', onConflict)
      window.removeEventListener('yfe:sync-conflict-save-error', onSaveError)
    }
  }, [])
  const [connected, setConnected] = useState(() => isDesktopCloudEnabled())
  /**
   * 🔴 同步**实态**（`ops` 是否真的指向云存储），与上面那个「已开启**标记**」不是一回事。
   *
   * 为什么必须分开（2026-10-17 · 第四轮审计 §六）：启动自动恢复是**异步且允许失败**的
   *   （等数据文件就绪 → 判 writeLocked → 拉云端快照；网盘未就绪 / 文件损坏时**保持本地存储**，
   *   而且**刻意不清标记** —— 清了就等于静默关掉同步）。于是存在一个界面撒谎的窗口：
   *   标记为「已开启」而实际写入全在本机，作者以为一直在同步，实际一直没同步。
   *   `db/core.ts` 那条 catch 已补留痕，这里再补上**可见**的那一半。
   */
  const [active, setActive] = useState(() => isDesktopCloudSyncActive())
  /**
   * 宽限期：启动恢复要读数据文件 + 拉快照（还可能 3s 重试一次），开头必然是 false。
   * 不设宽限会在每次启动都闪一条假告警 —— 闸/提示一假就没人信。
   */
  const [syncGracePassed, setSyncGracePassed] = useState(false)
  const [mode, setMode] = useState<SyncMode>(() => getDesktopCloudMode())
  const [status, setStatus] = useState<SyncStatus>(getDesktopCloudStatus())
  const [targetName, setTargetName] = useState<string | null>(null)
  const [backupDay, setBackupDay] = useState<string | null>(null)
  const [lastSyncedAt, setLastSyncedAt] = useState<number>(() => getDesktopLastSyncedAt())
  const [conflictCopies, setConflictCopies] = useState<ConflictCopyFile[]>([])
  const [syncingNow, setSyncingNow] = useState(false)
  const [remoteUpdated, setRemoteUpdated] = useState(false)
  const remoteUpdatedRef = useRef(false)
  const handleRef = useRef<SyncDirHandle | null>(null)
  const inSidebar = variant === 'sidebar'

  // 未开启时：展示哪一种配置表单（三选一）
  const [form, setForm] = useState<SyncMode>(() => getDesktopCloudMode())
  // 🔴 2026-10-14 主人反馈：窗口模式下侧栏窄且不可滚，WebDAV / S3 表单塞在侧栏里底部被裁掉。
  //    ⇒ 配置表单改为**弹窗**（Modal 自带 85vh 滚动 + Esc 关闭 + foldVh 缩放适配），
  //      侧栏只留三档选择与入口按钮。目录中转无表单，不受影响。
  const [configOpen, setConfigOpen] = useState(false)

  useEffect(() => {
    const onStatus = () => {
      setStatus(getDesktopCloudStatus())
      setActive(isDesktopCloudSyncActive())
    }
    const onDataUpdated = () => {
      remoteUpdatedRef.current = true
      setRemoteUpdated(true)
    }
    window.addEventListener('yfe:sync-status', onStatus)
    window.addEventListener('yfe:sync-data-updated', onDataUpdated)
    getDesktopCloudTargetName()
      .then((n) => n && setTargetName(n))
      .catch(() => {})
    const tick = () => {
      setBackupDay(getDesktopCloudBackupMeta()?.day ?? null)
      setLastSyncedAt(getDesktopLastSyncedAt())
      // 启动恢复可能没有事件通知（模块求值期就切完了）⇒ 跟着这个既有节拍轮询实态
      setActive(isDesktopCloudSyncActive())
    }
    const scanConflicts = () => {
      if (!isDesktopCloudEnabled() || getDesktopCloudMode() !== 'dir') {
        setConflictCopies([])
        return
      }
      void scanDesktopConflictCopies().then(setConflictCopies).catch(() => {})
    }
    const stopTick = startVisibleInterval(tick, 3000)
    const stopScan = startVisibleInterval(scanConflicts, 30_000)
    // 宽限 4s（比轮询节拍宽一拍）：等启动恢复跑完再判「未生效」，否则每次开机都闪假告警
    const graceTimer = setTimeout(() => setSyncGracePassed(true), 4000)
    return () => {
      window.removeEventListener('yfe:sync-status', onStatus)
      window.removeEventListener('yfe:sync-data-updated', onDataUpdated)
      stopTick()
      stopScan()
      clearTimeout(graceTimer)
    }
  }, [])

  const meta = STATUS_META[status]

  /** 开启成功后统一收尾：刷新状态 + reload（同步层切换后必须整页重载）。 */
  const finishEnable = (msg: string) => {
    setConnected(true)
    setMode(getDesktopCloudMode())
    showToast(msg, 'success', 6000)
    setTimeout(() => location.reload(), 800)
  }

  /** 目录中转（单文件兼容 / 按设备分文件零冲突）：选择目录并直接开启。 */
  const pickDir = async (dirMode: 'dir' | 'dir-device' = 'dir') => {
    if (busy) return
    let reloading = false
    try {
      const res = await chooseDesktopCloudDir()
      if (!res) return // 用户取消
      // 🔴 两套同步别指同一个目录：①「改数据文件位置」＝明文 JSON（含 AI apiKey 明文）
      //    ②「云盘文件同步」＝加密 .yfe。指到同一目录时，明文库会被网盘客户端一起传上云，
      //    而且两边会互相覆盖（详见 docs/归档/2.1/2.1.1-审计修复记录.md §四）。
      {
        const dataFilePath = await getDesktopDataFilePath()
        const BS = String.fromCharCode(92) // 反斜杠：不用正则，免得转义满天飞
        const norm = (p: string) => p.split(BS).join('/').replace(/\/+$/, '').toLowerCase()
        const dirOf = (p: string) => norm(p).split('/').slice(0, -1).join('/')
        if (dataFilePath && typeof res.handle === 'string' && dirOf(dataFilePath) === norm(res.handle)) {
          const go = await confirmDialog({
            title: '这个目录里放着你本机的数据文件',
            message:
              '该目录正是数据文件（youth-fantasy-engine-data.json，含 AI 接口密钥的明文）所在的位置。\n\n' +
              '云盘客户端会把整个目录上传，明文库也会跟着上云；而且「数据文件位置」与「云盘文件同步」' +
              '指向同一目录会互相覆盖。\n\n建议另选一个空目录专门放同步文件。确定仍要用这个目录吗？',
            confirmText: '仍要使用',
            danger: true,
          })
          if (!go) return
        }
      }
      handleRef.current = res.handle
      setTargetName(res.name)
      setBusy(true)
      await enableDesktopCloudSync(res.handle, dirMode)
      reloading = true
      finishEnable(
        (dirMode === 'dir-device' ? '分设备目录同步已开启：' : '云盘文件同步已开启：') + res.name +
        (dirMode === 'dir-device'
          ? '\n每台设备只写自己的文件与墓碑，彻底避免网盘冲突副本；两台设备选同一目录即可自动合并。'
          : '\n此后数据会自动保存到该目录，把目录放进网盘同步即可跨设备继续。'),
      )
    } catch (e: unknown) {
      const err = e as { name?: string; message?: string } | null
      if (err && err.name === 'AbortError') showToast('已取消选择同步目录', 'info')
      else showToast('开启失败：' + (err?.message ?? String(e)), 'error')
    } finally {
      if (!reloading) setBusy(false)
    }
  }

  /** 私有网盘（WebDAV / S3）：填好配置后开启。 */
  const enableRemote = async (m: 'webdav' | 's3', cfgReady: boolean, label: string) => {
    if (busy) return
    if (!cfgReady) {
      showToast('请先填好并测试连接', 'error')
      return
    }
    setBusy(true)
    try {
      await enableDesktopCloudSync(null, m)
      setTargetName(await getDesktopCloudTargetName())
      finishEnable(label + ' 同步已开启：数据会自动读写你所填的网盘，跨设备登录同一账号即可继续。')
    } catch (e: unknown) {
      const err = e as { message?: string } | null
      showToast('开启失败：' + (err?.message ?? String(e)), 'error')
      setBusy(false)
    }
  }

  const onSyncNow = async () => {
    if (syncingNow || busy) return
    setSyncingNow(true)
    remoteUpdatedRef.current = false
    try {
      const ok = await syncNowDesktopCloud()
      setLastSyncedAt(getDesktopLastSyncedAt())
      if (ok && remoteUpdatedRef.current) {
        showToast('已拉取云端新数据，点「立即刷新」查看最新内容', 'success', 4500)
      } else if (ok) {
        showToast('已完成同步，可放心切换设备', 'success', 2500)
      } else {
        showToast('当前未能完成同步，请检查网络或同步目录状态', 'error', 4000)
      }
    } finally {
      setSyncingNow(false)
    }
  }

  const onMergeConflictCopies = async () => {
    if (busy || !conflictCopies.length) return
    setBusy(true)
    try {
      let mergedCount = 0
      const errors: string[] = []
      for (const f of conflictCopies) {
        const res = await mergeDesktopConflictCopy(f.path)
        if (res.ok) {
          if (res.merged) mergedCount++
        } else {
          errors.push(`${f.name}：${res.reason || '合并失败'}`)
        }
      }
      if (errors.length) {
        showToast(`部分冲突副本未能合并：\n${errors.join('\n')}`, 'error', 6000)
      } else if (mergedCount > 0) {
        showToast(`已智能合并 ${mergedCount} 份网盘冲突副本（如有同字段冲突已存入冲突中心）`, 'success', 5000)
      } else {
        showToast('冲突副本与当前内容一致，无需合并', 'info', 3000)
      }
      setConflictCopies(await scanDesktopConflictCopies())
    } finally {
      setBusy(false)
    }
  }

  const formatSyncTime = (ts: number) => {
    if (!ts) return '尚未同步'
    const diff = Date.now() - ts
    if (diff < 60_000) return '刚刚'
    const d = new Date(ts)
    const pad = (n: number) => String(n).padStart(2, '0')
    return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
  }

  const onDisable = async () => {
    const ok = await confirmDialog({
      title: '关闭同步',
      message: '将停止跨设备同步并切回本机存储。\n远端 / 目录里的同步数据会保留，重新开启可继续使用。确定吗？',
      confirmText: '关闭',
      danger: true,
    })
    if (!ok) return
    await disableDesktopCloudSync() // 先 flush + 镜像进本地，再切回（见 db/core.ts 的说明）
    showToast('已关闭同步，切回本机存储', 'success')
    setTimeout(() => location.reload(), 400)
  }

  const onRestore = async () => {
    const ok = await confirmDialog({
      title: '从同步备份恢复',
      message: `将把当前数据回滚到每日备份（${backupDay || '未知日期'}）并重新同步。\n此操作会丢弃该备份时间点之后的本机改动，确定继续吗？`,
      confirmText: '恢复',
      danger: true,
    })
    if (!ok) return
    setBusy(true)
    try {
      const done = await restoreDesktopFromCloudBackup()
      if (done) {
        showToast('已从备份恢复，正在重新同步…', 'success')
        setTimeout(() => location.reload(), 600)
      } else {
        showToast('暂无可用的同步备份', 'error')
        setBusy(false)
      }
    } catch {
      showToast('恢复失败，请稍后重试', 'error')
      setBusy(false)
    }
  }

  const headCls = inSidebar
    ? 'flex min-w-0 flex-nowrap items-center gap-1 pt-1 text-11 text-ink-300'
    : 'flex items-center gap-1.5 text-xs text-ink-300'

  return (
    <div className={inSidebar ? 'flex flex-col gap-1.5' : 'flex flex-col gap-1.5'}>
      {/* 标题行 */}
      <div className={headCls}>
        <Cloud size={13} className="shrink-0 text-info/90" />
        {inSidebar ? (
          <Button variant="bare" onClick={() => setDetailsOpen(!detailsOpen)}
            aria-label={detailsOpen ? '收起云盘文件同步设置' : '展开云盘文件同步设置'} aria-expanded={detailsOpen}
            className="flex min-w-0 items-center gap-1 py-1 font-medium hover:text-amber">
            <span className="truncate">云盘文件同步</span>
            <ChevronDown size={11} className={`shrink-0 transition-transform ${detailsOpen ? 'rotate-180' : ''}`} />
          </Button>
        ) : <span className="font-medium">云盘文件同步</span>}
        {connected && (
          <span className="ml-auto flex items-center gap-1.5 text-11 text-ink-300">
            <span className={`h-1.5 w-1.5 rounded-full ${meta.dot}`} />
            {meta.text || '待命'}
          </span>
        )}
        {inSidebar && !connected && <span className="ml-auto shrink-0 whitespace-nowrap text-10 text-ink-500">未开启</span>}
        <span className="flex shrink-0 items-center"><SyncConflictCenter compact /></span>
        <span className="flex shrink-0 items-center"><HelpPopover title="云盘文件同步说明" side="right" width="24rem">
          {`支持三档同步方式，本软件全程不经过自建服务器：

① 目录中转：把数据实时保存为加密文件（青春幻想引擎-同步数据.yfe）落到你选定的同步文件夹，
由 OneDrive / WPS 云盘 / 百度网盘 / 坚果云 等客户端负责跨设备搬运。

② WebDAV 直连：直接读写你的私人网盘 / NAS（坚果云 / Nextcloud / 群晖 Synology / 极空间 等），
需要填服务器地址、账号密码。

③ S3 兼容直连：直接读写对象存储（MinIO / Cloudflare R2 / 阿里云 OSS / 腾讯云 COS 等），
需要填端点、桶名、AccessKey、SecretKey。

怎么用：在两台设备上填同一套配置即可自动同步。
断网或网盘未同步时自动回退本机存储、编辑不丢；远端更新后会自动拉取合并。
每日保留一份滚动备份，可点「从同步备份恢复」回退到当天/昨日的检查点。

安全提示：文件使用内置密钥加密，可防止被明文浏览或误看，但密钥是公开的（源码常量），
不足以对抗蓄意破解。密码 / SecretKey 只存本机（不会随同步文件上传）。请勿把同步目录设为公开共享文件夹。`}
        </HelpPopover></span>
      </div>

      {/* 同步故障或已拉取远端新数据始终可见，不随配置区域收起。 */}
      {connected && remoteUpdated && (
        <div role="status"
          title="后台或立即同步已将远端新数据合并到内存，刷新页面后即可看到最新内容。"
          className="flex flex-wrap items-center gap-1.5 rounded-lg border border-sky-400/40 bg-sky-400/10 px-2 py-1.5 text-11 text-sky-300">
          <RefreshCw size={12} className="shrink-0" />
          <span className="min-w-0 flex-1">云端已拉取新数据，刷新后生效</span>
          <Button variant="bare" onClick={() => location.reload()}
            className="shrink-0 rounded border border-sky-400/40 px-1.5 py-0.5 text-11 text-sky-300 hover:bg-sky-400/20">立即刷新</Button>
        </div>
      )}
      {connected && syncGracePassed && !active && (
        <div role="alert"
          title="启动时没能接上同步目标，当前改动只写在本机，未上云。"
          className="flex flex-wrap items-center gap-1.5 rounded-lg border border-amber/40 bg-amber/10 px-2 py-1.5 text-11 text-amber">
          <AlertTriangle size={12} className="shrink-0" />
          <span className="min-w-0 flex-1">同步未生效：改动只写在本机</span>
          <Button variant="bare" onClick={() => location.reload()}
            className="shrink-0 rounded border border-amber/40 px-1.5 py-0.5 text-11 text-amber hover:bg-amber/20">重试</Button>
        </div>
      )}
      <div className={inSidebar && !detailsOpen ? 'hidden' : 'flex flex-col gap-1.5'}>
      {!connected ? (
        /* —— 未开启：先选方式；WebDAV / S3 点按钮开**弹窗**填写（侧栏窄且不可滚，表单放不下） —— */
        <>
          <ModeTabs value={form} onChange={(m) => { setForm(m); setConfigOpen(false) }} />
          {(form === 'dir' || form === 'dir-device') && (
            <>
              <Button
                variant="bare"
                onClick={() => void pickDir(form)}
                disabled={busy}
                title={form === 'dir-device'
                  ? '每台设备只写自己的分片文件与墓碑，从物理上消除网盘冲突副本'
                  : '选择一个网盘同步目录来开启跨设备同步（如 OneDrive / WPS 云盘 / 坚果云的文件夹）'}
                className={rowBtn + 'border-success/40 bg-success/10 text-success hover:bg-success/20 disabled:opacity-60'}
              >
                {form === 'dir-device' ? <Layers size={14} /> : <FolderOpen size={14} />}
                {busy ? '开启中…' : form === 'dir-device' ? '选择同步目录（零冲突）' : '选择同步目录'}
              </Button>
              <p className="text-11 leading-snug text-ink-500">
                {form === 'dir-device'
                  ? '推荐 · 每台设备独立写入 devices/<设备>.yfe，彻底杜绝网盘冲突副本（兼容旧单文件自动迁入）'
                  : '单文件兼容模式；两台设备选同一个目录即可互相同步'}
              </p>
            </>
          )}
          {form === 'webdav' && (
            <>
              <Button
                variant="bare"
                onClick={() => setConfigOpen(true)}
                disabled={busy}
                title="打开 WebDAV 配置窗口（可滚动，窗口模式下也能完整填写）"
                className={rowBtn + 'border-ink-600/80 bg-ink-800/60 text-ink-300 hover:border-amber/50'}
              >
                <Server size={14} />
                配置 WebDAV 连接
              </Button>
              <p className="text-11 leading-snug text-ink-500">坚果云 / Nextcloud / 群晖 等 · 点击打开配置窗口</p>
            </>
          )}
          {form === 's3' && (
            <>
              <Button
                variant="bare"
                onClick={() => setConfigOpen(true)}
                disabled={busy}
                title="打开 S3 兼容配置窗口（可滚动，窗口模式下也能完整填写）"
                className={rowBtn + 'border-ink-600/80 bg-ink-800/60 text-ink-300 hover:border-amber/50'}
              >
                <HardDrive size={14} />
                配置 S3 兼容连接
              </Button>
              <p className="text-11 leading-snug text-ink-500">MinIO / Cloudflare R2 / 阿里云 OSS / 腾讯云 COS 等 · 点击打开配置窗口</p>
            </>
          )}
          <Modal
            open={!connected && configOpen && (form === 'webdav' || form === 's3')}
            onClose={() => setConfigOpen(false)}
            title={form === 'webdav' ? '配置 WebDAV 直连' : '配置 S3 兼容直连'}
            icon={form === 'webdav' ? <Server size={15} /> : <HardDrive size={15} />}
            width="md"
          >
            {form === 'webdav'
              ? <WebdavForm busy={busy} onEnable={(ready) => enableRemote('webdav', ready, 'WebDAV')} />
              : <S3Form busy={busy} onEnable={(ready) => enableRemote('s3', ready, 'S3')} />}
          </Modal>
        </>
      ) : (
        /* —— 已开启：状态 + 目标名 + 操作 —— */
        <>
          <div className="flex items-center gap-1.5 text-11 text-ink-400" title={targetName ? `当前同步目标 · 设备 ${getDesktopDeviceId()}` : undefined}>
            {mode === 'dir-device' ? <Layers size={12} className="shrink-0 text-success/80" />
              : mode === 'dir' ? <FolderOpen size={12} className="shrink-0 text-ink-500" />
              : mode === 'webdav' ? <Server size={12} className="shrink-0 text-ink-500" />
              : <HardDrive size={12} className="shrink-0 text-ink-500" />}
            <span className="truncate">{targetName || (mode === 'dir' || mode === 'dir-device' ? '未选择目录' : '未配置')}</span>
          </div>
          <div className="flex items-center justify-between gap-1 text-10 text-ink-500">
            <span>上次同步：{formatSyncTime(lastSyncedAt)}</span>
            <span className="truncate">{mode === 'dir-device' ? '分设备 · ' : ''}{getDesktopDeviceId()}</span>
          </div>
          {conflictCopies.length > 0 && (
            <div className="flex items-center gap-1.5 rounded-lg border border-amber/40 bg-amber/10 px-2 py-1 text-11 text-amber">
              <AlertTriangle size={12} className="shrink-0" />
              <span className="min-w-0 flex-1 truncate">发现 {conflictCopies.length} 份网盘冲突副本</span>
              <Button variant="bare" onClick={() => void onMergeConflictCopies()} disabled={busy}
                className="shrink-0 rounded border border-amber/40 px-1.5 py-0.5 text-10 text-amber hover:bg-amber/20">
                合并
              </Button>
            </div>
          )}
          <div className="flex items-center gap-1.5">
            <Button
              variant="bare"
              onClick={() => void onSyncNow()}
              disabled={busy || syncingNow}
              title="立即拉取远端变更并推送本地未同步改动"
              className={rowBtn + 'border-info/40 bg-info/10 text-info hover:bg-info/20'}
            >
              <RefreshCw size={12} className={syncingNow ? 'animate-spin' : ''} />
              {syncingNow ? '同步中…' : '立即同步'}
            </Button>
            <Button
              variant="bare"
              onClick={onDisable}
              disabled={busy}
              title="关闭同步并切回本机存储"
              className={rowBtn + 'border-ink-600/80 bg-ink-800/60 text-ink-300 hover:border-rose-400/60 hover:text-rose-300'}
            >
              <LogOut size={13} />
              关闭
            </Button>
          </div>
          {backupDay && (
            <Button
              variant="bare"
              onClick={onRestore}
              disabled={busy}
              title={`每日备份（${backupDay}）· 点击回滚到该检查点`}
              className={rowBtn + 'border-success/30 bg-success/10 text-success hover:bg-success/20'}
            >
              <History size={13} />
              从备份恢复（{backupDay}）
            </Button>
          )}
        </>
      )}
      </div>
    </div>
  )
}

/** 四档方式选择（未开启时）。 */
function ModeTabs({ value, onChange }: { value: SyncMode; onChange: (m: SyncMode) => void }) {
  const items: { key: SyncMode; label: string }[] = [
    { key: 'dir-device', label: '分设备' },
    { key: 'dir', label: '单文件' },
    { key: 'webdav', label: 'WebDAV' },
    { key: 's3', label: 'S3' },
  ]
  return (
    <div className="flex gap-1 rounded-lg border border-ink-700/70 yfe-surface-3 p-0.5">
      {items.map((it) => (
        <button
          key={it.key}
          type="button"
          onClick={() => onChange(it.key)}
          className={
            'h-7 flex-1 rounded-md text-11 transition-colors ' +
            (value === it.key
              ? 'bg-amber/20 text-amber'
              : 'text-ink-400 hover:bg-ink-800/60 hover:text-ink-200')
          }
        >
          {it.label}
        </button>
      ))}
    </div>
  )
}

/** 简单输入行（受控）。 */
function Field({ label, value, onChange, placeholder, type = 'text' }: {
  label: string; value: string; onChange: (v: string) => void; placeholder?: string; type?: string
}) {
  return (
    <label className="flex flex-col gap-0.5 text-11 text-ink-400">
      <span>{label}</span>
      <input
        type={type}
        value={value}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        className="h-7 rounded-md border border-ink-700/80 bg-ink-900/60 px-2 text-12 text-ink-100 outline-none placeholder:text-ink-600 focus:border-amber/60"
      />
    </label>
  )
}

/** WebDAV 配置表单（渲染在配置弹窗内 —— Modal 自带滚动，无需折叠）。 */
function WebdavForm({ busy, onEnable }: { busy: boolean; onEnable: (ready: boolean) => void }) {
  const [baseUrl, setBaseUrl] = useState('')
  const [remotePath, setRemotePath] = useState('youth-fantasy-engine/青春幻想引擎-同步数据.yfe')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [trustSelfSigned, setTrustSelfSigned] = useState(false)
  const [testing, setTesting] = useState(false)
  const [tested, setTested] = useState(false)

  useEffect(() => {
    getWebdavConfig().then((c) => {
      if (c) {
        setBaseUrl(c.baseUrl); setRemotePath(c.remotePath); setUsername(c.username); setPassword(c.password)
        setTrustSelfSigned(c.trustSelfSigned === true); setTested(true)
      }
    }).catch(() => {})
  }, [])

  const ready = !!(baseUrl.trim() && remotePath.trim())
  const cfg = () => ({ baseUrl, remotePath, username, password, trustSelfSigned })
  const onTest = async () => {
    if (!ready) { showToast('请先填写服务器地址与远端路径', 'error'); return }
    setTesting(true)
    const r = await testWebdav(cfg())
    setTesting(false)
    setTested(r.ok)
    showToast(r.message, r.ok ? 'success' : 'error', 6000)
    if (r.ok) {
      try { await saveWebdavConfig(cfg()) }
      catch (e) { showToast('保存 WebDAV 配置失败：' + (e instanceof Error ? e.message : String(e)), 'error') }
    }
  }
  const onGo = async () => {
    if (!tested) { showToast('请先点「测试连接」确认可用', 'error'); return }
    try {
      await saveWebdavConfig(cfg())
    } catch (e) {
      showToast('保存 WebDAV 配置失败，未启用同步：' + (e instanceof Error ? e.message : String(e)), 'error')
      return
    }
    onEnable(true)
  }

  return (
    <div className="flex flex-col gap-1.5">
      <Field label="服务器地址" value={baseUrl} onChange={(v) => { setBaseUrl(v); setTested(false) }} placeholder="https://dav.jianguoyun.com/dav/" />
      <Field label="远端路径（相对地址）" value={remotePath} onChange={(v) => { setRemotePath(v); setTested(false) }} placeholder="yfe/青春幻想引擎-同步数据.yfe" />
      <Field label="用户名" value={username} onChange={(v) => { setUsername(v); setTested(false) }} placeholder="账号邮箱" />
      <Field label="密码 / 应用密码" value={password} onChange={(v) => { setPassword(v); setTested(false) }} placeholder="应用专用密码" type="password" />
      <TrustSelfSignedToggle
        checked={trustSelfSigned}
        onChange={(v) => { setTrustSelfSigned(v); setTested(false) }}
        tip="自建 NAS / 群晖 用自签证书时勾选；公共网盘（坚果云 / Nextcloud 官方托管）无需勾选"
      />
      <div className="flex gap-1.5">
        <Button variant="bare" onClick={onTest} disabled={testing || busy} className={rowBtn + 'border-ink-600/80 bg-ink-800/60 text-ink-300 hover:border-amber/50'}>
          {testing ? '测试中…' : tested ? '重新测试' : '测试连接'}
        </Button>
        <Button variant="bare" onClick={onGo} disabled={busy || !tested} className={rowBtn + 'border-success/40 bg-success/10 text-success hover:bg-success/20'}>
          开启同步
        </Button>
      </div>
      <p className="text-11 leading-snug text-ink-500">密码仅存本机、不会随同步文件上传。建议用「应用专用密码」而非主密码。</p>
    </div>
  )
}

/**
 * 「信任自签证书」开关（WebDAV / S3 共用）。
 * 🔴 这是**安全取舍**：文案必须同时讲清「什么时候要勾」与「勾了意味着什么」，不能只写开关名。
 */
function TrustSelfSignedToggle({ checked, onChange, tip }: { checked: boolean; onChange: (v: boolean) => void; tip: string }) {
  return (
    <div className="flex flex-col gap-0.5">
      <label className="flex items-center gap-1.5 text-11 text-ink-400">
        <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
        信任自签证书（自建 NAS / MinIO 常用）
      </label>
      <p className={checked ? 'text-11 leading-snug text-amber/90' : 'text-11 leading-snug text-ink-600'}>
        {checked
          ? '注意：已开启，将放行「证书链不受信（自签）」的连接。仅对本同步通道生效，AI / 检索等其他流量不受影响；主机名不符、证书过期或已吊销仍会被拒绝。若同步地址是公网服务器，请勿勾选。'
          : tip}
      </p>
    </div>
  )
}

/** S3 兼容配置表单（渲染在配置弹窗内 —— Modal 自带滚动，无需折叠）。 */
function S3Form({ busy, onEnable }: { busy: boolean; onEnable: (ready: boolean) => void }) {
  const [endpoint, setEndpoint] = useState('')
  const [bucket, setBucket] = useState('')
  const [objectKey, setObjectKey] = useState('youth-fantasy-engine/青春幻想引擎-同步数据.yfe')
  const [region, setRegion] = useState('us-east-1')
  const [accessKey, setAccessKey] = useState('')
  const [secretKey, setSecretKey] = useState('')
  const [style, setStyle] = useState<'path' | 'virtual'>('path')
  const [trustSelfSigned, setTrustSelfSigned] = useState(false)
  const [testing, setTesting] = useState(false)
  const [tested, setTested] = useState(false)

  useEffect(() => {
    getS3Config().then((c) => {
      if (c) {
        setEndpoint(c.endpoint); setBucket(c.bucket); setObjectKey(c.objectKey)
        setRegion(c.region); setAccessKey(c.accessKey); setSecretKey(c.secretKey)
        setStyle(c.style || 'path'); setTrustSelfSigned(c.trustSelfSigned === true); setTested(true)
      }
    }).catch(() => {})
  }, [])

  const ready = !!(endpoint.trim() && bucket.trim() && accessKey.trim() && secretKey.trim())
  const cfg = () => ({ endpoint, bucket, objectKey, region, accessKey, secretKey, style, trustSelfSigned })
  const onTest = async () => {
    if (!ready) { showToast('请先填写端点、桶名、AccessKey、SecretKey', 'error'); return }
    setTesting(true)
    const r = await testS3(cfg())
    setTesting(false)
    setTested(r.ok)
    showToast(r.message, r.ok ? 'success' : 'error', 6000)
    if (r.ok) {
      try { await saveS3Config(cfg()) }
      catch (e) { showToast('保存 S3 配置失败：' + (e instanceof Error ? e.message : String(e)), 'error') }
    }
  }
  const onGo = async () => {
    if (!tested) { showToast('请先点「测试连接」确认可用', 'error'); return }
    try {
      await saveS3Config(cfg())
    } catch (e) {
      showToast('保存 S3 配置失败，未启用同步：' + (e instanceof Error ? e.message : String(e)), 'error')
      return
    }
    onEnable(true)
  }

  return (
    <div className="flex flex-col gap-1.5">
      <Field label="端点" value={endpoint} onChange={(v) => { setEndpoint(v); setTested(false) }} placeholder="https://你的账号.r2.cloudflarestorage.com 或 http://192.168.1.10:9000" />
      <Field label="桶名" value={bucket} onChange={(v) => { setBucket(v); setTested(false) }} placeholder="my-bucket" />
      <Field label="对象键（含前缀）" value={objectKey} onChange={(v) => { setObjectKey(v); setTested(false) }} placeholder="yfe/青春幻想引擎-同步数据.yfe" />
      <Field label="区域 Region" value={region} onChange={(v) => { setRegion(v); setTested(false) }} placeholder="us-east-1" />
      <Field label="AccessKey" value={accessKey} onChange={(v) => { setAccessKey(v); setTested(false) }} placeholder="AKIA…" />
      <Field label="SecretKey" value={secretKey} onChange={(v) => { setSecretKey(v); setTested(false) }} placeholder="…" type="password" />
      <label className="flex items-center gap-1.5 text-11 text-ink-400">
        <input type="checkbox" checked={style === 'virtual'} onChange={(e) => { setStyle(e.target.checked ? 'virtual' : 'path'); setTested(false) }} />
        虚拟主机风格（AWS 默认；MinIO 通常用路径风格 / Path 风格）
      </label>
      <TrustSelfSignedToggle
        checked={trustSelfSigned}
        onChange={(v) => { setTrustSelfSigned(v); setTested(false) }}
        tip="自建 MinIO / NAS 用自签证书时勾选；Cloudflare R2 / 阿里云 OSS / 腾讯云 COS 等公网对象存储无需勾选"
      />
      <div className="flex gap-1.5">
        <Button variant="bare" onClick={onTest} disabled={testing || busy} className={rowBtn + 'border-ink-600/80 bg-ink-800/60 text-ink-300 hover:border-amber/50'}>
          {testing ? '测试中…' : tested ? '重新测试' : '测试连接'}
        </Button>
        <Button variant="bare" onClick={onGo} disabled={busy || !tested} className={rowBtn + 'border-success/40 bg-success/10 text-success hover:bg-success/20'}>
          开启同步
        </Button>
      </div>
      <p className="text-11 leading-snug text-ink-500">SecretKey 仅存本机、不会随同步文件上传。</p>
    </div>
  )
}
