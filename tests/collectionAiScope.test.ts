// ============ 4.1.0 合集项目：AI 按篇隔离（IO） ============
//
// 钉住：
//  ① resolveAiPieceScope：有焦点章→所在篇目（忽略冲突入参）；无焦点→显式 pieceId；无/失效→空；
//  ② buildProjectContext：甲篇上下文只出现甲篇设定与甲篇章节，乙篇角色 C 零命中；
//     未指定篇目时不带任何设定/章节，并声明「未指定当前篇目」；
//  ③ 续写素材 / 相关章节只在本篇内取，不把上一「篇」当上一章；
//  ④ 语义召回注入提供 allowRefIds 白名单（非章节命中按篇过滤）。
import * as db from '../src/lib/db'
import { __resetMockStores } from './mock-memory'
import { collectionProjectSpec } from '../src/lib/app/projectPresets'
import { buildProjectContext } from '../src/lib/ai/aiContext'
import { getContinuationSources, findRelatedChapters } from '../src/lib/ai/chapterContext'
import { resolveAiPieceScope } from '../src/lib/ai/pieceScope'
import { buildSemanticRecallBlock } from '../src/lib/semantic/inject'
import type { RecallHit } from '../src/lib/semantic/recall'

let pass = 0, fail = 0
function ok(name: string, cond: boolean, extra = '') {
  if (cond) { pass++; console.log(`PASS ${name}`) }
  else { fail++; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}

async function main() {
  __resetMockStores()
  const spec = collectionProjectSpec('short-story')
  const p = await db.createProject('短篇合集AI', '东方修真', '', '', spec.projectType, spec.features, spec.collection)
  db.setCurrentProject(p.id)
  const pid = p.id
  const now = Date.now()
  await db.saveVolume({ id: 'vol-a', projectId: pid, order: 0, title: '甲篇', description: '甲篇梗概', createdAt: now })
  await db.saveVolume({ id: 'vol-b', projectId: pid, order: 1, title: '乙篇', description: '乙篇梗概', createdAt: now })
  await db.saveChapter({
    id: 'ch-a1', projectId: pid, volumeId: 'vol-a', order: 0, title: '甲一', content: '角色A 登场第一幕。',
    summary: '甲一摘要：角色A 遇见角色B', status: '草稿', wordCount: 10, createdAt: now, updatedAt: now,
  })
  await db.saveChapter({
    id: 'ch-a2', projectId: pid, volumeId: 'vol-a', order: 1, title: '甲二', content: '角色A 继续前行。',
    summary: '甲二摘要：角色A 出发', status: '草稿', wordCount: 9, createdAt: now, updatedAt: now,
  })
  await db.saveChapter({
    id: 'ch-b1', projectId: pid, volumeId: 'vol-b', order: 0, title: '乙一', content: '角色C 来到乙篇。',
    summary: '乙一摘要：角色C 独白', status: '草稿', wordCount: 9, createdAt: now, updatedAt: now,
  })
  await db.saveCardRecord({ id: 'card-a', projectId: pid, tabId: 'char-main', name: '角色A', data: { '姓名': '角色A', '身份': '甲篇主角', __workId: 'vol-a' }, order: 0 })
  await db.saveCardRecord({ id: 'card-b', projectId: pid, tabId: 'char-main', name: '角色B', data: { '姓名': '角色B', '身份': '甲篇配角', __workId: 'vol-a' }, order: 1 })
  await db.saveCardRecord({ id: 'card-c', projectId: pid, tabId: 'char-main', name: '角色C', data: { '姓名': '角色C', '身份': '乙篇独有角色', __workId: 'vol-b' }, order: 2 })
  await db.saveTableRow({ id: 'row-a', projectId: pid, tabId: 'nations', data: { '编号': 'N0001', '名称': '甲国', '说明': '甲篇独有势力', __workId: 'vol-a' }, order: 0 })
  await db.saveTableRow({ id: 'row-b', projectId: pid, tabId: 'nations', data: { '编号': 'N0001', '名称': '乙国', '说明': '乙篇独有势力', __workId: 'vol-b' }, order: 1 })

  // ---------- ① 篇目解析 ----------
  const scopedA = await resolveAiPieceScope(pid, { focusChapterId: 'ch-a1', pieceId: 'vol-b' })
  ok('有焦点章：以所在篇目为准（忽略冲突的 pieceId）', scopedA.pieceScoped && scopedA.pieceId === 'vol-a', JSON.stringify(scopedA))
  const scopedB = await resolveAiPieceScope(pid, { focusChapterId: 'ch-b1' })
  ok('乙篇焦点章 → 乙篇', scopedB.pieceId === 'vol-b')
  const explicit = await resolveAiPieceScope(pid, { pieceId: 'vol-b' })
  ok('无焦点章：使用显式传入的 pieceId', explicit.pieceId === 'vol-b')
  const none = await resolveAiPieceScope(pid, {})
  ok('无焦点且无 pieceId → 空（不得读全项目）', none.pieceScoped && none.pieceId === '')
  const invalid = await resolveAiPieceScope(pid, { pieceId: 'vol-deleted' })
  ok('无效篇目 id → 空', invalid.pieceId === '')
  const plainScope = await resolveAiPieceScope(pid, { pieceId: 'vol-a' }, {}, { project: { ...p, collection: undefined } })
  ok('普通项目 pieceScoped=false（保持现状）', !plainScope.pieceScoped && plainScope.pieceId === '')

  // ---------- ② 上下文严格按篇 ----------
  const ctxA = await buildProjectContext({ budget: 8000, focusChapterId: 'ch-a1', semantic: false, kb: false })
  ok('甲篇上下文含甲篇角色 A/B', ctxA.text.includes('角色A') && ctxA.text.includes('角色B'))
  ok('甲篇上下文含甲篇设定（甲国）', ctxA.text.includes('甲国'))
  ok('甲篇上下文不含乙篇角色 C（零串台）', !ctxA.text.includes('角色C') && !ctxA.text.includes('乙篇独有角色'))
  ok('甲篇上下文不含乙篇设定（乙国）', !ctxA.text.includes('乙国') && !ctxA.text.includes('乙篇独有势力'))
  ok('甲篇概览声明当前篇目与范围', ctxA.text.includes('当前篇目：甲篇') && ctxA.text.includes('资料范围：仅当前篇目'))
  ok('甲篇章节清单只列本篇（甲一/甲二，不含乙一）', ctxA.text.includes('甲一') && ctxA.text.includes('甲二') && !ctxA.text.includes('乙一'))
  ok('上下文不含内部归属键名', !ctxA.text.includes('__workId'))

  const ctxOverride = await buildProjectContext({ budget: 8000, focusChapterId: 'ch-a2', pieceId: 'vol-b', semantic: false, kb: false })
  ok('焦点章优先于冲突 pieceId（仍为甲篇）', ctxOverride.text.includes('角色A') && !ctxOverride.text.includes('角色C'))

  const ctxExplicit = await buildProjectContext({ budget: 8000, pieceId: 'vol-b', semantic: false, kb: false })
  ok('无焦点但显式乙篇：含 C 与乙国', ctxExplicit.text.includes('角色C') && ctxExplicit.text.includes('乙国'))
  ok('无焦点但显式乙篇：不含 A/B 与甲国', !ctxExplicit.text.includes('角色A') && !ctxExplicit.text.includes('甲国'))
  ok('无焦点但显式乙篇：概览声明当前篇目：乙篇', ctxExplicit.text.includes('当前篇目：乙篇'))

  const ctxNone = await buildProjectContext({ budget: 8000, semantic: false, kb: false })
  ok('未指定篇目：声明不提供设定资料', ctxNone.text.includes('未指定当前篇目') && ctxNone.text.includes('不提供任何设定与章节资料'))
  ok('未指定篇目：不出现任何篇目角色/章节/设定',
    !ctxNone.text.includes('角色A') && !ctxNone.text.includes('角色C') && !ctxNone.text.includes('甲一') && !ctxNone.text.includes('甲国'))

  // ---------- ③ 续写素材 / 相关章节不跨篇 ----------
  const contA = await getContinuationSources('ch-a2', { summaryCount: 2, prevTextCount: 2 })
  ok('甲篇续写素材找到焦点章', contA.found)
  ok('甲篇续写素材只含甲篇摘要（甲一/甲二），无乙一', contA.summaries.includes('甲一摘要') && !contA.summaries.includes('乙一摘要'))
  ok('甲篇续写前文只含甲篇正文，无乙篇', contA.prevTexts.includes('角色A') && !contA.prevTexts.includes('角色C'))
  const contB = await getContinuationSources('ch-b1', { summaryCount: 2, prevTextCount: 2 })
  ok('乙篇首章不把甲篇当上一章', contB.found && !contB.prevTexts.includes('角色A') && !contB.summaries.includes('甲二'))
  const relA = await findRelatedChapters('ch-a1', 8)
  ok('甲篇相关章节召回不含乙篇', relA.every(c => c.volumeId === 'vol-a'))
  const relB = await findRelatedChapters('ch-b1', 8)
  ok('乙篇相关章节召回不含甲篇', relB.every(c => c.volumeId === 'vol-b'))

  // ---------- ④ 语义召回：非章节命中按 allowRefIds 过滤 ----------
  const hits: RecallHit[] = [
    { kind: 'setting', refId: 'row-a', chunkIdx: 0, text: '甲篇设定片段', title: '甲国', score: 0.9, secret: false },
    { kind: 'setting', refId: 'row-b', chunkIdx: 0, text: '乙篇设定片段', title: '乙国', score: 0.88, secret: false },
    { kind: 'chapter', refId: 'ch-a1', chunkIdx: 0, text: '甲篇章节片段', title: '甲一', score: 0.7, secret: false },
  ]
  const captured: Array<{ allowChapterIds?: Set<string> | null; allowRefIds?: Set<string> | null }> = []
  const semanticText = await buildSemanticRecallBlock({
    projectId: pid,
    focusChapterId: 'ch-a2',
    allowChapterIds: new Set(['ch-a1', 'ch-a2']),
    allowRefIds: new Set(['row-a', 'card-a']),
    deps: {
      capability: async () => ({ mode: 'keyword' } as never),
      hasNativeFts: () => false,
      loadChapters: async () => [
        { id: 'ch-a1', title: '甲一', summary: '摘要', content: '内容' },
        { id: 'ch-a2', title: '甲二', summary: '摘要', content: '内容' },
        { id: 'ch-b1', title: '乙一', summary: '摘要', content: '内容' },
      ],
      knownNames: async () => [],
      keywordRecall: async (_q: string, opts: { allowChapterIds?: Set<string> | null; allowRefIds?: Set<string> | null }) => {
        captured.push({ allowChapterIds: opts.allowChapterIds, allowRefIds: opts.allowRefIds })
        return hits
      },
      recall: async () => hits,
      filterHits: async (list: RecallHit[]) => list,
    },
  })
  ok('语义召回把 allowChapterIds / allowRefIds 传给召回层',
    !!captured[0]?.allowChapterIds?.has('ch-a1') && !captured[0]?.allowChapterIds?.has('ch-b1')
    && !!captured[0]?.allowRefIds?.has('row-a') && !captured[0]?.allowRefIds?.has('row-b'))
  ok('语义召回注入结果只保留白名单内的非章节命中（乙国被剔除）',
    semanticText.includes('甲国') && semanticText.includes('甲一') && !semanticText.includes('乙国') && !semanticText.includes('乙篇设定片段'))

  // ---------- ⑤ 散文·诗歌合集：即使有残留设定也不进 AI，章节也只按篇 ----------
  const esSpec = collectionProjectSpec('essay')
  const ep = await db.createProject('散文合集AI', '东方修真', '', '', esSpec.projectType, esSpec.features, esSpec.collection)
  db.setCurrentProject(ep.id)
  await db.saveVolume({ id: 'ev-a', projectId: ep.id, order: 0, title: '甲文', description: '', createdAt: now })
  await db.saveVolume({ id: 'ev-b', projectId: ep.id, order: 1, title: '乙文', description: '', createdAt: now })
  await db.saveChapter({ id: 'ec-a', projectId: ep.id, volumeId: 'ev-a', order: 0, title: '甲文', content: '甲文正文', summary: '甲文摘要', status: '草稿', wordCount: 4, createdAt: now, updatedAt: now })
  await db.saveChapter({ id: 'ec-b', projectId: ep.id, volumeId: 'ev-b', order: 0, title: '乙文', content: '乙文正文', summary: '乙文摘要', status: '草稿', wordCount: 4, createdAt: now, updatedAt: now })
  // 即使用户库里有旧的角色设定，散文合集也不把任何设定送进 AI
  await db.saveCardRecord({ id: 'ecard-a', projectId: ep.id, tabId: 'char-main', name: '散文残留角色', data: { '姓名': '散文残留角色', __workId: 'ev-a' }, order: 0 })
  const essayCtx = await buildProjectContext({ budget: 6000, focusChapterId: 'ec-a', semantic: false, kb: false })
  ok('散文合集 AI 不读任何设定页签（含残留角色卡）', !essayCtx.text.includes('散文残留角色'))
  ok('散文合集 AI 章节素材只含本篇（甲文摘要，不含乙文）', essayCtx.text.includes('甲文摘要') || essayCtx.text.includes('甲文') ? !essayCtx.text.includes('乙文') : false)
  ok('散文合集 AI 声明当前篇目', essayCtx.text.includes('当前篇目：甲文'))
  const essayCont = await getContinuationSources('ec-b', { summaryCount: 2, prevTextCount: 2 })
  ok('散文合集续写不跨篇（乙文不带甲文摘要）', essayCont.found && !essayCont.summaries.includes('甲文摘要') && !essayCont.prevTexts.includes('甲文正文'))

  console.log(`\n—— collectionAiScope 用例结束：${pass} 通过 / ${fail} 失败`)
  if (fail > 0) process.exit(1)
}

await main()
