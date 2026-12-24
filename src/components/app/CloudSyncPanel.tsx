/**
 * 网页云端版 · 「云端同步」面板（3.3.2 · B2）。
 *
 * 【它解决什么】P2/P3/P4 把同步的零件全做完了，但用户在界面上**看不到任何东西**：
 * 不知道这本有没有上云、上次同步是什么时候、云端是不是有更新版本、冲突了该点哪儿。
 * 没有这块界面，前面所有代码等于没装。
 *
 * 🔴 只在 `WEB_CLOUD` 渲染。桌面/便携/游客没有 `/api/v2` 路由，
 *    放个按钮出来只会让人点了报 404（同类判断见 `LoginDevices.tsx`）。
 * 🔴 **未绑定**时只有一条路：把本机这本传上去。不做"从云端拉一本新的回来"——
 *    那要先建本地项目再套用内容，涉及 id 重映射，属于 P5 的形态接入，这里不硬塞。
 * 🔴 冲突时**不自动选边**（`decideSync` 已定死）：给「以本机为准重传」「用云端覆盖本机」
 *    「两份都留」三条路，由作者决定。
 * ✅ 「用云端覆盖本机」3.3.2 已开放；3.3.3 · B1 起由 `cloudPullApply.ts` 执行：
 *    钉住确认版本、保存屏障、写操作记录、备份、写前复检、失败保留恢复入口。
 * ✅ 「两份都留」走 `saveCloudCopyAsNewProject` —— 下载云端版本后**新建一本**，
 *    原项目的任何记录都不被改写，所以不需要"先备份再覆盖"那套风险承诺。
 *    副本不带自定义下拉选项（当前快照协议未包含），界面会如实说明。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { CloudUpload, CloudOff, RefreshCw, Cloud, Clock, AlertTriangle, Link2 } from 'lucide-react'
import { WEB_CLOUD } from '@/lib/app/platform'
import { DESKTOP } from '@/lib/app/desktop'
import { desktopAuthStatus, DESKTOP_ACCOUNT_EVENT } from '@/lib/cloud/desktopLogin'
import { Modal } from '@/components/dialogs/Modal'
import { Button } from '@/components/common/Button'
import { getCurrentProjectId, getProjectContextEpoch, ops } from '@/lib/db/core'
import type { Project } from '@/lib/types'
import { createSettingBindingStore } from '@/lib/sync/projectBindingStore'
import type { SyncBinding } from '@/lib/sync/projectBinding'
import { decideSync, resolveDisplayState } from '@/lib/sync/projectBinding'
import { bootSync, isAutoSyncRunning, getSyncAccountId } from '@/lib/app/syncBoot'
import { probeCloudProject, listCloudProjects } from '@/lib/cloud/syncApi'
import type { CloudProjectList, CloudVersionSummary } from '@/lib/cloud/syncApi'
import { readPullOperation, type PullOperation } from '@/lib/sync/pullOperation'
import { describePullPhase } from '@/lib/sync/pullTarget'
import type { SyncState } from '@/lib/sync/syncMachine'
import { syncPrompt } from '@/lib/sync/syncPrompt'
import { useCloudSyncActions } from '@/components/app/useCloudSyncActions'
import type { UploadOutcome } from '@/lib/sync/projectUploader'

const STATE_TEXT: Record<SyncState, { label: string; cls: string }> = {
  idle: { label: '未同步', cls: 'text-ink-400' },
  queued: { label: '排队中', cls: 'text-amber' },
  syncing: { label: '同步中', cls: 'text-amber' },
  synced: { label: '已同步', cls: 'text-emerald-400' },
  conflict: { label: '有冲突', cls: 'text-rose-400' },
  failed: { label: '同步失败', cls: 'text-rose-400' },
  blocked: { label: '已暂停', cls: 'text-rose-400' },
  offline: { label: '离线', cls: 'text-ink-400' },
}

const fmtWhen = (ms: number): string => {
  if (!ms) return '从未'
  const diff = Date.now() - ms
  if (diff < 60_000) return '刚刚'
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`
  return new Date(ms).toLocaleString('zh-CN')
}

const fmtBytes = (n: number): string => {
  if (!n) return '0 B'
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / 1024 / 1024).toFixed(1)} MB`
}

/**
 * 云端同步面板。三处入口共用同一份实现（3.3.2）：
 * - 侧栏（`inline`）：整行按钮，带同步状态
 * - 网页版账号行（默认）：纯图标按钮（空间紧）
 * - **项目中心**（`inline block={false} showState={false}`）：一个看得见文字的「云端同步」按钮
 *   —— 换设备的第一步就是在这里把云端作品取回来，不能只有图标（L16）
 */
