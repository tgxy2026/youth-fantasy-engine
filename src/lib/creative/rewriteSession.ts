/**
 * 整章改写会话（从 `creativeSession.ts` 拆出的，2026-11-28 · 3.8.0 拆分收尾）。
 *
 * 【为什么拆】`creativeSession.ts` 在 3.8.0 收官后仍有 1079 行。整章改写（润色 / 扩写 /
 *   精简 / 改写）是一整条独立子链路：取候选章 → 预算 → 流式生成 → 异常保护 → 登记候选 →
 *   写回正文 / 丢弃。它只读写同一份模块级会话快照，与「创意写作编排」没有调用关系。
 *
 * 【为什么用 host 注入而不是直接 import】本文件在 lib 层，若反过来 import `creativeSession`
 *   就会形成循环依赖（importCycles 闸会红，浏览器里还可能 TDZ）。所以由 `creativeSession`
 *   在模块初始化时把「快照读写 / 提示 / 绑项目 / ACP 发送器 / 运行项目」这五个端口装进来。
 *
 * 🔴 搬动时逐条保住的红线：
 *   · 改写与创作互斥（同一时刻只跑一个长任务）；跑之前必须 `bindProject()`；
 *   · 流式 text 每 120ms 节流刷新，**跑完必须把 running 置回 false**（否则界面永远转圈）；
 *   · 可疑结果（与期望字数差距过大）锁住替换、且**不登记候选**；
 *   · 候选必须「先登记、再放开替换按钮」；应用 / 丢弃都要同步候选状态；
 *   · 中止判定走 `isCancelled`，不要用 message 正则（会把真失败盖成 info）。
 */
import {
  aiRewriteChapter,
  CHAPTER_REWRITE_META,
  type ChapterRewriteAction,
} from '@/lib/ai/aiTasks'
import {
  applyChapterRewrite,
  expectedRewriteWords,
  isSuspectRewrite,
  listRewriteCandidates,
} from '@/lib/editor/chapterRewrite'
import { countWords } from '@/lib/editor/textStats'
import { isCancelled } from '@/lib/ai'
import { chapterFingerprint } from '@/lib/ai/aiRunLedger'
import { checkRewriteTarget, formatGap } from '@/lib/audit/evidenceGate'
import { AI_ASSIST_ONLY_HINT, isAiAssistOnly } from '@/lib/ai/aiModePolicy'
import {
  createAttemptBudget, isRequestBudgetExhausted, ONE_SHOT_ATTEMPT_BUDGET, REWRITE_ATTEMPT_BUDGET,
} from '@/lib/ai/requestLedger'
import { recordRewriteCandidate, markCandidateApplied, markCandidateDiscarded } from '@/lib/revision/candidateIntake'
import { extractAndCommitSettings } from '@/lib/outline/autoContinue'
import type { CreativeAcpTask, CreativeAcpText } from '@/lib/ai/aiWorkflow'
import * as db from '@/lib/db'
import type { CreativeNotice, CreativeSession } from './sessionTypes'

/** 与 `creativeSession.ts` 的同名类型结构一致（不跨模块 import，避免循环依赖） */
export type CreativeAcpTextFor = (task: CreativeAcpTask, signal?: AbortSignal) => CreativeAcpText | null

export interface RewriteHost {
  getSnap: () => CreativeSession
  set: (patch: Partial<CreativeSession>) => void
  notice: (text: string, kind?: CreativeNotice['kind']) => void
  bindProject: () => Promise<void>
  getAcpTextFor: () => CreativeAcpTextFor | null
  getRunProjectId: () => string | null
  setRunProjectId: (id: string | null) => void
}

let host: RewriteHost | null = null

/** 由 `creativeSession.ts` 在模块初始化时调用（只装一次） */
export function installRewriteHost(next: RewriteHost) {
  host = next
}

function H(): RewriteHost {
  if (!host) throw new Error('rewriteSession 的宿主端口尚未装配')
  return host
}

let rewriteCtl: AbortController | null = null

/**
 * 对已有某一章跑整章改写。
 *
 * 与「创作」互斥（同一时刻只跑一个长任务）—— 两者都在花额度，同时跑只会互相抢模型。
 */
