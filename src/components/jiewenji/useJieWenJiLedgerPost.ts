/**
 * 颉文姬 · 设定补登与章后整理（从 `useJieWenJiModel.ts` 拆出的，2026-11-28 · 3.8.0 拆分收尾）。
 *
 * 两条链路共用同一套纪律：AI 只抽候选，是否已登记由 settingLedger 做确定性比对，
 * 写库一律在作者逐条勾选之后；任务归属键（chapterId）不匹配就当没跑过。
 *
 * 🔴 任务在任务中心执行，切页签不中止；这里只做「任务状态 → 本地列表」的按引用同步。
 * 🔴 章后整理落库后打「未来章待重审」标是旁路，失败静默，不影响已完成的写入。
 */
import { useEffect, useRef, useState } from 'react'
import * as db from '@/lib/db'
import {
  aiExtractSettingEntities,
} from '@/lib/ai/aiTasks'
import { loadRegistry, classify, commitEntities, CARD_TABS, type LedgerItem } from '@/lib/settings/settingLedger'
import { collectPostProcess, applyPostProcess, type PostProcessItem } from '@/lib/outline/chapterPostProcess'
import {
  readImpact, clearImpact, analyzeChapterFutureImpact, readReviewSuggestions, clearReviewSuggestions,
  type ImpactMark, type ReviewSuggestion,
} from '@/lib/outline/futureImpact'
import { markChapterFinishStep } from '@/lib/editor/chapterFinishCheck'
import { useTaskRunner, taskChapter, updateTaskResult, type ChOwned, type ChProgress } from '@/lib/ai/aiTaskCenter'
import { captureOwnedOperation } from '@/lib/storage/ownedOperation'
import { acpStructuredText } from '@/lib/agentHost/acpStructured'
import { resolveActiveAiMode } from '@/lib/ai/aiOrigin'
import type { AiModeTag } from '@/lib/types'
import { confirmDialog, showToast } from '@/components/dialogs/dialogs'

type Args = {
  writingReady: boolean
  content: string
  ch: string
  chapterTitle?: string
  mode: string
  acpGeneration?: string
  acpWritingName?: string
  assertReportDraft: (source: 'content' | 'openingText' | 'summary') => void
  onLedgerCommitted?: (created: number) => void
}

