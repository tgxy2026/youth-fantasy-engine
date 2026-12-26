// ============ 描写素材库 · 共享纯逻辑（4.1.1 · Phase 1）============
//
// 🔴 唯一契约真源是 `shared/proseLibrary.json`（枚举 / 上限 / 默认值 / 动作预算 / 召回参数）。
//    本文件只放**不碰 IO 的纯函数**：渲染侧（src/lib/prose/*）与主进程（electron/proseLibraryIpc.cjs）
//    共用同一份实现 —— 两边各写一份必然漂移。
//
// 纯函数清单：
//   countWords            与 src/lib/editor/textStats.ts 的 countWords('text') 逐字符一致（有对拍测试）
//   normalizeSettings     设置归一化（缺字段 / 类型不对 / 脏值逐项回退默认）
//   parseCard / serializeCard  卡片 Markdown 格式 v1 读写
//   validateCard          主进程 saveCard 的权威校验
//   checkQuoteInSource / applyReplacements / validateCandidateShape  自动整理候选的共享校验原语
//   similarity / fingerprint   查重（字符 n-gram Dice）
//   nextCardId            编号生成 pm-YYYYMMDD-NNN
//   resolveInsideDir / checkDirAllowed  路径安全
//   selectForRecall       召回打分 / 多样性 / 冷却 / 预算整张装入

import path from 'node:path'
import crypto from 'node:crypto'
import CONTRACT from './proseLibrary.json' with { type: 'json' }

const LIMITS = CONTRACT.limits
const DEFAULTS = CONTRACT.defaults
const CARD_ID_RE = /^pm-\d{8}-\d{3}$/
const SCHEMA_VERSION = CONTRACT.schema
const CORPUS_PACK_FORMAT = 'yfe-prose-pack'

// ---------- 字数口径（与 src/lib/editor/textStats.ts 的 countWords(text, 'text') 等价） ----------
const SINGLE_LETTER_RE = /^[\p{L}\p{N}]$/u
const IS_CJK_COMMON_PUNCT = (c) =>
  c === 0x3001 || c === 0x3002
  || (c >= 0x3008 && c <= 0x3011)
  || (c >= 0x3014 && c <= 0x3017)
  || c === 0x2014 || c === 0x2015
  || c === 0x2018 || c === 0x2019
  || c === 0x201c || c === 0x201d
  || c === 0x2026 || c === 0x00b7
  || c === 0xff01 || c === 0xff02
  || c === 0xff08 || c === 0xff09
  || c === 0xff0c || c === 0xff0d
  || c === 0xff0e || c === 0xff0f
  || c === 0xff1a || c === 0xff1b
  || c === 0xff1f

function countWords(text) {
  if (!text) return 0
  let letters = 0
  const len = text.length
  for (let i = 0; i < len; i++) {
    const c = text.charCodeAt(i)
    if (c >= 0x4e00 && c <= 0x9fff) { letters++; continue }
    if (c < 0x80) {
      if ((c >= 0x30 && c <= 0x39) || (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a)) letters++
      continue
    }
    if (c === 0x3000) continue
    if (IS_CJK_COMMON_PUNCT(c)) continue
    const cp = text.codePointAt(i)
    if (cp > 0xffff) i++
    const ch = String.fromCodePoint(cp)
    if (SINGLE_LETTER_RE.test(ch)) letters++
  }
  return letters
}

// ---------- 设置归一化 ----------
function clampInt(v, min, max, def) {
  const n = Number(v)
  if (!Number.isFinite(n)) return def
  return Math.max(min, Math.min(max, Math.round(n)))
}

/** 缺字段、类型不对或被手改脏的值逐项回退默认值，不抛错 */
function normalizeSettings(raw) {
  const o = raw && typeof raw === 'object' ? raw : {}
  return {
    enabled: o.enabled === true,
    dir: typeof o.dir === 'string' ? o.dir.trim() : DEFAULTS.dir,
    maxCards: clampInt(o.maxCards, LIMITS.maxCardsMin, LIMITS.maxCardsMax, DEFAULTS.maxCards),
    maxChars: clampInt(o.maxChars, LIMITS.maxCharsMin, LIMITS.maxCharsMax, DEFAULTS.maxChars),
    localOnly: o.localOnly !== false,
  }
}

// ---------- 文本归一 ----------
function normalizeText(s) {
  return String(s == null ? '' : s).replace(/\r\n?/g, '\n')
}

