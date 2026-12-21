/**
 * 酒馆模式 · 世界书（纯逻辑层，不碰存储与 React）：词条级关键词命中 + 递归激活（上限 2 轮）。
 * 剧情/自由模式各自适配数据源（world.ts / story.ts），仅共用本层判据。
 * 兼容红线：无 keys 的条目视为总是注入，老数据渲染结果与 worldToText 一致。
 */

/** 一个世界书词条。与 ST 的 World Info entry 概念对应，但字段更少（够用即可）。 */
export type WorldEntry = {
  id: string
  /** 词条名（渲染时的标题，如「城南旧事」） */
  title: string
  /** 正文 */
  body: string
  /**
   * 触发关键词。**为空 = 总是注入**（与 `shouldInjectWorld` 的空关键词语义一致）。
   * 命中规则：正文（haystack）里 `includes` 任一关键词即命中（大小写不敏感）。
   */
  keys: string[]
  /**
   * 触发概率 0–1（1 = 必中）。命中关键词后还要过这道随机闸 ——
   * 用于「这个设定偶尔提一下就好」的场景。**0 视为 0（不外扩）**，负数按 0、>1 按 1 收口。
   */
  prob: number
  /** 排序权重（小的在前）；渲染时按它稳定排序，保证同一份数据每次拼出的文本一致 */
  order: number
  /** 是否允许它激活别的词条（递归扫描的开关，逐条控制） */
  recursive: boolean
  /** 常驻：即使没命中关键词也注入（等价于 keys 为空的常用写法，但语义更明确） */
  constant?: boolean
  /**
   * 四色灯（2026-10-05）：`on` 常驻 / `hit` 触发 / `ref` 引荐 / `off` 休眠。
   * **不存也无妨** —— 缺省时由 `constant` / `keys` / `recursive` 推导（老数据同形）。
   */
  state?: EntryState
  /**
   * 休眠开关。为 `true` 时本条不参与任何判定（留在库里）。
   * 与 `state: 'off'` 等价 —— 界面走 `state`，老数据可能只有这个布尔。
   */
  off?: boolean
}

/** 词条的默认值（新建时用）。`prob: 1` = 默认必中，别让作者一建词条就随机消失。 */
export function emptyWorldEntry(init: Partial<WorldEntry> = {}): WorldEntry {
  return {
    id: '', title: '', body: '', keys: [], prob: 1, order: 0, recursive: true,
    ...init,
  }
}

/** 递归扫描轮数上限（ST 默认 2）。 */
export const MAX_RECURSION_ROUNDS = 2

// ============================================================
// 四色灯（2026-10-05）
// ============================================================
/** 词条四态：on 常驻 / hit 触发 / ref 引荐（仅递归轮）/ off 休眠。缺省由旧字段推导以保持老数据等价。 */
export type EntryState = 'on' | 'hit' | 'ref' | 'off'

export const ENTRY_STATE_LABEL: Record<EntryState, string> = {
  on: '常驻',
  hit: '触发',
  ref: '引荐',
  off: '休眠',
}

export const ENTRY_STATE_HINT: Record<EntryState, string> = {
  on: '每轮都带上这一条（不写触发词，或明确设成常驻）',
  hit: '提到这些触发词时才带上这一条',
  ref: '不主动触发；其他词条的正文里提到它时，才被带进来',
  off: '这一条暂时不参与（留在库里，随时可以点亮）',
}

/**
 * 把任意来源的「像词条的东西」规整成 `WorldEntry`（宽容读旧数据，绝不抛）。
 * 老数据可能只有 `{id,title,body}` —— 缺的字段一律取默认值 ⇒ 总是注入。
 */
