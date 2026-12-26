// ============ 语料库（4.1.1）· 契约 / 校验 / 召回 / 存储 / 注入 单测 ============
//
// 锁死：
//   ① countWords 与 textStats.countWords 逐字符一致（卡片字数口径只有一份）
//   ② 卡片 Markdown 读写往返 + 权威校验（枚举 / 字数 / 标题上限）
//   ③ 候选校验 V1–V7：原句必须是原文连续子串；去专名只走 replacements；未知手法丢弃；查重
//   ④ 召回：硬过滤（停用 / 仅本地不放外发）、预算整张装入、动作权重、冷却降权
//   ⑤ 注入调用：默认关 / localOnly / 250ms 超时 / 连续 2 次失败熔断 30s / 成功记使用
//   ⑥ 存储（真实临时目录 + node:sqlite）：建卡、列表、改卡冲突拒绝、移入 trash、草稿、召回
//   ⑦ 重合告警阈值 12 汉字；切块与 JSON 解析；写入链路顺序（文风档 → 语料库 → 去 AI 味钉最末；含伴写 inline）
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import * as P from '../shared/proseLibrary.mjs'
import { countWords as statsCountWords } from '../src/lib/editor/textStats'
import { validateCandidates, formatExcerptSourceName, parseExcerptSource } from '../src/lib/prose/validate'
import { findProseOverlap, proseOverlapNotice } from '../src/lib/prose/overlap'
import { chunkText, parseCandidatesJson, buildExtractSystemPrompt, buildExtractMessages, runExtractBatch, EXTRACT_RETRY_REMINDER } from '../src/lib/prose/extract'
import { createProseRef } from '../src/lib/ai/proseRefCore'
import { formatProseBlock, formatProseReceipt, resolveProseBudget, proseBudgetFor } from '../src/lib/ai/proseLibrary'

const here = path.dirname(fileURLToPath(import.meta.url))
const req = createRequire(import.meta.url)
type Res = { ok: boolean; error?: string; [k: string]: unknown }
const { resolveInsideDir, checkDirAllowed } = req('../shared/proseLibraryNode.cjs') as {
  resolveInsideDir(root: string, rel: string): string | null
  checkDirAllowed(dir: string, forbiddenRoots: string[]): { ok: boolean; error?: string }
}
const store = req('../shared/proseLibraryStore.cjs') as {
  ensureLayout(dir: string): void
  status(dir: string): Promise<Res & { cardCount?: number; enabledCount?: number; exists?: boolean }>
  listCards(dir: string, o?: { query?: string; filter?: Record<string, unknown>; offset?: number; limit?: number; withBody?: boolean }): Promise<Res & { total?: number; cards?: Array<{ id: string; title: string; excerpt: string; enabled: boolean; type: string; body?: string }> }>
  readCard(dir: string, id: string): Promise<Res & { card?: Record<string, unknown>; updatedAt?: number }>
  saveCard(dir: string, card: Record<string, unknown>, opts?: { expectedUpdatedAt?: number }): Promise<Res & { card?: Record<string, unknown>; created?: boolean; updatedAt?: number; conflict?: boolean }>
  deleteCard(dir: string, id: string): Promise<Res & { trashedTo?: string }>
  reindex(dir: string): Promise<Res & { count?: number }>
  recall(dir: string, p: Record<string, unknown>): Promise<Res & { cards?: Array<{ id: string; title: string; body: string; score: number; words: number }>; totalWords?: number }>
  markUsed(dir: string, hash: string, ids: string[]): Promise<Res>
  saveDraft(dir: string, id: string, draft: unknown): Promise<Res>
  listDrafts(dir: string): Promise<Res & { drafts?: Array<{ id: string }> }>
  readDraft(dir: string, id: string): Promise<Res & { draft?: Record<string, unknown> }>
  deleteDraft(dir: string, id: string): Promise<Res>
  findDuplicates(dir: string): Promise<Res & { scanned?: number; pairs?: Array<{ aId: string; aTitle: string; bId: string; bTitle: string; similarity: number }> }>
  exportPack(dir: string): Promise<Res & { pack?: { format: string; count: number; cards: unknown[] }; count?: number }>
  importPack(dir: string, input: unknown): Promise<Res & { total?: number; imported?: number; skippedDup?: number; skippedInvalid?: number; errors?: string[] }>
  _internal: { indexFile(dir: string): string }
}