// ---------- 卡片 Markdown 格式 v1 ----------
const FIELD_ORDER = [
  'id', 'schema', 'title', 'type', 'techniques', 'scene', 'mood', 'actions',
  'genres', 'pov', 'strength', 'source', 'allowExternal', 'enabled',
]

function parseArrayValue(v) {
  const s = String(v || '').trim()
  if (!s || s === '[]') return []
  const inner = s.startsWith('[') && s.endsWith(']') ? s.slice(1, -1) : s
  return inner.split(/[,，]/).map(x => x.trim()).filter(Boolean)
}

function serializeCard(card) {
  const lines = ['---']
  for (const k of FIELD_ORDER) {
    const v = card[k]
    if (k === 'id' || k === 'schema' || k === 'title' || k === 'type' || k === 'pov' || k === 'strength' || k === 'source') {
      lines.push(`${k}: ${String(v == null ? '' : v).replace(/\n/g, ' ')}`)
    } else if (k === 'allowExternal' || k === 'enabled') {
      lines.push(`${k}: ${v === true ? 'true' : 'false'}`)
    } else if (k === 'schema') {
      lines.push(`${k}: ${Number(v)}`)
    } else {
      lines.push(`${k}: [${(Array.isArray(v) ? v : []).join(', ')}]`)
    }
  }
  lines.push('---')
  return `${lines.join('\n')}\n${normalizeText(card.body).trim()}\n`
}

/** 解析卡片文本 → { ok, card } 或 { ok:false, error } */
function parseCard(text) {
  const src = normalizeText(text)
  if (!src.startsWith('---\n')) return { ok: false, error: '卡片缺少头部字段区（应以 --- 开头）' }
  const end = src.indexOf('\n---', 4)
  if (end < 0) return { ok: false, error: '卡片头部字段区未闭合（缺少结束的 ---）' }
  const head = src.slice(4, end)
  let body = src.slice(end + 4)
  if (body.startsWith('\n')) body = body.slice(1)
  body = body.trim()
  const card = { body }
  for (const line of head.split('\n')) {
    if (!line.trim()) continue
    const idx = line.indexOf(':')
    if (idx < 0) continue
    const k = line.slice(0, idx).trim()
    const rawV = line.slice(idx + 1).trim()
    if (k === 'schema') card.schema = Number(rawV)
    else if (k === 'allowExternal' || k === 'enabled') card[k] = rawV === 'true'
    else if (k === 'techniques' || k === 'scene' || k === 'mood' || k === 'actions' || k === 'genres') card[k] = parseArrayValue(rawV)
    else if (FIELD_ORDER.includes(k)) card[k] = rawV
  }
  return { ok: true, card }
}

function uniqStrings(arr) {
  const out = []
  for (const x of arr) {
    const s = String(x == null ? '' : x).trim()
    if (s && !out.includes(s)) out.push(s)
  }
  return out
}