export function useJieWenJiLedgerPost({
  writingReady, content, ch, chapterTitle, mode, acpGeneration, acpWritingName, assertReportDraft, onLedgerCommitted,
}: Args) {
  const agentName = acpWritingName ?? 'ACP Agent'

  // ============ 补登：本章新增设定实体 ============
  // AI 只负责「从正文抽候选」，是否已登记一律交给 settingLedger 做确定性比对。
  const ledgerT = useTaskRunner<ChOwned<LedgerItem[]>, ChProgress>({
    ownerTab: 'editor', kind: 'jiewenji-ledger', title: '颉文姬 · 设定补登抽取',
    writes: ['settings'], // 抽出的实体最终会补登进设定表
  })
  const [ledger, setLedger] = useState<{
    loading: boolean; items: LedgerItem[]; error: string; scannedAt: number
  }>({ loading: false, items: [], error: '', scannedAt: 0 })
  /** 勾选准备补登的条目 key（默认只勾「待补登」） */
  const [ledgerPicked, setLedgerPicked] = useState<Set<string>>(new Set())
  const [ledgerSaving, setLedgerSaving] = useState(false)
  const ledgerOriginRef = useRef<AiModeTag>('api')
  const postOriginRef = useRef<AiModeTag>('api')

  /** 任务状态 → `ledger`（只在任务引用变化时写；items 之后可被作者就地改写归属） */
  const lastLedgerTask = useRef<{ task: unknown; ch: string }>({ task: null, ch: '' })
  const selfLedgerRef = useRef<LedgerItem[] | null>(null)
  useEffect(() => {
    const task = ledgerT.task
    const sig = lastLedgerTask.current
    if (sig.task === task && sig.ch === ch) return
    lastLedgerTask.current = { task, ch }
    // 4.1.7：跳过自己刚回写的结果，避免重弹空列表 toast 或重置勾选
    if (task?.status === 'done' && task.result?.v && task.result.v === selfLedgerRef.current) return
    // 🔴 归属键：不是本章的任务 ⇒ 补登结果当空（换章后不列出上一章抽出的实体）
    if (!task || taskChapter(task) !== ch) {
      setLedger({ loading: false, items: [], error: '', scannedAt: 0 }); setLedgerPicked(new Set()); return
    }
    if (task.status === 'running') { setLedger({ loading: true, items: [], error: '', scannedAt: 0 }); return }
    if (task.status === 'done') {
      const items = task.result?.v ?? []
      // 默认只勾「待补登」：已登记和疑似重复不该被重复写入
      setLedger({ loading: false, items, error: '', scannedAt: Date.now() })
      setLedgerPicked(new Set(items.filter(i => i.status === 'new').map(i => i.key)))
      if (items.length === 0) showToast('本章没有抽出需要登记的设定实体', 'success')
      return
    }
    if (task.status === 'failed') { setLedger({ loading: false, items: [], error: task.error, scannedAt: 0 }); return }
    // 已中止：保留原有条目，仅收掉 loading
    setLedger(s => ({ ...s, loading: false }))
  }, [ledgerT.task, ch])

  const runLedger = () => {
    if (!writingReady || ledgerT.running) return
    if (!content.trim()) { showToast('本章正文还是空的，没有可抽取的内容', 'info'); return }
    const title = chapterTitle ?? ''
    const generation = acpGeneration
    ledgerOriginRef.current = resolveActiveAiMode(!!generation)
    ledgerT.run(async job => {
      job.progress({ ch })
      const owner = captureOwnedOperation(db.getCurrentProjectId())
      // ACP 只负责「抽出候选」，是否已登记仍由 settingLedger 做确定性比对 ——
      // 所以这里不需要在发送时就声明会写库，落库仍是作者逐条勾选后的事。
      const acpText = generation
        ? acpStructuredText({ task: 'extract', generation, agentName, signal: job.signal, assertCurrent: () => {
          owner.assertCurrent()
          assertReportDraft('content')
        }, ask: confirmDialog })
        : undefined
      const entities = await aiExtractSettingEntities(content, title, { signal: job.signal, acpText })
      owner.assertCurrent()
      const reg = await loadRegistry()
      return { ch, v: classify(entities, reg) }
    })
  }

  /** 人物专用：改一下要归入哪张角色卡（AI 只是建议，作者说了算） */
  const setLedgerTargetTab = (key: string, tabId: string) => {
    const nextItems = ledger.items.map(i => (i.key === key ? { ...i, targetTabId: tabId } : i))
    setLedger(s => ({ ...s, items: nextItems }))
    const tk = ledgerT.task
    if (tk && tk.status === 'done' && taskChapter(tk) === ch && tk.result) {
      selfLedgerRef.current = nextItems
      updateTaskResult<ChOwned<LedgerItem[]>>(tk.id, { ch: tk.result.ch, v: nextItems })
    }
  }

  const commitLedger = async () => {
    const picked = ledger.items.filter(i => ledgerPicked.has(i.key) && i.status === 'new')
    if (picked.length === 0 || ledgerSaving) return
    setLedgerSaving(true)
    try {
      // 3.2.0 · WT2：补登落点按有效模板解析（作者改名/同义自建字段后仍写对字段）；4.0.2：带上抽取模式来源
      const r = await commitEntities(picked, chapterTitle ?? '', { pid: db.getCurrentProjectId(), aiOrigin: ledgerOriginRef.current })
      if (r.created > 0) {
        showToast(`已补登 ${r.created} 条设定，去对应表里补完细节即可${r.failed.length ? `（${r.failed.length} 条失败）` : ''}`, 'success')
        onLedgerCommitted?.(r.created)
        // 重新比对：刚写入的条目应变为「已登记」，并回写任务中心防止切页签/重开后复活为待补登
        const reg = await loadRegistry()
        const nextItems = classify(ledger.items, reg)
        setLedger(s => ({ ...s, items: nextItems }))
        setLedgerPicked(new Set())
        const tk = ledgerT.task
        if (tk && tk.status === 'done' && taskChapter(tk) === ch && tk.result) {
          selfLedgerRef.current = nextItems
          updateTaskResult<ChOwned<LedgerItem[]>>(tk.id, { ch: tk.result.ch, v: nextItems })
        }
      } else if (r.failed.length > 0) {
        showToast(`补登失败：${r.failed.join('、')}`, 'error')
      }
    } catch (e) {
      showToast('补登失败：' + (e instanceof Error ? e.message : String(e)), 'error')
    } finally {
      setLedgerSaving(false)
    }
  }

  /** 跳到已登记条目所在页签核对（角色卡没有行高亮机制，只跳页签） */
  const jumpToEntry = (tabId: string, rowId?: string) => {
    const isCard = (CARD_TABS as readonly string[]).includes(tabId)
    window.dispatchEvent(new CustomEvent('yfe:navigate', {
      detail: isCard || !rowId ? tabId : { tabId, rowId },
    }))
  }

  // ============ 章后整理（3.0 · W2-1）：四类变化 + 未来影响 ============
  // 与「补登」的分工：「补登」只管设定实体（事实）；这里一次过四类，
  // 并显示「未来计划已被上游变化波及」的标记（章纲里本章之后的条目）。
  const postT = useTaskRunner<ChOwned<PostProcessItem[]>, ChProgress>({
    ownerTab: 'editor', kind: 'jiewenji-post', title: '颉文姬 · 章后整理',
    writes: ['settings'], // 采纳后写入设定表 / 角色卡 / 章节总表
  })
  const [post, setPost] = useState<{
    loading: boolean; items: PostProcessItem[]; error: string; scannedAt: number
  }>({ loading: false, items: [], error: '', scannedAt: 0 })
  /** 勾选待整理的条目 key（默认勾「有变化」与「未登记」两类） */
  const [postPicked, setPostPicked] = useState<Set<string>>(new Set())
  const [postSaving, setPostSaving] = useState(false)
  /** 未来影响标记：章纲里「本章之后」的计划被上游变化波及 */
  const [impacts, setImpacts] = useState<ImpactMark[]>([])
  /** 3.7.0 · W1：总纲 / 卷纲变更波及的**已写章**——只列「建议复核」，不打标 */
  const [suggests, setSuggests] = useState<ReviewSuggestion[]>([])

  const loadImpacts = () => {
    readImpact().then(setImpacts).catch(() => setImpacts([]))
    readReviewSuggestions().then(setSuggests).catch(() => setSuggests([]))
  }
  useEffect(() => { if (mode === 'post') loadImpacts() }, [mode])

  /** 任务状态 → `post`（只在任务引用变化时写；与 ledger 同一套「归属键」纪律） */
  const lastPostTask = useRef<{ task: unknown; ch: string }>({ task: null, ch: '' })
  const selfPostRef = useRef<PostProcessItem[] | null>(null)
  useEffect(() => {
    const task = postT.task
    const sig = lastPostTask.current
    if (sig.task === task && sig.ch === ch) return
    lastPostTask.current = { task, ch }
    // 4.1.7：跳过自己刚回写的结果，避免清空最后一条时重弹空列表 toast 或重置未勾选条目
    if (task?.status === 'done' && task.result?.v && task.result.v === selfPostRef.current) return
    if (!task || taskChapter(task) !== ch) {
      setPost({ loading: false, items: [], error: '', scannedAt: 0 }); setPostPicked(new Set()); return
    }
    if (task.status === 'running') { setPost({ loading: true, items: [], error: '', scannedAt: 0 }); return }
    if (task.status === 'done') {
      const items = task.result?.v ?? []
      setPost({ loading: false, items, error: '', scannedAt: Date.now() })
      setPostPicked(new Set(items.filter(i => i.status === 'changed' || i.status === 'new').map(i => i.key)))
      if (items.length === 0) showToast('本章没有需要整理的条目', 'success')
      return
    }
    if (task.status === 'failed') { setPost({ loading: false, items: [], error: task.error, scannedAt: 0 }); return }
    setPost(s => ({ ...s, loading: false }))
  }, [postT.task, ch])

  const runPost = () => {
    if (!writingReady || postT.running) return
    if (!content.trim()) { showToast('本章正文还是空的，没有可整理的内容', 'info'); return }
    if (!ch) { showToast('没有定位到当前章节，请重新打开这一章', 'info'); return }
    const title = chapterTitle ?? ''
    const generation = acpGeneration
    postOriginRef.current = resolveActiveAiMode(!!generation)
    postT.run(async job => {
      job.progress({ ch })
      const owner = captureOwnedOperation(db.getCurrentProjectId())
      // 一次整理会连做两次 AI 调用（变化候选 + 设定实体）：共用同一个 acpText，
      // askOnce 保证作者只授权一次；写入仍要逐条勾选后由 applyPostProcess 执行。
      const acpText = generation
        ? acpStructuredText({
          task: 'changes', generation, agentName, signal: job.signal, askOnce: true,
          assertCurrent: () => {
            owner.assertCurrent()
            assertReportDraft('content')
          },
          ask: confirmDialog,
        })
        : undefined
      // 🔴 用**编辑器里的最新正文**（作者可能还没保存），不读库里的滞后版本
      const report = await collectPostProcess(
        { chapterId: ch, content, chapterTitle: title },
        {
          signal: job.signal,
          // 3.2.0 · WQ7：编辑器助手的后处理**没有父任务**，如实标成独立调用 ——
          // 否则它会被算到「当时恰好有唯一在跑任务」的账上（统计与重试次数都会虚高）。
          request: { scope: 'independent' },
          ...(acpText ? { acpText } : {}),
        },
      )
      owner.assertCurrent()
      return { ch, v: report.items }
    })
  }

  /** 采纳：只落库勾选且**可落库**的条目（`registered` 表示无变化，不该写） */
  const commitPost = async () => {
    const picked = post.items.filter(i => postPicked.has(i.key) && i.status !== 'registered' && i.status !== 'unregistered')
    if (picked.length === 0 || postSaving || !ch) return
    setPostSaving(true)
    try {
      const r = await applyPostProcess(
        { chapterId: ch, content, chapterTitle: chapterTitle ?? '' }, picked, 0, postOriginRef.current,
      )
      if (r.created > 0) {
        showToast(`已整理 ${r.created} 条${r.failed.length ? `（${r.failed.length} 条失败）` : ''}`, 'success')
        if (r.warnings?.length) showToast(r.warnings.join('；'), 'info')
        onLedgerCommitted?.(r.created)
      } else if (r.failed.length > 0) {
        showToast(`整理失败：${r.failed.join('、')}`, 'error')
      }
      // 落库过的条目从列表移除（不重扫 —— 重扫要多烧一次 AI，而这批作者已确认过）
      /**
       * 3.7.0 · W1：兑现 futureImpact 旧注释承诺 —— 整理确认入库后打「未来章待重审」标。
       * 此路径**不经 changeBus**（applyPostProcess 内部多次写，逐条发射会风暴）。
       * 打标是旁路：失败静默，绝不影响已经完成的整理写入。
       */
      if (r.created > 0) {
        markChapterFinishStep(db.getCurrentProjectId(), ch, 'post', content.length)
        void analyzeChapterFutureImpact(ch, '章后整理', captureOwnedOperation(db.getCurrentProjectId()))
          .then(() => loadImpacts()).catch(() => undefined)
      }
      const failedSet = new Set(r.failed)
      const didFail = (i: PostProcessItem) =>
        failedSet.has(i.label) ||
        (i.kind === 'entity' && !!i.raw && failedSet.has((i.raw as { name?: string }).name ?? '')) ||
        failedSet.has(i.key)
      const done = new Set(picked.filter(i => !didFail(i)).map(i => i.key))
      const nextItems = post.items.filter(i => !done.has(i.key))
      setPost(s => ({ ...s, items: nextItems }))
      setPostPicked(prev => new Set([...prev].filter(k => !done.has(k))))
      // 4.1.7：回写任务中心，避免切页签或关闭重开后已整理入库条目复活重复写入
      const tk = postT.task
      if (tk && tk.status === 'done' && taskChapter(tk) === ch && tk.result) {
        selfPostRef.current = nextItems
        updateTaskResult<ChOwned<PostProcessItem[]>>(tk.id, { ch: tk.result.ch, v: nextItems })
      }
    } catch (e) {
      showToast('章后整理写入失败：' + (e instanceof Error ? e.message : String(e)), 'error')
    } finally {
      setPostSaving(false)
    }
  }

  /** 作者处理完某章的未来计划后清掉它的标记 */
  const dismissImpact = async (chapterNo: number) => {
    await clearImpact(chapterNo)
    loadImpacts()
  }

  /** 3.7.0 · W1：作者看过「已写章建议复核」后清掉（不传章号 = 全清） */
  const dismissSuggestion = async (chapterNo?: number) => {
    await clearReviewSuggestions(chapterNo)
    loadImpacts()
  }
  return {
    ledger, ledgerPicked, setLedgerPicked, ledgerSaving, runLedger, setLedgerTargetTab, commitLedger, jumpToEntry,
    post, postPicked, setPostPicked, postSaving, runPost, commitPost, impacts, dismissImpact, suggests, dismissSuggestion, loadImpacts,
  }
}
