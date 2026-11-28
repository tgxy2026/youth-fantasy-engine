import { foldVh } from '@/lib/settings/theme'
import { writerBudgetFor } from '@/lib/ai/aiWriterBudget'
import { useEffect, useState, useMemo, useRef } from 'react'
import * as db from '@/lib/db'
import { countWords } from '@/lib/editor/textStats'
import type { Chapter, Volume } from '@/lib/types'
import type { OwnedOperation } from '@/lib/storage/ownedOperation'
import { scanText, replaceHits } from '@/lib/editor/sensitiveWords'
import { replaceableCount, replaceAllInContent, replaceTargets, searchChapters, type SearchHit } from '@/lib/editor/searchReplace'
import { diffLines, diffStats } from '@/lib/editor/textDiff'
import { ShieldAlert, History, Trash2, Search, Lock, Eye, EyeOff, Sparkles, AlertCircle, Loader2 } from 'lucide-react'
import { acpGateMessage, acpGatedText } from '@/lib/agentHost/acpGate'
import { useWritingReady } from '@/lib/agentHost/useWritingReady'
import { AI_DISABLED_HINT } from '@/lib/ai/aiScope'
import { aiProofreadText, aiProofreadLogic, isReplaceable, type ProofreadIssue, type ProofreadResult } from '@/lib/ai/aiTasks'
import { applyProofReplacement, reanchorIssues, APPLY_FAILURE_TEXT } from '@/lib/editor/proofApply'
import { useTaskRunner, taskChapter, type ChOwned, type ChProgress } from '@/lib/ai/aiTaskCenter'
import { buildProjectContext } from '@/lib/ai/aiContext'
import { confirmDialog, showToast } from '@/components/dialogs/dialogs'
import { saveFailureMessage } from '@/lib/app/saveFailureHint'
import { CopyProofText, proofIssueKey } from '@/components/editor/CopyProofText'
import { locateFailureText, locateProofIssue } from '@/lib/editor/proofLocate'
import type { ProofLocateTarget } from '@/components/editor/proofLocateChannel'
import { Modal as BaseModal } from '@/components/dialogs/Modal'
import { createNamedChapterSnapshot } from '@/components/editor/createNamedSnapshot'

// ============ 通用外壳（转发到统一 Modal，保留原 API：title / icon / onClose / children / wide）============
export function ToolModal({ title, icon, onClose, children, wide, help }: {
  title: string; icon: React.ReactNode; onClose: () => void; children: React.ReactNode; wide?: boolean
  /** C-9 · 2.6.0：问号提示——传了就渲染在标题行紧跟功能名（红线：问号必须紧跟功能名，不得被 flex-1 描述挤到行尾） */
  help?: React.ReactNode
}) {
  return (
    <BaseModal open onClose={onClose} icon={icon} width={wide ? 768 : 560} title={title}
      titleSlot={help ? (
        <span className="flex items-center gap-1.5 min-w-0">
          <h3 className="text-14 font-semibold text-ink-50 truncate">{title}</h3>
          {help}
        </span>
      ) : undefined}
    >
      {children}
    </BaseModal>
  )
}

// ============ 敏感词检测（当前章） ============
export function SensitiveCheck({ content, onApply, onClose }: {
  content: string; onApply: (next: string) => void; onClose: () => void
}) {
  const [customWords, setCustomWords] = useState<string[]>([])
  const [checked, setChecked] = useState(false)
  useEffect(() => {
    db.getSetting<string[]>('customSensitiveWords', []).then(setCustomWords).then(() => setChecked(true))
  }, [])
  const hits = useMemo(() => (checked ? scanText(content, customWords) : []), [content, customWords, checked])
  const [replaced, setReplaced] = useState(false)

  return (
    <ToolModal title="敏感词检测（本章）" icon={<ShieldAlert size={16} />} onClose={onClose}>
      {!checked ? <div className="text-12 text-ink-400">检测中…</div> : hits.length === 0 ? (
        <div className="py-8 text-center text-13 text-success">本章未检出敏感词 ✓（词库可在「检查工具」页扩充）</div>
      ) : (
        <>
          <div className="text-12 text-danger mb-3">
            检出 {hits.length} 个敏感词、共 {hits.reduce((s, h) => s + h.count, 0)} 处：
          </div>
          <div className="space-y-2 mb-4">
            {hits.map(h => (
              <div key={h.word} className="flex items-start gap-2 text-12 bg-ink-800 border border-ink-700 rounded-lg px-3 py-2">
                <span className="px-1.5 py-0.5 bg-danger/15 text-danger rounded shrink-0">{h.word} ×{h.count}</span>
                <span className="text-ink-400 flex-1">{h.context}</span>
              </div>
            ))}
          </div>
          <div className="flex gap-2 justify-end">
            <Button variant="primary" onClick={() => { onApply(replaceHits(content, hits)); setReplaced(true); onClose() }} className="transition-colors">
              一键替换为 ■■（{replaced ? '已' : '未'}替换）
            </Button>
          </div>
        </>
      )}
    </ToolModal>
  )
}

// ============ 校对（本章）：本地错别字词库 + AI 深度校对 ============
import { scanTypos, replaceTypos } from '@/lib/editor/typoWords'
import HelpPopover from '@/components/common/HelpPopover'
import AIDataSourceNote from '@/components/ai/AIDataSourceNote'
import { Button } from '@/components/common/Button'
import { Z } from '@/lib/app/zLayer'
import NumberField from '@/components/common/NumberField'

/** 各类型对应的色标签 */
const PTF_BADGE: Record<string, string> = {
  错别字: 'bg-amber/15 text-amber border-amber/30',
  语病: 'bg-info/15 text-info border-info/30',
  逻辑: 'bg-danger/15 text-danger border-danger/30',
  设定矛盾: 'bg-purple-500/15 text-purple-300 border-purple-500/30',
  标点: 'bg-ink-700 text-ink-300 border-ink-600',
}
const badgeOf = (t: string) => PTF_BADGE[t] ?? 'bg-ink-700 text-ink-300 border-ink-600'

/**
 * 校对的两块（2026-09-20 拆分，老大要求）：文字层 / 逻辑层。
 * 拆开的实际收益：文字层**不读设定资料** —— 每块少注入几千字，出结果明显更快；
 * 逻辑层才读设定（判前后矛盾、设定冲突必须有依据）。
 */
type ProofScope = 'text' | 'logic'
const SCOPE_ORDER: ProofScope[] = ['text', 'logic']
const SCOPE_META: Record<ProofScope, { label: string; running: string; title: string }> = {
  text: {
    label: '查错别字与语病',
    running: '文字校对中',
    title: '错别字 / 语病 / 标点 —— 逐字逐句读本章正文，不读设定资料（更快）',
  },
  logic: {
    label: '查逻辑与设定矛盾',
    running: '逻辑审校中',
    title: '逻辑矛盾 / 时间空间错乱 / 与设定资料冲突 —— 会读项目设定资料',
  },
}
interface ScopeState {
  issues: ProofreadIssue[]
  loading: boolean
  done: boolean
  /** 被作者主动停止（保留已查出的部分结果，不当失败） */
  cancelled: boolean
  progress: { done: number; total: number }
  skipped: number
  scanned: number
  error: string
  /**
   * 🔴 3.2.2（审计 A2）：有块没校对成功 / 一共多少块。
   * 没有这两个数就会出现「全部 401 ⇒ 界面说未发现问题」这种假通过。
   */
  failedChunks: number
  totalChunks: number
  /** 3.2.3 · R1：模型返回解析不了的段数（有值就不能说"未发现问题"） */
  unparsedChunks: number
  /** 3.2.3 · R1：条目级协议问题样例 */
  protocolIssues: string[]
  /** 3.2.3 · R1：引文定位不到被忽略的条数 */
  unlocated: number
}
/** 任务中心的进度载荷（`ProofreadOptions.onProgress(done,total)` + 章节归属戳） */
type ProofProgress = ChProgress & { done: number; total: number }
const blankScope = (): ScopeState => ({
  issues: [], loading: false, done: false, cancelled: false,
  progress: { done: 0, total: 0 }, skipped: 0, scanned: 0, error: '',
  failedChunks: 0, totalChunks: 0, unparsedChunks: 0, protocolIssues: [], unlocated: 0,
})

