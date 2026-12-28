import Panel from '@/components/common/Panel'
import { useEffect, useState, useCallback, useMemo, useRef } from 'react'
import { AI_STREAM_LABEL } from '@/lib/constants'
import { writerBudgetFor } from '@/lib/ai/aiWriterBudget'
import * as db from '@/lib/db'
import {
  scanText, scanTextWithPacks, BUILTIN_WORDS, DEFAULT_CUSTOM_PACK_ID,
  getSensitiveWordPacks, saveSensitiveWordPacks, effectiveCustomWordsOfPacks, type SensitiveWordPack,
} from '@/lib/editor/sensitiveWords'
import {
  Sparkles, ShieldAlert, ScanSearch, RefreshCw, FileDown, Upload, Loader2, Stethoscope, EyeOff, RotateCcw, Trash2, Globe2
} from 'lucide-react'
import HelpPopover from '@/components/common/HelpPopover'
import { PAGE_DESCRIPTION_CLASS, PAGE_HEADER_STICKY_CLASS, PAGE_TITLE_CLASS } from '@/components/common/PageHeader'
import ManuscriptCheckPanel from '@/components/audit/ManuscriptCheckPanel'
import { lazyPage } from '@/components/common/LazyPage'

const DialogueVoiceprintPanel = lazyPage(() => import('@/components/audit/DialogueVoiceprintPanel'), '角色对白声纹对比')
import PaceAnalysisPanel from '@/components/outline/PaceAnalysisPanel'
import SubmissionReportDialog from '@/components/audit/SubmissionReportDialog'
import StructurePacePanel from '@/components/outline/StructurePacePanel'
import ReaderProbePanel from '@/components/audit/ReaderProbePanel'
import ChapterCheckPanel from '@/components/outline/ChapterCheckPanel'
import OptimizeTicketPanel from '@/components/tools/OptimizeTicketPanel'
import PlatformCheckPanel from '@/components/audit/PlatformCheckPanel'
import AIDataSourceNote from '@/components/ai/AIDataSourceNote'
import AutoTextarea from '@/components/common/AutoTextarea'
import { confirmDialog, showToast } from '@/components/dialogs/dialogs'
import { downloadText } from '@/lib/storage/zip'
import { useAIReady } from '@/lib/ai/useAIReady'
import { useAcpWriting } from '@/lib/agentHost/useAcpWriting'
import { AI_DISABLED_HINT } from '@/lib/ai/aiScope'
import { aiReviewSensitive, aiContinuityAuditWithStatus, type SensitiveReview, type ContinuityFinding } from '@/lib/ai/aiTasks'
import { buildUiProjectContext as buildProjectContext } from '@/lib/ai/aiContextUi'
import { runDataHealthCheck, type TavernGhostInfo, type DuplicateNameFieldInfo } from '@/lib/storage/dataHealth'
import { checkAuditChapters, formatGap } from '@/lib/audit/evidenceGate'
import { SEVERITY_LABEL, type AuditIssue, type AuditLocation } from '@/lib/audit/audit'
import { Button } from '@/components/common/Button'
import WcpExportModal from '@/components/wcp/WcpExportModal'
import WcpImportModal from '@/components/wcp/WcpImportModal'
import { useWcpInboxOpenRequest } from '@/components/wcp/useWcpInboxWatch'

// 风险 / 严重度色标签
const riskBadge = (r: string) =>
  r === '误报' ? 'bg-ink-700 text-ink-300 border border-ink-600'
  : r === '高' ? 'bg-danger/15 text-danger border border-danger/30'
  : r === '中' ? 'bg-amber/15 text-amber border border-amber/30'
  : 'bg-success/15 text-success border border-success/30'
const levelBadge = (l: string) =>
  l === '严重' ? 'bg-danger/15 text-danger border border-danger/30'
  : l === '中等' ? 'bg-amber/15 text-amber border border-amber/30'
  : 'bg-ink-700 text-ink-300 border border-ink-600'

// 数据体检严重度色标签（复用 audit.ts 的 SEVERITY_LABEL 文案）
const sevBadge = (s: 'error' | 'warn' | 'info') =>
  s === 'error' ? 'bg-danger/15 text-danger border border-danger/30'
  : s === 'warn' ? 'bg-amber/15 text-amber border border-amber/30'
  : 'bg-ink-700 text-ink-300 border border-ink-600'

