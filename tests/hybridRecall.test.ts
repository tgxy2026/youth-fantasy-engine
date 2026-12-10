// ============ FTS5 + 向量 RRF 混合召回（3.9.0 · Phase A1）============
//
// 本用例盯六件事：
//   ① 专有名词短词抽取（中文双字 / 多字词、标题实词；不把整段正文丢进 trigram）；
//   ② RRF 融合：同一条跨路只算一次、分数相加、稳定排序；
//   ③ 无 Embedding 但有原生 FTS5 时**仍能召回**（并正确标注「本地全文 FTS5」）；
//   ④ FTS 命中走实时库表校验：D 级 / 角色视角 S 级 / `__` 内部草稿一律剔除；
//   ⑤ 叙事锚点 `allowChapterIds` 白名单只裁锚点之后的章节；
//   ⑥ Web 无 FTS5 时平滑回落关键词路（且表头如实写「关键词降级 / 匹配度」）。
import {
  extractQueryTerms, reciprocalRankFusion, hybridRecallRelevant, hitKey,
} from '../src/lib/semantic/hybridRecall'
import { buildSemanticRecallBlock } from '../src/lib/semantic/inject'
import type { RecallHit } from '../src/lib/semantic/recall'
import type { FtsSearchHit } from '../src/lib/storage/storeOps'
import type { Chapter, TableRow } from '../src/lib/types'

