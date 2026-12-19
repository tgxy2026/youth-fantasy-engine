/**
 * 搜索查询内核（4.0 · Phase A）
 *
 * 【为什么新造一支】3.9.5 的 `searchReplace.ts` 把匹配写死成 `indexOf` 字面 + 区分大小写 +
 * split/join 替换；要加大小写开关、全字匹配、正则与捕获组时，继续在旧接口上叠参数会让调用点
 * 出现两套匹配规则。这里把「查询 → 匹配器」收成一份纯函数内核，旧的 searchReplace 导出只做
 * 兼容包装，默认语义与 3.9.5 逐字一致。
 *
 * 口径：
 *  · 字面模式（默认）：转义元字符后走 RegExp 字面匹配；`text` 两端空白先 trim（与旧 indexOf 口径一致）；
 *  · 正则模式：`g` 由内核统一加（用户不用写 /.../g）；`caseSensitive=false` 时加 `i`；
 *  · 全字匹配（中文口径）：命中区首尾相邻字符都**不是**词字符才算全字。
 *    词字符 = ASCII 字母/数字/下划线 + CJK 统一汉字（含扩展 A/B）。
 *    所以 `中州` 在「去中州城」里不算全字，在「，中州。」里算全字；英文 `ed` 在 `red` 里不算全字。
 *    不能直接用 JS `\b`：它只认 ASCII `\w`，中文会被当成无边界导致全字匹配整体失效。
 *  · 零宽匹配（`^`、`$`、`(?=x)`）：允许命中；扫描/替换都按码点前进一步防死循环（EOF 处直接停）；
 *  · 灾难防护：正则长度上限、嵌套无界量词拦截（如 `(a+)+`）、单文本命中上限（超出标 truncated）。
 *    替换本身按流式扫描永不截断；上限只影响结果统计/显示。
 */
export interface SearchQuery {
  /** 用户原始输入（字面模式 trim；正则模式原样） */
  text: string
  /** true = 字面匹配（默认，旧行为）；false = 正则 */
  literal: boolean
  /** 区分大小写（默认 true，旧 indexOf 行为） */
  caseSensitive: boolean
  /** 全字匹配（默认 false） */
  wholeWord: boolean
}

export interface MatchSpan {
  index: number
  length: number
}

export interface CompiledQuery {
  valid: boolean
  error?: string
  query: SearchQuery
  /** 归一化后的查询文本（字面模式已 trim；正则为原样） */
  text: string
  /** 正则捕获组个数（字面模式恒 0） */
  captureCount: number
  /** 从 from 起找下一处命中 */
  findNext(text: string, from: number): MatchSpan | null
  /** 收集全部命中（最多 maxMatches 条；truncated = 还有更多） */
  findAll(text: string, maxMatches?: number): { matches: MatchSpan[]; truncated: boolean }
  /** 零分配统计命中数并仅收集前 sampleLimit 条 Span（大书列表展示专用） */
  countAndSample(
    text: string,
    sampleLimit: number,
    maxMatches?: number,
  ): { count: number; samples: MatchSpan[]; truncated: boolean }
  /** 按查询替换全部命中（正则展开 $ 引用；字面逐字） */
  replaceAll(text: string, replacement: string): string
  /** 第一处命中及展开后的替换文本（供替换预览样例） */
  firstReplacement(text: string, replacement: string): { span: MatchSpan; expanded: string } | null
  /** 替换文本里的非法捕获引用提示（无问题返回 undefined） */
  replacementWarning(replacement: string): string | undefined
}

export const MAX_PATTERN_LENGTH = 200
export const MAX_MATCHES_PER_TEXT = 50_000

/** 执行替换 / 预览时允许的捕获组引用说明（供界面 tooltip 与文档同源） */
export const REGEX_REPLACEMENT_HELP = '支持 $1…$9 捕获组、$&（整段命中）、$$（字面 $）'