/** 卡片字段的权威校验（主进程 saveCard 与渲染侧共用） */
function validateCard(card) {
  const errors = []
  const warnings = []
  if (!card || typeof card !== 'object') return { ok: false, errors: ['卡片不是对象'], warnings }
  if (typeof card.id !== 'string' || !CARD_ID_RE.test(card.id)) errors.push('id 格式应为 pm-YYYYMMDD-NNN')
  if (Number(card.schema) !== SCHEMA_VERSION) errors.push(`schema 必须为 ${SCHEMA_VERSION}`)
  const title = typeof card.title === 'string' ? card.title.trim() : ''
  if (!title) errors.push('title 必填')
  else if ([...title].length > LIMITS.titleMaxChars) errors.push(`title 不能超过 ${LIMITS.titleMaxChars} 字`)
  if (!CONTRACT.cardTypes.includes(card.type)) errors.push(`type 必须是七类之一：${CONTRACT.cardTypes.join(' / ')}`)
  const techniques = Array.isArray(card.techniques) ? uniqStrings(card.techniques) : null
  if (!techniques || techniques.length < LIMITS.techniquesMin || techniques.length > LIMITS.techniquesMax) {
    errors.push(`techniques 需为 ${LIMITS.techniquesMin}–${LIMITS.techniquesMax} 个手法标签`)
  }
  const scene = Array.isArray(card.scene) ? uniqStrings(card.scene) : []
  if (scene.length > LIMITS.sceneMax) errors.push(`scene 最多 ${LIMITS.sceneMax} 个`)
  const mood = Array.isArray(card.mood) ? uniqStrings(card.mood) : []
  if (mood.length > LIMITS.moodMax) errors.push(`mood 最多 ${LIMITS.moodMax} 个`)
  const genres = Array.isArray(card.genres) ? uniqStrings(card.genres) : []
  if (genres.length > LIMITS.genresMax) errors.push(`genres 最多 ${LIMITS.genresMax} 个`)
  const actions = Array.isArray(card.actions) ? uniqStrings(card.actions) : []
  if (!actions.length) errors.push('actions 不能为空')
  else if (actions.length > LIMITS.actionsMax) errors.push(`actions 最多 ${LIMITS.actionsMax} 个`)
  for (const a of actions) if (!CONTRACT.cardActions.includes(a)) errors.push(`actions 含不允许的值：${a}`)
  if (!CONTRACT.povs.includes(card.pov)) errors.push(`pov 必须是：${CONTRACT.povs.join(' / ')}`)
  if (!CONTRACT.strengths.includes(card.strength)) errors.push(`strength 必须是：${CONTRACT.strengths.join(' / ')}`)
  const source = typeof card.source === 'string' ? card.source.trim() : ''
  if (!source) errors.push('source 必填')
  else {
    if (!CONTRACT.sourceKinds.some(k => source === k || source.startsWith(k))) errors.push('source 必须为 自写 / 摘录（附书名与作者）/ 本地模型辅助')
    if (source.startsWith('摘录') && !/《[^《》]+》\s*[·\-—:：]?\s*\S+/.test(source)) errors.push('摘录来源须写明书名（用《》括起）与作者（格式：摘录：《书名》·作者）')
  }
  if (typeof card.allowExternal !== 'boolean') errors.push('allowExternal 必须是布尔值')
  if (typeof card.enabled !== 'boolean') errors.push('enabled 必须是布尔值')
  const body = normalizeText(card.body).trim()
  const words = countWords(body)
  if (!body) errors.push('正文不能为空')
  else if (words < LIMITS.bodyMinWords || words > LIMITS.bodyMaxWords) errors.push(`正文须 ${LIMITS.bodyMinWords}–${LIMITS.bodyMaxWords} 字（当前 ${words} 字）`)
  if (body.includes('\n---') ) warnings.push('正文中含 --- 分隔线，重新解析时可能被误判为头部结束')
  if (techniques) {
    for (const t of techniques) if (!CONTRACT.techniqueVocabulary.includes(t)) warnings.push(`手法标签不在起步词表内：${t}`)
  }
  const out = {
    schema: SCHEMA_VERSION,
    id: card.id,
    title,
    type: card.type,
    techniques: techniques || [],
    scene,
    mood,
    actions,
    genres,
    pov: card.pov,
    strength: card.strength,
    source,
    allowExternal: card.allowExternal === true,
    enabled: card.enabled !== false,
    body,
  }
  return { ok: errors.length === 0, errors, warnings, card: out }
}

// ---------- 候选校验原语（V2 / V3 / V4） ----------
/** V2：quote 必须是原文的连续子串（去首尾空白并统一换行后）。返回 { ok, offset } */
function checkQuoteInSource(quote, sourceText) {
  const q = normalizeText(quote).trim()
  if (!q) return { ok: false, offset: -1 }
  const src = normalizeText(sourceText)
  const offset = src.indexOf(q)
  return { ok: offset >= 0, offset }
}

/** V3：对 quote 应用去专名替换得到卡片正文；每个 from 必须真实出现在 quote 中 */
function applyReplacements(quote, replacements) {
  const errors = []
  let text = normalizeText(quote).trim()
  const list = Array.isArray(replacements) ? replacements : []
  if (list.length > LIMITS.replacementsMax) errors.push(`replacements 最多 ${LIMITS.replacementsMax} 条`)
  for (const r of list.slice(0, LIMITS.replacementsMax)) {
    const from = r && typeof r.from === 'string' ? r.from : ''
    const to = r && typeof r.to === 'string' ? r.to : ''
    if (!from) { errors.push('replacements 含空的 from'); continue }
    if (!text.includes(from)) { errors.push(`replacements.from 未出现在原句中：${from}`); continue }
    if (to.includes('\n')) { errors.push('replacements.to 不能含换行'); continue }
    text = text.split(from).join(to)
  }
  text = text.trim()
  const words = countWords(text)
  return { ok: errors.length === 0, text, words, errors }
}

