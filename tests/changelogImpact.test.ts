// ============ 设定变更 · 影响面分析（4.0 · Phase D · D-1）============
//
// 钉住：
//   ① 生效起始章解析（数字 / 第N章 / 章名；找不到 → 全书生效 + 警告，不炸）；
//   ② 生效章之前出现新称 ⇒ before；生效章起仍用旧称 ⇒ after；按章表顺序输出；
//   ③ 仅标题/摘要命中（无 contentOffset）⇒ inContent=false，仍列出但标明；
//   ④ 忽略短语只过滤本次会话（整条被忽略则跳过；部分被忽略则过滤称法）；
//   ⑤ 关联设定条目：只扫被关联的条目，跳过自己；未找到的条目进 unmatchedEntries；
//   ⑥ 只读闸：纯函数不碰 db；面板不写库、错误态可重试、不把失败当空。
import { readFileSync } from 'node:fs'
import path from 'node:path'
import {
  buildChangelogImpact, impactCounts, parseTermList, resolveEffectiveChapter,
  type ImpactChapterRef, type ImpactEntryRef, type ImpactRowInput,
} from '../src/lib/settings/changelogImpact'
import type { MentionHit } from '../src/lib/search/mentions'
import { getTab } from '../src/lib/schema'

let pass = 0, fail = 0
const ok = (name: string, cond: boolean | undefined, extra = '') => {
  if (cond) { pass++; console.log(`PASS ${name}`) }
  else { fail++; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}
const read = (p: string) => readFileSync(path.join(process.cwd(), p), 'utf8').replaceAll('\r\n', '\n')

const CH: ImpactChapterRef[] = [
  { id: 'c1', title: '启程', volumeId: 'v1', volumeTitle: '第一卷', volumeOrder: 1, order: 1 },
  { id: 'c2', title: '雪夜', volumeId: 'v1', volumeTitle: '第一卷', volumeOrder: 1, order: 2 },
  { id: 'c3', title: '归途', volumeId: 'v2', volumeTitle: '第二卷', volumeOrder: 2, order: 1 },
]

function hit(chapterId: string, opts: Partial<MentionHit> = {}): MentionHit {
  const ch = CH.find(c => c.id === chapterId) ?? CH[0]
  return {
    chapterId, chapterTitle: ch.title, volumeId: ch.volumeId, volumeTitle: ch.volumeTitle,
    hits: 1, matchedTerms: ['中州'], firstSnippet: '……中州……',
    contentOffset: 3, matchLength: 2, revision: 'r1',
    ...opts,
  }
}

function main() {
  // ---------- ① 名称拆解与生效章解析 ----------
  ok('旧称/新称拆解：顿号分隔别名并去重',
    (() => { const r = parseTermList('中州、中洲, 中原；中州'); return r.name === '中州' && r.aliases.join(',') === '中洲,中原' })())
  ok('大小写不敏感去重', parseTermList('Red, red, RED').aliases.length === 0)
  ok('空输入 → 空名称', parseTermList('  ').name === '')

  const rEmpty = resolveEffectiveChapter('', CH)
  ok('生效章留空 ⇒ 全书立即生效', rEmpty.bookWide && rEmpty.index === 0 && !rEmpty.warning)
  const rNum = resolveEffectiveChapter('第2章', CH)
  ok('「第2章」⇒ 第 2 章（index 1）', !rNum.bookWide && rNum.index === 1 && rNum.chapter?.id === 'c2')
  ok('「3」也能解析', resolveEffectiveChapter('3', CH).chapter?.id === 'c3')
  ok('章名精确匹配', resolveEffectiveChapter('雪夜', CH).index === 1)
  ok('精确章名优先于数字解析（标题含数字不被当章号）', (() => {
    const chs: ImpactChapterRef[] = [
      { ...CH[0], id: 'd1', title: '2049年的雪' },
      { ...CH[1], id: 'd2', title: '雪夜' },
    ]
    return resolveEffectiveChapter('2049年的雪', chs).chapter?.id === 'd1'
  })())
  ok('单字不做章名包含匹配（避免误抓）', resolveEffectiveChapter('归', CH).bookWide === true)
  const rMissing = resolveEffectiveChapter('第99章', CH)
  ok('找不到的生效章 ⇒ 按全书生效并给警告', rMissing.bookWide && rMissing.index === 0 && !!rMissing.warning?.includes('找不到'))

  // ---------- ② 生效前后切分 ----------
  {
    // 输入顺序故意打乱：验证按章表顺序输出
    const oldHits = [hit('c3'), hit('c1'), hit('c2')]
    const newHits = [hit('c3', { matchedTerms: ['荆州'] }), hit('c1', { matchedTerms: ['荆州'] })]
    const report = buildChangelogImpact({
      oldTerm: '中州', newTerm: '荆州', effectiveChapter: '第2章',
      chapters: CH, oldHits, newHits,
    })
    ok('before = 生效章之前出现新称（仅 c1）', report.before.length === 1 && report.before[0].chapterId === 'c1')
    ok('after = 生效章起仍用旧称（c2、c3，按章序）',
      report.after.map(h => h.chapterId).join(',') === 'c2,c3')
    ok('impactCounts 计数一致', (() => { const c = impactCounts(report); return c.before === 1 && c.after === 2 && c.entries === 0 })())
    ok('生效章信息写进报告', report.effective.chapter?.id === 'c2' && !report.effective.bookWide)
  }
  {
    // 全书立即生效：没有「之前」，旧称出现在所有章都算待改
    const report = buildChangelogImpact({
      oldTerm: '中州', newTerm: '', chapters: CH,
      oldHits: [hit('c1'), hit('c2'), hit('c3')], newHits: [],
    })
    ok('全书生效 ⇒ before 为空、after 覆盖全部章', report.before.length === 0 && report.after.length === 3)
  }

  // ---------- ③ 仅标题/摘要命中 ----------
  {
    const titleOnly = hit('c2', { contentOffset: undefined, matchLength: undefined, revision: undefined })
    const report = buildChangelogImpact({
      oldTerm: '中州', newTerm: '', chapters: CH, oldHits: [titleOnly], newHits: [],
    })
    ok('无正文偏移 ⇒ inContent=false 且不带 contentOffset', report.after[0].inContent === false && report.after[0].contentOffset === undefined)
    ok('有正文偏移 ⇒ inContent=true 且保留偏移', (() => {
      const r = buildChangelogImpact({ oldTerm: 'x', newTerm: '', chapters: CH, oldHits: [hit('c1')], newHits: [] })
      return r.after[0].inContent === true && r.after[0].contentOffset === 3 && r.after[0].matchLength === 2
    })())
  }

  // ---------- ④ 忽略短语 ----------
  {
    const h1 = hit('c1', { matchedTerms: ['中州', '中原'] })
    const h2 = hit('c2', { matchedTerms: ['中原'] })
    const h3 = hit('c3', { matchedTerms: ['中州'] })
    const report = buildChangelogImpact({
      oldTerm: '中州', newTerm: '', chapters: CH, oldHits: [h1, h2, h3], newHits: [], ignoredTerms: ['中原'],
    })
    ok('整条只命中被忽略短语的章被跳过（c2 不出现）', !report.after.some(h => h.chapterId === 'c2'))
    ok('部分命中被忽略时其余称法保留', report.after.find(h => h.chapterId === 'c1')?.matchedTerms.join(',') === '中州')
    ok('忽略短语记入报告（仅本次会话）', report.ignoredTerms.join(',') === '中原')
    const rPrecision = buildChangelogImpact({
      oldTerm: '中州', newTerm: '', chapters: CH,
      oldHits: [hit('c1', { hits: 3, matchedTerms: ['中州', '中原'], firstSnippet: '中州一处，中州二处' })],
      newHits: [],
      ignoredTerms: ['中州'],
      chapterTexts: { c1: `中州一处，中州二处。${'风声鹤唳，草木皆兵。'.repeat(4)}末尾只剩中原一次。` },
    })
    ok('传入 chapterTexts 时忽略主称后重算 hits 与 snippet（不落到被忽略词）',
      rPrecision.after[0].hits === 1 && !rPrecision.after[0].snippet.includes('中州') && rPrecision.after[0].snippet.includes('中原'))
  }

  // ---------- ⑤ 关联设定条目 ----------
  {
    const rows: ImpactRowInput[] = [
      { tabId: 'terms', tabName: '名词术语', rowId: 't1', rowName: '旧都', data: { 名称: '旧都', '定义（一句话）': '古称中州，别名中洲', 备注: '沿用作地名', __freeDraft__: '草稿里提了中州' } },
      { tabId: 'nations', tabName: '国家势力', rowId: 'n1', rowName: '大梁', data: { 名称: '大梁', 简介: '都城在中州' } },
      { tabId: 'terms', tabName: '名词术语', rowId: 't2', rowName: '无关条目', data: { 名称: '无关条目', 定义: '没有旧词' } },
      { tabId: 'changelog', tabName: '设定变更', rowId: 'cl1', rowName: 'C0001', data: { 旧值: '中州', 新值: '荆州' } },
    ]
    const report = buildChangelogImpact({
      oldTerm: '中州', oldAliases: ['中洲'], newTerm: '荆州', effectiveChapter: '第2章',
      chapters: CH, oldHits: [], newHits: [],
      entryNames: ['名词术语:旧都', '大梁', '查无此条'], rows, excludeRowIds: ['cl1'],
    })
    ok('关联条目命中（按表名限定）', report.entryRefs.length === 2, report.entryRefs.map(r => r.rowId).join(','))
    const termRef = report.entryRefs.find(r => r.rowId === 't1') as ImpactEntryRef | undefined
    ok('内部字段 __freeDraft__ 不进入关联条目 matches', !!termRef && !termRef.matches.some(m => m.field.startsWith('__')))
    const reportIgn = buildChangelogImpact({
      oldTerm: '中州', oldAliases: ['中洲'], newTerm: '荆州', effectiveChapter: '第2章',
      chapters: CH, oldHits: [], newHits: [],
      entryNames: ['名词术语:旧都', '大梁'], rows, excludeRowIds: ['cl1'], ignoredTerms: ['中州'],
    })
    ok('忽略短语同时过滤关联条目旧称（仅中洲命中旧都）',
      reportIgn.entryRefs.length === 1 && reportIgn.entryRefs[0].rowId === 't1')
    ok('别名也算引用（中洲）', !!termRef && termRef.matches[0].terms.includes('中洲') && termRef.matches[0].terms.includes('中州'))
    ok('别名与主称同字段命中都计入', !!termRef && termRef.hits >= 2)
    ok('另一条按名称精确命中（大梁）', report.entryRefs.some(r => r.rowId === 'n1' && r.tabName === '国家势力'))
    ok('未被关联的条目不会被扫', !report.entryRefs.some(r => r.rowId === 't2'))
    ok('排除自己（changelog 行）', !report.entryRefs.some(r => r.rowId === 'cl1'))
    ok('找不到的关联条目进 unmatchedEntries', report.unmatchedEntries.join(',') === '查无此条')
  }
  {
    // 无关联条目 / 无行 / 无旧称 ⇒ 不发散
    const r1 = buildChangelogImpact({ oldTerm: '中州', newTerm: '', chapters: CH, oldHits: [], newHits: [], rows: [] })
    ok('无关联条目 ⇒ entryRefs 为空', r1.entryRefs.length === 0)
    const r2 = buildChangelogImpact({
      oldTerm: '中州', newTerm: '', chapters: CH, oldHits: [], newHits: [],
      entryNames: ['X'], rows: [{ tabId: 'terms', tabName: '名词术语', rowId: 'r', rowName: 'X', data: { a: '中州' } }],
      excludeRowIds: ['r'],
    })
    ok('排除自己后无引用 ⇒ 不列该条', r2.entryRefs.length === 0)
  }

  // ---------- ⑥ 表格新列与只读闸 ----------
  {
    const tab = getTab('changelog')
    const cols = (tab?.columns ?? [])
    const names = cols.map(c => c.name)
    ok('changelog 表新增「生效起始章」「关联设定条目」两列', names.includes('生效起始章') && names.includes('关联设定条目'))
    ok('新列是普通文本列（无封闭枚举 options）',
      cols.find(c => c.name === '生效起始章')?.options === undefined
      && cols.find(c => c.name === '关联设定条目')?.options === undefined)
    ok('旧列一个不少（编号/变更内容/旧值/新值/状态 都在）',
      ['编号', '变更日期', '变更内容', '旧值', '新值', '状态'].every(n => names.includes(n)))
    ok('pure 模块不读 db', !/from '@\/lib\/db'/.test(read('src/lib/settings/changelogImpact.ts')))
    const panel = read('src/components/sheets/ChangelogImpactPanel.tsx')
    ok('面板复用 findMentions 扫描（不另建索引）', panel.includes('findMentions'))
    ok('面板有错误态与重试按钮（不把读取失败当空结果）', panel.includes('role="alert"') && panel.includes('重试'))
    ok('面板只读：不写表格 / 不写设置 / 不改正文',
      !/saveTableRow|saveTableRows|setSetting|patchChapter|saveRow/.test(panel))
    ok('表格页签工具栏挂载了影响面分析入口',
      read('src/components/sheets/TableSheet.tsx').includes('ChangelogImpactEntry'))
    ok('帮助说明写明只读提示（不改稿）', (getTab('changelog')?.tips ?? []).some(t => t.includes('只读')))
  }

  console.log(`\nchangelogImpact: ${pass} passed, ${fail} failed`)
  if (fail) process.exit(1)
}

main()
