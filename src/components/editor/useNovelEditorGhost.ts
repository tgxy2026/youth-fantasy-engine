/**
 * 正文编辑器 · **AI 伴写 ghost 逐句续写**（从 `useNovelEditorModel.ts` 拆出来的，2026-09-19 D4-2）。
 *
 * 【交互】停笔 800ms → 光标后透出一句浅灰建议 → Ctrl+Enter（或光标在末尾时按 →）采纳，打字或 Esc 丢弃。
 *   ⚠️ 2026-09-21 · A5：采纳键由 `Tab` 改为 `Ctrl+Enter` —— Tab 已无条件让给编辑器缩进。
 *
 * 【三条工程约束（原文照录）】
 *   · 采纳之前**正文一个字都没被改过**（ghost 只是画在叠层上的字），所以拒绝永远零破坏；
 *   · ghost 叠层与高亮叠层同层（均 z-0 + 透明基），盒模型逐项照抄高亮层，否则两图层必然错位；
 *   · **光标后已有正文时不显示** —— ghost 没有"宽度"，压到后面的字上会糊成一片。
 *
 * 🔴 最难踩的两条：
 *   ① **切章必须清 ghost**（`[activeId]` 那个 effect）—— 跨章残留会让 Ctrl+Enter 把上一章的建议插进新章的
 *      同一偏移处，属数据事故；
 *   ② **`ghostDismissed`**（Esc 抑制）—— 自动保存一提交 `chapters` 就换新对象、effect 白跑一轮，
 *      没有它刚被 Esc 拒掉的建议会立刻弹回来（作者会觉得"Esc 根本没用"）。
 *
 * 【与调用方的接缝】`caret` / `selRef` / `ghostRef` / `ghostDismissed` / `draftRef` 由
 *   `useNovelEditorModel` 持有并传进来 —— 它们同时被正文链路（光标同步、切章冲刷、Esc 抑制解除）
 *   使用，只能有一个所有者。
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type Dispatch, type KeyboardEvent as ReactKeyboardEvent, type MutableRefObject, type RefObject, type SetStateAction } from 'react'
import * as db from '@/lib/db'
import { confirmDialog, showToast } from '@/components/dialogs/dialogs'
import { acpGatedText } from '@/lib/agentHost/acpGate'
import { aiInlineSuggest, type InlineSuggestLength } from '@/lib/ai/aiTasks'
import { buildInlineBriefing } from '@/lib/ai/aiContext'
import { buildStyleNote, loadStyleDims, saveStyleDims } from '@/lib/tavern/companionStyle'
import { isCancelled } from '@/lib/ai'
import { isRefusal } from '@/lib/aiCore/transport'
import {
  GHOST_DEBOUNCE_MS, GHOST_CONTEXT_CHARS, GHOST_MAX_FAILS, GHOST_CACHE_MAX, stitchGhostBefore,
} from '@/components/editor/novelEditorHelpers'

type GhostArgs = {
  activeId: string | null
  /** 当前章正文（未保存草稿的最新值由 draftRef 提供，避免闭包读到旧值） */
  draftContent: string
  aiReady: boolean
  /**
   * 3.5.5 · ACP 伴写：桌面 ACP 已连接时，即使没配 API 模型也能出建议。
   * 传 `null` / 不传 ⇒ 行为与 3.5.4 完全一致（只看 aiReady）。
   */
  acp?: { generation: string; name: string; ready: boolean } | null
  caret: number
  setCaret: Dispatch<SetStateAction<number>>
  /** 选区缓存（textarea 的 onSelect/onKeyUp 时同步，面板聚焦后仍可读取） */
  selRef: MutableRefObject<{ start: number; end: number } | null>
  taRef: RefObject<HTMLTextAreaElement | null>
  /** ghost 叠层容器（与高亮叠层同层，必须同步滚动） */
  ghostRef: RefObject<HTMLDivElement | null>
  /** Esc 抑制：记下「光标位置 + 当时正文长度」，只有真的动了才允许再次自动请求 */
  ghostDismissed: MutableRefObject<{ at: number; len: number } | null>
  /** 最新草稿镜像（ghost 取前文 / 记长度都读它，保证拿到本帧最新值） */
  draftRef: MutableRefObject<string>
  /**
   * 上一章末尾内容（≤ GHOST_CONTEXT_CHARS 字，按全书卷章顺序取的前一章；跨卷＝上一卷最后一章）。
   * 当前章光标前文不足 GHOST_CONTEXT_CHARS 时拿它补齐差额 —— 章首也能带稳上一章的语境。
   * 空串 / 不传＝维持旧行为（纯当前章前文；第一卷第一章、上一章无正文时本就为空）。
   */
  prevChapterTail?: string
  /** 采纳建议的唯一写入口：走受控组件的 onContentChange，保住自动保存链路 */
  onContentChange: (v: string) => void
  /**
   * 采纳时回报「这次 AI 产出了多少字」（B3 补做 · 2.4.1）——
   * 由编辑器模型挂起，随该章下次落库写进 `aiAssist`。不传则完全不记账（本 hook 仍可独立使用）。
   */
  onAiAssist?: (chars: number) => void
}