/** V4：候选的枚举与范围（不通过则阻止通过；未知手法标签只警告） */
function validateCandidateShape(c) {
  const errors = []
  const warnings = []
  if (!c || typeof c !== 'object') return { ok: false, errors: ['候选不是对象'], warnings }
  const title = typeof c.title === 'string' ? c.title.trim() : ''
  if (!title) errors.push('title 必填')
  else if ([...title].length > LIMITS.titleMaxChars) errors.push(`title 不能超过 ${LIMITS.titleMaxChars} 字`)
  if (!CONTRACT.cardTypes.includes(c.type)) errors.push(`type 必须是七类之一`)
  const techniques = Array.isArray(c.techniques) ? uniqStrings(c.techniques) : []
  if (techniques.length < LIMITS.techniquesMin || techniques.length > LIMITS.techniquesMax) errors.push(`techniques 需为 ${LIMITS.techniquesMin}–${LIMITS.techniquesMax} 个`)
  for (const t of techniques) if (!CONTRACT.techniqueVocabulary.includes(t)) warnings.push(`未知手法标签（将被丢弃）：${t}`)
  const scene = Array.isArray(c.scene) ? uniqStrings(c.scene) : []
  if (scene.length > LIMITS.sceneMax) errors.push(`scene 最多 ${LIMITS.sceneMax} 个`)
  const mood = Array.isArray(c.mood) ? uniqStrings(c.mood) : []
  if (mood.length > LIMITS.moodMax) errors.push(`mood 最多 ${LIMITS.moodMax} 个`)
  const genres = Array.isArray(c.genres) ? uniqStrings(c.genres) : []
  if (genres.length > LIMITS.genresMax) errors.push(`genres 最多 ${LIMITS.genresMax} 个`)
  const actions = Array.isArray(c.actions) ? uniqStrings(c.actions) : []
  if (!actions.length) errors.push('actions 不能为空')
  else if (actions.length > LIMITS.actionsMax) errors.push(`actions 最多 ${LIMITS.actionsMax} 个`)
  for (const a of actions) if (!CONTRACT.cardActions.includes(a)) errors.push(`actions 含不允许的值：${a}`)
  const pov = c.pov == null || c.pov === '' ? DEFAULTS_POV() : c.pov
  if (!CONTRACT.povs.includes(pov)) errors.push(`pov 必须是：${CONTRACT.povs.join(' / ')}`)
  const strength = c.strength == null || c.strength === '' ? '中' : c.strength
  if (!CONTRACT.strengths.includes(strength)) errors.push(`strength 必须是：${CONTRACT.strengths.join(' / ')}`)
  return { ok: errors.length === 0, errors, warnings }
}
function DEFAULTS_POV() { return '不限' }

// ---------- 查重（字符 3-gram Dice） ----------
function ngramSet(text, n = 3) {
  const s = normalizeText(text).replace(/[\s\p{P}\p{S}]+/gu, '')
  const set = new Set()
  if (s.length < n) { if (s) set.add(s); return set }
  for (let i = 0; i + n <= s.length; i++) set.add(s.slice(i, i + n))
  return set
}

function similarity(a, b) {
  const A = ngramSet(a), B = ngramSet(b)
  if (!A.size || !B.size) return 0
  let inter = 0
  for (const g of A) if (B.has(g)) inter++
  return (2 * inter) / (A.size + B.size)
}

function fingerprint(text) {
  const s = normalizeText(text).replace(/\s+/g, ' ').trim()
  return crypto.createHash('sha256').update(s).digest('hex').slice(0, 16)
}

// ---------- 编号 ----------
function nextCardId(existingIds, dateStr) {
  // dateStr: YYYYMMDD
  const prefix = `pm-${dateStr}-`
  let max = 0
  for (const id of existingIds || []) {
    if (typeof id === 'string' && id.startsWith(prefix)) {
      const n = Number(id.slice(prefix.length))
      if (Number.isInteger(n) && n > max) max = n
    }
  }
  return `${prefix}${String(max + 1).padStart(3, '0')}`
}

