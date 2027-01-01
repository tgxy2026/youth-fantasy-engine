/**
 * 颉文姬 · 状态与 AI 链路（C1 · 2.4.2 自 JieWenJi.tsx 拆出。
 *   2026-09-30 · 2.6.3 接入「跨页签任务中心」，见下）
 *
 * 🔴 纯搬家（C1）：state / handler 一字未改，只是把「组件体」搬成了 hook。
 *    组件侧 `const m = useJieWenJiModel(props)`；五个模式面板只收 `m`。红线段照旧：无模型时 AI 入口全部 disabled。
 *
 * 🔴🔴 2026-09-30（清单 #009 · 跨页签任务存活）：
 *    原先 11 个 AI 入口**共用一个 `abortRef`**，且 `useEffect(() => () => abortRef.current?.abort(), [])`
 *    —— 面板一卸载就 abort ⇒ 切页签 = 任务当场被杀（A 类失败模式的教科书案例）。
 *    现在全部改走 `useTaskRunner`（`lib/aiTaskCenter`）：
 *      · 任务在 **store 里**执行，与组件是否挂载无关 —— **切页签绝不中止**；
 *      · 结果落在任务中心，切回来（或重开面板）**照样在**，不会蒸发；
 *      · 只有作者点「停止」才 `stop()`。
 *    ⚠️ **对外形状零改动**：`m` 上暴露的字段名与类型与迁移前完全一致，5 个面板组件一字未改。
 *    ⚠️ `proofs` / `ledger` 仍是本地 state（它们要被 `replaceOne` / `setLedgerTargetTab` 就地改写），
 *       由 effect 把任务状态**按块**同步进来；同步按「任务引用是否变化」判定，避免 A 块进度
 *       更新时把 B 块 `replaceOne` 的重锚定结果覆盖掉。
 */
import { writerBudgetFor } from '@/lib/ai/aiWriterBudget'
import { useEffect, useRef, useState } from 'react'
import { buildProjectContext, getContinuationSources } from '@/lib/ai/aiContext'
import { checkContinuationFocus, formatGap } from '@/lib/audit/evidenceGate'
import { styleContextForAI } from '@/lib/ai/styleAudit'
import { aiEditorDiagnosis, aiChapterReview, aiOocCheckWithStatus, aiRewritePassage, aiContinuationAdvice, aiPleasureCheck, aiOpeningCheck, aiProofreadText, aiProofreadLogic, aiBriefing, EditorDiagnosis, ChapterReview, OocFinding, RewriteResult, ContinuationAdvice, PleasureReport, OpeningReport, ProofreadIssue, ProofreadResult, BriefingReport } from '@/lib/ai/aiTasks'
import * as db from '@/lib/db'
import { saveOpeningSnapshot } from '@/lib/audit/openingSnapshot'
import { useAIReady } from '@/lib/ai/useAIReady'
import { LS_SPRITE_ENABLED } from '@/lib/constants'
import { useTaskRunner, chapterOwned, taskChapter, updateTaskResult, type ChOwned, type ChProgress } from '@/lib/ai/aiTaskCenter'
import { confirmDialog, showToast } from '@/components/dialogs/dialogs'
import { acpWrite, assertAcpWritingCurrent } from '@/lib/agentHost/acpBridge'
import { acpReportText } from '@/lib/agentHost/acpReport'
import { acpStructuredText } from '@/lib/agentHost/acpStructured'
import { longTaskReuseKey } from '@/lib/agentHost/acpRegistry'
import { useAcpWriting } from '@/lib/agentHost/useAcpWriting'
import { applyProofReplacement, reanchorIssues, dropNotFoundIssues, APPLY_FAILURE_TEXT } from '@/lib/editor/proofApply'
import { resolveActiveAiMode } from '@/lib/ai/aiOrigin'
import type { Props } from '@/components/jiewenji/jieWenJiParts'
import { useJieWenJiLedgerPost } from '@/components/jiewenji/useJieWenJiLedgerPost'
import { markChapterFinishStep } from '@/lib/editor/chapterFinishCheck'
import { Mode, ProofScope, PROOF_ORDER, PROOF_META, ProofState, blankProof, CONTINUE_PICKS, INSTRUCTIONS } from '@/components/jiewenji/jieWenJiParts'
import {
  buildContinuationPlan,
  validateContinuationSnapshot,
  executeContinuationWithSnapshot,
  verifyAndApplyContinuation,
  sameContinuationProvider,
  type ContinuationSnapshot,
  type ContinuationManifestItem,
} from '@/lib/creative/continuationPlan'
import type { TokenSource } from '@/lib/ai/requestBudget'
import { AI_ASSIST_ONLY_HINT, isAiAssistOnly } from '@/lib/ai/aiModePolicy'
import { captureOwnedOperation } from '@/lib/storage/ownedOperation'

/** 校对返回（文字层 / 逻辑层同形状）：逐条问题 + 已扫 / 跳过数 + 失败与协议记账 */
type ProofreadOutcome = ProofreadResult
/** 校对进度（喂给 `onProgress`） */
type ProofProgress = ChProgress & { done: number; total: number }

/** 续写面板默认勾选的资料（与 `CONTINUE_PICKS.def` **同源**，杜绝两处各写一份） */
const CONT_DEFAULT_PICKS = CONTINUE_PICKS.filter(p => p.def).map(p => p.key)
// 跨挂载保存归属校验闭包（任务存活在 aiTaskCenter 里，组件卸载再回来仍需能验原项目/存储上下文）
const rewriteOwners = new Map<RewriteResult, () => void>()
const continuationOwners = new Map<string, () => void>()