export default function CheckTools() {
  // ---- 敏感词（4.1.6 M7：分站点多词库 + 双写镜像旧键） ----
  const [packs, setPacks] = useState<SensitiveWordPack[]>([])
  const [activePackId, setActivePackId] = useState<string>(DEFAULT_CUSTOM_PACK_ID)
  const customWords = useMemo(() => effectiveCustomWordsOfPacks(packs), [packs])
  const activePack = useMemo(
    () => packs.find(p => p.id === activePackId && !p.readonly) ?? packs.find(p => !p.readonly) ?? null,
    [packs, activePackId],
  )
  /** 3.7.0 · W6：投稿体检一页汇总（只汇总已有结果，不补跑） */
  const [reportOpen, setReportOpen] = useState(false)
  /** 3.7.3 · WCP 连续性找茬：导出长窗口找茬包 / 粘贴网页回复（只列事实，不评分） */
  const [wcpOpen, setWcpOpen] = useState(false)
  const [wcpImportOpen, setWcpImportOpen] = useState(false)
  useWcpInboxOpenRequest(setWcpImportOpen)
  const [wordInput, setWordInput] = useState('')
  const [scanResult, setScanResult] = useState<{ title: string; hits: ReturnType<typeof scanText> }[]>([])
  const [scanning, setScanning] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(copiedTimer.current), [])

  // ---- 数据体检：被用户忽略的冲突 id（持久化，下次体检仍隐藏）----
  const [ignoredIds, setIgnoredIds] = useState<string[]>([])

  const load = useCallback(async () => {
    setPacks(await getSensitiveWordPacks())
    setIgnoredIds(await db.getSetting<string[]>('healthIgnoredIds', []))
  }, [])
  useEffect(() => { load() }, [load])

  const persistPacks = async (next: SensitiveWordPack[]) => {
    setPacks(next)
    await saveSensitiveWordPacks(next)
  }

  const togglePack = async (id: string) => {
    await persistPacks(packs.map(p => (p.id === id ? { ...p, enabled: !p.enabled } : p)))
  }

  const addWord = async () => {
    if (!activePack) return
    const parts = wordInput.split(/[，,、\n\s]+/).map(s => s.trim()).filter(Boolean)
    if (parts.length === 0) return
    const merged = Array.from(new Set([...activePack.words, ...parts]))
    const next = packs.map(p => (p.id === activePack.id ? { ...p, words: merged, enabled: true } : p))
    setWordInput('')
    await persistPacks(next)
    showToast(`已向「${activePack.name}」添加 ${parts.length} 个词（去重后 ${merged.length} 词）`)
  }
  const removeWord = async (w: string) => {
    if (!activePack) return
    await persistPacks(packs.map(p => (p.id === activePack.id ? { ...p, words: p.words.filter(x => x !== w) } : p)))
  }
  const clearCustom = async () => {
    if (!activePack) return
    if (!await confirmDialog({ title: `清空「${activePack.name}」`, message: `清空「${activePack.name}」里的全部 ${activePack.words.length} 个敏感词？`, danger: true })) return
    await persistPacks(packs.map(p => (p.id === activePack.id ? { ...p, words: [] } : p)))
  }
  const exportWords = () => {
    if (!activePack) return
    downloadText(`${activePack.id}-sensitive-words.txt`, activePack.words.join('\n'))
  }
  const onFile = async (file: File) => {
    if (!activePack) return
    const text = await file.text()
    // 支持按行 / 逗号 / 中文逗号 / 制表符 / 空格分隔；同时忽略空行与 # 注释
    const parts = text.split(/[\n\r，,、\t\s]+/).map(s => s.trim()).filter(s => s && !s.startsWith('#'))
    if (parts.length === 0) return
    const merged = Array.from(new Set([...activePack.words, ...parts]))
    await persistPacks(packs.map(p => (p.id === activePack.id ? { ...p, words: merged, enabled: true } : p)))
    showToast(`已导入 ${parts.length} 个词到「${activePack.name}」（去重后总计 ${merged.length}）`)
  }

  /** 系统词库扫描（无 AI 也能用，始终可用）。返回扫描结果以便 AI 检测复用。 */
  const scanBook = async (): Promise<{ title: string; hits: ReturnType<typeof scanText> }[]> => {
    setScanning(true)
    try {
      const chapters = await db.getAllChapters()
      const result: { title: string; hits: ReturnType<typeof scanText> }[] = []
      for (const ch of chapters) {
        const hits = scanTextWithPacks(ch.content || '', packs)
        if (hits.length > 0) result.push({ title: ch.title, hits })
      }
      setScanResult(result)
      return result
    } catch (e) {
      showToast('扫描失败：' + (e instanceof Error ? e.message : String(e)), 'error')
      return []
    } finally {
      setScanning(false)
    }
  }

  const totalWords = scanResult.reduce((s, r) => s + r.hits.reduce((x, h) => x + h.count, 0), 0)

  // ---- AI 扩展：敏感词语境复核 / 一致性深度自查（均无模型时禁用，本地能力不受影响）----
  const { ready: aiReady } = useAIReady()
  // 3.5.6：检查类任务在 ACP 就绪时也走 Agent（发送器由根组件注册）。
  const acpWriting = useAcpWriting()
  const writingReady = acpWriting?.ready || aiReady
  const [review, setReview] = useState<SensitiveReview[]>([])
  const [reviewLoading, setReviewLoading] = useState(false)
  const [reviewErr, setReviewErr] = useState('')
  const [auditText, setAuditText] = useState('')
  const [findings, setFindings] = useState<ContinuityFinding[]>([])
  const [auditLoading, setAuditLoading] = useState(false)
  const [auditErr, setAuditErr] = useState('')
  const [auditRun, setAuditRun] = useState(false)
  /** WQ1-3：审查运行状态（''＝完整跑完；partial/failed/cancelled/incomplete 未完成） */
  const [auditStatus, setAuditStatus] = useState('')
  /** 三个 AI 功能共用的流式实时预览（仅加载中显示） */
  const [streamText, setStreamText] = useState('')

  // ---- 数据体检（机械扫描，不依赖 AI）----
  const [healthIssues, setHealthIssues] = useState<AuditIssue[]>([])
  const [healthScanning, setHealthScanning] = useState(false)
  const [healthRun, setHealthRun] = useState(false)
  /** 第 5 类里「可清理」的分组（靠 issueId 与上面 issues 关联，用于在卡片上挂「清理」按钮） */
  const [ghosts, setGhosts] = useState<TavernGhostInfo[]>([])
  /** 第 6 类：同一条记录里「内置名称列 + 自定义名字列」都有值（挂合并 / 归档按钮） */
  const [nameDuplicates, setNameDuplicates] = useState<DuplicateNameFieldInfo[]>([])
  const runHealth = useCallback(async () => {
    setHealthScanning(true); setHealthIssues([]); setHealthRun(false)
    try {
      const res = await runDataHealthCheck()
      setHealthIssues(res.issues)
      setGhosts(res.tavernGhosts ?? [])
      setNameDuplicates(res.duplicateNames ?? [])
      setHealthRun(true)
    } finally { setHealthScanning(false) }
  }, [])
  useEffect(() => { runHealth() }, [runHealth])
  /** 跳转到问题所在的具体行（跨组件：App 监听 yfe:navigate 切表并高亮） */
  const jumpToRow = (loc?: AuditLocation) => {
    if (loc?.kind === 'row') window.dispatchEvent(new CustomEvent('yfe:navigate', { detail: { tabId: loc.tabId, rowId: loc.rowId } }))
  }
  /** 忽略单条冲突：写入持久化忽略列表，后续体检不再汇报（弹窗提醒） */
  const ignoreIssue = async (id: string) => {
    if (!await confirmDialog({
      title: '忽略此条冲突',
      message: '忽略后，后续重新体检将不再汇报这条冲突。\n（点「重新体检」旁的「清除忽略」可恢复显示。）',
    })) return
    const next = Array.from(new Set([...ignoredIds, id]))
    setIgnoredIds(next)
    await db.setSetting('healthIgnoredIds', next)
    showToast('已忽略，重新体检将不再提示此条')
  }
  /** 清除全部忽略记录：下次重新体检会重新汇报这些冲突 */
  const clearIgnored = async () => {
    if (ignoredIds.length === 0) return
    if (!await confirmDialog({
      title: '清除忽略记录',
      message: `将清空全部 ${ignoredIds.length} 条被忽略的冲突，下次重新体检会重新出现。确定？`,
      danger: true,
    })) return
    setIgnoredIds([])
    await db.setSetting('healthIgnoredIds', [])
    showToast('已清除忽略记录，下次体检会重新汇报')
  }

  /**
   * 清理某一组酒馆索引残留。
   *
   * 真正的前置判断**不在界面这层**，而在 `pruneGhostsSafely` 里（写盘锁拒绝 / 二次复判 / 先备份）——
   * 放 lib 层是为了无论谁调都安全；界面只负责弹确认、把 blocked 原因原样告诉作者。
   */
  const cleanGhosts = async (info: TavernGhostInfo) => {
    if (!await confirmDialog({
      title: '清理索引残留',
      message: `将把这 ${info.count} 条「${info.label}」的列表项从索引里移除。\n\n`
        + `它们指向的内容本来就已经不在了（列表里看得见、点开是空的），所以这一步不会影响你任何还能打开的对话或角色卡。\n`
        + `清理前会再复判一次，并自动留一份索引备份。\n\n`
        + `此操作不能从界面撤销。确定清理吗？`,
      confirmText: '清理',
      danger: true,
    })) return
    try {
      // ⚠️ 动态 import：check-tools 是 locked、酒馆那套是 optional —— 静态引入会把酒馆存储层并进本页 chunk
      const { pruneGhostsSafely } = await import('@/lib/tavern/store')
      const r = await pruneGhostsSafely(info.group)
      if (r.blocked) { showToast(r.blocked, 'error'); return }
      if (r.pruned === 0) { showToast('复判后没有可清理的条目，未做改动'); await runHealth(); return }
      showToast(`已清理 ${r.pruned} 条索引残留${r.backupKey ? '（已留备份）' : ''}`)
      await runHealth()
    } catch (e) {
      showToast(`清理失败：${e instanceof Error ? e.message : String(e)}`, 'error')
    }
  }

  /**
   * 第 6 类（名字字段重复）的修复。
   *
   * 安全边界在 lib 层（`duplicateNameFix`）：只追加不覆盖、先备份、不删数据；
   * 界面只负责说清「会改什么、不会改什么」。
   */
  const mergeNameField = async (info: DuplicateNameFieldInfo) => {
    const canFill = !info.keepValue
    const ok = await confirmDialog({
      title: canFill ? '把自定义名字写进内置列' : '归档重复的名字字段',
      message: canFill
        ? `内置「${info.keepLabel}」现在是空的，将把自定义「${info.dropLabel}」的值「${info.dropValue}」写入它，并归档该自定义字段。\n\n`
          + `· 只追加，不覆盖任何已有内容；\n· 归档只是不再显示（定义与值都保留，可在「字段设置」里恢复）；\n· 写入前会自动备份。`
        : `内置「${info.keepLabel}」已有值「${info.keepValue}」，不会被改动；只把自定义「${info.dropLabel}」（值「${info.dropValue}」）归档，让它不再出现在检索与引用里。\n\n`
          + `· 不删除任何数据，可随时在「字段设置」里恢复；\n· 改动前会自动备份。`,
      confirmText: canFill ? '写入并归档' : '归档字段',
    })
    if (!ok) return
    try {
      const { fixDuplicateNameField } = await import('@/lib/atlas/duplicateNameFix')
      const r = await fixDuplicateNameField({
        tabId: info.tabId, rowId: info.rowId, keepKey: info.keepKey, dropKey: info.dropKey,
        mode: canFill ? 'fill-and-archive' : 'archive-only',
      })
      showToast(r.filled ? '已写入内置列并归档自定义字段' : r.archived ? '已归档该自定义字段' : '没有可改动的字段')
      await runHealth()
    } catch (e) {
      showToast(`处理失败：${e instanceof Error ? e.message : String(e)}`, 'error')
    }
  }

  /** 敏感词 AI 检测：复用 aiReviewSensitive 复核命中词；无扫描结果时先自动跑一次系统扫描 */  const aiDetect = async () => {
    if (!writingReady || reviewLoading) return
    let hits = scanResult.flatMap(r => r.hits.map(h => ({ word: h.word, snippet: h.context }))).slice(0, 40)
    if (hits.length === 0) {
      const res = await scanBook()
      hits = res.flatMap(r => r.hits.map(h => ({ word: h.word, snippet: h.context }))).slice(0, 40)
    }
    if (hits.length === 0) { showToast('未检出敏感词，无需 AI 检测'); return }
    setReviewLoading(true); setReviewErr(''); setReview([]); setStreamText('')
    try { setReview(await aiReviewSensitive(hits, { onToken: (d) => setStreamText(prev => prev + d) })) }
    catch (e) { setReviewErr(e instanceof Error ? e.message : String(e)) }
    finally { setReviewLoading(false) }
  }

  const aiAudit = async () => {
    if (!writingReady || auditLoading) return
    // 🔴 缺失即停（§10.3 #2）：跨章审计至少要两章有正文 —— 单章无从「跨章核对」，
    //    与其发一次注定没用的 AI 请求，不如先如实说明并停下。
    const chapters = await db.getAllChapters().catch(() => [])
    const gap = checkAuditChapters(chapters.filter(c => (c.content ?? '').trim()).length)
    if (gap) { showToast(formatGap(gap), 'error'); return }
    setAuditLoading(true); setAuditErr(''); setFindings([]); setStreamText(''); setAuditStatus('')
    try {
      const ctx = await buildProjectContext({ budget: await writerBudgetFor('consistency-selfcheck') }).catch(() => ({ text: '' }))
      // WQ1-3：走带状态版本 —— 解析失败（invalid）/ 截断修复（repaired）/ 取消
      // 都不得显示成绿色的"未发现矛盾"（那是合法空结果专属）
      const r = await aiContinuityAuditWithStatus(ctx.text, auditText.trim(), { onToken: (d) => setStreamText(prev => prev + d) })
      setFindings(r.result?.data ?? [])
      setAuditRun(true)
      setAuditStatus(r.state === 'completed' ? '' : r.state)
    } catch (e) { setAuditErr(e instanceof Error ? e.message : String(e)) }
    finally { setAuditLoading(false) }
  }

  // 数据体检：剔除已被忽略的冲突
  const visibleIssues = healthIssues.filter(i => !ignoredIds.includes(i.id))

  return (
    <div className="w-full page-enter">
      <header data-guide="page-header" className={`${PAGE_HEADER_STICKY_CLASS} mb-5`}>
        <div className="flex items-center gap-2">
          <h1 className={PAGE_TITLE_CLASS}>检查工具</h1>
          <Button variant="secondary" size="md" className="ml-auto" onClick={() => setWcpOpen(true)}>
            <Globe2 size={14} /> WCP 找茬包
          </Button>
          <Button variant="primary" size="md" onClick={() => setReportOpen(true)}>投稿体检</Button>
          <HelpPopover title="检查工具怎么用" width="22rem" size={14}>
            {'十一个发布前自检能力：\n\n· 敏感词检测：系统词库扫描（始终可用）+ 可选 AI 复核（需接入 AI）；\n· AI 一致性深度自查：对照设定资料查人名/时间脉络/能力的前后矛盾（需 AI）；\n· 数据体检：机械确定性扫描引用断链/编号重复/必填空/酒馆列表残留，不靠 AI，离线可用，每条可忽略或清除忽略。\n· 投稿前自检：行文分布（句长/段长离散度、过渡语密度、重复用词）与全书节奏（章节字数分布、更新节奏），外加复用连续性与伏笔引擎的汇总数字。全部本地统计，不发 AI 请求。\n· 角色对白声纹对比：纯本地统计主要角色可归属的引号台词句数、平均句长、标点千字密度（？/！/…）、高频 2–3 字词组与跨角色高频词重合；只有至少 2 位角色各有 ≥10 句时才生成对比，零 Token、不打分、不评判。\n· 全书结构配比：把结构模板（三幕式 / 十五拍等）的理想节拍占比与实际各拍承载的字数占比对照，看哪一拍写多了、哪一拍写少了。纯本地统计。与「节奏与章末钩子」分工：这个看全书卷章结构，那个看单章内部节奏。\n· 节奏与章末钩子：挑一章看爆点落在前 / 中 / 后哪几段、章末有没有留钩子（需 AI）。段位由程序按原文位置算，只给观察不给分。\n· 本章体检：对选中的一章串五个确定性引擎（连续性 / 伏笔 / 敏感词 / 错别字 / 文风），全部本地计算，手动触发。\n· 分平台投稿预检：挑晋江 / 起点档位，看哪些命中属于该平台重点关注的类别，以及分章字数事实；只摆事实不判定。\n· 读者视角审问：让 AI 扮成一个具体读者（追更读者 / 新读者 / 老书虫）读这一章，回答「哪里看不下去 / 哪里没看懂 / 最想知道什么」（需 AI）。读者提到的位置会标出段号，是程序按原文查出来的。\n· 全书优化工单：把全书的问题汇总成一张可勾选的待办表（诊断全部本地完成、不花额度），勾好后按章合并改写，改完可逐行看前后对照。\n\n建议改动过名称/删过条目后跑一次数据体检，发布前至少跑一次敏感词与数据体检。\n\n说明：「投稿前自检」给的是分布事实与参考区间，帮你看平时注意不到的倾向，不做评分也不判「像不像机器写的」——具体怎么改由你定。'}
          </HelpPopover>
        </div>
        <p className={PAGE_DESCRIPTION_CLASS}>十一项发布前自检：敏感词、一致性、数据体检、投稿预检与对白声纹</p>
      </header>

      <div className="space-y-4">
        {/* ============ 敏感词 ============ */}
        <Panel>
          <h2 className="text-13 font-semibold text-ink-100 mb-1 flex items-center gap-2">
            <ShieldAlert size={14} className="text-danger" /> 敏感词检测
            <HelpPopover title="敏感词检测怎么用" width="22rem">
              {'两个能力：\n\n· 系统扫描（始终可用）：内置基础违禁词库 + 你的自定义词，逐章检查并列出命中词、次数与上下文；\n· AI 检测（需接入 AI）：让模型结合上下文判断每个命中词是误报还是真有风险，并给出替换建议。无 AI 时该按钮禁用，本地扫描不受影响。\n\n· 添加：输入框支持逗号 / 顿号 / 换行批量粘贴；\n· 导入：支持 .txt（一行一词）/.csv/.tsv/.json 数组，井号 # 开头视为注释。\n只做提示不自动改字——是否规避请自行判断（编辑器工具栏也有单章版敏感词检测，可直接替换）。'}
              <AIDataSourceNote feature="sensitive-check" />
            </HelpPopover>
          </h2>
          <p className="text-11 text-ink-400 mb-2 ws-num">内置基础词库 {Object.values(BUILTIN_WORDS).flat().length} 词，另提供分站点空词库槽位（请自行导入各平台词库，不内置未公开规则词表）。</p>

          <div className="flex flex-wrap items-center gap-1.5 mb-2.5">
            {packs.map(p => (
              <div key={p.id} className={`inline-flex items-center rounded-md border text-11 overflow-hidden ${p.enabled ? 'border-amber/40 bg-amber/10' : 'border-ink-700 bg-ink-900/50'}`}>
                <button
                  type="button"
                  onClick={() => void togglePack(p.id)}
                  className={`px-2 py-1 ${p.enabled ? 'text-amber' : 'text-ink-500 hover:text-ink-200'}`}
                  title={p.enabled ? `已启用「${p.name}」（点击停用）` : `已停用「${p.name}」（点击启用）`}
                >
                  {p.enabled ? '✓ ' : ''}{p.name}（{p.words.length}）
                </button>
                {!p.readonly && (
                  <button
                    type="button"
                    onClick={() => setActivePackId(p.id)}
                    className={`px-1.5 py-1 border-l border-ink-700/60 text-10 ${activePack?.id === p.id ? 'bg-amber/20 text-amber font-medium' : 'text-ink-500 hover:text-ink-200'}`}
                    title={`把新添加/导入的词写入「${p.name}」`}
                  >
                    {activePack?.id === p.id ? '编辑中' : '编辑'}
                  </button>
                )}
              </div>
            ))}
          </div>

          <div className="flex flex-wrap gap-2 mb-3">
            <input
              value={wordInput}
              onChange={e => setWordInput(e.target.value)}
              onKeyDown={e => e.key === 'Enter' && !e.nativeEvent.isComposing && addWord()}
              placeholder={activePack ? `向「${activePack.name}」添加词，支持逗号/换行分隔…` : '请选择可编辑词库…'}
              className="flex-1 min-w-[200px] !py-1.5 text-12"
            />
            <Button onClick={addWord} variant="secondary" size="md" disabled={!activePack}>添加</Button>
            <input
              ref={fileInputRef}
              type="file"
              accept=".txt,.csv,.json,.tsv"
              className="hidden"
              onChange={e => {
                const f = e.target.files?.[0]
                if (f) onFile(f)
                if (fileInputRef.current) fileInputRef.current.value = ''
              }}
            />
            <Button variant="danger" onClick={() => fileInputRef.current?.click()} disabled={!activePack} className="flex items-center gap-1.5 border-danger/25 transition-colors" title="支持 .txt（一行一词）/ .csv / .json 数组 / .tsv">
              <FileDown size={12} /> 导入到当前库
            </Button>
            {activePack && activePack.words.length > 0 && (
              <>
                <Button onClick={exportWords}
                  title="导出当前词库为 .txt" variant="secondary" size="md" className="flex items-center">
                  <Upload size={12} /> 导出
                </Button>
                <Button onClick={clearCustom} variant="secondary" size="md" className="flex items-center">
                  <Trash2 size={12} /> 清空
                </Button>
              </>
            )}
          </div>
          {activePack && activePack.words.length > 0 && (
            <div className="flex flex-wrap gap-1.5 mb-3 max-h-32 overflow-y-auto p-2 bg-ink-900/40 rounded border border-ink-700/50">
              <span className="text-11 text-ink-500 py-1">「{activePack.name}」{activePack.words.length} 词（已启用自定义合计 {customWords.length} 词）：</span>
              {activePack.words.map(w => (
                <span key={w} className="inline-flex items-center gap-1 px-2 py-0.5 bg-danger/10 border border-danger/20 rounded-md text-11 text-danger">
                  {w}
                  <Button variant="bare" onClick={() => removeWord(w)} className="hover:text-danger"><Trash2 size={9} /></Button>
                </span>
              ))}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <Button variant="danger" onClick={() => scanBook()} disabled={scanning} className="flex items-center gap-1.5 border-danger/25 transition-colors disabled:opacity-50">
              <ScanSearch size={13} /> {scanning ? '扫描中…' : '系统扫描全书'}
            </Button>
            {writingReady ? (
              <Button onClick={aiDetect}
                disabled={reviewLoading}
                title="AI 结合上下文判断每个命中词是误报还是真有风险" variant="secondary" size="md" className="flex items-center">
                <Sparkles size={13} /> {reviewLoading ? 'AI 检测中…' : 'AI 检测'}
              </Button>
            ) : (
              <Button disabled
                title={AI_DISABLED_HINT} variant="secondary" size="md" className="flex items-center cursor-not-allowed">
                <Sparkles size={13} /> AI 检测
              </Button>
            )}
          </div>

          {scanResult.length > 0 && (
            <div className="mt-4 space-y-3">
              <div className={`text-12 ${totalWords > 0 ? 'text-danger' : 'text-success'}`}>
                {totalWords > 0
                  ? `系统扫描检出 ${scanResult.length} 章共 ${totalWords} 处命中，发布前建议逐处确认`
                  : '全书干净，未检出敏感词 ✓'}
              </div>
              {scanResult.map(r => (
                <div key={r.title} className="bg-ink-800/60 border border-ink-700 rounded-lg p-3">
                  <div className="text-12 font-semibold text-ink-100 mb-2">{r.title}</div>
                  <div className="space-y-1.5">
                    {r.hits.map(h => (
                      <div key={h.word} className="text-11 text-ink-300 flex items-start gap-2">
                        <span className="px-1.5 py-0.5 bg-danger/15 text-danger rounded shrink-0">{h.word} ×{h.count}</span>
                        <span className="text-ink-500 truncate">{h.context}</span>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}

          {reviewLoading && streamText && (
            <div className="mt-2">
              <div className="text-11 text-ink-500 mb-1">{AI_STREAM_LABEL}</div>
              <pre className="whitespace-pre-wrap text-11 text-ink-300 bg-ink-900/60 border border-ink-700 rounded-lg p-2.5 max-h-48 overflow-auto">{streamText}</pre>
            </div>
          )}
          {reviewErr && (
            <div className="mt-2 flex items-start gap-2 px-3 py-2 rounded-lg bg-danger/10 border border-danger/25 text-12 text-danger">
              <ShieldAlert size={13} className="mt-0.5 shrink-0" /> <span className="whitespace-pre-wrap">{reviewErr}</span>
            </div>
          )}
          {review.length > 0 && (
            <div className="mt-3 space-y-2">
              <div className="text-11 text-ink-500">AI 检测结论（按风险分级，误报可忽略）</div>
              {review.map((r, i) => (
                <div key={i} className="flex items-start gap-2 text-11 bg-ink-800 border border-ink-700 rounded-lg px-3 py-2">
                  <span className={`px-1.5 py-0.5 rounded border shrink-0 whitespace-nowrap text-11 ${riskBadge(r.risk)}`}>{r.risk}</span>
                  <div className="flex-1 min-w-0">
                    <div className="text-ink-200">「{r.word}」{r.suggestion && <span> → 建议「<span className="text-success">{r.suggestion}</span>」</span>}</div>
                    {r.reason && <div className="text-ink-500 mt-0.5">{r.reason}</div>}
                  </div>
                </div>
              ))}
            </div>
          )}
        </Panel>

        {/* ============ AI 一致性深度自查 ============ */}
        <Panel>
          <h2 className="text-13 font-semibold text-ink-100 mb-1 flex items-center gap-2">
            <ScanSearch size={14} className="text-info" /> AI 一致性深度自查
            <HelpPopover title="AI 一致性深度自查怎么用" width="22rem">
              {'把你的世界观 / 角色 / 时间脉络设定交给 AI，对照检查前后矛盾与逻辑硬伤。\n\n· 上方文本框可粘贴一段正文（可选），AI 会同时核对正文与设定；留空则只在设定资料内部互查；\n· 结果按 严重 / 中等 / 提示 分级，并给出冲突依据与涉及位置；\n· 需先接入模型，未接入时按钮禁用；本地能力不受影响。'}
              <AIDataSourceNote feature="consistency-selfcheck" />
            </HelpPopover>
          </h2>
          <p className="text-11 text-ink-500 mb-3">
            对照全项目设定资料，找出人名 / 时间脉络 / 能力 / 关系的前后矛盾（可选粘贴一段正文一并核查）。
          </p>
          <AutoTextarea
            value={auditText}
            onChange={setAuditText}
            placeholder="（可选）粘贴一段正文，让 AI 同时核对正文与设定；留空则只在设定资料内部互查"
            minHeight={64}
            maxHeight={200}
            className="!px-3 !py-2 bg-ink-800 border border-ink-700 rounded-lg text-ink-100 focus:border-amber/40 outline-none placeholder:text-ink-600 w-full mb-3"
          />
          <div className="flex items-center gap-2">
            {writingReady ? (
              <Button variant="info" onClick={aiAudit} disabled={auditLoading} className="transition-colors disabled:opacity-50">
                <Sparkles size={13} /> {auditLoading ? '自查中…' : 'AI 深度自查'}
              </Button>
            ) : (
              <Button disabled
                title={AI_DISABLED_HINT} variant="secondary" size="md" className="flex items-center cursor-not-allowed">
                <Sparkles size={13} /> AI 深度自查
              </Button>
            )}
            {auditLoading && (
              <span className="text-11 text-ink-400 flex items-center gap-1.5">
                <Loader2 size={12} className="animate-spin" /> 正在对照设定…
              </span>
            )}
          </div>
          {auditLoading && streamText && (
            <div className="mt-3">
              <div className="text-11 text-ink-500 mb-1">{AI_STREAM_LABEL}</div>
              <pre className="whitespace-pre-wrap text-11 text-ink-300 bg-ink-900/60 border border-ink-700 rounded-lg p-2.5 max-h-60 overflow-auto">{streamText}</pre>
            </div>
          )}
          {auditErr && (
            <div className="mt-3 flex items-start gap-2 px-3 py-2 rounded-lg bg-danger/10 border border-danger/25 text-12 text-danger">
              <ShieldAlert size={13} className="mt-0.5 shrink-0" /> <span className="whitespace-pre-wrap">{auditErr}</span>
            </div>
          )}
          {auditRun && !auditLoading && !auditStatus && findings.length === 0 && (
            <div className="mt-4 py-3 text-center text-12 text-success">AI 自查完成，未发现明显的前后矛盾 ✓</div>
          )}
          {auditRun && !auditLoading && auditStatus && (
            <div className="mt-3 flex items-start gap-2 px-3 py-2 rounded-lg bg-amber/10 border border-amber/25 text-12 text-amber">
              <ShieldAlert size={13} className="mt-0.5 shrink-0" />
              <span className="whitespace-pre-wrap">
                {`AI 自查未完整完成（${auditStatus === 'partial' ? '部分项未跑完' : auditStatus === 'cancelled' ? '已取消' : auditStatus === 'incomplete' ? '输出不完整' : '执行失败'}），以下结果仅供参考，不代表全书都已检查。`}
                {findings.length > 0 ? `\n已收到 ${findings.length} 处疑似冲突。` : '\n没有可用结果，请重试或换模型。'}
              </span>
            </div>
          )}
          {findings.length > 0 && (
            <div className="mt-4 space-y-2">
              <div className="text-12 text-amber/80">共 {findings.length} 处疑似冲突：</div>
              {findings.map((f, i) => (
                <div key={i} className="bg-ink-800 border border-ink-700 rounded-lg p-3">
                  <div className="flex items-center gap-2 mb-1">
                    <span className={`px-1.5 py-0.5 rounded border text-11 ${levelBadge(f.level)}`}>{f.level}</span>
                    <span className="text-12 font-semibold text-ink-100">{f.title}</span>
                  </div>
                  {f.detail && <div className="text-11 text-ink-400">{f.detail}</div>}
                  {f.where && <div className="text-11 text-ink-500 mt-0.5">涉及：{f.where}</div>}
                </div>
              ))}
            </div>
          )}
        </Panel>

        {/* ============ 数据体检（机械扫描，与 AI 一致性自查互补） ============ */}
        <Panel>
          <h2 className="text-13 font-semibold text-ink-100 mb-1 flex items-center gap-2">
            <Stethoscope size={14} className="text-success" /> 数据体检
            <HelpPopover title="数据体检怎么用" width="23rem">
              {'与上方「AI 一致性深度自查」互补：AI 查「故事通不通」（语义矛盾），本工具查「链接断没断」（数据结构）。\n\n· 纯程序毫秒级扫描，不依赖模型，离线可用；\n· 六类检查：跨表引用悬空（改名/删除后残留）、孤儿项（父级被删）、编号重复、主名称列必填空、酒馆列表残留（酒馆列表项指向的正文已不在，列表里看得见、点开是空的；此类不会自动清理，需要你在那条结果上点「清理」）、同一条记录里内置名称列与自定义名字列都有值（可在结果上点「合并到内置」或「归档字段」处理，不覆盖、不删数据），另含伏笔编号引用悬空；\n· 每条问题精确到行，「跳转 ↗」一键飞到那一行手改；\n· 单条可「忽略」（不再汇报），「清除忽略」一键恢复全部被忽略的冲突；\n· 进入本页自动体检一次，也可点「重新体检」。建议改动过名称/删过条目后跑一遍。'}
            </HelpPopover>
          </h2>
          <p className="text-11 text-ink-500 mb-3">
            对照全项目设定，扫描引用断链 / 编号重复 / 必填空 / 酒馆列表残留（确定性检查，不靠 AI 推理）。
          </p>
          <div className="flex items-center gap-2">
            <Button variant="success" onClick={runHealth} disabled={healthScanning} className="transition-colors disabled:opacity-50">
              <RefreshCw size={13} className={healthScanning ? 'animate-spin' : ''} /> {healthScanning ? '体检中…' : '重新体检'}
            </Button>
            <Button onClick={clearIgnored}
              disabled={ignoredIds.length === 0}
              title={ignoredIds.length === 0 ? '暂无被忽略的冲突' : '清空全部忽略记录，下次体检会重新汇报'} variant="danger" size="md" className="flex items-center">
              <RotateCcw size={12} /> 清除忽略{ignoredIds.length > 0 ? `（${ignoredIds.length}）` : ''}
            </Button>
            {healthScanning && (
              <span className="text-11 text-ink-400 flex items-center gap-1.5">
                <Loader2 size={12} className="animate-spin" /> 正在扫描所有设定表…
              </span>
            )}
          </div>
          {healthRun && !healthScanning && visibleIssues.length === 0 && (
            <div className="mt-4 py-3 text-center text-12 text-success">
              {healthIssues.length === 0 ? '数据健康，未发现引用断链 / 编号重复 / 必填空 / 酒馆列表残留 ✓' : '已忽略全部冲突，数据干净 ✓'}
            </div>
          )}
          {visibleIssues.length > 0 && (
            <div className="mt-4 space-y-2">
              <div className="text-12 text-amber/80">
                检出 {visibleIssues.length} 处需关注{ignoredIds.length > 0 && `（已忽略 ${ignoredIds.length} 处）`}：
              </div>
              {visibleIssues.map(issue => (
                <div key={issue.id} className="bg-ink-800 border border-ink-700 rounded-lg p-3">
                  <div className="flex items-center gap-2 mb-1">
                    <span className={`px-1.5 py-0.5 rounded border text-11 ${sevBadge(issue.severity)}`}>{SEVERITY_LABEL[issue.severity]}</span>
                    <span className="text-12 font-semibold text-ink-100">{issue.title}</span>
                    <div className="ml-auto flex items-center gap-1">
                      {/* 第 5 类（酒馆列表残留）才有这个键：其余几类靠改数据修，这一类靠清索引修。
                          与同排「忽略 / 跳转」同为 bare + 同一套尺寸 class（danger 只换配色），这样才真等高 ——
                          ⚠️ 用 variant="danger" 而不传 size 时，SIZE 的 h-9 / px-4 / text-13 恒覆盖下面这串 class。 */}
                      {ghosts.filter(g => g.issueId === issue.id).map(g => (
                        <Button key={g.group} variant="bare"
                          onClick={() => void cleanGhosts(g)}
                          title={`把这 ${g.count} 条指向已不存在内容的列表项从索引里移除（只动索引，不碰正文）`}
                          className="flex items-center gap-1 px-2 py-0.5 text-11 rounded-md bg-danger/10 text-danger border border-danger/30 hover:bg-danger/20 transition-colors"
                        >
                          <Trash2 size={11} /> 清理 {g.count} 条
                        </Button>
                      ))}
                      {/* 第 6 类（名字字段重复）：内置空 ⇒ 写入内置后归档；两边都有值 ⇒ 只归档不覆盖 */}
                      {nameDuplicates.filter(d => d.issueId === issue.id).map(d => (
                        <Button key={d.dropKey} variant="bare"
                          onClick={() => void mergeNameField(d)}
                          title={d.keepValue
                            ? `内置「${d.keepLabel}」已有值，只归档自定义「${d.dropLabel}」（不删数据、自动备份）`
                            : `把自定义「${d.dropLabel}」的值写入内置「${d.keepLabel}」并归档该字段（自动备份）`}
                          className="flex items-center gap-1 px-2 py-0.5 text-11 rounded-md bg-amber/10 text-amber border border-amber/30 hover:bg-amber/20 transition-colors"
                        >
                          {d.keepValue ? '归档字段' : '合并到内置'}
                        </Button>
                      ))}
                      <Button variant="bare"
                        onClick={() => ignoreIssue(issue.id)}
                        className="flex items-center gap-1 px-2 py-0.5 text-11 rounded-md bg-ink-700 text-ink-300 border border-ink-600 hover:text-ink-100 transition-colors"
                        title="忽略此条冲突（之后不再汇报）"
                      >
                        <EyeOff size={11} /> 忽略
                      </Button>
                      <Button variant="bare"
                        onClick={() => jumpToRow(issue.location)}
                        disabled={issue.location?.kind !== 'row'}
                        className="flex items-center gap-1 px-2 py-0.5 text-11 rounded-md bg-ink-700 text-ink-200 border border-ink-600 hover:bg-ink-600 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                        title="跳到该设定行"
                      >
                        跳转 ↗
                      </Button>
                    </div>
                  </div>
                  {issue.detail && <div className="text-11 text-ink-400 leading-relaxed">{issue.detail}</div>}
                </div>
              ))}
            </div>
          )}
        </Panel>

        {/* ============ 投稿前自检（B2 · 2.4.1）：行文分布与节奏，纯本地统计 ============
            独立组件而非继续在本文件堆 —— 本文件已 500+ 行、是既定的「巨型组件收尾」对象。 */}
        <ManuscriptCheckPanel />

        {/* ============ 4.1.4 · M3：角色对白声纹对比（纯本地分布统计，懒加载） ============ */}
        <DialogueVoiceprintPanel />

        {/* ============ 分平台投稿预检（C4 · 2.4.2）：按平台档位看命中与分章事实 ============
            与上面的「本章体检」分工：那个是单章确定性检查，这个按**平台**分档看全书。 */}
        <PlatformCheckPanel />

        {/* ============ 本章体检（C3 · 2.4.2）：单章串五个确定性引擎，全部本地 ============
            与上面「投稿前自检」分工：那个看全书分布，这个看单章确定性检查；与「节奏与章末钩子」分工：那个需 AI，这个纯本地。 */}
        <ChapterCheckPanel />

        {/* ============ 全书优化工单（P4 · 2.8.0）：全书诊断 → 勾选 → 逐章改写 → 前后对照 ============
            与「本章体检」分工：那个只读单章、只报告；这个汇总全书并且**能直接改**（复用整章改写链）。
            与「投稿前自检」分工：那个给分布事实，这个给可执行待办。 */}
        <OptimizeTicketPanel />

        {/* ============ 全书结构配比（A2 · 2.5.0）：模板理想节拍占比 vs 实际字数占比 ============
            纯本地、零 AI。与下面的「节奏与章末钩子」分工：这个看全书卷章结构，那个看单章内部节奏。 */}
        <StructurePacePanel />

        {/* ============ 节奏与章末钩子（B5 · 2.4.1）：单章 AI 审读 + 本地定位段位 ============
            与上面的「投稿前自检」分工：那个看全书分布（纯本地），这个看单章节奏（需 AI）。 */}
        <PaceAnalysisPanel />
        {reportOpen && <SubmissionReportDialog onClose={() => setReportOpen(false)} />}

        {/* ============ 读者视角审问（C5 · 2.4.2）：让 AI 扮成一个具体读者读这一章 ============
            与上面「节奏与章末钩子」分工：那个是结构视角（爆点位置 / 章末钩子，客观），
            这个是**读者视角**（走神 / 看不懂 / 想知道，主观）；两者都要 AI，但问的是不同的事。 */}
        <ReaderProbePanel />
      </div>
      {/* 3.7.3 · WCP：长窗口连续性找茬。待检正文取上方「AI 一致性深度自查」的输入框；
          只列事实矛盾与引文，不评分 / 不排名 / 不评级。 */}
      <WcpExportModal
        open={wcpOpen}
        onClose={() => setWcpOpen(false)}
        scene="continuity-audit"
        draft={auditText}
        onOpenImport={() => setWcpImportOpen(true)}
      />
      <WcpImportModal
        open={wcpImportOpen}
        onClose={() => setWcpImportOpen(false)}
        scene="continuity-audit"
        content={auditText}
      />
    </div>
  )
}