export default function CloudSyncPanel({
  inline = false,
  /** 侧栏模式是否占满整行（项目中心里不能占满，否则会把那一排按钮挤爆） */
  block,
  /** 是否在按钮右侧显示同步状态文案（项目中心里不显示，避免按钮过宽） */
  showState = true,
  /** 从云端下载出一本新作品后通知外层（项目中心要刷新列表） */
  onProjectsChanged,
  /** 按钮尺寸档位；项目中心那排是 md，跟同排按钮保持一致（闸 uiUxGuards 同排同 size） */
  size = 'xs',
}: {
  inline?: boolean
  block?: boolean
  showState?: boolean
  onProjectsChanged?: () => void
  size?: 'xs' | 'sm' | 'md' | 'lg'
} = {}) {
  const fullWidth = block ?? inline
  const [open, setOpen] = useState(false)
  const [project, setProject] = useState<Project | null>(null)
  const [binding, setBinding] = useState<SyncBinding | null>(null)
  const [cloudRevision, setCloudRevision] = useState<number | null>(null)
  /** 云端是否在回收站（0 = 否；>0 = 删除时间） */
  const [cloudDeletedAt, setCloudDeletedAt] = useState(0)
  /** 覆盖完成后的结果（含备份 id）—— 界面据此提示重新载入 */
  const [applied, setApplied] = useState<{ revision: number; backupId?: string } | null>(null)
  /** 云端这一版的摘要（章节数 / 时间）—— 覆盖前给用户看得见的依据 */
  const [cloudSummary, setCloudSummary] = useState<CloudVersionSummary | null>(null)
  /**
   * 3.3.3 · B1：本机未走完的「用云端更新本机」操作（备份后中断 / 基线未写）。
   * 🔴 有它时**自动同步被挡**（见 syncBoot.hasPendingPullOp），界面必须给出处理入口。
   */
  const [pullOp, setPullOp] = useState<PullOperation | null>(null)
  /** 账号下的云端作品（含配额） */
  const [cloudList, setCloudList] = useState<CloudProjectList | null>(null)
  const [state, setState] = useState<SyncState>('idle')
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  /** 最近一次推送结局的用户文案（区分数据异常/账号忙/世代/断网/旧服务器；成功为空） */
  const [syncIssue, setSyncIssue] = useState('')
  /** 最近一次推送结局。用 ref：异步 handler 里要读到最新值，state 的旧闭包不可靠 */
  const lastOutcome = useRef<UploadOutcome | null>(null)
  /** 桌面端：是否已登录云端账号（未登录时不显示入口） */
  const [desktopSignedIn, setDesktopSignedIn] = useState(false)

  // 🔴 **必须是稳定引用**：直接写 `const store = createSettingBindingStore()` 会让
  //    每次 render 都产生新对象 ⇒ 依赖它的 `load` 每次都是新函数 ⇒
  //    `useEffect([open, load])` 每次 render 都重跑 ⇒ `load` 里 setState ⇒ 再 render ⇒ 死循环。
  //    2026-10-31 实机验证踩到：服务端在几分钟内被灌了 3.7 万次 GET（面板一开就停不下来）。
  const store = useMemo(() => createSettingBindingStore(), [])

  // 桌面端：登录状态决定入口是否出现（网页云端版恒出现）
  useEffect(() => {
    if (!DESKTOP) return
    let alive = true
    const read = () => {
      void desktopAuthStatus().then((s) => { if (alive) setDesktopSignedIn(s.signedIn) })
    }
    read()
    window.addEventListener(DESKTOP_ACCOUNT_EVENT, read)
    return () => { alive = false; window.removeEventListener(DESKTOP_ACCOUNT_EVENT, read) }
  }, [])

  // 🔴 重入保护：即便 effect 因为父组件重挂而被反复触发，同一时刻也只跑一次读取。
  //    （2026-10-31 实机验证：面板打开后服务端几十秒收到 1.7 万次 GET，加这层兜底）
  const loadBusy = useRef(false)
  const load = useCallback(async () => {
    if (loadBusy.current) return
    loadBusy.current = true
    setLoading(true)
    setError('')
    try {
      /**
       * 🔴 **通道要先装，再去问云端**（2026-10-31 桌面自检抓到）。
       *
       * 桌面端的同步请求走主进程的 Bearer 通道，而这条通道是在 `bootSync()` 里装配的
       * （`configureDesktopTransportIfSignedIn`）。原先这行在 `probeCloudProject` 之后，
       * 于是本机**已有绑定**的用户每次启动后第一次打开面板，探测都会打到本机页面自己的
       * 相对地址上（file:// 没有 `/api/v2` 路由）⇒ 恒定失败 ⇒ 凭空弹出
       * 「暂时连不上云端（网络问题），云端版本未知」。点一下「刷新」就好，所以极易被当成偶发网络问题。
       * `bootSync()` 是幂等的，提前调用没有副作用。
       *
       * 🔴 **没有打开作品时也不能提前 return**（2026-10-31 真机验收抓到 L16）：
       * 「换一台设备接着写」的第一步就是在新设备上把云端那本书拿下来，而那时本机一本书都没有。
       * 原先这里直接返回，连 `listCloudProjects()` 都不调 ⇒ 项目中心打开面板只有一句
       * 「先打开一本作品再来同步」，看不到任何云端作品，也点不到「下载为新书」——
       * 头号场景的第一步被堵死。
       */
      const ctl = await bootSync()
      const pid = getCurrentProjectId()
      if (!pid) {
        setProject(null)
        setBinding(null)
        setCloudRevision(null)
        setCloudDeletedAt(0)
        setCloudSummary(null)
        setPullOp(null)
      } else {
        const p = await ops.get<Project>('projects', pid)
        setProject(p ?? null)
        const b0 = await store.get(pid)
        /**
         * 旧绑定没有账号 id 时**就地回填**（2026-10-31 审计）。
         * 不回填的话，`bindingForAccount` 每次都要走"缺 id ⇒ 放行"的宽松分支，
         * 换账号后的作废检查就一直不生效。
         */
        let b = b0
        if (b && !b.accountId) {
          const acc = getSyncAccountId()
          if (acc) {
            b = { ...b, accountId: acc }
            try { await store.set(pid, b) } catch { /* 回填失败不影响本次读取 */ }
          }
        }
        setBinding(b)
        // 3.3.3 · B1：上次覆盖是否走完（有记录 ⇒ 该项目的自动同步已被挡住）
        setPullOp(await readPullOperation(pid))
        if (b?.cloudProjectId) {
          const probe = await probeCloudProject(b.cloudProjectId)
          if (probe.ok) {
            setCloudRevision(probe.state.revision)
            setCloudDeletedAt(probe.state.deleted ? (probe.state.deletedAt || 1) : 0)
            setCloudSummary(probe.state.summary ?? null)
          } else if (probe.reason === 'not-found') { setCloudRevision(null); setCloudDeletedAt(0); setCloudSummary(null) }
          else {
            setCloudRevision(null)
            setCloudDeletedAt(0)
            setCloudSummary(null)
            // 🔴 网络问题与"云端没有"必须分开说，否则用户以为稿子丢了
            setError(probe.reason === 'unauthorized'
              ? '登录状态已失效，请重新登录后再同步'
              : '暂时连不上云端（网络问题），云端版本未知')
          }
        } else {
          setCloudRevision(null)
          setCloudDeletedAt(0)
          setCloudSummary(null)
        }
        setState(await ctl.stateOf(pid))
      }
      // 账号下的云端作品 + 配额（失败也返回结构，`ok:false` 用来把"读不到"和"没有"分开说）
      const list = await listCloudProjects()
      setCloudList(list)
      if (!list.ok) setError((prev) => prev || list.error || '读取云端作品失败')
    } catch (e) {
      setError(e instanceof Error ? e.message : '读取同步状态失败')
    } finally {
      loadBusy.current = false
      setLoading(false)
    }
  }, [store])

  useEffect(() => { if (open) void load() }, [open, load])

  /**
   * 3.3.2 · 2026-10-31 主人反馈 F4：进项目时那一行状态必须是**真实**的。
   *
   * 原先只有 `open` 变化才 `load()`，而 `state`/`binding` 初值是 `idle`/`null`
   * ⇒ 侧栏那行一进项目就写「未登录 / 未同步」，点开面板才刷新（用户以为坏了）。
   *
   * 🔴 这个轻量刷新**只读本机、不碰云端**（绑定 + 控制器状态），所以可以挂在"进项目/切项目"上：
   *    不打网络请求，也就不会重现当年"面板一开就 1.7 万次 GET"那种事故。
   * 🔴 切项目靠 `projectContextEpoch` 感知：它由 `setCurrentProject` 在换项目时自增，
   *    组件不需要额外订阅任何事件（Sidebar 每次换项目都会重渲染，读到的 epoch 就是新的）。
   */
  const refreshLocal = useCallback(async () => {
    try {
      const pid = getCurrentProjectId()
      if (!pid) {
        setProject(null); setBinding(null); setState('idle')
        return
      }
      const p = await ops.get<Project>('projects', pid)
      setProject(p ?? null)
      const b = await store.get(pid)
      setBinding(b)
      /**
       * 🔴 必须问一次云端版本，否则那行永远显示"未同步"：
       *    `resolveDisplayState` 在 `cloudRevision === null` 时直接返回队列态（idle ⇒ 未同步），
       *    只有拿到云端 revision 才可能判成"已同步"。
       * 🔴 只问这一本、且走 `probeCloudProject`（自带 1.5 秒 TTL + 并发去重），
       *    不会重现当年"面板一开 1.7 万次 GET"的事故。
       */
      if (b?.cloudProjectId) {
        const probe = await probeCloudProject(b.cloudProjectId)
        if (probe.ok) {
          setCloudRevision(probe.state.revision)
          setCloudDeletedAt(probe.state.deleted ? (probe.state.deletedAt || 1) : 0)
        }
      }
      const ctl = await bootSync()
      setState(await ctl.stateOf(pid))
    } catch { /* 读本机失败就保持现状，等用户点开面板时再走完整 load() */ }
  }, [store])

  const projectEpoch = getProjectContextEpoch()
  useEffect(() => { void refreshLocal() }, [refreshLocal, projectEpoch])

  // 订阅控制器状态：同步过程中界面要跟着变，而不是等用户点刷新
  useEffect(() => {
    if (!open) return
    let off: (() => void) | null = null
    void bootSync().then((ctl) => {
      off = ctl.subscribe((pid, s, detail) => {
        if (pid !== getCurrentProjectId()) return
        setState(s)
        const o = detail?.outcome ?? null
        lastOutcome.current = o
        setSyncIssue(o && !o.ok ? syncPrompt(o) : '')
      })
    })
    return () => { off?.() }
  }, [open])

  const available = WEB_CLOUD || (DESKTOP && desktopSignedIn)

  const decision = binding && cloudRevision !== null
    ? decideSync({
        binding,
        remote: { exists: true, revision: cloudRevision, deleted: cloudDeletedAt > 0 },
        localDirty: (project?.updatedAt ?? 0) > binding.lastSyncedAt,
      })
    : null

  /** 面板的全部动作（上传 / 同步 / 另存 / 导出 / 恢复 / 删除 / 覆盖本机） */
  const {
    historyOpen, historyData, toggleHistory,
    bindAndUpload, syncNow, toggleAuto, unbind,
    saveCloudCopy, exportCloudCopy, restoreCloudCopy,
    restoreFromTrash, moveCloudToTrash, purgeRow, downloadCloudAsNew,
    exportCloudVersion, applyCloud, restoreFromPullOp, acceptCurrentAfterPullOp, purgeCloudCopy,
  } = useCloudSyncActions({
    project, binding, setBinding, cloudRevision, decision, pullOp, store, load,
    setBusy, setError, setPullOp, setApplied, lastOutcome, onProjectsChanged,
  })
  if (!available) return null

  // 展示用状态：判据见 `resolveDisplayState`（纯函数，有单测）
  const displayState = resolveDisplayState({
    hasBinding: !!binding,
    queueState: state,
    cloudRevision,
    baseRevision: binding?.baseRevision ?? 0,
    decisionAction: decision?.action,
  })
  const stateInfo = displayState === 'queued' && decision?.action === 'pull' && state === 'idle'
    ? { label: '云端有新版', cls: 'text-sky-400' }
    : STATE_TEXT[displayState]

  return (
    <>
      <Button
        variant={inline ? 'secondary' : 'icon-muted'}
        iconOnly={!inline}
        size={inline ? size : 'xs'}
        onClick={() => setOpen(true)}
        // 纯图标模式下没有文字，title/aria-label 就是它唯一的"名字"——两处都要有，
        // 否则读屏软件和自动化都找不到它（2026-10-31 实机验收踩到）
        title={binding ? `云端同步（${stateInfo.label}）` : '云端同步'}
        aria-label={!inline ? (binding ? `云端同步（${stateInfo.label}）` : '云端同步') : undefined}
        className={inline ? `${fullWidth ? 'w-full' : ''} !justify-start gap-1.5` : 'shrink-0'}
      >
        <Cloud size={12} />
        {inline && <span>云端同步</span>}
        {inline && showState && <span className={`ml-auto truncate text-11 ${stateInfo.cls}`}>{stateInfo.label}</span>}
      </Button>

      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title="云端同步"
        icon={<Cloud size={15} />}
        width="md"
        footer={(
          <div className="flex w-full items-center gap-2">
            <Button variant="secondary" size="sm" onClick={() => void load()} disabled={loading || busy}>
              <RefreshCw size={12} className={loading ? 'animate-spin' : ''} />
              刷新
            </Button>
            <div className="ml-auto flex items-center gap-2">
              {binding && (
                <Button variant="secondary" size="sm" onClick={() => void unbind()} disabled={busy}>
                  <CloudOff size={12} />
                  解除绑定
                </Button>
              )}
              {binding
                ? (
                  <Button variant="primary" size="sm" onClick={() => void syncNow()} disabled={busy}>
                    <CloudUpload size={12} />
                    {busy ? '同步中…' : '立即同步'}
                  </Button>
                )
                : project && (
                  <Button variant="primary" size="sm" onClick={() => void bindAndUpload()} disabled={busy}>
                    <CloudUpload size={12} />
                    {busy ? '上传中…' : '上传这本到云端'}
                  </Button>
                )}
            </div>
          </div>
        )}
      >
        <div className="space-y-3">
          {!project && (
            <p className="text-12 leading-relaxed text-ink-400">
              当前没打开作品。可以从下面「云端作品」里挑一本<strong className="text-ink-300">下载为新书</strong>，
              落地后回项目中心打开它接着写；想把本机这本传上去，先打开它再来这里。
            </p>
          )}

          {error && (
            <p role="alert" className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-12 text-amber-200">
              {error}
            </p>
          )}

          {syncIssue && (
            <p role="alert" className="rounded-md border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-12 text-rose-200">
              {syncIssue}
            </p>
          )}

          {/* 3.3.3 · B1：上次覆盖没走完 —— 先给处理入口，再谈同步 */}
          {pullOp && (
            <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2.5">
              <p className="flex items-center gap-1.5 text-12 text-amber-200">
                <AlertTriangle size={12} />
                上次「用云端更新本机」没有走完
              </p>
              <p className="mt-1 text-11 leading-relaxed text-amber-200/80">
                目标：云端第 {pullOp.confirmedRevision} 版 · 阶段：{describePullPhase(pullOp.phase)}
                {pullOp.backupId ? ` · 备份 ${pullOp.backupId.slice(0, 8)}` : ' · 尚未创建备份'}。
                在核对完成前，这本的自动同步已暂停。
              </p>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                {pullOp.backupId && (
                  <Button variant="secondary" size="xs" onClick={() => void restoreFromPullOp()} disabled={busy}>
                    从这份备份恢复本机
                  </Button>
                )}
                <Button variant="secondary" size="xs" onClick={() => void acceptCurrentAfterPullOp()} disabled={busy}
                  title="只改同步基线，不改本机内容；写入中断过时请先逐章核对">
                  当前内容我已核对
                </Button>
              </div>
            </div>
          )}

          {applied && (
            <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-2.5">
              <p className="text-12 text-emerald-200">已用云端第 {applied.revision} 版覆盖本机</p>
              <p className="mt-1 text-11 leading-relaxed text-emerald-200/80">
                覆盖前的本机版本已自动备份
                {applied.backupId ? `（备份 ${applied.backupId.slice(0, 8)}）` : ''}
                ，可在「备份」里找回。当前页面还持有旧章节，建议现在重新载入。
              </p>
              <div className="mt-2">
                <Button variant="primary" size="xs" onClick={() => window.location.reload()}>重新载入界面</Button>
              </div>
            </div>
          )}

          {project && (
            <>
              <div className="rounded-lg border border-ink-700 px-3 py-2.5">
                <div className="flex items-center gap-2">
                  <span className="min-w-0 flex-1 truncate text-12 text-ink-100">{project.name || '未命名'}</span>
                  <span className={`shrink-0 text-11 ${stateInfo.cls}`}>{stateInfo.label}</span>
                </div>
                {binding
                  ? (
                    <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-11 text-ink-500">
                      <span className="inline-flex items-center gap-1">
                        <Clock size={10} />
                        上次同步 {fmtWhen(binding.lastSyncedAt)}
                      </span>
                      <span>
                        云端版本 第 {cloudRevision ?? '?'} 版
                        {cloudSummary && (cloudSummary.counts.chapters || cloudSummary.createdAt) && (
                          <span className="text-ink-600">
                            {cloudSummary.counts.chapters ? ` · ${cloudSummary.counts.chapters} 章` : ''}
                            {cloudSummary.createdAt ? ` · ${fmtWhen(cloudSummary.createdAt)}` : ''}
                          </span>
                        )}
                      </span>
                      <span>本机基于 第 {binding.baseRevision} 版</span>
                    </div>
                  )
                  : <p className="mt-1 text-11 text-ink-500">这本还没上云。</p>}
              </div>

              {!binding && (
                <p className="text-12 leading-relaxed text-ink-400">
                  上传后，这本的正文、设定、图鉴与角色卡会存到云端；
                  你在别的设备登录同一账号就能接着写。
                  <strong className="text-ink-300">上传不会改变本机内容</strong>。
                </p>
              )}

              {binding && decision?.action === 'conflict' && (
                <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2.5">
                  <p className="flex items-center gap-1.5 text-12 text-rose-200">
                    <AlertTriangle size={12} />
                    本机与云端各有改动
                  </p>
                  <p className="mt-1 text-11 leading-relaxed text-rose-200/80">
                    {decision.reason}。点「保留本机并上传」或「立即同步」会<strong>以本机这一版为准</strong>上传，
                    云端旧版会留在云端历史里。
                  </p>
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <Button variant="primary" size="xs" onClick={() => void syncNow()} disabled={busy}
                      title="把本机这一版传上去；云端旧版会留在历史里">
                      保留本机并上传
                    </Button>
                    <Button variant="secondary" size="xs" onClick={() => void applyCloud()} disabled={busy || !!pullOp}
                      title="会用云端这一版替换本机内容；覆盖前自动备份一份">
                      用云端覆盖本机
                    </Button>
                    <Button
                      variant="secondary"
                      size="xs"
                      onClick={() => void saveCloudCopy()}
                      disabled={busy}
                      title="把云端这一版另存为一本新作品，本机这本保持原样"
                    >
                      {busy ? '另存中…' : '两份都留（另存为新书）'}
                    </Button>
                    <Button
                      variant="secondary"
                      size="xs"
                      onClick={() => void exportCloudCopy()}
                      disabled={busy}
                      title="把云端这一版导出成项目备份文件，可在项目中心导入"
                    >
                      导出云端这一版
                    </Button>
                  </div>
                  <p className="mt-1.5 text-11 text-rose-200/60">
                    想保住本机这一版，可以先用「导出项目包」存一份备份。
                  </p>
                </div>
              )}

              {binding && decision?.action === 'pull' && (
                <div className="rounded-lg border border-sky-500/40 bg-sky-500/10 px-3 py-2.5">
                  <p className="flex items-center gap-1.5 text-12 text-sky-200">
                    <RefreshCw size={12} />
                    云端有新版本（第 {decision.toRevision} 版）
                  </p>
                  <p className="mt-1 text-11 leading-relaxed text-sky-200/80">
                    本机没有未同步的改动。可以下载为新书、用云端版本覆盖本机，或导出成文件；覆盖前会先备份。
                  </p>
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <Button variant="secondary" size="xs" onClick={() => void saveCloudCopy()} disabled={busy}>
                      下载为新书
                    </Button>
                    <Button variant="secondary" size="xs" onClick={() => void applyCloud()} disabled={busy || !!pullOp}
                      title="直接用云端这一版替换本机内容；覆盖前自动备份一份">
                      用云端覆盖本机
                    </Button>
                    <Button variant="secondary" size="xs" onClick={() => void exportCloudCopy()} disabled={busy}>
                      导出云端这一版
                    </Button>
                  </div>
                </div>
              )}

              {binding && decision?.action === 'remote-deleted' && (
                <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2.5">
                  <p className="flex items-center gap-1.5 text-12 text-amber-200">
                    <AlertTriangle size={12} />
                    云端把这本放进了回收站
                  </p>
                  <p className="mt-1 text-11 leading-relaxed text-amber-200/80">
                    {cloudDeletedAt ? `删除于 ${fmtWhen(cloudDeletedAt)}，` : ''}
                    30 天内可以恢复。恢复前不会把本机内容传上去，避免「删了又活」。
                  </p>
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <Button variant="primary" size="xs" onClick={() => void restoreCloudCopy()} disabled={busy}>
                      {busy ? '恢复中…' : '恢复云端这一版'}
                    </Button>
                    <Button variant="secondary" size="xs" onClick={() => void purgeCloudCopy()} disabled={busy}
                      title="永久删除云端这本，回收站里也找不回">
                      彻底删除
                    </Button>
                  </div>
                </div>
              )}

              {binding && decision?.action === 'remote-regressed' && (
                <p className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-12 text-amber-200">
                  {decision.reason}
                </p>
              )}

              {binding && (
                <div className="flex items-center gap-2 rounded-lg border border-ink-700 px-3 py-2">
                  <Link2 size={12} className="shrink-0 text-ink-500" />
                  <span className="min-w-0 flex-1 text-12 text-ink-300">
                    本书自动同步{binding.enabled ? '已开启' : '已关闭'}
                    {binding.enabled && !isAutoSyncRunning() && (
                      <span className="ml-1 text-11 text-ink-500">（后台暂未运行）</span>
                    )}
                  </span>
                  <Button variant="secondary" size="xs" onClick={() => void toggleAuto()} disabled={busy}>
                    {binding.enabled ? '关闭' : '开启'}
                  </Button>
                </div>
              )}

              <p className="text-11 leading-relaxed text-ink-500">
                解除绑定或关闭自动同步都<strong className="text-ink-400">不会删除本机内容</strong>，也不会删除云端已上传的版本。
                同步只针对当前打开的这本作品。
              </p>
            </>
          )}

          {cloudList && cloudList.projects.length > 0 && (
            <div className="rounded-lg border border-ink-700 px-3 py-2.5">
              <div className="flex items-center justify-between gap-2">
                <p className="text-11 text-ink-400">云端作品 {cloudList.projects.length} 本</p>
                {cloudList.quotaBytes > 0 && (
                  <p className="text-11 text-ink-500">
                    已用 {fmtBytes(cloudList.usedBytes)} / {fmtBytes(cloudList.quotaBytes)}
                  </p>
                )}
              </div>
              <div className="mt-1.5 max-h-56 space-y-1 overflow-y-auto">
                {cloudList.projects.slice(0, 20).map((row) => (
                  <div key={row.cloudProjectId} className="rounded-md bg-ink-800/40 px-2 py-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="min-w-0 flex-1 truncate text-12 text-ink-200">{row.name || '未命名'}</span>
                      <span className="shrink-0 text-11 text-ink-500">
                        第 {row.revision} 版 · {fmtBytes(row.objectBytes)}
                      </span>
                      {row.deleted && <span className="shrink-0 text-11 text-rose-300">回收站</span>}
                      {row.deleted && (
                        <Button variant="secondary" size="xs" onClick={() => void restoreFromTrash(row)} disabled={busy}
                          title="把这本从回收站恢复成可用状态（推进一个版本，历史仍在）">
                          恢复
                        </Button>
                      )}
                      <Button variant="secondary" size="xs" onClick={() => void toggleHistory(row)} disabled={busy}>
                        {historyOpen === row.cloudProjectId ? '收起历史' : '历史'}
                      </Button>
                      <Button variant="secondary" size="xs" onClick={() => void downloadCloudAsNew(row)}
                        disabled={busy || row.deleted} title="下载为一本新的本机作品（不覆盖现有作品）；副本会延续与这本云端作品的同步">
                        下载为新书
                      </Button>
                      {row.deleted
                        ? (
                          <Button variant="secondary" size="xs" onClick={() => void purgeRow(row)} disabled={busy}
                            title="从云端永久删除（回收站里也找不回）">
                            彻底删除
                          </Button>
                        )
                        : (
                          <Button variant="secondary" size="xs" onClick={() => void moveCloudToTrash(row)} disabled={busy}
                            title="放进云端回收站（30 天内可恢复）；不影响本机">
                            删除
                          </Button>
                        )}
                    </div>
                    {historyOpen === row.cloudProjectId && (
                      <div className="mt-1 space-y-1 border-t border-ink-700/60 pt-1">
                        {(historyData[row.cloudProjectId] ?? []).slice(0, 10).map((h) => (
                          <div key={h.revision} className="flex flex-wrap items-center gap-2 text-11">
                            <span className="text-ink-400">第 {h.revision} 版{h.deleted ? '（删除）' : ''}</span>
                            <span className="text-ink-600">{h.at ? fmtWhen(h.at) : ''}</span>
                            <Button variant="secondary" size="xs" onClick={() => void exportCloudVersion(row, h.revision)} disabled={busy}>
                              导出这一版
                            </Button>
                          </div>
                        ))}
                        {(historyData[row.cloudProjectId] ?? []).length === 0 && (
                          <p className="text-11 text-ink-600">没有读到历史版本（网络或权限问题）</p>
                        )}
                      </div>
                    )}
                  </div>
                ))}
              </div>
              <p className="mt-1.5 text-11 text-ink-600">
                下载会新建一本本机作品（不覆盖现有作品），并把同步基线钉在这一版；
                回收站里的作品要先点「恢复」才能下载。
              </p>
            </div>
          )}
        </div>
      </Modal>
    </>
  )
}