/** 词字符：ASCII 字母/数字/下划线 + CJK 统一汉字（含扩展 A/B） */
export function isWordChar(ch: string): boolean {
  if (!ch) return false
  const code = ch.codePointAt(0)
  if (code === undefined) return false
  return (
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    code === 95 ||
    (code >= 0x3400 && code <= 0x4dbf) ||
    (code >= 0x4e00 && code <= 0x9fff) ||
    (code >= 0x20000 && code <= 0x2a6df)
  )
}

function charBefore(text: string, index: number): string {
  if (index <= 0) return ''
  const code = text.charCodeAt(index - 1)
  if (code >= 0xdc00 && code <= 0xdfff && index >= 2) return text.slice(index - 2, index)
  return text.slice(index - 1, index)
}

function charAfter(text: string, index: number): string {
  if (index >= text.length) return ''
  const cp = text.codePointAt(index)
  return cp === undefined ? '' : String.fromCodePoint(cp)
}

/** 全字判定：命中区首尾相邻字符都不是词字符（空串命中只看两侧边界） */
export function isWholeWordSpan(text: string, index: number, length: number): boolean {
  const start = Math.max(0, index)
  const end = Math.min(text.length, index + Math.max(0, length))
  return !isWordChar(charBefore(text, start)) && !isWordChar(charAfter(text, end))
}

/** 前进一步（零宽匹配防死循环；按码点避免拆开代理对） */
function advanceIndex(text: string, index: number): number {
  if (index >= text.length) return text.length + 1
  const cp = text.codePointAt(index)
  return index + (cp !== undefined && cp > 0xffff ? 2 : 1)
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function parseQuantifier(pattern: string, at: number): { unbounded: boolean; end: number } | null {
  const c = pattern[at]
  if (c === '+' || c === '*') return { unbounded: true, end: at + 1 }
  if (c === '?') return { unbounded: false, end: at + 1 }
  if (c !== '{') return null
  const close = pattern.indexOf('}', at)
  if (close < 0) return null
  const m = /^(\d+)(?:,(\d*))?$/.exec(pattern.slice(at + 1, close))
  if (!m) return null
  return { unbounded: m[2] !== undefined && m[2] === '', end: close + 1 }
}

/**
 * 轻量回溯爆炸预警：拒绝「组本身被无界量词修饰、组内又含无界量词」的写法（`(a+)+`、`(\d*)*`、`(a+){2,}`）。
 * 不是完整正则分析器，只为拦下最常见的灾难回溯；有界量词（`(\d{1,3})+`）不拦。
 */
function hasNestedUnboundedQuantifier(pattern: string): boolean {
  const stack: boolean[] = [false]
  let inClass = false
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i]
    if (c === '\\') { i++; continue }
    if (inClass) { if (c === ']') inClass = false; continue }
    if (c === '[') { inClass = true; continue }
    if (c === '(') { stack.push(false); continue }
    if (c === ')') {
      const inner = stack.pop()
      if (stack.length === 0) return false
      if (inner) {
        const q = parseQuantifier(pattern, i + 1)
        if (q?.unbounded) return true
      }
      stack[stack.length - 1] = stack[stack.length - 1] || !!inner
      continue
    }
    const q = parseQuantifier(pattern, i)
    if (q) {
      if (q.unbounded) stack[stack.length - 1] = true
      i = q.end - 1
    }
  }
  return false
}

function countCaptureGroups(pattern: string): number {
  try {
    const m = new RegExp(`(?:${pattern})|`).exec('')
    return m ? Math.max(0, m.length - 1) : 0
  } catch {
    return 0
  }
}

/**
 * 展开替换文本（仅正则模式启用 `$` 语法；字面模式原样返回，保持 3.9.5 split/join 的逐字行为）。
 * captures 与 RegExpExecArray 同构：captures[0] = 整段命中，captures[n] = 第 n 组。
 */