export function ProofreadCheck({ content, chapterId, onApply, onClose, onLocate, locateReturn }: {
  content: string; chapterId?: string; onApply: (next: string) => void; onClose: () => void
  /**
   * 3.3.1 · P7「定位原文」：把命中区间交给正文。
   * 本组件**不自己**滚正文 —— 弹窗盖着正文，必须先由父级收起弹窗再定位，
   * 否则焦点和滚动都作用在被遮住的元素上（见 `useEditorOpenOffset` 的 dialog 守卫）。
   */
  onLocate?: (target: ProofLocateTarget) => void
  /** 从正文「返回校对结果」时滚到这一条并短暂高亮；`nonce` 让同一条能被再次触发 */
  locateReturn?: { issueKey: number; nonce: number } | null
}) {
  // 3.5.6：校对支持 ACP（proofread 需显式注入发送器，不经注册表）
  const { ready: writingReady, viaAcp, agentName, generation } = useWritingReady()
  /** 章节归属键 —— 任务中心按 (ownerTab,kind) 取最近一条，结果必须盖章节戳（见 aiTaskCenter「章节归属」） */
  const ch = chapterId ?? ''

  // 本地错别字词库（始终可用，无需模型）
  const [checked, setChecked] = useState(false)
  const [typoHits, setTypoHits] = useState<ReturnType<typeof scanTypos>>([])
  useEffect(() => { setTypoHits(scanTypos(content)); setChecked(true) }, [content])

  // AI 校对结果 —— **文字层与逻辑层各存一份**：两块可以分别跑、分别看，
  // 一块的进度与报错不影响另一块（原先一个 aiLoading 盖住全部，跑一块就得等另一块也让路）。
  const [text, setText] = useState(content)
  const [scopes, setScopes] = useState<Record<ProofScope, ScopeState>>({
    text: blankScope(), logic: blankScope(),
  })
  /** 3.3.1 · P7：从正文返回时，把列表滚回刚才那条并短暂描边 —— 结果多时不用自己找 */
  const [locateHighlight, setLocateHighlight] = useState<number | null>(null)
  const locateRows = useRef(new Map<number, HTMLDivElement>())
  const returnKey = locateReturn?.issueKey ?? null
  const returnNonce = locateReturn?.nonce ?? 0
  useEffect(() => {
    if (returnKey == null) return
    const node = locateRows.current.get(returnKey)
    if (!node) { setLocateHighlight(null); return }
    node.scrollIntoView({ block: 'center' })
    setLocateHighlight(returnKey)
    const timer = setTimeout(() => setLocateHighlight(current => (current === returnKey ? null : current)), 2400)
    return () => clearTimeout(timer)
  }, [returnKey, returnNonce])

  /**
   * 🔴🔴 2026-10-01 六维审计（清单 #009 的**漏网 B 类**）：两块校对原先把结果存在本组件
   *     `useState` 里，且**没有卸载保护** —— 点完「查错别字与语病」切去别的页签（NovelEditor
   *     被条件渲染卸载）时，请求照旧在后台跑完（**照烧额度**），结果却写进已卸载组件的
   *     `setState`（no-op）⇒ 白烧一次，结果蒸发。正是 #009 要根治的那一类。
   *     现改走 `useTaskRunner`：任务在 store 里跑，切页签不中止、结果切回来（或重开弹窗）还在。
   *     ⚠️ `text`（本地可编辑副本）与本地错别字词库仍是组件自己的 state，不受影响。
   */
  const textT = useTaskRunner<ChOwned<ProofreadResult>, ProofProgress>({
    ownerTab: 'editor', kind: 'proofread-text', title: 'AI 校对 · 文字层',
  })
  const logicT = useTaskRunner<ChOwned<ProofreadResult>, ProofProgress>({
    ownerTab: 'editor', kind: 'proofread-logic', title: 'AI 校对 · 逻辑层',
  })
  const runnerOf = (scope: ProofScope) => (scope === 'text' ? textT : logicT)

  /** 任务状态 → `scopes`（只在「该块任务引用或章节变化」时重写那一块，避免互相覆盖） */
  const lastScopeTask = useRef<Record<ProofScope, { task: unknown; ch: string }>>({
    text: { task: null, ch: '' }, logic: { task: null, ch: '' },
  })
  const textTask = textT.task
  const logicTask = logicT.task
  useEffect(() => {
    const patches: Partial<Record<ProofScope, ScopeState>> = {}
    for (const scope of SCOPE_ORDER) {
      const task = scope === 'text' ? textTask : logicTask
      const sig = lastScopeTask.current[scope]
      if (sig.task === task && sig.ch === ch) continue
      lastScopeTask.current[scope] = { task, ch }
      // 🔴 归属键：不是本章的任务 ⇒ 本块当作没跑过（换章后不显示上一章的结果 / 进度）
      if (!task || taskChapter(task) !== ch) { patches[scope] = blankScope(); continue }
      if (task.status === 'running') {
        patches[scope] = { ...blankScope(), loading: true, progress: (task.progress as ProofProgress | null) ?? { ch, done: 0, total: 0 } }
      } else if (task.status === 'done') {
        const r = task.result?.v
        patches[scope] = {
          ...blankScope(), done: true,
          issues: r?.issues ?? [], scanned: r?.scanned ?? 0, skipped: r?.skipped ?? 0,
          // 老任务结果（升级前跑完的）没有这两个字段 ⇒ 按"未记录"处理，不冒充完整
          failedChunks: r?.failedChunks ?? 0, totalChunks: r?.totalChunks ?? 0,
          unparsedChunks: r?.unparsedChunks ?? 0, protocolIssues: r?.protocolIssues ?? [],
          unlocated: r?.unlocated ?? 0,
        }
      } else if (task.status === 'failed') {
        patches[scope] = { ...blankScope(), done: true, error: task.error }
      } else {
        // 作者主动停止：保留已查出的部分结果，不当作失败
        patches[scope] = { ...blankScope(), done: true, cancelled: true }
      }
    }
    if (Object.keys(patches).length) setScopes(prev => ({ ...prev, ...patches }))
  }, [textTask, logicTask, ch])

  const runScope = (scope: ProofScope) => {
    const tk = runnerOf(scope)
    if (!writingReady || tk.running) return
    // 校对的目标文本在发起时**快照**进闭包（任务跑在 store 里，期间组件可能已卸载）
    const target = text
    tk.run(async job => {
      job.progress({ ch, done: 0, total: 0 }) // 🔴 章节戳第一行盖（失败/中止时没有 result 可查）
      // 🔴 逻辑层才读设定资料；文字层刻意不读 —— 省掉每块几千字的注入，出结果更快，
      //    也避免模型"拿设定去猜人名是不是写错"这类误报（见 aiTasks/proofread.ts 的文字层提示词）。
      let ctxText = ''
      if (scope === 'logic') {
        try { ctxText = (await buildProjectContext({ budget: await writerBudgetFor('proofread') })).text } catch { /* 拿不到设定资料就少带一段，不阻断 */ }
      }
      const run = scope === 'text' ? aiProofreadText : aiProofreadLogic
      // 3.5.6：ACP 就绪时由 Agent 校对。校对按块发送，整次任务只确认一次；取消沿用任务中心信号。
      const acpText = viaAcp && agentName && generation
        ? acpGatedText({
            task: 'proofread',
            generation,
            title: '发送本章正文至 ACP Agent',
            message: acpGateMessage(agentName, scope === 'logic' ? '本章正文与设定资料' : '本章正文', '逐块校对'),
            agentName,
            ask: confirmDialog,
            askOnce: true,
            signal: job.signal,
          })
        : undefined
      const res = await run(target, {
        context: ctxText, signal: job.signal,
        ...(acpText ? { acpText } : {}),
        onProgress: (d, t) => job.progress({ ch, done: d, total: t }), // ⚠️ 带 ch，别把章节戳冲掉
      })
      /**
       * 🔴 3.2.2（审计 A2 · P1）：**一块都没成 = 这次任务其实失败了**。
       * 原先这种情况仍以 done 收尾 ⇒ 任务中心弹「已完成」、面板亮绿色「未发现问题 ✓」，
       * 401 被彻底吞掉。现在把它降级成 failed，让通知与红字都如实说话。
       * （部分失败不走这里：那有实际结果，交给面板上的"部分已校对"说明。）
       */
      if (res.totalChunks > 0 && res.failedChunks >= res.totalChunks) {
        throw new Error('全部分段都没能校对成功（模型未配置、密钥失效或网络中断）')
      }
      return { ch, v: res }
    }, ({ status, error }) => (status === 'failed'
      // 失败要说出来 —— 作者此刻可能已经切走了，面板上的红字他看不见
      ? { text: 'AI 校对失败：' + (error || '未知原因'), kind: 'error' }
      : null))
  }

  const stopScope = (scope: ProofScope) => runnerOf(scope).stop()

  /** 替换单条 AI 校对结果（3.2.3 · R1 重写）。
   *
   * 三条硬规则（旧实现全都缺）：
   *   ① **只有「替换类」能改进正文** —— 「建议类」`fix` 里可能是一句"解释人物改变决定的原因"，
   *      旧代码直接拼进正文，等于把建议写成小说；
   *   ② 定位只认「模型标注的 at」或「全文唯一命中」。旧实现在 at 失效时无条件
   *      `indexOf` 回退 ⇒ 同一句出现多次必定改错位置；
   *   ③ 正文或其它替换已经动过这段 ⇒ 标记失效、禁止再改（`stale`），不拿旧下标改新正文。
   * 替换后**两块**一起重锚定：之后整体平移，相交的标记失效。 */
  const [applyError, setApplyError] = useState('')
  const replaceIssue = (scope: ProofScope, iss: ProofreadIssue) => {
    const out = applyProofReplacement(text, iss)
    if (!out.ok) { setApplyError(APPLY_FAILURE_TEXT[out.reason]); return }
    setApplyError('')
    const next = out.next
    const removed = iss.quote.length
    const inserted = removed + out.delta
    setText(next); onApply(next)
    setScopes(prev => {
      const updated = { ...prev }
      for (const k of SCOPE_ORDER) {
        const anchor = reanchorIssues(
          prev[k].issues,
          { from: out.index, removed, inserted, next },
          // 刚应用的那一条从它所属的块里移除（另一块里若有同一条也不该再点）
          k === scope ? iss : undefined,
        )
        updated[k] = { ...prev[k], issues: anchor.issues }
      }
      return updated
    })
  }

  const replaceTypoAll = () => {
    const next = replaceTypos(text, typoHits)
    setText(next); onApply(next)
    setTypoHits([])
  }

  const typoTotal = typoHits.reduce((s, h) => s + h.count, 0)

  return (
    <ToolModal title="校对（本章）" icon={<span className="text-amber">校</span>} onClose={onClose} wide
      help={
        <HelpPopover title="校对怎么用" width="22rem">
          {'· 「本地错别字」：内置常见错别字词典（如「帐号→账号」），无需模型，随时可用，可一键替换。\n· 「查错别字与语病」：接入模型或桌面 ACP 后逐字逐句读本章正文，找错别字、语病、标点问题；不读设定资料，所以更快。\n· 「查逻辑与设定矛盾」：读项目设定资料，判前后矛盾、时间与空间错乱、与既有设定冲突。\n· 两块互相独立：可以只跑一块、分别看结果；点「替换此条」会直接改正文，另一块的定位会自动跟着位移。\n· 结果分两类：只有「替换类」（模型给了确切改写文本）才有替换按钮；「建议类」只展示与复制，绝不会写进正文。\n· 未接入模型也没有 ACP 连接时两块按钮都禁用，但本地错别字检测与本章所有手动功能不受影响。'}
          <AIDataSourceNote feature="proofread" />
          <AIDataSourceNote feature="proofread-logic" />
        </HelpPopover>
      }
    >
      <div className="mb-3">
        <span className="text-11 text-ink-500">
          错别字由内置词库本地直接查（无需模型）；AI 校验拆成两块 —— 文字层（错别字 / 语病 / 标点）不读设定资料、出结果更快，逻辑层（逻辑 / 设定矛盾）才读设定资料。
        </span>
      </div>

      {/* 本地错别字结果 */}
      <div className="mb-4">
        <div className="text-12 font-semibold text-ink-100 mb-2 flex items-center gap-2">
          本地错别字词库
          <span className="text-10 font-normal text-ink-500">（无需模型）</span>
        </div>
        {!checked ? <div className="text-12 text-ink-400">检测中…</div> : typoHits.length === 0 ? (
          <div className="py-3 text-center text-12 text-success">本章未检出常见错别字 ✓</div>
        ) : (
          <>
            <div className="text-12 text-amber/80 mb-2">检出 {typoHits.length} 类、共 {typoTotal} 处：</div>
            <div className="space-y-2 mb-3">
              {typoHits.map(h => (
                <div key={h.word} className="flex items-start gap-2 text-12 bg-ink-800 border border-ink-700 rounded-lg px-3 py-2">
                  <span className="px-1.5 py-0.5 bg-amber/15 text-amber rounded shrink-0 whitespace-nowrap">「{h.word}」→「{h.suggest}」 ×{h.count}</span>
                  <span className="text-ink-400 flex-1">{h.context}</span>
                </div>
              ))}
            </div>
            <div className="flex gap-2 justify-end">
              <Button onClick={replaceTypoAll} variant="primary" size="md">
                一键替换错别字（{typoTotal} 处）
              </Button>
            </div>
          </>
        )}
      </div>

      {/* AI 深度校对 */}
      <div className="border-t border-ink-700 pt-4">
        <div className="text-12 font-semibold text-ink-100 mb-2 flex items-center gap-2">
          AI 校对
          <span className="text-10 font-normal text-ink-500">（需模型 · 两块可分别跑）</span>
        </div>

        <div className="flex items-center gap-2 mb-3">
          {SCOPE_ORDER.map(scope => {
            const st = scopes[scope]
            const meta = SCOPE_META[scope]
            if (!writingReady) {
              return (
                <Button key={scope} disabled title={AI_DISABLED_HINT}
                  variant="secondary" size="md" className="flex items-center cursor-not-allowed">
                  <Sparkles size={13} /> {meta.label}
                </Button>
              )
            }
            if (st.loading) {
              return (
                <Button key={scope} onClick={() => stopScope(scope)} variant="danger" size="md"
                  className="flex items-center text-12" title={`点击停止「${meta.label}」（已查出的部分会保留）`}>
                  {/* 3.5.6 问题 01：按钮只表达**动作**，状态与进度挪到下方详情行。
                      旧实现把「停止」与状态词 meta.running 拼在一起，运行时渲染成「停止文字校对中（0/0）」。 */}
                  <AlertCircle size={13} /> 停止校对
                </Button>
              )
            }
            return (
              <Button key={scope} onClick={() => void runScope(scope)} variant="primary" size="md"
                className="flex items-center text-12" title={meta.title}>
                <Sparkles size={13} /> {st.done ? `重新${meta.label}` : meta.label}
              </Button>
            )
          })}
          {!writingReady && (
            <span className="text-11 text-ink-500">未接入模型、也没有可用的 ACP 连接 —— 两块校对都不可用。</span>
          )}
        </div>

        {SCOPE_ORDER.map(scope => {
          const st = scopes[scope]
          const meta = SCOPE_META[scope]
          // 没跑过的块整段不出现 —— 界面上只留"我点过的那块"，没有空壳标题
          if (!st.loading && !st.done) return null
          return (
            <div key={scope} className="mb-3 last:mb-0">
              <div className="text-11 mb-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                <span className="text-ink-300">{meta.label}</span>
                {st.loading && (
                  <span className="text-ink-500 flex items-center gap-1">
                    <Loader2 size={11} className="animate-spin" /> {meta.running}
                    <span className="text-ink-600">·</span>
                    {/* 总数要等正文切分完才知道：此时说「正在切分正文…」，绝不显示 0/0（问题 01） */}
                    <span>{st.progress.total > 0 ? `已完成 ${st.progress.done}/${st.progress.total} 段` : '正在切分正文…'}</span>
                  </span>
                )}
                {st.done && !st.error && (
                  <span className="text-ink-500">
                    共 {st.issues.length} 处 · 已校对 {st.scanned} 字
                    {st.skipped > 0 ? `（余 ${st.skipped} 字超出上限未校，可分段或精简后重校）` : ''}
                  </span>
                )}
              </div>

              {st.error && (
                <div data-proofread-failure="error" className="flex items-start gap-2 px-3 py-2 rounded-lg bg-danger/10 border border-danger/25 text-11 text-danger mb-2">
                  <AlertCircle size={12} className="mt-0.5 shrink-0" /> <span className="whitespace-pre-wrap">{st.error}</span>
                </div>
              )}
              {/**
                * 🔴 3.2.2（审计 A2 · P1）：**失败不许装成通过**。
                * 以前不论跑没跑成，只要 issues 为空就亮绿色「未发现问题 ✓」——
                * 端点 401 全挂时也这么说（审计实测）。现在先判覆盖情况：
                *   全部失败 ⇒ 明说"本次未完成校对"；部分失败 ⇒ 说清查了几块；
                *   只有「确实校过、没有失败、没有取消」才允许出现"未发现"。
                */}
              {st.done && !st.error && st.failedChunks > 0 && (
                <div data-proofread-failure="unchecked" className="px-3 py-2 rounded-lg bg-danger/10 border border-danger/25 text-11 text-danger">
                  {st.failedChunks >= st.totalChunks
                    ? '本次未完成校对：所有分段都没能拿到结果（可能是模型未配置、密钥失效或网络中断）。下面的"0 处"不代表没有问题。'
                    : `部分已校对：${st.totalChunks - st.failedChunks}/${st.totalChunks} 段完成，其余 ${st.failedChunks} 段失败未检查。未覆盖的部分不能当作"没有问题"。`}
                </div>
              )}
              {st.done && st.cancelled && (
                <div className="px-3 py-2 rounded-lg bg-ink-800/60 border border-ink-700 text-11 text-ink-400">
                  已停止（保留已查出的 {st.issues.length} 处）
                </div>
              )}
              {/* 3.2.3 · R1：模型返回读不懂 ≠ 没有问题；定位不到的条目也要说清数量 */}
              {st.done && !st.error && !st.cancelled && (st.unparsedChunks > 0 || st.protocolIssues.length > 0 || st.unlocated > 0) && (
                <div data-proofread-unparsed="" className="px-3 py-2 rounded-lg bg-amber/10 border border-amber/25 text-11 text-amber mb-2">
                  {st.unparsedChunks > 0 && <div>有 {st.unparsedChunks} 段返回无法解析（不是"没有问题"，是这段的内容没读懂），建议重跑。</div>}
                  {st.protocolIssues.length > 0 && <div>有 {st.protocolIssues.length} 条结果格式不合法已忽略：{st.protocolIssues.join('；')}</div>}
                  {st.unlocated > 0 && <div>有 {st.unlocated} 条引文在正文里定位不到，已忽略（原文可能已改动）。</div>}
                </div>
              )}
              {applyError && (
                <div className="flex items-start gap-2 px-3 py-2 rounded-lg bg-danger/10 border border-danger/25 text-11 text-danger mb-2">
                  <AlertCircle size={12} className="mt-0.5 shrink-0" /> <span className="whitespace-pre-wrap">{applyError}</span>
                </div>
              )}
              {st.done && !st.error && !st.cancelled && st.failedChunks === 0 && st.scanned > 0 && st.unparsedChunks === 0 && st.protocolIssues.length === 0 && st.issues.length === 0 && (
                <div className="py-2 text-12 text-success">
                  {scope === 'text' ? '未发现错别字 / 语病 / 标点问题 ✓' : '未发现逻辑矛盾或设定冲突 ✓'}
                </div>
              )}
              {st.done && !st.error && !st.cancelled && st.failedChunks === 0 && st.scanned === 0 && (
                <div className="py-2 text-12 text-ink-400">没有可校对的正文（内容为空或太短）。</div>
              )}
              {st.issues.length > 0 && (
                <div className="space-y-2">
                  {st.issues.map((iss, issueIndex) => {
                    // 🔴 3.2.3 · R1：建议类与替换类分开渲染 —— 建议类不出现「替换此条」，
                    //    避免作者一点就把一句修改建议写进正文。
                    const repl = isReplaceable(iss)
                    const key = proofIssueKey(iss)
                    /** 3.3.1 · P7：定位对建议类同样开放（建议不能替换，但作者可以自己走过去改） */
                    const located = locateProofIssue(text, iss)
                    const canLocate = located.ok && !!ch && !!onLocate
                    const locateHint = located.ok
                      ? (ch ? '把正文滚到这处并选中，不修改正文' : '当前没有可定位的章节')
                      : locateFailureText(located.reason)
                    return (
                      <div key={key}
                        ref={node => { if (node) locateRows.current.set(key, node); else locateRows.current.delete(key) }}
                        data-proof-issue={key}
                        className={`flex items-start gap-2 text-12 bg-ink-800 border rounded-lg px-3 py-2 transition-colors ${
                          locateHighlight === key ? 'border-amber/70 ring-1 ring-amber/40' : 'border-ink-700'}`}
                      >
                        <span className={`px-1.5 py-0.5 rounded border shrink-0 whitespace-nowrap text-10 ${badgeOf(iss.type)}`}>{iss.type}</span>
                        <div className="flex-1 min-w-0">
                          <div className="text-ink-200">
                            「<span className="text-amber/90">{iss.quote}</span>」
                            {repl
                              ? <>→「<span className="text-success">{iss.fix}</span>」</>
                              : <span className="text-ink-400"> 建议：<span className="text-ink-200">{iss.suggestion || '（无具体建议）'}</span></span>}
                          </div>
                          {iss.why && <div className="text-ink-500 mt-0.5">{iss.why}</div>}
                          {iss.stale && (
                            <div className="text-amber/80 mt-0.5">正文已改动，这条的位置失效了 —— 请重新校对后再处理。</div>
                          )}
                          {!located.ok && !iss.stale && (
                            <div className="text-amber/80 mt-0.5">{locateHint}</div>
                          )}
                        </div>
                        <div className="flex shrink-0 flex-wrap gap-1">
                          <Button variant="bare"
                            disabled={!canLocate}
                            title={locateHint}
                            onClick={() => {
                              // 只读定位：不改正文、不触发保存，只把位置交给父级（父级先收起本弹窗）
                              if (!located.ok || !ch || !onLocate) return
                              onLocate({
                                chapterId: ch, source: 'tool', scope,
                                index: issueIndex + 1, total: st.issues.length,
                                start: located.start, end: located.end,
                                quote: iss.quote, issueKey: key,
                              })
                            }}
                            className="shrink-0 px-2 py-1 bg-ink-700 text-ink-200 border border-ink-600 rounded text-11 hover:bg-ink-600 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                          >
                            定位原文
                          </Button>
                        {repl && !iss.stale && (
                          <Button variant="bare"
                            onClick={() => replaceIssue(scope, iss)}
                            className="shrink-0 px-2 py-1 bg-ink-700 text-ink-200 border border-ink-600 rounded text-11 hover:bg-ink-600 transition-colors"
                            title="在正文中替换这一处"
                          >
                            替换此条
                          </Button>
                        )}
                          <CopyProofText text={repl ? iss.fix : iss.suggestion} replacement={repl} />
                        </div>
                      </div>
                    )
                  })}
                </div>
              )}
            </div>
          )
        })}
      </div>
    </ToolModal>
  )
}