let pass = 0, fail = 0
function ok(name: string, cond: boolean, extra = '') {
  if (cond) { pass++; console.log(`PASS ${name}`) }
  else { fail++; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}

const chapter = (id: string, title: string, summary = '', content = ''): Chapter => ({
  id, projectId: 'p1', volumeId: 'v1', order: 0, title, content, summary,
  status: '草稿', wordCount: content.length, createdAt: 0, updatedAt: 0,
})

const tableRow = (id: string, tabId: string, data: Record<string, string>): TableRow =>
  ({ id, projectId: 'p1', tabId, data, order: 0 })

const fts = (store: string, pk: string, tabId = '', title = '', snippet = ''): FtsSearchHit =>
  ({ store, pk, projectId: 'p1', tabId, title, snippet })

const rh = (refId: string, over: Partial<RecallHit> = {}): RecallHit =>
  ({ kind: 'chapter', refId, chunkIdx: 0, text: refId, title: refId, score: 0, secret: false, ...over })

async function main() {
  // ---------------------------------------------------------------- ① 查询词抽取
  console.log('--- 1. 专有名词短词抽取 ---')
  {
    const terms = extractQueryTerms({
      title: '第三章 雪夜追杀',
      summary: '林昭握着断剑退敌',
      tail: '青云宗的人追到了山口。',
      knownNames: ['林昭', '断剑', '青云宗', '与本章无关的某人'],
    })
    ok('已知双字专名被抽出（林昭）', terms.includes('林昭'), JSON.stringify(terms))
    ok('已知多字专名被抽出（青云宗）', terms.includes('青云宗'), JSON.stringify(terms))
    ok('正文里出现过的专名被抽出（断剑）', terms.includes('断剑'), JSON.stringify(terms))
    ok('标题实词被抽出（雪夜追杀）', terms.includes('雪夜追杀'), JSON.stringify(terms))
    ok('未出现在焦点文本里的名字不被抽（无关某人）', !terms.includes('与本章无关的某人'))
    ok('不会把整段正文当查询词（长度 ≤ 12）', terms.every(t => Array.from(t).length <= 12), JSON.stringify(terms))
    ok('已知专名排在标题实词之前（保序）', terms.indexOf('林昭') < terms.indexOf('雪夜追杀'))

    const empty = extractQueryTerms({})
    ok('空输入 → 空数组', empty.length === 0)
  }

  // ---------------------------------------------------------------- ② RRF 融合
  console.log('--- 2. RRF 融合排序 ---')
  {
    const A = rh('A')
    const B = rh('B')
    const C = rh('C')
    const fused = reciprocalRankFusion([
      { hits: [A, B], weight: 1 },
      { hits: [B, C], weight: 1 },
    ])
    ok('跨路重复项只保留一条（B 唯一）', fused.filter(h => h.refId === 'B').length === 1)
    ok('两路都命中的 B 排第一（分数相加）', fused[0].refId === 'B', JSON.stringify(fused.map(h => [h.refId, h.score])))
    ok('同分时按名次先后：A 在 C 之前', fused.map(h => h.refId).join(',') === 'B,A,C', fused.map(h => h.refId).join(','))
    ok('融合后每条都有正分数', fused.every(h => h.score > 0))
    ok('hitKey 反映来源 + 块号', hitKey({ ...A, chunkIdx: 2 }) === 'chapter::A::2')

    // 权重可调：让第二路权重大时 C 上浮
    const weighted = reciprocalRankFusion([
      { hits: [A, B], weight: 1 },
      { hits: [B, C], weight: 5 },
    ])
    ok('提高第二路权重后 C 超过 A', weighted.map(h => h.refId).indexOf('C') < weighted.map(h => h.refId).indexOf('A'))
  }

  // ---------------------------------------------------------------- 基础 FTS deps
  const baseDeps = {
    hasNativeFts: () => true,
    getProject: async () => undefined,
    loadRules: async () => ({ kind: 'none' as const }),
  }

  // ---------------------------------------------------------------- ③ 无 Embedding 但有 FTS5
  console.log('--- 3. 无嵌入但有原生 FTS5：仍能召回 ---')
  {
    const chapters: Record<string, Chapter> = {
      c2: chapter('c2', '第二章 旧事', '旧事', '林昭曾在青云宗学过断剑。'),
    }
    const result = await hybridRecallRelevant({
      projectId: 'p1', queryText: '林昭 断剑', terms: ['林昭', '断剑'],
      mode: 'off', topK: 6, excludeRefIds: new Set(['c1']),
    }, {
      ...baseDeps,
      searchFts: async (_pid, term) => (term === '林昭' ? [fts('chapters', 'c2', '', '第二章')] : []),
      getChapter: async id => chapters[id],
    })
    ok('无嵌入（off）时 FTS 路仍产出命中', result.usedFts === true && result.hits.length === 1)
    ok('命中指向正确章节', result.hits[0]?.refId === 'c2')
    ok('命中文本含实时原文片段', (result.hits[0]?.text ?? '').includes('青云宗'))
    ok('FTS 命中被标记为已校验（ftsHits 非空、baseHits 为空）',
      result.ftsHits.length === 1 && result.baseHits.length === 0)
  }

  // ---------------------------------------------------------------- ④ D / S / __ 草稿过滤
  console.log('--- 4. FTS 命中实时校验：D / S / __ 剔除 ---')
  {
    const rows: TableRow[] = [
      tableRow('n1', 'items', { 名称: '青铜小塔', 品级: '法宝' }),
      tableRow('d1', 'items', { 名称: '废弃路线', 保密等级: 'D' }),
      tableRow('s1', 'items', { 名称: '幕后黑手之物', 保密等级: 'S' }),
      tableRow('x1', 'items', { 名称: '灵石', '__草稿': 'ZZDRAFT内部草稿' }),
    ]
    const hits: FtsSearchHit[] = [
      fts('tableRows', 'n1', 'items', '青铜小塔'),
      fts('tableRows', 'd1', 'items', '废弃路线'),
      fts('tableRows', 's1', 'items', '幕后黑手之物'),
      fts('tableRows', 'x1', 'items', '灵石'),
    ]
    const run = (hideSecretRows: boolean) => hybridRecallRelevant({
      projectId: 'p1', queryText: '任何', terms: ['青铜', '灵石'], mode: 'off', topK: 10,
      hideSecretRows,
    }, {
      ...baseDeps,
      searchFts: async () => hits,
      getTableRows: async () => rows,
    })

    const author = await run(false)
    const ids = author.hits.map(h => h.refId)
    ok('D 级任何视角都不给（弃用条目被剔除）', !ids.includes('d1'), JSON.stringify(ids))
    ok('作者视角：S 级照常可见', ids.includes('s1'))
    ok('正常条目照常可见（过滤没误伤）', ids.includes('n1'))
    ok('`__` 内部草稿不进命中文本', (author.hits.find(h => h.refId === 'x1')?.text ?? '').includes('ZZDRAFT') === false,
      author.hits.find(h => h.refId === 'x1')?.text ?? '(无)')

    const pj = await run(true)
    ok('角色视角：S 级被剔除', !pj.hits.map(h => h.refId).includes('s1'))
  }

  // ---------------------------------------------------------------- ⑤ 叙事锚点白名单
  console.log('--- 5. 锚点白名单只裁锚点之后的章节 ---')
  {
    const chapters: Record<string, Chapter> = {
      c2: chapter('c2', '第二章', '', '允许的章节'),
      c3: chapter('c3', '第三章', '', '锚点之后'),
    }
    const result = await hybridRecallRelevant({
      projectId: 'p1', queryText: 'x', terms: ['章'], mode: 'off', topK: 10,
      allowChapterIds: new Set(['c2']),
    }, {
      ...baseDeps,
      searchFts: async () => [fts('chapters', 'c2'), fts('chapters', 'c3')],
      getChapter: async id => chapters[id],
    })
    const ids = result.hits.map(h => h.refId)
    ok('锚点内的章节保留', ids.includes('c2'))
    ok('锚点之后的章节被剔除', !ids.includes('c3'), JSON.stringify(ids))
  }

  // ---------------------------------------------------------------- ⑥ Web 无 FTS5 回落关键词
  console.log('--- 6. Web 无 FTS5：回落关键词路 ---')
  {
    let keywordCalled = 0
    let ftsCalled = 0
    const result = await hybridRecallRelevant({
      projectId: 'p1', queryText: '断剑归鞘', terms: ['断剑归鞘'], mode: 'keyword', topK: 6,
    }, {
      hasNativeFts: () => false,
      getProject: async () => undefined,
      searchFts: async () => { ftsCalled++; return [] },
      recallKeyword: async () => { keywordCalled++; return [rh('c9', { text: '断剑归鞘' })] },
    })
    ok('无 FTS5 时关键词路被调用', keywordCalled === 1)
    ok('无 FTS5 时 FTS 路不被触碰', ftsCalled === 0)
    ok('关键词结果进入最终命中', result.hits.some(h => h.refId === 'c9'))
    ok('未使用 FTS 标记正确', result.usedFts === false && result.usedKeyword === true)
  }

  // ---------------------------------------------------------------- ⑦ 注入层集成：表头如实
  console.log('--- 7. 注入层：表头 / 分数名如实 ---')
  {
    const chapters = [
      chapter('c1', '第三章 雪夜追杀', '林昭持断剑', '风雪扑面。'),
      chapter('c2', '第二章 旧事', '旧事', '林昭曾在青云宗学过断剑。'),
    ]
    const ftsBlock = await buildSemanticRecallBlock({
      projectId: 'p1', focusChapterId: 'c1',
      deps: {
        capability: async () => ({ mode: 'off', label: '不可用', reason: '', byAcp: false }),
        hasNativeFts: () => true,
        knownNames: async () => ['林昭', '断剑', '青云宗'],
        loadChapters: async () => chapters,
        searchFts: async (_pid, term) => (term === '林昭' ? [fts('chapters', 'c2', '', '第二章')] : []),
        getChapter: async id => chapters.find(c => c.id === id),
        filterHits: async hits => hits,
      },
    })
    ok('未配嵌入但有 FTS5：产出注入段（不再静默返回空）', ftsBlock.length > 0)
    ok('表头写明「本地全文 FTS5」', ftsBlock.includes('本地全文 FTS5'), ftsBlock.slice(0, 80))
    ok('分数名写「全文匹配」而非「相似度」', ftsBlock.includes('全文匹配') && !ftsBlock.includes('相似度'))
    ok('命中内容带上来源章节', ftsBlock.includes('第二章'))

    // 关键词降级（Web 无 FTS5）
    const kwBlock = await buildSemanticRecallBlock({
      projectId: 'p1', focusChapterId: 'c1',
      deps: {
        capability: async () => ({ mode: 'keyword', label: '关键词降级', reason: 'x', byAcp: true }),
        hasNativeFts: () => false,
        loadChapters: async () => chapters,
        keywordRecall: async () => [rh('c2', { text: '断剑归鞘' })],
        filterHits: async hits => hits,
      },
    })
    ok('无 FTS5 时走关键词降级并如实标注', kwBlock.includes('关键词降级') && kwBlock.includes('匹配度'), kwBlock.slice(0, 120))
  }

  console.log(`\n=== hybridRecall：${pass} passed, ${fail} failed ===`)
  if (fail > 0) process.exit(1)
}

main().catch(e => { console.error(e); process.exit(1) })
