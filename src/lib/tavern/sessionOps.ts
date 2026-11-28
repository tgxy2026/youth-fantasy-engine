/**
 * 酒馆 · 会话的纯函数操作（从 `store.ts` 拆出的，2026-11-28 · 3.8.0 拆分收尾）。
 *
 * 消息编辑 / 候选翻页 / 分支 / 检查点与回滚：全部是「旧对象进、新对象出」的纯函数，
 * 不碰存储、不含 React。store.ts 只负责索引与落盘，测试可以直接对这里做逐条断言。
 *
 * 🔴 回滚必须把 messages / watermark / vars / 记忆一起带走 —— 漏一处就是
 *    「回到那一刻了、数值还是未来的」。
 */
import { DEFAULT_TALKATIVITY } from '@/lib/tavern/types'
import type {
  TavernMessage, TavernSession, TavernWatermark, TavernDirectorNote, TavernCheckpoint,
  TavernSessionIndexItem, FreeSession, FreeMemory, FreeCheckpoint,
} from '@/lib/tavern/types'
import { uid } from '@/lib/app/id'

function now() { return Date.now() }

// 两者都有 messages 与 updatedAt，其余字段原样带过。

type MsgHost = { messages: TavernMessage[]; updatedAt: number }

/**
 * 设置 / 清除临时导演指令（B2）。传 null 即清除；正文为空白也按清除处理
 * （空白指令等于没写，留着会让界面显示一条点不动的空条目）。
 */
export function setDirectorNote<T extends MsgHost>(s: T, note: TavernDirectorNote | null): T {
  const next = { ...s, updatedAt: Date.now() } as T & { directorNote?: TavernDirectorNote }
  if (note && String(note.text ?? '').trim()) next.directorNote = note
  else delete next.directorNote
  return next
}

/** 改一条消息：正文（编辑）或只翻标记（hidden / edited） */
export function patchMessage<T extends MsgHost>(s: T, id: string, patch: Partial<TavernMessage>): T {
  return { ...s, messages: s.messages.map(m => (m.id === id ? { ...m, ...patch } : m)), updatedAt: Date.now() }
}

/** 删掉一条消息 */
export function dropMessage<T extends MsgHost>(s: T, id: string): T {
  return { ...s, messages: s.messages.filter(m => m.id !== id), updatedAt: Date.now() }
}

/**
 * 在场调度（A6）：静音 / 取消静音、设健谈度。
 *
 * 也写成泛型纯函数，因为剧情会话（cardId）与自由会话（charId）共用同一套字段语义 ——
 * 两处各写一份必然漂移（本项目反复踩过），而「静音」的语义一旦分叉就会变成两种行为。
 */
type DirectedHost = {
  muted?: string[]
  talkativity?: Record<string, number>
  updatedAt: number
}

/** 静音 = 在场但不发言（临时开关，随时可取消） */
export function setMuted<T extends DirectedHost>(s: T, id: string, muted: boolean): T {
  const cur = new Set(s.muted ?? [])
  if (muted) cur.add(id)
  else cur.delete(id)
  const list = [...cur]
  return { ...s, muted: list.length ? list : undefined, updatedAt: Date.now() }
}

/**
 * 设健谈度（0–100）。**回到默认值就删键** —— 否则会话记录里会攒一堆「50」，
 * 既看不出哪些是作者真调过的，也让「全默认 → 不注入这一层」的优化失效。
 */
export function setTalkativity<T extends DirectedHost>(s: T, id: string, value: number): T {
  const next = { ...(s.talkativity ?? {}) }
  if (value === DEFAULT_TALKATIVITY) delete next[id]
  else next[id] = value
  return { ...s, talkativity: Object.keys(next).length ? next : undefined, updatedAt: Date.now() }
}

/**
 * 隐藏 / 取消隐藏。
 * 隐藏 = **不进上下文**（组装时跳过，见 prompt.ts 的 toChatMessages 与 memory.ts 的水位线），
 * 但界面仍然留着、可以随时恢复 —— 长对话里"这段先别让 Ta 记得"最省事的做法。
 */
