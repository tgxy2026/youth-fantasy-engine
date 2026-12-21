// ============ AI 任务层 · AI 整理（抽取成表）============
// 2026-09-19 结构优化 D1：自 aiTasks.ts 拆出（原 #3 段）。
// 提示词 ORGANIZE_SYS 就地声明在本文件（promptSettings 要求「提示词 ↔ 用法」同处）。
import { chat, requireProviderFor, CHAT_TIMEOUT_MS, composeSystemPrompt } from '@/lib/ai'
import type { TaskRole } from '@/lib/ai/aiRouting'
import { parseObjectArrayDetailed, asText } from '@/lib/ai/aiParse'
import { authorBlock, newAuthorFence } from '@/lib/ai/promptGuard'
import type { PromptDef } from '@/lib/ai/promptSettings'
import { acpJsonInstruction, decodeAcpRows } from '@/lib/agentHost/acpStructured'

// ---------- AI 整理（从已有资料 / 正文中抽取结构化条目） ----------

export interface OrganizeColumn {
  name: string
  /** 列语义提示（来自 schema 的 tip） */
  desc?: string
  /** 该列的合法取值：select 选项、角色名清单等。给了模型就必须从中挑 */
  allowed?: string[]
}

export interface OrganizeRequest {
  /** 表名，如「人物关系」 */
  tableName: string
  /** 表用途说明，给模型交代清楚要抽什么 */
  purpose: string
  columns: OrganizeColumn[]
  /** 已登记条目（只需关键列的值，用于让模型避开重复） */
  existingKeys: string[]
  /** 本地判重用的关键列 */
  keyColumns: string[]
  /**
   * 判重时是否忽略 A/B 顺序（通用参数，见 `rowFingerprint`）。
   *
   * 🔴 2.7.2 起人物关系 / 势力关系是**有向对 + 关系类型** ⇒ 调用方恒传 false。
   *    保留该参数是给「真正无序对」的表将来复用（口径见 `aiScope.isDirectedPairTab`）。
   */
  unorderedPair: boolean
  /** 待整理的正文（可为空，此时仅依据项目资料整理） */
  sourceText: string
  /** 全项目资料上下文 */
  projectContext: string
  /** 单次最多返回条数 */
  maxRows?: number
  signal?: AbortSignal
  /**
   * **额外要求模型输出的字段名**（不会写进表 —— 表里没这一列，写回时会被过滤掉）。
   *
   * 目前只用于「拆书末尾的关系整理」：要求模型给出「依据」原文片段，调用方本地核对
   * 那段话**确实出现在材料里**，编不出来的条目就丢掉。
   *
   * 🔴 为什么必须有这一道：2026-09-19 实机（本地 4B）实测，即便 prompt 里写明
   *    「只登记材料中明确写出的关系、项目资料不得用于推断」，模型仍会拿项目资料里
   *    已有但本书没提到的势力互相配对（编出「中州皇朝 · 血魔教」这种正文里不存在的关系）。
   *    逼它给出逐字引文 + 本地核对，是唯一确定性的兜底。
   */
  evidenceField?: string
  /** 流式回调：提供时整理过程逐块可见 */
  onToken?: (delta: string) => void
  /** 3.5.5 · ACP 分支：给了就只走 Agent，不要求 API 模型配置 */
  acpText?: (prompt: string) => Promise<string>
  /** 3.9.2 · W1-4：角色分流（默认 `utility`；拆书末尾关系图谱汇总显式传 `review`） */
  role?: TaskRole
}

export interface OrganizeResult {
  /** 去重后可直接入表的新条目 */
  rows: Record<string, string>[]
  /** 模型原始返回条数 */
  rawCount: number
  /** 因与已有条目重复而被丢弃的条数 */
  dupSkipped: number
  /** 因缺关键列而被丢弃的条数 */
  invalidSkipped: number
  /**
   * 解析走到了哪条路（🔴 必须与「模型明确返回空数组」区分开）：
   *   valid    —— 解析成功，可能是合法空数组（真·没有可整理内容）；
   *   repaired —— 部分元素被丢 / 尾部截断修复（有内容没保住）；
   *   invalid  —— 三条路径都解析不出来（模型没读懂 ≠ 没有问题）。
   */
  parseOutcome: 'valid' | 'repaired' | 'invalid'
  /** 解析诊断说明（只留前 3 条，供界面与日志说清「丢在哪」） */
  parseNotes: string[]
}

