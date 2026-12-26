import ErrorBoundary from '@/components/common/ErrorBoundary'
import WorkspacePageFailure from '@/components/app/WorkspacePageFailure'
import { lazyPage } from '@/components/common/LazyPage'
import { AppTabContent, CommunitySquare } from '@/components/app/AppTabContent'
import { usePlatformRuntime } from '@/components/app/usePlatformRuntime'
import { useAppWindowEvents } from '@/components/app/useAppWindowEvents'
import { useState, useCallback, useEffect, useRef, Suspense, lazy } from 'react'
import { Loader2 } from 'lucide-react'
import { Z } from '@/lib/app/zLayer'
import WorkspaceSidebar from '@/components/app/WorkspaceSidebar'
import ProjectHub from '@/components/app/ProjectHub'
// 3.3.1 · P3：App 层统一托管的页签引导（非自管页），页面只标 data-guide 锚点
import { useAppLevelGuide } from '@/components/help/usePageGuideHost'
import { startSelfGuide } from '@/lib/help/selfGuideRegistry'
import WebUpdateBanner from '@/components/app/WebUpdateBanner'
import { checkUpdate, isAutoCheckOn, type LatestRelease } from '@/lib/app/versionCheck'
import { emitProjectChanged } from '@/lib/app/projectChangeBus'
import { getTab, tabVisible, refreshVolumeTabs, LOCKED_IDS, type VisCtx } from '@/lib/schema'
import { readActivePieceId, useActivePieceId } from '@/lib/collection/activePiece'
import { migrateAliasesToFieldDefinitions } from '@/lib/templates/fieldDefinition'
import { DEFAULT_PACK, normalizeGenrePack, setActivePack } from '@/lib/schemaTemplates/index'
import * as db from '@/lib/db'
import { recoverChapterWrites } from '@/lib/outline/chapterWriteLog'
import { ensureDailyBackup, startAutoBackup } from '@/lib/sync/backup'
import { DESKTOP, getDesktopState } from '@/lib/app/desktop'
import { WEB } from '@/lib/app/platform'
import { leaveGuardDirty, runLeaveGuard } from '@/lib/editor/leaveBarrier'
import { useNavigationGate } from '@/lib/app/useNavigationGate'
import { resolveNavigationDestination, navigationDestinationNotice } from '@/lib/app/navigationDestination'
import { type ReferenceJump, type WorkspaceTarget } from '@/lib/app/navigation'
import { useNavigationHistory } from '@/lib/app/useNavigationHistory'
import { pageNavigationIntent, referenceNavigationIntent, commitNavigationHistory, type EditorPosition, type NavigationIntent } from '@/lib/app/referenceIntent'
import { getStorageContextEpoch, subscribeStorageContext } from '@/lib/storage/contextEpoch'
import { captureWorkspaceView, observeWorkspaceLifecycle } from '@/lib/settings/workspaceRuntime'
import { PORTABLE } from '@/lib/storage/fileBackend'
const BossOverlay = lazy(() => import('@/components/app/BossOverlay'))
import {
  BOSS_COVER_EVENT, BOSS_DEFAULT_ACCEL, BOSS_PREF_CHANGED_EVENT,
  applyBossKey, bossKeyMode, matchesAccel, normalizeAccel, onBossKeyChanged,
} from '@/lib/app/bossKey'
import { runBossSaveBarrier } from '@/lib/app/bossSave'
import { bootSync } from '@/lib/app/syncBoot'
import { DesktopWriteLockBanner } from '@/components/app/DesktopWriteLockBanner'
import { VaultStatusBanner } from '@/components/app/VaultStatusBanner'
import { AppBootFailure, AppBootLoading } from '@/components/app/AppBootScreens'
import TaskNoticeBridge from '@/components/common/TaskNoticeBridge'
import IllustrationStudioHost from '@/components/illustration/IllustrationStudioHost'
import { PortableWriteLockBanner } from '@/components/app/PortableWriteLockBanner'
import { MigrationLockBanner } from '@/components/templates/MigrationLockBanner'
import { markExported } from '@/lib/sync/backupReminder'
import type { LegacyProbe } from '@/lib/storage/legacyMigration'
import { Modal } from '@/components/dialogs/Modal'
import { confirmDialog, showToast } from '@/components/dialogs/dialogs'
import { setTavernAcpAsk } from '@/lib/tavern/acpChat'
import { useAcpWriting } from '@/lib/agentHost/useAcpWriting'
import { acpGateMessage, acpGatedText } from '@/lib/agentHost/acpGate'
import { longTaskReuseKey, setAcpTextFactory } from '@/lib/agentHost/acpRegistry'
import { useWcpWorkspaceSync } from '@/components/wcp/useWcpWorkspaceSync'
import { useWcpInboxWatch, requestOpenWcpInbox } from '@/components/wcp/useWcpInboxWatch'
import { abortAllTasks, resetTaskCenter, takeUnnotifiedRunning } from '@/lib/ai/aiTaskCenter'
import { applyZoom, currentUiZoom, foldVh, getStoredZoom, isZoomAuto } from '@/lib/settings/theme'
import { saveFailureMessage } from '@/lib/app/saveFailureHint'
import { loadPromptOverrides } from '@/lib/ai/promptSettings'
import { hydrateCapabilityCacheFromStore } from '@/lib/ai/capabilityProfile'
// downloadBlob 按需在导出回退分支动态加载，避免把 zip 工具拖入首屏主包
import workbenchBg from '@/assets/workbench-bg.png'
import { usePersistedBool, readBoolPref, readStringPref } from '@/lib/settings/uiPrefs'

// 3.5.6：后台任务独立页签（工作面板组，模型设置与使用指南之间）与全局检索面板保留在根入口
const TaskCenterPanel = lazyPage(() => import('@/components/app/TaskCenterPanel'), '后台任务')
const FullTextSearch = lazyPage(() => import('@/components/editor/FullTextSearch'), '全文搜索')
const HelpCenter = lazyPage(() => import('@/components/help/HelpCenter'), '帮助中心')
const WelcomeWizard = lazy(() => import('@/components/app/WelcomeWizard'))
const MigrationWizard = lazy(() => import('@/components/app/MigrationWizard'))
const UpdateDialog = lazy(() => import('@/components/app/UpdateDialog'))
const DataDock = lazy(() => import('@/components/app/DataDock'))
const AssistantDock = lazy(() => import('@/components/help/AssistantDock'))
const JieWenJiSprite = lazy(() => import('@/components/jiewenji/JieWenJiSprite'))
const GuideOverlay = lazy(() => import('@/components/help/GuideOverlay'))