export function toggleMessageHidden<T extends MsgHost>(s: T, id: string): T {
  return {
    ...s,
    messages: s.messages.map(m => (m.id === id ? { ...m, hidden: !m.hidden } : m)),
    updatedAt: Date.now(),
  }
}

/** 末尾那条 AI 回复的 id（只有它可以被「重说」）；没有则返回空串 */
export function lastAssistantId(messages: TavernMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === 'assistant') return messages[i].id
  }
  return ''
}

// ==================== 多候选（T3 swipe，2026-10-05） ====================
//
// 【为什么不改引擎】`runPlotTurn` / `runFreeTurn` 的 `userText === null` 契约就是「重说」——
//   先丢掉末尾 assistant、再生成一条替换它。引擎**一个字不改**，多候选只在**组件层**做：
//   拿到新文本后，把它**记进**消息的 `variants` 里。这样：
//     · 引擎的「重说」语义原样保留（不破坏既有调用与单测）；
//     · 关闭开关时 `variants` 恒为 undefined，行为与现在**逐字一致**；
//     · 剧情 / 自由两模式共用 store 与组件，一次改完两边都有。
//
// 🔴 与记忆水位线的交互（关键）：切换候选**不改消息 id**，所以 `rewindAfterReroll`（它按
//   「末尾消息 id 被替换」判断）在这里**不适用**。但候选换了确实意味着「这一轮的走向变了」——
//   必须把已总结进记忆的内容重判，否则模型会记得一条已经不存在的候选说的话
//   （症状与 branchSession 那条注释描述的一致：「Ta 记得还没发生的事」）。

/** 候选上限：超过就丢最早的那份（只保留最近 N 个版本，避免存储无限膨胀） */
export const MAX_VARIANTS = 5

/**
 * 把一份新生成的文本记成消息的候选（追加到末尾并选中）。
 *
 * 首次调用时 `variants` 为 undefined ⇒ 用**原来的 content** 作为第 0 个候选，
 * 于是「重说」第一次点下去就有 [原版, 新版] 两份，可以直接翻回原版对照 —— 这正是 swipe 的用法。
 * `content` 同步为新选中的那份（它是唯一被渲染 / 进上下文的值）。
 */
export function appendVariant<T extends MsgHost>(s: T, id: string, text: string): T {
  const t = text.trim()
  if (!t) return s   // 空回复不记（同引擎「空回复不落库」的口径）
  if (!s.messages.some(m => m.id === id)) return s   // 找不到目标 ⇒ 原样返回，不空刷 updatedAt
  return {
    ...s,
    messages: s.messages.map(m => {
      if (m.id !== id) return m
      const base = m.variants?.length ? m.variants : [m.content]
      const next = [...base, t].slice(-MAX_VARIANTS)
      return { ...m, content: t, variants: next, variantIdx: next.length - 1, edited: m.edited }
    }),
    updatedAt: Date.now(),
  }
}

/**
 * 选中某个候选（`content` 跟着切）。
 *
 * ⚠️ 下标越界 / 没有候选时原样返回 —— 调用方不必先判。
 * 🔴 调用方（组件）必须在切换后处理记忆水位线：见 `rewindForVariantSwitch`。
 */
export function selectVariant<T extends MsgHost>(s: T, id: string, idx: number): T {
  const m = s.messages.find(x => x.id === id)
  const vs = m?.variants ?? []
  if (!m || idx < 0 || idx >= vs.length || idx === (m.variantIdx ?? 0)) return s
  return {
    ...s,
    messages: s.messages.map(x => (x.id === id ? { ...x, content: vs[idx], variantIdx: idx } : x)),
    updatedAt: Date.now(),
  }
}

