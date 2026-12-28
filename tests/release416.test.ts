// ============ 4.1.6 增量模块综合单测（M1/M2/M3/M4/M6/M7/M8/M9/M10/M11） ============
import { foldAsciiLower, refToneForTab, scanRefRanges } from '../src/lib/editor/decorations'
import { buildCm6DecorationSet } from '../src/lib/editor/cm6Decorations'
import { formatNovelText, planSceneBreakReplace, SCENE_BREAK_TEXT } from '../src/lib/editor/textTools'
import {
  defaultSensitiveWordPacks, effectiveCustomWordsOfPacks, scanTextWithPacks,
} from '../src/lib/editor/sensitiveWords'
import { computeOutlineWordStats, countCardRecordWords } from '../src/lib/outline/outlineStats'
import { buildWeeklyReport, formatWeeklyReportText } from '../src/lib/outline/weeklyReport'
import { findSharedQuotes } from '../src/lib/audit/readerProbe'
import { collectHubGroups, matchesHubGroupFilter } from '../src/lib/app/projectHubGroups'
import { getSnapshotMaxPerChapter, MAX_SNAPSHOTS_PER_CHAPTER, selectKeptSnapshots } from '../src/lib/db/chapters'
import { normalizeEntityCaptureName } from '../src/lib/editor/selectionCaptureOps'
import type { CardRecord, Project } from '../src/lib/types'