export function useNovelEditorGhost({
  activeId, draftContent, aiReady, acp = null, caret, setCaret, selRef, taRef, ghostRef, ghostDismissed, draftRef, onContentChange, onAiAssist, prevChapterTail = '',
}: GhostArgs) {
  /** 伴写就绪：API 模型已配置，或桌面 ACP 已连接 */
  const ready = aiReady || acp?.ready === true

  // ---- 2.2.0 AI 伴写（ghost 逐句续写）----
  // 默认关闭：写作者主导权优先。开启后停笔自动在光标后透出一句浅灰建议；Ctrl+Enter 采纳才落进正文，继续打字即丢弃。
  const [companion, setCompanion] = useState(() => localStorage.getItem('novel-companion') === '1')
  const [companionLen, setCompanionLen] = useState<InlineSuggestLength>(() => {
    const v = localStorage.getItem('novel-companion-len')
    return v === 'short' || v === 'two' ? v : 'sentence'
  })
  const [companionDeAi, setCompanionDeAi] = useState(() => localStorage.getItem('novel-companion-deai') !== '0')
  /** ③ 作者自定义风格补充（本机记忆，默认空）——不设文风枚举，只留这一个自由口子 */
  const [companionStyleNote, setCompanionStyleNote] = useState(() => localStorage.getItem('novel-companion-style') || '')
  /** 2.6.4 文风补充·**多维多选**（本机全局记忆，与上面那句自定义并存、合成后一起注入） */
  const [companionStyleDims, setDimsRaw] = useState<string[]>(loadStyleDims)
  /** setter 顺带落盘 —— 调用方（设置窗）只管给新值，别让它自己操心 localStorage */
  const setCompanionStyleDims = useCallback((next: string[]) => {
    setDimsRaw(next)
    saveStyleDims(next)
  }, [])
  /**
   * ② 是否把《写作规范》（坏习惯清单 / 标点规范 / 视角规则）锚进伴写。
   * 默认开 —— 它比任何「文风枚举」都准；但有的作者不希望对白被自己列的规矩绑住，所以给一个关的入口。
   * （审计 2026-09-18 P1-8：弹窗文案早就写着「可关」，开关却一直没做。）
   */
  const [companionStyleSpec, setCompanionStyleSpec] = useState(() => localStorage.getItem('novel-companion-stylespec') !== '0')
  const [styleNotePrompt, setStyleNotePrompt] = useState(false)
  /** 当前 ghost 建议：null = 无建议；at = 该建议针对的光标位置（防止错位插入） */
  const [ghost, setGhost] = useState<{ text: string; at: number } | null>(null)
  const [ghostBusy, setGhostBusy] = useState(false)

  const ghostAbort = useRef<AbortController | null>(null)
  const ghostTimer = useRef<number | null>(null)
  /** 同前文 key → 建议（LRU 上限 20）：在同一位置反复停笔时不重复烧 token */
  const ghostCache = useRef(new Map<string, string>())
  /** 连续失败计数：满 GHOST_MAX_FAILS 次自动静默禁用（避免每次停笔都白等一轮超时） */
  const ghostFail = useRef(0)
  /** 最近一次失败原因：熔断时一并告诉作者，别再只丢一句「连续失败」 */
  const ghostLastError = useRef('')
  /**
   * ACP 伴写的授权缓存：**每个 ACP 代次只确认一次**。
   *
   * 🔴 伴写是停笔即触发的（每几十秒一次），逐次弹确认等于毁掉这个功能；
   *    也不能干脆不问 —— 它会持续把光标前正文发出去。折中：作者改动 ACP 设置
   *    或换 Agent（代次变化）后重新确认一次，关掉伴写即停止发送。
   */
  const ghostConsent = useRef<{ gen: string; answer: Promise<boolean> } | null>(null)

  /** 设定资料 + 《写作规范》缓存（按章节失效）：ghost 请求要低延迟，不能每次重读全库 */
  // styleSpecOn 一并入缓存键：开关一翻，旧缓存里那份 styleSpec 就不能再用了
  const ghostCtxCache = useRef<{ chapterId: string; projectContext: string; styleSpec: string; styleSpecOn: boolean } | null>(null)

  // ============ 2.2.0 AI 伴写（ghost 逐句续写）============
  //
  // 交互对齐 WPS AI 伴写：停笔 → 光标后透出一句浅灰建议 → Ctrl+Enter 采纳 / 打字即丢弃。
  // 三条工程约束：
  //   · 采纳之前**正文一个字都没被改过**（ghost 只是画在叠层上的字），所以拒绝永远零破坏；
  //   · ghost 叠层与高亮叠层同层（均 z-0 + 透明基），盒模型逐项照抄高亮层，否则两图层必然错位；
  //   · **光标后已有正文时不显示** —— ghost 没有"宽度"，压到后面的字上会糊成一片。

  /** 取光标前 GHOST_CONTEXT_CHARS 字作前文（从 draftRef 读最新内容，避免闭包拿到旧值）。
   *  当前章前文不足时用上一章末尾补齐（2026-09-28）：章首几行字也能带稳上一章的语气、人称与情节惯性，
   *  新章刚开（前文 <12 字）原本不发请求，补齐后也能正常出建议 —— 拼接逻辑在 stitchGhostBefore（可单测）。 */
  const ghostBefore = useCallback((at: number) => {
    const cur = draftRef.current.slice(Math.max(0, at - GHOST_CONTEXT_CHARS), at)
    return stitchGhostBefore(cur, prevChapterTail)
  }, [draftRef, prevChapterTail])

  /** 拼 ghost 用的请求 key：同前文 + 同参数才复用缓存（useCallback：它是唯一依赖 state 的取值函数，
   *  进 effect 依赖数组才不会让伴写闭包读到旧的档位/开关） */
  const ghostKey = useCallback(
    // 维度也必须入 key：改了侧重再在同一位置停笔，要重新问一次模型而不是复用旧缓存
    (before: string) => `${companionLen}|${companionDeAi}|${companionStyleNote}|${companionStyleDims.join(',')}|${before.slice(-600)}`,
    [companionLen, companionDeAi, companionStyleNote, companionStyleDims],
  )

  /**
   * 懒加载 ghost 用的上下文：《写作规范》摘录 + 设定资料摘要，按章节缓存。
   * 不放在每次请求里读全库——本地模型本来就慢，再叠一次全量读盘会明显拖长等待。
   */
  const loadGhostContext = useCallback(async (chapterId: string) => {
    const hit = ghostCtxCache.current
    if (hit && hit.chapterId === chapterId && hit.styleSpecOn === companionStyleSpec) return hit
    let styleSpec = ''
    // 关掉「参考写作规范」时整段不注入 —— 只靠前文样本与作者的文风补充来锚定
    if (companionStyleSpec) try {
      // 复用《写作规范》表（运营维护组）：作者自己写的坏习惯清单 / 标点规范 / 视角规则，
      // 比任何"文风枚举标签"都准，且零新增数据模型。
      const style = await db.getFormData('style')
      const pick = (name: string) => {
        const key = Object.keys(style || {}).find(k => k.endsWith(`::${name}`))
        return key ? (style[key] || '').trim() : ''
      }
      styleSpec = ([
        ['已知坏习惯清单', pick('已知坏习惯清单')],
        ['标点规范', pick('标点规范')],
        ['视角切换规则', pick('视角切换规则')],
      ] as const).filter(([, v]) => v).map(([k, v]) => `${k}：${v}`).join('\n')
    } catch { /* 读不到规范不算错，伴写照常可用 */ }
    let projectContext = ''
    try {
      // 2.2.0：换成伴写专用切片 —— 关掉「章节清单（目录）」与"相关章节召回"，
      // 只带 作品信息/世界设定/主要角色/名词术语。
      // 原先用 buildProjectContext({budget:2000}) 时，章节目录会吃掉大半预算，
      // 而伴写已经有光标前正文了、根本不需要目录，真正该给的设定反而挤不进来。
      // 3.0.3：预算 900 → 1300，并把**当前章 id** 交给它 —— 好让〖参考资料〗（作者挂载的素材）
      //   用"这一章的正文"做召回 query，而不是退到"书名 + 简介"那一档。
      //   随焦点章而来的两段召回（相关章节 / 语义）已在 buildInlineBriefing 内关掉，不会吃预算。
      projectContext = await buildInlineBriefing({ focusChapterId: chapterId })
    } catch { /* 没有设定摘要时退化为纯前文续写 */ }
    const next = { chapterId, projectContext, styleSpec, styleSpecOn: companionStyleSpec }
    ghostCtxCache.current = next
    return next
  }, [companionStyleSpec])

  /** 发起一次伴写请求（防抖后调用）。连续失败到阈值即熔断，不再打扰作者 */
  const fireGhost = useCallback(async (before: string, at: number, key: string, avoid = '') => {
    ghostAbort.current?.abort()
    const ac = new AbortController()
    ghostAbort.current = ac
    setGhostBusy(true)
    try {
      const ctx = await loadGhostContext(activeId ?? '')
      if (ac.signal.aborted) return
      const acpText = acp?.generation
        ? acpGatedText({
          task: 'companion',
          generation: acp.generation,
          title: '发送光标前正文至 ACP Agent',
          message: `接收方为 ${acp.name}。本次发送光标前正文与设定摘要，只用于生成一句续写建议（不会改动正文）。`,
          agentName: acp.name,
          // 🔴 2026-11-15（A 方案）：同一章内复用同一个 ACP 会话，省掉每次 session/new 的约 4 秒。
          //    键带章节 id ⇒ 换章/换项目自然换键，上下文不会跨章；主进程侧还有次数上限兜底。
          reuseKey: activeId ? `companion:${activeId}` : undefined,
          signal: ac.signal,
          assertCurrent: () => { if (ac.signal.aborted) throw new Error('已取消。') },
          ask: options => {
            const gen = acp.generation
            if (!ghostConsent.current || ghostConsent.current.gen !== gen) {
              ghostConsent.current = { gen, answer: confirmDialog(options) }
            }
            return ghostConsent.current.answer
          },
        })
        : undefined
      const text = await aiInlineSuggest(before, {
        projectContext: ctx.projectContext,
        styleSpec: ctx.styleSpec,       // ② 《写作规范》负面清单（可关时上面已置空）
        // ③ 作者自定义补充：勾选的维度 + 一句话原话合成（两项都空时返回空串 ⇒ 整层不注入）
        styleNote: buildStyleNote(companionStyleDims, companionStyleNote),
        length: companionLen,
        deAiFlavor: companionDeAi,
        // 「换一句」才传：把上一句喂回去要求换个写法（不传＝首次建议）
        ...(avoid.trim() ? { avoid } : {}),
        signal: ac.signal,
        ...(acpText ? { acpText } : {}),
      })
      if (ac.signal.aborted) return
      ghostFail.current = 0
      ghostCache.current.set(key, text)
      if (ghostCache.current.size > GHOST_CACHE_MAX) {
        const oldest = ghostCache.current.keys().next()
        if (!oldest.done) ghostCache.current.delete(oldest.value)
      }
      // 空串 = 模型没给出合适建议 → 静默不显示（宁缺毋滥：显示烂建议比不显示更烦人）
      if (text) setGhost({ text, at })
    } catch (e) {
      if (ac.signal.aborted || isCancelled(e)) return
      // 🔴 3.0 · W1-3：模型拒答是「内容被平台拒绝」，**不会因重试自愈** —— 立即提示 + 熔断，
      //    别让作者白等 N 次才等到一句通用失败（§14.1 指出「伴写连理由都不展示」）。
      if (isRefusal(e)) {
        ghostFail.current = GHOST_MAX_FAILS
        setGhost(null)
        showToast(e.message, 'error', 8000)
        return
      }
      ghostFail.current += 1
      ghostLastError.current = e instanceof Error ? e.message : String(e)
      // 🔴 2026-11-15：「已有 ACP 操作在途」是**并发冲突**，不是这条建议生成失败。
      //   上一个请求刚被 abort、主进程还在收尾时必然撞到它；把它计入熔断，
      //   等于用三次时序抖动把伴写永久关掉（作者看到的就是「启用不起来」）。
      if (/操作在途/.test(ghostLastError.current)) {
        ghostFail.current = Math.max(0, ghostFail.current - 1)
        return
      }
      if (ghostFail.current >= GHOST_MAX_FAILS) {
        // 文案 2026-11-15 更新：入口已从「工具 → 辅助创作」移到工具栏「AI 伴写」，并把真实原因带出来
        showToast(
          `AI 伴写连续 ${GHOST_MAX_FAILS} 次没生成成功，已自动停用（点工具栏「AI 伴写」可重新开启）。最后一次原因：${ghostLastError.current}`,
          'error', 12000,
        )
      }
    } finally {
      // 复位条件是「当前请求的所有权」：被新请求顶掉时不抢（新请求的 finally 会复位）；
      // 被 Esc/打字 dismiss 中止时 ghostAbort.current 仍指向自己 → 必须复位，
      // 否则 busy 永久卡 true、钢笔键一直转圈（审计 2026-09-28 抓出）。
      if (!ac.signal.aborted || ghostAbort.current === ac) setGhostBusy(false)
    }
  }, [activeId, companionLen, companionDeAi, companionStyleNote, companionStyleDims, loadGhostContext, acp])

  /**
   * 伴写主循环：光标 / 正文变化 → 800ms 防抖 → 请求 → 透出 ghost。
   * 前置条件全部满足才发请求：已开启 · 模型就绪 · 无选区 · 光标后无正文 · 前文够长 · 未熔断。
   */
  useEffect(() => {
    if (!companion || !ready || !activeId) { setGhost(null); return }
    // 🔴 2026-11-15：ACP 模式下单句生成要 30~40 秒，而伴写是「停笔即触发」。
    //   不挡在途请求的话，作者每敲几个字就会再发一次，第二次必然撞上主进程的
    //   「已有 ACP 操作在途」→ 连续三次就熔断，表现就是作者看到的「伴写启用不起来」。
    //   这里一次只允许一个请求在跑；它回来后 effect 会因 ghostBusy 变化重跑，自然补发。
    if (ghostBusy) return
    if (ghostFail.current >= GHOST_MAX_FAILS) { setGhost(null); return }
    // 光标位置必须夹到当前正文长度内：切章后旧光标值可能越界，不夹会算出"指向章外"的建议
    const at = Math.min(caret, draftContent.length)
    // 刚被 Esc 拒掉、且位置与正文都没变 → 不重新请求（否则自动保存引起的重渲染会把建议弹回来）
    const d = ghostDismissed.current
    if (d && d.at === at && d.len === draftContent.length) { setGhost(null); return }
    const s = selRef.current
    // 三种情况一律不显示、并中断在途请求：有选区（整段要改，不打扰）/ 光标后已有正文（ghost 无处安放）/ 前文太短
    const blocked = (!!s && s.end > s.start) || draftContent.slice(at).trim() !== '' || ghostBefore(at).trim().length < 12
    if (blocked) {
      ghostAbort.current?.abort()
      setGhost(null)
      return
    }
    // 位置变了就撤掉旧建议（避免"建议属于旧光标位置"造成错位插入）
    setGhost(g => (g && g.at === at ? g : null))
    const key = ghostKey(ghostBefore(at))
    const cached = ghostCache.current.get(key)
    if (cached !== undefined) {
      if (cached) setGhost({ text: cached, at })
      return
    }
    const timer = window.setTimeout(() => { void fireGhost(ghostBefore(at), at, key) }, GHOST_DEBOUNCE_MS)
    ghostTimer.current = timer
    return () => {
      window.clearTimeout(timer)
      if (ghostTimer.current === timer) ghostTimer.current = null
    }
    // deps 里用 activeId 而不是 active：active 是 chapters.find(...) 的产物，自动保存一提交就换新对象，
    // 会让本 effect 白跑一轮并弹回刚被丢弃的建议（依赖 activeId 就不会因无关的列表更新而重跑）
  }, [companion, companionLen, companionDeAi, companionStyleNote, ready, ghostBusy, activeId, draftContent, caret, ghostBefore, ghostDismissed, selRef, fireGhost, ghostKey])

  /**
   * 切章 / 卸载时必须清干净：ghost 是「针对某一章某个位置」算出来的，
   * 跨章残留会让 Ctrl+Enter 把上一章的建议插进新章的同一偏移处 —— 属于数据事故，别删这段。
   */
  useEffect(() => () => {
    ghostAbort.current?.abort()
    if (ghostTimer.current) window.clearTimeout(ghostTimer.current)
  }, [])
  useEffect(() => {
    setGhost(null)
    ghostAbort.current?.abort()
  }, [activeId])

  /** 丢弃建议：中断在途请求并清空 ghost（打字/Esc/移动光标都会走到这里） */
  const dismissGhost = (at = caret) => {
    ghostAbort.current?.abort()
    ghostDismissed.current = { at, len: draftRef.current.length }
    setGhost(null)
  }

  /**
   * 采纳建议：把 ghost 文本插到它所属的光标位置。
   * 走 onContentChange（受控组件 + 保住自动保存链路），插入后把光标移到插入点之后。
   * @returns 是否真的采纳了（供按键处理决定要不要 preventDefault）
   */
  const acceptGhost = () => {
    if (!ghost) return false
    // 再夹一次：从"算出建议"到"按下 Tab"之间，正文理论上不会变（变了就会清掉 ghost），
    // 但夹一次的成本是零，换来的是绝不可能越界写入。
    const at = Math.min(ghost.at, draftContent.length)
    const next = draftContent.slice(0, at) + ghost.text + draftContent.slice(at)
    const pos = at + ghost.text.length
    const produced = ghost.text.length   // 先取长度：下面 setGhost(null) 之后这个建议就没了
    const ghostText = ghost.text
    setGhost(null)
    // 3.8.4：走 execCommand('insertText') 保留浏览器原生 Ctrl+Z 撤销栈
    const curTa = taRef.current
    let inserted = false
    if (curTa) {
      curTa.focus()
      curTa.setSelectionRange(at, at)
      try { inserted = document.execCommand('insertText', false, ghostText) } catch { inserted = false }
    }
    onContentChange(inserted && curTa ? curTa.value : next)
    onAiAssist?.(produced)
    // 受控组件：要等 React 把新 value 写回 textarea 之后才能设光标位置
    requestAnimationFrame(() => {
      const ta = taRef.current
      if (!ta) return
      ta.setSelectionRange(pos, pos)
      selRef.current = { start: pos, end: pos }
      setCaret(pos)
    })
    return true
  }

  /**
   * 「换一句」（2026-09-21 · A5 起改用 **Alt+/**）：对当前建议不满意，让 AI 换一个写法重新生成。
   *
   * 与「手动触发」的分工：
   *   · Alt+\ ＝ 我还没看到建议，叫它现在就算（命中缓存就直接复用，省 token）；
   *   · Alt+/ ＝ 这句我看过了、不满意，换一个 —— **必须绕开缓存**，并把上一句作为
   *     「避免重复」喂回去。不绕缓存的话，同前文 + 同参数必然返回一字不差的同一句
   *     （作者会以为按键坏了，这正是这个功能要解决的问题）。
   * ⚠️ 键位变更：`Ctrl+Enter` 已让给「采纳建议」—— A5 把 Tab 交给缩进后，采纳需要一个新家。
   */
  const refreshGhost = () => {
    const at = taRef.current?.selectionStart ?? caret
    const before = ghostBefore(at)
    if (before.trim().length < 12) return
    const key = ghostKey(before)
    ghostCache.current.delete(key)
    ghostFail.current = 0
    // 之前 Esc 拒过、或连续失败熔断过，都不该挡住作者主动要一句新的
    ghostDismissed.current = null
    void fireGhost(before, at, key, ghost?.text ?? '')
  }

  /** 编辑器按键：先处理伴写的采纳/丢弃/手动触发，其余按键原样放行 */
  const onEditorKeyDown = (e: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Escape' && ghost) { dismissGhost(taRef.current?.selectionStart ?? caret); return }
    // Ctrl/Cmd+Enter 采纳建议（2.4.0 · A5：接手原 Tab 的职责 —— Tab 已让给缩进）
    // 必须 preventDefault：不让它落成换行。
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault()
      if (e.nativeEvent.isComposing) return      // 输入法选字期间不抢键
      if (ghost && acceptGhost()) return         // 有建议 → 采纳
      if (companion && ready) refreshGhost()   // 没建议 → 主动要一句（与 Alt+\ 同款手感）
      return
    }
    // Alt+/ 换一句（原 Ctrl+Enter 让位给「采纳」；用 e.code 判键，避免不同键盘布局下 e.key 不一致）
    // 与 Ctrl+Enter / Alt+\ 同口径：输入法选字期间不抢键；未开启伴写/模型未就绪时不发请求
    if (e.altKey && (e.key === '/' || e.code === 'Slash')) {
      if (e.nativeEvent.isComposing || !companion || !ready) return
      e.preventDefault()
      refreshGhost()
      return
    }
    // ⚠️ Tab 不再由伴写处理（2.4.0 · A5）：Tab / Shift+Tab 无条件归「缩进」——
    //    同一个键在有/无建议时含义不同，作者无法预判按下去会发生什么。
    // → 采纳：仅当光标已在正文末尾（避免与"向右移光标"的日常操作打架）
    if (e.key === 'ArrowRight' && ghost) {
      const ta = taRef.current
      if (ta && ta.selectionStart === draftContent.length && acceptGhost()) { e.preventDefault(); return }
    }
    // 手动触发 Alt+\（复刻 WPS 的手动伴写键）：重置熔断并立即请求，不等防抖
    if (e.altKey && (e.key === '\\' || e.code === 'Backslash')) {
      // 与 Ctrl+Enter 同口径：输入法选字期间不抢键；未开启伴写时不发请求
      if (e.nativeEvent.isComposing || !companion || !ready) return
      e.preventDefault()
      ghostFail.current = 0
      const at = taRef.current?.selectionStart ?? caret
      const before = ghostBefore(at)
      if (before.trim().length >= 12) void fireGhost(before, at, ghostKey(before))
      return
    }
  }

  /**
   * ghost 叠层是新挂载的 div，scrollTop 恒为 0 —— 不回填就会与正文错位。
   * （原实现在编辑器的统一回填 effect 里、与高亮层共用一次 `syncHighlightScroll`；
   *   D4-2 拆出后由本 hook 自己负责 ghost 这一半，两侧回填来源同为 `textarea.scrollTop`。）
   */
  useLayoutEffect(() => {
    if (taRef.current && ghostRef.current) ghostRef.current.scrollTop = taRef.current.scrollTop
    // companion 是叠层的条件渲染开关（deps 必须含开关变量——与 useNovelEditorHighlight 同一条红线）
  }, [ghost, companion, taRef, ghostRef])

  return {
    companion, setCompanion, companionLen, setCompanionLen, companionDeAi, setCompanionDeAi,
    companionStyleNote, setCompanionStyleNote, companionStyleDims, setCompanionStyleDims,
    companionStyleSpec, setCompanionStyleSpec,
    styleNotePrompt, setStyleNotePrompt, ghost, ghostBusy, dismissGhost, refreshGhost, onEditorKeyDown,
  }
}