// ============ 时光机：版本历史 ============
/** 快照来源标签（2.4.0 · A3）：让作者一眼看出哪几版是 AI 动笔前留的旧稿 */
const SNAP_SOURCE_LABEL: Record<db.SnapshotSource, string> = {
  'auto': '自动留档',
  'ai-rewrite': 'AI 改写前',
  'ai-continue': 'AI 续写前',
  'ai-generate': 'AI 生成前',
  'manual-restore': '回滚前留档',
  'manual-named': '命名快照',
}

export function VersionHistory({ projectId, chapterId, current, onRestore, onClose }: {
  projectId: string
  chapterId: string
  /** 当前正文 —— 「与当前稿对比」用它做新版 */
  current: string
  /** 3.4.0 · C：恢复必须 await 真实结果（留档 + 落库都成功才算恢复） */
  onRestore: (snapshotId: string, content: string) => Promise<{ ok: boolean; message: string }>
  onClose: () => void
}) {
  const [snaps, setSnaps] = useState<db.Snapshot[]>([])
  const [snapshotsLoading, setSnapshotsLoading] = useState(true)
  const [snapshotsReadFailed, setSnapshotsReadFailed] = useState(false)
  const [preview, setPreview] = useState<db.Snapshot | null>(null)
  const [tab, setTab] = useState<'content' | 'diff'>('content')
  /** 恢复中 / 恢复失败原因 —— 失败时**不关弹窗**，让作者看清为什么没恢复 */
  const [restoring, setRestoring] = useState(false)
  const [restoreError, setRestoreError] = useState('')
  const [snapshotLabel, setSnapshotLabel] = useState('')
  const [snapshotNote, setSnapshotNote] = useState('')
  const createBusy = useRef(false)
  const [creatingSnapshot, setCreatingSnapshot] = useState(false)
  /**
   * 对比基准（2.4.0 · A3 遗留补全）：默认 `'current'`＝当前稿（原行为），也可选**另一个版本**。
   * 此前只能「某版 vs 当前稿」，想看清"这两次改动之间到底动了什么"时没法比 —— 现在可以任意两版互比。
   */
  const [baseId, setBaseId] = useState<'current' | string>('current')
  useEffect(() => {
    let alive = true
    setSnapshotsLoading(true)
    setSnapshotsReadFailed(false)
    void db.getSnapshots(chapterId).then(items => {
      if (alive && db.getCurrentProjectId() === projectId) { setSnaps(items); setSnapshotsLoading(false) }
    }).catch(() => {
      if (alive) { setSnapshotsReadFailed(true); setRestoreError('版本列表读取失败，请关闭后重试。'); setSnapshotsLoading(false) }
    })
    return () => { alive = false }
  }, [chapterId, projectId])

  const fmt = (t: number) => {
    const d = new Date(t)
    return `${d.getMonth() + 1}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  }

  /** 基准正文；基准被删/换成别的章时回落到当前稿（宁可给出对比，也不要空屏） */
  const baseContent = baseId === 'current' ? current : (snaps.find(s => s.id === baseId)?.content ?? current)
  const baseSnap = baseId === 'current' ? null : (snaps.find(s => s.id === baseId) ?? null)
  const baseLabel = baseSnap ? fmt(baseSnap.createdAt) : '当前稿'

  // 差异只在选中版本 / 基准 / 当前正文变化时重算（长篇对比是一次 LCS，别每帧算）
  const diff = useMemo(() => (preview ? diffLines(baseContent, preview.content) : []), [preview, baseContent])
  const stats = useMemo(() => diffStats(diff), [diff])

  const doRestore = async () => {
    if (!preview || restoring) return
    setRestoring(true)
    setRestoreError('')
    try {
      const r = await onRestore(preview.id, preview.content)
      if (r.ok) {
        showToast(r.message || '已恢复', 'success')
        onClose()
      } else {
        // 留档失败 / 落库失败 / 版本已被淘汰：正文保持原样，这里如实说明
        setRestoreError(r.message)
        // 版本池可能已变（失败原因之一是版本不存在），重读一次列表；重读失败不再覆盖上面的原因
        try {
          const next = await db.getSnapshots(chapterId)
          setSnaps(next)
          if (preview && !next.some(s => s.id === preview.id)) setPreview(null)
        } catch { /* 列表刷新失败不影响已显示的失败原因 */ }
      }
    } finally {
      setRestoring(false)
    }
  }

  const doCreateSnapshot = async () => {
    if (createBusy.current || snapshotsLoading || snapshotsReadFailed || !snapshotLabel.trim()) return
    createBusy.current = true
    setCreatingSnapshot(true)
    setRestoreError('')
    try {
      const created = await createNamedChapterSnapshot(projectId, chapterId, current, snapshotLabel, snapshotNote)
      const next = await db.getSnapshots(chapterId)
      if (db.getCurrentProjectId() !== projectId) return
      setSnaps(next)
      setPreview(next.find(item => item.id === created.id) ?? null)
      setSnapshotLabel('')
      setSnapshotNote('')
      showToast('命名快照已保存', 'success')
    } catch (error) {
      setRestoreError(`快照未能确认：${error instanceof Error ? error.message : String(error)}。可能已创建，请重新打开列表核对。`)
    } finally { createBusy.current = false; setCreatingSnapshot(false) }
  }

  return (
    <ToolModal title="时光机 · 本章版本历史（每章保留最近 12 版）" icon={<History size={16} />} onClose={onClose} wide>
      <div className="mb-3 space-y-2 rounded-lg border border-ink-700 p-3">
        <label className="block text-11 text-ink-300">命名当前稿
          <input aria-label="快照名称" maxLength={40} disabled={creatingSnapshot} value={snapshotLabel} onChange={e => setSnapshotLabel(e.target.value)} className="mt-1 w-full rounded border border-ink-700 bg-ink-900 px-2 py-1 text-12 text-ink-100" />
        </label>
        <label className="block text-11 text-ink-300">备注（可选）
          <textarea aria-label="快照备注" maxLength={200} disabled={creatingSnapshot} value={snapshotNote} onChange={e => setSnapshotNote(e.target.value)} rows={2} className="mt-1 w-full rounded border border-ink-700 bg-ink-900 px-2 py-1 text-12 text-ink-100" />
        </label>
        <Button size="sm" disabled={creatingSnapshot || restoring || snapshotsLoading || snapshotsReadFailed || !snapshotLabel.trim()} onClick={() => void doCreateSnapshot()}>{creatingSnapshot ? '保存中…' : '保存命名快照'}</Button>
        <p className="text-10 text-ink-500">命名版本占用本章 12 版额度；手动项目包包含命名版本，自动备份不包含快照。</p>
      </div>
      {restoreError && <p role="alert" className="mb-2 text-11 text-danger">{restoreError}</p>}
      {snapshotsLoading ? <p role="status" className="text-12 text-ink-400">正在读取版本历史…</p> : snapshotsReadFailed ? null : snaps.length === 0 ? (
        /* 🔴 视觉巡检（2026-10-17）：空态原来只有 `py-8`，弹窗被压到 177px 高 —— 比
           标题栏高不了多少，看着像一条报错提示而不是一个「版本历史」面板。给个最小高度 +
           居中，空态与有内容时体量接近，打开时不会觉得「点错了」。 */
        <div className="min-h-[220px] flex flex-col items-center justify-center gap-2 px-8 text-center">
          <History size={22} className="text-ink-600" />
          <div className="text-12 text-ink-500 leading-relaxed max-w-md">
            暂无历史版本 —— 写作过程中每 5 分钟或每变化 200 字自动存一版；AI 改写前也会自动留一版旧稿
          </div>
        </div>
      ) : (
        <>
        <p className="mb-2 text-10 text-ink-500 leading-relaxed">
          对比基准「当前稿」＝编辑器里正在显示的内容（<b className="text-ink-400">包含尚未落库的草稿</b>）；
          恢复前会自动把这份内容存成一版「恢复前留档」，所以点错了也能找回。
        </p>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div className="space-y-1.5">
            {snaps.map(s => {
              const src = db.snapshotSourceOf(s)
              const isAI = db.isAISnapshot(s)
              return (
                <Button variant="bare"
                  key={s.id}
                  onClick={() => { setPreview(s); setRestoreError('') }}
                  className={`w-full flex items-center gap-2 px-3 py-2.5 rounded-lg border text-left transition-colors ${preview?.id === s.id ? 'border-amber/40 bg-amber/15' : 'border-ink-700 bg-ink-800 hover:border-ink-600'}`}
                >
                  <span className="text-12 text-ink-200 shrink-0">{fmt(s.createdAt)}</span>
                  {s.label && <span className="text-11 text-ink-200 truncate" title={s.label}>{s.label}</span>}
                  <span className={`shrink-0 px-1.5 py-px rounded text-10 ${isAI ? 'bg-amber/15 text-amber' : 'bg-ink-700/60 text-ink-400'}`}>
                    {SNAP_SOURCE_LABEL[src]}
                  </span>
                  <span className="ml-auto text-11 text-ink-500 shrink-0">{s.wordCount} 字</span>
                </Button>
              )
            })}
          </div>
          <div className="bg-ink-800 border border-ink-700 rounded-lg p-3 flex flex-col">
            {preview ? (
              <>
                <div className="flex items-center gap-2 mb-2">
                  <span className="text-11 text-ink-400">{fmt(preview.createdAt)} · {preview.wordCount} 字</span>
                  <div className="ml-auto flex gap-1">
                    <Button variant="toggle" selected={tab === 'content'} size="xs" onClick={() => setTab('content')}>内容</Button>
                    <Button variant="toggle" selected={tab === 'diff'} size="xs" onClick={() => setTab('diff')}>对比</Button>
                  </div>
                </div>
                {preview.note && <p className="mb-2 whitespace-pre-wrap break-words text-11 text-ink-300">备注：{preview.note}</p>}
                {/* 对比基准可选（A3 遗留补全）：默认当前稿；换成另一版就能比"这两次改动之间动了什么" */}
                {tab === 'diff' && (
                  <div className="flex items-center gap-1.5 mb-1.5">
                    <span className="text-10 text-ink-500 shrink-0">对比基准</span>
                    <select
                      value={baseId}
                      onChange={e => setBaseId(e.target.value)}
                      className="flex-1 min-w-0 bg-ink-900 border border-ink-700 rounded px-1.5 py-0.5 text-11 text-ink-200 outline-none focus:border-amber/40"
                    >
                      <option value="current">当前稿</option>
                      {snaps.filter(s => s.id !== preview.id).map(s => (
                        <option key={s.id} value={s.id}>
                          {fmt(s.createdAt)} · {SNAP_SOURCE_LABEL[db.snapshotSourceOf(s)]}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
                {tab === 'content' ? (
                  <pre className="flex-1 overflow-y-auto text-12 text-ink-200 whitespace-pre-wrap font-serif max-h-64">{preview.content.slice(0, 2000)}{preview.content.length > 2000 ? '…' : ''}</pre>
                ) : (
                  <div className="flex-1 overflow-y-auto max-h-64 font-serif text-12 leading-relaxed">
                    <div className="mb-1.5 text-11 text-ink-500">
                      {baseLabel} → {fmt(preview.createdAt)}：新增 {stats.added} 行 · 删除 {stats.deleted} 行
                      {stats.added === 0 && stats.deleted === 0
                        ? ' —— 两版完全一致'
                        : '（配色与 #016 前后对照同口径：新增＝绿 / 删除＝红，与行情涨跌红绿无关）'}
                    </div>
                    {diff.map((l, i) => (
                      <div
                        key={i}
                        className={`whitespace-pre-wrap px-1.5 rounded ${
                          l.kind === 'add' ? 'bg-success/10 text-success'
                            : l.kind === 'del' ? 'bg-danger/10 text-danger/80'
                              : 'text-ink-400'
                        }`}
                      >
                        <span className="select-none text-ink-600 mr-1">{l.kind === 'add' ? '+' : l.kind === 'del' ? '−' : ' '}</span>
                        {l.text || '\u00a0'}
                      </div>
                    ))}
                  </div>
                )}
                <Button variant="primary" onClick={() => void doRestore()} disabled={restoring || creatingSnapshot} className="mt-3 transition-colors">
                  {restoring ? '恢复中（先留档，再写入）…' : '恢复到此版本（当前内容会先自动留档）'}
                </Button>
                <p className="mt-1.5 text-10 text-ink-500 leading-relaxed">
                  只恢复本章正文：不会恢复卷/章结构、设定或大纲，也不等于把整部作品回退到那个时间点。
                  {restoring ? '恢复完成前请不要重复点击。' : ''}
                </p>
              </>
            ) : (
              <div className="flex-1 flex items-center justify-center text-12 text-ink-600">点击左侧版本查看内容或对比</div>
            )}
          </div>
        </div>
        </>
      )}
    </ToolModal>
  )
}

// ============ 回收站 ============
export function TrashBin({ onChanged, onClose }: { onChanged: () => void; onClose: () => void }) {
  const [items, setItems] = useState<db.TrashItem[]>([])
  const [volumes, setVolumes] = useState<Volume[]>([])
  useEffect(() => {
    Promise.all([db.listTrash(), db.getAllVolumes()]).then(([t, v]) => { setItems(t); setVolumes(v) })
  }, [])
  const fmt = (t: number) => new Date(t).toLocaleDateString()

  const restore = async (id: string) => {
    await db.restoreFromTrash(id)
    setItems(await db.listTrash())
    onChanged()
  }
  const purge = async (id: string) => {
    if (!await confirmDialog({ title: '彻底删除', message: '彻底删除后无法恢复，确认？', danger: true })) return
    await db.purgeTrashItem(id)
    setItems(await db.listTrash())
  }

  return (
    <ToolModal title={`回收站（${items.length}）`} icon={<Trash2 size={16} />} onClose={onClose}>
      {items.length === 0 ? (
        <div className="py-8 text-center text-12 text-ink-500">回收站是空的——删除的章节会先放到这里，随时可恢复</div>
      ) : (
        <>
          <div className="space-y-1.5">
            {items.map(t => (
              <div key={t.id} className="flex items-center gap-2 px-3 py-2.5 bg-ink-800 border border-ink-700 rounded-lg">
                <div className="flex-1 min-w-0">
                  <div className="text-12 text-ink-100 truncate">{t.title}</div>
                  <div className="text-10 text-ink-500">
                    {t.wordCount} 字 · {fmt(t.deletedAt)}删除
                    {!volumes.some(v => v.id === t.volumeId) && <span className="text-amber ml-1">（原卷已删，恢复后放入「已恢复章节」卷）</span>}
                  </div>
                </div>
                <Button variant="bare" onClick={() => restore(t.id)} className="px-2.5 py-1 bg-success/10 text-success border border-success/25 rounded-md text-11 hover:bg-success/20 transition-colors">恢复</Button>
                <Button variant="bare" onClick={() => purge(t.id)} className="px-2.5 py-1 bg-danger/10 text-danger border border-danger/25 rounded-md text-11 hover:bg-danger/20 transition-colors">彻底删除</Button>
              </div>
            ))}
          </div>
          {items.length > 1 && (
            <div className="mt-4 text-right">
              <Button variant="bare"
                onClick={async () => { if (await confirmDialog({ title: '清空回收站', message: `彻底清空 ${items.length} 个章节？不可恢复！`, danger: true })) { await db.emptyTrash(); setItems([]); } }}
                className="px-3 py-1.5 text-11 text-danger hover:text-danger transition-colors"
              >清空回收站</Button>
            </div>
          )}
        </>
      )}
    </ToolModal>
  )
}

// ============ 搜索 / 搜索替换（3.6.1 范围；3.6.2 默认仅搜索）============
//
// 3.6.1 起是通用「搜索替换」，进来先选范围：
//   · 本章：只搜 / 改当前这一章，其它章一个字都不动（默认，误点也伤不到全书）；
//   · 全书：搜索全部章，替换前再确认一次并写明会动几章。
// 3.6.2 起在「搜索替换」弹窗里拆成两种模式：**默认仅搜索**（只定位、不改正文），
//   作者确实要批量改写时再切到「搜索并替换」——替换输入与按钮在仅搜索模式下根本不出现。
//
// 🔴 两个口径要分清（也是原实现的一个隐患）：
//   · 搜索的语料 = 正文 + 章名（章名便于定位）；
//   · 替换只改**正文** —— 章名不参与替换。只命中章名的条目会标出来，
//     并**不计入**可替换数量，避免「提示替换 3 处、实际只改了 2 处」。
export function GlobalSearch({ chapters, activeChapter, onOpenChapter, onReplaced, onClose, owner }: {
  chapters: Chapter[]
  /** 当前打开的章。没有打开章时「本章」范围不可选（只能全书） */
  activeChapter?: Chapter | null
  onOpenChapter: (id: string) => void
  onReplaced: (id: string, content: string) => void
  onClose: () => void
  /** 编辑器挂载捕获的存储归属：替换落库不得写进切换后的账号或存储空间 */
  owner: OwnedOperation
}) {
  type Scope = 'chapter' | 'book'
  /** find = 只搜不改；replace = 搜索并批量替换 */
  type Mode = 'find' | 'replace'
  const [mode, setMode] = useState<Mode>('find')
  const [scope, setScope] = useState<Scope>('chapter')
  const [q, setQ] = useState('')
  const [replacement, setReplacement] = useState('')
  const [hits, setHits] = useState<SearchHit[]>([])
  const [searched, setSearched] = useState(false)
  const isReplace = mode === 'replace'

  /**
   * 换范围就清空结果。
   * 🔴 必须清：拿「全书」的命中结果去点「替换」，等于绕过了范围选择。
   */
  useEffect(() => { setSearched(false); setHits([]) }, [scope])

  /** 交给纯函数的语料：本章 = 只当前章，全书 = 全部章 */
  const corpus: Chapter[] = scope === 'chapter' ? (activeChapter ? [activeChapter] : []) : chapters
  /** 可替换处数（只算正文；章名命中不计） */
  const replaceable = replaceableCount(hits)
  const scopeLabel = scope === 'chapter' ? '本章' : '全书'

  const doSearch = () => {
    if (!q.trim()) return
    setHits(searchChapters(corpus, q))
    setSearched(true)
  }

  const replaceAll = async () => {
    const needle = q.trim()
    if (!needle || replaceable === 0) return
    const chaptersTouched = replaceTargets(hits).length
    const ok = await confirmDialog({
      title: scope === 'chapter' ? '本章替换' : '全书替换',
      message: scope === 'chapter'
        ? `把本章正文里的「${needle}」替换为「${replacement || '（空）'}」，共 ${replaceable} 处。确认执行？`
        : `把全书正文里的「${needle}」替换为「${replacement || '（空）'}」，共 ${replaceable} 处（${chaptersTouched} 章）。确认执行？`,
    })
    if (!ok) return
    try {
      for (const hit of replaceTargets(hits)) {
        const next = replaceAllInContent(hit.chapter.content || '', needle, replacement)
        // 🔴 只写正文相关字段（字段级 patch），不用 `saveChapter({ ...hit.chapter, ... })`：
        //    chapter 是**搜索那一刻**的快照，整章写回会把作者期间改过的标题/状态覆盖掉，
        //    也会把旧快照的正文盖掉自动保存刚落库的新稿（2026-10-17 全量审计 P2）。
        // 🔴 先落库再回写界面：归属切换或落库失败时不改内存态，避免界面显示已替换而库里没写。
        await db.patchChapter(hit.chapter.id, { content: next, wordCount: countWords(next) }, owner)
        onReplaced(hit.chapter.id, next)
      }
      showToast(`已替换 ${replaceable} 处（${scopeLabel}）`)
    } catch (e) {
      showToast(saveFailureMessage('替换失败：', e), 'error')
    }
    // 不清结果就是假象：重搜会拿到旧的 props 快照，看起来"还在"。改成清空让作者再搜一次核对。
    setSearched(false)
    setHits([])
  }

  return (
    <ToolModal title="搜索替换" icon={<Search size={16} />} onClose={onClose} wide>
      {/* 模式 + 范围：默认只搜不改；替换必须显式切换，避免"想查一下"结果误改正文 */}
      <div className="mb-3 rounded-lg border border-ink-700 bg-ink-800/50 p-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-11 text-ink-400">模式</span>
          <Button variant="toggle" size="xs" selected={!isReplace}
            title="只搜索并定位，不改动任何正文" onClick={() => setMode('find')}>
            仅搜索
          </Button>
          <Button variant="toggle" size="xs" selected={isReplace}
            title="搜索并批量替换命中的正文，替换前还会确认一次" onClick={() => setMode('replace')}>
            搜索并替换
          </Button>
          <span className="text-10 text-ink-500">
            {isReplace ? '替换只改正文，章名不动。' : '只搜索并定位，不改动任何正文；需要改写时切到「搜索并替换」。'}
          </span>
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <span className="text-11 text-ink-400">范围</span>
          <Button variant="toggle" size="xs" selected={scope === 'chapter'} disabled={!activeChapter}
            title={activeChapter ? '只处理当前这一章，其它章不动' : '还没有打开章节 —— 先打开一章才能用本章范围'}
            onClick={() => setScope('chapter')}>
            本章{activeChapter ? `（${activeChapter.title}）` : '（未打开章节）'}
          </Button>
          <Button variant="toggle" size="xs" selected={scope === 'book'}
            title={isReplace ? '会改动全书命中的章节，替换前还会再确认一次' : '搜索全书正文与章名，只定位不改动'}
            onClick={() => setScope('book')}>
            全书（{chapters.length} 章）
          </Button>
        </div>
        <div className="mt-1 text-10 text-ink-500 leading-relaxed">
          {scope === 'chapter'
            ? (isReplace
              ? '只搜索并替换当前这一章的正文，其它章节一个字都不会动。'
              : '只搜索当前这一章的正文与章名，其它章节不动。')
            : (isReplace
              ? '搜索全书正文与章名；替换只改正文，章名不动。替换前会再确认一次。'
              : '搜索全书正文与章名，只定位不改动。')}
          {' '}切换范围会清空上一次的结果，需要重新搜索。
        </div>
      </div>

      <div className="flex gap-2 mb-2">
        <input
          value={q}
          onChange={e => setQ(e.target.value)}
          onKeyDown={e => e.key === 'Enter' && !e.nativeEvent.isComposing && doSearch()}
          placeholder={scope === 'chapter' ? '在本章正文中搜索…' : '在全书正文与章名中搜索…'}
          className="flex-1 !py-1.5 text-13"
          autoFocus
        />
        <Button onClick={doSearch} variant="primary" size="md">搜索</Button>
      </div>
      {isReplace && (
        <div className="flex gap-2 items-center mb-4">
          <input
            value={replacement}
            onChange={e => setReplacement(e.target.value)}
            placeholder="替换为…（留空即删除）"
            className="flex-1 !py-1.5 text-12"
          />
          <Button onClick={replaceAll}
            disabled={!searched || replaceable === 0} variant="secondary" size="md"
            title={searched && replaceable === 0 ? '没有可替换的正文命中（只命中章名时不会替换）' : undefined}>
            全部替换{searched && replaceable > 0 ? `（${replaceable} 处）` : ''}
          </Button>
        </div>
      )}
      {searched && (
        hits.length === 0 ? (
          <div className="py-8 text-center text-12 text-ink-500">{scopeLabel}未找到「{q.trim()}」</div>
        ) : (
          <div className="space-y-2">
            {isReplace && replaceable === 0 && (
              <div className="rounded-lg border border-amber/30 bg-amber/5 px-3 py-2 text-11 text-amber leading-relaxed">
                只命中章名 —— 章名不参与替换，所以「全部替换」不可用。要改章名请回左侧章节列表或本章标题框改。
              </div>
            )}
            {hits.map(hit => (
              <div key={hit.chapter.id} className="bg-ink-800 border border-ink-700 rounded-lg p-3">
                <Button variant="bare" onClick={() => { onOpenChapter(hit.chapter.id); onClose() }} className="text-12 font-semibold text-amber hover:underline text-left">
                  {hit.chapter.title}（{hit.count > 0 ? `${hit.count} 处` : '仅章名命中'}）→ 点击跳转
                </Button>
                {hit.titleHit && hit.count > 0 && (
                  <span className="ml-2 text-10 text-ink-500">章名也含这个词（不参与替换）</span>
                )}
                <div className="mt-1.5 space-y-0.5">
                  {hit.contexts.map((c, i) => <div key={i} className="text-11 text-ink-400">{c}</div>)}
                </div>
              </div>
            ))}
          </div>
        )
      )}
    </ToolModal>
  )
}

// ============ 小黑屋（强制锁定专注写作） ============
export function FocusLock({ chapter, initialContent, onSave, onExit }: {
  chapter: Chapter
  initialContent: string
  onSave: (content: string) => void
  onExit: () => void
}) {
  const [text, setText] = useState(initialContent)
  const [mode, setMode] = useState<'none' | 'words' | 'minutes'>('none')
  const [goalWords, setGoalWords] = useState(1000)
  const [goalMinutes, setGoalMinutes] = useState(45)
  const [startCount, setStartCount] = useState(0)
  const [elapsed, setElapsed] = useState(0)
  const [showPwd, setShowPwd] = useState(false)
  const timerRef = useRef<ReturnType<typeof setInterval> | undefined>(undefined)

  useEffect(() => () => clearInterval(timerRef.current), [])

  const start = (m: 'words' | 'minutes') => {
    setMode(m)
    setStartCount(countWords(text))
    const t0 = Date.now()
    setElapsed(0)
    clearInterval(timerRef.current)
    timerRef.current = setInterval(() => setElapsed(Math.floor((Date.now() - t0) / 1000)), 1000)
  }

  const written = Math.max(0, countWords(text) - startCount)
  const goalMet =
    mode === 'none' ? true :
    mode === 'words' ? written >= goalWords :
    elapsed >= goalMinutes * 60

  const tryExit = async (force = false) => {
    if (goalMet || force) {
      if (!goalMet && !await confirmDialog({ title: '放弃退出', message: '目标未达成，确定放弃退出小黑屋？' })) return
      clearInterval(timerRef.current)
      onSave(text)
      onExit()
    } else {
      setShowPwd(true)
    }
  }

  const progress = mode === 'words'
    ? Math.min(100, (written / goalWords) * 100)
    : mode === 'minutes'
      ? Math.min(100, (elapsed / (goalMinutes * 60)) * 100)
      : 100

  if (mode === 'none') {
    return (
      <div className="fixed inset-0 bg-ink-950 flex items-center justify-center" style={{ zIndex: Z.modal }}>
        <div className="w-[440px] bg-ink-850 border border-ink-700 rounded-2xl p-8 text-center"
style={{ maxWidth: foldVh('90vw') }}>
          <div className="w-14 h-14 mx-auto rounded-full bg-amber/15 border border-amber/30 flex items-center justify-center mb-4">
            <Lock size={22} className="text-amber" />
          </div>
          <h2 className="text-17 font-bold text-ink-50 mb-1">小黑屋 · 强制码字</h2>
          <p className="text-12 text-ink-400 mb-6">设定目标后进入全屏锁定，不达成不轻易退出（防拖延）</p>
          <div className="space-y-3">
            <div className="flex items-center gap-2">
              <NumberField value={goalWords} min={100} max={200000} step={500} onChange={v => setGoalWords(v ?? 1000)}
                title="目标字数：100 ~ 200000（超出范围会调回最近的边界）" className="!py-2 text-13 w-32" />
              <Button variant="primary" onClick={() => start('words')} className="flex-1 py-2.5 rounded-lg text-13 transition-colors">按字数锁定</Button>
            </div>
            <div className="flex items-center gap-2">
              <NumberField value={goalMinutes} min={5} max={1440} step={5} onChange={v => setGoalMinutes(v ?? 30)}
                title="目标时长（分钟）：5 ~ 1440（超出范围会调回最近的边界）" className="!py-2 text-13 w-32" />
              <Button variant="bare" onClick={() => start('minutes')} className="flex-1 py-2.5 bg-info/15 text-info border border-info/30 rounded-lg text-13 hover:bg-info/25 transition-colors">按时长锁定</Button>
            </div>
            <Button variant="bare" onClick={() => tryExit()} className="w-full py-2 text-12 text-ink-500 hover:text-ink-300 transition-colors">不设目标，直接退出</Button>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="fixed inset-0 bg-ink-950 flex flex-col" style={{ zIndex: Z.modal }}>
      {/* 顶部进度条 */}
      <div className="h-1 bg-ink-800 shrink-0">
        <div className={`h-full transition-all duration-500 ${goalMet ? 'bg-emerald-400' : 'bg-amber'}`} style={{ width: `${progress}%` }} />
      </div>
      <div className="flex items-center gap-4 px-8 h-14 border-b border-ink-700 shrink-0">
        <span className="text-12 text-ink-300 font-semibold truncate">{chapter.title}</span>
        <span className="text-12 text-ink-500">小黑屋中</span>
        <span className="ml-auto text-13 font-bold text-amber">
          {mode === 'words' ? `+${written} / ${goalWords} 字` : `${Math.floor(elapsed / 60)}:${String(elapsed % 60).padStart(2, '0')} / ${goalMinutes}:00`}
        </span>
        {goalMet ? (
          <span className="text-11 text-success">目标达成 ✓</span>
        ) : (
          <span className="text-11 text-ink-500">未达成前退出需确认</span>
        )}
        <Button variant="secondary" onClick={() => tryExit()} className="flex items-center gap-1 px-3 py-1.5 border-ink-700 rounded-lg text-12 hover:border-amber/40 hover:text-amber transition-colors">
          {goalMet ? '保存并退出' : <><Eye size={12} /> 退出</>}
        </Button>
      </div>
      {/* 编辑区 */}
      <textarea
        value={text}
        onChange={e => setText(e.target.value)}
        className="flex-1 w-full max-w-4xl mx-auto px-8 py-10 bg-transparent outline-none resize-none text-16 leading-9 text-ink-100 font-serif"
        placeholder="专注写作，别碰手机…"
        autoFocus
        spellCheck={false}
      />
      {/* 退出确认遮罩（统一 Modal：修复原 z-[60] 与父层冲突、缺 max-w 小屏溢出） */}
      <BaseModal
        open={showPwd}
        onClose={() => setShowPwd(false)}
        width={360}
        hideHeader
        ariaLabel="退出专注写作确认"
        footer={
          <div className="flex gap-2">
            <Button variant="primary" onClick={() => setShowPwd(false)} className="flex-1 py-2.5 rounded-lg text-13 transition-colors">继续写</Button>
            <Button variant="secondary" onClick={() => { setShowPwd(false); tryExit(true) }} className="flex-1 py-2.5 text-ink-400 border-ink-700 rounded-lg text-13 hover:text-ink-200 transition-colors flex items-center justify-center gap-1">
              <EyeOff size={12} /> 放弃目标
            </Button>
          </div>
        }
      >
        <div className="text-14 font-bold text-ink-50 mb-2">目标还没完成哦</div>
        <div className="text-12 text-ink-400">
          {mode === 'words' ? `还差 ${Math.max(0, goalWords - written)} 字` : `还剩 ${Math.max(0, goalMinutes * 60 - elapsed)} 秒`}
        </div>
      </BaseModal>
    </div>
  )
}