export function normalizeEntry(raw: unknown, idx = 0): WorldEntry | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const title = String(r.title ?? '').trim()
  const body = String(r.body ?? '').trim()
  if (!title && !body) return null
  const rawKeys = Array.isArray(r.keys) ? r.keys : (Array.isArray(r.keywords) ? r.keywords : [])
  const keys = rawKeys.map(k => String(k ?? '').trim()).filter(Boolean)
  const rawProb = r.prob
  const prob = typeof rawProb === 'number' && Number.isFinite(rawProb)
    ? Math.max(0, Math.min(1, rawProb))
    : 1
  const rawOrder = r.order
  return {
    id: String(r.id ?? `e${idx}`),
    title,
    body,
    keys,
    prob,
    order: typeof rawOrder === 'number' && Number.isFinite(rawOrder) ? rawOrder : idx,
    // 缺省 true：老数据（没有这个字段）的正文照样能激活别的条目，与「不设限」的直觉一致
    recursive: r.recursive === undefined ? true : !!r.recursive,
    constant: r.constant === undefined ? undefined : !!r.constant,
    // 四色灯：只在源数据里存在时才回填（老数据不该被塞新键）
    state: isEntryState(r.state) ? r.state : undefined,
    off: r.off === undefined ? undefined : !!r.off,
  }
}

function isEntryState(v: unknown): v is EntryState {
  return v === 'on' || v === 'hit' || v === 'ref' || v === 'off'
}

/** 取词条灯色：优先显式 state，缺省按 off → 常驻 → !recursive(ref) → hit 推导（与旧语义一对一）。 */
export function entryStateOf(e: WorldEntry): EntryState {
  if (e.state) return e.state
  if (e.off) return 'off'
  if (isAlwaysOn(e)) return 'on'
  if (!e.recursive) return 'ref'
  return 'hit'
}

/** 该词条是否「总是注入」（常驻 或 没有关键词） */
export function isAlwaysOn(e: WorldEntry): boolean {
  return !!e.constant || e.keys.length === 0
}

/** 单个词条是否被这段文本命中（大小写不敏感）。总是注入的词条恒 true。 */
export function entryHits(e: WorldEntry, haystack: string): boolean {
  if (isAlwaysOn(e)) return true
  const h = String(haystack ?? '').toLowerCase()
  if (!h) return false
  return e.keys.some(k => h.includes(k.toLowerCase()))
}

/** 概率闸。`rand` 可注入以便单测确定化（默认 `Math.random`）。 */
function passProb(e: WorldEntry, rand: () => number): boolean {
  if (e.prob >= 1) return true
  if (e.prob <= 0) return false
  return rand() < e.prob
}

export type PickOptions = {
  /** 随机源（测试注入） */
  rand?: () => number
  /** 递归轮数上限（默认 2） */
  maxRounds?: number
}

export type PickResult = {
  /** 选中的词条（已按 order 稳定排序） */
  hits: WorldEntry[]
  /** 被概率闸挡掉的词条 id（供界面「为什么没注入」提示用） */
  skippedByProb: string[]
  /**
   * 每条命中的**来源**（2026-10-05 加，供「逐条取舍」判优先级 + 界面展示）：
   * `direct` = 第 1 轮直接命中（或常驻）；`recursive` = 递归轮被引荐进来。
   */
  origin: Map<WorldEntry, 'direct' | 'recursive'>
}

/**
 * 选出该注入的词条（含递归激活，visited 去重）。
 * 概率闸在每轮命中时判，未通过者记入 skippedByProb 且不进下一轮 haystack。
 * 显式 state:'ref' 仅在递归轮参与；state:'off' / off 全程跳过。
 */