// ---------- 路径安全 ----------
/** 把相对路径解析到 root 内；越界 / 绝对路径 / `..` 一律返回 null */
function resolveInsideDir(root, rel) {
  if (typeof root !== 'string' || !root.trim()) return null
  if (typeof rel !== 'string') return null
  const clean = rel.replace(/\\/g, '/').trim()
  if (!clean || clean.includes('\u0000')) return null
  if (clean.startsWith('/') || /^[A-Za-z]:/.test(clean)) return null
  if (clean.split('/').some(seg => seg === '..')) return null
  const normRoot = path.resolve(root)
  const abs = path.resolve(normRoot, clean)
  const back = path.relative(normRoot, abs)
  if (!back || back.startsWith('..') || path.isAbsolute(back)) return null
  return abs
}

function normForCompare(p) {
  const resolved = path.resolve(String(p || ''))
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

/** 目标目录是否落在任一禁区（源码仓库 / 引擎数据目录 / 作品目录）之内 */
function checkDirAllowed(dir, forbiddenRoots) {
  if (typeof dir !== 'string' || !dir.trim()) return { ok: false, error: '未选择素材库目录' }
  if (!path.isAbsolute(dir)) return { ok: false, error: '素材库目录必须是绝对路径' }
  const target = normForCompare(dir)
  for (const root of forbiddenRoots || []) {
    if (!root) continue
    const r = normForCompare(root)
    if (!r) continue
    const rel = path.relative(r, target)
    if (rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))) {
      return { ok: false, error: '不能把素材库放在引擎源码仓库、引擎数据目录或作品数据目录之内' }
    }
  }
  return { ok: true }
}

/** 卡片在库内的相对路径（按类型分文件夹） */
function cardRelPath(card) {
  return `${card.type}/${card.id}.md`
}

// ---------- 召回：打分 / 多样性 / 冷却 / 预算 ----------
function extractTerms(text) {
  const s = normalizeText(text).toLowerCase()
  const terms = new Set()
  const cjkRuns = s.match(/[\u4e00-\u9fff]{2,}/g) || []
  for (const run of cjkRuns) {
    for (let i = 0; i + 2 <= run.length; i++) terms.add(run.slice(i, i + 2))
    if (run.length >= 3 && run.length <= 6) terms.add(run)
  }
  const words = s.match(/[a-z0-9]{2,}/g) || []
  for (const w of words) terms.add(w)
  return [...terms]
}

const ACTION_TO_CARD_ACTION = { polish: '润色', expand: '扩写', rewrite: '改写', passage: '润色', inline: '续写' }

/**
 * @param {object} p
 * @param {Array} p.cards       启用卡（含 body 等完整字段）
 * @param {string} p.action     polish | expand | rewrite | passage
 * @param {string} p.query      焦点片段
 * @param {string} [p.requirement]
 * @param {number} p.maxCards
 * @param {number} p.maxChars
 * @param {boolean} p.local     本次调用是否本地模型；false 时只取 allowExternal===true
 * @param {Record<string,number>} [p.ftsScores]  id → 0..1 归一化 FTS 命中分
 * @param {string[]} [p.recentIds]  最近用过的卡（跨章冷却）
 * @returns {{ cards: Array<{card:object,score:number,words:number}>, totalWords:number, considered:number }}
 */