/**
 * 切换候选后回收记忆与水位线。
 *
 * 判据与 `branchSession` / `rewindAfterReroll` **同源**：只要「已总结进记忆的范围」
 * 覆盖到这条被改的消息，那份记忆里就含了一条已经不作数的候选 ⇒ 清记忆 + 水位线退到这条之前。
 *
 * 传 `undefined`（没有水位线 / 水位线在更早处）⇒ 什么都不动。
 *
 * 🔴 写成泛型：剧情模式传 `TavernSession`、自由模式传 `FreeSession` —— 两者都有
 *    `messages` / `watermark`（自由模式的会话级记忆没用到，但字段定义一致）。
 *    两模式各写一份必然漂移，「水位线该退到哪」这套判据在项目里已经有三处（branch / reroll / 这里），
 *    再加一处就会失控。
 */
export function rewindForVariantSwitch<T extends { messages: TavernMessage[]; watermark?: TavernWatermark; memory?: string; updatedAt: number }>(
  s: T, messageId: string,
): T {
  const wm = s.watermark
  if (!wm) return s
  const wmIdx = s.messages.findIndex(m => m.id === wm.messageId)
  const at = s.messages.findIndex(m => m.id === messageId)
  if (wmIdx < 0 || at < 0 || wmIdx < at) return s   // 水位线还没走到这条 ⇒ 记忆不含它，安全
  const prev = at > 0 ? s.messages[at - 1] : undefined
  return {
    ...s,
    watermark: prev ? { messageId: prev.id, at: Date.now() } : undefined,
    memory: undefined,
    updatedAt: Date.now(),
  }
}

// ==================== 分支 / 检查点 / 回滚（2026-09-14，路线图第 3 批） ====================
//
// 【三件事的语义，别搞混】
//   · **分支**：另开一场推演、只保留到第 N 条 —— **原推演原封不动**。用于「从这里换个走向试试」。
//   · **检查点**：场内的路标，连**记忆**一起存，随时可以回到那一刻。
//   · **回滚**：截回检查点。**回滚前自动留一份当前进度**（undoSnapshot），所以这一步是可逆的 ——
//     "不可逆的试验"没人敢下手，留一级撤销它才敢用。
//
// 与消息级操作同一个约定：这些函数**只构造新会话、不落库**，由调用方决定何时保存。

/**
 * 分支：复制一场推演并只保留到 `atMessageId`（含这一条）。找不到该条时返回 null。
 *
 * 🔴 **水位线必须重算，不能沿用** —— 三种情况要分开处理：
 *   · 水位线落在分支范围内 → 原样保留（记忆与它一致，边界正确）；
 *   · 水位线在分叉点**之后**（= 记忆里已经含了「分支里还没发生」的事）→ 把水位线退到分支末尾，
 *     **并把本场记忆一起清空**。只退水位线不清记忆的话，模型会引用一段被删掉的未来，
 *     表现是「它怎么知道还没发生的事」—— 这种 bug 很难从现象反推回来。
 *   · 没有水位线 / 水位线消息已被删 → 什么都不动（`messagesAfterWatermark` 会按"全都没总结"处理）。
 */
export function branchSession(
  s: TavernSession,
  atMessageId: string,
  existingTitles: string[] = [],
): TavernSession | null {
  const cut = s.messages.findIndex(m => m.id === atMessageId)
  if (cut < 0) return null
  const messages = s.messages.slice(0, cut + 1)
  const last = messages[messages.length - 1]

  let watermark = s.watermark
  let memory = s.memory
  // 先取出局部量：在闭包里用 s.watermark 会丢掉收窄（TS 只对能证明不变的引用负责）
  const wm = s.watermark
  const wmIdx = wm ? s.messages.findIndex(m => m.id === wm.messageId) : -1
  if (wm && wmIdx > cut) {
    watermark = last ? { messageId: last.id, at: now() } : undefined
    memory = undefined
  }

  return {
    ...s,
    id: uid(),
    title: branchTitle(s.title, existingTitles),
    messages,
    watermark,
    memory,
    // 检查点只带得过分支点之前的（后面那些属于"被截掉的那条时间线"）
    checkpoints: (s.checkpoints ?? []).filter(c => c.messageCount <= messages.length),
    undoSnapshot: undefined,
    createdAt: now(),
    updatedAt: now(),
  }
}