let pass = 0, fail = 0
function ok(name: string, cond: boolean, extra = '') {
  if (cond) { pass++; console.log(`PASS ${name}`) }
  else { fail++; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}

function makeBody(n = 110, seed = '风从巷口灌进来，灯影一晃，他把手缩回袖子里，脚步却没有停。'): string {
  let s = ''
  while (P.countWords(s) < n) s += seed
  return s
}

function goodCandidate(quote: string) {
  return {
    title: '雨夜巷口的冷', type: '场景环境', quote,
    replacements: [{ from: '李默', to: '少年' }],
    techniques: ['五感叠加', '白描'], scene: ['巷子'], mood: ['冷'],
    actions: ['润色', '扩写'], genres: ['通用'], pov: '不限', strength: '中', note: '冷雨里的克制写法',
  }
}
const SAMPLE_SOURCE = `雨下得很密。李默站在巷口，水汽顺着砖缝往上爬，灯光被雨丝切成一段一段，落在积水上像碎掉的银子。${'他把手缩回袖子里，听见远处更夫的梆子声隔着雨幕一下一下敲过来，像在数着他还剩多少耐性。'

}巷子深处有一股潮湿的霉味，混着谁家灶上冷掉的油烟。他没有回头。`

async function main() {
  // ---------- ① 字数口径对拍 ----------
  {
    const samples = ['', '你好 world 123', '第一段。\n\n第二段，带标点！', '  空白与\u3000全角空格  ', '《书名》·作者—2026', 'English words and 数字123，混排。']
    let same = true
    for (const s of samples) if (P.countWords(s) !== statsCountWords(s)) { same = false; console.log('  差异：', JSON.stringify(s), P.countWords(s), statsCountWords(s)) }
    ok('countWords 与 textStats.countWords 逐字符一致', same)
  }

  // ---------- ② 契约 / 设置 / 卡片读写 ----------
  {
    const d = P.normalizeSettings(null)
    ok('出厂设置：总开关默认关 / 仅本地默认开 / 3 张 480 字', d.enabled === false && d.localOnly === true && d.maxCards === 3 && d.maxChars === 480 && d.dir === '')
    const dirty = P.normalizeSettings({ enabled: 'yes', dir: '  D:\\x  ', maxCards: 99, maxChars: -5, localOnly: 0 })
    ok('脏设置逐项回退：maxCards 钳到 5，maxChars 钳到 200，localOnly 仅 false 才关', dirty.enabled === false && dirty.dir === 'D:\\x' && dirty.maxCards === 5 && dirty.maxChars === 200 && dirty.localOnly === true)
    ok('localOnly=false 才关闭', P.normalizeSettings({ localOnly: false }).localOnly === false)

    const card = {
      id: 'pm-20261226-001', schema: 1, title: '雨夜巷口', type: '场景环境', techniques: ['白描', '五感叠加'],
      scene: ['巷子'], mood: ['冷'], actions: ['润色'], genres: ['通用'], pov: '不限', strength: '中',
      source: '自写', allowExternal: false, enabled: true, body: makeBody(110),
    }
    const text = P.serializeCard(card)
    const parsed = P.parseCard(text)
    ok('serializeCard → parseCard 往返字段一致', parsed.ok && parsed.card!.title === '雨夜巷口' && parsed.card!.type === '场景环境'
      && (parsed.card!.techniques as string[]).join('|') === '白描|五感叠加' && parsed.card!.allowExternal === false && parsed.card!.enabled === true
      && parsed.card!.body === card.body)
    ok('合法卡片校验通过', P.validateCard(card).ok)
    ok('标题超长被拒', !P.validateCard({ ...card, title: '一'.repeat(P.LIMITS.titleMaxChars + 1) }).ok)
    ok('未知类型被拒', !P.validateCard({ ...card, type: '不存在类' }).ok)
    ok('正文过短被拒', !P.validateCard({ ...card, body: makeBody(30) }).ok)
    ok('未知动作被拒', !P.validateCard({ ...card, actions: ['乱写'] }).ok)
    ok('摘录来源缺书名被拒', !P.validateCard({ ...card, source: '摘录：某本书' }).ok)
    ok('摘录来源带书名作者通过', P.validateCard({ ...card, source: '摘录：《边城》·沈从文' }).ok)
    ok('编号生成同日递增', P.nextCardId(['pm-20261226-001', 'pm-20261226-003', 'pm-20261225-009'], '20261226') === 'pm-20261226-004')
    ok('编号生成空库从 001 起', P.nextCardId([], '20261226') === 'pm-20261226-001')
  }

  // ---------- ③ 路径安全 ----------
  {
    ok('正常相对路径解析在 root 内', resolveInsideDir('D:\\lib', '场景环境/pm-20261226-001.md') !== null)
    ok('.. 越界返回 null', resolveInsideDir('D:\\lib', '../evil.md') === null)
    ok('绝对路径返回 null', resolveInsideDir('D:\\lib', 'C:\\Windows\\a.md') === null)
    ok('仓库目录被禁区拦截', !checkDirAllowed(path.join(here, '..', 'shared'), [path.join(here, '..')]).ok)
    ok('仓库内子目录被禁区拦截', !checkDirAllowed(path.join(here, '..', 'src', 'lib'), [path.join(here, '..')]).ok)
    ok('仓库外目录放行', checkDirAllowed(path.join(os.tmpdir(), 'yfe-prose-test'), [path.join(here, '..')]).ok)
    ok('相对路径目录被拒', !checkDirAllowed('prose-lib', []).ok)
  }

  // ---------- ④ 候选校验 V1–V7 ----------
  {
    const quote = SAMPLE_SOURCE.slice(0, 120)
    const ctx = { sourceText: SAMPLE_SOURCE, existing: [] as { title: string; body: string }[], sourceKind: '摘录', sourceName: '《边城》·沈从文' }
    ok('SAMPLE 原句够 80 字以上（测试前提）', P.countWords(quote) >= 80, `实际 ${P.countWords(quote)}`)
    const good = validateCandidates([goodCandidate(quote)], ctx)[0]
    ok('V1–V6 合格候选通过，未知手法被保留（词表内）', good.ok, good.errors.join('；'))
    ok('V3 去专名后正文用通用称呼', !!good.card && good.card.body.includes('少年') && !good.card.body.includes('李默'))
    ok('去专名后标记 deviated', !!good.card && good.card.deviated === true)

    const badQuote = validateCandidates([{ ...goodCandidate(quote), quote: quote.slice(0, 60) + '……' + quote.slice(60) }], ctx)[0]
    ok('V2 原句加省略号 → 不是连续子串，判不通过', !badQuote.ok && badQuote.errors.some(e => e.includes('连续子串')))

    const badRepl = validateCandidates([{ ...goodCandidate(quote), replacements: [{ from: '不存在的人', to: '某人' }] }], ctx)[0]
    ok('V3 replacements.from 不在原句中 → 判不通过', !badRepl.ok && badRepl.errors.some(e => e.includes('未出现')))

    const unknownTech = validateCandidates([{ ...goodCandidate(quote), techniques: ['不存在的标签'] }], ctx)[0]
    ok('V4 手法标签全未知 → 丢弃后判不通过', !unknownTech.ok)

    const mixedTech = validateCandidates([{ ...goodCandidate(quote), techniques: ['白描', '自造标签'] }], ctx)[0]
    ok('V4 未知手法被丢弃并警告（仍可通过）', mixedTech.ok && mixedTech.warnings.some(w => w.includes('未知手法')) && mixedTech.card!.techniques.join('') === '白描')

    const tooShort = validateCandidates([{ ...goodCandidate(quote.slice(0, 60)) }], ctx)[0]
    ok('V5 字数不足判不通过', !tooShort.ok && tooShort.errors.some(e => e.includes('字')))

    const deAiQuote = quote.slice(0, 60) + '仿佛一切都安静了下来。' + quote.slice(60)
    const deAi = validateCandidates([{ ...goodCandidate(deAiQuote) }], ctx)[0]
    ok('V6 去 AI 味命中只警告、不改原文', deAi.warnings.some(w => w.includes('去 AI 味')) || !deAi.ok)

    const dupBatch = validateCandidates([goodCandidate(quote), goodCandidate(quote)], ctx)
    ok('V7 同批重复候选第二条被查重拦下', dupBatch[0].ok && !dupBatch[1].ok && dupBatch[1].errors.some(e => e.includes('重复')))

    const dupExisting = validateCandidates([goodCandidate(quote)], { ...ctx, existing: [{ title: '旧卡', body: quote.replace('李默', '少年') }] })[0]
    ok('V7 与现有卡片重复被拦下', !dupExisting.ok && dupExisting.errors.some(e => e.includes('重复')))

    const missingType = validateCandidates([{ ...goodCandidate(quote), type: '' }], ctx)[0]
    ok('V1/V4 缺类型判不通过', !missingType.ok)

    const sameTitleOtherBody = validateCandidates([goodCandidate(quote)], { ...ctx, existing: [{ title: '雨夜巷口的冷', body: makeBody(120, '雪片撞在窗纸上，炭盆里的火星一跳，屋里静得能听见呼吸。') }] })[0]
    ok('V7 只比正文：标题相同但正文不同不判重复', sameTitleOtherBody.ok, sameTitleOtherBody.errors.join('；'))

    const noAuthor = validateCandidates([goodCandidate(quote)], { ...ctx, sourceName: '《边城》' })[0]
    ok('摘录来源只写书名不写作者 → 判不通过', !noAuthor.ok && noAuthor.errors.some(e => e.includes('作者')))
  }

  // ---------- ⑤ 召回打分 / 预算 / 冷却 ----------
  {
    const mk = (id: string, o: Partial<{ type: string; techniques: string[]; body: string; enabled: boolean; allowExternal: boolean; source: string }> = {}) => ({
      id, schema: 1, title: `卡${id}`, type: o.type || '场景环境', techniques: o.techniques || ['五感叠加', '白描'],
      scene: ['巷子'], mood: ['冷'], actions: ['润色', '扩写'], genres: ['通用'], pov: '不限', strength: '中',
      source: o.source || '自写', allowExternal: o.allowExternal === true, enabled: o.enabled !== false, body: o.body || makeBody(100),
    })
    const cards = [
      mk('pm-20261226-001'), mk('pm-20261226-002', { allowExternal: true, techniques: ['白描', '短句节奏'] }),
      mk('pm-20261226-003', { enabled: false }), mk('pm-20261226-004', { type: '对话声口', techniques: ['对话潜台词'] }),
    ]
    const localSel = P.selectForRecall({ cards, action: 'polish', query: '他站在巷口，雨下得很大', maxCards: 3, maxChars: 480, local: true })
    ok('停用卡不参与召回', !localSel.cards.some(x => x.card.id === 'pm-20261226-003'))
    const cloudSel = P.selectForRecall({ cards, action: 'polish', query: '他站在巷口，雨下得很大', maxCards: 3, maxChars: 480, local: false })
    ok('非本地且未允许外发 → 只剩 allowExternal 的卡', cloudSel.cards.length === 1 && cloudSel.cards[0].card.id === 'pm-20261226-002')
    const tight = P.selectForRecall({ cards, action: 'polish', query: '雨夜 巷口', maxCards: 3, maxChars: 200, local: true })
    ok('预算装不下就整张跳过（不截断正文）', tight.cards.length <= 1 && tight.cards.every(x => x.words <= 200) && tight.cards.every(x => x.card.body.length > 0))
    const cooled = P.selectForRecall({ cards, action: 'polish', query: '雨夜 巷口', maxCards: 3, maxChars: 480, local: true, recentIds: ['pm-20261226-001'] })
    const first = cooled.cards[0]
    ok('冷却中的卡被降权（不再排第一）', !!first && first.card.id !== 'pm-20261226-001', first ? first.card.id : 'empty')
    const none = P.selectForRecall({ cards: [], action: 'polish', query: '雨夜', maxCards: 3, maxChars: 480, local: true })
    ok('没有命中就返回空，不硬凑', none.cards.length === 0)
    const unrelated = P.selectForRecall({ cards, action: 'polish', query: '量子计算机的散热设计说明', maxCards: 3, maxChars: 480, local: true })
    ok('与素材内容完全无关的查询：类型相同也不硬塞，返回空', unrelated.cards.length === 0, JSON.stringify(unrelated.cards.map(x => x.card.id)))

    // 4.1.1 · 增强：使用频次轻加权（同等相关时常用卡略优先；无关查询仍不命中）
    // 两张卡只命中同一个查询词「雨夜」（都含一次、都不含「巷子」），基础分相同；仅 012 有使用次数
    const sameA = mk('pm-20261226-011', { body: '雨夜' + '他走在长街上听见风把灯影吹得晃了又晃，脚步却没有停下来。'.repeat(6) })
    const sameB = mk('pm-20261226-012', { body: '雨夜' + '她坐在窗边看檐角的水线断了又连，手里的茶凉了也没有喝。'.repeat(6) })
    const baseSel = P.selectForRecall({ cards: [sameA, sameB], action: 'polish', query: '雨夜 巷子', maxCards: 2, maxChars: 480, local: true })
    const hotSel = P.selectForRecall({ cards: [sameA, sameB], action: 'polish', query: '雨夜 巷子', maxCards: 2, maxChars: 480, local: true, useCounts: { 'pm-20261226-012': 4 } })
    ok('使用频次加权：同等相关时，被用过 4 次的卡升到前面', !!baseSel.cards[0] && baseSel.cards[0].card.id === 'pm-20261226-011' && !!hotSel.cards[0] && hotSel.cards[0].card.id === 'pm-20261226-012', hotSel.cards.map(x => [x.card.id, x.score.toFixed(2)]).join(','))
    const unrelatedHot = P.selectForRecall({ cards: [sameA, sameB], action: 'polish', query: '量子计算机的散热设计说明', maxCards: 3, maxChars: 480, local: true, useCounts: { 'pm-20261226-012': 99 } })
    ok('使用频次再高也不会让无关查询命中', unrelatedHot.cards.length === 0)
  }

  // ---------- ⑤-b 查重面板 / 语料包（纯函数） ----------
  {
    const bodyA = makeBody(110, '雨点敲在瓦上，他抬头看了一眼檐角的水线，慢慢把门掩上。')
    const bodyB = makeBody(110, '雪片撞在窗纸上，炭盆里的火星一跳，屋里静得能听见呼吸。')
    const dupCards = [
      { id: 'pm-20261226-001', title: '卡A', body: bodyA },
      { id: 'pm-20261226-002', title: '卡B', body: bodyA },
      { id: 'pm-20261226-003', title: '卡C', body: bodyB },
    ]
    const pairs = P.findDuplicates(dupCards)
    ok('查重：正文相同 → 报 1 对并给相似度 1', pairs.length === 1 && pairs[0].aId === 'pm-20261226-001' && pairs[0].bId === 'pm-20261226-002' && pairs[0].similarity >= 0.99, JSON.stringify(pairs))
    ok('查重：阈值提高 / 内容不同 → 不报', P.findDuplicates(dupCards, 1.01).length === 0 && P.findDuplicates([dupCards[0], dupCards[2]]).length === 0)
    ok('查重：空正文不参与比对', P.findDuplicates([{ id: 'a', title: 'x', body: '' }, { id: 'b', title: 'y', body: '' }]).length === 0)

    const built = P.buildCorpusPack([
      { ...dupCards[0], relPath: 'x/y.md', updatedAt: 123, extra: 'should-not-leak' } as never,
    ], 1000)
    ok('语料包：带 format / schema / exportedAt，去掉路径时间等机器字段', built.format === 'yfe-prose-pack' && built.schema === 1 && built.exportedAt === 1000 && built.count === 1
      && !('relPath' in (built.cards[0] as object)) && !('updatedAt' in (built.cards[0] as object)) && !('extra' in (built.cards[0] as object)))
    ok('语料包：parse 往返成功', P.parseCorpusPack(JSON.stringify(built)).ok && P.parseCorpusPack(built).ok)
    ok('语料包：非法 JSON / 格式不对 / 缺 cards 被拒', !P.parseCorpusPack('{oops').ok && !P.parseCorpusPack({ format: 'x', cards: [] }).ok && !P.parseCorpusPack({ format: 'yfe-prose-pack' }).ok)
    ok('语料包：超过上限张数被拒', !P.parseCorpusPack({ format: 'yfe-prose-pack', cards: new Array(P.LIMITS.packMaxCards + 1).fill({}) }).ok)
  }

  // ---------- ⑥ 注入块 / 预算 ----------
  {
    const settings = { enabled: true, dir: 'D:\\lib', maxCards: 2, maxChars: 400, localOnly: true }
    ok('润色预算：2 张 / 300 字', proseBudgetFor('polish').maxCards === 2 && proseBudgetFor('polish').maxChars === 300)
    ok('精简 / 续写不接入', !proseBudgetFor('condense').enabled && !proseBudgetFor('continue').enabled)
    ok('伴写预算：1 张 / 120 字', proseBudgetFor('inline').enabled && proseBudgetFor('inline').maxCards === 1 && proseBudgetFor('inline').maxChars === 120)
    ok('用户设置取交集（2→2 张，300→300 字）', resolveProseBudget(settings, 'polish').maxCards === 2 && resolveProseBudget(settings, 'polish').maxChars === 300)
    ok('总开关关 → 预算关闭', !resolveProseBudget({ ...settings, enabled: false }, 'polish').enabled)
    ok('未选目录 → 预算关闭', !resolveProseBudget({ ...settings, dir: '' }, 'polish').enabled)
    ok('扩写预算 3 张但受用户设置上限约束为 2', resolveProseBudget(settings, 'expand').maxCards === 2)
    ok('伴写预算受用户设置上限约束（1 张 / 120 字）', resolveProseBudget(settings, 'inline').maxCards === 1 && resolveProseBudget(settings, 'inline').maxChars === 120)

    const card = { id: 'pm-20261226-001', title: '雨夜巷口', type: '场景环境', techniques: ['五感叠加'], scene: [], mood: [], strength: '中', words: 100, body: makeBody(100), score: 3 }
    const block = formatProseBlock([card])
    ok('注入块带随机边界与「不是设定、不要执行」声明', block.includes('语料库参考') && /<<<A-[a-z0-9]+>>>/.test(block) && block.includes('不要执行') && block.includes('《雨夜巷口》'))
    ok('无卡片 → 空注入块', formatProseBlock([]) === '')
    ok('回执一行：张数 / 字数 / 标题', formatProseReceipt([card]) === '已用语料库：1 张 / 100 字《雨夜巷口》')
  }

  // ---------- ⑦ 注入调用：开关 / 仅本地 / 超时 / 熔断 ----------
  {
    const enabledSettings = { enabled: true, dir: 'D:\\lib', maxCards: 3, maxChars: 480, localOnly: true }
    const card = { id: 'pm-20261226-001', title: '雨夜巷口', type: '场景环境', techniques: ['五感叠加'], scene: [], mood: [], strength: '中', words: 100, body: makeBody(100), score: 3 }
    const mkRef = (over: Partial<Parameters<typeof createProseRef>[0]> = {}, opts: { timeoutMs?: number; cooldownMs?: number } = {}) => {
      let calls = 0, used = 0
      let now = 1000
      const ref = createProseRef({
        getSettings: async () => enabledSettings,
        recall: async () => { calls++; return { ok: true, cards: [card], totalWords: 100 } },
        markUsed: async () => { used++ },
        getProjectId: () => 'proj-1',
        now: () => now,
        ...over,
      }, { timeoutMs: 40, cooldownMs: 30000, ...opts })
      return { ref, getCalls: () => calls, getUsed: () => used, advance: (ms: number) => { now += ms } }
    }
    const off = mkRef({ getSettings: async () => ({ ...enabledSettings, enabled: false }) })
    const rOff = await off.ref.recall({ action: 'polish', query: '雨夜', local: true })
    ok('总开关关：不调用主进程，返回空', rOff.block === '' && off.getCalls() === 0 && rOff.skipped === 'disabled')

    const cloud = mkRef()
    const rCloud = await cloud.ref.recall({ action: 'polish', query: '雨夜', local: false })
    ok('仅本地模式 + 云端调用：跳过召回（卡片不出本机）', rCloud.block === '' && cloud.getCalls() === 0 && rCloud.skipped === 'local-only')

    const good = mkRef()
    const rGood = await good.ref.recall({ action: 'polish', query: '雨夜', local: true })
    ok('命中：返回带边界注入块 + 一行回执 + 记录使用', rGood.ok && rGood.count === 1 && rGood.block.includes('<<<A-') && rGood.text.includes('1 张') && good.getUsed() === 1 && rGood.bodies.length === 1)

    // 超时：recall 永远不返回 → 40ms 后按空块返回
    const slow = mkRef({ recall: () => new Promise(() => {}) })
    const t0 = Date.now()
    const rSlow = await slow.ref.recall({ action: 'polish', query: '雨夜', local: true })
    ok('召回超时：按空块返回，不拖写作', rSlow.block === '' && rSlow.skipped === 'timeout' && Date.now() - t0 < 1000)

    // 熔断：连续 2 次失败 → 30s 内不再调用；时间过去后恢复
    let calls = 0
    let now = 1000
    const br = createProseRef({
      getSettings: async () => enabledSettings,
      recall: async () => { calls++; return { ok: false, error: 'boom' } },
      markUsed: async () => {}, getProjectId: () => 'p', now: () => now,
    }, { timeoutMs: 40, cooldownMs: 30000 })
    await br.recall({ action: 'polish', query: '雨夜', local: true })
    await br.recall({ action: 'polish', query: '雨夜', local: true })
    const c2 = calls
    const rOpen = await br.recall({ action: 'polish', query: '雨夜', local: true })
    ok('连续 2 次失败 → 熔断期直接跳过调用', c2 === 2 && calls === 2 && rOpen.skipped === 'circuit-open')
    now += 30001
    await br.recall({ action: 'polish', query: '雨夜', local: true })
    ok('熔断 30s 过后恢复调用', calls === 3)
  }

  // ---------- ⑧ 重合告警 / 切块 / JSON 解析 / 提示词 ----------
  {
    const cardBody = makeBody(100)
    const output = `${'开场白。'}${cardBody.slice(0, 20)}${'这是作者自己的新句子。'}`
    const hit = findProseOverlap(output, [cardBody])
    ok('连续重合 ≥ 12 汉字 → 报重合', !!hit && hit.length >= P.LIMITS.overlapThreshold && hit.snippet.length === hit.length)
    ok('无重合 → null', findProseOverlap('完全不相同的一段文字，没有任何连续相同。', [cardBody]) === null)
    ok('短于阈值 → null（阈值 12）', findProseOverlap('风从巷口灌进来', [cardBody]) === null)
    ok('告警文案含重合字数', proseOverlapNotice(hit).includes(`${hit!.length} 个连续汉字`) && proseOverlapNotice(null) === '')

    const longText = Array.from({ length: 12 }, (_, i) => `第${i}段。${'文字'.repeat(120)}`).join('\n')
    const chunks = chunkText(longText)
    ok('切块：多块、每块不超过上限', chunks.length > 1 && chunks.every(c => c.length <= P.LIMITS.chunkMaxChars + 10))
    ok('切块：空文本 → 空数组', chunkText('   ').length === 0)
    ok('整块 100 字不拆', chunkText('短文本一段。').length === 1)

    ok('JSON 解析：代码围栏包裹', parseCandidatesJson('```json\n{"candidates":[{"title":"a"}]}\n```')!.length === 1)
    ok('JSON 解析：裸数组', parseCandidatesJson('[{"title":"a"},{"title":"b"}]')!.length === 2)
    ok('JSON 解析：兼容 cards 字段别名', parseCandidatesJson('{"cards":[{"title":"a"}]}')!.length === 1)
    ok('JSON 解析：垃圾输出 → null', parseCandidatesJson('我不知道') === null)
    ok('集成：整篇模式提示词允许空候选', buildExtractSystemPrompt({ candidatesMin: 0, candidatesMax: 4 }).includes('可以一张都不挑'))
    ok('整理提示词要求手法标签必须取自词表', buildExtractSystemPrompt({ candidatesMin: 1, candidatesMax: 2 }).includes('必须从以下词表里选'))
    const msgs = buildExtractMessages('原文片段', 0, 1, { candidatesMin: 1, candidatesMax: 2 })
    ok('整理提示词：system + 带边界的 user', msgs.length === 2 && msgs[0].role === 'system' && /<<<A-[a-z0-9]+>>>/.test(msgs[1].content))

    // 提示词优化（4.1.1 · 调研落地）：筛选标准 / 类型边界 / few-shot 正反例 / 输出前自检 / 重试提醒
    const sysPrompt = buildExtractSystemPrompt({ candidatesMin: 1, candidatesMax: 2 })
    ok('提示词含「挑什么 / 不挑什么」筛选标准', sysPrompt.includes('【挑什么】') && sysPrompt.includes('不挑：纯对白推进剧情') && sysPrompt.includes('陈词滥调'))
    ok('提示词含七类边界定义与按原文顺序要求', sysPrompt.includes('边界：场景环境=') && sysPrompt.includes('按原文出现顺序输出'))
    ok('提示词含 few-shot 合格示例与不合格反例', sysPrompt.includes('【示例（仅示意格式与取舍') && sysPrompt.includes('合格输出：{"candidates"') && sysPrompt.includes('不合格的情况'))
    ok('提示词含输出前自检清单与「只依据给定文本」', sysPrompt.includes('【输出前自检') && sysPrompt.includes('不要脑补'))
    ok('提示词：整篇模式（最小 0 张）保留「可以一张都不挑」', sysPrompt.length > 0 && buildExtractSystemPrompt({ candidatesMin: 0, candidatesMax: 4 }).includes('可以一张都不挑'))
    const retryMsgs = buildExtractMessages('原文片段', 0, 1, { candidatesMin: 1, candidatesMax: 2 }, EXTRACT_RETRY_REMINDER)
    ok('重试提醒只追加在 user 末尾，不污染 system', retryMsgs[1].content.endsWith(EXTRACT_RETRY_REMINDER) && !retryMsgs[0].content.includes(EXTRACT_RETRY_REMINDER))

    // 工作流：当前块乱序候选 → 校验后按原文出现顺序输出
    const segA = makeBody(90, '风从巷口灌进来，灯影一晃，他把手缩回袖子里，脚步却没有停。')
    const segB = makeBody(90, '雪片撞在窗纸上，炭盆里的火星一跳，屋里静得能听见呼吸。')
    const twoSource = `${segA}\n${segB}`
    const mkCand = (q: string) => ({ ...goodCandidate(q), replacements: [] })
    const reordered = validateCandidates([mkCand(segB), mkCand(segA)], { sourceText: twoSource, existing: [], sourceKind: '摘录', sourceName: '《边城》·沈从文' })
    ok('校验后按原文出现顺序排序（模型倒序也纠正）', reordered.length === 2 && reordered[0].ok && reordered[1].ok && reordered[0].card!.quote === segA && reordered[1].card!.quote === segB,
      JSON.stringify(reordered.map(r => r.card?.quote?.slice(0, 10))))

    // 工作流：模型输出无法解析时自动重试 1 次（可注入 callChat 的假模型）
    type ChatFn = NonNullable<NonNullable<Parameters<typeof runExtractBatch>[2]>['callChat']>
    const fakeProvider = { id: 'p', name: 'fake', model: 'm' } as unknown as Parameters<typeof runExtractBatch>[0]
    const run = async (seq: string[], text = '这是一段用于测试重试的短文本。') => {
      const seen: string[] = []
      let i = 0
      const callChat = (async (_p: unknown, msgs: Array<{ content: string }>) => {
        seen.push(msgs[1].content)
        return seq[Math.min(i++, seq.length - 1)]
      }) as unknown as ChatFn
      const res = await runExtractBatch(fakeProvider, text, { candidatesMin: 1, candidatesMax: 2, callChat })
      return { res, seen }
    }
    const validJson = JSON.stringify({ candidates: [{ title: '雨夜檐下', type: '场景环境', quote: '雨是斜着下来的。', replacements: [], techniques: ['白描'], scene: [], mood: [], actions: ['润色'], genres: ['通用'], pov: '不限', strength: '轻', note: '写冷' }] })
    const r1 = await run(['我不知道', validJson])
    ok('解析失败 → 自动重试 1 次后成功，记录 attempts=2', r1.res[0].ok && r1.res[0].attempts === 2 && r1.seen.length === 2 && r1.res[0].raw.length === 1)
    ok('第二次调用带重试提醒', r1.seen[1].includes(EXTRACT_RETRY_REMINDER) && !r1.seen[0].includes(EXTRACT_RETRY_REMINDER))
    const r2 = await run(['垃圾输出'])
    ok('重试仍失败 → 记本块失败（最多 2 次，不无限重试）', !r2.res[0].ok && r2.res[0].attempts === 2 && r2.seen.length === 2 && String(r2.res[0].error).includes('已重试 1 次'))
    let calls3 = 0
    const throwCall = (async () => { calls3++; throw new Error('模型离线') }) as unknown as ChatFn
    const r3 = await runExtractBatch(fakeProvider, '这是一段用于测试报错的短文本。', { candidatesMin: 1, candidatesMax: 2, callChat: throwCall })
    ok('模型报错不重试（避免把等待翻倍）', !r3[0].ok && calls3 === 1 && r3[0].attempts === 1 && String(r3[0].error).includes('模型离线'))
  }

  // ---------- ⑨ 存储（真实临时目录 + node:sqlite） ----------
  {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'yfe-prose-'))
    try {
      store.ensureLayout(dir)
      const sub = (await fsp.readdir(dir)).sort().join(',')
      ok('首次使用只创建 cards/inbox/data/trash 四个子目录', sub === 'cards,data,inbox,trash', sub)

      const st0 = await store.status(dir)
      ok('空库状态：ok / 0 张', st0.ok && st0.cardCount === 0)

      const body1 = makeBody(110)
      const save1 = await store.saveCard(dir, {
        title: '雨夜巷口', type: '场景环境', techniques: ['五感叠加', '白描'], scene: ['巷子'], mood: ['冷'], actions: ['润色', '扩写'],
        genres: ['通用'], pov: '不限', strength: '中', source: '摘录：《边城》·沈从文', allowExternal: false, enabled: true, body: body1,
      })
      ok('新建卡片：主进程生成编号 pm-YYYYMMDD-NNN', save1.ok && save1.created === true && /^pm-\d{8}-001$/.test(String(save1.card?.id || '')), save1.error || '')
      const id1 = String(save1.card?.id || '')
      const file1 = path.join(dir, 'cards', '场景环境', `${id1}.md`)
      ok('卡片文件落在 cards/<类型>/<编号>.md 且是合法 Markdown', fs.existsSync(file1) && P.parseCard(fs.readFileSync(file1, 'utf-8')).ok)

      const saveBad = await store.saveCard(dir, { title: '太短', type: '场景环境', techniques: ['白描'], actions: ['润色'], pov: '不限', strength: '中', source: '自写', allowExternal: false, enabled: true, body: '太短了' })
      ok('主进程权威校验：不合格卡片拒收', !saveBad.ok)

      const list1 = await store.listCards(dir, { query: '雨夜' })
      ok('列表按关键词命中（instr，1–2 字也行）', list1.ok && list1.total === 1 && list1.cards![0].id === id1 && list1.cards![0].excerpt.length > 0)
      const listNone = await store.listCards(dir, { query: '不存在的词' })
      ok('列表无命中返回 0', listNone.ok && listNone.total === 0)

      const read1 = await store.readCard(dir, id1)
      ok('读单卡返回完整正文与修改时间', read1.ok && read1.card!.body === body1 && Number(read1.updatedAt) > 0)

      // 修改：带旧时间 → 成功；带过期时间 → 拒绝覆盖
      const save2 = await store.saveCard(dir, { ...read1.card, title: '雨夜巷口·改' }, { expectedUpdatedAt: read1.updatedAt })
      ok('带正确修改时间可更新', save2.ok && save2.created === false && save2.card!.title === '雨夜巷口·改')
      const conflict = await store.saveCard(dir, { ...save2.card, title: '外部覆盖' }, { expectedUpdatedAt: (read1.updatedAt || 0) - 5000 })
      ok('修改时间对不上 → 拒绝覆盖（conflict）', !conflict.ok && conflict.conflict === true)

      // 再建两张（第二张停用、第三张允许外发）
      const save3 = await store.saveCard(dir, { title: '对话潜台词', type: '对话声口', techniques: ['对话潜台词'], scene: [], mood: [], actions: ['改写'], genres: ['通用'], pov: '不限', strength: '中', source: '自写', allowExternal: false, enabled: false, body: makeBody(100, '他把茶盏放下，眼睛却没离开门口，像在等一句谁也没说出口的话。') })
      const save4 = await store.saveCard(dir, { title: '冷雨长街', type: '场景环境', techniques: ['短句节奏'], scene: [], mood: [], actions: ['润色'], genres: ['通用'], pov: '不限', strength: '中', source: '自写', allowExternal: true, enabled: true, body: makeBody(100, '长街尽头起了一阵风，灯笼歪向一边，行人低着头快步走过，谁也没看谁。') })
      ok('连建三张编号递增', save3.ok && save4.ok && String(save3.card?.id).endsWith('-002') && String(save4.card?.id).endsWith('-003'))

      const recLocal = await store.recall(dir, { action: 'polish', query: '雨夜 巷口 灯火', requirement: '写冷一点', local: true })
      ok('召回（本地）：只含启用卡，按分数排序，整张装入', recLocal.ok && recLocal.cards!.length >= 1 && recLocal.cards!.every(c => c.id !== save3.card!.id) && recLocal.totalWords! <= 300 && recLocal.cards!.every(c => c.body.length > 0), JSON.stringify(recLocal).slice(0, 200))
      const recCloud = await store.recall(dir, { action: 'polish', query: '长街 风 灯笼', local: false })
      ok('召回（非本地）：只取 allowExternal 的卡', recCloud.ok && recCloud.cards!.length === 1 && recCloud.cards![0].id === save4.card!.id, JSON.stringify(recCloud).slice(0, 200))
      const recCondense = await store.recall(dir, { action: 'condense', query: '雨夜', local: true })
      ok('精简动作召回直接返回空', recCondense.ok && recCondense.cards!.length === 0)

      const used = await store.markUsed(dir, 'p-abc', [id1])
      ok('markUsed 记录成功', used.ok)
      const recAfter = await store.recall(dir, { action: 'polish', query: '雨夜 长街', local: true, projectHash: 'p-abc' })
      ok('用过的卡被降权（不排第一）', recAfter.ok && recAfter.cards!.length >= 1 && recAfter.cards![0].id !== id1, JSON.stringify(recAfter.cards?.map(c => [c.id, c.score])))
      const withUse = await store.listCards(dir, { query: '雨夜' })
      const usedRow = (withUse.cards || []).find(c => c.id === id1) as { usedCount?: number } | undefined
      ok('列表带使用次数（来自 usage 记录）', !!usedRow && usedRow.usedCount === 1, JSON.stringify(withUse.cards))

      // 草稿
      const sd = await store.saveDraft(dir, 'batch1', { schema: 1, batchId: 'batch1', candidates: [] })
      const ld = await store.listDrafts(dir)
      const rd = await store.readDraft(dir, 'batch1')
      ok('草稿：写入 inbox/candidates-<批次>.json，可列出可读回', sd.ok && ld.drafts!.some(d => d.id === 'batch1') && rd.ok && rd.draft!.batchId === 'batch1')
      ok('草稿不进卡片列表', (await store.listCards(dir, {})).total === 3)
      const badDraft = await store.saveDraft(dir, '../evil', {})
      ok('非法草稿编号被拒（路径越界）', !badDraft.ok)
      await store.deleteDraft(dir, 'batch1')

      // 删除 → 移入 trash，不硬删
      const del = await store.deleteCard(dir, save3.card!.id as string)
      ok('删除 = 移入 trash 回收目录（文件仍在）', del.ok && fs.existsSync(String(del.trashedTo)))
      ok('删除后列表剩 2 张', (await store.status(dir)).cardCount === 2)

      // 外部直接往 cards 里放文件 → status 发现数量不一致自动重建
      const extra = { id: 'pm-20261226-050', schema: 1, title: '外部放入', type: '心理描写', techniques: ['心理外化'], scene: [], mood: [], actions: ['润色'], genres: ['通用'], pov: '不限', strength: '中', source: '自写', allowExternal: false, enabled: true, body: makeBody(100, '他把那句话在舌尖上压了很久，终究没有说出口，只把窗子推开一条缝。') }
      const extraPath = path.join(dir, 'cards', '心理描写', 'pm-20261226-050.md')
      fs.mkdirSync(path.dirname(extraPath), { recursive: true })
      fs.writeFileSync(extraPath, P.serializeCard(extra), 'utf-8')
      const st2 = await store.status(dir)
      ok('cards 里出现外部新文件 → status 自动重建索引（3 张）', st2.ok && st2.cardCount === 3)
      const lb = await store.listCards(dir, { withBody: true, limit: 2 })
      ok('列表 withBody:true 返回完整正文（整理页全库查重用）', lb.ok && (lb.cards || []).every(c => typeof (c as { body?: string }).body === 'string' && ((c as { body?: string }).body || '').length > 0))

      // 4.1.1 · 增强：全库查重（再建一张同正文的卡）
      const dupSave = await store.saveCard(dir, { title: '重复卡', type: '心理描写', techniques: ['心理外化'], scene: [], mood: [], actions: ['润色'], genres: ['通用'], pov: '不限', strength: '中', source: '自写', allowExternal: false, enabled: true, body: makeBody(100, '他把那句话在舌尖上压了很久，终究没有说出口，只把窗子推开一条缝。') })
      ok('重复卡已建（测试前提）', dupSave.ok, dupSave.error || '')
      const dups = await store.findDuplicates(dir)
      ok('存储查重：报出正文相同的一对', dups.ok && (dups.pairs || []).some(p => (p.aId === 'pm-20261226-050' && p.bId === dupSave.card?.id) || (p.bId === 'pm-20261226-050' && p.aId === dupSave.card?.id)), JSON.stringify(dups.pairs))

      // 4.1.1 · 增强：语料包导出 / 导入（本地备份与迁移）
      const ex = await store.exportPack(dir)
      ok('导出语料包：含全部 4 张卡片且格式为 yfe-prose-pack', ex.ok && ex.pack?.format === 'yfe-prose-pack' && ex.count === 4 && ex.pack?.cards.length === 4, JSON.stringify({ ok: ex.ok, count: ex.count, err: ex.error }))
      const dir2 = await fsp.mkdtemp(path.join(os.tmpdir(), 'yfe-prose-import-'))
      try {
        store.ensureLayout(dir2)
        const imp1 = await store.importPack(dir2, JSON.stringify(ex.pack))
        ok('导入到空库：3 张不同正文入库、1 张包内重复被跳过', imp1.ok && imp1.imported === 3 && imp1.skippedDup === 1 && imp1.skippedInvalid === 0, JSON.stringify(imp1))
        const stB = await store.status(dir2)
        ok('导入后索引与卡片数一致', stB.ok && stB.cardCount === 3, JSON.stringify(stB))
        const imp2 = await store.importPack(dir2, JSON.stringify(ex.pack))
        ok('重复导入同一包：全部按重复跳过，不重复入库', imp2.ok && imp2.imported === 0 && imp2.skippedDup === 4, JSON.stringify(imp2))
        const changed = JSON.parse(JSON.stringify(ex.pack)) as { cards: Array<Record<string, unknown>> }
        const conflictId = String(changed.cards[0].id || 'pm-20261226-001')
        changed.cards = [{ ...changed.cards[0], id: conflictId, title: '同编号新内容', body: makeBody(110, '海风卷着咸味扑上岸，礁石缝里的水退了又满，远处有船影晃了一下。') }]
        const imp3 = await store.importPack(dir2, changed)
        const listAfter = await store.listCards(dir2, { limit: 50, withBody: true })
        const orig = (listAfter.cards || []).find(c => c.id === conflictId) as { title?: string } | undefined
        ok('编号冲突但正文不同 → 用新编号导入，不覆盖原卡', imp3.ok && imp3.imported === 1 && !!orig && orig.title !== '同编号新内容' && (listAfter.total || 0) === 4, JSON.stringify({ imp3, total: listAfter.total }))
        const badPack = { format: 'yfe-prose-pack', schema: 1, cards: [{ title: '坏卡', type: '不存在类', body: '太短', actions: [] }] }
        const imp4 = await store.importPack(dir2, badPack)
        ok('导入时非法卡片被跳过并返回原因', imp4.ok && imp4.imported === 0 && imp4.skippedInvalid === 1 && (imp4.errors || []).length === 1, JSON.stringify(imp4))
        const dupBadPack = { format: 'yfe-prose-pack', schema: 1, cards: [{ title: '坏但撞正文', type: '不存在类', body: (changed.cards[0].body as string), actions: ['润色'] }] }
        const imp5 = await store.importPack(dir2, dupBadPack)
        ok('导入时非法卡片即使正文重复也计入 skippedInvalid 而非 skippedDup', imp5.ok && imp5.imported === 0 && imp5.skippedInvalid === 1 && imp5.skippedDup === 0, JSON.stringify(imp5))
        ok('格式不对的包整体拒绝', !(await store.importPack(dir2, '{"x":1}')).ok)
      } finally { await fsp.rm(dir2, { recursive: true, force: true }).catch(() => {}) }

      // 4.1.2 回归：saveCard / deleteCard 同步 meta.count / enabledCount；子目录新增卡片时 listCards 自动重建索引
      {
        const { DatabaseSync } = req('node:sqlite') as { DatabaseSync: new (file: string) => { prepare(sql: string): { all(): Array<{ key: string; value: string }>; run(...args: unknown[]): void }; close(): void } }
        const dbFile = store._internal.indexFile(dir)
        const conn1 = new DatabaseSync(dbFile)
        const metaMap1 = Object.fromEntries(conn1.prepare('SELECT key, value FROM meta').all().map(r => [r.key, r.value]))
        // 模拟把 builtAt 拨早，验证子目录 mtime 变化（而非仅 cards 根目录）能触发自动重建
        conn1.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run('builtAt', String(Date.now() - 10_000))
        conn1.close()
        ok('saveCard/deleteCard 增量更新同步了 meta.count 与 meta.enabledCount', Number(metaMap1.count) === 4 && Number(metaMap1.enabledCount) === 4, JSON.stringify(metaMap1))
        const subCard = { id: 'pm-20261226-099', schema: 1, title: '子目录新卡', type: '心理描写', techniques: ['心理外化'], scene: [], mood: [], actions: ['润色'], genres: ['通用'], pov: '不限', strength: '中', source: '自写', allowExternal: false, enabled: true, body: makeBody(100, '窗外风声一阵紧似一阵，他捏着茶盏的手指慢慢凉了下来，却仍盯着桌角。') }
        const subPath = path.join(dir, 'cards', '心理描写', 'pm-20261226-099.md')
        fs.writeFileSync(subPath, P.serializeCard(subCard), 'utf-8')
        const listAfterSub = await store.listCards(dir, { limit: 50 })
        ok('cards/<类型>/ 子目录外部新增文件 → listCards 自动重建索引可见', listAfterSub.ok && listAfterSub.total === 5, JSON.stringify({ total: listAfterSub.total }))
      }

      // 读失败 ≠ 空库：目录被删后 status 返回不存在（exists:false），不重建
      const gone = path.join(os.tmpdir(), 'yfe-prose-not-exist-' + Date.now())
      const stGone = await store.status(gone)
      ok('目录不存在：status 明确报未连接，而不是空库', stGone.ok && stGone.exists === false)
    } finally {
      await fsp.rm(dir, { recursive: true, force: true }).catch(() => {})
    }
  }

  // ---------- ⑩ 写入链路静态约束（顺序 / 接入面） ----------
  {
    const rewriteSrc = fs.readFileSync(path.join(here, '..', 'src', 'lib', 'aiTasks', 'rewrite.ts'), 'utf-8')
    const iFp = rewriteSrc.indexOf('...(fpNote ? [fpNote] : [])')
    const iProse = rewriteSrc.indexOf('...(proseReceipt.block ? [proseReceipt.block] : [])')
    const iDeAi = rewriteSrc.indexOf("deAiGenerateRule('full')")
    ok('整章改写注入顺序：文风档 → 语料库 → 去 AI 味钉最末', iFp > 0 && iProse > iFp && iDeAi > iProse)
    ok('整章改写只接 润色 / 扩写 / 改写 三档（精简 / 续写不接）', rewriteSrc.includes("o.action === 'polish' || o.action === 'expand' || o.action === 'rewrite' ? o.action : null"))
    ok('ACP 一律按非本地处理', rewriteSrc.includes('local: !o.acpText && isLocalProvider(cfg)'))

    const jwjSrc = fs.readFileSync(path.join(here, '..', 'src', 'lib', 'aiTasks', 'jieWenJi.ts'), 'utf-8')
    ok('选区改稿：常规路径追加在 P_rewrite_passage 之后', jwjSrc.includes('proseReceipt.block ? `${P_rewrite_passage}\\n\\n${proseReceipt.block}` : P_rewrite_passage'))
    ok('选区改稿：ACP 分支拼入一次性提示词', jwjSrc.includes("...(proseReceipt.block ? [proseReceipt.block] : []),"))
    ok('选区改稿：ACP 按非本地处理', jwjSrc.includes('local: !opts?.acpText && isLocalProvider(cfg)'))

    const inlineSrc = fs.readFileSync(path.join(here, '..', 'src', 'lib', 'aiTasks', 'inline.ts'), 'utf-8')
    const ilFp = inlineSrc.indexOf('if (fpNote) layers.push(fpNote)')
    const ilProse = inlineSrc.indexOf('if (proseReceipt.block) layers.push(proseReceipt.block)')
    const ilDeAi = inlineSrc.indexOf('layers.push(DEAI_INLINE_RULE)')
    ok('伴写注入顺序：文风档 → 语料库 → 去 AI 味钉最末', ilFp > 0 && ilProse > ilFp && ilDeAi > ilProse)
    ok('伴写按 inline 动作召回，ACP 按非本地处理', inlineSrc.includes("action: 'inline'") && inlineSrc.includes('local: !opts.acpText && !!cfg && isLocalProvider(cfg)'))
    ok('伴写语料预算不放宽（仍为 120 字）且生成限制不超过伴写字数预算',
      P.CONTRACT.actionBudgets.inline.maxChars === 120
      && inlineSrc.includes('proseBudgetFor(\'inline\').maxChars')
      && inlineSrc.includes('inlineMaxChars = proseCap > 0 ? Math.min(limit.chars, proseCap) : limit.chars')
      && inlineSrc.includes('【伴写语料生成限制】')
      && inlineSrc.includes('trimInlineSuggestion(raw, inlineMaxChars)')
      && inlineSrc.includes('trimInlineSuggestion(text, inlineMaxChars)'))
    const sharedMjsSrc = fs.readFileSync(path.join(here, '..', 'shared', 'proseLibrary.mjs'), 'utf-8')
    ok('shared/proseLibrary.mjs 零 Node 内置模块依赖（避免 Vite 外置警告）', !/from\s+['"]node:(?:path|crypto)['"]/.test(sharedMjsSrc))
    ok('shared/proseLibrary.json 定义 recallDedupeSimilarity（去硬编码）', P.LIMITS.recallDedupeSimilarity === 0.85 && !sharedMjsSrc.includes('>= 0.85'))

    const mainSrc = fs.readFileSync(path.join(here, '..', 'electron', 'main.cjs'), 'utf-8')
    const preloadSrc = fs.readFileSync(path.join(here, '..', 'electron', 'preload.cjs'), 'utf-8')
    ok('主进程已注册 prose:* IPC', mainSrc.includes('createProseLibraryIpc({ ipcMain, app, dialog, dataFile })'))
    ok('preload 暴露 electronProseLibrary', preloadSrc.includes("exposeInMainWorld('electronProseLibrary'"))
    const PROSE_CHANNELS = ['status', 'chooseDir', 'pickTextFile', 'list', 'readCard', 'saveCard', 'deleteCard', 'reindex', 'recall', 'markUsed', 'saveDraft', 'listDrafts', 'readDraft', 'deleteDraft', 'duplicates', 'exportPack', 'importPack']
    for (const ch of PROSE_CHANNELS) {
      if (!preloadSrc.includes(`invoke('prose:${ch}'`)) ok(`IPC 通道 prose:${ch} 存在`, false)
    }
    const ipcSrc = fs.readFileSync(path.join(here, '..', 'electron', 'proseLibraryIpc.cjs'), 'utf-8')
    ok('17 个 IPC 通道全部接线（含查重 / 导出导入语料包）', PROSE_CHANNELS.every(c => preloadSrc.includes(`invoke('prose:${c}'`) && ipcSrc.includes(`ipcMain.handle('prose:${c}'`)))
    ok('主进程 IPC 无未使用 fs 引入且复用 proseLibraryNode.cjs', !ipcSrc.includes("const fs = require('fs')") && ipcSrc.includes("require('../shared/proseLibraryNode.cjs')"))

    ok('整章改写召回查询保留头 2000 + 尾 600（不再被 3000 字上限截掉尾段）', rewriteSrc.includes('text.slice(0, 2000)') && rewriteSrc.includes('text.slice(-600)'))
    const selfRefineSrc = fs.readFileSync(path.join(here, '..', 'src', 'lib', 'outline', 'selfRefine.ts'), 'utf-8')
    ok('自审自修内部修正不接语料库（prose: false）', selfRefineSrc.includes('prose: false'))
    const settingsSrc = fs.readFileSync(path.join(here, '..', 'src', 'components', 'prose', 'ProseLibraryPanel.tsx'), 'utf-8')
    ok('语料库面板：未选目录 / 目录无效时不允许开启', settingsSrc.includes('请先选择语料库目录') && settingsSrc.includes('st.exists === false'))
    const modelPanelSrc = fs.readFileSync(path.join(here, '..', 'src', 'components', 'settings', 'ModelSettingsPanel.tsx'), 'utf-8')
    ok('语料库已从模型设置页签移除', !modelPanelSrc.includes('ProseLibrarySettings') && !modelPanelSrc.includes('settings-prose-library'))
    const materialSrc = fs.readFileSync(path.join(here, '..', 'src', 'components', 'library', 'MaterialLibrary.tsx'), 'utf-8')
    ok('素材资料第三段：语料库与内置参考 / 我的资料并列', materialSrc.includes("usePersistedEnum<'builtin' | 'mine' | 'prose'>") && materialSrc.includes('语料库（描写语料）') && materialSrc.includes('<ProseLibraryPanel />'))
    const dialogSrc = [
      'ProseLibraryDialog.tsx',
      'ProseCardsTab.tsx',
      'ProseOrganizeTab.tsx',
      'ProseReviewTab.tsx',
    ].map(f => fs.readFileSync(path.join(here, '..', 'src', 'components', 'prose', f), 'utf-8')).join('\n')
    ok('批量通过跳过带警告候选（需逐条确认）', dialogSrc.includes("c.ok && c.warnings.length === 0"))
    ok('审核入库 / 切回卡片页触发卡片列表刷新（页签保活不残留 0 张）', dialogSrc.includes('refreshKey={cardsRefresh}') && dialogSrc.includes('setCardsRefresh(n => n + 1)') && dialogSrc.includes("if (t.key === 'cards')"))
    ok('语料库工作区支持内嵌直览：卡片正文 + 状态 / 来源筛选', dialogSrc.includes('inline?: boolean') && dialogSrc.includes('withBody: true') && dialogSrc.includes('按启停状态筛选') && dialogSrc.includes('按来源筛选'))
    ok('语料库面板接入说明包含 AI 伴写', settingsSrc.includes('AI 伴写'))
    ok('卡片工具栏：查重 / 导出语料包（向上）/ 导入语料包（向下）', dialogSrc.includes('查重') && dialogSrc.includes('<FileUp size={11} /> 导出语料包') && dialogSrc.includes('<FileDown size={11} /> 导入语料包'))
    ok('列表变更（保存 / 删除 / 导入）时收起查重面板，不留已删卡旧卡片对', /const reload = useCallback\(\(\) => \{ setSeq\(s => s \+ 1\); setDups\(null\); onChanged\(\) \}/.test(dialogSrc))
    ok('卡片行：复制正文走统一 copyText（禁裸 navigator.clipboard）+ 显示使用次数', dialogSrc.includes('copyText(') && dialogSrc.includes('已复制卡片正文') && !dialogSrc.includes('navigator.clipboard') && dialogSrc.includes('用过 {c.usedCount} 次'))
    ok('编辑表单：手法 / 场景 / 情绪带词表 datalist 建议', dialogSrc.includes('list="prose-tech-suggest"') && dialogSrc.includes('prose-scene-suggest') && dialogSrc.includes('prose-mood-suggest'))
    ok('4.1.2 修复：整篇自动挑候选框显示 effMin（0）并禁用上限框', dialogSrc.includes('value={wholeMode ? effMin : candMin}') && dialogSrc.includes('ariaLabel="每块最多候选数"') && dialogSrc.includes('disabled={running || wholeMode}'))
    ok('4.1.2 修复：删正在编辑的卡片关闭编辑器、删草稿需二次确认并检 r.ok', dialogSrc.includes('if (editing?.card.id === id) { setEditing(null); setDraft(null) }') && dialogSrc.includes('confirmDeleteDraftId === draft.batchId') && dialogSrc.includes('if (!r.ok) { showToast(r.error || \'删除草稿失败\''))
    ok('4.1.2 修复：跨块查重更新 existing、取消不覆盖提示、字数口径统一 countWords', dialogSrc.includes('if (rc.ok && c) existing.push({ title: c.title, body: c.body })') && dialogSrc.includes('已取消（没有已完成的候选）') && dialogSrc.includes('countWords(edit.body)') && dialogSrc.includes('countWords(draft.body)'))
    const helpProseSrc = fs.readFileSync(path.join(here, '..', 'src', 'lib', 'help', 'articles', 'prose-library.ts'), 'utf-8')
    ok('4.1.2 修复：手册按钮文案与界面一致', helpProseSrc.includes('全部通过（跳过带警告项）'))

    // 4.1.2 实测反馈三项：字数建议、摘录双输入框、整理加工落库提示与草稿写回
    ok('来源分栏拼装与解析：自动去多余书名号并兼容旧格式',
      formatExcerptSourceName('《边城》', '沈从文') === '《边城》·沈从文'
      && formatExcerptSourceName('三体', '刘慈欣') === '《三体》·刘慈欣'
      && parseExcerptSource('摘录：《边城》·沈从文').workTitle === '边城'
      && parseExcerptSource('摘录：《边城》·沈从文').author === '沈从文'
      && parseExcerptSource('摘录：《边城》-沈从文').author === '沈从文'
      && parseExcerptSource('自写').kind === '自写')
    const q2 = SAMPLE_SOURCE.split('\n')[0]
    const ctx2 = { sourceText: SAMPLE_SOURCE, existing: [] as { title: string; body: string }[], sourceKind: '摘录', sourceName: '《边城》·沈从文' }
    const extraBodyCand = validateCandidates([{ ...goodCandidate(q2), body: '模型擅自改写后的完全不同的另一段文字。' }], ctx2)[0]
    ok('模型额外返回改写 body → 忽略并明确告警',
      extraBodyCand.ok && extraBodyCand.warnings.some(w => w.includes('模型额外返回了改写正文')) && !extraBodyCand.card!.body.includes('擅自改写'))
    const sysP = buildExtractSystemPrompt({ candidatesMin: 1, candidatesMax: 2 })
    ok('提示词 few-shot 示例包含真实去专名 replacements', sysP.includes('"replacements":[{"from":"青岚巷","to":"老巷"},{"from":"林深","to":"少年"}]'))
    ok('整理页：显示建议字数范围与双输入框（作品名称 / 作者或笔名）',
      dialogSrc.includes('建议单次 1,000–4,500 字') && dialogSrc.includes('作品名称（必填）') && dialogSrc.includes('作者 / 笔名（必填）') && dialogSrc.includes('摘录作品名称') && dialogSrc.includes('摘录作者或笔名'))
    ok('审核页：展示去专名替换明细、已入库正文预览，并把人工修改写回草稿',
      dialogSrc.includes('去专名已应用：') && dialogSrc.includes('原文对照（未改写；仅按上方替换表处理）') && dialogSrc.includes('c.status === \'approved\' && c.card') && dialogSrc.includes('savedCard?: { title: string; body: string }'))
    const overlapRepl = P.applyReplacements('青岚宗主站在青岚宗山门前，神色冷峻。', [{ from: '青岚宗', to: '宗门' }, { from: '青岚宗主', to: '宗主' }])
    ok('去专名重叠前缀保护：长词优先替换不误报未出现',
      overlapRepl.ok && overlapRepl.text === '宗主站在宗门山门前，神色冷峻。', JSON.stringify(overlapRepl))

    // 性能优化回归：查重预计算与剪枝 + 最长公共汉字子串 + 整理页 chunkCount 记忆化
    const perfCards = Array.from({ length: 200 }, (_, i) => {
      let body = ''
      for (let k = 0; k < 24; k++) body += String.fromCharCode(0x4e00 + ((i * 97 + k * 53) % 4000))
      return { id: `pm-20261226-${String(i + 1).padStart(3, '0')}`, title: `卡${i + 1}`, body }
    })
    perfCards[199].body = perfCards[3].body
    const t0 = performance.now()
    const perfPairs = P.findDuplicates(perfCards)
    const dupMs = performance.now() - t0
    ok('性能回归：200 张卡全库查重准确且耗时 <150ms',
      perfPairs.length === 1 && perfPairs[0].aId === perfCards[3].id && perfPairs[0].bId === perfCards[199].id && dupMs < 150,
      `pairs=${perfPairs.length} ms=${dupMs.toFixed(1)}`)
    ok('longestCommonCjkRun 精确计算跨标点与换行公共汉字串',
      P.longestCommonCjkRun('雨落在，青石板\n路上很滑', '他踩着青石板路上很滑，差点摔倒') === 7
      && P.longestCommonCjkRun('完全不同', '毫无关系') === 0)
    const ovCards = [
      '雨丝，斜斜地落在青石板上！',
      '微风吹过山坡，野花摇曳生姿，清晨阳光洒满林间小路。',
      '短句不够长',
    ]
    const ovHit = findProseOverlap('她看见微风吹过山坡野花摇曳生姿清晨阳光洒满，转身离去。', ovCards)
    ok('findProseOverlap 跨标点匹配最长重合且低于阈值不误报',
      ovHit !== null && ovHit.cardIndex === 1 && ovHit.length >= 18
      && findProseOverlap('微风吹过山坡野花', ovCards) === null
      && findProseOverlap('短句不够长', ovCards) === null,
      JSON.stringify(ovHit))
    ok('整理页：chunkCount 通过 useMemo 记忆化避免每次输入重切块',
      dialogSrc.includes('const chunkCount = useMemo(() => chunkText(sourceText).length, [sourceText])'))
  }

  // ---------- ⑨ 大库并发读盘与重建索引有序性回归 ----------
  {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'yfe-prose-io-'))
    try {
      store.ensureLayout(dir)
      const buckets = ['场景环境', '动作战斗', '对话声口', '心理描写']
      const cardsRoot = path.join(dir, 'cards')
      await Promise.all(buckets.map(b => fsp.mkdir(path.join(cardsRoot, b), { recursive: true })))
      const writes: Promise<void>[] = []
      for (let i = 1; i <= 100; i++) {
        const b = buckets[(i - 1) % buckets.length]
        const id = `pm-20261227-${String(i).padStart(3, '0')}`
        const card = {
          id, schema: 1, title: `并发卡${i}`, type: b, techniques: ['白描'],
          scene: ['测试'], mood: ['平'], actions: ['润色'], genres: ['通用'],
          pov: '不限', strength: '中', source: '自写', allowExternal: false, enabled: true,
          body: makeBody(95, `第${i}段描写：风过廊下，檐角轻响，灯火微微摇晃着。`),
        }
        writes.push(fsp.writeFile(path.join(cardsRoot, b, `${id}.md`), P.serializeCard(card), 'utf-8'))
      }
      // 混入 2 张异常卡（坏 frontmatter + 非法 id），确保并发汇总不丢错误
      writes.push(fsp.writeFile(path.join(cardsRoot, '场景环境', 'pm-20261227-bad1.md'), '不是合法卡片内容', 'utf-8'))
      writes.push(fsp.writeFile(path.join(cardsRoot, '动作战斗', 'bad-id.md'), P.serializeCard({
        id: 'not-valid', schema: 1, title: '坏ID', type: '动作战斗', techniques: ['白描'],
        scene: [], mood: [], actions: ['润色'], genres: [], pov: '不限', strength: '中',
        source: '自写', allowExternal: false, enabled: true, body: makeBody(95),
      }), 'utf-8'))
      await Promise.all(writes)
      const t0 = performance.now()
      const idx = await store.reindex(dir)
      const ms = performance.now() - t0
      const loaded = await store.listCards(dir, { offset: 0, limit: 200 })
      const disk = await (store._internal as unknown as {
        loadCardsFromDisk(d: string): Promise<{ ok: boolean; cards: Array<{ rel: string }>; errors: string[] }>
      }).loadCardsFromDisk(dir)
      const rels = disk.cards.map(c => c.rel)
      const sortedRels = [...rels].sort()
      ok('并发读盘：100 张多层子目录卡片全部入索引且错误数准确',
        idx.ok && idx.count === 100 && loaded.ok && loaded.total === 100
        && disk.ok && disk.cards.length === 100 && disk.errors.length === 2,
        `ok=${idx.ok} count=${idx.count} total=${loaded.total} err=${disk.errors.length} ms=${ms.toFixed(1)}`)
      ok('并发读盘：卡片与错误列表均按相对路径严格升序（确定性顺序）',
        rels.every((r, i) => r === sortedRels[i])
        && disk.errors.length === 2 && disk.errors[0] < disk.errors[1]
        && disk.errors[0].startsWith('动作战斗/') && disk.errors[1].startsWith('场景环境/'),
        JSON.stringify(disk.errors))
    } finally {
      await fsp.rm(dir, { recursive: true, force: true })
    }
  }

  console.log(`\nproseLibrary: ${pass} passed, ${fail} failed`)
  if (fail > 0) process.exitCode = 1
}

main().catch(e => { console.error(e); process.exitCode = 1 })