function selectForRecall(p) {
  const action = p.action || 'passage'
  const qText = normalizeText(p.query).slice(0, LIMITS.normalizeQueryMaxChars)
  const rText = normalizeText(p.requirement || '').slice(0, 500)
  const fullLow = `${qText}\n${rText}`.toLowerCase()
  const allTerms = extractTerms(fullLow)
  const termCap = 120
  const terms = allTerms.length <= termCap
    ? allTerms
    : Array.from(new Set(Array.from({ length: termCap }, (_, i) => allTerms[Math.floor(i * allTerms.length / termCap)])))
  const ftsScores = p.ftsScores || {}
  const recent = new Set(p.recentIds || [])
  const weights = CONTRACT.actionWeights[action] || CONTRACT.actionWeights.passage
  const mapped = ACTION_TO_CARD_ACTION[action]

  const scored = []
  for (const card of p.cards || []) {
    if (!card || card.enabled !== true) continue
    if (!p.local && card.allowExternal !== true) continue
    const techs = Array.isArray(card.techniques) ? card.techniques : []
    const scenes = Array.isArray(card.scene) ? card.scene : []
    const moods = Array.isArray(card.mood) ? card.mood : []
    const title = String(card.title || '').toLowerCase()
    const bodyLow = String(card.body || '').toLowerCase()
    const tagsLow = [...techs, ...scenes, ...moods, ...(card.genres || [])].join(' ').toLowerCase()
    // 内容相关信号：必须至少命中一种才进候选，避免只看类型就硬塞不相关的卡
    let content = 0
    for (const s of scenes) if (s && fullLow.includes(String(s).toLowerCase())) content += 3
    for (const m of moods) if (m && fullLow.includes(String(m).toLowerCase())) content += 2
    for (const t of techs) if (t && fullLow.includes(String(t).toLowerCase())) content += 2.5
    let termHits = 0
    for (const t of terms) {
      if (t.length < 2) continue
      if (title.includes(t)) termHits += 1
      else if (tagsLow.includes(t)) termHits += 0.6
      else if (bodyLow.includes(t)) termHits += 0.35
    }
    content += Math.min(termHits, 10)
    const fts = Math.max(0, Math.min(1, Number(ftsScores[card.id] || 0)))
    content += fts * 4
    if (content < 0.3) continue
    // 类型 / 手法偏好只作同分附近的轻量加权，不能单独让无关卡命中
    let prior = 0
    for (const t of techs) if (weights.techniques.includes(t)) prior += 0.3
    if (weights.types.includes(card.type)) prior += 0.6
    if (Array.isArray(card.actions) && mapped && card.actions.includes(mapped)) prior += 0.4
    // 使用频次轻加权：常用卡在同等相关时略优先（最多 +0.2）；有内容命中门槛兜底，不会把无关卡拉进来
    const useN = Math.min(LIMITS.useBoostMaxUses, Math.max(0, Number((p.useCounts || {})[card.id] || 0)))
    let score = content + prior
    if (recent.has(card.id)) score *= 0.25
    score += useN * LIMITS.useBoostPerUse
    if (score >= 0.3) scored.push({ card, score, words: countWords(card.body || '') })
  }
  scored.sort((a, b) => b.score - a.score || String(a.card.id).localeCompare(String(b.card.id)))

  const picked = []
  const groupCounts = new Map()
  const sourceCounts = new Map()
  let totalWords = 0
  const maxCards = Math.max(1, Number(p.maxCards) || DEFAULTS.maxCards)
  const maxChars = Math.max(1, Number(p.maxChars) || DEFAULTS.maxChars)
  for (const it of scored) {
    if (picked.length >= maxCards) break
    if (totalWords + it.words > maxChars) continue
    const group = (it.card.techniques && it.card.techniques[0]) || it.card.type
    const src = String(it.card.source || '').slice(0, 4)
    if ((groupCounts.get(group) || 0) >= 2) continue
    if ((sourceCounts.get(src) || 0) >= 2) continue
    if (picked.some(x => similarity(x.card.body, it.card.body) >= 0.85)) continue
    picked.push(it)
    groupCounts.set(group, (groupCounts.get(group) || 0) + 1)
    sourceCounts.set(src, (sourceCounts.get(src) || 0) + 1)
    totalWords += it.words
  }
  return { cards: picked, totalWords, considered: scored.length }
}

/** 连续重合检测用：最长公共连续子串长度（只数汉字，标点空白不计） */
function longestCommonCjkRun(a, b) {
  const A = [...normalizeText(a)].filter(ch => /\p{Script=Han}/u.test(ch))
  const B = [...normalizeText(b)].filter(ch => /\p{Script=Han}/u.test(ch))
  if (!A.length || !B.length) return 0
  let best = 0
  let prev = new Array(B.length + 1).fill(0)
  for (let i = 1; i <= A.length; i++) {
    const cur = new Array(B.length + 1).fill(0)
    for (let j = 1; j <= B.length; j++) {
      if (A[i - 1] === B[j - 1]) {
        cur[j] = prev[j - 1] + 1
        if (cur[j] > best) best = cur[j]
      }
    }
    prev = cur
  }
  return best
}

// ---------- 查重面板：全库两两比对（字符 3-gram Dice） ----------
/**
 * 找出正文相似度 ≥ 阈值的卡片对（按相似度降序，最多 duplicatesMaxPairs 对）。
 * @param {Array<{id:string,title?:string,body?:string}>} cards
 * @param {number} [threshold] 默认 LIMITS.dedupeSimilarity（0.8）
 */