/**
 * 重说（reroll）后回收「本场记忆 + 水位线」。
 *
 * 重说会丢掉末尾那条 assistant、重新生成一条（**新 id**）。若水位线正好指着**被替换掉的那条**，
 * 说明「已总结进记忆的内容里含这次作废的回复」→ 必须**清记忆 + 水位线退到新末尾**；
 * 否则模型会引用一段被删掉的未来，症状是「Ta 记得还没发生的事」
 * （与 `branchSession` 同一套判据：别只退水位线、也别只清记忆）。
 *
 * ⚠️ 只处理**会话级** `memory`。自由模式的记忆是按角色分条存的、且只在「结束本轮对话」时整理，
 *    而归档后重说被挡 → 自由模式不存在「被总结过又被作废」的回复，故不涉及此函数。
 *
 * @param droppedId 被替换掉的那条消息 id；**传 undefined 表示本次没真替换**（取消 / 空回复），原样返回。
 */
export function rewindAfterReroll(s: TavernSession, droppedId?: string): TavernSession {
  if (!droppedId || s.watermark?.messageId !== droppedId) return s
  const last = s.messages[s.messages.length - 1]
  return {
    ...s,
    watermark: last ? { messageId: last.id, at: now() } : undefined,
    memory: undefined,
  }
}

/**
 * 分支后缀 —— 与 `branchTitle()` 写进去的命名约定**一字对应**。
 *
 * 🔴 **单一真源**：`branchTitle` 的「剥离」与 `groupSessionsByBranch` 的「父子反推」**共用这一个正则**。
 *    改命名约定只动这里。（若两处各写一份，改一处漏一处会**静默错位**：标题照旧生成、
 *    但左栏分组全部认不出来 —— 界面上看起来「就是没有分支」，不会报错。）
 */
const BRANCH_SUFFIX = / ·分支(\d+)$/

/** 取分支号（非分支返回 0）。同级排序用：`·分支2` 要排在 `·分支10` 前面。 */
export function branchNoOf(title: string): number {
  const m = BRANCH_SUFFIX.exec(title)
  return m ? Number(m[1]) : 0
}

/** 这个标题是不是分支（`·分支N` 结尾）。左栏据此决定「分支树」开关要不要出现。 */
export function isBranchTitle(title: string): boolean {
  return BRANCH_SUFFIX.test(title)
}

/**
 * 分支名避重：`原题 ·分支2`、`原题 ·分支3`…
 * 序号从 2 起（第 1 份就是原题本身），并**跳过已被占用的号** —— 删掉分支再建不会撞名。
 * 已有「·分支N」后缀的标题先剥掉，免得出现「… ·分支2 ·分支2」。
 */
export function branchTitle(title: string, existingTitles: string[] = []): string {
  const base = title.replace(BRANCH_SUFFIX, '')
  for (let i = 2; i < 1000; i++) {
    const t = `${base} ·分支${i}`
    if (!existingTitles.includes(t)) return t
  }
  return `${base} ·分支${existingTitles.length + 1}`
}

/** 左栏场次列表的一行（分支树视图用，2026-10-05 S1a） */
export type SessionTreeRow = {
  s: TavernSessionIndexItem
  /** 缩进层级：0 = 根场次；1 = 某个根场次的分支 */
  depth: 0 | 1
  /** 父场次不在此次传入的列表里（被筛选词滤掉 / 根已删）—— 界面据此给一句说明 */
  missingParent: boolean
}