/** 「一条也没新增」的成因（界面据此说人话；顺序即优先级） */
export type OrganizeEmptyKind = 'parse-failed' | 'repaired-empty' | 'nothing-found' | 'all-duplicate' | 'all-invalid'

/**
 * 判断空结果到底是哪一种。
 * 🔴 旧文案只有一句「要么已经登记过，要么这段文本里没有可抽取的信息」——把**模型输出没读懂**
 *    也归进了「文本里没东西」，等于替模型背书（与校对那条「解析不了 ≠ 没问题」同源）。
 */
export function organizeEmptyKind(result: OrganizeResult): OrganizeEmptyKind | null {
  if (result.rows.length > 0) return null
  if (result.parseOutcome === 'invalid') return 'parse-failed'
  if (result.parseOutcome === 'repaired' && result.rawCount === 0) return 'repaired-empty'
  if (result.rawCount === 0) return 'nothing-found'
  if (result.dupSkipped > 0 && result.invalidSkipped === 0) return 'all-duplicate'
  return 'all-invalid'
}

/** 与 organizeEmptyKind 成对的人话说明（界面直接渲染） */
export function organizeEmptyMessage(kind: OrganizeEmptyKind): string {
  switch (kind) {
    case 'parse-failed':
      return '这次没能从模型返回里解析出条目（不是「没有可整理的内容」）。多为返回被截断或格式不对，建议直接重试一次。'
    case 'repaired-empty':
      return '模型返回的内容里没有一条能用（元素格式都不对）。这不是「已经登记过」，建议重试或改用「手动粘贴」给更明确的文本。'
    case 'all-duplicate':
      return '返回的条目与已登记内容重复，已全部丢弃。可以换几章正文，或先核对本表已有条目。'
    case 'all-invalid':
      return '返回的条目都缺关键列，无法入表。可以让正文里的关键信息更明确（人名 / 事件写全），或改用「手动粘贴」。'
    default:
      return '模型没有找到可新增的条目 —— 这段文本里确实没有可抽取的新信息。可以换几章正文，或改用「手动粘贴」给一段更明确的文本。'
  }
}

/** 判重指纹：去掉标点空格、统一大小写；无序对则排序后拼接 */
export function rowFingerprint(row: Record<string, string>, keyCols: string[], unordered: boolean): string {
  const norm = (s: string) =>
    (s ?? '')
      .replace(/[\s,.;:!?，。、；：！？·"'"''()（）[\]【】《》<>—\-_/\\|]/g, '')
      .toLowerCase()
  const vals = keyCols.map(c => norm(row[c] ?? ''))
  if (unordered) vals.sort()
  return vals.join('||')
}

let ORGANIZE_SYS = `你是「青春幻想引擎」的小说资料整理助手。作者已经写好了正文与设定，你的工作是把其中「已经明确写出来」的信息，整理登记进指定表格。

铁律：
1. 只登记原文/设定中确有依据的内容。严禁虚构、严禁推测、严禁"合理补全"——这是资料整理，不是创作。
2. 绝不重复【已登记条目】里已有的条目。判断重复以【判重列】为准：这几列的值组合相同才算同一条（措辞不同也算同一条）。
   ⚠️ 配对类表格（人物关系 / 势力关系）的判重列是「A + B + 关系类型」⇒ **同一对实体可以有多种关系**：只要「关系类型」不同就不是重复，必须照常输出；绝不能因为「A 与 B 已经出现过」就跳过。
3. 返回一个 JSON 数组，每个元素是一个对象，key 必须严格使用【列清单】中给出的列名原文。
4. 某列标注了"可选值"时，必须从可选值中挑选；涉及人物的列必须使用与角色卡完全一致的正式姓名，不要用代称、绰号、"他/她"；涉及跨表引用的列（如势力A / 势力B）必须从可选值里逐字挑选，不要自己造名字、也不要改写简称。
5. 拿不准或原文未写明的列，给空字符串 ""，不要编造。
6. 没有任何可新增的条目时，返回空数组 []。
7. 只输出 JSON 数组本身：不要解释、不要前言后语、不要 markdown 代码块标记。`