function findDuplicates(cards, threshold) {
  const t = Number.isFinite(threshold) ? Number(threshold) : LIMITS.dedupeSimilarity
  const list = (Array.isArray(cards) ? cards : []).filter(c => c && typeof c.body === 'string' && c.body.trim())
  const pairs = []
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      const sim = similarity(list[i].body, list[j].body)
      if (sim >= t) {
        pairs.push({
          aId: String(list[i].id || ''), aTitle: String(list[i].title || ''),
          bId: String(list[j].id || ''), bTitle: String(list[j].title || ''),
          similarity: Math.round(sim * 100) / 100,
        })
      }
    }
  }
  pairs.sort((x, y) => y.similarity - x.similarity || x.aId.localeCompare(y.aId))
  return pairs.slice(0, LIMITS.duplicatesMaxPairs)
}

// ---------- 语料包（本地备份 / 迁移：JSON 单文件） ----------
const PACK_CARD_FIELDS = [
  'id', 'schema', 'title', 'type', 'techniques', 'scene', 'mood', 'actions',
  'genres', 'pov', 'strength', 'source', 'allowExternal', 'enabled', 'body',
]

/** 把卡片整理成可导出 / 可迁移的纯数据包（不含路径、时间戳等机器相关信息） */
function buildCorpusPack(cards, now) {
  const list = (Array.isArray(cards) ? cards : []).filter(c => c && typeof c === 'object')
  const out = []
  for (const c of list) {
    const item = {}
    for (const k of PACK_CARD_FIELDS) if (c[k] !== undefined) item[k] = c[k]
    out.push(item)
    if (out.length >= LIMITS.packMaxCards) break
  }
  return {
    format: CORPUS_PACK_FORMAT,
    schema: SCHEMA_VERSION,
    exportedAt: Number.isFinite(Number(now)) ? Number(now) : Date.now(),
    count: out.length,
    cards: out,
  }
}

/** 解析语料包（字符串或对象）；只认 format 正确且 cards 为数组的包，不做字段改写 */
function parseCorpusPack(input) {
  let obj = input
  if (typeof input === 'string') {
    try { obj = JSON.parse(input) } catch { return { ok: false, error: '语料包不是合法 JSON' } }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return { ok: false, error: '语料包格式不正确' }
  if (obj.format !== CORPUS_PACK_FORMAT) return { ok: false, error: '不是语料包文件（缺少 format: yfe-prose-pack）' }
  if (!Array.isArray(obj.cards)) return { ok: false, error: '语料包缺少 cards 数组' }
  if (obj.cards.length > LIMITS.packMaxCards) return { ok: false, error: `单个语料包最多 ${LIMITS.packMaxCards} 张卡片` }
  return { ok: true, pack: { schema: Number(obj.schema) || SCHEMA_VERSION, exportedAt: Number(obj.exportedAt) || 0, cards: obj.cards } }
}

export {
  CORPUS_PACK_FORMAT,
  CONTRACT,
  LIMITS,
  DEFAULTS,
  SCHEMA_VERSION,
  CARD_ID_RE,
  FIELD_ORDER,
  countWords,
  clampInt,
  normalizeSettings,
  normalizeText,
  parseCard,
  serializeCard,
  validateCard,
  checkQuoteInSource,
  applyReplacements,
  validateCandidateShape,
  similarity,
  fingerprint,
  nextCardId,
  resolveInsideDir,
  checkDirAllowed,
  cardRelPath,
  extractTerms,
  selectForRecall,
  longestCommonCjkRun,
  findDuplicates,
  buildCorpusPack,
  parseCorpusPack,
}
export default {
  CORPUS_PACK_FORMAT,
  CONTRACT,
  LIMITS,
  DEFAULTS,
  SCHEMA_VERSION,
  CARD_ID_RE,
  FIELD_ORDER,
  countWords,
  clampInt,
  normalizeSettings,
  normalizeText,
  parseCard,
  serializeCard,
  validateCard,
  checkQuoteInSource,
  applyReplacements,
  validateCandidateShape,
  similarity,
  fingerprint,
  nextCardId,
  resolveInsideDir,
  checkDirAllowed,
  cardRelPath,
  extractTerms,
  selectForRecall,
  longestCommonCjkRun,
  findDuplicates,
  buildCorpusPack,
  parseCorpusPack,
}