/**
 * 把场次索引排成左栏要显示的顺序（S1a 分支树视图）。
 *
 * · `tree === false` ⇒ **原样平铺**（与加这个功能之前逐行一致 ⇒ 老行为零漂移）。
 * · `tree === true`  ⇒ 每个根场次后面**紧跟**它自己的分支（缩进一级）。
 *
 * 【父子从哪来】**不存 `parentId`**，完全由 `branchTitle()` 写的「 ·分支N」后缀反推 ——
 *   所以本函数与 `branchTitle` 是一对，改命名约定必须同时改两处（正则已共用 `BRANCH_SUFFIX`）。
 * 【为什么只有两层】`branchTitle` 会**先把标题里已有的 ` ·分支N` 剥掉再编号**
 *   （`'A ·分支2'` 的基名仍是 `'A'`）⇒「分支的分支」拿到的是同一个根，不可能出现三级。
 * 【孤儿分支】父不在此次列表里时**照样返回**（`missingParent: true`）——
 *   否则「加个筛选词，分支就凭空消失」，作者会以为数据丢了。
 */
export function groupSessionsByBranch(
  list: TavernSessionIndexItem[],
  tree: boolean,
): SessionTreeRow[] {
  if (!tree) return list.map(s => ({ s, depth: 0, missingParent: false }))

  const roots: TavernSessionIndexItem[] = []
  const kids = new Map<string, TavernSessionIndexItem[]>()
  for (const s of list) {
    const m = BRANCH_SUFFIX.exec(s.title)
    if (!m) { roots.push(s); continue }
    const base = s.title.slice(0, m.index)
    const arr = kids.get(base)
    if (arr) arr.push(s)
    else kids.set(base, [s])
  }

  const out: SessionTreeRow[] = []
  const shown = new Set<string>()
  for (const r of roots) {
    out.push({ s: r, depth: 0, missingParent: false })
    shown.add(r.id)
    const children = kids.get(r.title)
    if (!children) continue
    children.sort((a, b) => branchNoOf(a.title) - branchNoOf(b.title))
    for (const c of children) { out.push({ s: c, depth: 1, missingParent: false }); shown.add(c.id) }
  }
  // 剩下的都是「父不在此次列表里」的分支（根被筛掉 / 根已删）：仍要显示，别让它凭空消失
  for (const children of kids.values()) {
    children.sort((a, b) => branchNoOf(a.title) - branchNoOf(b.title))
    for (const c of children) if (!shown.has(c.id)) out.push({ s: c, depth: 1, missingParent: true })
  }
  return out
}

/** 在场内打个检查点（连记忆一起存 —— 回滚要还原的是「那一刻的完整状态」） */
export function addCheckpoint(s: TavernSession, label = ''): TavernSession {
  const cp: TavernCheckpoint = {
    id: uid(),
    label: label.trim(),
    messageCount: s.messages.length,
    watermark: s.watermark,
    memory: s.memory,
    at: now(),
  }
  return { ...s, checkpoints: [...(s.checkpoints ?? []), cp], updatedAt: now() }
}

export function dropCheckpoint(s: TavernSession, cpId: string): TavernSession {
  return { ...s, checkpoints: (s.checkpoints ?? []).filter(c => c.id !== cpId), updatedAt: now() }
}

/**
 * 回到某个检查点：消息截回那一刻，记忆与水位线一并还原。
 * **会把当前进度先存进 `undoSnapshot`** —— 于是「回滚」变成可撤销的动作（再点「撤销上次回滚」就回来）。
 */
export function rollbackToCheckpoint(s: TavernSession, cpId: string): TavernSession | null {
  const cp = (s.checkpoints ?? []).find(c => c.id === cpId)
  if (!cp) return null
  return {
    ...s,
    messages: s.messages.slice(0, cp.messageCount),
    watermark: cp.watermark,
    memory: cp.memory,
    // 只留一层：再回滚一次就覆盖它 —— 不做无限套娃（那会把「撤销」变成"往前翻历史"）
    undoSnapshot: { messages: s.messages, watermark: s.watermark, memory: s.memory, at: now() },
    updatedAt: now(),
  }
}

/** 撤销上一次回滚（没有快照时原样返回；调用方按 `undoSnapshot` 决定按钮显不显示） */
export function undoRollback(s: TavernSession): TavernSession {
  const u = s.undoSnapshot
  if (!u) return s
  return {
    ...s,
    messages: u.messages,
    watermark: u.watermark,
    memory: u.memory,
    undoSnapshot: undefined,
    updatedAt: now(),
  }
}