export function pickEntries(pool: readonly WorldEntry[], haystack: string, opts: PickOptions = {}): PickResult {
  const rand = opts.rand ?? Math.random
  const maxRounds = Math.max(1, opts.maxRounds ?? MAX_RECURSION_ROUNDS)

  const hits: WorldEntry[] = []
  const skippedByProb: string[] = []
  const origin = new Map<WorldEntry, 'direct' | 'recursive'>()
  // 🔴 去重键不能只用 `id`：id 为空串的条目（手工构造 / 老数据缺 id）会互相顶掉，
  //    表现为「只注入了第一条」。优先用 id，缺失时退回「池内下标」——两者都稳定。
  const keyOf = (e: WorldEntry, i: number) => (e.id ? `id:${e.id}` : `at:${i}`)
  const visited = new Set<string>()

  // 第 1 轮：原始文本
  let scanText = String(haystack ?? '')
  for (let round = 0; round < maxRounds; round++) {
    // 本轮新激活的条目正文（下一轮的扫描素材）
    const nextTexts: string[] = []
    for (let i = 0; i < pool.length; i++) {
      const e = pool[i]
      const key = keyOf(e, i)
      if (visited.has(key)) continue
      // 休眠：全程不参与（也不进 visited 之外的任何集合）
      if (e.state === 'off' || (!e.state && e.off)) { visited.add(key); continue }
      // 引荐：只在递归轮参与（显式 state 才生效 —— 老数据保持老语义）
      if (round === 0 && e.state === 'ref') continue
      if (!entryHits(e, scanText)) continue
      // 命中了，但要过概率闸
      if (!passProb(e, rand)) {
        visited.add(key)   // 记下来免得每轮重复判（概率判两次结果会走样）
        skippedByProb.push(e.id || `at:${i}`)
        continue
      }
      visited.add(key)
      hits.push(e)
      origin.set(e, round === 0 ? 'direct' : 'recursive')
      // 只有 recursive 的词条才把正文贡献给下一轮
      if (e.recursive) {
        nextTexts.push(`${e.title}\n${e.body}`)
      }
    }
    // 本轮没有任何新条目 ⇒ 递归无意义，提前收工
    if (!nextTexts.length) break
    scanText = nextTexts.join('\n')
  }

  // 🔴 稳定排序：order 小的在前；order 相同按在原池里的下标（保证同一份数据每次拼出同一串）
  const idxOf = new Map<WorldEntry, number>()
  pool.forEach((e, i) => { if (!idxOf.has(e)) idxOf.set(e, i) })
  hits.sort((a, b) => (a.order - b.order) || ((idxOf.get(a) ?? 0) - (idxOf.get(b) ?? 0)))

  return { hits, skippedByProb, origin }
}

export type RenderOptions = {
  /** 总长度上限（超出截断并注明）。不传 = 不限制 */
  maxChars?: number
  /** 截断提示语（可覆盖，便于两模式说自己的话） */
  truncateNote?: string
  /**
   * 逐条取舍时的**来源表**（`pickEntries` 的 `origin`）。给了就按 ST 的优先级砍：
   * 常驻 → 直接命中 → 引荐命中；同级按 order 大者优先（越靠后的对输出影响越大）。
   * 不给则退回「按传入顺序从后往前砍」的保守行为。
   */
  origin?: Map<WorldEntry, 'direct' | 'recursive'>
}

/** 渲染结果：文本 + **被额度挡掉的条目**（界面要如实告诉作者「哪几条没进去」） */
export type RenderResult = {
  text: string
  /** 因超出额度而**整条**未注入的词条 */
  dropped: WorldEntry[]
}

/**
 * 逐条取舍：按 ST 的口径排出「预算不够时先砍谁」。
 *
 * ST 的分配顺序（官方文档）：常量条目最先 → 然后顺序号大的 → **直接命中的优先于
 * 递归（引荐）命中的**。这里照搬，但把「顺序号大者优先」放到同级内部。
 *
 * 返回一个**从后往前砍**的序列（越靠前越该保留）：
 *   1. 常驻（`isAlwaysOn`）—— 定调内容，砍它等于整层没了
 *   2. 直接命中（`origin === 'direct'`）—— 作者写了触发词、且真被提到了
 *   3. 引荐命中 —— 被别的条目顺带拉进来的
 * 同级内按 order **降序**（大的先保留）—— 与 ST「顺序号大的先插入、影响更大」一致。
 */
function dropOrder(hits: readonly WorldEntry[], origin?: Map<WorldEntry, 'direct' | 'recursive'>): WorldEntry[] {
  const rank = (e: WorldEntry): number => {
    if (isAlwaysOn(e)) return 0
    if (!origin) return 1
    return origin.get(e) === 'recursive' ? 2 : 1
  }
  // 保留优先级高的在前 ⇒ 从尾部（优先级最低）开始砍
  return [...hits].sort((a, b) => (rank(a) - rank(b)) || (b.order - a.order))
}