/**
 * AI 整理：把正文/设定里已经写明的事实抽成表格行。
 * 双重保险防重复：prompt 里明确告知已有条目 + 返回后本地按关键列再去一遍重。
 */
/** 把列清单（含说明与可选值）格式化为提示词段落，供 organize 与 tableImport 共用。 */
export function formatTableColumns(columns: ReadonlyArray<OrganizeColumn>): string {
  return columns
    .map(c => {
      const bits = [`- ${c.name}`]
      if (c.desc) bits.push(`（${c.desc}）`)
      if (c.allowed && c.allowed.length > 0) {
        const show = c.allowed.slice(0, 40).join(' / ')
        bits.push(`【可选值：${show}${c.allowed.length > 40 ? ' …' : ''}】`)
      }
      return bits.join('')
    })
    .join('\n')
}

export async function aiOrganizeRows(req: OrganizeRequest): Promise<OrganizeResult> {
  // #014 用途路由：批量补条目属「整理」—— 建议指向便宜 / 快的模型
  const max = req.maxRows ?? 12

  const colList = formatTableColumns(req.columns)

  const existing = req.existingKeys.length > 0
    ? req.existingKeys.slice(0, 300).map((k, i) => `${i + 1}. ${k}`).join('\n')
    : '（暂无，本表还是空的）'

  // 🔴 2.7.2：把「判重列」显式写进 user 消息。此前只有【已登记条目】+【列清单】，
  //    模型得自己猜哪几列是判重维度 —— 关系表改成「有向对 + 关系类型」后，
  //    不说清楚很容易把「同对不同类型」当成重复跳过（本地判重不会误杀，但模型先不输出就白搭）。
  const keyBlock = req.keyColumns.length > 0
    ? `\n【判重列（这几列的值组合相同即视为同一条，不要重复返回）】\n${req.keyColumns.join(' + ')}\n`
    : ''

  const user = `【目标表格】${req.tableName}
【整理目标】${req.purpose}

【列清单】
${colList}${keyBlock}

【已登记条目（这些绝对不要再返回）】
${existing}

【项目资料（世界观 / 角色 / 设定，用于对齐名称与背景）】
${req.projectContext.trim() || '（无）'}

【待整理文本】
${req.sourceText.trim() ? authorBlock(newAuthorFence(), req.sourceText.trim()) : '（作者未指定正文，请仅依据上方项目资料整理其中已明确写出、但尚未登记进本表的条目）'}

请返回最多 ${max} 条新条目的 JSON 数组，优先返回最重要、最确定的。${req.evidenceField ? `
每条还必须带一个「${req.evidenceField}」字段：从【待整理文本】里「逐字」摘一句能证明这条的原文（40 字以内，不要改写、不要拼接）。摘不出原文的条目「一律不要输出」 —— 宁可少给，也不要编。` : ''}`

  // 🔴 用 detailed 版本：把「合法空数组」「元素被丢光」「根本解析不出来」三者区分开
  let arr: Record<string, unknown>[]
  let parseOutcome: 'valid' | 'repaired' | 'invalid'
  let parseNotes: string[]
  if (req.acpText) {
    // 3.5.5 · ACP 分支：结构交给宿主严格校验（截断/散文/条目非对象直接抛错），
    // 判重与关键列规则仍走下面同一段 —— 两条路径入表口径必须一致。
    const schema = `[{"${req.columns[0]?.name ?? '列名'}":"值", …}]（最多 ${max} 条；只输出【已登记条目】里没有的新条目${req.evidenceField ? `；每条必须带「${req.evidenceField}」逐字原文` : ''}）`
    const prompt = `${ORGANIZE_SYS}\n\n${user}\n\n${acpJsonInstruction(`整理「${req.tableName}」表格条目`, schema)}`
    arr = decodeAcpRows(await req.acpText(prompt), { shape: 'array', min: 0, max: 60 })
    parseOutcome = 'valid'
    parseNotes = []
  } else {
    const cfg = req.role === 'review'
      ? await requireProviderFor('review')
      : req.role === 'create'
        ? await requireProviderFor('create')
        : await requireProviderFor('utility')
    const text = await chat(
      cfg,
      [
        { role: 'system', content: composeSystemPrompt(ORGANIZE_SYS, cfg) },
        { role: 'user', content: user },
      ],
      { timeoutMs: CHAT_TIMEOUT_MS, signal: req.signal, onToken: req.onToken, output: 'json-object', reasoning: 'off' },
    )
    const parsed = parseObjectArrayDetailed(text)
    arr = parsed.data
    parseOutcome = parsed.outcome
    parseNotes = parsed.diagnostics.slice(0, 3).map(d => d.detail)
  }
  const colNames = req.columns.map(c => c.name)
  // 表列 + 额外校验字段（依据）：一起从返回对象里取值，后者不进表、只用于本地核对
  const fieldNames = req.evidenceField ? [...colNames, req.evidenceField] : colNames
  const seen = new Set(req.existingKeys.map(k => rowFingerprint(keyLineToRow(k, req.keyColumns), req.keyColumns, req.unorderedPair)))

  const rows: Record<string, string>[] = []
  let dupSkipped = 0
  let invalidSkipped = 0

  for (const item of arr) {
    const row: Record<string, string> = {}
    for (const name of fieldNames) {
      // 容错：模型可能用了去空格/大小写不同的 key
      const hit = Object.keys(item).find(k => k.trim() === name || k.trim().replace(/\s/g, '') === name.replace(/\s/g, ''))
      row[name] = hit ? asText(item[hit]) : ''
    }
    // 关键列必须齐全，否则这条没法判重也没法用
    if (req.keyColumns.some(c => !row[c]?.trim())) { invalidSkipped++; continue }
    const fp = rowFingerprint(row, req.keyColumns, req.unorderedPair)
    if (seen.has(fp)) { dupSkipped++; continue }
    seen.add(fp)
    rows.push(row)
    if (rows.length >= max) break
  }

  return { rows, rawCount: arr.length, dupSkipped, invalidSkipped, parseOutcome, parseNotes }
}

/** 把「张三 ｜ 李四」形态的已登记摘要还原成关键列对象，供统一指纹计算 */
function keyLineToRow(line: string, keyCols: string[]): Record<string, string> {
  const parts = line.split('｜').map(s => s.trim())
  const row: Record<string, string> = {}
  keyCols.forEach((c, i) => { row[c] = parts[i] ?? '' })
  return row
}

/** 生成「已登记条目」摘要行，与 keyLineToRow 成对使用 */
export function keyRowToLine(row: Record<string, string>, keyCols: string[]): string {
  return keyCols.map(c => (row[c] ?? '').trim()).join(' ｜ ')
}

/**
 * 本域可编辑提示词（就地声明在上方）。
 * 🔴 **注册顺序由门面 `PROMPT_ORDER` 决定 = 设置页显示顺序**，数组内的先后不影响界面。
 */
export const ORGANIZE_PROMPTS: PromptDef[] = [
  {
    meta: { id: 'organize-rows', group: '设定与资料', name: 'AI 整理（抽取成表）', note: '从正文/设定里抽成表格行，增量补充、不重复已有条目。' },
    read: () => ORGANIZE_SYS,
    write: t => { ORGANIZE_SYS = t },
  },
]