export function useJieWenJiModel(props: Props) {
  const { content, openingText, getSelectionText, getSelectionRange, onApplyAdvice, onApplyContent, summary, chapterTitle, onLedgerCommitted, focusChapterId, actionRequest } = props
  const { ready: aiReady } = useAIReady()
  const acpWriting = useAcpWriting()
  const writingReady = acpWriting ? acpWriting.ready : aiReady
  const acpGeneration = acpWriting?.generation
  /**
   * 🔴🔴 章节归属键（2026-10-01 六维审计 P1）：`useTaskRunner` 按 (ownerTab, kind) 取**最近一条**任务
   *    （任务中心不支持按业务键取历史）—— 于是 A 章跑完诊断再切到 B 章，B 章面板会把 A 章的报告
   *    当成本章的（跨章串报告）。对策：**发起时把章节戳盖进 progress/result**，取值只放行「归属
   *    == 当前章」的那份。`focusChapterId` 即 `active.id`（本章），单章场景恒定 ⇒ 零变化。
   *    ⚠️ 中途上报进度必须带上 `ch`，否则会把章节戳冲掉（见 aiTaskCenter 的「章节归属」段）。
   */
  const ch = focusChapterId ?? ''
  const reportDraft = { ch, content, openingText, summary }
  const reportDraftRef = useRef(reportDraft)
  reportDraftRef.current = reportDraft
  const assertReportDraft = (source: 'content' | 'openingText' | 'summary') => {
    const live = reportDraftRef.current
    if (live.ch !== ch || (live[source] ?? live.content) !== (reportDraft[source] ?? content)) {
      throw new Error('章节或生成所用资料已变化，请重新发起。')
    }
  }
  // 右侧 Q 版精灵开关（全局，localStorage 持久化 + 事件通知 App）
  const [spriteOn, setSpriteOn] = useState(() => localStorage.getItem(LS_SPRITE_ENABLED) !== '0')
  const toggleSprite = () => {
    const next = !spriteOn
    setSpriteOn(next)
    try { localStorage.setItem(LS_SPRITE_ENABLED, next ? '1' : '0') } catch { /* ignore */ }
    window.dispatchEvent(new CustomEvent('jiewenji:sprite-setting', { detail: next }))
    showToast(next ? '右侧精灵已显示' : '右侧精灵已隐藏（仍可从工具栏打开 AI 编辑）', 'success')
  }
  const [mode, setMode] = useState<Mode>('clinic')
  /** 校对模式：完整=喂全文（准/慢/费 token）；简略=只喂「章节压缩摘要」（快/省 token） */
  /** 校对范围恒为完整正文（喂压缩摘要的简略模式会误替换正文，已移除） */
  /** 综合诊断模式：同上，简略模式也用压缩摘要，避免长文反复烧 token */
  const [diagMode, setDiagMode] = useState<'full' | 'brief'>('full')

  // ============ 诊室：AI 综合诊断 ============
  const diagT = useTaskRunner<ChOwned<EditorDiagnosis>, ChProgress>({ ownerTab: 'editor', kind: 'jiewenji-diagnosis', title: '颉文姬 · AI 综合诊断' })
  const diag: { loading: boolean; data?: EditorDiagnosis; error?: string } = chapterOwned(diagT, ch)

  const runDiag = () => {
    if (!writingReady || diagT.running) return
    const useBrief = diagMode === 'brief'
    const diagText = useBrief ? (summary?.trim() || '') : content
    let brief = useBrief
    if (useBrief && !diagText) {
      showToast('本章还没填「章节压缩摘要」，已自动改用完整正文诊断', 'info')
      setDiagMode('full')
      brief = false // 已回退到完整正文，后续按 full 处理，不能用已被异步改掉的 useBrief
    }
    showToast('AI 综合诊断已启动，耗时 30–90 秒属正常，并非卡死，请耐心等待', 'info')
    const text = brief ? diagText : content
    const textKind: 'summary' | 'full' = brief ? 'summary' : 'full'
    const generation = acpGeneration
    const agentName = acpWriting?.name ?? 'ACP Agent'
    diagT.run(async job => {
      job.progress({ ch })
      const owner = captureOwnedOperation(db.getCurrentProjectId())
      const acpText = generation
        ? acpReportText({ task: 'diagnosis', generation, agentName, brief, signal: job.signal, assertCurrent: () => {
          owner.assertCurrent()
          assertReportDraft(brief ? 'summary' : 'content')
        }, ask: confirmDialog })
        : undefined
      const ctx = await buildProjectContext({ budget: await writerBudgetFor('jiewenji-diagnosis'), focusChapterId })
      owner.assertCurrent()
      const v = await aiEditorDiagnosis(ctx.text, text, { signal: job.signal, textKind, acpText })
      owner.assertCurrent()
      return { ch, v }
    })
  }

  // ============ 诊室：AI 校对（文字层 / 逻辑层两块） ============
  // 两块结果各存一份：分别跑、分别看，一块的进度与报错不影响另一块。
  // 迁移前「同一时刻只跑一块」是因为共用 `abortRef`；现在每块自带独立任务，互不干扰。
  const [proofs, setProofs] = useState<Record<ProofScope, ProofState>>({
    text: blankProof(), logic: blankProof(),
  })
  const textProofT = useTaskRunner<ChOwned<ProofreadOutcome>, ProofProgress>({ ownerTab: 'editor', kind: 'jiewenji-proof-text', title: '颉文姬 · 文字校对' })
  const logicProofT = useTaskRunner<ChOwned<ProofreadOutcome>, ProofProgress>({ ownerTab: 'editor', kind: 'jiewenji-proof-logic', title: '颉文姬 · 逻辑审校' })
  const propsRunning = textProofT.running || logicProofT.running

  /**
   * 把两块校对任务的状态**按块**同步进 `proofs`。
   * 🔴 只在「该块任务引用变化」时才重写那一块 —— 否则 A 块进度更新会把 B 块
   *    `replaceOne` 刚做完的重锚定结果覆盖掉（切到另一块再点就成了「定位失败」）。
   */
  const lastProofTask = useRef<Record<ProofScope, { task: unknown; ch: string }>>({
    text: { task: null, ch: '' }, logic: { task: null, ch: '' },
  })
  const textProofTask = textProofT.task
  const logicProofTask = logicProofT.task
  useEffect(() => {
    const patches: Partial<Record<ProofScope, ProofState>> = {}
    for (const scope of PROOF_ORDER) {
      const task = scope === 'text' ? textProofTask : logicProofTask
      const sig = lastProofTask.current[scope]
      if (sig.task === task && sig.ch === ch) continue
      lastProofTask.current[scope] = { task, ch }
      // 🔴 归属键：不是本章的任务 ⇒ 本块当作没跑过（换章后不显示上一章的结果 / 进度）
      if (!task || taskChapter(task) !== ch) { patches[scope] = blankProof(); continue }
      if (task.status === 'running') {
        patches[scope] = { ...blankProof(), loading: true, progress: (task.progress as ProofProgress | null) ?? { ch, done: 0, total: 0 } }
      } else if (task.status === 'done') {
        const r = task.result?.v
        patches[scope] = {
          ...blankProof(), done: true, issues: r?.issues ?? [], scanned: r?.scanned ?? 0, skipped: r?.skipped ?? 0,
          failedChunks: r?.failedChunks ?? 0, totalChunks: r?.totalChunks ?? 0,
          // 3.2.3 · R1：协议层记账同样要同步，否则诊室这边仍会把"没读懂"显示成"没问题"
          unparsedChunks: r?.unparsedChunks ?? 0, protocolIssues: r?.protocolIssues ?? [], unlocated: r?.unlocated ?? 0, resolved: r?.resolved ?? 0,
        }
      } else if (task.status === 'failed') {
        patches[scope] = { ...blankProof(), done: true, error: task.error }
      } else {
        // 作者主动停止：与迁移前一致 —— 不当作失败（中止时逐条结果本就尚未回传，issues 必为空）
        patches[scope] = { ...blankProof(), done: true, cancelled: true }
      }
    }
    if (Object.keys(patches).length) setProofs(prev => ({ ...prev, ...patches }))
  }, [textProofTask, logicProofTask, ch])

  /**
   * 替换单条校对结果（3.2.3 · R1 与编辑器校对弹窗共用同一套判据）：
   * 只有替换类能改正文；定位只认「标注位置」或「全文唯一命中」；
   * 相交的结果标记失效而不是"置空后走 indexOf 兜底"（那会把旧下标套到新正文上）。
   */
  const replaceOne = (scope: ProofScope, iss: ProofreadIssue) => {
    const out = applyProofReplacement(content, iss)
    if (!out.ok) { showToast(APPLY_FAILURE_TEXT[out.reason], 'error'); return }
    const next = out.next, edit = { from: out.index, removed: iss.quote.length, inserted: iss.quote.length + out.delta, next }
    onApplyContent?.(next)
    const edits: { scope: ProofScope; issues: ProofreadIssue[]; resolved: number }[] = []
    for (const k of PROOF_ORDER) {
      const pruned = dropNotFoundIssues(next, reanchorIssues(proofs[k].issues, edit, k === scope ? iss : undefined).issues)
      edits.push({ scope: k, issues: pruned.issues, resolved: proofs[k].resolved + (k === scope ? 1 : 0) + pruned.removed })
    }
    setProofs(prev => {
      const updated = { ...prev }
      for (const e of edits) updated[e.scope] = { ...prev[e.scope], issues: e.issues, resolved: e.resolved }
      return updated
    })
    for (const e of edits) {
      const tk = e.scope === 'text' ? textProofT.task : logicProofT.task
      if (tk && tk.status === 'done' && taskChapter(tk) === ch && tk.result) {
        updateTaskResult<ChOwned<ProofreadOutcome>>(tk.id, { ch: tk.result.ch, v: { ...tk.result.v, issues: e.issues, resolved: e.resolved } })
      }
    }
  }

  const runProofread = (scope: ProofScope) => {
    if (!writingReady || propsRunning) return
    // 只校对完整正文。曾经提供过「喂压缩摘要」的简略模式，但校对结果要按 quote
    // 在正文里定位替换，摘要文字在正文里定位不到、还会误替换无辜同文——已移除。
    const text = content
    showToast(`AI 校对已启动（${PROOF_META[scope].label}），篇幅较大时耗时数十秒属正常，并非卡死，请耐心等待`, 'info')
    const generation = acpGeneration
    const agentName = acpWriting?.name ?? 'ACP Agent'
    const tk = scope === 'text' ? textProofT : logicProofT
    tk.run(async job => {
      job.progress({ ch, done: 0, total: 0 }) // 🔴 章节戳第一行盖（失败/中止时没有 result 可查）
      const owner = captureOwnedOperation(db.getCurrentProjectId())
      const acpText = generation
        ? acpStructuredText({
          task: 'proofread', generation, agentName, signal: job.signal,
          reuseKey: longTaskReuseKey('proofread'),
          // 🔴 逻辑层会带设定资料，必须如实写进确认文案；文字层只发正文
          scopeText: scope === 'logic' ? '本章正文与设定资料' : '本章正文',
          // 校对按块多次发送：整章只确认一次，逐块弹窗等于逼作者连点同意
          askOnce: true,
          assertCurrent: () => {
            owner.assertCurrent()
            assertReportDraft('content')
          },
          ask: confirmDialog,
        })
        : undefined
      // 🔴 逻辑层才读设定资料；文字层不读 —— 少注入几千字，出结果更快，
      //    也避免模型"拿设定去猜人名是不是写错"这类误报。
      let ctxText = ''
      if (scope === 'logic') {
        try { ctxText = (await buildProjectContext({ budget: await writerBudgetFor('jiewenji-proofread'), focusChapterId })).text } catch { /* 拿不到设定资料就少带一段，不阻断 */ }
      }
      owner.assertCurrent()
      const run = scope === 'text' ? aiProofreadText : aiProofreadLogic
      const res = await run(text, {
        context: ctxText,
        signal: job.signal,
        onProgress: (d, t) => job.progress({ ch, done: d, total: t }), // ⚠️ 带 ch，别把章节戳冲掉
        acpText,
      })
      owner.assertCurrent()
      markChapterFinishStep(owner.projectId, ch, 'proof', content.length)
      return { ch, v: res }
    })
  }
  const stopProofread = () => { textProofT.stop(); logicProofT.stop() }

  // ============ 补登 + 章后整理（3.8.0 拆分收尾：实现见 useJieWenJiLedgerPost）============
  const {
    ledger, ledgerPicked, setLedgerPicked, ledgerSaving, runLedger, setLedgerTargetTab, commitLedger, jumpToEntry,
    post, postPicked, setPostPicked, postSaving, runPost, commitPost, impacts, dismissImpact, suggests, dismissSuggestion, loadImpacts,
  } = useJieWenJiLedgerPost({
    writingReady, content, ch, chapterTitle, mode, acpGeneration, acpWritingName: acpWriting?.name,
    assertReportDraft, onLedgerCommitted,
  })

  // ============ 编辑：选区改稿 → 建议段 ============
  const selText = getSelectionText?.() ?? null
  const [instruction, setInstruction] = useState('润色')
  /**
   * 作者的**额外要求**与**期望字数**（2.9.2 · ②）。
   * 🔴 都**不持久化**（拍板）：记住上次填的，会让它**悄悄影响**这一次的结果，作者难察觉。
   * 🔴 期望字数只写进提示词、不做本地补写循环 —— 一次调用，实际字数以生成为准。
   */
  const [detail, setDetail] = useState('')
  const [targetWords, setTargetWords] = useState<number | undefined>(undefined)
  // 结果连同**选区快照**一起存（写入前要比对，避免 AI 请求期间正文已改、建议段插错位置）
  const rewriteT = useTaskRunner<ChOwned<{ data: RewriteResult; selText: string; start: number; end: number; snapshotContent: string; projectId: string; generation?: string }>, ChProgress>({
    ownerTab: 'editor', kind: 'jiewenji-rewrite', title: '颉文姬 · 选区改稿',
    writes: ['chapters'], // 建议段最终会写进正文
  })
  const rewriteView = chapterOwned(rewriteT, ch)
  const rewriteLive = useRef({ ch, content })
  rewriteLive.current = { ch, content }
  const rewrite: { loading: boolean; data?: RewriteResult; error?: string; selText?: string | null } = {
    loading: rewriteView.loading, data: rewriteView.data?.data, error: rewriteView.error, selText: rewriteView.data?.selText,
  }

  const runRewrite = () => {
    if (isAiAssistOnly() || !writingReady || !selText || rewriteT.running) { if (isAiAssistOnly()) showToast(AI_ASSIST_ONLY_HINT, 'info'); return }
    const snapSel = getSelectionText?.()
    const range = getSelectionRange?.()
    if (!snapSel || !range || range.start >= range.end || content.slice(range.start, range.end) !== snapSel) {
      showToast('请在当前正文中重新选择要修改的文字', 'info')
      return
    }
    const { start, end } = range
    const projectId = db.getCurrentProjectId()
    const owner = captureOwnedOperation(projectId)
    const validate = () => {
      owner.assertCurrent()
      const nowRange = getSelectionRange?.()
      if (rewriteLive.current.ch !== ch || rewriteLive.current.content !== content ||
          nowRange?.start !== start || nowRange.end !== end || getSelectionText?.() !== snapSel) {
        throw new Error('章节、草稿或选区已变化，请重新选择后生成。')
      }
    }
    const snapAsk = { instruction, detail, targetWords }
    rewriteT.run(async job => {
      job.progress({ ch })
      validate()
      if (acpGeneration) {
        const confirmed = await confirmDialog({
          title: '发送选区至 ACP Agent',
          message: `接收方为 ${acpWriting?.name}。本次发送选中文字、修改要求和当前写作规范。`,
          confirmText: '确认发送',
        })
        if (!confirmed) throw new Error('已取消发送。')
        await assertAcpWritingCurrent(acpGeneration)
      }
      const styleCtx = await styleContextForAI()
      validate()
      const data = await aiRewritePassage(snapSel, snapAsk, styleCtx, {
        signal: job.signal,
        acpText: acpGeneration ? text => acpWrite('rewrite', acpGeneration, text, { signal: job.signal }) : undefined,
      })
      job.signal.throwIfAborted()
      validate()
      rewriteOwners.set(data, owner.assertCurrent)
      return { ch, v: { data, selText: snapSel, start, end, snapshotContent: content, projectId, generation: acpGeneration } }
    })
  }

  const applyAdvice = async () => {
    const meta = rewriteView.data
    if (!meta?.data?.rewritten) { showToast('暂无有效建议可写入，请重新生成', 'info'); return }
    try {
      const assertOwner = rewriteOwners.get(meta.data)
      if (assertOwner) assertOwner()
      else if (db.getCurrentProjectId() !== meta.projectId) throw new Error('项目已切换，请回到原项目核对。')
      if (meta.generation) await assertAcpWritingCurrent(meta.generation)
      const nowRange = getSelectionRange?.()
      if (rewriteLive.current.ch !== ch || rewriteLive.current.content !== meta.snapshotContent ||
          nowRange?.start !== meta.start || nowRange?.end !== meta.end || getSelectionText?.() !== meta.selText) {
        throw new Error('章节、草稿或选区已变化，请重新选择后生成。')
      }
    } catch (error) {
      showToast(error instanceof Error ? error.message : '选区已失效，请重新生成。', 'info')
      return
    }
    onApplyAdvice?.(meta.data.rewritten, getSelectionRange?.() ?? null, resolveActiveAiMode(!!meta.generation))
  }

  // ============ 续写（2.9.2 · ③）：接本章末尾往下写 → 建议段 ============
  //
  // 与审读模式的「续写方向」（只给思路、不生成正文）**并存**，职责不同：这里生成正文。
  // 落点仍是建议段 —— 原文一字不动（颉文姬一贯立场）。
  const [contOpen, setContOpen] = useState(false)
  /** 期望续写字数（默认 800；留空＝不限）。🔴 只写进提示词，不做本地补写循环（拍板口径） */
  const [contWords, setContWords] = useState<number | undefined>(800)
  /** 作者指定的主要情节（选填） */
  const [contPlot, setContPlot] = useState('')
  const lastActionNonceRef = useRef(0)
  useEffect(() => {
    if (!actionRequest || actionRequest.nonce === lastActionNonceRef.current) return
    lastActionNonceRef.current = actionRequest.nonce
    setMode(actionRequest.mode)
    if (actionRequest.instruction && INSTRUCTIONS.includes(actionRequest.instruction)) {
      setInstruction(actionRequest.instruction)
    }
    if (actionRequest.extraRequirement !== undefined) {
      setDetail(actionRequest.extraRequirement)
    }
    if (actionRequest.beatText !== undefined) {
      setContOpen(true)
      setContPlot(actionRequest.beatText)
    }
  }, [actionRequest])
  /** 勾选的资料项 */
  const [contPicks, setContPicks] = useState<Set<string>>(() => new Set(CONT_DEFAULT_PICKS))
  /** 「章节摘要」取几章（含本章） */
  const [contSummaryCount, setContSummaryCount] = useState(3)
  /** 「前文章节」取几章（上限 5） */
  const [contPrevTextCount, setContPrevTextCount] = useState(1)
  /** 3.3.5 · 冻结的续写计划快照（确保预估与发送完全同一份，变更即失效） */
  const [contSnapshot, setContSnapshot] = useState<ContinuationSnapshot | null>(null)
  const continuationLive = useRef({ content, focusChapterId, chapterTitle, contPlot, contWords, contPicks, contSummaryCount, contPrevTextCount })
  continuationLive.current = { content, focusChapterId, chapterTitle, contPlot, contWords, contPicks, contSummaryCount, contPrevTextCount }
  /** 资料用量预览（勾选变化时防抖重算；**只读、不调模型、不烧额度**） */
  const [contPreview, setContPreview] = useState<{
    loading: boolean
    chars: number
    budget: number
    tokens: number
    budgetTokens: number
    tokenSource: TokenSource
    fits: boolean
    overflowTokens: number
    overflowChars: number
    dropped: string[]
    missingSummaries: number
    droppedPrevTexts: number
    /** 焦点章是否在叙事序里定位到（false ⇒ 只带得到设定资料，UI 要如实说明 —— 未知 ≠ 空） */
    srcFound: boolean
    items: ContinuationManifestItem[]
    warnings: string[]
  }>({
    loading: true, chars: 0, budget: 0, tokens: 0, budgetTokens: 0, tokenSource: 'heuristic-mixed',
    fits: true, overflowTokens: 0, overflowChars: 0, dropped: [], missingSummaries: 0, droppedPrevTexts: 0,
    srcFound: true, items: [], warnings: [],
  })

  const toggleContPick = (key: string) =>
    setContPicks(prev => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })

  /**
   * 🔴 只读预估：勾选或输入一变就重算「本次会带多少资料与预算」，让作者在**发请求前**就看见清单。
   *    · 防抖 350ms（连点几个勾只算一次）+ `cancelled` 守卫；
   *    · 失败就保持旧值、只收掉 loading；
   *    · 3.3.5 · B2/B3：计算词元与字符分离、记录条目清单、产出冻结快照。
   */
  useEffect(() => {
    let cancelled = false
    setContSnapshot(null)
    setContPreview(p => ({ ...p, loading: true }))
    const timer = setTimeout(() => {
      void (async () => {
        try {
          // 🔴 3.3.5 · WQ4/Package B：实际资料预算与拼装（含 const fpLen = contPicks.has('fingerprint') 与【写作文风】块）
          // 详见 buildContinuationPlan / continuationPlan.ts
          const snap = await buildContinuationPlan({
            projectId: db.getCurrentProjectId(),
            chapterId: focusChapterId ?? '',
            chapterTitle: chapterTitle ?? '',
            currentContent: content,
            plot: contPlot,
            targetWords: contWords,
            picks: contPicks,
            summaryCount: contSummaryCount,
            prevTextCount: contPrevTextCount,
            acpGeneration,
          })
          if (cancelled) return
          setContSnapshot(snap)
          const dropped = snap.manifest.entries
            .filter(e => e.scope === 'dropped' && e.reason)
            .map(e => `${e.source.ref}: ${e.reason}`)

          setContPreview({
            loading: false,
            chars: snap.tokenEstimate.inputChars,
            budget: snap.tokenEstimate.budgetChars,
            tokens: snap.tokenEstimate.inputTokens,
            budgetTokens: snap.tokenEstimate.budgetTokens,
            tokenSource: snap.tokenEstimate.tokenSource,
            fits: snap.fits,
            overflowTokens: snap.overflowTokens,
            overflowChars: snap.overflowChars,
            dropped,
            missingSummaries: snap.items.find(i => i.id === 'mat-summaries-missing') ? 1 : 0,
            droppedPrevTexts: snap.items.find(i => i.id === 'mat-prev-texts-dropped') ? 1 : 0,
            srcFound: !snap.warnings.some(w => w.includes('未能在叙事章节列表')),
            items: snap.items,
            warnings: snap.warnings,
          })
        } catch {
          if (!cancelled) setContPreview(p => ({ ...p, loading: false }))
        }
      })()
    }, 350)
    return () => { cancelled = true; clearTimeout(timer) }
  }, [contPicks, contSummaryCount, contPrevTextCount, focusChapterId, contPlot, contWords, content, chapterTitle, acpGeneration])

  const contT = useTaskRunner<ChOwned<{ text: string; dropped: string[]; snapshot: ContinuationSnapshot }>, ChProgress & { text?: string }>({
    ownerTab: 'editor', kind: 'jiewenji-continue', title: '颉文姬 · 续写',
    writes: ['chapters'], // 续写最终以建议段写进正文
  })

  const contTask = contT.task
  const contOwned = taskChapter(contTask) === ch
  const contDone = contTask?.status === 'done' && contTask.result?.ch === ch
  const contProg = contOwned ? (contTask?.progress as (ChProgress & { text?: string }) | null) : null
  const cont: { loading: boolean; text: string; dropped: string[]; error?: string } = {
    loading: contT.running && contOwned,
    text: contDone ? (contTask?.result?.v.text ?? '') : (contT.running && contOwned ? (contProg?.text ?? '') : ''),
    dropped: contDone ? (contTask?.result?.v.dropped ?? []) : [],
    error: contTask?.status === 'failed' && contOwned ? (contT.error || undefined) : undefined,
  }

  const runContinuation = () => {
    if (isAiAssistOnly() || !writingReady || contT.running) { if (isAiAssistOnly()) showToast(AI_ASSIST_ONLY_HINT, 'info'); return }
    const curPid = db.getCurrentProjectId()
    // 3.3.5 · B3 发送前核对冻结快照：若自预估后正文、章节或勾选项被篡改，拒绝盲目发送旧清单
    const validation = validateContinuationSnapshot(contSnapshot, {
      projectId: curPid,
      chapterId: focusChapterId ?? '',
      currentContent: content,
      plot: contPlot,
      targetWords: contWords,
      picks: contPicks,
      summaryCount: contSummaryCount,
      prevTextCount: contPrevTextCount,
    })
    if (!validation.valid || !contSnapshot) {
      showToast(validation.reason || '资料清单已失效，请重新确认', 'info')
      return
    }

    const snap = contSnapshot
    if (snap.acpGeneration !== acpGeneration) {
      showToast('模型或 ACP Agent 已变化，请重新核对资料清单。', 'info')
      return
    }
    const owner = captureOwnedOperation(curPid)
    continuationOwners.set(snap.id, owner.assertCurrent)
    showToast('颉文姬续写已启动，会接在本章末尾往下写；篇幅较大时耗时较久，并非卡死', 'info')
    contT.run(async job => {
      job.progress({ ch, text: '' })
      if (snap.acpGeneration) {
        const confirmed = await confirmDialog({
          title: '发送续写资料至 ACP Agent',
          message: `接收方为 ${acpWriting?.name}。本次发送章节标题、正文末尾、续写要求和清单中实际带入的资料。`,
          confirmText: '确认发送',
        })
        if (!confirmed) throw new Error('已取消发送。')
        await assertAcpWritingCurrent(snap.acpGeneration)
      }
      owner.assertCurrent()
      const refreshed = await buildContinuationPlan({
        projectId: snap.projectId, chapterId: snap.chapterId, chapterTitle: snap.chapterTitle,
        currentContent: content, plot: snap.inputs.plot, targetWords: snap.inputs.targetWords,
        picks: new Set(snap.inputs.picks), summaryCount: snap.inputs.summaryCount, prevTextCount: snap.inputs.prevTextCount,
        acpGeneration: snap.acpGeneration,
      })
      owner.assertCurrent()
      const live = continuationLive.current
      const stillValid = validateContinuationSnapshot(snap, {
        projectId: db.getCurrentProjectId(), chapterId: live.focusChapterId ?? '', currentContent: live.content,
        plot: live.contPlot, targetWords: live.contWords, picks: live.contPicks,
        summaryCount: live.contSummaryCount, prevTextCount: live.contPrevTextCount,
      })
      if (!stillValid.valid || live.chapterTitle !== snap.chapterTitle) throw new Error(stillValid.reason || '章节已变化，请重新确认')
      if (refreshed.blocksText !== snap.blocksText || refreshed.promptText !== snap.promptText || refreshed.messages[0].content !== snap.messages[0].content ||
          !sameContinuationProvider(refreshed, snap) || JSON.stringify(refreshed.items) !== JSON.stringify(snap.items)) {
        throw new Error('资料或模型已变化，请重新打开续写并确认发送清单。')
      }
      const wantSummaries = snap.inputs.picks.includes('summaries')
      const wantPrevTexts = snap.inputs.picks.includes('prev-texts')
      if (wantSummaries || wantPrevTexts) {
        const src = await getContinuationSources(focusChapterId ?? '', {
          summaryCount: wantSummaries ? snap.inputs.summaryCount : 0,
          prevTextCount: wantPrevTexts ? snap.inputs.prevTextCount : 0,
        })
        const gap = checkContinuationFocus(src.found)
        if (gap) throw new Error(formatGap(gap))
      }
      owner.assertCurrent()
      const beforeSend = continuationLive.current
      const check = validateContinuationSnapshot(snap, {
        projectId: db.getCurrentProjectId(), chapterId: beforeSend.focusChapterId ?? '', currentContent: beforeSend.content,
        plot: beforeSend.contPlot, targetWords: beforeSend.contWords, picks: beforeSend.contPicks,
        summaryCount: beforeSend.contSummaryCount, prevTextCount: beforeSend.contPrevTextCount,
      })
      if (!check.valid || (beforeSend.chapterTitle ?? '') !== snap.chapterTitle) throw new Error(check.reason || '章节已变化，请重新确认')
      let lastFlush = 0
      let buf = ''
      const res = await executeContinuationWithSnapshot(snap, {
        signal: job.signal,
        onToken: delta => {
          buf += delta
          const now = Date.now()
          if (now - lastFlush < 150) return
          lastFlush = now
          job.progress({ ch, text: buf })
        },
      })
      const droppedReasons = snap.manifest.entries
        .filter(e => e.scope === 'dropped' && e.reason)
        .map(e => e.reason as string)
      owner.assertCurrent()
      return { ch, v: { text: res.text, dropped: droppedReasons, snapshot: snap } }
    })
  }

  const applyContinuation = async () => {
    if (!cont.text.trim()) { showToast('暂无可写入的续写内容，请先让颉文姬续写', 'info'); return }
    const resultSnapshot = contDone ? contTask?.result?.v.snapshot : undefined
    if (resultSnapshot) {
      try {
        const assertOwner = continuationOwners.get(resultSnapshot.id)
        if (assertOwner) assertOwner()
        if (resultSnapshot.acpGeneration) await assertAcpWritingCurrent(resultSnapshot.acpGeneration)
        if (assertOwner) assertOwner()
      } catch {
        showToast('项目或存储空间已变化，请复制内容并重新核对。', 'error')
        return
      }
      const live = continuationLive.current
      if (db.getCurrentProjectId() !== resultSnapshot.projectId || (live.focusChapterId ?? '') !== resultSnapshot.chapterId) {
        showToast('项目或章节已切换，请回到原章节核对续写。', 'error')
        return
      }
      void verifyAndApplyContinuation({
        snapshot: resultSnapshot,
        generatedText: cont.text,
        currentContent: live.content,
        onApplyAdvice: (txt, sel) => onApplyAdvice?.(txt, sel, resolveActiveAiMode(!!resultSnapshot.acpGeneration)),
      }).then(res => {
        if (res.conflict) {
          showToast(res.reason ?? '检测到正文在生成期间已被改动，已将续写保存为候选审阅', 'info')
        }
      }).catch(err => {
        console.error('[applyContinuation] 写入建议段失败:', err)
        showToast('采纳续写建议失败，请重试', 'error')
      })
      return
    }
    showToast('无法确认这份续写的原始上下文，请复制内容并手动核对。', 'error')
  }

  // ============ 审读：编辑意见 / OOC / 续写方向 / 爽点毒点 / 黄金三章 ============
  const revT = useTaskRunner<ChOwned<ChapterReview>, ChProgress>({ ownerTab: 'editor', kind: 'jiewenji-review', title: '颉文姬 · 章节编辑意见' })
  const oocT = useTaskRunner<ChOwned<OocFinding[]>, ChProgress>({ ownerTab: 'editor', kind: 'jiewenji-ooc', title: '颉文姬 · OOC 人设检查' })
  const advT = useTaskRunner<ChOwned<ContinuationAdvice>, ChProgress>({ ownerTab: 'editor', kind: 'jiewenji-advice', title: '颉文姬 · 续写方向' })
  const pleaT = useTaskRunner<ChOwned<PleasureReport>, ChProgress>({ ownerTab: 'editor', kind: 'jiewenji-pleasure', title: '颉文姬 · 爽点毒点检查' })
  const openT = useTaskRunner<ChOwned<OpeningReport>, ChProgress>({ ownerTab: 'editor', kind: 'jiewenji-opening', title: '颉文姬 · 黄金三章检查' })

  const rev: { loading: boolean; data?: ChapterReview; error?: string } = chapterOwned(revT, ch)
  const ooc: { loading: boolean; data?: OocFinding[]; error?: string } = chapterOwned(oocT, ch)
  const adv: { loading: boolean; data?: ContinuationAdvice; error?: string } = chapterOwned(advT, ch)
  const plea: { loading: boolean; data?: PleasureReport; error?: string } = chapterOwned(pleaT, ch)
  const open: { loading: boolean; data?: OpeningReport; error?: string } = chapterOwned(openT, ch)

  const runReview = () => {
    if (!writingReady || revT.running) return
    const generation = acpGeneration
    const agentName = acpWriting?.name ?? 'ACP Agent'
    showToast('AI 审读已启动，耗时 30–90 秒属正常，并非卡死，请耐心等待', 'info')
    revT.run(async job => {
      job.progress({ ch })
      const owner = captureOwnedOperation(db.getCurrentProjectId())
      const acpText = generation
        ? acpStructuredText({ task: 'review', generation, agentName, signal: job.signal, assertCurrent: () => {
          owner.assertCurrent()
          assertReportDraft('content')
        }, ask: confirmDialog })
        : undefined
      const ctx = await buildProjectContext({ budget: await writerBudgetFor('jiewenji-review'), focusChapterId })
      owner.assertCurrent()
      const v = await aiChapterReview(ctx.text, content, { signal: job.signal, acpText })
      owner.assertCurrent()
      return { ch, v }
    })
  }
  const runOoc = () => {
    if (!writingReady || oocT.running) return
    const generation = acpGeneration
    const agentName = acpWriting?.name ?? 'ACP Agent'
    oocT.run(async job => {
      job.progress({ ch })
      const owner = captureOwnedOperation(db.getCurrentProjectId())
      const acpText = generation
        ? acpStructuredText({ task: 'ooc', generation, agentName, signal: job.signal, assertCurrent: () => {
          owner.assertCurrent()
          assertReportDraft('content')
        }, ask: confirmDialog })
        : undefined
      const ctx = await buildProjectContext({ budget: await writerBudgetFor('jiewenji-ooc'), focusChapterId })
      owner.assertCurrent()
      // WQ1-3：未完整完成（解析失败/截断/取消）一律抛出，让任务中心显示原因；
      // 不再把失败假装成"没人 OOC"（空数组曾是三种语义混一起）
      const r = await aiOocCheckWithStatus(ctx.text, content, { signal: job.signal, acpText })
      owner.assertCurrent()
      if (r.state !== 'completed') {
        const n = r.result?.data?.length ?? 0
        throw new Error(`OOC 检查未完整完成（${r.errorCode ?? r.state}）${n ? `，已收到 ${n} 处仅供参考` : ''}，请重试或更换模型`)
      }
      return { ch, v: r.result?.data ?? [] }
    })
  }
  const runAdvice = () => {
    if (!writingReady || advT.running) return
    const generation = acpGeneration
    const agentName = acpWriting?.name ?? 'ACP Agent'
    advT.run(async job => {
      job.progress({ ch })
      const owner = captureOwnedOperation(db.getCurrentProjectId())
      const acpText = generation
        ? acpStructuredText({ task: 'advice', generation, agentName, signal: job.signal, assertCurrent: () => {
          owner.assertCurrent()
          assertReportDraft('content')
        }, ask: confirmDialog })
        : undefined
      const ctx = await buildProjectContext({ budget: await writerBudgetFor('jiewenji-advice'), focusChapterId })
      owner.assertCurrent()
      const v = await aiContinuationAdvice(ctx.text, content, { signal: job.signal, acpText })
      owner.assertCurrent()
      return { ch, v }
    })
  }
  const runPleasure = () => {
    if (!writingReady || pleaT.running) return
    const generation = acpGeneration
    const agentName = acpWriting?.name ?? 'ACP Agent'
    pleaT.run(async job => {
      job.progress({ ch })
      const owner = captureOwnedOperation(db.getCurrentProjectId())
      const acpText = generation
        ? acpReportText({ task: 'pleasure', generation, agentName, signal: job.signal, assertCurrent: () => {
          owner.assertCurrent()
          assertReportDraft('content')
        }, ask: confirmDialog })
        : undefined
      const ctx = await buildProjectContext({ budget: await writerBudgetFor('jiewenji-pleasure'), focusChapterId })
      owner.assertCurrent()
      const v = await aiPleasureCheck(ctx.text, content, { signal: job.signal, acpText })
      owner.assertCurrent()
      return { ch, v }
    })
  }
  const runOpening = () => {
    if (!writingReady || openT.running) return
    const generation = acpGeneration
    const agentName = acpWriting?.name ?? 'ACP Agent'
    openT.run(async job => {
      job.progress({ ch })
      const owner = captureOwnedOperation(db.getCurrentProjectId())
      const acpText = generation
        ? acpReportText({ task: 'opening', generation, agentName, signal: job.signal, assertCurrent: () => {
          owner.assertCurrent()
          assertReportDraft('openingText')
        }, ask: confirmDialog })
        : undefined
      const ctx = await buildProjectContext({ budget: await writerBudgetFor('jiewenji-opening'), focusChapterId })
      owner.assertCurrent()
      const v = await aiOpeningCheck(ctx.text, openingText ?? content, { signal: job.signal, acpText })
      owner.assertCurrent()
      // 3.7.0 · 复核补：把「一句话定调」存进项目（体检页据此引用原话；失败不影响检查结果）
      await saveOpeningSnapshot(owner.projectId, v.report, { chapterId: ch, owner })
      return { ch, v }
    })
  }

  // ============ 简报：开写前本章待办（v1.6.1） ============
  const briefT = useTaskRunner<ChOwned<BriefingReport>, ChProgress>({ ownerTab: 'editor', kind: 'jiewenji-brief', title: '颉文姬 · 本章写作简报' })
  const brief: { loading: boolean; data?: BriefingReport; error?: string } = chapterOwned(briefT, ch)
  const runBrief = () => {
    if (!writingReady || briefT.running) return
    showToast('AI 简报已启动，耗时 30–90 秒属正常，并非卡死，请耐心等待', 'info')
    const generation = acpGeneration
    const agentName = acpWriting?.name ?? 'ACP Agent'
    briefT.run(async job => {
      job.progress({ ch })
      const owner = captureOwnedOperation(db.getCurrentProjectId())
      const acpText = generation
        ? acpReportText({ task: 'briefing', generation, agentName, signal: job.signal, assertCurrent: () => {
          owner.assertCurrent()
          assertReportDraft('content')
        }, ask: confirmDialog })
        : undefined
      const ctx = await buildProjectContext({ budget: await writerBudgetFor('jiewenji-brief'), focusChapterId })
      owner.assertCurrent()
      const v = await aiBriefing(ctx.text, content, { signal: job.signal, acpText })
      owner.assertCurrent()
      return { ch, v }
    })
  }

  const aiBtnCls = 'w-full flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-12 border transition-colors disabled:opacity-45 disabled:cursor-not-allowed'
  const scoreCls = (s: number) => (s >= 75 ? 'bg-success/15 text-success border-success/30' : s >= 60 ? 'bg-amber/15 text-amber border-amber/30' : 'bg-danger/15 text-danger border-danger/30')

  return {
    ...props,
    aiReady, writingReady, acpWriting, spriteOn, setSpriteOn, toggleSprite, mode, setMode, diagMode, setDiagMode, diag, runDiag,
    proofs, propsRunning, runProofread, stopProofread, replaceOne,
    ledger, ledgerPicked, setLedgerPicked, ledgerSaving, runLedger, setLedgerTargetTab, commitLedger, jumpToEntry,
    post, postPicked, setPostPicked, postSaving, runPost, commitPost, impacts, dismissImpact, suggests, dismissSuggestion, loadImpacts,
    selText, instruction, setInstruction, detail, setDetail, targetWords, setTargetWords, rewrite, runRewrite, applyAdvice,
    contOpen, setContOpen, contWords, setContWords, contPlot, setContPlot, contPicks, toggleContPick,
    contSummaryCount, setContSummaryCount, contPrevTextCount, setContPrevTextCount, contPreview, contSnapshot, cont, runContinuation, applyContinuation,
    rev, ooc, adv, plea, open, runReview, runOoc, runAdvice, runPleasure, runOpening,
    brief, runBrief, aiBtnCls, scoreCls,
  }
}

export type JieWenJiModel = ReturnType<typeof useJieWenJiModel>