let pass = 0, fail = 0
function ok(name: string, cond: boolean, extra = '') {
  if (cond) { pass++; console.log(`PASS ${name}`) }
  else { fail++; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}

// M1: 选区实体名称规范化
{
  ok('M1 去除成对引号并保留正文词', normalizeEntityCaptureName('「青云宗」').name === '青云宗')
  const long = normalizeEntityCaptureName('一二三四五六七八九十一二三四五六七八九十一二三四五六七八')
  ok('M1 超长截断至 24 字并标 truncated', long.truncated && long.name.length === 24)
}

// M2 & M3: 排除词、ASCII 大小写敏感、特殊 Unicode 偏移守恒、保留 ref-mark 基础类
{
  ok('M2 foldAsciiLower 不改变 İ 的 UTF-16 长度', foldAsciiLower('İAB').length === 3 && foldAsciiLower('İAB') === 'İab')
  const resIgnore = scanRefRanges('林尘走进青岚宗，林尘笑了。', ['林尘', '青岚宗'], { ignore: ['林尘'] })
  ok('M2 排除词生效', !resIgnore.hits.includes('林尘') && resIgnore.hits.includes('青岚宗'))
  const resCi = scanRefRanges('Alice met alice in İtown.', ['Alice', 'İtown'], { caseSensitive: false })
  ok('M2 默认不区分 ASCII 大小写且特殊字符偏移准确',
    resCi.ranges.length === 3 && resCi.ranges[2].start === 19 && resCi.ranges[2].end === 24,
    JSON.stringify(resCi.ranges))
  const resCs = scanRefRanges('Alice met alice.', ['Alice'], { caseSensitive: true })
  ok('M2 开启大小写敏感仅命中精确大小写', resCs.ranges.length === 1 && resCs.ranges[0].start === 0)

  const tone = refToneForTab('character', 'char-main')
  const toned = scanRefRanges('林尘站在广场。', ['林尘'], { toneByName: { 林尘: tone } })
  const decoSet = buildCm6DecorationSet('林尘站在广场。'.length, { ranges: toned.ranges, focusDim: false })
  const classes: string[] = []
  decoSet.between(0, 7, (_from, _to, val) => { classes.push(String((val.spec as { class?: string }).class ?? '')) })
  ok('M3 着色修饰器仍保留基础类 ref-mark', classes.some(c => c.includes('ref-mark') && c.includes('ref-tone-char')), JSON.stringify(classes))
}

// M4: 大纲字数汇总（跳过内部保留键、实时替换 draft）
{
  const recs: CardRecord[] = [
    { id: '1', projectId: 'p', tabId: 'chapter-outline', name: '第1章', order: 0, data: { 'a::b': '一二三四', __workId: 'w1' } },
    { id: '2', projectId: 'p', tabId: 'chapter-outline', name: '第2章', order: 1, data: { 'a::b': '五六七' } },
  ]
  const draft: CardRecord = { ...recs[0], data: { 'a::b': '一二三四五六', __workId: 'w1' } }
  ok('M4 忽略 __workId 等内部字段', countCardRecordWords(recs[0]) === 4)
  const st = computeOutlineWordStats(recs, draft)
  ok('M4 总字数实时反映 draft', st.recordCount === 2 && st.activeWords === 6 && st.totalWords === 9, JSON.stringify(st))
}

// M6: 中文间多余空格清理 & 快捷场景分隔线
{
  const src = '　　林尘  走过   青石板，hello world 依然保留！'
  const out = formatNovelText(src, { mode: 'preserve', collapseCjkSpaces: true })
  ok('M6 清理中文间空格且保留段首缩进与英文词间空格',
    out === '　　林尘走过青石板，hello world 依然保留！', JSON.stringify(out))
  ok('M6 独立行 *** 转分隔线',
    planSceneBreakReplace('第一段\n***', 7)?.text === SCENE_BREAK_TEXT)
  ok('M6 行内含其他字不误触',
    planSceneBreakReplace('abc ***', 7) === null && planSceneBreakReplace('*** def', 3) === null)
}

// M7: 分站点敏感词库（来源标注与启用过滤）
{
  const packs = defaultSensitiveWordPacks(['自定义词A'])
  const packs2 = packs.map(p => (p.id === 'site-qidian' ? { ...p, words: ['站点专属词'], enabled: true } : p))
  const hits = scanTextWithPacks('这里有自定义词A和站点专属词', packs2)
  ok('M7 命中带来源词库标签',
    hits.some(h => h.word === '自定义词A' && h.sources?.includes('个人补充'))
      && hits.some(h => h.word === '站点专属词' && h.sources?.includes('起点参考（自导入）')),
    JSON.stringify(hits))
  ok('M7 停用词库不进有效自定义词表',
    effectiveCustomWordsOfPacks(packs2.map(p => (p.id === 'site-qidian' ? { ...p, enabled: false } : p))).join(',') === '自定义词A')
}

// M8: 快照上限回退与自定义保留
{
  ok('M8 无 localStorage 时回退基线常量 12', getSnapshotMaxPerChapter() === MAX_SNAPSHOTS_PER_CHAPTER)
  const snaps = Array.from({ length: 15 }, (_, i) => ({
    id: `s${i}`, projectId: 'p', chapterId: 'c', chapterTitle: 't', content: 'x', wordCount: i, createdAt: i * 1000, source: 'auto' as const,
  }))
  ok('M8 selectKeptSnapshots 支持自定义上限 10', selectKeptSnapshots(snaps, 10).length === 10)
}

// M9: 项目中心自定义分组
{
  const projs = [
    { id: '1', name: 'A', genre: '', intro: '', createdAt: 0, updatedAt: 0, hubGroup: '连载中' },
    { id: '2', name: 'B', genre: '', intro: '', createdAt: 0, updatedAt: 0 },
  ] as Project[]
  const groups = collectHubGroups(['完结归档'], projs)
  ok('M9 合并全局空组与项目携带分组且保序', groups.join(',') === '完结归档,连载中', groups.join(','))
  ok('M9 过滤未分组与指定分组正确',
    matchesHubGroupFilter(projs[1], '__ungrouped__') && !matchesHubGroupFilter(projs[0], '__ungrouped__')
      && matchesHubGroupFilter(projs[0], '连载中'))
}

// M10: 本书每周码字周报（周一边界、上周为 0 不除零）
{
  const wed = new Date(2026, 11, 30) // 周三 2026-12-30
  const map = new Map<string, number>([
    ['2026-12-28', 1200],
    ['2026-12-29', 800],
    ['2026-12-30', 1000],
  ])
  const rep = buildWeeklyReport(map, [{ status: '完稿', updatedAt: wed.getTime() }], wed)
  ok('M10 周一至今日统计准确且上周为 0 时 deltaPct=null',
    rep.weekStart === '2026-12-28' && rep.totalWords === 3000 && rep.activeDays === 3
      && rep.deltaPct === null && rep.bestDay?.date === '2026-12-28' && rep.finishedTouchedChapters === 1,
    JSON.stringify(rep))
  ok('M10 分享摘要不含正文且注明数据来源', formatWeeklyReportText('测试书', rep).includes('dailyStats'))
}

// M11: 读者评审团「多人留意处」重叠归并
{
  const shared = findSharedQuotes([
    { lensKey: 'newbie', lensName: '新读者', result: { notes: [{ q: 'hook', quote: '他推开了门，雨声扑面而来', at: 10, paragraph: 2, comment: '这里很抓人' }], summary: '', raw: '' } },
    { lensKey: 'veteran', lensName: '老书虫', result: { notes: [{ q: 'hook', quote: '雨声扑面而来', at: 16, paragraph: 2, comment: '节奏挺紧' }], summary: '', raw: '' } },
    { lensKey: 'newbie', lensName: '新读者', result: { notes: [{ q: 'clear', quote: '无关一句', at: 80, paragraph: 5, comment: '有点模糊' }], summary: '', raw: '' } },
  ])
  ok('M11 正确归并跨视角重叠引文且排除单视角片段',
    shared.length === 1 && shared[0].mentions.length === 2 && shared[0].paragraph === 2,
    JSON.stringify(shared))
}

console.log(`\nrelease416: ${pass} passed, ${fail} failed`)
if (fail > 0) process.exitCode = 1