/**
 * 把选中的词条渲染成注入用文本。
 *
 * 格式与 `world.ts` 的 `worldToText` **逐字一致**（`〖标题〗\n正文` 之间空一行），
 * 这样老数据（无 keys）走这里与走老的 `worldToText` 得到同样的结果 —— 等价性红线。
 *
 * 【超限行为：逐条取舍，不切字符串】（2026-10-05 改，对齐 ST）
 *   改造前是 `text.slice(0, max)` —— 会把**最后一条切一半**，作者看到的是
 *   「设定写到一半断了」，而且界面没法告诉他是哪条被切了。
 *   现在改成：按 `dropOrder` 的优先级**逐条**剔除，直到装得下。
 *   实在一条都装不下（第一条本身就超）时才回退到截断，并注明。
 *
 * 🔴 **不设 `maxChars` 时行为完全不变**（老路径的等价性）：不砍任何条目。
 */
export function renderEntries(hits: readonly WorldEntry[], opts: RenderOptions = {}): RenderResult {
  const parts: string[] = []
  for (const e of hits) {
    const body = (e.body ?? '').trim()
    const title = (e.title ?? '').trim()
    if (!body && !title) continue
    parts.push(title ? `〖${title}〗\n${body}` : body)
  }
  const max = opts.maxChars
  // 不限额 / 不超限：原样返回（老路径走这里，行为一字不变）
  if (typeof max !== 'number' || max <= 0) return { text: parts.join('\n\n'), dropped: [] }
  const full = parts.join('\n\n')
  if (full.length <= max) return { text: full, dropped: [] }

  const note = opts.truncateNote ?? '\n（世界书较长，此处已截断 —— 建议精简词条或收紧关键词）'
  // 逐条剔除：**从优先级最低的开始，累进地砍**，一装下就停。
  // 🔴 为什么是「累进」而不是「逐条单独试删」（2026-10-05 六维审计 D6）：
  //    旧写法对每条单独试删（试删后仍超就 `continue` 去试更高优先级那条），
  //    会出现**优先级反转** —— 低优先级但很大的条目留着、高优先级但很小的条目被砍掉，
  //    与 `dropOrder` 承诺的「常驻 → 直接命中 → 引荐」正好相反。
  //    累进删保证：被砍的永远是最低优先级那一批。
  const order = dropOrder(hits, opts.origin)
  const dropped: WorldEntry[] = []
  const kept = new Set(hits)
  const renderSet = (set: Set<WorldEntry>) => [...set]
    .map(x => {
      const b = (x.body ?? '').trim()
      const t = (x.title ?? '').trim()
      return t ? `〖${t}〗\n${b}` : b
    })
    .filter(Boolean)
    .join('\n\n')
  let text = full
  for (let i = order.length - 1; i >= 0; i--) {
    const e = order[i]
    if (!kept.has(e)) continue
    // 至少保留一条：只剩它就停（下面兜底截断）
    if (kept.size <= 1) break
    kept.delete(e)
    dropped.push(e)
    text = renderSet(kept)
    if (text.length <= max) break
  }
  // 兜底：全部砍完（或只剩常驻）仍超 ⇒ 只能截断（并注明是截断而非取舍）
  if (text.length > max) {
    text = text.slice(0, max) + note
    return { text, dropped }
  }
  return { text: dropped.length ? `${text}\n（已达本层额度，另有 ${dropped.length} 条未注入）` : text, dropped }
}

/**
 * 一步到位：选 + 渲染（调用方最常用的形态）。
 * `pool` 为空 ⇒ 返回空串（整层不出现，与既有「空设定不注入」一致）。
 *
 * `dropped` = 因额度不够被**整条**剔除的词条（界面据此如实提示，不静默丢）。
 */
export function buildWorldBookText(
  pool: readonly WorldEntry[],
  haystack: string,
  opts: PickOptions & RenderOptions = {},
): { text: string; hits: WorldEntry[]; skippedByProb: string[]; dropped: WorldEntry[]; origin: Map<WorldEntry, 'direct' | 'recursive'> } {
  if (!pool.length) return { text: '', hits: [], skippedByProb: [], dropped: [], origin: new Map() }
  const { hits, skippedByProb, origin } = pickEntries(pool, haystack, opts)
  const { text, dropped } = renderEntries(hits, { ...opts, origin })
  return { text, hits, skippedByProb, dropped, origin }
}
