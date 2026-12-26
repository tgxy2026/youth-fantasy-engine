// 投稿广场 · 应用内 / 网页版共用外壳（3.5.0）
//
// 【同一个服务】网页云端账号走同源 Cookie，桌面版走已登录的云端通道；
// 组件本身**不区分形态**，只依赖 `@/lib/community/api`（它已封好通道差异）。
//
// 【布局】宽屏：左侧「码字排行」竖栏、右侧投稿流；
//   窄屏：排行收成可展开区域，入口仍在顶部，功能不缺。
// 🔴 页签模式不能给 fixed 定位：那会盖住侧栏，和「与正文编辑同级」相矛盾。
// 🔴 社区服务故障不得影响本地写作：本组件是独立页面/浮层，任何异常都在内部显示。

import { useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { ChevronDown, X } from 'lucide-react'
import { Button } from '@/components/common/Button'
import HelpPopover from '@/components/common/HelpPopover'
import { PAGE_DESCRIPTION_CLASS, PAGE_TITLE_CLASS } from '@/components/common/PageHeader'
import { Z } from '@/lib/app/zLayer'
import { OverlayContext, registerDialog } from '@/lib/app/overlayScope'
import { WEB, WEB_CLOUD, WEB_GUEST, WEB_ACCOUNT_LOCAL } from '@/lib/app/platform'
import { DESKTOP } from '@/lib/app/desktop'
import DesktopCloudAccount from '@/components/app/DesktopCloudAccount'
import { PORTABLE } from '@/lib/storage/fileBackend'
import { communityEndpointReady, adminOverview, fetchProfile, fetchSquare, CommunityError } from '@/lib/community/api'
import { DESKTOP_ACCOUNT_EVENT } from '@/lib/cloud/desktopLogin'
import { navigateAuth } from '@/lib/app/authNavigation'
import { accountKeyOf } from '@/lib/community/draft'
import { getSyncAccountId } from '@/lib/app/syncBoot'
import { uploadRank } from '@/lib/community/rankUpload'
import { markSquareBadgeRead, refreshCommunityBadgeNow } from '@/lib/community/badgeStore'
import type { CommunityProfile, CommunitySquareState, DisplayMode } from '@/lib/community/types'
import FeedPanel from '@/components/community/FeedPanel'
import PublishPanel, { type EditTarget } from '@/components/community/PublishPanel'
import MyPanel from '@/components/community/MyPanel'
import RankPanel from '@/components/community/RankPanel'
import SettingsPanel from '@/components/community/SettingsPanel'
import AdminPanel from '@/components/community/AdminPanel'
import { Notice } from '@/components/community/ui'

type Tab = 'feed' | 'write' | 'mine' | 'settings' | 'admin'

interface Props {
  /** 浮层模式（项目中心）传入关闭回调；页签模式不传 */
  onClose?: () => void
  /** 'overlay' = 全局浮层；'page' = 正文写作组页签（与正文编辑同级） */
  mode?: 'overlay' | 'page'
  /** 测试/嵌入用：强制宽屏或窄屏布局 */
  forceLayout?: 'wide' | 'narrow'
}

const TABS: Array<{ id: Tab; label: string }> = [
  { id: 'feed', label: '广场' },
  { id: 'write', label: '投稿' },
  { id: 'mine', label: '我的' },
  { id: 'settings', label: '设置' },
]

export default function CommunitySquare({ onClose, mode = 'overlay', forceLayout }: Props) {
  /**
   * 浮层形态的键盘与焦点（3.6.2 · W6 起步，3.8.4 · 第 7 批 C6 接入 overlayScope）。
   *
   * 🔴 原先这里**自造**了一套：自己监听 Escape、自己记 previous 焦点 —— 于是浮层形态缺了
   *    基座（`overlayScope`）统一提供的两件事：背景 `inert` 隔离（读屏器与 Tab 仍能摸到被盖住的
   *    编辑器）与 Tab 焦点环。同一时刻还可能叠着别的弹窗，自造的监听分不清谁在上层。
   *    现在改成只**注册**（`registerDialog`），键盘、焦点、背景隔离全部由基座统一处理。
   * 🔴 面板必须经 portal 挂在 `document.body` 下、且**面板是遮罩的子元素** ——
   *    `syncBackground()` 靠 `panel.parentElement` 认出「哪一层不用 inert」，结构与 `Modal` 一致。
   */
  const panelRef = useRef<HTMLDivElement | null>(null)
  const parentScope = useContext(OverlayContext)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  const scope = useMemo(() => ({
    panel: panelRef,
    ancestors: parentScope ? [...parentScope.ancestors, parentScope.panel] : [],
    layer: parentScope ? parentScope.layer + 1 : Z.modal,
  }), [parentScope])
  useEffect(() => {
    if (mode !== 'overlay') return
    // 没有 onClose（页签形态）不注册；浮层形态下 Esc / 关闭按钮都走同一个回调
    return registerDialog(scope, () => onCloseRef.current?.(), () => !!onCloseRef.current)
  }, [mode, scope])
  const [tab, setTab] = useState<Tab>('feed')
  const [square, setSquare] = useState<CommunitySquareState | null>(null)
  const [profile, setProfile] = useState<CommunityProfile | null>(null)
  const [signedIn, setSignedIn] = useState<boolean | null>(null)
  const [profileStatus, setProfileStatus] = useState<'loading' | 'signed-in' | 'unauthorized' | 'error'>('loading')
  /** 是否正在重新检测（不改写 profileStatus，避免横幅被反复卸载/挂载） */
  const [checking, setChecking] = useState(false)
  const [canAdmin, setCanAdmin] = useState(false)
  const [adminCount, setAdminCount] = useState(0)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [editTarget, setEditTarget] = useState<EditTarget | null>(null)
  const [feedKey, setFeedKey] = useState(0)
  const [rankOpen, setRankOpen] = useState(false)
  const [wide, setWide] = useState(forceLayout === 'wide')
  const hostRef = useRef<HTMLDivElement | null>(null)

  const [endpointReady, setEndpointReady] = useState(() => communityEndpointReady())
  const guest = WEB_GUEST
  const portableUnavailable = PORTABLE && !WEB_CLOUD && !WEB_GUEST

  const [cloudAccountId, setCloudAccountId] = useState<string | undefined>(() => {
    try { return (window as unknown as { __YFE_USER__?: { id?: string } }).__YFE_USER__?.id } catch { return undefined }
  })
  /** 账号 id 的即时副本：事件回调里要判「有没有真的换号」，不能等下一次渲染 */
  const cloudAccountIdRef = useRef<string | undefined>(cloudAccountId)
  cloudAccountIdRef.current = cloudAccountId
  useEffect(() => {
    if (WEB) return
    try {
      const id = getSyncAccountId()
      cloudAccountIdRef.current = id
      setCloudAccountId(id)
    } catch { /* 未登录或模块不可用：保持 undefined */ }
  }, [])
  const accountKey = accountKeyOf(cloudAccountId)

  // 布局宽度：用布局像素（÷ 界面缩放由 clientWidth 自动体现），≥ 900 视为宽屏
  useEffect(() => {
    if (forceLayout) { setWide(forceLayout === 'wide'); return }
    const el = hostRef.current
    if (!el) return
    const measure = () => setWide(el.clientWidth >= 900)
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [forceLayout])

  const loadHeader = useCallback(async () => {
    if (portableUnavailable) return
    setError('')
    /**
     * 🔴 重检时**不再把 profileStatus 打回 `loading`**（2026-12-13 修复「广场疯狂闪烁」）。
     *    原因：横幅分支按 `profileStatus === 'unauthorized'` 渲染，一回 `loading` 横幅就被卸载，
     *    而横幅里挂着 `DesktopCloudAccount` —— 它挂载即读账号并广播 `DESKTOP_ACCOUNT_EVENT`，
     *    外壳收到事件又调本函数 ⇒ 「loading → 卸载 → 重挂 → 广播 → loading」无限循环。
     *    首次进入时初值本来就是 `loading`，所以首屏体验不变；重检过程用 `checking` 表达。
     */
    setChecking(true)
    try {
      try {
        const s = await fetchSquare()
        setSquare(s)
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e))
      }
      try {
        const p = (await fetchProfile()).profile
        setProfile(p); setSignedIn(true); setProfileStatus('signed-in')
      } catch (e) {
        const unauthorized = e instanceof CommunityError && e.status === 401
        setSignedIn(unauthorized ? false : null)
        setProfileStatus(unauthorized ? 'unauthorized' : 'error')
        setProfile(null)
      }
    } finally {
      setChecking(false)
    }
  }, [portableUnavailable])

  useEffect(() => { void loadHeader() }, [loadHeader])

  useEffect(() => {
    /**
     * 事件分两种，处理方式不同（2026-12-13 · 同一次闪烁修复）：
     * · `online`：网络恢复 ⇒ 重读登录态 + **重建列表**（老列表可能是失败的半截）；
     * · 账号变化：重读登录态；**只有账号 id 真的换了才重建列表** ——
     *   否则「账号组件重挂 → 广播 → feedKey+1 → FeedPanel 重建」会放大成可见的闪烁。
     */
    const syncEndpoint = () => setEndpointReady(communityEndpointReady())
    const syncAccount = (): boolean => {
      if (WEB) return false
      const prev = cloudAccountIdRef.current
      let next: string | undefined
      try { next = getSyncAccountId() } catch { next = undefined }
      cloudAccountIdRef.current = next
      setCloudAccountId(next)
      return prev !== next
    }
    const onOnline = () => {
      syncEndpoint()
      syncAccount()
      void loadHeader()
      setFeedKey((key) => key + 1)
      // 联网恢复后立刻校正一次角标（不要等下一个 90 秒窗口）
      refreshCommunityBadgeNow()
    }
    const onAccount = () => {
      syncEndpoint()
      const changed = syncAccount()
      void loadHeader()
      if (changed) setFeedKey((key) => key + 1)
      refreshCommunityBadgeNow()
    }
    window.addEventListener('online', onOnline)
    window.addEventListener(DESKTOP_ACCOUNT_EVENT, onAccount)
    return () => { window.removeEventListener('online', onOnline); window.removeEventListener(DESKTOP_ACCOUNT_EVENT, onAccount) }
  }, [loadHeader])

  /**
   * 3.9.1 · 「打开广场」＝看过新稿：清「新投稿」角标。
   * 🔴 只清 square：草稿/待审/我的互动不在这个语义里，互动角标必须进「我的」才清（T4）。
   * 🔴 依赖 `signedIn === true`：未登录时列表本身是公开浏览，清的是"我看过了"这件事，
   *    对游客没有角标也无所谓；但换号瞬间 signedIn 会先变 null，不要误清。
   */
  useEffect(() => {
    if (tab !== 'feed' || signedIn !== true) return
    markSquareBadgeRead()
  }, [tab, signedIn])

  // 管理员入口：只有服务端确认过才显示（普通用户这里会 403，直接忽略）
  useEffect(() => {
    if (!signedIn) { setCanAdmin(false); return }
    let cancelled = false
    void (async () => {
      try {
        const o = await adminOverview()
        if (!cancelled) {
          setCanAdmin(true)
          setAdminCount(o.queue.posts + o.queue.comments + o.queue.reports + o.queue.appeals)
        }
      } catch { if (!cancelled) setCanAdmin(false) }
    })()
    return () => { cancelled = true }
  }, [signedIn])

  // 打开广场时顺带补一次排行上报（节流在 uploadRank 内；未开启会直接跳过）
  useEffect(() => {
    if (!signedIn) return
    void uploadRank({ accountKey }).catch(() => undefined)
  }, [signedIn, accountKey])

  const canWrite = signedIn === true && !guest
  const defaultDisplay: DisplayMode = profile?.postDisplay || 'anonymous'

  // 3.5.1 · U1：连接/登录/关闭状态的**单一真相源**。
  // 服务不可达时外壳只出一张引导卡（中性色 + 登录 CTA），子面板不再各自叠报错；
  // 外壳已有真实错误时 likewise 由外壳独占状态条，避免「外壳 + Feed + Rank」三重横幅。
  // 广场关闭（square.open=false）同样由外壳独占：/posts 与 /rank 的 closed 都源自同一个
  // squareOpen，子面板再各出一条 warn 就会首屏双横幅（复核补齐）。
  const connectionDown = !endpointReady
  const squareClosed = !!square && !square.open
  const shellOwnsStatus = connectionDown || !!error || squareClosed

  /**
   * 浮层外壳：portal 到 body + 交给 overlayScope 注册（遮罩是 body 的直接子元素，面板是遮罩的子元素 ——
   * 基座靠 `panel.parentElement` 认出「哪一层不用 inert」，结构与 `Modal` 一致）。
   * 「便携版不可用」那张卡也走这里：否则那条分支会失去 Esc 出口（自造监听已删）。
   */
  const renderOverlay = (content: ReactNode, label: string, panelClass: string) => createPortal(
    <OverlayContext.Provider value={scope}>
      <div className="fixed inset-0 flex items-center justify-center bg-black/60 p-2 sm:p-6" style={{ zIndex: scope.layer }}>
        <div ref={panelRef} tabIndex={-1} role="dialog" aria-modal="true" aria-label={label}
          className={`min-h-0 outline-none ${panelClass}`}>
          {content}
        </div>
      </div>
    </OverlayContext.Provider>,
    document.body,
  )

  if (portableUnavailable) {
    const card = (
      <div className="w-full max-w-md space-y-3 rounded-2xl border border-ink-700 bg-surface-app p-6">
        <h2 className="text-18 font-semibold text-ink-100">投稿广场暂不可用</h2>
        <p className="text-13 leading-7 text-ink-300">便携版暂不支持社区连接。可在桌面版或网页版使用投稿广场和码字排行，本地写作不受影响。</p>
        {mode === 'overlay' && onClose && <Button variant="secondary" onClick={onClose}>关闭</Button>}
      </div>
    )
    return mode === 'overlay'
      ? renderOverlay(card, '投稿广场暂不可用', 'flex w-full max-w-md flex-col')
      : <div className="flex h-full w-full items-center justify-center p-6" role="status">{card}</div>
  }

  function requireLogin() {
    if (guest) {
      setNotice('游客数据只在本机，无法参与社区。注册后即可投稿、评论与参与排行（本地游客项目仍保留在此浏览器）。')
      return
    }
    if (profileStatus === 'loading' || checking) {
      setNotice('正在校验社区登录状态，请稍候再试。')
      return
    }
    if (profileStatus === 'unauthorized' && (endpointReady || !!cloudAccountId)) {
      setNotice('社区会话已失效，请重新登录云端账号（桌面版在左下角「云端账号」重新登录），本地写作不受影响。')
      return
    }
    if (profileStatus === 'error') {
      setNotice('暂时无法连接社区服务，请稍后重试，本地写作不受影响。')
      return
    }
    setNotice('请先登录云端账号（桌面版在左下角「云端账号」登录），本地写作不受影响。')
  }

  function goTab(next: Tab) {
    setNotice(''); setError('')
    if ((next === 'write' || next === 'mine' || next === 'settings') && !canWrite) { requireLogin(); return }
    setTab(next)
  }

  const openSettings = () => goTab('settings')
  const shellClass = mode === 'overlay'
    ? 'flex h-full w-full flex-col overflow-hidden rounded-2xl border border-ink-700 bg-surface-app shadow-2xl'
    : 'flex h-full w-full flex-col overflow-hidden rounded-xl border border-ink-700 bg-surface-app'

  const nav = (
    <nav className="flex items-center gap-1 overflow-x-auto border-b border-ink-700 px-3 py-2 sm:px-4" aria-label="广场分区">
      {TABS.map((t) => (
        <Button key={t.id} size="sm" variant="toggle" selected={tab === t.id} onClick={() => goTab(t.id)}>{t.label}</Button>
      ))}
      {canAdmin && (
        <Button size="sm" variant="toggle" selected={tab === 'admin'} onClick={() => goTab('admin')}>
          审阅{adminCount ? ` (${adminCount})` : ''}
        </Button>
      )}
    </nav>
  )

  /**
   * 窄屏的排放入口**单独一行**，不塞进页签条：
   * 🔴 页签条是 `overflow-x-auto`，把排行放在最右会在 390px 上被挤出可视区，
   *    用户以为「窄屏没有排行」。单独一行也给了它 `aria-expanded` 与展开区域关联。
   */
  const narrowRankBar = !wide ? (
    <div className="border-b border-ink-700 px-3 py-1.5 sm:px-4">
      <Button size="sm" variant="toggle" selected={rankOpen} aria-expanded={rankOpen} aria-controls="community-rank-inline"
        onClick={() => setRankOpen((v) => !v)}>
        码字排行<ChevronDown size={12} className={`transition-transform ${rankOpen ? 'rotate-180' : ''}`} />
      </Button>
    </div>
  ) : null

  const content = (
    <>
      {/* 3.5.1 · U1：同一时刻最多一条状态。离线=引导卡（中性）；关闭=warn；真实错误=error；
          操作反馈=warn；未登录浏览=info+登录 CTA。五者互斥，不再堆叠。 */}
      {connectionDown ? (
        <div className="rounded-xl border border-ink-700 yfe-surface-3 px-4 py-8 text-center" role="status">
          <p className="text-15 font-semibold text-ink-100">连接云端后，读一读别人的世界</p>
          <p className="mx-auto mt-2 max-w-md text-12 leading-relaxed text-ink-300">
            广场需要连接云端账号。本地写作与草稿不受任何影响。
          </p>
          <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
            {DESKTOP ? <DesktopCloudAccount communityTrigger /> : <Button size="sm" onClick={() => void navigateAuth('/login')}>登录云端账号</Button>}
            <HelpPopover title="投稿广场怎么用" width="23rem" size={13}>
              <Button size="sm" variant="secondary">了解广场</Button>
            </HelpPopover>
          </div>
          <p className="mt-3 text-11 text-ink-400">连接恢复后自动加载 · 不再重复提示</p>
        </div>
      ) : squareClosed ? (
        <Notice kind="warn">广场暂时关闭，暂时无法浏览新内容。</Notice>
      ) : error ? (
        <Notice kind="error">{error}</Notice>
      ) : notice ? (
        <Notice kind="warn">{notice}</Notice>
      ) : profileStatus === 'unauthorized' && tab === 'feed' ? (
        <Notice>
          {guest
            ? '当前为游客模式：可以浏览广场，登录后即可投稿、评论或参与排行。'
            : (endpointReady || !!cloudAccountId)
              ? '社区会话已失效：可以继续浏览广场，重新登录后即可投稿、评论或参与排行。'
              : '你现在未登录：可以浏览广场，但不能投稿、评论或参与排行。'}
          {!guest && (endpointReady || !!cloudAccountId) && (
            <Button size="sm" variant="secondary" className="ml-2" disabled={checking} onClick={() => void loadHeader()}>
              {checking ? '检测中…' : '重新检测'}
            </Button>
          )}
          {DESKTOP ? <DesktopCloudAccount communityTrigger /> : <Button size="sm" variant="secondary" className="ml-2" onClick={() => void navigateAuth('/login')}>登录</Button>}
        </Notice>
      ) : null}

      {!wide && rankOpen && (
        <div id="community-rank-inline" className="rounded-xl border border-ink-700 yfe-surface-3 p-3">
          {/* 窄屏展开只给前 5 名并隐藏长篇说明：再多会把正文挤出首屏 */}
          <RankPanel compact dense max={5} onOpenSettings={openSettings} shellOwnsStatus={shellOwnsStatus} />
        </div>
      )}

      {tab === 'feed' && <FeedPanel canWrite={canWrite} defaultDisplay={profile?.commentDisplay || 'anonymous'} onNeedLogin={requireLogin} key={feedKey} shellOwnsStatus={shellOwnsStatus} onRequestNewPosts={() => setFeedKey((k) => k + 1)} />}
      {tab === 'write' && canWrite && (
        <PublishPanel
          accountKey={accountKey}
          defaultDisplay={defaultDisplay}
          editTarget={editTarget}
          onCancelEdit={() => setEditTarget(null)}
          onSubmitted={(message) => { setNotice(message); setEditTarget(null); setFeedKey((k) => k + 1); setTab('mine') }}
        />
      )}
      {tab === 'mine' && canWrite && (
        <MyPanel
          onEdit={(t) => { setEditTarget(t); setTab('write') }}
          onChanged={() => { void loadHeader(); setFeedKey((k) => k + 1) }}
        />
      )}
      {tab === 'settings' && canWrite && <SettingsPanel accountId={cloudAccountId} onProfileChanged={setProfile} />}
      {tab === 'admin' && canAdmin && <AdminPanel onTitle={setAdminCount} />}
    </>
  )

  const shell = (
    <div ref={hostRef} className={shellClass}>
      <header data-guide="page-header" className="flex flex-wrap items-center gap-3 border-b border-ink-700/60 bg-ink-900/95 backdrop-blur px-4 py-4 sm:px-6">
        <div className="min-w-0 flex-1">
          <h2 className={`flex items-center gap-2 ${PAGE_TITLE_CLASS}`}>
            投稿广场
            <HelpPopover title="投稿广场怎么用" side="right" width="23rem" size={14}>
              {'这里可以阅读和分享故事片段。登录账号后可投稿、点赞、点踩和评论；投稿需管理员审核后公开。\n\n· 在「投稿」填写纯文字，正文最多 10000 个字符（包含空格和换行）；在「我的」查看审核状态、撤回或管理投稿。\n· 在「设置」填写社区昵称，分别选择投稿、评论和排行的展示方式。排行自愿开启，只上传含标点的正文净增量；周榜和月榜累计已结束日期的正净增量。\n· 社区账号不要求云端同步资格；便携版暂不支持投稿广场。更详细的说明可在「使用指南」里搜索「投稿广场」。'}
            </HelpPopover>
            {square && !square.open && <span className="rounded-full border border-amber/40 px-2 py-0.5 text-11 font-normal text-amber">暂停开放</span>}
          </h2>
          <p className={PAGE_DESCRIPTION_CLASS}>分享故事，也读一读别人的世界。</p>
        </div>
        {mode === 'overlay' && onClose && (
          <Button variant="ghost" iconOnly onClick={onClose} aria-label="关闭投稿广场"><X size={18} /></Button>
        )}
      </header>

      {nav}
      {narrowRankBar}

      <div className="flex min-h-0 flex-1">
        {wide && (
          <aside className="w-72 shrink-0 overflow-y-auto border-r border-ink-700 bg-ink-900/30 px-4 py-5 xl:w-80">
            <RankPanel compact onOpenSettings={openSettings} shellOwnsStatus={shellOwnsStatus} />
          </aside>
        )}
        <div className="min-w-0 flex-1 overflow-y-auto">
          <div className={`mx-auto w-full px-3 py-4 sm:px-5 ${tab === 'feed' ? '' : 'max-w-3xl'} space-y-3`}>
            {content}
          </div>
        </div>
      </div>

      <footer className="border-t border-ink-700 px-3 py-2 text-11 text-ink-400 sm:px-4">
        {WEB_ACCOUNT_LOCAL ? '网页账号 · 本地作品' : WEB_CLOUD ? '网页云端账号' : guest ? '游客浏览' : '桌面版'} · 投稿经管理员审核；评论按规则处理。社区服务不可用不影响本地写作。
      </footer>
    </div>
  )

  // 浮层形态：铺满屏、可关闭；页签形态直接占满内容区（不能 fixed，否则盖住侧栏）
  if (mode === 'overlay') return renderOverlay(shell, '投稿广场', 'flex h-full w-full flex-col')
  return shell
}
