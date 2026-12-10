// 3.9.0 · Stage 4 / S4-1：真实 node:sqlite（shared/indexStore.cjs）端到端冒烟
//
// 与 hybridRecall.test.ts 的区别：那里用**注入的假 FTS 结果**验证融合与权限分支；
// 这里真正建一份临时 `index.sqlite`（DatabaseSync + FTS5 trigram / <3 字 instr 回退），
// 把 `index.ftsSearch` 接到 hybridRecall 的注入点，验证：
//   ① 无 Embedding 配置时仍能从 SQLite 召回专有名词（含 2 字词与多字词）；
//   ② 有向量结果时 RRF 混合，两路命中都进最终结果；
//   ③ SQLite 原始命中包含 D 级 / `__` 草稿，但 hybridRecall 的实时权限校验会剔除或脱敏。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { hybridRecallRelevant, type HybridRecallDeps } from '../src/lib/semantic/hybridRecall'
import type { RecallHit } from '../src/lib/semantic/recall'
import type { FtsSearchHit } from '../src/lib/storage/storeOps'
import type { CardRecord, Chapter, TableRow } from '../src/lib/types'

let pass = 0, fail = 0
function ok(name: string, cond: boolean, extra = '') {
  if (cond) { pass++; console.log(`PASS ${name}`) }
  else { fail++; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}

const require = createRequire(import.meta.url)

interface IndexStore {
  available(): boolean
  rebuild(input: { sourceKey?: string; revision?: string; stores?: Record<string, unknown> }): { ok: boolean; rows?: number; error?: string }
  searchFts(input: { projectId?: string; query: string; limit?: number }): FtsSearchHit[]
  status(): { ready: boolean }
  close(): void
}

const chapter = (id: string, title: string, summary: string, content: string): Chapter => ({
  id, projectId: 'p1', volumeId: 'v1', order: 0, title, content, summary,
  status: '草稿', wordCount: content.length, createdAt: 0, updatedAt: 0,
})

const tableRow = (id: string, data: Record<string, string>): TableRow =>
  ({ id, projectId: 'p1', tabId: 'items', data, order: 0 })

const card = (id: string, name: string, data: Record<string, string>): CardRecord =>
  ({ id, projectId: 'p1', tabId: 'char-main', name, data, order: 0, createdAt: 0, updatedAt: 0 } as CardRecord)

async function main() {
  const { createIndexStore } = require(path.resolve(process.cwd(), 'shared/indexStore.cjs')) as {
    createIndexStore: (opts: { dbFile: string; schema: unknown }) => IndexStore
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yfe-index-smoke-'))
  const dbFile = path.join(dir, 'index.sqlite')
  const schema = {
    stores: [
      { name: 'chapters', keyPath: 'id', indexes: ['projectId'] },
      { name: 'cardRecords', keyPath: 'id', indexes: ['projectId', 'tabId'] },
      { name: 'tableRows', keyPath: 'id', indexes: ['projectId', 'tabId'] },
    ],
  }
  const chapters = [
    chapter('c1', '第三章 雪夜追杀', '林昭持断剑', '林昭在青云宗山门外遇见断剑老人。'),
    chapter('c2', '第二章 旧事', '旧事', '青云宗旧事一桩。'),
    chapter('c3', '第四章 只走向量', '', '这一章只在向量命中里出现。'),
  ]
  const rows = [
    tableRow('n1', { 名称: '青铜小塔', 描述: '青云宗传承法宝' }),
    tableRow('d1', { 名称: '废弃路线', 描述: '青云宗禁地', 保密等级: 'D' }),
    tableRow('x1', { 名称: '灵石', 描述: '青云宗矿脉', '__草稿': 'ZZDRAFT内部草稿' }),
    tableRow('z1', { '__草稿': '青云宗未命名草稿' }),
  ]
  const cards = [
    card('k1', '林昭', { 简介: '青云宗弟子', '__草稿': 'ZZDRAFT小传草稿' }),
  ]
  const store = createIndexStore({ dbFile, schema })
  try {
    ok('真实 node:sqlite 可用', store.available())
    if (!store.available()) return

    const built = store.rebuild({
      sourceKey: 'smoke', revision: 'r1',
      stores: { chapters, tableRows: rows, cardRecords: cards },
    })
    ok('临时 index.sqlite 构建成功', built.ok === true, JSON.stringify(built))
    ok('索引库就绪', store.status().ready === true)

    const raw = store.searchFts({ projectId: 'p1', query: '青云宗', limit: 50 })
    ok('SQLite FTS5 原始命中含章节 / 设定 / 角色卡',
      raw.some(hit => hit.store === 'chapters') && raw.some(hit => hit.store === 'tableRows') && raw.some(hit => hit.store === 'cardRecords'),
      JSON.stringify(raw.map(hit => `${hit.store}:${hit.pk}`)))
    ok('原始索引确实包含 D 级与 `__` 草稿行（过滤应在 hybrid 侧发生）',
      raw.some(hit => hit.pk === 'd1') && raw.some(hit => hit.pk === 'z1'),
      JSON.stringify(raw.map(hit => hit.pk)))
    ok('2 字词走 instr 回退也能命中（林昭）',
      store.searchFts({ projectId: 'p1', query: '林昭', limit: 20 }).some(hit => hit.pk === 'c1' || hit.pk === 'k1'))

    const live = {
      chapters: new Map(chapters.map(item => [item.id, item])),
      rows: new Map(rows.map(item => [item.id, item])),
      cards: new Map(cards.map(item => [item.id, item])),
    }
    const deps: HybridRecallDeps = {
      hasNativeFts: () => true,
      searchFts: async (pid, query, limit) => store.searchFts({ projectId: pid, query, limit }),
      getChapter: async id => live.chapters.get(id),
      getTableRows: async () => [...live.rows.values()],
      getCardRecords: async () => [...live.cards.values()],
      getProject: async () => undefined,
      loadRules: async () => ({ kind: 'none' as const }),
    }
    const baseInput = {
      projectId: 'p1',
      queryText: '林昭在青云宗遇见青铜小塔',
      terms: ['林昭', '青云宗', '青铜小塔'],
      mode: 'off' as const,
      topK: 10,
    }

    // ---------- ① 无 Embedding：真实 SQLite 字面召回 ----------
    const noEmbed = await hybridRecallRelevant(baseInput, deps)
    const ids = noEmbed.hits.map(hit => hit.refId)
    ok('无 Embedding 时真实 SQLite 召回章节', ids.includes('c1'), JSON.stringify(ids))
    ok('无 Embedding 时真实 SQLite 召回设定表行', ids.includes('n1'), JSON.stringify(ids))
    ok('无 Embedding 时真实 SQLite 召回角色卡（2 字名走 instr）', ids.includes('k1'), JSON.stringify(ids))
    ok('usedFts=true 且 usedVector=false', noEmbed.usedFts === true && noEmbed.usedVector === false)
    ok('D 级行被实时权限校验剔除', !ids.includes('d1'), JSON.stringify(ids))
    ok('只有 `__` 草稿的行被整条剔除', !ids.includes('z1'), JSON.stringify(ids))
    const draftRow = noEmbed.hits.find(hit => hit.refId === 'x1')
    ok('含 `__` 草稿的正常行仍可召回，但草稿字段不进命中文本',
      !!draftRow && !draftRow.text.includes('ZZDRAFT'), draftRow?.text ?? '(未命中)')
    const cardHit = noEmbed.hits.find(hit => hit.refId === 'k1')
    ok('角色卡 `__` 草稿同样不外泄', !!cardHit && !cardHit.text.includes('ZZDRAFT'), cardHit?.text ?? '(未命中)')

    // ---------- ② 有向量结果：RRF 混合 ----------
    const vectorHit: RecallHit = {
      kind: 'chapter', refId: 'c3', chunkIdx: 0, text: '只走向量的章节', title: '第四章 只走向量', score: 0.9, secret: false,
    }
    const mixed = await hybridRecallRelevant({
      ...baseInput,
      mode: 'semantic',
      vectorCfg: { type: 'ollama', baseUrl: 'http://127.0.0.1:11434', model: 'smoke' },
    }, { ...deps, recallVector: async () => [vectorHit] })
    const mixedIds = mixed.hits.map(hit => hit.refId)
    ok('向量 + FTS 两路都参与融合', mixed.usedVector === true && mixed.usedFts === true)
    ok('向量独有命中进入最终结果', mixedIds.includes('c3'), JSON.stringify(mixedIds))
    ok('FTS 命中同时保留', mixedIds.includes('c1') && mixedIds.includes('n1') && mixedIds.includes('k1'), JSON.stringify(mixedIds))
    ok('混合结果依然剔除 D 级与草稿行', !mixedIds.includes('d1') && !mixedIds.includes('z1'))
  } finally {
    store.close()
    const real = fs.realpathSync(dir)
    if (path.dirname(real) === fs.realpathSync(os.tmpdir()) && path.basename(real).startsWith('yfe-index-smoke-')) {
      fs.rmSync(real, { recursive: true, force: true })
    }
  }

  console.log(`\n———— hybridRecallSqlite：${pass} 通过 / ${fail} 失败 ————`)
  if (fail > 0) process.exitCode = 1
}

main().catch(error => { console.error(error); process.exit(1) })