export async function startChapterRewrite(p: {
  chapterId: string
  action: ChapterRewriteAction
  requirement: string
  /** 来自检查报告时带上载荷 id（3.6.0 · 审计项 12；手填要求时为空） */
  checkPayloadIds?: string[]
  words: number
}) {
  if (H().getSnap().running || H().getSnap().rewrite?.running) return
  if (isAiAssistOnly()) { H().notice(AI_ASSIST_ONLY_HINT, 'info'); return }
  await H().bindProject()
  // 🔴 改写同样是"跑在某个项目里"的任务：它也会登记候选、写正文（见 B 档待办）
  H().setRunProjectId(db.getCurrentProjectId() ?? '')
  let cands: Awaited<ReturnType<typeof listRewriteCandidates>>
  try {
    cands = await listRewriteCandidates()
  } catch (e) {
    H().notice('读不到章节列表：' + (e instanceof Error ? e.message : String(e)), 'error')
    return
  }
  const idx = cands.findIndex(c => c.chapter.id === p.chapterId)
  if (idx < 0) { H().notice('这一章已经不在项目里了', 'error'); return }
  const hit = cands[idx]
  {
    // 3.0 · W1-2b：改写目标章必须有正文（必需证据；口径集中在 lib/evidenceGate.ts，不再散落）
    const gap = checkRewriteTarget(!!hit.chapter.content.trim())
    if (gap) { H().notice(formatGap(gap), 'info'); return }
  }
  // 🔴 候选列表是按真实叙事顺序排的，所以**最后一个**就是最新章。
  //    最新章 vs 历史章的改写纪律完全不同（见 aiTasks 的两条 RULE）：历史章冻结设定，最新章放开、
  //    但落库后要补跑设定同步。
  const isLatest = idx === cands.length - 1
  // 期望字数（异常判定的基准）：润色＝原文长度；扩写 / 精简 / 改写＝面板上填的目标字数。
  // 🔴 不能用"原文的固定占比"当基准 —— 精简本来就是要压字数，那样会把正常结果判成异常（见 expectedRewriteWords）。
  const fromWords = countWords(hit.chapter.content) || hit.chapter.wordCount
  const expectWords = expectedRewriteWords(p.action, fromWords, p.words)

  const ctl = new AbortController()
  rewriteCtl = ctl
  H().set({
    rewrite: {
      chapterId: hit.chapter.id, title: hit.chapter.title, no: hit.no,
      action: p.action, text: '', running: true, fromWords, expectWords, isLatest,
      baseFingerprint: chapterFingerprint(hit.chapter),
    },
  })
  // 上一章结尾当衔接样本（改写后仍要接得上）；改的是首章就没有
  const prevTail = idx > 0 ? (cands[idx - 1].chapter.content ?? '').trim() : ''
  // 3.2.0 · WQ6：这一次改写**自己一份**预算（主改写 / 补写 / 压缩）；不与连写、也不与别的任务共用
  const budget = createAttemptBudget({ label: `第 ${hit.no} 章改写`, max: REWRITE_ATTEMPT_BUDGET })
  // 流式累积 + 节流刷新：每个 token 都 set 会让组件逐字重渲染
  let buf = ''
  let lastFlush = 0
  const flush = (force = false) => {
    const now = Date.now()
    if (!force && now - lastFlush < 120) return
    lastFlush = now
    const cur = H().getSnap().rewrite
    if (cur) H().set({ rewrite: { ...cur, text: buf } })
  }
  const acpRewrite = H().getAcpTextFor()?.('chapter-rewrite', ctl.signal) ?? null
  try {
    const text = await aiRewriteChapter({
      ...(acpRewrite ? { acpText: acpRewrite } : {}),
      title: hit.chapter.title,
      body: hit.chapter.content,
      action: p.action,
      requirement: p.requirement,
      isLatest,
      ...(CHAPTER_REWRITE_META[p.action].needWords ? { targetWords: p.words } : {}),
      ...(prevTail ? { contextTail: prevTail } : {}),
      signal: ctl.signal,
      onToken: d => { buf += d; flush() },
      // 4.1.1 · 语料库回执：本次确实带入素材卡时才有一行；重合告警用同一份卡片正文比对
      onProseReceipt: r => {
        const cur = H().getSnap().rewrite
        if (cur && (r.text || r.bodies.length)) {
          H().set({ rewrite: { ...cur, ...(r.text ? { proseReceipt: r.text } : {}), ...(r.bodies.length ? { proseBodies: r.bodies } : {}) } })
        }
      },
      // 🔴 字数校准**没生效**时如实提示（模型失败 / 被截断）——
      //    否则作者只看到「2202 → 2202 字」，分不清是"模型没干活"还是"本来就不用补"。
      onLog: msg => H().notice(msg, 'info'),
      budget,
    })
    buf = text
    if (!text.trim()) {
      H().notice('模型没有返回可用正文，可以再试一次', 'error')
      H().set({ rewrite: null })
      return
    }
    // 🔴 必须在这里把 running 置回 false。flush() 只更新 text —— 漏了这步，界面会永远停在
    //    「正在改写…」，预览与「替换该章正文」永远不出来（2026-09-19 实机验证抓到：
    //    AI 层 86 秒就跑完了，界面却等了 12 分钟还没动静）。
    //
    // 🔴 结果异常保护：实测遇到模型只返回 1 个字的偶发情况（同一 prompt 前后三次实测
    //    分别返回 3494 / 4271 / 4563 字，说明不是 prompt 问题）。「替换该章正文」是**覆盖**
    //    作者正文的破坏性动作，一旦点下去就只剩快照能救 —— 所以可疑结果必须锁住它。
    // 🔴 判据是「与**期望字数**的差距」，不是「相对原文的固定占比」（见 chapterRewrite 的两个纯函数）：
    //    后者会把正常精简判成异常（压到目标字数必然远低于原文），又漏掉扩写方向的严重缩水。
    const outWords = countWords(text)
    const suspect = isSuspectRewrite(fromWords, outWords, expectWords)
    if (suspect) {
      H().notice(`模型返回 ${outWords} 字，与期望的约 ${expectWords} 字相差过大 —— 已锁住替换，请重新生成`, 'error')
    }
    // 3.2.0 · W3：把产出登记成一份候选（关掉页面 / 切页签后仍能在「候选审阅」找回）。
    // 🔴 **先登记、再放开按钮**：反过来的话有一个几毫秒的空窗 —— 界面已允许「替换该章正文」
    //    而候选 id 还没回来，此刻点下去不会给候选标 applied，列表里就留着一份已经生效的稿子，
    //    作者再点一次会把同一段正文覆盖第二遍（还会盖掉他这期间的新编辑）。
    // 🔴 可疑结果（suspect）**不登记**：界面已经锁住替换，再留一份"看着像正文"的候选只会误导。
    let candidateId = ''
    let candidateError = ''
    if (!suspect) {
      try {
        const rec = await recordRewriteCandidate({
          projectId: db.getCurrentProjectId() ?? '',
          chapterId: hit.chapter.id,
          text,
          beforeText: hit.chapter.content,
          summary: `${CHAPTER_REWRITE_META[p.action].label}：${fromWords} → ${outWords} 字`,
          ...(p.checkPayloadIds?.length ? { checkPayloadIds: p.checkPayloadIds } : {}),
        })
        if (rec.candidateId) candidateId = rec.candidateId
        else candidateError = rec.detail ?? '候选没能保存'
      } catch (e) {
        // 候选只是"多一份保障"，存不下也不能让已经拿到的改写结果消失
        console.warn('[creativeSession] 候选登记没跑成（改写结果不受影响）：', e)
      }
    }
    const cur = H().getSnap().rewrite
    if (cur) {
      H().set({
        rewrite: {
          ...cur, text: buf, running: false, suspect,
          ...(candidateId ? { candidateId } : {}),
          ...(candidateError ? { candidateError } : {}),
        },
      })
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    // 🔴 判据走 isCancelled（真源 lib/ai.ts）：原先的 message 正则会把含「取消 / abort」的真失败
    //    显示成「已中止改写（没有写入任何内容）」，把错误盖成 info。
    const aborted = isCancelled(e)
    // 3.2.0 · WQ6：预算耗尽是**我方主动暂停**，不是模型报错 —— 文案与重试建议都不一样
    const budgetHit = isRequestBudgetExhausted(e)
    H().notice(
      budgetHit ? msg : aborted ? '已中止改写（没有写入任何内容）' : '改写失败：' + msg,
      budgetHit || aborted ? 'info' : 'error',
    )
    H().set({ rewrite: null })
  } finally {
    rewriteCtl = null
    H().setRunProjectId(null)
  }
}

/** 中止改写（已收到的部分不写库） */
export function stopChapterRewrite() {
  rewriteCtl?.abort()
}

/**
 * 把改写结果写回该章 —— **全项目唯一会覆盖正文的动作**。
 * 写前由 `applyChapterRewrite` 自动存一份旧稿快照（可在「时光机 · 本章版本历史」恢复）。
 */
export async function applyRewrite() {
  const r = H().getSnap().rewrite
  if (!r || r.running) return
  try {
    // 🔴 B3：这是**创意写作**（从无到有产出正文），来源记 `generated` 而不是默认的 `rewritten`
    const { words } = await applyChapterRewrite(r.chapterId, r.text, 'generated', {
      // 3.0 · W1-1：把「生成时基准」一起交过去 —— 正文被改过则不覆盖
      expectedFingerprint: r.baseFingerprint,
    })
    // 🔴 最新章改完要补跑一轮设定同步（老大 2026-09-19 要求）：它后面还没有正文，
    //    这一章的新信息必须进设定表，否则下一次「接着写」会读到旧设定。
    //    历史章**不跑** —— 纪律上它就不该产生新设定（那会污染设定表）。
    //    `confirm` 策略需要弹候选勾选，改写场景没有这个交互 → 降级为 `add-only`（只新增，最稳）。
    let extra = ''
    if (r.isLatest) {
      const strategy = H().getSnap().inputs.strategy === 'confirm' ? 'add-only' : H().getSnap().inputs.strategy
      try {
        // 3.2.0 · WQ6：设定同步是一次性入口 —— 自己一份小预算，到上限就如实说"没同步完"
        const syncBudget = createAttemptBudget({ label: '设定同步', max: ONE_SHOT_ATTEMPT_BUDGET })
        const res = await extractAndCommitSettings(r.text, r.title, strategy, undefined, undefined, undefined, syncBudget)
        // 3.6.0 · E1：按状态措辞 —— 「新增 0 条」不等于没同步，也不等于同步完了
        extra = res.state === 'done'
          ? (res.created > 0 ? `；已同步设定 +${res.created} 条` : '；没有需要新增的设定')
          : res.state === 'partial'
            ? `；设定部分同步（+${res.created} 条，另有 ${res.failed.length} 条未登记），可到设定表手动补`
            : res.state === 'skipped'
              ? '；设定同步已跳过（正文已保存，可到设定表手动补）'
              : `；设定同步未完成（${res.errors?.join('；') || '原因未知'}），可到设定表手动补`
      } catch {
        extra = '；设定同步未能完成（不影响正文，可到表格页用「AI 整理」补）'
      }
    } else {
      // 历史章的四种动作（含扩写 / 精简）都不产生设定变化：提示词已按动作分节冻结了设定类内容
      // （扩写不得新增设定、精简不得删设定交代），所以这一轮无需同步。
      extra = '；这是历史章，设定类内容已冻结，未改动设定表'
    }
    // 3.2.0 · W3：正文既然已经换了，那份候选必须标成「已应用」。
    // 🔴 不标它就一直挂在「候选审阅」里，作者点第二次会把同一段正文覆盖第二遍，
    //    连带盖掉他这段期间在正文编辑里做的新改动。
    if (r.candidateId) {
      const marked = await markCandidateApplied(r.candidateId).catch(() => false)
      if (!marked) extra += '；候选状态没来得及更新（不影响正文，可在「候选审阅」里放弃那份）'
    }
    H().notice(
      `已替换《${r.title}》正文：${r.fromWords} → ${words} 字${extra}。` +
      '旧稿已存进「时光机 · 本章版本历史」（正文编辑里可随时恢复）。',
      'success',
    )
    H().set({ rewrite: null })
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    // 3.0 · W1-1：版本保护拒绝不是「写入失败」，是「基准已过期」—— 分开口径，别误导作者去查写入问题
    if (msg.includes('又被改动过')) {
      H().notice(msg + '（未写入任何内容）', 'error')
      H().set({ rewrite: null })
    } else {
      H().notice('写入失败：' + msg, 'error')
    }
  }
}

/** 丢弃改写结果（不写库） */
export function discardRewrite() {
  if (H().getSnap().rewrite?.running) return
  const candidateId = H().getSnap().rewrite?.candidateId
  H().set({ rewrite: null })
  // 3.2.0 · W3：作者刚说"不要这次结果" ⇒ 候选一起标成已放弃。
  // 🔴 不标它就一直挂在「候选审阅」里，隔天他可能又点一次「应用」，
  //    把一份自己已经决定不要的改写写进正文。
  if (candidateId) {
    void markCandidateDiscarded(candidateId, '作者在创意写作页丢弃了这次结果')
      .catch(() => false)
  }
}