// ==================== 自由模式 · 检查点 / 回滚（F1，2026-10-05）====================
//
// 【与剧情模式那套的关系】下面四个函数与 `addCheckpoint` / `dropCheckpoint` /
//   `rollbackToCheckpoint` / `undoRollback` **一一对应**，但有一个本质差别：
//   · 剧情模式的记忆（`session.memory`）就在会话对象里 ⇒ 回滚是**纯改对象**的动作；
//   · 自由模式的记忆**按角色分条存在独立存储**（`G.memory(charId)`），不在会话里 ⇒
//     ① 存点要**一次快照 N 份**（由调用方读好传进来）；
//     ② 回滚要**把这 N 份写回存储**，所以回滚函数额外返回 `restore` 交给调用方落盘。
//   ⇒ 这四个仍是**纯函数**（不碰 db），落盘编排在 `useTavernFreeModel` 里。
//
// 🔴 为什么必须回滚记忆：不回滚的话「消息退回去了、Ta 却记得那些没发生的事」——
//   这正是自由模式独有的坑（剧情模式只有一份记忆，跟着会话一起回滚，不会分家）。

/** 存点（纯）：把「此刻的会话态 + N 份记忆」打包成一个检查点 */
function makeFreeCheckpoint(s: FreeSession, memories: FreeMemory[], label = ''): FreeCheckpoint {
  return {
    id: uid(),
    label: label.trim(),
    messageCount: s.messages.length,
    watermark: s.watermark,
    memories,
    vars: s.vars,
    at: now(),
  }
}

/** 把检查点挂到会话上（纯） */
export function addFreeCheckpoint(s: FreeSession, memories: FreeMemory[], label = ''): FreeSession {
  return {
    ...s,
    checkpoints: [...(s.checkpoints ?? []), makeFreeCheckpoint(s, memories, label)],
    updatedAt: now(),
  }
}

export function dropFreeCheckpoint(s: FreeSession, cpId: string): FreeSession {
  return { ...s, checkpoints: (s.checkpoints ?? []).filter(c => c.id !== cpId), updatedAt: now() }
}

/**
 * 回到某个检查点（纯）。返回新会话 + **要写回存储的记忆**。
 *
 * `currentMemories` = 此刻的 N 份记忆（调用方读好传进来）—— 它得进 `undoSnapshot`，
 * 否则「撤销上次回滚」无处可取（记忆不在会话对象里，这是与剧情模式最大的实现差异）。
 */
export function rollbackFreeToCheckpoint(
  s: FreeSession,
  cpId: string,
  currentMemories: FreeMemory[],
): { session: FreeSession; restore: FreeMemory[] } | null {
  const cp = (s.checkpoints ?? []).find(c => c.id === cpId)
  if (!cp) return null
  return {
    session: {
      ...s,
      messages: s.messages.slice(0, cp.messageCount),
      watermark: cp.watermark,
      vars: cp.vars,
      // 只留一层：再回滚一次就覆盖它 —— 与剧情模式同一条纪律（不做无限套娃）
      undoSnapshot: {
        messages: s.messages, watermark: s.watermark, memories: currentMemories, vars: s.vars, at: now(),
      },
      updatedAt: now(),
    },
    restore: cp.memories,
  }
}

/** 撤销上一次回滚（纯）。返回新会话 + 要写回存储的记忆；没有快照时返回 null（调用方按 `undoSnapshot` 显示按钮） */
export function undoFreeRollback(s: FreeSession): { session: FreeSession; restore: FreeMemory[] } | null {
  const u = s.undoSnapshot
  if (!u) return null
  return {
    session: {
      ...s,
      messages: u.messages,
      watermark: u.watermark,
      vars: u.vars,
      undoSnapshot: undefined,
      updatedAt: now(),
    },
    restore: u.memories,
  }
}