export default function App() {
  useEffect(observeWorkspaceLifecycle, [])
  const [projectId, setProjectId] = useState<string | null>(null)
  // 内置背景开关（2.6.1）：必须在所有早退 return 之前调（rules-of-hooks）
  const [bgHidden] = usePersistedBool('workbench-bg-hidden', false)
  const [projectName, setProjectName] = useState('')
  const [visCtx, setVisCtx] = useState<VisCtx>({ type: 'full', features: [], pack: DEFAULT_PACK })
  // 4.1.0 合集项目：当前篇目（本机偏好；切换时同步进 visCtx 供各页签过滤）
  const collectionPieceId = useActivePieceId(projectId)
  useEffect(() => {
    setVisCtx(c => (c.collection && c.collectionPieceId !== collectionPieceId)
      ? { ...c, collectionPieceId }
      : c)
  }, [collectionPieceId])
  const [activeTab, setActiveTab] = useState('dashboard')
  const [refreshKey, setRefreshKey] = useState(0)
  // 3.7.4 · WCP-Local：打开提醒 / 定时静默刷新（只在已启用的书上工作）
  useWcpWorkspaceSync(projectId)
  // 提示条一键回流：当前页有回流弹窗就就地打开；没有则切到正文编辑，挂载后补领请求
  const openWcpInbox = useCallback(() => {
    if (!requestOpenWcpInbox()) setActiveTab('editor')
  }, [])
  useWcpInboxWatch(projectId, openWcpInbox)
  const [booted, setBooted] = useState(false)
  // 2.6.3 · 启动自动检查到的更新（有则弹一次说明）
  const [updateOpen, setUpdateOpen] = useState(false)
  const [updateLatest, setUpdateLatest] = useState<LatestRelease | null>(null)
  /** 启动流程抛出的错误（非空则渲染错误页，而不是永远卡在黑屏上） */
  const [bootError, setBootError] = useState<{ cause: unknown } | null>(null)
  /**
   * 首启向导开关（2.4.0 · A1）：仅在「从没走过向导」且「库里一个项目都没有」时为 true。
   * 走过一次即写全局 meta `welcomeDone`，此后不再出现。
   */
  const [needWelcome, setNeedWelcome] = useState(false)
  /**
   * 3.0 · W0-2：首启探测到的旧版（novel-studio）数据 —— 非空则弹迁移向导。
   * 只在首启探测一次；导入或跳过即清空。
   */
  const [migrationProbe, setMigrationProbe] = useState<LegacyProbe | null>(null)
  // 从其他页签（如章节总表）跳转正文编辑时，要直达打开的章节 id
  const [editorTarget, setEditorTarget] = useState<string | null>(null)
  // 数据体检 / 地图等跨组件跳转时，要直达高亮的具体行 id（detail 携带 rowId 时下发）
  const [focusRowId, setFocusRowId] = useState<string | null>(null)
  /** 段落级定位：跳到正文时要落的字符偏移（只在显式跳转那一次有效） */
  const [editorOffset, setEditorOffset] = useState<EditorPosition | null>(null)
  const requestSequence = useRef(0)
  const [editorRequestId, setEditorRequestId] = useState(0)
  /**
   * 跨页签跳转聚焦的「已消费」回调。
   * 🔴 必须用 useCallback 钉住引用：它是 TableSheet 滚动高亮 effect 的依赖之一，
   *    若写成内联箭头（每次渲染新建），该 effect 会在每次渲染重跑，
   *    2.6 秒后清除高亮的定时器被反复重置 —— 高亮将永不消失。
   */
  const clearFocusRow = useCallback(() => {
    if (requestSequence.current === editorRequestId) setFocusRowId(null)
  }, [editorRequestId])
  const resetNavigationTargets = useCallback(() => {
    setEditorRequestId(++requestSequence.current)
    setEditorTarget(null); setEditorOffset(null); setFocusRowId(null)
  }, [])
  // 全文检索命令面板（v1.3）：Ctrl/Cmd+K 唤起
  const [searchOpen, setSearchOpen] = useState(false)
  const [assistantHelpOpen, setAssistantHelpOpen] = useState(false)
  /**
   * 3.3.1 · P4：答疑助手的形态 —— 宽窗口侧边面板，小窗口对话框。
   *
   * 🔴 在**打开那一刻**决定，之后不随窗口宽度换壳：换壳等于换父组件，
   *    「问了一半」的对话会被卸载清空（overnight 修过一次同类问题）。
   */
  const [assistantDock, setAssistantDock] = useState(false)
  const assistantOpenTab = useRef(activeTab)
  const assistantOpenProject = useRef(projectId)
  /**
   * 酒馆 ACP 外发确认的**唯一注入点**。
   *
   * 酒馆的 16 处注入点都在 lib 里，拿不到 `confirmDialog`；而 ACP 外发必须让作者
   * 知道「发给了谁、发了什么」。在这里挂一次，16 处全部生效。
   * 🔴 漏挂的后果是 `pickTavernChat` 直接抛错（宁可当场失败，也不能静默改走 API）。
   */
  useEffect(() => {
    setTavernAcpAsk(confirmDialog)
    return () => setTavernAcpAsk(null)
  }, [])
  /**
   * 3.5.6 · 检查类任务的 ACP 发送器（连续性 / 伏笔 / 健康诊断 / 术语去重 / 文风体检 / 读者审问…）。
   * 与酒馆同一模式：lib 里的任务函数拿不到确认弹窗，在根组件挂一次，按任务标识取。
   */
  const acpWriting = useAcpWriting()
  const acpReady = acpWriting?.ready === true
  const acpGeneration = acpWriting?.generation ?? ''
  const acpName = acpWriting?.name ?? ''
  useEffect(() => {
    if (!acpReady) {
      setAcpTextFactory(null)
      return
    }
    setAcpTextFactory((task, signal) => {
      const reuseKey = longTaskReuseKey(task)
      return acpGatedText({
        task,
        generation: acpGeneration,
        title: '发送检查资料至 ACP Agent',
        message: acpGateMessage(acpName, '本次检查需要的正文与设定资料', '执行检查并给出结果'),
        agentName: acpName,
        ask: confirmDialog,
        askOnce: true,
        ...(signal ? { signal } : {}),
        ...(reuseKey ? { reuseKey } : {}),
      })
    })
    return () => setAcpTextFactory(null)
  }, [acpReady, acpGeneration, acpName])
  // 跳转真正完成后让出目标页面；保存屏障拒绝时保留当前帮助现场。
  useEffect(() => {
    if (assistantHelpOpen && (assistantOpenTab.current !== activeTab || assistantOpenProject.current !== projectId)) {
      setAssistantHelpOpen(false)
    }
  }, [assistantHelpOpen, activeTab, projectId])
  // 自动备份定时器句柄（打开项目时启动，退出时停止）
  const backupStop = useRef<(() => void) | null>(null)
  const fileReady = usePlatformRuntime()
  const activeTabRef = useRef(activeTab)
  useEffect(() => { activeTabRef.current = activeTab }, [activeTab])
  const lastProjectRef = useRef<string | null>(null)
  const navPending = useRef(false)
  const navEpoch = useRef(0)
  const navContext = useCallback(() => JSON.stringify([db.getCurrentProjectId(), navEpoch.current, getStorageContextEpoch(),
    (window as unknown as { __YFE_USER__?: { id?: string } }).__YFE_USER__?.id ?? 'local']), [])
  const navHistory = useNavigationHistory(navContext())
  const clearHistory = navHistory.clear

  useEffect(() => { void hydrateCapabilityCacheFromStore().catch(() => {}) }, [])

  // ---- 老板键（3.3.2 · 规划 §15）----
  // 桌面：组合键由主进程注册，隐藏前主进程推 `boss:changed {hidden:true}`，这里据此启动保存；
  // 便携 / 网页：没有系统热键能力，只能页内快捷键 + 遮挡屏（焦点离开本页就不生效）。
  const [bossCovered, setBossCovered] = useState(false)
  const [bossSave, setBossSave] = useState<{ ok: boolean; message: string } | null>(null)
  const bossSaveRef = useRef<{ ok: boolean; message: string } | null>(null)
  const bossCoveredRef = useRef(false)
  const [bossAccel, setBossAccel] = useState(
    () => normalizeAccel(readStringPref('boss-key-accel')) || BOSS_DEFAULT_ACCEL,
  )
  useEffect(() => { bossCoveredRef.current = bossCovered }, [bossCovered])

  // 桌面启动时按偏好申请一次（失败不抢键、不阻塞启动；设置页会显示"未生效"）
  useEffect(() => {
    if (bossKeyMode() !== 'desktop') return
    const enabled = readBoolPref('boss-key-enabled', true)
    const accel = normalizeAccel(readStringPref('boss-key-accel')) || BOSS_DEFAULT_ACCEL
    void applyBossKey(enabled ? accel : null).then((r) => {
      if (!r.ok) console.warn('[boss] 老板键未生效（可在设置里换组合）：', r.error)
    })
  }, [])

  // 桌面隐藏 / 恢复事件：隐藏后保存继续在后台跑，恢复时才有地方把失败说出来
  useEffect(() => onBossKeyChanged((s) => {
    if (s.hidden) {
      void runBossSaveBarrier().then((r) => { bossSaveRef.current = r })
      return
    }
    const r = bossSaveRef.current
    bossSaveRef.current = null
    if (r && !r.ok) showToast(r.message, 'error', 6000)
  }), [])

  const coverBoss = useCallback(() => {
    setBossCovered(true)
    void runBossSaveBarrier().then((r) => {
      bossSaveRef.current = r
      setBossSave({ ok: r.ok, message: r.message })
    })
  }, [])

  const restoreBoss = useCallback(() => {
    setBossCovered(false)
    const r = bossSaveRef.current
    bossSaveRef.current = null
    if (r && !r.ok) showToast(r.message, 'error', 6000)
  }, [])

  useEffect(() => {
    if (bossKeyMode() !== 'overlay') return
    let enabled = readBoolPref('boss-key-enabled', true)
    let accel = bossAccel
    const onKey = (e: KeyboardEvent) => {
      if (!enabled || e.repeat || e.isComposing || e.keyCode === 229) return
      if (document.body.dataset.bossRecording === '1') return
      if (!matchesAccel(e, accel)) return
      e.preventDefault()
      e.stopPropagation()
      if (bossCoveredRef.current) restoreBoss()
      else coverBoss()
    }
    const onPref = () => {
      enabled = readBoolPref('boss-key-enabled', true)
      accel = normalizeAccel(readStringPref('boss-key-accel')) || BOSS_DEFAULT_ACCEL
      setBossAccel(accel)
    }
    window.addEventListener('keydown', onKey, true)
    window.addEventListener(BOSS_PREF_CHANGED_EVENT, onPref)
    window.addEventListener(BOSS_COVER_EVENT, coverBoss)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener(BOSS_PREF_CHANGED_EVENT, onPref)
      window.removeEventListener(BOSS_COVER_EVENT, coverBoss)
    }
  }, [bossAccel, coverBoss, restoreBoss])

  const bossOverlay = bossCovered
    ? <Suspense fallback={null}><BossOverlay accel={bossAccel} onRestore={restoreBoss} saveOk={bossSave?.ok} saveMessage={bossSave?.message} /></Suspense>
    : null

  // 启动引导（便携模式需等数据文件连接后执行）
  //
  // 2026-09-19 前这里会**自动打开上次的项目**；老大要求启动默认停在「项目管理首页」，
  // 所以现在只做三件与「有没有项目」无关的事：结构归一 → 首次使用播示范项目 → 装载提示词覆写。
  useEffect(() => {
    if (!fileReady) return
    ;(async () => {
      // 🔴 整段兜底：旧实现没有 try/catch，任何一步 reject（IndexedDB 打不开、
      //    迁移抛错、读 meta 失败）都会让 setBooted(true) 执行不到 —— 界面永远黑屏，
      //    既不报错也没有重试入口。finally 保证一定会离开黑屏。
      try {
      await db.migrateProjectTypes() // 清理历史遗留的 lite/minimal 项目形态（全局、幂等）
      // 🆕 2.8.0：把**必选模块**（FEATURE_TIER 的 locked 项）同步进已有项目的 features ——
      //    覆盖安装后首次启动时，此前在自定义项目里取消过的必选页签（如「关于打赏」）自动补回。
      //    与「打开哪个项目」无关、遍历全库、幂等，故与上面几条一样放在启动期（项目守卫之前）。
      await db.migrateLockedFeatures(LOCKED_IDS)
      // 🔴 2026-10-02 六维审计 P0（存储同步）：老库 `tavern.settings.search` 里的检索密钥残留
      //    必须**启动就清**。`runMigrations()` 里也有这一步，但它唯一的调用点是 `openProject()` ——
      //    而云盘同步在**没打开任何项目**的项目管理首页就能开（`CloudFileSyncBar` 就在那个分支）。
      //    于是「从没点进过项目」的用户一旦开启同步，这个 key 就会随 `.yfe` 落到网盘，
      //    而检索设置面板明确承诺「只存本机、不上传」。该步骤与当前项目无关、幂等，放这里最稳。
      await db.migrateLegacySearchKey()
      // 🆕 2.4.0 · A1：这里原先会**静默自动创建**示范项目「吞天神脉」—— 软件替新用户做了决定，
      //    他既看不到「还有别的选择」，也不知道那本不是自己的书。现在改为首启向导里的显式三选一
      //    （写我的第一本书 / 先看看示例 / 我有备份），播种动作移到用户点选之后执行。
      // 🔴 写盘被锁（数据文件没读出来）时**不弹向导**：此刻内存是空库，
      //    「库里一个项目都没有」是假象，弹向导只会误导用户去建第二本书、还可能覆盖原文件。
      const desktopWriteLocked = DESKTOP && getDesktopState().writeLocked
      if (!desktopWriteLocked) {
        const [welcomed, existing] = await Promise.all([
          db.getMeta('welcomeDone', '').catch(() => '1'), // 读失败按「已走过」处理，不拿一次异常当首次
          db.getAllProjects().catch(() => []),
        ])
        if (!welcomed && existing.length === 0) {
          setNeedWelcome(true)
          // 🆕 3.0 · W0-2：首启探测旧版（novel-studio）数据 —— 有则弹迁移向导（叠在欢迎向导之上）
          try {
            const { probeLegacy } = await import('@/lib/storage/legacyMigration')
            const pr = await probeLegacy()
            if (pr.exists && (pr.jsonExists || pr.idbExists)) setMigrationProbe(pr)
          } catch { /* 探测失败不打扰首启 */ }
        }
      }
      // AI 提示词的作者覆写要在任何 AI 调用之前生效（登记在各 lib 模块顶层，import 即完成）。
      // 它存在**全局 meta**（`ai.promptOverrides`，不是项目级 —— 与 lastProject 同一个 meta 区），
      // 所以放在这里调用、与「有没有打开项目」无关。
      await loadPromptOverrides()

      // 2.6.3 · 启动后自动检查更新：**延迟 3 秒 + 完全静默**（失败不弹任何东西），
      // 只有真的查到更高版本才弹一次更新说明。开关默认开，关于页可关。
      // 🔴 3.6.2 · **便携版不再整体跳过**（规划 W1「三形态入口」）：
      //    ① 自建清单优先（见 versionCheck.ts），查清单**不消耗 Gitee 匿名配额** ——
      //       原先跳过的头号理由（密集调用 403）已经不成立；
      //    ② 便携版确实装不了包，但"知道有新版"本身有用（作者自己去换压缩包）；
      //       所以弹窗里**不给下载按钮**（`selfInstall={!PORTABLE}` 由 UpdateDialog 处理）。
      // 网页版仍跳过：刷新即最新，另有 WebUpdateBanner 负责"线上换版了"的提示。
      if (!WEB) void (async () => {
        try {
          await new Promise(r => setTimeout(r, 3000))
          if (!isAutoCheckOn()) return
          const r = await checkUpdate(false)
          if (r.hasUpdate && r.latest) {
            setUpdateLatest(r.latest)
            setUpdateOpen(true)
          }
        } catch { /* 🔴 静默：断网 / 限流 / 解析失败都不打扰作者 */ }
      })()
      } catch (e) {
        console.error('[boot] 启动流程失败：', e)
        setBootError({ cause: e })
      } finally {
        setBooted(true)
      }
    })()
  }, [fileReady])

  // 「跟随窗口」模式下，窗口尺寸变化时重算缩放（防抖 300ms）。
  // 例：窗口化 ↔ 全屏切换、把窗口拖到另一块屏 —— 字号自动适配，不必手动调。
  // 🔴 3.0 修复（2026-10-10）：原先这里有一句**挂载时**的 `if (!isZoomAuto()) return` ——
  //    若本次启动是「手动」，监听**再也不会挂上**；此后点「自动」只按当时的宽度算一次，
  //    再改窗口大小就不跟了（实测：启动 manual=1 → 点自动 → 改窗口宽 → 缩放纹丝不动）。
  //    改为**常驻监听**，模式判定放进回调里（非跟随模式直接早退，开销可忽略）。
  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | null = null
    const onResize = () => {
      if (t) clearTimeout(t)
      t = setTimeout(() => {
        if (isZoomAuto()) applyZoom(getStoredZoom())
      }, 300)
    }
    window.addEventListener('resize', onResize)
    return () => {
      window.removeEventListener('resize', onResize)
      if (t) clearTimeout(t)
    }
  }, [])

  const openProject = useCallback(async (id: string, tab?: string) => {
    const p = await db.getProject(id)
    if (!p) return
    // 2.6.3 · 跨页签任务存活：换项目才清后台任务（同项目重开则保留 —— 被中止的任务可「继续」）
    if (lastProjectRef.current !== id) resetTaskCenter()
    // 🔴 3.2.2：创意写作**不走任务中心**（它有自己的一条通道），必须单独判 ——
    //    它的读写全走 db.*（隐式取当前项目），切过去就会把上个项目的产出写进这个项目。
    //    放在 setCurrentProject **之前**：比较的是"即将切到的项目"，没有时间窗。
    //    同项目重开（lastProjectRef 相同）不会触发，与上面 resetTaskCenter 的语义一致。
    emitProjectChanged(id)
    lastProjectRef.current = id
    navEpoch.current++
    db.setCurrentProject(id)
    // 结构迁移统一入口（幂等），与「启动恢复上次项目」共用同一个入口，
    // 杜绝两条路径跑的迁移集合不一致（审计 P1-7）。
    // 内部顺序：项目形态归一化 → ledger 拆表 → 全局连续编号（numbering 依赖 ledger 的结果）
    await db.runMigrations()
    /**
     * 3.6.0 · E：核对上次崩溃/中断留下的章节写入。
     * 🔴 判据只有「预分配 chapterId 是否在库」——不按章名/时间猜；
     *    幂等，失败不挡打开项目（下次打开会再核对）。
     */
    void recoverChapterWrites(id, async chapterId => (await db.getAllChapters()).some(c => c.id === chapterId))
      .then(r => { if (r.committed || r.abandoned || r.unresolved) console.info('[recover] 章节写入核对', r) })
      .catch(() => { /* 核对失败不影响打开 */ })
    await refreshVolumeTabs() // UI 侧缓存刷新，db 层不引用 schema 以免循环依赖
    // 3.2.0 · T3：把历史「字段名」幂等迁移成轻量定义（默认待确认）。
    // 🔴 放后台跑，不拖慢进项目；迁移每写完一个页签都会 emit，已挂载的字段名按钮 / 确认清单自行刷新。
    //    失败不阻断打开（下次打开会重试），但也不会把未迁移的改名当成「含义已确认」。
    void migrateAliasesToFieldDefinitions(id).catch(() => { /* 下次打开重试 */ })
    // 题材包（2.7.1）：决定「世界设定 / 力量体系 / 四个制度页签」用哪套模板、哪些页签可见。
    // 🔴 必须在任何页签渲染之前设好 —— TABS 里那六个页签的 name/modules 是 getter，读的就是这里。
    //    （故在 setVisCtx / setActiveTab 之前调用，避开「renderContent 先跑、包还没设」的竞态。）
    const pack = normalizeGenrePack(p.genre)
    setActivePack(pack)
    db.setMeta('lastProject', id)
    setProjectId(id)
    setProjectName(p.name)
    setVisCtx({ type: p.projectType ?? 'full', features: p.features ?? [], pack, ...(p.collection ? { collection: p.collection.kind } : {}) })
    // 3.5.1 · A1：卡片「继续写作」可直达正文。🔴 必须先清掉上一本书留下的章节定位，
    // 否则 NovelEditor 会拿着别的项目的 chapterId 去开，落到「章节不存在」的空态。
    // 4.1.0 合集项目：默认落在正文编辑（散文·诗歌尤其只需写与读）
    if (tab) setEditorTarget(null)
    setActiveTab(tab ?? (p.collection ? 'editor' : 'dashboard'))
    setRefreshKey(k => k + 1)
    // 备份策略加固：每天首次打开自动备一份；打开期间每 5 分钟滚动备一份
    void ensureDailyBackup(id)
    backupStop.current?.()
    backupStop.current = startAutoBackup(id)
  }, [])

  /**
   * 真正退出项目（调用前必须已经确认编辑器没有未落库的稿）。
   * 3.3.0 · UX06：原实现直接在这里清 `projectId`，编辑器随即卸载 —— 而脏稿只能靠卸载时的
   * 异步冲刷兜底，那条链**故意吞失败**且界面已经消失，作者既看不到提示也没法重试。
   * 所以拆成「先过屏障 → 再调它」，屏障失败就根本不走这里。
   */
  /** 3.9.0：渐进解锁写回 features 后，无需重开项目也能刷新页签可见性 */
  const refreshProjectVisibility = useCallback(async () => {
    const id = db.getCurrentProjectId()
    if (!id) return
    const project = await db.getProject(id)
    if (!project) return
    setVisCtx({
      type: project.projectType ?? 'full', features: project.features ?? [], pack: normalizeGenrePack(project.genre),
      ...(project.collection ? { collection: project.collection.kind, collectionPieceId: readActivePieceId(id) } : {}),
    })
    setRefreshKey(k => k + 1)
  }, [])

  const doExitProject = useCallback(() => {
    // 2.6.3 · 跨页签任务存活：退出项目 → **中止**所有在跑的后台任务
    //（🔴 不中止就会在项目已关闭后继续烧额度；任务记录保留，重开同项目能接着「继续」）
    abortAllTasks()
    // 🔴 3.2.2：创意写作不在任务中心里，单独停 —— 退出后 currentProjectId 变 ''，
    //    再往下走它的落库会带着空 projectId 写进库。
    emitProjectChanged('')
    backupStop.current?.()
    backupStop.current = null
    db.setMeta('lastProject', '')
    navEpoch.current++
    db.setCurrentProject('')
    // 题材包归位（2.7.1）：退回项目管理首页后，TABS 的 getter 应回到默认包，
    // 免得「上个项目的题材」还挂在模块级状态上（首页若渲染任何页签名会露馅）。
    setActivePack(DEFAULT_PACK)
    setVisCtx(c => ({ ...c, pack: DEFAULT_PACK, collection: undefined, collectionPieceId: undefined }))
    setSearchOpen(false)
    setProjectId(null)
    setProjectName('')
  }, [])

  /** 首启向导收尾：选定/导入了项目就直接进项目；跳过一次则留在项目管理页 */
  const onWelcomeDone = useCallback((id: string | null) => {
    setNeedWelcome(false)
    if (id) void openProject(id)
  }, [openProject])

  const exportCurrent = useCallback(async () => {
    if (!projectId) return
    try {
      const bundle = await db.exportProject(projectId)
      const { downloadBlob } = await import('@/lib/storage/zip')
      downloadBlob(
        `青春幻想引擎备份-${projectName}-${new Date().toISOString().slice(0, 10)}.json`,
        new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' }),
      )
      markExported() // 记录「已导出到外部文件」，#031 提醒据此重新计时
    } catch (e) {
      showToast('导出失败：' + (e instanceof Error ? e.message : String(e)), 'error')
    }
  }, [projectId, projectName])

  /** 真正执行换页签（可见性校验 + 后台任务轻提示 + 落到目标页） */
  const applyNav = useCallback((id: string, chapterId?: string, rowId?: string, position?: EditorPosition) => {
    const t = getTab(id)
    if (t && !tabVisible(t.id, visCtx)) return
    /**
     * 2.6.3 · 跨页签任务存活：真的换了页签、且还有后台任务在跑 → **轻提示一次**。
     * 🔴 三条纪律：不阻断切页签（只是 toast）；同一任务只提示一次（`takeUnnotifiedRunning`
     *    取走即标记）；没有任务时不提示。
     */
    if (id !== activeTabRef.current) {
      const pending = takeUnnotifiedRunning()
      if (pending.length === 1) {
        showToast(`「${pending[0].title}」仍在后台进行 —— 可从「后台任务」页签查看或中止`, 'info')
      } else if (pending.length > 1) {
        showToast(`还有 ${pending.length} 个任务在后台进行 —— 可从左下角「后台任务」查看或中止`, 'info')
      }
    }
    setActiveTab(id)
    activeTabRef.current = id
    setFocusRowId(rowId ?? null)
    // 🔴 必须**连清空一起**处理（2026-10-16 全量审计）：旧实现只在 chapterId 非空时写、
    //    全仓没有任何清空点 ⇒ 从章节规划板跳到第 3 章之后，作者在编辑器里切到第 8 章、
    //    再点侧栏「正文编辑」，打开的仍是**第 3 章**（陈旧目标压过了「上次编辑章」）。
    setEditorRequestId(++requestSequence.current)
    setEditorTarget(id === 'editor' ? chapterId ?? null : null)
    setEditorOffset(id === 'editor' && chapterId && position ? { ...position } : null)
  }, [visCtx])

  /**
   * 3.3.0 · UX06：换页签前的**离页屏障**。
   * 干净时（没有编辑器 guard / 没有脏稿）走原来的同步路径，一次 await 都不加；
   * 只有真的有待落库的正文或标题摘要，才先等编辑器写盘：写成功才换页，失败就留在原页
   * —— 原 DOM、原草稿、原滚动位置全部不动，作者可以直接重试。
   */
  const navGate = useNavigationGate<NavigationIntent>({
    context: navContext, busy: navPending, capture: captureWorkspaceView,
    dirty: leaveGuardDirty, flush: runLeaveGuard,
    validate: intent => resolveNavigationDestination(intent, {
      // Editor is intentionally outside TABS/getTab; it is a first-class route nonetheless.
      available: id => (id === 'editor' || !!getTab(id)) && tabVisible(id, visCtx),
      recordKind: id => { const t = getTab(id)?.type; return t === 'card' || t === 'table' ? t : t === 'char-bio' ? 'card' : null },
      chapterExists: id => db.chapterExistsFor(projectId ?? '', id),
      recordExists: (kind, tabId, recordId) => tabId === 'char-bio'
        ? Promise.all(['char-main', 'char-secondary', 'char-npc'].map(t => db.tabRecordExistsFor({ kind: 'card', projectId: projectId ?? '', tabId: t, recordId }))).then(r => r.some(Boolean))
        : db.tabRecordExistsFor({ kind, projectId: projectId ?? '', tabId, recordId }),
    }),
    commit: intent => {
      if (intent.kind === 'exit') { clearHistory(); doExitProject() }
      else {
        applyNav(intent.target.tabId, intent.target.chapterId, intent.target.rowId, intent.position)
        commitNavigationHistory(navHistory.history, intent)
        const notice = navigationDestinationNotice(intent.notice)
        if (notice) showToast(notice, 'info')
      }
    },
    invalid: () => {
      showToast('目标页面当前不可见，已留在当前页面', 'info')
    },
    failed: (intent, scope, error) => {
      if (scope === 'editing') { showToast('检查目标期间仍有新修改，已留在当前页面，请稍后重试', 'info'); return }
      showToast(saveFailureMessage(
      scope === 'target' ? '暂时无法读取目标，已留在当前页面，请稍后重试 —— '
        : (intent.kind === 'exit' ? '还没退出项目：' : '已留在当前页面：')
          + (scope === 'record' ? '当前大纲改动没存上 —— ' : scope === 'meta' ? '本章标题或摘要没存上 —— ' : '本章正文没存上 —— '), error), 'error') },
  })
  useEffect(() => {
    navGate.invalidate(); resetNavigationTargets(); clearHistory()
  }, [navGate, projectId, resetNavigationTargets, clearHistory])
  useEffect(() => subscribeStorageContext(() => {
    navGate.invalidate(); resetNavigationTargets(); clearHistory()
  }), [navGate, resetNavigationTargets, clearHistory])
  useEffect(() => {
    const owner = navContext()
    const checkOwner = () => {
      if (owner !== navContext()) { navGate.invalidate(); resetNavigationTargets(); clearHistory() }
    }
    window.addEventListener('storage', checkOwner)
    return () => window.removeEventListener('storage', checkOwner)
  }, [navGate, navContext, clearHistory, resetNavigationTargets])
  /**
   * 换页签（可带章节与正文位置）。
   *
   * 🔴 3.3.1 · T1：第 4 个参数是**正文命中位置**。`applyNav` 一直有 position 形参，
   *    这里以前没暴露 ⇒ 全文检索点命中只能落在章首。位置信息一律走 `pageNavigationIntent`
   *    的既有校验（整数、只在 editor+chapterId 时成立），不在调用点自己拼。
   */
  const navigate = useCallback((id: string, chapterId?: string, rowId?: string, position?: EditorPosition) => {
    const intent = pageNavigationIntent({
      tabId: id, chapterId, rowId,
      ...(position ? { offset: position.offset, matchLength: position.matchLength, revision: position.revision } : {}),
    })
    if (intent) navGate.request(intent)
  }, [navGate])

  /**
   * 3.3.0 · UX05：**关联跳转**才记来源（正文→提及章节、角色/设定→正文…）。
   * 普通侧栏切换不记 —— 否则返回栈会变成浏览器历史，作者点两下侧栏就回不到"该回的地方"。
   * 只存路由 ID 与一行短标签；`scopeKey` 一变（切项目/换存储上下文）整个栈作废。
   */
  const navigateToReference = useCallback((jump: ReferenceJump) => {
    // 源位置：正文用「当前章」，表格/卡片页用「当前记录」（优先显式传入的那条，其次是高亮目标）
    const fromRow = jump.sourceId ?? focusRowId ?? undefined
    const from: WorkspaceTarget = {
      tabId: activeTab,
      ...(activeTab === 'editor' && editorTarget ? { chapterId: editorTarget } : {}),
      ...(activeTab !== 'editor' && fromRow ? { rowId: fromRow } : {}),
    }
    const intent = referenceNavigationIntent(jump, from)
    if (intent) navGate.request(intent)
    else showToast('关联定位信息无效，已留在当前页面', 'info')
  }, [activeTab, editorTarget, focusRowId, navGate])
  /** Return history is consumed only by a successful commit; save failure preserves the retry entry. */
  const goBackToSource = useCallback(() => {
    const entry = navHistory.top
    if (entry) navGate.request({ kind: 'page', target: { ...entry.target }, back: entry })
  }, [navHistory, navGate])

  const exitProject = useCallback(() => {
    void (async () => {
      // 🔴 规划 §13.1：退出项目前列出「待同步 / 上传中 / 冲突」并让用户明确知情退出。
      //    退出**不会**删除队列（下次打开继续），所以这里只做提示、不拦死。
      try {
        const pid = db.getCurrentProjectId()
        if (pid) {
          const ctl = await bootSync()
          const s = await ctl.stateOf(pid)
          if (s === 'queued' || s === 'syncing' || s === 'conflict' || s === 'failed') {
            const what = s === 'conflict' ? '有冲突要处理'
              : s === 'failed' ? '有同步失败的内容'
                : s === 'syncing' ? '正在同步' : '还没传完'
            const ok = await confirmDialog({
              title: '还有未同步的内容',
              message: `这本云端同步${what}。\n\n退出项目不会删除它们：下次打开应用会继续同步，也可以回来点「立即同步」。`,
              confirmText: '仍然退出',
            })
            if (!ok) return
          }
        }
      } catch { /* 同步状态读不出来不拦退出 */ }
      navGate.request({ kind: 'exit' })
    })()
  }, [navGate])

  const onStatsChange = useCallback(() => {
    setRefreshKey(k => k + 1)
  }, [])

  /**
   * 3.3.1 · P3：页签引导（App 层托管）。
   */
  const appGuide = useAppLevelGuide(activeTab, !!projectId)
  const { communityOpen, setCommunityOpen, spriteEnabled, selfGuideReady } = useAppWindowEvents({
    visCtx,
    activeTab,
    projectId,
    bossCovered,
    hasReturnHistory: Boolean(navHistory.top),
    navRequest: navGate.request,
    navigate,
    onGoBack: goBackToSource,
    onExitProject: exitProject,
    setSearchOpen,
  })
  const communityOverlay = communityOpen ? (
    <Suspense fallback={<div className="fixed inset-0 bg-black/60" style={{ zIndex: Z.modal }} role="status" aria-label="正在打开投稿广场" />}>
      <CommunitySquare onClose={() => setCommunityOpen(false)} />
    </Suspense>
  ) : null


  // 启动失败：给一页能读懂的错误 + 一个重试入口，而不是永远停在黑屏上
  if (bootError) {
    return (
      <AppBootFailure cause={bootError.cause} desktopOrPortable={DESKTOP || PORTABLE}
        onReload={() => location.reload()} />
    )
  }

  if (!booted) {
    return <AppBootLoading overlay={bossOverlay} />
  }

  // 项目未打开：首次使用先走首启向导（2.4.0 · A1），其余情况进项目管理页
  if (!projectId) {
    return (
      <>
        <DesktopWriteLockBanner />
        <VaultStatusBanner />
        <PortableWriteLockBanner />
        <Suspense fallback={null}>
          {needWelcome ? <WelcomeWizard onDone={onWelcomeDone} /> : <ProjectHub onOpen={openProject} onReplayWelcome={() => setNeedWelcome(true)} />}
          {/* 3.0 · W0-2：首启迁移向导（叠在最上层；关闭后回到欢迎向导 / 项目首页） */}
          {migrationProbe && <MigrationWizard probe={migrationProbe} onClose={() => setMigrationProbe(null)} />}
          {/* 2.6.3 · 启动自动检查到的新版本（在首页这一支挂载即可：启动默认停在这里） */}
          {updateOpen && <UpdateDialog open={updateOpen} latest={updateLatest} onClose={() => setUpdateOpen(false)} selfInstall={!PORTABLE} />}
          {/* 左下角统一「数据坞」：新手引导态下隐藏，避免遮挡表单与底部跳过按钮并重复本地存储提示 */}
          {!needWelcome && <DataDock />}
        </Suspense>
        <IllustrationStudioHost />
        {bossOverlay}
        {communityOverlay}
        {/* 3.6.2 · 网页版「有新版本，刷新以应用」：只在 WEB 下自查，组件内自我节流 */}
        <WebUpdateBanner />
      </>
    )
  }

  const isEditor = activeTab === 'editor'

  return (
    <div key={`proj-${projectId}`} className="relative flex h-screen overflow-hidden bg-transparent">
      <DesktopWriteLockBanner />
        <VaultStatusBanner />
      <PortableWriteLockBanner />
      {/* 3.5.6：任务完成提示的全站出口（任务页签没打开时也要能收到 toast） */}
      <TaskNoticeBridge />
      {/* 3.2.1：某页签正在换模板时点名告知（写入拦截早就在 planTabWrite 层，这里补可见性） */}
      <MigrationLockBanner projectId={projectId} />
      {/* v1.3 幻想工作台背景：纯线条浅金线稿，透明底、若隐若现。
          负 z-index 子元素绘制于 body 背景之上、半透明面板之下，故可从面板后透出；
          父容器设为 bg-transparent，避免不透明背景把装饰层盖住；
          主题色由 CSS 变量驱动，切换主题时底色随变；pointer-events-none 不挡交互，层号走 Z.pageBackdrop */}
      {/* 内置背景（2.6.1）：金色书本与房子线条图案 —— 侧栏弹窗「背景」开关可整体隐藏（跨实例同步的 usePersistedBool） */}
      {!bgHidden && (
      <div
        className="absolute inset-0 pointer-events-none bg-cover bg-center bg-no-repeat opacity-100"
        style={{ backgroundImage: `url(${workbenchBg})`, zIndex: Z.pageBackdrop }}
        aria-hidden
      />
      )}
      <WorkspaceSidebar
        returnSource={navHistory.top ? { label: navHistory.top.label, onBack: goBackToSource } : undefined}
        activeTab={activeTab}
        onNavigate={navigate}
        onOpenSearch={() => setSearchOpen(true)}
        collapsed={false}
        projectName={projectName}
        onExitProject={exitProject}
        onExport={exportCurrent}
        ctx={visCtx}
        onPageGuide={appGuide.guide
          ? appGuide.start
          : selfGuideReady
            ? () => { startSelfGuide(activeTab) }
            : undefined}
      />
      {/* 🔴 2026-09-22：padding 必须放在**内层**，不能放在滚动容器 main 上 ——
          滚动容器一旦自带 padding-top，sticky 表头只会贴到 padding 的**内边缘**（实测停在 32px 处），
          那一段就成了「卡片 / 表格从页头上面穿过去」的通道。挪到内层后表头才贴得住 main 顶部（gap=0）。
          ⚠️ 改 header 的负 margin 是没用的 —— margin 不参与 sticky 的约束计算（这轮先猜错过一次）。
          🔴🔴 2026-09-23：内层 div **必须带 `h-full`**。包了这一层之后父高对子元素不再「确定」，
          `renderContent()` 里那些 `flex h-full` 的页面（编辑器 / 剧情推演 / 自由对话 / 角色卡 / 地图…）
          的 `h-full` 会退化成 auto ⇒ 撑不满：短内容的页面**下方留一大块空白**（实测剧情推演/自由对话
          各留 ~490px），长内容的页面则**高出窗口被 main 裁掉且滚不到**（实测编辑器根高 1391 而可用仅 926）。
          补 `h-full` 后与「padding 还在 main 上」时的几何完全一致（内容高 = main 高 − 上下 padding）。 */}
      <main className={`@container/workspace min-w-0 flex-1 overflow-y-auto ${isEditor ? '!overflow-hidden' : ''}`}>
        <div className={`workspace-content h-full ${isEditor ? '' : 'p-3 @min-[40rem]/workspace:p-6 @min-[64rem]/workspace:p-8'}`}>
          {/* fallback 用 min-h-* 而不是 h-full：它是**加载占位**，只需撑住视觉高度；
              用 min-h 可避免在某些中间态下被压成 0 */}
          {/* 🔴 2026-09-22 六维审计 P2：`50vh` 走 foldVh（界面缩放后 vh 不随 zoom 缩，
              132% 时会溢出视口）；这也是全项目唯一残留的内联 vh 任意值类。 */}
          <ErrorBoundary key={projectId + ':' + activeTab} fallback={error => <WorkspacePageFailure error={error}
            returnToEditor={activeTab === 'dashboard'} onReturn={() => navigate(activeTab === 'dashboard' ? 'editor' : 'dashboard')} />}>
          <Suspense fallback={<div role="status" className="w-full flex items-center justify-center gap-2 text-ink-400 text-sm" style={{ minHeight: foldVh('50vh') }}><Loader2 size={14} className="animate-spin text-amber/80 shrink-0" /><span>加载中…</span></div>}>
            {activeTab === 'task-center'
              ? <TaskCenterPanel onNavigate={navigate} />
              : (
                <AppTabContent
                  activeTab={activeTab}
                  projectId={projectId}
                  projectName={projectName}
                  visCtx={visCtx}
                  refreshKey={refreshKey}
                  editorTarget={editorTarget}
                  editorRequestId={editorRequestId}
                  editorOffset={editorOffset}
                  focusRowId={focusRowId}
                  clearFocusRow={clearFocusRow}
                  onStatsChange={onStatsChange}
                  navigate={navigate}
                  navigateToReference={navigateToReference}
                  onOpenSearch={() => setSearchOpen(true)}
                  onExport={exportCurrent}
                  onModulesEnabled={() => void refreshProjectVisibility()}
                />
              )}
          </Suspense>
          </ErrorBoundary>
        </div>
      </main>
      {/* 本机存储 / 云盘同步状态在「项目内」由 Sidebar Footer 内嵌承载，
          不再使用全局 fixed 浮层——避免压住侧栏底部的「界面缩放 / 主题」等控件。 */}
      {/* 颉文姬桌面精灵：全局右缘驻留（可在 AI 编辑面板底部开关关闭） */}
      <Suspense fallback={null}>
        {spriteEnabled && <JieWenJiSprite isEditor={activeTab === 'editor'} onNavigate={navigate} onOpenHelp={() => {
          assistantOpenTab.current = activeTab
          assistantOpenProject.current = projectId
          // 布局宽度 = 窗口宽 / 界面缩放；1180 以下放侧板会把正文挤没，退回对话框
          setAssistantDock(window.innerWidth / currentUiZoom() >= 1180)
          setAssistantHelpOpen(true)
        }} />}
        {assistantHelpOpen && (assistantDock
          ? <AssistantDock onClose={() => setAssistantHelpOpen(false)}><HelpCenter onNavigate={navigate} ctx={visCtx} currentTabId={activeTab} receiveArticleRequests={false} onSamePageGuideStarted={() => setAssistantHelpOpen(false)} /></AssistantDock>
          : <Modal open onClose={() => setAssistantHelpOpen(false)} title="使用答疑助手" width="2xl" maxHeight="86vh" className="help-modal"><HelpCenter onNavigate={navigate} ctx={visCtx} currentTabId={activeTab} receiveArticleRequests={false} onSamePageGuideStarted={() => setAssistantHelpOpen(false)} /></Modal>)}
      </Suspense>
      {searchOpen && (
        <FullTextSearch onClose={() => setSearchOpen(false)}
          onOpenChapter={(id, position) => { setSearchOpen(false); navigate('editor', id, undefined, position) }}
          onNavigateTab={(tabId, recordId) => { setSearchOpen(false); navigate(tabId, undefined, recordId) }} ctx={visCtx} />
      )}
      {/* #031 定期提醒把数据导出到外部文件。
          3.5.1 · U4：不再全局挂全屏 Modal —— 项目内挂 Sidebar 底部、项目中心挂 DataDock，
          两处都是非阻断的内联条（同一个项目里可能同时存在侧栏与数据坞，所以不能在这里挂）。 */}
      {/* 3.3.1 · P3：非自管页签的引导（自管页在页面组件内部渲染，两者互斥） */}
      {appGuide.running && appGuide.guide && (
        <Suspense fallback={null}>
          <GuideOverlay guide={appGuide.guide} startStep={appGuide.startStep} onClose={appGuide.close} onDisableAuto={appGuide.disableAuto} />
        </Suspense>
      )}
      <IllustrationStudioHost />
      {bossOverlay}
      {/* 3.6.2 · 主界面这一支也要挂：用户可能整晚停在编辑器里，正是最需要提示刷新的场景 */}
      <WebUpdateBanner />
    </div>
  )
}