export function expandReplacement(
  replacement: string,
  match: string,
  captures: ArrayLike<string | undefined>,
  regexMode: boolean,
): string {
  if (!regexMode) return replacement
  const groupCount = Math.max(0, captures.length - 1)
  let out = ''
  for (let i = 0; i < replacement.length; i++) {
    const c = replacement[i]
    if (c !== '$' || i === replacement.length - 1) { out += c; continue }
    const next = replacement[i + 1]
    if (next === '$') { out += '$'; i++; continue }
    if (next === '&') { out += match; i++; continue }
    if (next >= '0' && next <= '9') {
      const d1 = next.charCodeAt(0) - 48
      const third = replacement[i + 2]
      const hasTwo = third !== undefined && third >= '0' && third <= '9'
      const two = hasTwo ? d1 * 10 + (third.charCodeAt(0) - 48) : -1
      if (hasTwo && two >= 1 && two <= groupCount) { out += captures[two] ?? ''; i += 2; continue }
      if (d1 >= 1 && d1 <= groupCount) { out += captures[d1] ?? ''; i += 1; continue }
      out += '$' + (hasTwo ? next + third : next)
      i += hasTwo ? 2 : 1
      continue
    }
    out += '$'
  }
  return out
}

/** 编译查询为匹配器；非法查询不抛异常，返回 `{ valid: false, error }` 供界面显示 */
export function compileQuery(input: SearchQuery): CompiledQuery {
  const query: SearchQuery = {
    text: typeof input.text === 'string' ? input.text : '',
    literal: input.literal !== false,
    caseSensitive: input.caseSensitive !== false,
    wholeWord: !!input.wholeWord,
  }
  const text = query.literal ? query.text.trim() : query.text
  const fail = (error: string): CompiledQuery => ({
    valid: false,
    error,
    query,
    text,
    captureCount: 0,
    findNext: () => null,
    findAll: () => ({ matches: [], truncated: false }),
    countAndSample: () => ({ count: 0, samples: [], truncated: false }),
    replaceAll: hay => hay,
    firstReplacement: () => null,
    replacementWarning: () => undefined,
  })
  if (!text) return fail('请输入要查找的内容')

  let re: RegExp
  if (query.literal) {
    re = new RegExp(escapeRegExp(text), 'g' + (query.caseSensitive ? '' : 'i'))
  } else {
    if (text.length > MAX_PATTERN_LENGTH) return fail(`正则表达式过长（上限 ${MAX_PATTERN_LENGTH} 字符）`)
    if (hasNestedUnboundedQuantifier(text)) {
      return fail('正则里存在嵌套的无界量词（如 (a+)+），可能引发回溯卡死，请改写后再搜索')
    }
    try {
      re = new RegExp(text, 'g' + (query.caseSensitive ? '' : 'i'))
    } catch (e) {
      return fail(`正则表达式无效：${e instanceof Error ? e.message : String(e)}`)
    }
  }
  const captureCount = query.literal ? 0 : countCaptureGroups(text)
  const wholeWordOk = (hay: string, index: number, length: number): boolean =>
    !query.wholeWord || isWholeWordSpan(hay, index, length)

  const findNext = (hay: string, from: number): MatchSpan | null => {
    if (!hay) return null
    let pos = Math.max(0, Math.min(from, hay.length + 1))
    for (let guard = 0; guard <= hay.length; guard++) {
      re.lastIndex = pos
      const m = re.exec(hay)
      if (!m) return null
      const index = m.index
      const length = m[0].length
      if (wholeWordOk(hay, index, length)) return { index, length }
      const next = length === 0 ? advanceIndex(hay, index) : index + 1
      pos = next > index ? next : index + 1
    }
    return null
  }

  const findAll = (hay: string, maxMatches = MAX_MATCHES_PER_TEXT): { matches: MatchSpan[]; truncated: boolean } => {
    const matches: MatchSpan[] = []
    if (!hay || maxMatches <= 0) return { matches, truncated: false }
    let pos = 0
    while (pos <= hay.length) {
      const m = findNext(hay, pos)
      if (!m) break
      matches.push(m)
      const next = m.length === 0 ? advanceIndex(hay, m.index) : m.index + m.length
      if (matches.length >= maxMatches) {
        const more = findNext(hay, next)
        return { matches, truncated: !!more }
      }
      pos = next
    }
    return { matches, truncated: false }
  }

  const countAndSample = (
    hay: string,
    sampleLimit: number,
    maxMatches = MAX_MATCHES_PER_TEXT,
  ): { count: number; samples: MatchSpan[]; truncated: boolean } => {
    const samples: MatchSpan[] = []
    if (!hay || maxMatches <= 0) return { count: 0, samples, truncated: false }
    let count = 0
    let pos = 0
    while (pos <= hay.length) {
      re.lastIndex = pos
      const m = re.exec(hay)
      if (!m) break
      const index = m.index
      const length = m[0].length
      if (!wholeWordOk(hay, index, length)) {
        const next = length === 0 ? advanceIndex(hay, index) : index + 1
        pos = next > index ? next : index + 1
        continue
      }
      count++
      if (samples.length < sampleLimit) samples.push({ index, length })
      const next = length === 0 ? advanceIndex(hay, index) : index + length
      if (count >= maxMatches) {
        const more = findNext(hay, next)
        return { count, samples, truncated: !!more }
      }
      pos = next
    }
    return { count, samples, truncated: false }
  }

  const replaceAll = (hay: string, replacement: string): string => {
    if (!hay) return hay
    let out = ''
    let copied = 0
    let pos = 0
    while (pos <= hay.length) {
      re.lastIndex = pos
      const m = re.exec(hay)
      if (!m) break
      const index = m.index
      const full = m[0]
      const length = full.length
      if (!wholeWordOk(hay, index, length)) {
        const next = length === 0 ? advanceIndex(hay, index) : index + 1
        pos = next > index ? next : index + 1
        continue
      }
      out += hay.slice(copied, index)
      out += expandReplacement(replacement, full, m, !query.literal)
      copied = index + length
      if (length === 0) {
        if (index >= hay.length) { pos = index + 1; break }
        pos = advanceIndex(hay, index)
      } else {
        pos = index + length
      }
    }
    out += hay.slice(copied)
    return out
  }

  const firstReplacement = (hay: string, replacement: string): { span: MatchSpan; expanded: string } | null => {
    if (!hay) return null
    let pos = 0
    for (let guard = 0; guard <= hay.length; guard++) {
      re.lastIndex = pos
      const m = re.exec(hay)
      if (!m) return null
      const index = m.index
      const length = m[0].length
      if (!wholeWordOk(hay, index, length)) {
        const next = length === 0 ? advanceIndex(hay, index) : index + 1
        pos = next > index ? next : index + 1
        continue
      }
      return { span: { index, length }, expanded: expandReplacement(replacement, m[0], m, !query.literal) }
    }
    return null
  }

  const replacementWarning = (replacement: string): string | undefined => {
    if (query.literal) return undefined
    const missing = new Set<string>()
    for (let i = 0; i < replacement.length; i++) {
      if (replacement[i] !== '$') continue
      const next = replacement[i + 1]
      if (next === undefined) break
      if (next === '$' || next === '&') { i++; continue }
      if (next >= '0' && next <= '9') {
        const d1 = next.charCodeAt(0) - 48
        const third = replacement[i + 2]
        const hasTwo = third !== undefined && third >= '0' && third <= '9'
        const two = hasTwo ? d1 * 10 + (third.charCodeAt(0) - 48) : -1
        if (hasTwo && two >= 1 && two <= captureCount) { i += 2; continue }
        if (d1 >= 1 && d1 <= captureCount) { i += 1; continue }
        missing.add('$' + (hasTwo ? next + third : next))
        i += hasTwo ? 2 : 1
        continue
      }
    }
    if (missing.size === 0) return undefined
    return `替换文本里的 ${[...missing].join('、')} 没有对应捕获组（当前正则共 ${captureCount} 个），将按字面输出`
  }

  return {
    valid: true,
    query,
    text,
    captureCount,
    findNext,
    findAll,
    countAndSample,
    replaceAll,
    firstReplacement,
    replacementWarning,
  }
}
